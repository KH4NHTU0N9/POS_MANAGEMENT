import { ItemStatus, OrderStatus, PayStatus, Prisma, TableStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { withSerializableRetry } from "@/lib/db-retry";
import { toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { emitBranchEvent, emitTableEvent, getIO } from "@/lib/realtime";
import {
  buildMergedOrderPricing,
  calculateOrderTotalsInTx,
  emitOrderRealtime,
  ORDER_FULL_INCLUDE,
  releaseAllOrderTablesInTx,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const OrderIdSchema = z.string().uuid();

const TransferItemsBodySchema = z.object({
  targetOrderId: z.string().uuid("Mã đơn hàng đích không hợp lệ"),
  items: z
    .array(
      z.object({
        orderItemId: z.string().uuid("Mã món không hợp lệ"),
        quantity: z.number().finite().min(0.001).max(500).optional(),
      }),
    )
    .min(1, "Cần chọn ít nhất 1 món để chuyển")
    .max(100),
  expectedVersion: z.number().int().min(0).optional(),
});

type ReleasedTableSnapshot = {
  id: string;
  branchId: string;
  name: string;
  group: string;
  capacity: number;
  status: TableStatus;
  qrVersion: number;
};

class TransferItemsError extends Error {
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
    this.name = "TransferItemsError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function rollupOrderStatus(statuses: ItemStatus[], fallback: OrderStatus): OrderStatus {
  if (statuses.length === 0) return fallback;
  if (statuses.every((s) => s === ItemStatus.SERVED)) return OrderStatus.SERVED;
  if (
    statuses.some(
      (s) => s === ItemStatus.PREPARING || s === ItemStatus.READY || s === ItemStatus.SERVED,
    )
  ) {
    return OrderStatus.PREPARING;
  }
  return OrderStatus.PENDING;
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

function emitTableUpdated(table: ReleasedTableSnapshot) {
  const io = getIO();
  if (io) {
    io.to(`branch:${table.branchId}`)
      .to(`branch:${table.branchId}:pos`)
      .to(`branch:${table.branchId}:kds`)
      .to(`table:${table.id}`)
      .emit("table:updated", table);
  } else {
    emitBranchEvent(table.branchId, "table:updated", table);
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

    const { orderId: sourceOrderId } = await ctx.params;
    if (!OrderIdSchema.safeParse(sourceOrderId).success) {
      return Response.json(
        { error: "Invalid orderId", code: "VALIDATION_ERROR" },
        { status: 400 },
      );
    }

    const parsedBody = await parseJsonBody(request, TransferItemsBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const { targetOrderId } = body;

    if (sourceOrderId === targetOrderId) {
      return Response.json(
        { error: "Đơn hàng đích phải khác đơn hàng nguồn", code: "SAME_ORDER" },
        { status: 400 },
      );
    }

    const ipAddress = getClientIp(request);

    const txResult = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        // 1. Lock both Order rows in deterministic ascending ID order FOR UPDATE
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
            include: {
              items: {
                orderBy: { createdAt: "asc" },
                include: {
                  itemModifiers: { orderBy: { id: "asc" } },
                  variant: {
                    select: {
                      id: true,
                      product: {
                        select: {
                          id: true,
                          name: true,
                          allowDecimalQty: true,
                        },
                      },
                    },
                  },
                },
              },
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
            },
          }),
        ]);

        if (!sourceOrder || !targetOrder) {
          throw new TransferItemsError(
            404,
            "NOT_FOUND",
            "Không tìm thấy đơn hàng nguồn hoặc đơn hàng đích",
          );
        }

        for (const o of [sourceOrder, targetOrder]) {
          if (
            !isBranchScopeAllowed({
              role: auth.role,
              userBranchId: auth.branchId,
              requestedBranchId: o.branchId,
            })
          ) {
            throw new TransferItemsError(403, "FORBIDDEN", "Forbidden");
          }
        }

        if (sourceOrder.branchId !== targetOrder.branchId) {
          throw new TransferItemsError(
            400,
            "CROSS_BRANCH_TRANSFER",
            "Không thể chuyển món giữa hai chi nhánh khác nhau",
          );
        }

        if (
          body.expectedVersion !== undefined &&
          sourceOrder.version !== body.expectedVersion
        ) {
          throw new TransferItemsError(
            409,
            "ORDER_VERSION_CONFLICT",
            "Đơn hàng nguồn đã thay đổi, vui lòng tải lại trước khi chuyển món",
            {
              currentVersion: sourceOrder.version,
              expectedVersion: body.expectedVersion,
            },
          );
        }

        for (const [label, o] of [
          ["nguồn", sourceOrder],
          ["đích", targetOrder],
        ] as const) {
          if (o.status === OrderStatus.COMPLETED || o.status === OrderStatus.CANCELLED) {
            throw new TransferItemsError(
              409,
              "ORDER_CLOSED",
              `Đơn hàng ${label} đã hoàn tất hoặc đã hủy, không thể chuyển món`,
            );
          }
          if (o.paymentStatus !== PayStatus.UNPAID) {
            throw new TransferItemsError(
              409,
              "ORDER_NOT_UNPAID",
              `Đơn hàng ${label} đã có thanh toán, chỉ có thể chuyển món giữa các đơn UNPAID`,
            );
          }
        }

        if (
          (sourceOrder.userId === null && sourceOrder.qrApprovedAt === null) ||
          (targetOrder.userId === null && targetOrder.qrApprovedAt === null)
        ) {
          throw new TransferItemsError(
            409,
            "QR_APPROVAL_PENDING",
            "Vui lòng duyệt đơn QR đang chờ trước khi chuyển món",
          );
        }

        // 2. Validate & aggregate requested item transfers
        const activeSourceItems = sourceOrder.items.filter(
          (item) => item.status !== ItemStatus.CANCELLED,
        );
        const activeById = new Map(activeSourceItems.map((item) => [item.id, item]));

        const requestedQtyByItemId = new Map<string, number>();
        for (const req of body.items) {
          const existing = activeById.get(req.orderItemId);
          if (!existing) {
            throw new TransferItemsError(
              400,
              "INVALID_TRANSFER_ITEM",
              `Món (${req.orderItemId}) không thuộc đơn nguồn hoặc đã bị hủy`,
            );
          }
          const existingQty = toNumber(existing.quantity, 0);
          const addQty = req.quantity !== undefined ? req.quantity : existingQty;
          const nextTotal = (requestedQtyByItemId.get(req.orderItemId) ?? 0) + addQty;
          requestedQtyByItemId.set(req.orderItemId, Number(nextTotal.toFixed(3)));
        }

        for (const [reqItemId, reqQty] of requestedQtyByItemId.entries()) {
          const existing = activeById.get(reqItemId)!;
          const existingQty = toNumber(existing.quantity, 0);
          if (reqQty <= 0 || reqQty > existingQty + 1e-9) {
            throw new TransferItemsError(
              400,
              "INVALID_TRANSFER_QUANTITY",
              `Số lượng chuyển (${reqQty}) vượt quá số lượng hiện có (${existingQty})`,
              { orderItemId: reqItemId, requestedQuantity: reqQty, existingQuantity: existingQty },
            );
          }
          const isFullMove = Math.abs(reqQty - existingQty) <= 1e-6;
          if (!isFullMove && !existing.variant.product.allowDecimalQty && !Number.isInteger(reqQty)) {
            throw new TransferItemsError(
              400,
              "INTEGER_QTY_REQUIRED",
              `Món "${existing.variant.product.name}" chỉ cho phép chuyển theo số nguyên`,
              { orderItemId: reqItemId, requestedQuantity: reqQty },
            );
          }
        }

        // 3. Execute whole-item moves or partial-item splits with OrderItemModifier cloning
        const transferAuditDetails: Array<{
          orderItemId: string;
          quantity: number;
          split: boolean;
        }> = [];

        for (const [reqItemId, reqQty] of requestedQtyByItemId.entries()) {
          const existing = activeById.get(reqItemId)!;
          const existingQty = toNumber(existing.quantity, 0);
          const isFullMove = Math.abs(reqQty - existingQty) <= 1e-6;

          if (isFullMove) {
            await tx.orderItem.update({
              where: { id: existing.id },
              data: { orderId: targetOrder.id },
            });
            transferAuditDetails.push({
              orderItemId: existing.id,
              quantity: existingQty,
              split: false,
            });
          } else {
            const remainingQty = Number((existingQty - reqQty).toFixed(3));
            const movedQty = Number(reqQty.toFixed(3));
            if (remainingQty <= 0 || movedQty <= 0) {
              throw new TransferItemsError(
                400,
                "INVALID_TRANSFER_QUANTITY",
                "Số lượng còn lại sau khi tách phải lớn hơn 0",
              );
            }

            await tx.orderItem.update({
              where: { id: existing.id },
              data: { quantity: remainingQty },
            });

            await tx.orderItem.create({
              data: {
                orderId: targetOrder.id,
                variantId: existing.variantId,
                quantity: movedQty,
                unitPrice: existing.unitPrice,
                modifiers:
                  existing.modifiers !== null
                    ? (existing.modifiers as Prisma.InputJsonValue)
                    : Prisma.JsonNull,
                status: existing.status,
                note: existing.note,
                course: existing.course,
                holdState: existing.holdState,
                firedAt: existing.firedAt,
                seatLabel: existing.seatLabel,
                isTimedService: existing.isTimedService,
                startedAt: existing.startedAt,
                endedAt: existing.endedAt,
                pausedAt: existing.pausedAt,
                pausedSeconds: existing.pausedSeconds,
                ...(existing.itemModifiers.length > 0
                  ? {
                      itemModifiers: {
                        create: existing.itemModifiers.map((mod) => ({
                          modifierOptionId: mod.modifierOptionId,
                          nameSnapshot: mod.nameSnapshot,
                          extraPriceSnapshot: mod.extraPriceSnapshot,
                        })),
                      },
                    }
                  : {}),
              },
            });

            transferAuditDetails.push({
              orderItemId: existing.id,
              quantity: movedQty,
              split: true,
            });
          }
        }

        // 4. Recalculate target order totals & roll up status
        const [targetCalc, targetActiveItems, sourceRemainingItems] = await Promise.all([
          calculateOrderTotalsInTx(tx, targetOrder.id),
          tx.orderItem.findMany({
            where: { orderId: targetOrder.id, status: { not: ItemStatus.CANCELLED } },
            select: { status: true },
          }),
          tx.orderItem.findMany({
            where: { orderId: sourceOrder.id, status: { not: ItemStatus.CANCELLED } },
            select: { status: true },
          }),
        ]);

        const nextTargetStatus = rollupOrderStatus(
          targetActiveItems.map((i) => i.status),
          targetOrder.status,
        );

        const updatedTarget = await tx.order.update({
          where: { id: targetOrder.id },
          data: {
            status: nextTargetStatus,
            totalAmount: targetCalc.finalGrandTotal,
            pricing: buildMergedOrderPricing(targetOrder.pricing, targetCalc.computed, {
              orderDiscount: targetCalc.orderDiscount,
              surcharge: targetCalc.surcharge,
              promoCode: targetCalc.promoCode,
              appliedPromotions: targetCalc.appliedPromotions,
            }),
            version: { increment: 1 },
          },
          include: ORDER_FULL_INCLUDE,
        });

        // 5. Update or auto-cancel source order if 0 active items remain
        let sourceCancelled = false;
        let releasedTables: ReleasedTableSnapshot[] = [];
        let updatedSource: Prisma.OrderGetPayload<{ include: typeof ORDER_FULL_INCLUDE }>;

        if (sourceRemainingItems.length === 0) {
          sourceCancelled = true;

          await tx.order.updateMany({
            where: {
              splitParentOrderId: sourceOrder.id,
              status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
            },
            data: { splitParentOrderId: targetOrder.id },
          });

          updatedSource = await tx.order.update({
            where: { id: sourceOrder.id },
            data: {
              status: OrderStatus.CANCELLED,
              totalAmount: 0,
              mergedIntoOrderId: targetOrder.id,
              version: { increment: 1 },
            },
            include: ORDER_FULL_INCLUDE,
          });

          releasedTables = await releaseAllOrderTablesInTx(
            tx,
            sourceOrder.id,
            sourceOrder.tableId,
          );
        } else {
          const sourceCalc = await calculateOrderTotalsInTx(tx, sourceOrder.id);
          const nextSourceStatus = rollupOrderStatus(
            sourceRemainingItems.map((i) => i.status),
            sourceOrder.status,
          );

          updatedSource = await tx.order.update({
            where: { id: sourceOrder.id },
            data: {
              status: nextSourceStatus,
              totalAmount: sourceCalc.finalGrandTotal,
              pricing: buildMergedOrderPricing(sourceOrder.pricing, sourceCalc.computed, {
                orderDiscount: sourceCalc.orderDiscount,
                surcharge: sourceCalc.surcharge,
                promoCode: sourceCalc.promoCode,
                appliedPromotions: sourceCalc.appliedPromotions,
              }),
              version: { increment: 1 },
            },
            include: ORDER_FULL_INCLUDE,
          });
        }

        await tx.auditLog.create({
          data: {
            branchId: sourceOrder.branchId,
            userId: auth.userId,
            action: "order.transfer_items",
            entity: "Order",
            entityId: sourceOrder.id,
            oldValue: {
              sourceOrderId: sourceOrder.id,
              sourceTotalAmount: toNumber(sourceOrder.totalAmount, 0),
              sourceVersion: sourceOrder.version,
              targetOrderId: targetOrder.id,
              targetTotalAmount: toNumber(targetOrder.totalAmount, 0),
              targetVersion: targetOrder.version,
            },
            newValue: {
              targetOrderId: targetOrder.id,
              transferredItems: transferAuditDetails,
              sourceCancelled,
              sourceTotalAmount: toNumber(updatedSource.totalAmount, 0),
              targetTotalAmount: toNumber(updatedTarget.totalAmount, 0),
              releasedTableIds: releasedTables.map((t) => t.id),
            },
            ipAddress,
          },
        });

        return {
          sourceOrder: updatedSource,
          targetOrder: updatedTarget,
          sourceCancelled,
          releasedTables,
        };
      }),
    );

    const serializedSource = serializeOrder(txResult.sourceOrder);
    const serializedTarget = serializeOrder(txResult.targetOrder);

    emitOrderToAllRooms(
      serializedSource,
      serializedTarget.tableId ? [serializedTarget.tableId] : [],
    );
    emitOrderToAllRooms(
      serializedTarget,
      serializedSource.tableId ? [serializedSource.tableId] : [],
    );
    for (const table of txResult.releasedTables) {
      emitTableUpdated(table);
    }

    return Response.json({
      sourceOrder: serializedSource,
      targetOrder: serializedTarget,
      sourceCancelled: txResult.sourceCancelled,
      releasedTables: txResult.releasedTables,
    });
  } catch (error) {
    if (error instanceof TransferItemsError) {
      return Response.json(
        {
          error: error.message,
          code: error.code,
          ...(error.details ? { details: error.details } : {}),
        },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "POST /api/pos/orders/[orderId]/transfer-items");
  }
}
