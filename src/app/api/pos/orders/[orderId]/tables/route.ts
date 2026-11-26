import { OrderStatus, PayStatus, Prisma, TableStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { withSerializableRetry } from "@/lib/db-retry";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { emitBranchEvent, emitTableEvent, getIO } from "@/lib/realtime";
import { parseDeleteJsonOrQuery } from "@/app/api/admin/_helpers";
import {
  emitOrderRealtime,
  freeTableIfSafe,
  ORDER_FULL_INCLUDE,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const OrderIdSchema = z.string().uuid();

const TableBindingSchema = z.object({
  tableId: z.string().uuid("Mã bàn không hợp lệ"),
});

type TableSnapshot = {
  id: string;
  branchId: string;
  name: string;
  group: string;
  capacity: number;
  status: TableStatus;
  qrVersion: number;
};

class OrderTableError extends Error {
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
    this.name = "OrderTableError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function emitOrderToRooms(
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

export async function POST(
  request: Request,
  ctx: { params: Promise<{ orderId: string }> },
) {
  try {
    const guard = await requirePermission("order.write");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const { orderId } = await ctx.params;
    if (!OrderIdSchema.safeParse(orderId).success) {
      return Response.json({ error: "Invalid orderId", code: "VALIDATION_ERROR" }, { status: 400 });
    }

    const parsed = await parseJsonBody(request, TableBindingSchema);
    if (!parsed.ok) return parsed.response;
    const { tableId } = parsed.data;
    const ipAddress = getClientIp(request);

    const txResult = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        // 1. Pre-read order to verify existence and branch scope
        const preOrder = await tx.order.findUnique({
          where: { id: orderId },
          select: { id: true, branchId: true },
        });
        if (!preOrder) {
          throw new OrderTableError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }
        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: preOrder.branchId,
          })
        ) {
          throw new OrderTableError(403, "FORBIDDEN", "Forbidden");
        }

        // 2. Deterministic lock order: lock Table FIRST, then Order FOR UPDATE (deadlock-free)
        const lockedTables = await tx.$queryRaw<
          Array<{ id: string; branchId: string; name: string; status: TableStatus; qrVersion: number }>
        >(
          Prisma.sql`
            SELECT "id", "branchId", "name", "status", "qrVersion"
            FROM "Table"
            WHERE "id" = ${tableId}
            FOR UPDATE
          `,
        );
        const targetTable = lockedTables[0];
        if (!targetTable || targetTable.branchId !== preOrder.branchId) {
          throw new OrderTableError(
            404,
            "TABLE_NOT_FOUND",
            "Không tìm thấy bàn trong cùng chi nhánh",
          );
        }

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
          },
        });
        if (!order) {
          throw new OrderTableError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }

        if (
          order.status === OrderStatus.COMPLETED ||
          order.status === OrderStatus.CANCELLED ||
          order.paymentStatus === PayStatus.PAID
        ) {
          throw new OrderTableError(
            409,
            "ORDER_CLOSED",
            "Đơn hàng đã hoàn tất, đã hủy hoặc đã thanh toán, không thể ghép thêm bàn",
          );
        }

        const existingLink = await tx.orderTable.findUnique({
          where: { orderId_tableId: { orderId: order.id, tableId } },
          select: { tableId: true },
        });
        if (order.tableId === tableId || existingLink) {
          throw new OrderTableError(
            409,
            "TABLE_ALREADY_ATTACHED",
            "Bàn này đã được gắn vào đơn hàng hiện tại",
          );
        }

        // 3. Verify table has NO active primary order AND is NOT linked to another active order via OrderTable
        const conflictingOrder = await tx.order.findFirst({
          where: {
            id: { not: order.id },
            status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
            OR: [
              { tableId, splitParentOrderId: null },
              { orderTables: { some: { tableId } } },
            ],
          },
          select: { id: true },
        });
        if (conflictingOrder) {
          throw new OrderTableError(
            409,
            "TABLE_OCCUPIED",
            "Bàn này hiện đang phục vụ một đơn hàng khác",
            { conflictingOrderId: conflictingOrder.id },
          );
        }

        // Ensure primary table is also represented in OrderTable for consistent multi-table queries
        if (order.tableId) {
          await tx.orderTable.upsert({
            where: {
              orderId_tableId: { orderId: order.id, tableId: order.tableId },
            },
            update: { isPrimary: true },
            create: {
              orderId: order.id,
              tableId: order.tableId,
              isPrimary: true,
            },
          });
        }

        await tx.orderTable.create({
          data: {
            orderId: order.id,
            tableId,
            isPrimary: false,
          },
        });

        const updatedTable = await tx.table.update({
          where: { id: tableId },
          data: { status: TableStatus.OCCUPIED },
          select: {
            id: true,
            branchId: true,
            name: true,
            group: true,
            capacity: true,
            status: true,
            qrVersion: true,
          },
        });

        const updatedOrder = await tx.order.update({
          where: { id: order.id },
          data: { version: { increment: 1 } },
          include: ORDER_FULL_INCLUDE,
        });

        await tx.auditLog.create({
          data: {
            branchId: order.branchId,
            userId: auth.userId,
            action: "order.attach_table",
            entity: "Order",
            entityId: order.id,
            oldValue: {
              primaryTableId: order.tableId,
              version: order.version,
            },
            newValue: {
              orderId: order.id,
              attachedTableId: tableId,
              attachedTableName: updatedTable.name,
              version: updatedOrder.version,
            },
            ipAddress,
          },
        });

        return { order: updatedOrder, table: updatedTable };
      }),
    );

    const serialized = serializeOrder(txResult.order);
    emitOrderToRooms(serialized, [txResult.table.id]);
    emitTableUpdated(serialized.branchId, txResult.table);

    return Response.json(
      {
        ok: true,
        order: serialized,
        table: txResult.table,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof OrderTableError) {
      return Response.json(
        {
          error: error.message,
          code: error.code,
          ...(error.details ? { details: error.details } : {}),
        },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "POST /api/pos/orders/[orderId]/tables");
  }
}

export async function DELETE(
  request: Request,
  ctx: { params: Promise<{ orderId: string }> },
) {
  try {
    const guard = await requirePermission("order.write");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const { orderId } = await ctx.params;
    if (!OrderIdSchema.safeParse(orderId).success) {
      return Response.json({ error: "Invalid orderId", code: "VALIDATION_ERROR" }, { status: 400 });
    }

    const parsed = await parseDeleteJsonOrQuery(request, TableBindingSchema, (u) => {
      const tableId = u.searchParams.get("tableId");
      return tableId ? { tableId } : undefined;
    });
    if (!parsed.ok) return parsed.response;
    const { tableId } = parsed.data;
    const ipAddress = getClientIp(request);

    const txResult = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        // 1. Pre-read order to verify existence and branch scope
        const preOrder = await tx.order.findUnique({
          where: { id: orderId },
          select: { id: true, branchId: true },
        });
        if (!preOrder) {
          throw new OrderTableError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }
        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: preOrder.branchId,
          })
        ) {
          throw new OrderTableError(403, "FORBIDDEN", "Forbidden");
        }

        // 2. Deterministic lock order: lock Table FIRST, then Order FOR UPDATE
        const lockedTables = await tx.$queryRaw<Array<{ id: string; branchId: string }>>(
          Prisma.sql`
            SELECT "id", "branchId"
            FROM "Table"
            WHERE "id" = ${tableId}
            FOR UPDATE
          `,
        );
        if (lockedTables.length === 0 || lockedTables[0]!.branchId !== preOrder.branchId) {
          throw new OrderTableError(
            404,
            "TABLE_NOT_FOUND",
            "Không tìm thấy bàn trong cùng chi nhánh",
          );
        }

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
          },
        });
        if (!order) {
          throw new OrderTableError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }

        if (
          order.status === OrderStatus.COMPLETED ||
          order.status === OrderStatus.CANCELLED
        ) {
          throw new OrderTableError(
            409,
            "ORDER_CLOSED",
            "Đơn hàng đã hoàn tất hoặc đã hủy, không thể tách bàn",
          );
        }

        if (order.tableId === tableId) {
          throw new OrderTableError(
            400,
            "CANNOT_DETACH_PRIMARY_TABLE",
            "Không thể tách bàn chính của đơn hàng. Hãy dùng chức năng Chuyển bàn.",
          );
        }

        const existingLink = await tx.orderTable.findUnique({
          where: { orderId_tableId: { orderId: order.id, tableId } },
          select: { isPrimary: true },
        });
        if (!existingLink) {
          throw new OrderTableError(
            404,
            "TABLE_NOT_ATTACHED",
            "Bàn này không được gắn vào đơn hàng hiện tại",
          );
        }
        if (existingLink.isPrimary) {
          throw new OrderTableError(
            400,
            "CANNOT_DETACH_PRIMARY_TABLE",
            "Không thể tách bàn chính của đơn hàng. Hãy dùng chức năng Chuyển bàn.",
          );
        }

        await tx.orderTable.delete({
          where: { orderId_tableId: { orderId: order.id, tableId } },
        });

        const freed = await freeTableIfSafe(tx, tableId, order.id);

        const tableSnapshot = freed
          ? await tx.table.update({
              where: { id: tableId },
              data: { qrVersion: { increment: 1 } },
              select: {
                id: true,
                branchId: true,
                name: true,
                group: true,
                capacity: true,
                status: true,
                qrVersion: true,
              },
            })
          : await tx.table.findUniqueOrThrow({
              where: { id: tableId },
              select: {
                id: true,
                branchId: true,
                name: true,
                group: true,
                capacity: true,
                status: true,
                qrVersion: true,
              },
            });

        const updatedOrder = await tx.order.update({
          where: { id: order.id },
          data: { version: { increment: 1 } },
          include: ORDER_FULL_INCLUDE,
        });

        await tx.auditLog.create({
          data: {
            branchId: order.branchId,
            userId: auth.userId,
            action: "order.detach_table",
            entity: "Order",
            entityId: order.id,
            oldValue: {
              detachedTableId: tableId,
              version: order.version,
            },
            newValue: {
              orderId: order.id,
              detachedTableId: tableId,
              detachedTableName: tableSnapshot.name,
              tableReleased: freed,
              version: updatedOrder.version,
            },
            ipAddress,
          },
        });

        return { order: updatedOrder, table: tableSnapshot, freed };
      }),
    );

    const serialized = serializeOrder(txResult.order);
    emitOrderToRooms(serialized, [txResult.table.id]);
    emitTableUpdated(serialized.branchId, txResult.table);

    return Response.json({
      ok: true,
      order: serialized,
      table: txResult.table,
      tableReleased: txResult.freed,
    });
  } catch (error) {
    if (error instanceof OrderTableError) {
      return Response.json(
        {
          error: error.message,
          code: error.code,
          ...(error.details ? { details: error.details } : {}),
        },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "DELETE /api/pos/orders/[orderId]/tables");
  }
}
