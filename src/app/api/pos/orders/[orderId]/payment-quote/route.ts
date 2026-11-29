import { OrderStatus, PaymentStatus, PayStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { toNumber } from "@/lib/format";
import { mapPrismaError } from "@/lib/http";
import { requirePosPermission } from "@/lib/pos/auth";
import { posError, posSuccess } from "@/lib/pos/http";
import {
  calculateOrderTotalsInTx,
  DiscountSchema,
  PromotionCodeError,
  type OrderPricingOverrides,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const OrderIdSchema = z.string().uuid();

const QuoteBodySchema = z
  .object({
    promoCode: z.string().trim().max(64).nullable().optional(),
    clearPromo: z.boolean().optional(),
    orderDiscount: DiscountSchema.optional(),
    discount: DiscountSchema.optional(),
    surcharge: z.number().finite().min(0).optional(),
    customerTier: z.string().trim().max(64).nullable().optional(),
    autoApplyPromotions: z.boolean().optional(),
  })
  .strict();

function parseGetOverrides(request: Request):
  | { ok: true; overrides: OrderPricingOverrides }
  | { ok: false; response: Response } {
  const url = new URL(request.url);
  const overrides: OrderPricingOverrides = {};

  const rawClearPromo = url.searchParams.get("clearPromo")?.trim().toLowerCase();
  if (rawClearPromo === "true" || rawClearPromo === "1") {
    overrides.clearPromo = true;
  }

  if (url.searchParams.has("promoCode")) {
    const rawCode = url.searchParams.get("promoCode")?.trim() ?? "";
    if (rawCode.length > 64) {
      return { ok: false, response: posError("VALIDATION_ERROR", "Invalid promoCode", 400) };
    }
    overrides.promoCode = rawCode.length > 0 ? rawCode : null;
  }

  if (url.searchParams.has("surcharge")) {
    const rawSurcharge = Number(url.searchParams.get("surcharge"));
    if (!Number.isFinite(rawSurcharge) || rawSurcharge < 0) {
      return { ok: false, response: posError("VALIDATION_ERROR", "Invalid surcharge", 400) };
    }
    overrides.surcharge = rawSurcharge;
  }

  const rawDiscountType = (
    url.searchParams.get("orderDiscountType") ?? url.searchParams.get("discountType")
  )
    ?.trim()
    .toUpperCase();
  if (rawDiscountType) {
    if (rawDiscountType === "NONE") {
      overrides.orderDiscount = { type: "NONE" };
    } else if (rawDiscountType === "PERCENT" || rawDiscountType === "AMOUNT") {
      const rawVal = Number(
        url.searchParams.get("orderDiscountValue") ?? url.searchParams.get("discountValue") ?? "0",
      );
      const parsedDiscount = DiscountSchema.safeParse({ type: rawDiscountType, value: rawVal });
      if (!parsedDiscount.success) {
        return {
          ok: false,
          response: posError(
            "VALIDATION_ERROR",
            "Invalid orderDiscount parameters",
            400,
            parsedDiscount.error.flatten(),
          ),
        };
      }
      overrides.orderDiscount = parsedDiscount.data;
    } else {
      return {
        ok: false,
        response: posError("VALIDATION_ERROR", "Invalid orderDiscountType", 400),
      };
    }
  }

  if (url.searchParams.has("customerTier")) {
    const rawTier = url.searchParams.get("customerTier")?.trim() ?? "";
    overrides.customerTier = rawTier.length > 0 ? rawTier : null;
  }

  const rawAutoPromo = url.searchParams.get("autoApplyPromotions")?.trim().toLowerCase();
  if (rawAutoPromo === "true" || rawAutoPromo === "1") {
    overrides.autoApplyPromotions = true;
  }

  return { ok: true, overrides };
}

async function handlePaymentQuote(
  orderId: string,
  branchId: string,
  overrides: OrderPricingOverrides,
) {
  if (!OrderIdSchema.safeParse(orderId).success) {
    return posError("VALIDATION_ERROR", "Invalid orderId", 400);
  }

  const order = await prisma.order.findFirst({
    where: { id: orderId, branchId },
    select: {
      id: true,
      version: true,
      status: true,
      paymentStatus: true,
      debtAmount: true,
      customer: {
        select: {
          id: true,
          name: true,
          debt: true,
          creditLimit: true,
          debtDueDate: true,
        },
      },
    },
  });
  if (!order) {
    return posError("NOT_FOUND", "Order not found", 404);
  }
  if (order.status === OrderStatus.CANCELLED) {
    return posError("CONFLICT", "Cancelled order cannot be quoted", 409);
  }

  const [totals, paymentAgg] = await Promise.all([
    calculateOrderTotalsInTx(prisma, order.id, overrides),
    prisma.payment.aggregate({
      where: {
        orderId: order.id,
        status: PaymentStatus.SUCCEEDED,
      },
      _sum: { amount: true },
    }),
  ]);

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
  } = totals;

  const alreadyPaidAmount = Math.max(0, Math.round(toNumber(paymentAgg._sum.amount, 0)));
  const debtAmount = Math.max(0, Math.round(toNumber(order.debtAmount, 0)));

  const paidAmount =
    order.paymentStatus === PayStatus.PAID
      ? Math.max(finalGrandTotal, alreadyPaidAmount)
      : alreadyPaidAmount > 0
        ? Math.min(finalGrandTotal, alreadyPaidAmount)
        : order.paymentStatus === PayStatus.PARTIAL
          ? Math.max(0, finalGrandTotal - debtAmount)
          : 0;

  const balanceDue = Math.max(0, finalGrandTotal - paidAmount);

  const currentCustomerDebt = order.customer
    ? Math.max(0, Math.round(toNumber(order.customer.debt, 0)))
    : 0;
  const creditLimit = order.customer?.creditLimit ?? null;
  const debtDueDate = order.customer?.debtDueDate ?? null;
  const isOverdue = Boolean(
    currentCustomerDebt > 0 && debtDueDate && debtDueDate.getTime() < Date.now(),
  );
  const wouldExceedCreditLimit = Boolean(
    creditLimit !== null && creditLimit > 0 && currentCustomerDebt + balanceDue > creditLimit,
  );

  return posSuccess({
    orderId: order.id,
    version: order.version,
    lines: computed.lines,
    subtotal: computed.subtotal,
    lineDiscountTotal: computed.lineDiscountTotal,
    promotionDiscount,
    appliedPromotions,
    promoCode,
    voucherCodeId: totals.voucherCodeId ?? null,
    orderDiscount,
    orderDiscountAmount: computed.orderDiscountAmount,
    discount: computed.totalDiscount,
    totalDiscount: computed.totalDiscount,
    serviceChargeRate,
    serviceChargeAmount,
    surcharge,
    taxInclusive,
    taxableAmount: computed.taxableAmount,
    taxTotal: computed.taxTotal,
    taxBreakdown: computed.taxBreakdown,
    grandTotal: finalGrandTotal,
    alreadyPaidAmount,
    paidAmount,
    balanceDue,
    remainingAmount: balanceDue,
    debtAmount,
    discountOverrideThresholdPct,
    creditWarning: order.customer
      ? {
          customerId: order.customer.id,
          currentDebt: currentCustomerDebt,
          creditLimit,
          debtDueDate: debtDueDate ? debtDueDate.toISOString() : null,
          isOverdue,
          wouldExceedCreditLimit,
        }
      : null,
    suggestedAllocations: [
      { method: "CASH", amount: balanceDue },
      { method: "CARD", amount: 0 },
      { method: "TRANSFER", amount: 0 },
      { method: "VIETQR", amount: 0 },
      { method: "MOMO", amount: 0 },
      { method: "VNPAY", amount: 0 },
    ],
  });
}

export async function GET(
  request: Request,
  ctx: { params: Promise<{ orderId: string }> },
) {
  try {
    const authResult = await requirePosPermission("order.read");
    if (!authResult.ok) return authResult.response;

    const { orderId } = await ctx.params;
    const parsedOverrides = parseGetOverrides(request);
    if (!parsedOverrides.ok) return parsedOverrides.response;

    return await handlePaymentQuote(orderId, authResult.auth.branchId, parsedOverrides.overrides);
  } catch (error) {
    if (error instanceof PromotionCodeError) {
      return posError(error.code, error.message, error.status, { promoCode: error.promoCode });
    }
    return mapPrismaError(error, "GET /api/pos/orders/[orderId]/payment-quote");
  }
}

export async function POST(
  request: Request,
  ctx: { params: Promise<{ orderId: string }> },
) {
  try {
    const authResult = await requirePosPermission("order.read");
    if (!authResult.ok) return authResult.response;

    const { orderId } = await ctx.params;
    let overrides: OrderPricingOverrides = {};

    const rawText = (await request.text()).trim();
    if (rawText.length > 0) {
      let json: unknown;
      try {
        json = JSON.parse(rawText);
      } catch {
        return posError("VALIDATION_ERROR", "Invalid JSON payload", 400);
      }
      const parsed = QuoteBodySchema.safeParse(json);
      if (!parsed.success) {
        return posError("VALIDATION_ERROR", "Invalid payload", 400, parsed.error.flatten());
      }
      overrides = {
        promoCode: parsed.data.promoCode,
        clearPromo: parsed.data.clearPromo,
        orderDiscount: parsed.data.orderDiscount ?? parsed.data.discount,
        surcharge: parsed.data.surcharge,
        customerTier: parsed.data.customerTier,
        autoApplyPromotions: parsed.data.autoApplyPromotions,
      };
    }

    return await handlePaymentQuote(orderId, authResult.auth.branchId, overrides);
  } catch (error) {
    if (error instanceof PromotionCodeError) {
      return posError(error.code, error.message, error.status, { promoCode: error.promoCode });
    }
    return mapPrismaError(error, "POST /api/pos/orders/[orderId]/payment-quote");
  }
}
