import { ItemStatus, OrderStatus, PayStatus, Prisma, TableStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { withSerializableRetry } from "@/lib/db-retry";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { emitBranchEvent, emitTableEvent, getIO } from "@/lib/realtime";
import {
  buildMergedOrderPricing,
  calculateOrderTotalsInTx,
  emitOrderRealtime,
  ORDER_FULL_INCLUDE,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const MergeBodySchema = z
  .object({
    sourceOrderId: z.string().uuid(),
    targetOrderId: z.string().uuid(),
    keepSourceTableLinked: z.boolean().optional().default(false),
  })
  .refine((data) => data.sourceOrderId !== data.targetOrderId, {
    message: "sourceOrderId must differ from targetOrderId",
    path: ["targetOrderId"],
  });

type TableSnapshot = { id: string; name: string; status: TableStatus; qrVersion: number };

class MergeError extends Error {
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

    const parsedBody = await parseJsonBody(request, MergeBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const { sourceOrderId, targetOrderId, keepSourceTableLinked } = parsedBody.data;

    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        // 1. Pre-read both orders & their linked OrderTables (unlocked) to compute deterministic table lock order
        const preOrders = await tx.order.findMany({
          where: { id: { in: [sourceOrderId, targetOrderId] } },
          select: {
            id: true,
            branchId: true,
            tableId: true,
            orderTables: { select: { tableId: true } },
          },
        });
        const preSource = preOrders.find((o) => o.id === sourceOrderId);
        const preTarget = preOrders.find((o) => o.id === targetOrderId);
        if (!preSource || !preTarget) {
          throw new MergeError(404, "NOT_FOUND", "Không tìm thấy đơn hàng nguồn hoặc đích");
        }

        for (const o of [preSource, preTarget]) {
          if (
            !isBranchScopeAllowed({
              role: auth.role,
              userBranchId: auth.branchId,
              requestedBranchId: o.branchId,
            })
          ) {
            throw new MergeError(403, "FORBIDDEN", "Forbidden");
          }
        }

        if (preSource.branchId !== preTarget.branchId) {
          throw new MergeError(
            400,
            "CROSS_BRANCH_MERGE",
            "Không thể gộp đơn hàng giữa hai chi nhánh khác nhau",
          );
        }

        // 2. Lock ALL involved tables FOR UPDATE (sorted ascending), then orders (sorted ascending)
        const sortedTableIds = [
          ...new Set(
            [
              preSource.tableId,
              preTarget.tableId,
              ...preSource.orderTables.map((ot) => ot.tableId),
              ...preTarget.orderTables.map((ot) => ot.tableId),
            ].filter((id): id is string => Boolean(id)),
          ),
        ].sort();
        const lockedTables =
          sortedTableIds.length > 0
            ? await tx.$queryRaw<
                Array<{ id: string; name: string; status: TableStatus; qrVersion: number }>
              >(
                Prisma.sql`
                  SELECT "id", "name", "status", "qrVersion"
                  FROM "Table"
                  WHERE "id" IN (${Prisma.join(sortedTableIds)})
                  ORDER BY "id" ASC
                  FOR UPDATE
                `,
              )
            : [];
        const lockedTableById = new Map(lockedTables.map((t) => [t.id, t]));

        const sortedOrderIds = [sourceOrderId, targetOrderId].sort();
        await tx.$queryRaw(
          Prisma.sql`
            SELECT "id" FROM "Order"
            WHERE "id" IN (${Prisma.join(sortedOrderIds)})
            ORDER BY "id" ASC
            FOR UPDATE
          `,
        );

        const [sourceOrder, targetOrder] = await Promise.all([
          tx.order.findUnique({
            where: { id: sourceOrderId },
            select: {
              id: true,
              branchId: true,
              tableId: true,
              userId: true,
              status: true,
              paymentStatus: true,
              version: true,
              totalAmount: true,
              pricing: true,
              qrApprovedAt: true,
              orderTables: { select: { tableId: true, isPrimary: true } },
            },
          }),
          tx.order.findUnique({
            where: { id: targetOrderId },
            select: {
              id: true,
              branchId: true,
              tableId: true,
              userId: true,
              status: true,
              paymentStatus: true,
              version: true,
              totalAmount: true,
              pricing: true,
              qrApprovedAt: true,
              orderTables: { select: { tableId: true, isPrimary: true } },
            },
          }),
        ]);

        if (!sourceOrder || !targetOrder) {
          throw new MergeError(404, "NOT_FOUND", "Không tìm thấy đơn hàng nguồn hoặc đích");
        }

        if (
          sourceOrder.tableId !== preSource.tableId ||
          targetOrder.tableId !== preTarget.tableId ||
          sourceOrder.orderTables.some((ot) => !lockedTableById.has(ot.tableId)) ||
          targetOrder.orderTables.some((ot) => !lockedTableById.has(ot.tableId))
        ) {
          throw new MergeError(
            409,
            "ORDER_VERSION_CONFLICT",
            "Đơn hàng vừa được chuyển bàn hoặc thay đổi ghép bàn bởi thao tác khác, vui lòng tải lại",
          );
        }

        for (const [label, o] of [
          ["nguồn", sourceOrder],
          ["đích", targetOrder],
        ] as const) {
          if (o.status === OrderStatus.COMPLETED || o.status === OrderStatus.CANCELLED) {
            throw new MergeError(
              409,
              "ORDER_CLOSED",
              `Đơn hàng ${label} đã đóng hoặc đã bị hủy`,
            );
          }
          if (o.paymentStatus !== PayStatus.UNPAID) {
            throw new MergeError(
              409,
              "ORDER_NOT_UNPAID",
              `Đơn hàng ${label} đã có thanh toán, không thể gộp`,
            );
          }
        }

        if (
          (sourceOrder.userId === null && sourceOrder.qrApprovedAt === null) ||
          (targetOrder.userId === null && targetOrder.qrApprovedAt === null)
        ) {
          throw new MergeError(
            409,
            "QR_APPROVAL_PENDING",
            "Vui lòng duyệt đơn QR đang chờ trước khi gộp bàn",
          );
        }

        // 3. Move all non-CANCELLED items from source -> target
        const moved = await tx.orderItem.updateMany({
          where: {
            orderId: sourceOrder.id,
            status: { not: ItemStatus.CANCELLED },
          },
          data: { orderId: targetOrder.id },
        });

        // 4. Re-parent any unpaid split children of source onto target (keeps hierarchy consistent)
        await tx.order.updateMany({
          where: {
            splitParentOrderId: sourceOrder.id,
            status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
          },
          data: { splitParentOrderId: targetOrder.id },
        });

        // 5. Clean up source OrderTable bindings and optionally attach them onto targetOrder (G9)
        const sourceTableIds = [
          ...new Set([
            ...(sourceOrder.tableId ? [sourceOrder.tableId] : []),
            ...sourceOrder.orderTables.map((ot) => ot.tableId),
          ]),
        ].filter((tid) => tid !== targetOrder.tableId);

        await tx.orderTable.deleteMany({
          where: { orderId: sourceOrder.id },
        });

        if (targetOrder.tableId) {
          await tx.orderTable.upsert({
            where: {
              orderId_tableId: { orderId: targetOrder.id, tableId: targetOrder.tableId },
            },
            update: { isPrimary: true },
            create: {
              orderId: targetOrder.id,
              tableId: targetOrder.tableId,
              isPrimary: true,
            },
          });
        }

        if (keepSourceTableLinked && sourceTableIds.length > 0) {
          await tx.orderTable.createMany({
            data: sourceTableIds.map((tid) => ({
              orderId: targetOrder.id,
              tableId: tid,
              isPrimary: false,
            })),
            skipDuplicates: true,
          });
        }

        // 6. Mark source order cancelled & merged
        const updatedSource = await tx.order.update({
          where: { id: sourceOrder.id },
          data: {
            status: OrderStatus.CANCELLED,
            mergedIntoOrderId: targetOrder.id,
            totalAmount: 0,
            version: { increment: 1 },
          },
          include: ORDER_FULL_INCLUDE,
        });

        // 7. Recalculate target order totals
        const {
          computed,
          orderDiscount,
          surcharge,
          promoCode,
          appliedPromotions,
          finalGrandTotal,
        } = await calculateOrderTotalsInTx(tx, targetOrder.id);

        const remainingStatuses = (
          await tx.orderItem.findMany({
            where: { orderId: targetOrder.id, status: { not: ItemStatus.CANCELLED } },
            select: { status: true },
          })
        ).map((i) => i.status);

        const nextTargetStatus =
          remainingStatuses.length > 0 && remainingStatuses.every((s) => s === ItemStatus.SERVED)
            ? OrderStatus.SERVED
            : remainingStatuses.some(
                  (s) =>
                    s === ItemStatus.PREPARING ||
                    s === ItemStatus.READY ||
                    s === ItemStatus.SERVED,
                )
              ? OrderStatus.PREPARING
              : OrderStatus.PENDING;

        const updatedTarget = await tx.order.update({
          where: { id: targetOrder.id },
          data: {
            status: nextTargetStatus,
            totalAmount: finalGrandTotal,
            pricing: buildMergedOrderPricing(targetOrder.pricing, computed, {
              orderDiscount,
              surcharge,
              promoCode,
              appliedPromotions,
            }),
            version: { increment: 1 },
          },
          include: ORDER_FULL_INCLUDE,
        });

        // 8. Update source tables (either keep OCCUPIED when linked, or release if no active orders remain)
        let sourceTable: TableSnapshot | null = null;
        const affectedTables: TableSnapshot[] = [];

        if (keepSourceTableLinked) {
          for (const tid of sourceTableIds) {
            const kept = await tx.table.update({
              where: { id: tid },
              data: { status: TableStatus.OCCUPIED },
              select: { id: true, name: true, status: true, qrVersion: true },
            });
            affectedTables.push(kept);
            if (tid === sourceOrder.tableId) {
              sourceTable = kept;
            }
          }
        } else {
          for (const tid of sourceTableIds) {
            const remainingActive = await tx.order.count({
              where: {
                id: { not: sourceOrder.id },
                status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
                paymentStatus: { not: PayStatus.PAID },
                OR: [{ tableId: tid }, { orderTables: { some: { tableId: tid } } }],
              },
            });
            if (remainingActive === 0) {
              const released = await tx.table.update({
                where: { id: tid },
                data: { status: TableStatus.AVAILABLE, qrVersion: { increment: 1 } },
                select: { id: true, name: true, status: true, qrVersion: true },
              });
              affectedTables.push(released);
              if (tid === sourceOrder.tableId) {
                sourceTable = released;
              }
            } else if (tid === sourceOrder.tableId) {
              const src = lockedTableById.get(tid);
              sourceTable = src
                ? { id: src.id, name: src.name, status: src.status, qrVersion: src.qrVersion }
                : null;
            }
          }
        }

        let targetTable: TableSnapshot | null = null;
        if (targetOrder.tableId) {
          targetTable = await tx.table.update({
            where: { id: targetOrder.tableId },
            data: { status: TableStatus.OCCUPIED },
            select: { id: true, name: true, status: true, qrVersion: true },
          });
        }

        await tx.auditLog.create({
          data: {
            branchId: targetOrder.branchId,
            userId: auth.userId,
            action: "table.merge",
            entity: "Order",
            entityId: targetOrder.id,
            oldValue: {
              sourceOrderId: sourceOrder.id,
              sourceTableId: sourceOrder.tableId,
              sourceTableIds,
              sourceTotalAmount: Number(sourceOrder.totalAmount),
              targetTotalAmount: Number(targetOrder.totalAmount),
              sourceVersion: sourceOrder.version,
              targetVersion: targetOrder.version,
            },
            newValue: {
              targetOrderId: targetOrder.id,
              targetTableId: targetOrder.tableId,
              movedItemCount: moved.count,
              targetTotalAmount: finalGrandTotal,
              keepSourceTableLinked,
              sourceTableReleased: sourceTable?.status === TableStatus.AVAILABLE,
            },
          },
        });

        return {
          source: updatedSource,
          target: updatedTarget,
          movedItemCount: moved.count,
          sourceTable,
          targetTable,
          affectedTables,
          sourceTableIds,
        };
      }),
    );

    const serializedSource = serializeOrder(result.source);
    const serializedTarget = serializeOrder(result.target);

    emitOrderToAllRooms(serializedTarget, result.sourceTableIds);
    emitOrderToAllRooms(serializedSource, serializedTarget.tableId ? [serializedTarget.tableId] : []);

    const emittedTableIds = new Set<string>();
    for (const table of result.affectedTables) {
      emittedTableIds.add(table.id);
      emitTableUpdated(serializedTarget.branchId, table);
    }
    if (result.sourceTable && !emittedTableIds.has(result.sourceTable.id)) {
      emittedTableIds.add(result.sourceTable.id);
      emitTableUpdated(serializedTarget.branchId, result.sourceTable);
    }
    if (result.targetTable && !emittedTableIds.has(result.targetTable.id)) {
      emitTableUpdated(serializedTarget.branchId, result.targetTable);
    }

    return Response.json({
      targetOrder: serializedTarget,
      sourceOrder: serializedSource,
      movedItemCount: result.movedItemCount,
      sourceTable: result.sourceTable,
      targetTable: result.targetTable,
    });
  } catch (error) {
    if (error instanceof MergeError) {
      return Response.json(
        {
          error: error.message,
          code: error.code,
          ...(error.details ? { details: error.details } : {}),
        },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "POST /api/pos/tables/merge");
  }
}
