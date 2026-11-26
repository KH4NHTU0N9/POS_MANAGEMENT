import { OrderStatus, PayStatus, Prisma, TableStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { withSerializableRetry } from "@/lib/db-retry";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { emitBranchEvent, emitTableEvent, getIO } from "@/lib/realtime";
import {
  emitOrderRealtime,
  ORDER_FULL_INCLUDE,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const TransferBodySchema = z.object({
  orderId: z.string().uuid(),
  targetTableId: z.string().uuid(),
  expectedVersion: z.number().int().min(0).optional(),
});

type TableSnapshot = { id: string; name: string; status: TableStatus; qrVersion: number };

class TransferError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function emitOrderToAllRooms(
  serializedOrder: { id: string; branchId: string; tableId: string | null },
  extraTableIds: string[] = [],
) {
  const io = getIO();
  if (io) {
    let broadcast = io
      .to(`branch:${serializedOrder.branchId}`)
      .to(`branch:${serializedOrder.branchId}:pos`)
      .to(`branch:${serializedOrder.branchId}:kds`)
      .to(`order:${serializedOrder.id}`);
    const tableIds = new Set<string>(extraTableIds);
    if (serializedOrder.tableId) tableIds.add(serializedOrder.tableId);
    for (const tid of tableIds) {
      broadcast = broadcast.to(`table:${tid}`);
    }
    broadcast.emit("order:updated", serializedOrder);
  } else {
    emitOrderRealtime("order:updated", serializedOrder);
    for (const tid of extraTableIds) {
      if (tid !== serializedOrder.tableId) {
        emitTableEvent(tid, "order:updated", serializedOrder);
      }
    }
  }
}

function emitTableUpdated(branchId: string, table: TableSnapshot) {
  const io = getIO();
  if (io) {
    io.to(`branch:${branchId}`)
      .to(`branch:${branchId}:pos`)
      .to(`branch:${branchId}:kds`)
      .to(`table:${table.id}`)
      .emit("table:updated", table);
  } else {
    emitBranchEvent(branchId, "table:updated", table);
    emitTableEvent(table.id, "table:updated", table);
  }
}

export async function POST(request: Request) {
  try {
    const guard = await requirePermission("order.write");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const parsedBody = await parseJsonBody(request, TransferBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const { orderId, targetTableId, expectedVersion } = parsedBody.data;

    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        // 1. Pre-read order's current tableId (unlocked) to compute deterministic lock order
        const preOrder = await tx.order.findUnique({
          where: { id: orderId },
          select: { id: true, branchId: true, tableId: true },
        });
        if (!preOrder) {
          throw new TransferError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }

        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: preOrder.branchId,
          })
        ) {
          throw new TransferError(403, "FORBIDDEN", "Forbidden");
        }

        const sourceTableId = preOrder.tableId;
        if (sourceTableId === targetTableId) {
          throw new TransferError(
            400,
            "SAME_TABLE",
            "Bàn đích trùng với bàn hiện tại của đơn hàng",
          );
        }

        // 2. Lock tables FOR UPDATE in deterministic ascending ID order (deadlock-free)
        const sortedTableIds = [
          ...new Set([sourceTableId, targetTableId].filter((id): id is string => Boolean(id))),
        ].sort();
        const lockedTables = await tx.$queryRaw<
          Array<{ id: string; branchId: string; name: string; status: TableStatus; qrVersion: number }>
        >(
          Prisma.sql`
            SELECT "id", "branchId", "name", "status", "qrVersion"
            FROM "Table"
            WHERE "id" IN (${Prisma.join(sortedTableIds)})
            ORDER BY "id" ASC
            FOR UPDATE
          `,
        );
        const lockedTableById = new Map(lockedTables.map((t) => [t.id, t]));

        // 3. Then lock Order FOR UPDATE
        await tx.$queryRaw(
          Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
        );

        const order = await tx.order.findUnique({
          where: { id: orderId },
          select: {
            id: true,
            branchId: true,
            tableId: true,
            status: true,
            paymentStatus: true,
            version: true,
            splitParentOrderId: true,
          },
        });
        if (!order) {
          throw new TransferError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }

        // Guard against tableId changing between pre-read and lock (concurrent transfer)
        if (order.tableId !== sourceTableId) {
          throw new TransferError(
            409,
            "ORDER_VERSION_CONFLICT",
            "Đơn hàng vừa được chuyển bàn bởi thao tác khác, vui lòng tải lại",
            { currentVersion: order.version },
          );
        }

        if (expectedVersion !== undefined && order.version !== expectedVersion) {
          throw new TransferError(
            409,
            "ORDER_VERSION_CONFLICT",
            "Đơn hàng đã thay đổi, vui lòng tải lại trước khi chuyển bàn",
            { currentVersion: order.version, expectedVersion },
          );
        }

        if (
          order.status === OrderStatus.COMPLETED ||
          order.status === OrderStatus.CANCELLED ||
          order.paymentStatus === PayStatus.PAID
        ) {
          throw new TransferError(
            409,
            "ORDER_CLOSED",
            "Đơn hàng đã đóng hoặc đã thanh toán, không thể chuyển bàn",
          );
        }

        const targetTable = lockedTableById.get(targetTableId);
        if (!targetTable || targetTable.branchId !== order.branchId) {
          throw new TransferError(
            404,
            "TARGET_TABLE_NOT_FOUND",
            "Không tìm thấy bàn đích trong cùng chi nhánh",
          );
        }

        const targetActiveOrder = await tx.order.findFirst({
          where: {
            id: { not: order.id },
            status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
            OR: [
              { tableId: targetTableId, splitParentOrderId: null },
              { orderTables: { some: { tableId: targetTableId } } },
            ],
          },
          select: { id: true },
        });
        if (targetActiveOrder) {
          throw new TransferError(
            409,
            "TARGET_TABLE_OCCUPIED",
            "Bàn đích đang có đơn hàng phục vụ. Hãy dùng chức năng Gộp bàn.",
            { targetOrderId: targetActiveOrder.id },
          );
        }

        // 4. Synchronize OrderTable primary link & move order (and its unpaid split children) to target table
        if (sourceTableId) {
          await tx.orderTable.deleteMany({
            where: {
              orderId: order.id,
              tableId: sourceTableId,
            },
          });
        }
        await tx.orderTable.deleteMany({
          where: {
            orderId: order.id,
            isPrimary: true,
            tableId: { not: targetTableId },
          },
        });
        await tx.orderTable.upsert({
          where: {
            orderId_tableId: { orderId: order.id, tableId: targetTableId },
          },
          update: { isPrimary: true },
          create: {
            orderId: order.id,
            tableId: targetTableId,
            isPrimary: true,
          },
        });

        const updatedOrder = await tx.order.update({
          where: { id: order.id },
          data: {
            tableId: targetTableId,
            version: { increment: 1 },
          },
          include: ORDER_FULL_INCLUDE,
        });

        const movedChildren: Array<Prisma.OrderGetPayload<{ include: typeof ORDER_FULL_INCLUDE }>> =
          [];
        if (sourceTableId && order.splitParentOrderId === null) {
          const childIds = await tx.order.findMany({
            where: {
              splitParentOrderId: order.id,
              tableId: sourceTableId,
              status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
              paymentStatus: { not: PayStatus.PAID },
            },
            select: { id: true },
            orderBy: { id: "asc" },
          });
          for (const child of childIds) {
            await tx.$queryRaw(
              Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${child.id} FOR UPDATE`,
            );
            await tx.orderTable.deleteMany({
              where: {
                orderId: child.id,
                tableId: sourceTableId,
              },
            });
            const movedChild = await tx.order.update({
              where: { id: child.id },
              data: { tableId: targetTableId, version: { increment: 1 } },
              include: ORDER_FULL_INCLUDE,
            });
            movedChildren.push(movedChild);
          }
        }

        const updatedTargetTable = await tx.table.update({
          where: { id: targetTableId },
          data: { status: TableStatus.OCCUPIED },
          select: { id: true, name: true, status: true, qrVersion: true },
        });

        let updatedSourceTable: TableSnapshot | null = null;
        if (sourceTableId && lockedTableById.has(sourceTableId)) {
          const remainingActive = await tx.order.count({
            where: {
              status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
              paymentStatus: { not: PayStatus.PAID },
              OR: [
                { tableId: sourceTableId },
                { orderTables: { some: { tableId: sourceTableId } } },
              ],
            },
          });
          if (remainingActive === 0) {
            updatedSourceTable = await tx.table.update({
              where: { id: sourceTableId },
              data: {
                status: TableStatus.AVAILABLE,
                qrVersion: { increment: 1 },
              },
              select: { id: true, name: true, status: true, qrVersion: true },
            });
          } else {
            const src = lockedTableById.get(sourceTableId)!;
            updatedSourceTable = {
              id: src.id,
              name: src.name,
              status: src.status,
              qrVersion: src.qrVersion,
            };
          }
        }

        await tx.auditLog.create({
          data: {
            branchId: order.branchId,
            userId: auth.userId,
            action: "table.transfer",
            entity: "Order",
            entityId: order.id,
            oldValue: {
              tableId: sourceTableId,
              tableName: sourceTableId ? lockedTableById.get(sourceTableId)?.name ?? null : null,
              version: order.version,
            },
            newValue: {
              tableId: targetTableId,
              tableName: targetTable.name,
              version: order.version + 1,
              movedSplitChildOrderIds: movedChildren.map((c) => c.id),
              sourceTableReleased: updatedSourceTable?.status === TableStatus.AVAILABLE,
            },
          },
        });

        return {
          order: updatedOrder,
          movedChildren,
          sourceTableId,
          sourceTable: updatedSourceTable,
          targetTable: updatedTargetTable,
        };
      }),
    );

    const serializedOrder = serializeOrder(result.order);
    const serializedChildren = result.movedChildren.map((c) => serializeOrder(c));
    const extraRooms = result.sourceTableId ? [result.sourceTableId] : [];

    emitOrderToAllRooms(serializedOrder, extraRooms);
    for (const child of serializedChildren) {
      emitOrderToAllRooms(child, extraRooms);
    }
    if (result.sourceTable) {
      emitTableUpdated(serializedOrder.branchId, result.sourceTable);
    }
    emitTableUpdated(serializedOrder.branchId, result.targetTable);

    return Response.json({
      order: serializedOrder,
      movedSplitChildren: serializedChildren,
      sourceTable: result.sourceTable,
      targetTable: result.targetTable,
    });
  } catch (error) {
    if (error instanceof TransferError) {
      return Response.json(
        {
          error: error.message,
          code: error.code,
          ...(error.details ? { details: error.details } : {}),
        },
        { status: error.status },
      );
    }
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return Response.json(
        {
          error: "Bàn đích đang có đơn hàng phục vụ",
          code: "TARGET_TABLE_OCCUPIED",
        },
        { status: 409 },
      );
    }
    return mapPrismaError(error, "POST /api/pos/tables/transfer");
  }
}
