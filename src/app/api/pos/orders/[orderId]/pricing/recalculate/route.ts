import { OrderStatus, OverrideAction, PayStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { consumeOverrideApproval, OverrideError } from "@/lib/auth/override";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { can } from "@/lib/auth/rbac";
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

