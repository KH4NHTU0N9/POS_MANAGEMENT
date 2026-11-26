import crypto from "node:crypto";
import {
  CourseHoldState,
  ItemStatus,
  OrderStatus,
  OverrideAction,
  PayStatus,
  Prisma,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { consumeOverrideApproval, OverrideError } from "@/lib/auth/override";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { can } from "@/lib/auth/rbac";
import { withSerializableRetry } from "@/lib/db-retry";
import {
  deductInventory,
  ExpiredInventoryError,
  InsufficientInventoryError,
} from "@/lib/enterprise/inventory";
import { toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { hashRequestPayload, withIdempotency } from "@/lib/idempotency";
import { posError } from "@/lib/pos/http";
import type { DiscountInput } from "@/lib/pos/pricing";
import {
  buildMergedOrderPricing,
  calculateOrderTotalsInTx,
  DiscountSchema,
  emitOrderRealtime,
  extractPricingRecord,
  getAllowNegativeStock,
  ModifierInputSchema,
  normalizeModifierSelections,
  ORDER_FULL_INCLUDE,
  resolvePricesMapInTx,
  serializeOrder,
  serializeOrderItem,
  type NormalizedModifierSelection,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const OrderIdSchema = z.string().uuid();

const ItemLineSchema = z
  .object({
    variantId: z.string().uuid(),
    qty: z.number().int().min(1).max(200).optional(),
    quantity: z.number().int().min(1).max(200).optional(),
    unitPrice: z.number().finite().min(0).optional(),
    discount: DiscountSchema.optional(),
    note: z.string().trim().max(500).nullable().optional(),
    modifiers: z.array(ModifierInputSchema).optional(),
    course: z.number().int().min(1).max(5).optional(),
    holdState: z.nativeEnum(CourseHoldState).optional(),
    seatLabel: z.string().trim().max(50).nullable().optional(),
  })
  .refine((item) => (item.qty ?? item.quantity) !== undefined, {
    message: "qty or quantity is required",
  });

const OverrideFieldsSchema = z.object({
  expectedVersion: z.number().int().min(0).optional(),
  overrideToken: z.string().trim().min(1).optional(),
  priceOverrideToken: z.string().trim().min(1).optional(),
  discountOverrideToken: z.string().trim().min(1).optional(),
});

const BatchBodySchema = OverrideFieldsSchema.extend({
  items: z.array(ItemLineSchema).min(1).max(100),
});

const SingleBodySchema = ItemLineSchema.and(OverrideFieldsSchema);

const AppendItemsBodySchema = z.union([BatchBodySchema, SingleBodySchema]);

class PosItemError extends Error {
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
    this.name = "PosItemError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function makePosSuccessBody<T>(data: T) {
  return {
    success: true as const,
    data,
    meta: {
      serverTime: new Date().toISOString(),
    },
  };
}

function isNonZeroDiscount(discount: DiscountInput | undefined): boolean {
  return Boolean(discount && discount.type !== "NONE" && discount.value > 0);
}

