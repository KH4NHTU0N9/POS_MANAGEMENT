import { OrderStatus, OverrideAction, PayStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { consumeOverrideApproval, OverrideError } from "@/lib/auth/override";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { canAsync } from "@/lib/auth/rbac";
import { withSerializableRetry } from "@/lib/db-retry";
import { toNumber } from "@/lib/format";
import { mapPrismaError } from "@/lib/http";
import { posError, posSuccess } from "@/lib/pos/http";
import type { DiscountInput } from "@/lib/pos/pricing";
import {
  buildMergedOrderPricing,
  calculateOrderTotalsInTx,
  DiscountSchema,
  emitOrderRealtime,
  ORDER_FULL_INCLUDE,
  PromotionCodeError,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const OrderIdSchema = z.string().uuid();

const RecalculateBodySchema = z
  .object({
    orderDiscount: DiscountSchema.optional(),
    discount: DiscountSchema.optional(),
    surcharge: z.number().finite().min(0).optional(),
    promoCode: z.string().trim().max(64).nullable().optional(),
    clearPromo: z.boolean().optional(),
    expectedVersion: z.number().int().min(0).optional(),
    overrideToken: z.string().trim().min(1).optional(),
  })
  .strict();

class RecalculateError extends Error {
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
    this.name = "RecalculateError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function isNonZeroDiscount(discount: DiscountInput | undefined): boolean {
  return Boolean(discount && discount.type !== "NONE" && discount.value > 0);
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
      return posError("VALIDATION_ERROR", "Invalid orderId", 400);
    }

    let body: z.infer<typeof RecalculateBodySchema> = {};
    const rawText = (await request.text()).trim();
    if (rawText.length > 0) {
      let json: unknown;
      try {
        json = JSON.parse(rawText);
      } catch {
        return posError("VALIDATION_ERROR", "Invalid JSON payload", 400);
      }
      const parsed = RecalculateBodySchema.safeParse(json);
      if (!parsed.success) {
        return posError("VALIDATION_ERROR", "Invalid payload", 400, parsed.error.flatten());
      }
      body = parsed.data;
    }

    const requestedOrderDiscount = body.orderDiscount ?? body.discount;
    const ipAddress = getClientIp(request);

    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
        );
        if (lockedRows.length === 0) {
          throw new RecalculateError(404, "NOT_FOUND", "Order not found");
        }

        const order = await tx.order.findUnique({
          where: { id: orderId },
          select: {
            id: true,
            branchId: true,
            status: true,
            paymentStatus: true,
            totalAmount: true,
            pricing: true,
            version: true,
          },
        });
        if (!order) {
          throw new RecalculateError(404, "NOT_FOUND", "Order not found");
        }

        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: order.branchId,
          })
        ) {
          throw new RecalculateError(403, "FORBIDDEN", "Forbidden");
        }

        if (
          order.status === OrderStatus.COMPLETED ||
          order.status === OrderStatus.CANCELLED ||
          order.paymentStatus === PayStatus.PAID
        ) {
          throw new RecalculateError(
            409,
            "CONFLICT",
            "Closed or paid order cannot be recalculated",
          );
        }

        if (body.expectedVersion !== undefined && order.version !== body.expectedVersion) {
          throw new RecalculateError(
            409,
            "ORDER_VERSION_CONFLICT",
            "Đơn hàng đã thay đổi, vui lòng tải lại trước khi tính lại giá",
            {
              currentVersion: order.version,
              expectedVersion: body.expectedVersion,
            },
          );
        }

        // Enforce discount.override or OverrideApproval(DISCOUNT_OVERRIDE) for non-NONE manual orderDiscount
        let discountApprovedByUserId: string | null = null;
        let overrideApprovalId: string | null = null;

        if (isNonZeroDiscount(requestedOrderDiscount)) {
          if (body.overrideToken) {
            const consumed = await consumeOverrideApproval(tx, {
              overrideToken: body.overrideToken,
              branchId: order.branchId,
              action: OverrideAction.DISCOUNT_OVERRIDE,
              resourceType: "Order",
              resourceId: order.id,
            });
            discountApprovedByUserId = consumed.approvedByUserId;
            overrideApprovalId = consumed.id;
          } else if (await canAsync(auth.role, "discount.override")) {
            discountApprovedByUserId = auth.userId;
          } else {
            throw new RecalculateError(
              403,
              "OVERRIDE_REQUIRED",
              "Cần quyền giảm giá hoặc mã PIN quản lý phê duyệt",
              { action: OverrideAction.DISCOUNT_OVERRIDE },
            );
          }
        }

        const {
          computed,
          orderDiscount,
          surcharge,
          serviceChargeRate,
          serviceChargeAmount,
          promotionDiscount,
          appliedPromotions,
          promoCode,
          taxInclusive,
          discountOverrideThresholdPct,
          finalGrandTotal,
        } = await calculateOrderTotalsInTx(tx, order.id, {
          orderDiscount: requestedOrderDiscount,
          surcharge: body.surcharge,
          promoCode: body.promoCode,
          clearPromo: body.clearPromo,
        });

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
            action: "order.pricing_recalculate",
            entity: "Order",
            entityId: order.id,
            oldValue: {
              totalAmount: toNumber(order.totalAmount, 0),
              version: order.version,
            },
            newValue: {
              totalAmount: finalGrandTotal,
              version: updatedOrder.version,
              orderDiscount,
              surcharge,
              promoCode,
              promotionDiscount,
              serviceChargeAmount,
              taxTotal: computed.taxTotal,
              discountApprovedByUserId,
              overrideApprovalId,
            },
            ipAddress,
          },
        });

        return {
          totals: {
            ...computed,
            orderDiscount,
            surcharge,
            serviceChargeRate,
            serviceChargeAmount,
            promotionDiscount,
            appliedPromotions,
            promoCode,
            taxInclusive,
            discountOverrideThresholdPct,
            grandTotal: finalGrandTotal,
          },
          order: updatedOrder,
        };
      }),
    );

    const serialized = serializeOrder(result.order);
    emitOrderRealtime("order:updated", serialized);

    return posSuccess({ totals: result.totals, order: serialized });
  } catch (error) {
    if (error instanceof OverrideError) {
      return Response.json(
        {
          success: false,
          code: error.code,
          error: error.message,
          meta: { serverTime: new Date().toISOString() },
        },
        { status: error.status },
      );
    }
    if (error instanceof PromotionCodeError) {
      return Response.json(
        {
          success: false,
          code: error.code,
          error: error.message,
          details: { promoCode: error.promoCode },
          meta: { serverTime: new Date().toISOString() },
        },
        { status: error.status },
      );
    }
    if (error instanceof RecalculateError) {
      return Response.json(
        {
          success: false,
          code: error.code,
          error: error.message,
          details: error.details ?? null,
          meta: { serverTime: new Date().toISOString() },
        },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "POST /api/pos/orders/[orderId]/pricing/recalculate");
  }
}
