import {
  ItemStatus,
  OrderStatus,
  PayStatus,
  Prisma,
  ProductType,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { withSerializableRetry } from "@/lib/db-retry";
import { toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { posError } from "@/lib/pos/http";
import { calculateTimedServiceCharge } from "@/lib/pos/timed-service";
import { emitBranchEvent, emitOrderEvent, emitTableEvent, getIO } from "@/lib/realtime";
import {
  buildMergedOrderPricing,
  calculateOrderTotalsInTx,
  ORDER_FULL_INCLUDE,
  resolvePricesMapInTx,
  serializeOrder,
  serializeOrderItem,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const ItemIdSchema = z.string().uuid();

const TimerActionBodySchema = z
  .object({
    action: z.enum(["START", "PAUSE", "RESUME", "STOP"]),
    expectedVersion: z.number().int().min(0).optional(),
  })
  .strict();

class TimerRouteError extends Error {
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
    this.name = "TimerRouteError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function POST(
  request: Request,
  ctx: { params: Promise<{ itemId: string }> },
) {
  try {
    const guard = await requirePermission("order.write");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const { itemId } = await ctx.params;
    if (!ItemIdSchema.safeParse(itemId).success) {
      return posError("VALIDATION_ERROR", "Invalid itemId", 400);
    }

    const parsedBody = await parseJsonBody(request, TimerActionBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const { action, expectedVersion } = parsedBody.data;
    const ipAddress = getClientIp(request);

    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lookupItem = await tx.orderItem.findUnique({
          where: { id: itemId },
          select: {
            id: true,
            orderId: true,
            order: { select: { branchId: true } },
          },
        });
        if (!lookupItem) {
          throw new TimerRouteError(404, "NOT_FOUND", "Không tìm thấy dòng dịch vụ");
        }

        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: lookupItem.order.branchId,
          })
        ) {
          throw new TimerRouteError(403, "FORBIDDEN", "Forbidden");
        }

        await tx.$queryRaw(
          Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${lookupItem.orderId} FOR UPDATE`,
        );

        const [order, item] = await Promise.all([
          tx.order.findUnique({
            where: { id: lookupItem.orderId },
            select: {
              id: true,
              branchId: true,
              tableId: true,
              status: true,
              paymentStatus: true,
              totalAmount: true,
              pricing: true,
              version: true,
            },
          }),
          tx.orderItem.findUnique({
            where: { id: itemId },
            include: {
              variant: { include: { product: true } },
              itemModifiers: true,
            },
          }),
        ]);

        if (!order || !item) {
          throw new TimerRouteError(404, "NOT_FOUND", "Không tìm thấy đơn hàng hoặc dòng dịch vụ");
        }

        if (
          order.status === OrderStatus.COMPLETED ||
          order.status === OrderStatus.CANCELLED ||
          order.paymentStatus === PayStatus.PAID
        ) {
          throw new TimerRouteError(
            409,
            "ORDER_CLOSED",
            "Đơn hàng đã thanh toán, hoàn tất hoặc đã hủy",
          );
        }

        if (expectedVersion !== undefined && order.version !== expectedVersion) {
          throw new TimerRouteError(
            409,
            "ORDER_VERSION_CONFLICT",
            "Đơn hàng đã thay đổi, vui lòng tải lại trước khi thao tác bộ đếm",
            {
              currentVersion: order.version,
              expectedVersion,
            },
          );
        }

        if (item.status === ItemStatus.CANCELLED) {
          throw new TimerRouteError(409, "ITEM_CANCELLED", "Dịch vụ đã bị hủy");
        }

        const isTimed =
          item.isTimedService || item.variant.product.productType === ProductType.TIMED_SERVICE;
        if (!isTimed) {
          throw new TimerRouteError(
            400,
            "NOT_TIMED_SERVICE",
            "Món này không phải dịch vụ tính giờ",
          );
        }

        const now = new Date();
        const oldSnapshot = {
          startedAt: item.startedAt ? item.startedAt.toISOString() : null,
          endedAt: item.endedAt ? item.endedAt.toISOString() : null,
          pausedAt: item.pausedAt ? item.pausedAt.toISOString() : null,
          pausedSeconds: item.pausedSeconds,
          unitPrice: toNumber(item.unitPrice, 0),
        };

        let hourlyRate =
          item.variant.product.hourlyRate !== null &&
          item.variant.product.hourlyRate !== undefined
            ? Math.max(0, toNumber(item.variant.product.hourlyRate, 0))
            : null;
        if (hourlyRate === null) {
          const priceMap = await resolvePricesMapInTx(tx, order.branchId, [item.variantId]);
          hourlyRate = priceMap.get(item.variantId) ?? 0;
        }

        const modExtra = Array.isArray(item.itemModifiers)
          ? item.itemModifiers.reduce(
              (sum, mod) => sum + Math.max(0, toNumber(mod.extraPriceSnapshot, 0)),
              0,
            )
          : 0;

        let updateData: Prisma.OrderItemUpdateInput;
        let nextStartedAt = item.startedAt;
        let nextEndedAt = item.endedAt;
        let nextPausedAt = item.pausedAt;
        let nextPausedSeconds = item.pausedSeconds;

        switch (action) {
          case "START": {
            if (item.endedAt) {
              throw new TimerRouteError(
                409,
                "TIMER_ALREADY_STOPPED",
                "Bộ đếm đã chốt giờ trước đó, không thể bắt đầu lại",
              );
            }
            if (item.startedAt) {
              throw new TimerRouteError(
                409,
                item.pausedAt ? "TIMER_ALREADY_PAUSED" : "TIMER_ALREADY_RUNNING",
                item.pausedAt
                  ? "Bộ đếm đang tạm dừng, hãy chọn Tiếp tục"
                  : "Bộ đếm đang chạy",
              );
            }
            nextStartedAt = now;
            nextEndedAt = null;
            nextPausedAt = null;
            nextPausedSeconds = 0;
            updateData = {
              startedAt: now,
              endedAt: null,
              pausedAt: null,
              pausedSeconds: 0,
              isTimedService: true,
            };
            break;
          }
          case "PAUSE": {
            if (!item.startedAt) {
              throw new TimerRouteError(409, "TIMER_NOT_STARTED", "Bộ đếm chưa bắt đầu");
            }
            if (item.endedAt) {
              throw new TimerRouteError(409, "TIMER_ALREADY_STOPPED", "Bộ đếm đã chốt giờ");
            }
            if (item.pausedAt) {
              throw new TimerRouteError(409, "TIMER_ALREADY_PAUSED", "Bộ đếm đang tạm dừng");
            }
            nextPausedAt = now;
            updateData = { pausedAt: now };
            break;
          }
          case "RESUME": {
            if (!item.startedAt) {
              throw new TimerRouteError(409, "TIMER_NOT_STARTED", "Bộ đếm chưa bắt đầu");
            }
            if (item.endedAt) {
              throw new TimerRouteError(409, "TIMER_ALREADY_STOPPED", "Bộ đếm đã chốt giờ");
            }
            if (!item.pausedAt) {
              throw new TimerRouteError(409, "TIMER_NOT_PAUSED", "Bộ đếm chưa tạm dừng");
            }
            const delta = Math.max(
              0,
              Math.floor((now.getTime() - item.pausedAt.getTime()) / 1000),
            );
            nextPausedAt = null;
            nextPausedSeconds = item.pausedSeconds + delta;
            updateData = {
              pausedAt: null,
              pausedSeconds: nextPausedSeconds,
            };
            break;
          }
          case "STOP": {
            if (!item.startedAt) {
              throw new TimerRouteError(409, "TIMER_NOT_STARTED", "Bộ đếm chưa bắt đầu");
            }
            if (item.endedAt) {
              throw new TimerRouteError(409, "TIMER_ALREADY_STOPPED", "Bộ đếm đã chốt giờ");
            }
            const extraPause = item.pausedAt
              ? Math.max(0, Math.floor((now.getTime() - item.pausedAt.getTime()) / 1000))
              : 0;
            nextPausedAt = null;
            nextEndedAt = now;
            nextPausedSeconds = item.pausedSeconds + extraPause;

            const stopCharge = calculateTimedServiceCharge({
              startedAt: item.startedAt,
              endedAt: now,
              pausedAt: null,
              pausedSeconds: nextPausedSeconds,
              hourlyRate,
              billingUnitMinutes: item.variant.product.billingUnitMinutes,
              minChargeMinutes: item.variant.product.minChargeMinutes,
              roundingMinutes: item.variant.product.roundingMinutes,
              now,
            });
            updateData = {
              endedAt: now,
              pausedAt: null,
              pausedSeconds: nextPausedSeconds,
              isTimedService: true,
              unitPrice: stopCharge.totalAmount + modExtra,
            };
            break;
          }
        }

        await tx.orderItem.update({
          where: { id: item.id },
          data: updateData,
        });

        const charge = calculateTimedServiceCharge({
          startedAt: nextStartedAt,
          endedAt: nextEndedAt,
          pausedAt: nextPausedAt,
          pausedSeconds: nextPausedSeconds,
          hourlyRate,
          billingUnitMinutes: item.variant.product.billingUnitMinutes,
          minChargeMinutes: item.variant.product.minChargeMinutes,
          roundingMinutes: item.variant.product.roundingMinutes,
          now,
        });

        const {
          computed,
          orderDiscount,
          surcharge,
          promoCode,
          appliedPromotions,
          finalGrandTotal,
        } = await calculateOrderTotalsInTx(tx, order.id, { now });

        const updatedOrder = await tx.order.update({
          where: { id: order.id },
          data: {
            totalAmount: finalGrandTotal,
            version: { increment: 1 },
            pricing: buildMergedOrderPricing(order.pricing, computed, {
              orderDiscount,
              surcharge,
              promoCode,
              appliedPromotions,
            }),
          },
          include: ORDER_FULL_INCLUDE,
        });

        await tx.auditLog.create({
          data: {
            branchId: order.branchId,
            userId: auth.userId,
            action: "order_item.timer",
            entity: "OrderItem",
            entityId: item.id,
            oldValue: oldSnapshot,
            newValue: {
              orderId: order.id,
              action,
              startedAt: nextStartedAt ? nextStartedAt.toISOString() : null,
              endedAt: nextEndedAt ? nextEndedAt.toISOString() : null,
              pausedAt: nextPausedAt ? nextPausedAt.toISOString() : null,
              pausedSeconds: nextPausedSeconds,
              charge,
              orderTotalAmount: finalGrandTotal,
              orderVersion: updatedOrder.version,
            },
            ipAddress,
          },
        });

        return {
          order: updatedOrder,
          charge,
          serverTime: now.toISOString(),
        };
      }),
    );

    const serializedOrder = serializeOrder(result.order);
    const updatedItemRaw = result.order.items.find((i) => i.id === itemId);
    const serializedItem = updatedItemRaw ? serializeOrderItem(updatedItemRaw) : null;

    const timerEventPayload = {
      orderId: serializedOrder.id,
      branchId: serializedOrder.branchId,
      tableId: serializedOrder.tableId,
      itemId,
      action,
      item: serializedItem,
      charge: result.charge,
      orderTotalAmount: serializedOrder.totalAmount,
      orderVersion: serializedOrder.version,
      serverTime: result.serverTime,
    };

    const io = getIO();
    if (io) {
      let broadcast = io
        .to(`branch:${serializedOrder.branchId}:pos`)
        .to(`branch:${serializedOrder.branchId}`)
        .to(`order:${serializedOrder.id}`);
      if (serializedOrder.tableId) {
        broadcast = broadcast.to(`table:${serializedOrder.tableId}`);
      }
      broadcast.emit("item:timer_updated", timerEventPayload);
      broadcast.emit("order:updated", serializedOrder);
    } else {
      emitBranchEvent(serializedOrder.branchId, "item:timer_updated", timerEventPayload);
      emitOrderEvent(serializedOrder.id, "item:timer_updated", timerEventPayload);
      emitBranchEvent(serializedOrder.branchId, "order:updated", serializedOrder);
      emitOrderEvent(serializedOrder.id, "order:updated", serializedOrder);
      if (serializedOrder.tableId) {
        emitTableEvent(serializedOrder.tableId, "item:timer_updated", timerEventPayload);
        emitTableEvent(serializedOrder.tableId, "order:updated", serializedOrder);
      }
    }

    return Response.json({
      success: true,
      data: {
        item: serializedItem,
        order: serializedOrder,
        charge: result.charge,
      },
      meta: {
        serverTime: result.serverTime,
      },
    });
  } catch (error) {
    if (error instanceof TimerRouteError) {
      return posError(error.code, error.message, error.status, error.details);
    }
    return mapPrismaError(error, "POST /api/pos/order-items/[itemId]/timer");
  }
}
