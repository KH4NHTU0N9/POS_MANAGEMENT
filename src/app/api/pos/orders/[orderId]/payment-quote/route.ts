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

