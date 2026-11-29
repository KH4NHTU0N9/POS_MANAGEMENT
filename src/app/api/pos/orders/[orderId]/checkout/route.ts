import crypto from "node:crypto";
import {
  CashEntryStatus,
  CashEntryType,
  ItemStatus,
  OrderStatus,
  OverrideAction,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  PayStatus,
  Prisma,
  ProductType,
  ShiftStatus,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { consumeOverrideApproval, OverrideError } from "@/lib/auth/override";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { canAsync } from "@/lib/auth/rbac";
import { withSerializableRetry } from "@/lib/db-retry";
import { getVnDateKey, toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { hashRequestPayload, withIdempotency } from "@/lib/idempotency";
import { posError } from "@/lib/pos/http";
import { calculateEarnedPoints, calculateLoyaltyRedemption } from "@/lib/pos/loyalty";
import {
  computeNextCustomerTierInTx,
  loadBranchLoyaltyConfigInTx,
} from "@/lib/pos/loyalty-server";
import type { DiscountInput } from "@/lib/pos/pricing";
import { calculateTimedServiceCharge } from "@/lib/pos/timed-service";
import { redeemVoucherCodeInTx } from "@/lib/enterprise/vouchers";
import { emitBranchEvent, emitDisplayState, emitTableEvent, getIO } from "@/lib/realtime";
import {
  buildMergedOrderPricing,
  calculateOrderTotalsInTx,
  DiscountSchema,
  emitOrderRealtime,
  extractPricingRecord,
  ORDER_FULL_INCLUDE,
  PromotionCodeError,
  releaseAllOrderTablesInTx,
  resolvePricesMapInTx,
  serializeOrder,
  serializeOrderItem,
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
    pointsToRedeem: z.number().int().min(0).optional(),
    expectedVersion: z.number().int().min(0).optional(),
    overrideToken: z.string().trim().min(1).optional(),
    confirmOverCreditLimit: z.boolean().optional(),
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

export async function POST(
  request: Request,
  ctx: { params: Promise<{ orderId: string }> },
) {
  try {
    const guard = await requirePermission("order.checkout");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const { orderId } = await ctx.params;
    if (!OrderIdSchema.safeParse(orderId).success) {
      return posError("VALIDATION_ERROR", "Invalid orderId", 400);
    }

    const parsedBody = await parseJsonBody(request, CheckoutBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;

    const rawIdempotencyKey = request.headers.get("idempotency-key")?.trim() || null;
    const ipAddress = getClientIp(request);

    const idempResult = await withIdempotency({
      scope: `pos.checkout:${orderId}`,
      key: rawIdempotencyKey,
      userId: auth.userId,
      requestHash: hashRequestPayload(body),
      execute: async () => {
        const txResult = await withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            const lockedRows = await tx.$queryRaw<Array<{ id: string }>>(
              Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
            );
            if (lockedRows.length === 0) {
              throw new CheckoutError(404, "NOT_FOUND", "Order not found");
            }

            const existing = await tx.order.findUnique({
              where: { id: orderId },
              select: {
                id: true,
                branchId: true,
                tableId: true,
                customerId: true,
                shiftId: true,
                status: true,
                paymentStatus: true,
                paymentMethod: true,
                totalAmount: true,
                debtAmount: true,
                pointsRedeemed: true,
                pointsDiscount: true,
                note: true,
                pricing: true,
                version: true,
                branch: {
                  select: {
                    name: true,
                  },
                },
              },
            });
            if (!existing) {
              throw new CheckoutError(404, "NOT_FOUND", "Order not found");
            }

            if (
              !isBranchScopeAllowed({
                role: auth.role,
                userBranchId: auth.branchId,
                requestedBranchId: existing.branchId,
              })
            ) {
              throw new CheckoutError(403, "FORBIDDEN", "Forbidden");
            }

            if (existing.status === OrderStatus.CANCELLED) {
              throw new CheckoutError(409, "CONFLICT", "Đơn hàng đã hủy không thể thanh toán");
            }
            if (existing.paymentStatus === PayStatus.PAID) {
              throw new CheckoutError(409, "CONFLICT", "Đơn hàng đã được thanh toán");
            }
            if (body.expectedVersion !== undefined && existing.version !== body.expectedVersion) {
              throw new CheckoutError(
                409,
                "ORDER_VERSION_CONFLICT",
                "Đơn hàng đã thay đổi, vui lòng tải lại trước khi thanh toán",
                {
                  currentVersion: existing.version,
                  expectedVersion: body.expectedVersion,
                },
              );
            }

            // Discount Fraud Guard: manual non-NONE orderDiscount requires discount.override or overrideToken
            const requestedOrderDiscount = body.orderDiscount ?? body.discount;
            let discountApprovedByUserId: string | null = null;
            let overrideApprovalId: string | null = null;

            if (isNonZeroDiscount(requestedOrderDiscount)) {
              if (body.overrideToken) {
                const consumed = await consumeOverrideApproval(tx, {
                  overrideToken: body.overrideToken,
                  branchId: existing.branchId,
                  action: OverrideAction.DISCOUNT_OVERRIDE,
                  resourceType: "Order",
                  resourceId: existing.id,
                });
                discountApprovedByUserId = consumed.approvedByUserId;
                overrideApprovalId = consumed.id;
              } else if (await canAsync(auth.role, "discount.override")) {
                discountApprovedByUserId = auth.userId;
              } else {
                throw new CheckoutError(
                  403,
                  "OVERRIDE_REQUIRED",
                  "Cần quyền giảm giá hoặc mã PIN quản lý phê duyệt",
                  { action: OverrideAction.DISCOUNT_OVERRIDE },
                );
              }
            }

            // Resolve & lock involved customer row(s) in deterministic sorted order
            const effectiveCustomerId =
              body.customerId !== undefined ? body.customerId : existing.customerId;
            const previousOrderDebt = Math.max(0, Math.round(toNumber(existing.debtAmount, 0)));

            const customerIdsToLock = [
              ...new Set(
                [
                  effectiveCustomerId,
                  existing.customerId &&
                  existing.customerId !== effectiveCustomerId &&
                  previousOrderDebt > 0
                    ? existing.customerId
                    : null,
                ].filter((id): id is string => Boolean(id)),
              ),
            ].sort();

            for (const cid of customerIdsToLock) {
              await tx.$queryRaw(
                Prisma.sql`SELECT "id" FROM "Customer" WHERE "id" = ${cid} FOR UPDATE`,
              );
            }

            let customerRecord: {
              id: string;
              name: string;
              group: string;
              debt: Prisma.Decimal;
              points: number;
              creditLimit: number | null;
              debtDueDate: Date | null;
            } | null = null;
            if (effectiveCustomerId) {
              customerRecord = await tx.customer.findFirst({
                where: { id: effectiveCustomerId, branchId: existing.branchId },
                select: {
                  id: true,
                  name: true,
                  group: true,
                  debt: true,
                  points: true,
                  creditLimit: true,
                  debtDueDate: true,
                },
              });
              if (!customerRecord) {
                throw new CheckoutError(
                  404,
                  "NOT_FOUND",
                  "Không tìm thấy khách hàng trong chi nhánh",
                );
              }
            }

            // Auto-stop any active timed-service items before freezing order totals
            const checkoutNow = new Date();
            const openTimedItems = await tx.orderItem.findMany({
              where: {
                orderId: existing.id,
                status: { not: ItemStatus.CANCELLED },
                startedAt: { not: null },
                endedAt: null,
                OR: [
                  { isTimedService: true },
                  { variant: { product: { productType: ProductType.TIMED_SERVICE } } },
                ],
              },
              include: {
                itemModifiers: true,
                variant: { include: { product: true } },
              },
            });

            const autoStoppedTimers: Array<{
              itemId: string;
              charge: ReturnType<typeof calculateTimedServiceCharge>;
            }> = [];

            if (openTimedItems.length > 0) {
              const missingRateVariantIds = openTimedItems
                .filter(
                  (i) =>
                    i.variant.product.hourlyRate === null ||
                    i.variant.product.hourlyRate === undefined,
                )
                .map((i) => i.variantId);
              const fallbackPriceMap =
                missingRateVariantIds.length > 0
                  ? await resolvePricesMapInTx(tx, existing.branchId, missingRateVariantIds)
                  : new Map<string, number>();

              for (const timedItem of openTimedItems) {
                const extraPause = timedItem.pausedAt
                  ? Math.max(
                      0,
                      Math.floor(
                        (checkoutNow.getTime() - timedItem.pausedAt.getTime()) / 1000,
                      ),
                    )
                  : 0;
                const finalPausedSeconds = Math.max(0, timedItem.pausedSeconds + extraPause);
                const hourlyRate =
                  timedItem.variant.product.hourlyRate !== null &&
                  timedItem.variant.product.hourlyRate !== undefined
                    ? Math.max(0, toNumber(timedItem.variant.product.hourlyRate, 0))
                    : (fallbackPriceMap.get(timedItem.variantId) ?? 0);

                const modExtra = timedItem.itemModifiers.reduce(
                  (sum, mod) => sum + Math.max(0, toNumber(mod.extraPriceSnapshot, 0)),
                  0,
                );

                const charge = calculateTimedServiceCharge({
                  startedAt: timedItem.startedAt,
                  endedAt: checkoutNow,
                  pausedAt: null,
                  pausedSeconds: finalPausedSeconds,
                  hourlyRate,
                  billingUnitMinutes: timedItem.variant.product.billingUnitMinutes,
                  minChargeMinutes: timedItem.variant.product.minChargeMinutes,
                  roundingMinutes: timedItem.variant.product.roundingMinutes,
                  now: checkoutNow,
                });

                await tx.orderItem.update({
                  where: { id: timedItem.id },
                  data: {
                    isTimedService: true,
                    endedAt: checkoutNow,
                    pausedAt: null,
                    pausedSeconds: finalPausedSeconds,
                    unitPrice: charge.totalAmount + modExtra,
                  },
                });

                autoStoppedTimers.push({ itemId: timedItem.id, charge });
              }
            }

            // Calculate canonical order totals via unified Wave 2A pipeline + load branch loyalty config
            const [totalsResult, loyaltyConfig] = await Promise.all([
              calculateOrderTotalsInTx(tx, existing.id, {
                orderDiscount: requestedOrderDiscount,
                surcharge: body.surcharge,
                promoCode: body.promoCode,
                clearPromo: body.clearPromo,
                customerTier: customerRecord?.group ?? null,
                now: checkoutNow,
              }),
              loadBranchLoyaltyConfigInTx(tx, existing.branchId),
            ]);

            const {
              computed,
              orderDiscount,
              surcharge,
              appliedPromotions,
              promoCode,
              finalGrandTotal,
            } = totalsResult;

            // Validate & apply loyalty point redemption (G2)
            const existingPointsRedeemed = Math.max(0, existing.pointsRedeemed ?? 0);
            const existingPointsDiscount = Math.max(
              0,
              Math.round(toNumber(existing.pointsDiscount, 0)),
            );
            const requestedPointsToRedeem = body.pointsToRedeem ?? 0;
            let pointsRedeemedDelta = 0;
            let pointsDiscountDelta = 0;

            if (requestedPointsToRedeem > 0) {
              if (!effectiveCustomerId || !customerRecord) {
                throw new CheckoutError(
                  400,
                  "CUSTOMER_REQUIRED_FOR_POINTS",
                  "Cần chọn khách hàng thành viên để quy đổi điểm thưởng",
                );
              }
              if (existingPointsRedeemed > 0) {
                throw new CheckoutError(
                  400,
                  "POINTS_ALREADY_REDEEMED",
                  "Đơn hàng này đã quy đổi điểm thưởng trước đó",
                );
              }

              const redemption = calculateLoyaltyRedemption({
                orderTotal: finalGrandTotal,
                customerPoints: customerRecord.points,
                pointsToRedeem: requestedPointsToRedeem,
                config: loyaltyConfig,
              });
              if (!redemption.ok) {
                throw new CheckoutError(400, redemption.code, redemption.error, {
                  maxRedeemablePoints: redemption.maxRedeemablePoints,
                  maxRedeemableAmount: redemption.maxRedeemableAmount,
                });
              }

              pointsRedeemedDelta = redemption.pointsRedeemed;
              pointsDiscountDelta = redemption.pointsDiscount;
            }

            const totalPointsRedeemed = existingPointsRedeemed + pointsRedeemedDelta;
            const totalPointsDiscount = Math.min(
              finalGrandTotal,
              existingPointsDiscount + pointsDiscountDelta,
            );
            const payableTotal = Math.max(0, finalGrandTotal - totalPointsDiscount);

            // Sum existing SUCCEEDED Payment rows (including reservation deposits)
            const existingSucceededPayments = await tx.payment.findMany({
              where: {
                orderId: existing.id,
                status: PaymentStatus.SUCCEEDED,
              },
              select: {
                id: true,
                provider: true,
                amount: true,
                idempotencyKey: true,
              },
            });

            let alreadyPaidCash = 0;
            let alreadyPaidBank = 0;
            let alreadyPaidDeposit = 0;
            for (const p of existingSucceededPayments) {
              const amt = Math.max(0, Math.round(toNumber(p.amount, 0)));
              if (amt <= 0) continue;
              if (p.idempotencyKey.startsWith("reservation-deposit:")) {
                alreadyPaidDeposit += amt;
              } else if (p.provider === PaymentProvider.CASH) {
                alreadyPaidCash += amt;
              } else if (p.provider !== PaymentProvider.DEBT) {
                alreadyPaidBank += amt;
              }
            }
            const alreadyPaid = alreadyPaidCash + alreadyPaidBank + alreadyPaidDeposit;
            const remainingDue = Math.max(0, payableTotal - alreadyPaid);

            // Normalize tender allocations from multi-tender `payments` OR legacy `(paymentMethod, amountPaid)`
            const rawNonDebtTenders: RawNonDebtTender[] = [];
            let hasDebtTender = false;

            if (Array.isArray(body.payments) && body.payments.length > 0) {
              for (const line of body.payments) {
                const roundedAmt = Math.max(0, Math.round(line.amount));
                if (line.method === PaymentMethod.DEBT) {
                  hasDebtTender = true;
                  continue;
                }
                if (roundedAmt > 0) {
                  rawNonDebtTenders.push({
                    method: line.method,
                    tenderedAmount: roundedAmt,
                    reference: line.reference ?? null,
                  });
                }
              }
            } else if (body.paymentMethod !== undefined) {
              const paid = Math.max(0, Math.round(body.amountPaid ?? 0));
              if (body.paymentMethod === PaymentMethod.DEBT) {
                hasDebtTender = true;
                if (paid > 0) {
                  rawNonDebtTenders.push({
                    method: PaymentMethod.CASH,
                    tenderedAmount: paid,
                    reference: null,
                  });
                }
              } else if (paid > 0) {
                rawNonDebtTenders.push({
                  method: body.paymentMethod,
                  tenderedAmount: paid,
                  reference: null,
                });
              }
            }

            const { appliedTenders, changeAmount } = allocateAppliedTenders(
              rawNonDebtTenders,
              remainingDue,
            );

            let newCashCollected = 0;
            let newBankCollected = 0;
            for (const t of appliedTenders) {
              if (t.method === PaymentMethod.CASH) {
                newCashCollected += t.appliedAmount;
              } else {
                newBankCollected += t.appliedAmount;
              }
            }
            const newCollected = newCashCollected + newBankCollected;
            const totalCollected = alreadyPaid + newCollected;
            const debtAmount = Math.max(0, payableTotal - totalCollected);

            // Underpayment guard when DEBT is not used
            if (!hasDebtTender && totalCollected < payableTotal) {
              throw new CheckoutError(
                400,
                "INSUFFICIENT_PAYMENT",
                "Số tiền thanh toán chưa đủ tổng hóa đơn",
              );
            }

            // Phantom Debt Guard & Credit Limit Check
            if ((debtAmount > 0 || hasDebtTender) && !effectiveCustomerId) {
              throw new CheckoutError(
                400,
                "CUSTOMER_REQUIRED_FOR_DEBT",
                "Thanh toán công nợ bắt buộc chọn khách hàng",
              );
            }
            if (debtAmount > 0 && customerRecord?.creditLimit && customerRecord.creditLimit > 0) {
              const currentDebtVal = Math.max(0, Math.round(toNumber(customerRecord.debt, 0)));
              const debtDeltaCheck =
                existing.customerId === effectiveCustomerId
                  ? debtAmount - previousOrderDebt
                  : debtAmount;
              const projectedDebt = Math.max(0, currentDebtVal + debtDeltaCheck);
              if (
                projectedDebt > customerRecord.creditLimit &&
                !body.confirmOverCreditLimit &&
                !body.overrideToken
              ) {
                throw new CheckoutError(
                  409,
                  "CREDIT_LIMIT_EXCEEDED",
                  `Công nợ sau đơn (${projectedDebt.toLocaleString("vi-VN")}đ) vượt hạn mức tín dụng (${customerRecord.creditLimit.toLocaleString("vi-VN")}đ)`,
                  {
                    currentDebt: currentDebtVal,
                    projectedDebt,
                    creditLimit: customerRecord.creditLimit,
                  },
                );
              }
            }

            // Bind active OPEN Shift for branch (if any)
            const activeShift = await tx.shift.findFirst({
              where: {
                branchId: existing.branchId,
                status: ShiftStatus.OPEN,
              },
              orderBy: { openedAt: "desc" },
              select: { id: true },
            });
            const effectiveShiftId = activeShift?.id ?? existing.shiftId ?? null;

            // Create normalized Payment rows for every non-DEBT applied tender
            const paymentBatchKey = rawIdempotencyKey ?? crypto.randomUUID();
            const createdPayments: Array<{
              id: string;
              method: PaymentMethod;
              provider: PaymentProvider;
              amount: number;
              reference: string | null;
            }> = [];

            for (let idx = 0; idx < appliedTenders.length; idx += 1) {
              const tender = appliedTenders[idx]!;
              const provider = mapPaymentMethodToProvider(tender.method);
              const paymentIdempKey = `checkout:${existing.id}:${paymentBatchKey}:${idx}`;

              const createdPayment = await tx.payment.create({
                data: {
                  orderId: existing.id,
                  shiftId: effectiveShiftId,
                  recordedByUserId: auth.userId,
                  provider,
                  status: PaymentStatus.SUCCEEDED,
                  amount: tender.appliedAmount,
                  currency: "VND",
                  idempotencyKey: paymentIdempKey,
                  providerRef: tender.reference,
                },
                select: { id: true },
              });

              createdPayments.push({
                id: createdPayment.id,
                method: tender.method,
                provider,
                amount: tender.appliedAmount,
                reference: tender.reference,
              });
            }

            const shortId = existing.id.slice(0, 8).toUpperCase();
            const partnerName = customerRecord?.name ?? "Khách lẻ";
            const vnDate = getVnDateKey();

            // Ledger Integrity: post CashEntry (INCOME) whenever newCollected > 0 (including PARTIAL debt cash leg!)
            if (newCollected > 0) {
              const cashCode = await resolveUniqueCashCode(
                tx,
                existing.branchId,
                `PT-${shortId}`,
              );
              const tenderSummaryNote = createdPayments
                .map((p) => `${p.method}:${p.amount}`)
                .join(", ");

              await tx.cashEntry.create({
                data: {
                  branchId: existing.branchId,
                  code: cashCode,
                  type: CashEntryType.INCOME,
                  category: "Bán hàng",
                  partner: partnerName,
                  amount: newCollected,
                  createdDate: vnDate,
                  note:
                    debtAmount > 0
                      ? `Thu tiền một phần đơn hàng #${shortId} (${tenderSummaryNote}; công nợ: ${debtAmount})`
                      : `Thu tiền đơn hàng #${shortId} (${tenderSummaryNote})`,
                  status: CashEntryStatus.ACTIVE,
                  orderId: existing.id,
                  userId: auth.userId,
                },
              });
            }

            // Balanced Double-Entry AccountingEntry rows (total debits === total credits)
            const recognizedAgg = await tx.accountingEntry.aggregate({
              where: {
                branchId: existing.branchId,
                orderId: existing.id,
                credit: { in: ["5111", "33311"] },
              },
              _sum: { amount: true },
            });
            const alreadyRecognized = Math.max(
              0,
              Math.round(toNumber(recognizedAgg._sum.amount, 0)),
            );

            if (alreadyRecognized === 0 && payableTotal > 0) {
              const safeTaxTotal = Math.max(
                0,
                Math.min(payableTotal, Math.round(computed.taxTotal)),
              );
              const netRevenue = Math.max(0, payableTotal - safeTaxTotal);
              const depositApplied = Math.min(alreadyPaidDeposit, payableTotal);
              const nonDepositCapacity = Math.max(0, payableTotal - depositApplied - debtAmount);
              const totalCashLeg = Math.min(alreadyPaidCash + newCashCollected, nonDepositCapacity);
              const totalBankLeg = Math.min(
                alreadyPaidBank + newBankCollected,
                Math.max(0, nonDepositCapacity - totalCashLeg),
              );

              const journalRows = buildBalancedJournalEntries(
                [
                  { account: "131_DEPOSIT", amount: depositApplied, label: "khấu trừ tiền đặt cọc" },
                  { account: "1111", amount: totalCashLeg, label: "tiền mặt" },
                  { account: "1121", amount: totalBankLeg, label: "chuyển khoản/QR/thẻ" },
                  { account: "131", amount: debtAmount, label: "công nợ phải thu" },
                ],
                [
                  { account: "5111", amount: netRevenue, label: "doanh thu thuần" },
                  { account: "33311", amount: safeTaxTotal, label: "thuế GTGT đầu ra" },
                ],
                (debitLeg, creditLeg) =>
                  `Hạch toán đơn #${shortId} (${debitLeg.label} -> ${creditLeg.label})`,
              );

              if (journalRows.length > 0) {
                await tx.accountingEntry.createMany({
                  data: journalRows.map((row) => ({
                    branchId: existing.branchId,
                    doc: `HD-${shortId}`,
                    debit: row.debit,
                    credit: row.credit,
                    amount: row.amount,
                    note: row.note,
                    orderId: existing.id,
                  })),
                });
              }
            } else if (alreadyRecognized > 0) {
              // Subsequent settlement of an already-recognized PARTIAL order
              const settleReceivable = Math.min(newCollected, previousOrderDebt);
              const settleCash = Math.min(newCashCollected, settleReceivable);
              const settleBank = Math.max(0, settleReceivable - settleCash);
              const settlementEntries: Prisma.AccountingEntryCreateManyInput[] = [];

              if (settleCash > 0) {
                settlementEntries.push({
                  branchId: existing.branchId,
                  doc: `TT-${shortId}`,
                  debit: "1111",
                  credit: "131",
                  amount: settleCash,
                  note: `Thu công nợ tiền mặt đơn #${shortId}`,
                  orderId: existing.id,
                });
              }
              if (settleBank > 0) {
                settlementEntries.push({
                  branchId: existing.branchId,
                  doc: `TT-${shortId}`,
                  debit: "1121",
                  credit: "131",
                  amount: settleBank,
                  note: `Thu công nợ ngân hàng/QR/thẻ đơn #${shortId}`,
                  orderId: existing.id,
                });
              }

              const incrementalTotal = Math.max(0, payableTotal - alreadyRecognized);
              if (incrementalTotal > 0) {
                const leftoverCash = Math.max(0, newCashCollected - settleCash);
                const leftoverBank = Math.max(0, newBankCollected - settleBank);
                const incrementalDebt = Math.max(
                  0,
                  incrementalTotal - leftoverCash - leftoverBank,
                );
                const extraRows = buildBalancedJournalEntries(
                  [
                    { account: "1111", amount: leftoverCash, label: "tiền mặt bổ sung" },
                    { account: "1121", amount: leftoverBank, label: "ngân hàng bổ sung" },
                    { account: "131", amount: incrementalDebt, label: "công nợ bổ sung" },
                  ],
                  [{ account: "5111", amount: incrementalTotal, label: "doanh thu bổ sung" }],
                  (d, c) => `Hạch toán bổ sung đơn #${shortId} (${d.label} -> ${c.label})`,
                );
                for (const row of extraRows) {
                  settlementEntries.push({
                    branchId: existing.branchId,
                    doc: `HD-${shortId}`,
                    debit: row.debit,
                    credit: row.credit,
                    amount: row.amount,
                    note: row.note,
                    orderId: existing.id,
                  });
                }
              }

              if (settlementEntries.length > 0) {
                await tx.accountingEntry.createMany({ data: settlementEntries });
              }
            }

            // Compute loyalty points earned ONLY on newly collected VND (not on redeemed points)
            const pointsEarnedDelta = calculateEarnedPoints(newCollected, loyaltyConfig);

            // Determine primary paymentMethod, nextPaymentStatus, nextOrderStatus
            let primaryPaymentMethod: PaymentMethod;
            if (appliedTenders.length > 0) {
              if (body.paymentMethod && (!body.payments || body.payments.length === 0)) {
                primaryPaymentMethod =
                  body.paymentMethod === PaymentMethod.DEBT && debtAmount === 0
                    ? PaymentMethod.CASH
                    : body.paymentMethod;
              } else {
                const largest = appliedTenders.reduce((best, cur) =>
                  cur.appliedAmount > best.appliedAmount ? cur : best,
                );
                primaryPaymentMethod = largest.method;
              }
            } else if (hasDebtTender || debtAmount > 0) {
              primaryPaymentMethod = PaymentMethod.DEBT;
            } else {
              primaryPaymentMethod =
                body.paymentMethod ??
                body.payments?.[0]?.method ??
                existing.paymentMethod ??
                PaymentMethod.CASH;
            }

            const nextPaymentStatus: PayStatus =
              debtAmount === 0
                ? PayStatus.PAID
                : totalCollected > 0
                  ? PayStatus.PARTIAL
                  : PayStatus.UNPAID;

            const nextOrderStatus: OrderStatus =
              debtAmount === 0 ? OrderStatus.COMPLETED : existing.status;

            // Merge canonical pricing JSON + loyalty & tenders audit snapshot
            const prevPricingRecord = extractPricingRecord(existing.pricing);
            const prevPointsEarned =
              typeof prevPricingRecord.pointsEarned === "number" &&
              Number.isFinite(prevPricingRecord.pointsEarned)
                ? Math.max(0, Math.floor(prevPricingRecord.pointsEarned))
                : 0;
            const prevTenders = Array.isArray(prevPricingRecord.tenders)
              ? prevPricingRecord.tenders
              : [];

            const baseMergedPricing = buildMergedOrderPricing(existing.pricing, computed, {
              orderDiscount,
              surcharge,
              promoCode,
              appliedPromotions,
              customerId: effectiveCustomerId ?? null,
              note: body.note !== undefined ? body.note : existing.note,
            }) as Record<string, unknown>;

            let redeemedVoucherMeta: { voucherCodeId: string; voucherRedeemedCode: string } | null = null;
            if (
              totalsResult.voucherCodeId &&
              promoCode &&
              prevPricingRecord.voucherRedeemedCode !== promoCode
            ) {
              const redeemed = await redeemVoucherCodeInTx(tx, {
                code: promoCode,
                branchId: existing.branchId,
                orderId: existing.id,
                customerId: effectiveCustomerId ?? null,
                customerTier: customerRecord?.group ?? null,
                subtotal: Math.max(0, computed.subtotal - computed.lineDiscountTotal),
                now: checkoutNow,
              });
              if (redeemed) {
                redeemedVoucherMeta = {
                  voucherCodeId: redeemed.voucherCodeId,
                  voucherRedeemedCode: redeemed.code,
                };
              }
            }

            const mergedPricingWithMeta: Prisma.InputJsonValue = {
              ...baseMergedPricing,
              ...(redeemedVoucherMeta ?? {}),
              subtotalBeforePoints: finalGrandTotal,
              pointsRedeemed: totalPointsRedeemed,
              pointsDiscount: totalPointsDiscount,
              pointsEarned: prevPointsEarned + pointsEarnedDelta,
              grandTotal: payableTotal,
              totalAmount: payableTotal,
              tenders: [
                ...prevTenders,
                ...createdPayments.map((p) => ({
                  paymentId: p.id,
                  method: p.method,
                  provider: p.provider,
                  amount: p.amount,
                  reference: p.reference,
                })),
              ],
            } as Prisma.InputJsonValue;

            await tx.order.update({
              where: { id: existing.id },
              data: {
                status: nextOrderStatus,
                paymentStatus: nextPaymentStatus,
                paymentMethod: primaryPaymentMethod,
                totalAmount: payableTotal,
                debtAmount,
                pointsRedeemed: totalPointsRedeemed,
                pointsDiscount: totalPointsDiscount,
                customerId: effectiveCustomerId ?? null,
                shiftId: effectiveShiftId,
                version: { increment: 1 },
                ...(body.note !== undefined ? { note: body.note } : {}),
                pricing: mergedPricingWithMeta,
              },
            });

            // Update locked Customer debt, loyalty points (redeem + earn), & auto-upgrade tier
            if (
              existing.customerId &&
              existing.customerId !== effectiveCustomerId &&
              previousOrderDebt > 0
            ) {
              const prevCustomer = await tx.customer.findUnique({
                where: { id: existing.customerId },
                select: { id: true, debt: true },
              });
              if (prevCustomer) {
                const prevDebtVal = Math.max(0, Math.round(toNumber(prevCustomer.debt, 0)));
                await tx.customer.update({
                  where: { id: prevCustomer.id },
                  data: { debt: Math.max(0, prevDebtVal - previousOrderDebt) },
                });
              }
            }

            let nextCustomerTier: string | null = customerRecord?.group ?? null;

            if (effectiveCustomerId && customerRecord) {
              const currentCustomerDebt = Math.max(
                0,
                Math.round(toNumber(customerRecord.debt, 0)),
              );
              const debtDelta =
                existing.customerId === effectiveCustomerId
                  ? debtAmount - previousOrderDebt
                  : debtAmount;
              const nextCustomerDebt = Math.max(0, currentCustomerDebt + debtDelta);
              const nextCustomerPoints = Math.max(
                0,
                customerRecord.points - pointsRedeemedDelta + pointsEarnedDelta,
              );

              const tierResult = await computeNextCustomerTierInTx(tx, {
                branchId: existing.branchId,
                customerId: effectiveCustomerId,
                currentGroup: customerRecord.group,
                additionalSpent: 0,
                config: loyaltyConfig,
              });
              nextCustomerTier = tierResult.nextGroup;

              if (
                debtDelta !== 0 ||
                nextCustomerPoints !== customerRecord.points ||
                nextCustomerTier !== customerRecord.group
              ) {
                await tx.customer.update({
                  where: { id: effectiveCustomerId },
                  data: {
                    ...(debtDelta !== 0 ? { debt: nextCustomerDebt } : {}),
                    ...(nextCustomerPoints !== customerRecord.points
                      ? { points: nextCustomerPoints }
                      : {}),
                    ...(nextCustomerTier !== customerRecord.group
                      ? { group: nextCustomerTier }
                      : {}),
                  },
                });
              }
            }

            // Release ALL linked OrderTables & rotate qrVersion when fully settled (debtAmount === 0)
            const releasedTables =
              debtAmount === 0
                ? await releaseAllOrderTablesInTx(tx, existing.id, existing.tableId)
                : [];

            const updatedOrder = await tx.order.findUniqueOrThrow({
              where: { id: existing.id },
              include: ORDER_FULL_INCLUDE,
            });

            await tx.auditLog.create({
              data: {
                branchId: existing.branchId,
                userId: auth.userId,
                action: "order.checkout",
                entity: "Order",
                entityId: existing.id,
                oldValue: {
                  status: existing.status,
                  paymentStatus: existing.paymentStatus,
                  debtAmount: previousOrderDebt,
                  version: existing.version,
                },
                newValue: {
                  status: nextOrderStatus,
                  paymentStatus: nextPaymentStatus,
                  paymentMethod: primaryPaymentMethod,
                  subtotalBeforePoints: finalGrandTotal,
                  grandTotal: payableTotal,
                  pointsRedeemedDelta,
                  pointsDiscountDelta,
                  totalPointsRedeemed,
                  totalPointsDiscount,
                  alreadyPaid,
                  newCollected,
                  totalCollected,
                  debtAmount,
                  changeAmount,
                  customerId: effectiveCustomerId ?? null,
                  nextCustomerTier,
                  shiftId: effectiveShiftId,
                  promoCode,
                  pointsEarnedDelta,
                  discountApprovedByUserId,
                  overrideApprovalId,
                  version: updatedOrder.version,
                  releasedTableId: releasedTables[0]?.id ?? null,
                  releasedTableIds: releasedTables.map((t) => t.id),
                  tenders: createdPayments,
                },
                ipAddress,
              },
            });

            return {
              order: updatedOrder,
              branchName: existing.branch.name,
              releasedTables,
              autoStoppedTimers,
              checkoutNowIso: checkoutNow.toISOString(),
              changeAmount,
              newCollected,
              totalCollected,
              debtAmount,
              pointsRedeemed: totalPointsRedeemed,
              pointsDiscount: totalPointsDiscount,
              pointsEarned: pointsEarnedDelta,
            };
          }),
        );

        const serialized = serializeOrder(txResult.order);
        emitOrderRealtime("order:updated", serialized);
        if (txResult.autoStoppedTimers.length > 0) {
          const io = getIO();
          if (io) {
            for (const stopped of txResult.autoStoppedTimers) {
              const rawItem = txResult.order.items.find((i) => i.id === stopped.itemId);
              if (!rawItem) continue;
              const serializedItem = serializeOrderItem(rawItem);
              let broadcast = io
                .to(`branch:${serialized.branchId}:pos`)
                .to(`branch:${serialized.branchId}`)
                .to(`order:${serialized.id}`);
              if (serialized.tableId) {
                broadcast = broadcast.to(`table:${serialized.tableId}`);
              }
              broadcast.emit("item:timer_updated", {
                orderId: serialized.id,
                branchId: serialized.branchId,
                tableId: serialized.tableId,
                itemId: serializedItem.id,
                action: "STOP",
                item: serializedItem,
                charge: stopped.charge,
                orderTotalAmount: serialized.totalAmount,
                orderVersion: serialized.version,
                serverTime: txResult.checkoutNowIso,
              });
            }
          }
        }
        for (const table of txResult.releasedTables) {
          emitBranchEvent(table.branchId, "table:updated", table);
          emitTableEvent(table.id, "table:updated", table);
        }

        // Notify Customer Facing Display immediately when order is PAID (G3)
        if (serialized.paymentStatus === PayStatus.PAID) {
          const pricingSnap = extractPricingRecord(serialized.pricing);
          const activeDisplayItems = serialized.items
            .filter((item) => item.status !== ItemStatus.CANCELLED)
            .map((item) => {
              const qty = toNumber(item.quantity, 0);
              const unitPrice = toNumber(item.unitPrice, 0);
              return {
                name: item.variant.product.name,
                variantName: item.variant.name ?? null,
                quantity: qty,
                unit: item.variant.product.unit ?? "Phần",
                unitPrice,
                lineTotal: Math.round(qty * unitPrice),
                note: item.note ?? null,
              };
            });

          emitDisplayState(serialized.branchId, {
            mode: "PAID",
            branchName: txResult.branchName,
            tableName: serialized.displayTableName ?? serialized.table?.name ?? null,
            orderCode: `#${serialized.id.slice(0, 8).toUpperCase()}`,
            customerName: serialized.customer?.name ?? null,
            items: activeDisplayItems,
            subtotal: toNumber(pricingSnap.subtotal, serialized.totalAmount),
            discount: toNumber(pricingSnap.totalDiscount, 0),
            pointsDiscount: serialized.pointsDiscount,
            serviceCharge: toNumber(pricingSnap.serviceChargeAmount, 0),
            tax: toNumber(pricingSnap.taxTotal, 0),
            totalAmount: serialized.totalAmount,
            paidAmount: txResult.totalCollected,
            changeAmount: txResult.changeAmount,
            qrUrl: null,
            bankAccountLabel: null,
            paymentRef: null,
            updatedAt: new Date().toISOString(),
          });
        }

        return {
          status: 200,
          body: makePosSuccessBody({
            order: serialized,
            changeAmount: txResult.changeAmount,
            collectedAmount: txResult.newCollected,
            debtAmount: txResult.debtAmount,
            pointsRedeemed: txResult.pointsRedeemed,
            pointsDiscount: txResult.pointsDiscount,
            pointsEarned: txResult.pointsEarned,
          }),
        };
      },
    });

    return Response.json(idempResult.body, {
      status: idempResult.status,
      headers: idempResult.replayed ? { "X-Idempotent-Replayed": "true" } : undefined,
    });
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
    if (error instanceof CheckoutError) {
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
    return mapPrismaError(error, "POST /api/pos/orders/[orderId]/checkout");
  }
}
