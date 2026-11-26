import crypto from "node:crypto";
import {
  CashEntryStatus,
  CashEntryType,
  OrderStatus,
  OverrideAction,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  PayStatus,
  Prisma,
  ShiftStatus,
  TableStatus,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { consumeOverrideApproval, OverrideError } from "@/lib/auth/override";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { can } from "@/lib/auth/rbac";
import { withSerializableRetry } from "@/lib/db-retry";
import { getVnDateKey, toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { hashRequestPayload, withIdempotency } from "@/lib/idempotency";
import { posError } from "@/lib/pos/http";
import type { DiscountInput } from "@/lib/pos/pricing";
import { emitBranchEvent, emitTableEvent } from "@/lib/realtime";
import {
  buildMergedOrderPricing,
  calculateOrderTotalsInTx,
  DiscountSchema,
  emitOrderRealtime,
  extractPricingRecord,
  ORDER_FULL_INCLUDE,
  PromotionCodeError,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const OrderIdSchema = z.string().uuid();

const TenderLineSchema = z.object({
  method: z.nativeEnum(PaymentMethod),
  amount: z.number().finite().min(0),
  reference: z.string().trim().max(128).nullable().optional(),
});

const CheckoutBodySchema = z
  .object({
    paymentMethod: z.nativeEnum(PaymentMethod).optional(),
    amountPaid: z.number().finite().min(0).optional(),
    payments: z.array(TenderLineSchema).min(1).max(20).optional(),
    customerId: z.string().uuid().nullable().optional(),
    orderDiscount: DiscountSchema.optional(),
    discount: DiscountSchema.optional(),
    surcharge: z.number().finite().min(0).optional(),
    promoCode: z.string().trim().max(64).nullable().optional(),
    clearPromo: z.boolean().optional(),
    expectedVersion: z.number().int().min(0).optional(),
    overrideToken: z.string().trim().min(1).optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine(
    (data) =>
      (Array.isArray(data.payments) && data.payments.length > 0) ||
      data.paymentMethod !== undefined,
    {
      message: "Cần cung cấp danh sách payments hoặc paymentMethod",
    },
  )
  .refine(
    (data) => {
      if (Array.isArray(data.payments) && data.payments.length > 0) return true;
      if (data.paymentMethod === PaymentMethod.DEBT) return true;
      return data.amountPaid !== undefined;
    },
    {
      message: "amountPaid là bắt buộc khi thanh toán bằng một phương thức",
      path: ["amountPaid"],
    },
  );

class CheckoutError extends Error {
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
    this.name = "CheckoutError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type RawNonDebtTender = {
  method: PaymentMethod;
  tenderedAmount: number;
  reference: string | null;
};

type AppliedNonDebtTender = RawNonDebtTender & {
  appliedAmount: number;
};

type AccountLeg = {
  account: string;
  amount: number;
  label: string;
};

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

function mapPaymentMethodToProvider(method: PaymentMethod): PaymentProvider {
  switch (method) {
    case PaymentMethod.CASH:
      return PaymentProvider.CASH;
    case PaymentMethod.CARD:
    case PaymentMethod.APPLE_PAY:
      return PaymentProvider.CARD;
    case PaymentMethod.TRANSFER:
    case PaymentMethod.OTHER:
      return PaymentProvider.TRANSFER;
    case PaymentMethod.VIETQR:
      return PaymentProvider.VIETQR;
    case PaymentMethod.MOMO:
      return PaymentProvider.MOMO;
    case PaymentMethod.VNPAY:
      return PaymentProvider.VNPAY;
    case PaymentMethod.DEBT:
      return PaymentProvider.DEBT;
  }
}

function allocateAppliedTenders(
  rawTenders: RawNonDebtTender[],
  remainingDue: number,
): { appliedTenders: AppliedNonDebtTender[]; changeAmount: number } {
  const safeDue = Math.max(0, Math.round(remainingDue));
  const appliedTenders: AppliedNonDebtTender[] = rawTenders
    .map((t) => ({
      ...t,
      tenderedAmount: Math.max(0, Math.round(t.tenderedAmount)),
      appliedAmount: Math.max(0, Math.round(t.tenderedAmount)),
    }))
    .filter((t) => t.tenderedAmount > 0);

  const rawSum = appliedTenders.reduce((sum, t) => sum + t.tenderedAmount, 0);
  const changeAmount = Math.max(0, rawSum - safeDue);

  let excessToTrim = changeAmount;
  // Trim change from CASH legs first (in reverse order) so bank/QR legs retain exact collected amounts
  for (let i = appliedTenders.length - 1; i >= 0 && excessToTrim > 0; i -= 1) {
    const leg = appliedTenders[i]!;
    if (leg.method !== PaymentMethod.CASH) continue;
    const deduct = Math.min(leg.appliedAmount, excessToTrim);
    leg.appliedAmount -= deduct;
    excessToTrim -= deduct;
  }

  // If non-cash tenders still exceed remainingDue, cap down to remainingDue so ledger balances cleanly
  for (let i = appliedTenders.length - 1; i >= 0 && excessToTrim > 0; i -= 1) {
    const leg = appliedTenders[i]!;
    const deduct = Math.min(leg.appliedAmount, excessToTrim);
    leg.appliedAmount -= deduct;
    excessToTrim -= deduct;
  }

  return {
    appliedTenders: appliedTenders.filter((t) => t.appliedAmount > 0),
    changeAmount,
  };
}

function buildBalancedJournalEntries(
  debitLegs: AccountLeg[],
  creditLegs: AccountLeg[],
  buildNote: (debit: AccountLeg, credit: AccountLeg) => string,
): Array<{ debit: string; credit: string; amount: number; note: string }> {
  const debits = debitLegs
    .map((l) => ({ ...l, remaining: Math.max(0, Math.round(l.amount)) }))
    .filter((l) => l.remaining > 0);
  const credits = creditLegs
    .map((l) => ({ ...l, remaining: Math.max(0, Math.round(l.amount)) }))
    .filter((l) => l.remaining > 0);

  const entries: Array<{ debit: string; credit: string; amount: number; note: string }> = [];
  let di = 0;
  let ci = 0;

  while (di < debits.length && ci < credits.length) {
    const d = debits[di]!;
    const c = credits[ci]!;
    const matched = Math.min(d.remaining, c.remaining);
    if (matched > 0) {
      entries.push({
        debit: d.account,
        credit: c.account,
        amount: matched,
        note: buildNote(d, c),
      });
      d.remaining -= matched;
      c.remaining -= matched;
    }
    if (d.remaining === 0) di += 1;
    if (c.remaining === 0) ci += 1;
  }

  return entries;
}

async function resolveUniqueCashCode(
  tx: Prisma.TransactionClient,
  branchId: string,
  baseCode: string,
): Promise<string> {
  const taken = await tx.cashEntry.findUnique({
    where: { branchId_code: { branchId, code: baseCode } },
    select: { id: true },
  });
  if (!taken) return baseCode;
  return `${baseCode}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
}

async function releaseTableIfEmptyInTx(
  tx: Prisma.TransactionClient,
  tableId: string | null | undefined,
  excludeOrderId: string,
) {
  if (!tableId) return null;

  const remainingActive = await tx.order.count({
    where: {
      tableId,
      id: { not: excludeOrderId },
      status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
      paymentStatus: { not: PayStatus.PAID },
    },
  });

  if (remainingActive > 0) {
    return null;
  }

  return tx.table.update({
    where: { id: tableId },
    data: {
      status: TableStatus.AVAILABLE,
      qrVersion: { increment: 1 },
    },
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
}

