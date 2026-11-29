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
  TransactionType,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { consumeOverrideApproval, OverrideError } from "@/lib/auth/override";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { canAsync } from "@/lib/auth/rbac";
import { withSerializableRetry } from "@/lib/db-retry";
import {
  ensureAndLockInventoryBalances,
  getFlattenedBOM,
} from "@/lib/enterprise/inventory";
import { getVnDateKey, toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { calculateEarnedPoints } from "@/lib/pos/loyalty";
import { loadBranchLoyaltyConfigInTx } from "@/lib/pos/loyalty-server";
import { emitBranchEvent, emitTableEvent } from "@/lib/realtime";
import {
  emitOrderRealtime,
  extractPricingRecord,
  ORDER_FULL_INCLUDE,
  releaseAllOrderTablesInTx,
  restoreOrderInventoryAll,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const OrderIdSchema = z.string().uuid();

const RefundBodySchema = z
  .object({
    reason: z.string().trim().min(3, "Lý do hoàn tiền tối thiểu 3 ký tự").max(300),
    restoreInventory: z.boolean().optional().default(false),
    overrideToken: z.string().trim().min(1).optional(),
    expectedVersion: z.number().int().min(0).optional(),
  })
  .strict();

class RefundOrderError extends Error {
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
    this.name = "RefundOrderError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type OrderItemForRestore = {
  id: string;
  status: ItemStatus;
  variantId: string;
  quantity: number | Prisma.Decimal;
  modifiers: unknown;
  itemModifiers: Array<{ modifierOptionId: string | null }>;
};

type AccountLeg = {
  account: string;
  amount: number;
  label: string;
};

function roundQty(value: number): number {
  const rounded = Number(value.toFixed(4));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function roundMoney(value: number): number {
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? 0 : rounded;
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

function extractModifierSelectionsForRestore(
  item: OrderItemForRestore,
): Array<{ modifierOptionId: string; qty: number }> {
  const fromJson: Array<{ modifierOptionId: string; qty: number }> = [];
  const rawList: unknown[] = Array.isArray(item.modifiers)
    ? item.modifiers
    : item.modifiers &&
        typeof item.modifiers === "object" &&
        "selected" in item.modifiers &&
        Array.isArray((item.modifiers as { selected?: unknown }).selected)
      ? (item.modifiers as { selected: unknown[] }).selected
      : [];

  for (const entry of rawList) {
    if (typeof entry === "string" && entry.length > 0) {
      fromJson.push({ modifierOptionId: entry, qty: 1 });
    } else if (entry && typeof entry === "object" && "modifierOptionId" in entry) {
      const id = (entry as { modifierOptionId?: unknown }).modifierOptionId;
      const qtyRaw = (entry as { qty?: unknown }).qty;
      const qty =
        typeof qtyRaw === "number" && Number.isFinite(qtyRaw) && qtyRaw > 0
          ? Math.floor(qtyRaw)
          : 1;
      if (typeof id === "string" && id.length > 0) {
        fromJson.push({ modifierOptionId: id, qty });
      }
    }
  }

  if (fromJson.length > 0) {
    return fromJson;
  }

  const fromRelation: Array<{ modifierOptionId: string; qty: number }> = [];
  for (const mod of item.itemModifiers) {
    if (mod.modifierOptionId) {
      fromRelation.push({ modifierOptionId: mod.modifierOptionId, qty: 1 });
    }
  }
  return fromRelation;
}

async function restoreNonCancelledOrderItemsInventory(
  tx: Prisma.TransactionClient,
  params: {
    branchId: string;
    orderId: string;
    items: OrderItemForRestore[];
    userId?: string;
  },
) {
  const activeItems = params.items.filter((item) => item.status !== ItemStatus.CANCELLED);
  if (activeItems.length === 0) {
    return;
  }

  const hasPreviouslyCancelled = params.items.some((item) => item.status === ItemStatus.CANCELLED);
  if (!hasPreviouslyCancelled) {
    await restoreOrderInventoryAll(tx, {
      branchId: params.branchId,
      orderId: params.orderId,
      userId: params.userId,
    });
    return;
  }

  const restoreDocId = `RESTORE:${params.orderId}:refund`;
  const alreadyRestored = await tx.inventoryTransaction.findFirst({
    where: {
      branchId: params.branchId,
      type: TransactionType.ADJUSTMENT,
      documentId: restoreDocId,
    },
    select: { id: true },
  });
  if (alreadyRestored) {
    return;
  }

  const saleTxns = await tx.inventoryTransaction.findMany({
    where: {
      branchId: params.branchId,
      type: TransactionType.SALE,
      OR: [
        { documentId: params.orderId },
        { documentId: { startsWith: `${params.orderId}:` } },
      ],
    },
    select: {
      materialId: true,
      quantity: true,
      cost: true,
    },
  });
  if (saleTxns.length === 0) {
    return;
  }

  const existingRestores = await tx.inventoryTransaction.findMany({
    where: {
      branchId: params.branchId,
      type: TransactionType.ADJUSTMENT,
      OR: [
        { documentId: `RESTORE:${params.orderId}` },
        { documentId: { startsWith: `RESTORE:${params.orderId}:` } },
      ],
    },
    select: {
      materialId: true,
      quantity: true,
    },
  });

  const soldByMaterial = new Map<string, { qty: number; costSum: number; costQty: number }>();
  for (const txn of saleTxns) {
    const qty = Math.abs(toNumber(txn.quantity, 0));
    if (qty <= 0) continue;
    const entry = soldByMaterial.get(txn.materialId) ?? { qty: 0, costSum: 0, costQty: 0 };
    entry.qty = roundQty(entry.qty + qty);
    if (txn.cost !== null && txn.cost !== undefined) {
      entry.costSum += qty * toNumber(txn.cost, 0);
      entry.costQty = roundQty(entry.costQty + qty);
    }
    soldByMaterial.set(txn.materialId, entry);
  }

  const alreadyRestoredByMaterial = new Map<string, number>();
  for (const txn of existingRestores) {
    const qty = Math.max(0, toNumber(txn.quantity, 0));
    if (qty <= 0) continue;
    alreadyRestoredByMaterial.set(
      txn.materialId,
      roundQty((alreadyRestoredByMaterial.get(txn.materialId) ?? 0) + qty),
    );
  }

  const activeNeededByMaterial = new Map<string, number>();
  const modifierMultById = new Map<string, number>();

  for (const item of activeItems) {
    const qtyNum = toNumber(item.quantity, 0);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) continue;
    const bomItems = await getFlattenedBOM(tx, item.variantId, qtyNum);
    for (const b of bomItems) {
      activeNeededByMaterial.set(
        b.materialId,
        roundQty((activeNeededByMaterial.get(b.materialId) ?? 0) + b.totalQuantity),
      );
    }

    const modSelections = extractModifierSelectionsForRestore(item);
    for (const sel of modSelections) {
      modifierMultById.set(
        sel.modifierOptionId,
        (modifierMultById.get(sel.modifierOptionId) ?? 0) + sel.qty * qtyNum,
      );
    }
  }

  const modIds = [...modifierMultById.keys()];
  if (modIds.length > 0) {
    const modOpts = await tx.modifierOption.findMany({
      where: { id: { in: modIds } },
      select: { id: true, materialId: true, materialAmount: true },
    });
    for (const opt of modOpts) {
      if (!opt.materialId) continue;
      const amt = toNumber(opt.materialAmount, 0);
      const mult = modifierMultById.get(opt.id) ?? 0;
      if (amt > 0 && mult > 0) {
        activeNeededByMaterial.set(
          opt.materialId,
          roundQty((activeNeededByMaterial.get(opt.materialId) ?? 0) + amt * mult),
        );
      }
    }
  }

  const restorePlan = new Map<string, { qty: number; avgCost: number | null }>();
  for (const [materialId, neededQty] of activeNeededByMaterial.entries()) {
    const sold = soldByMaterial.get(materialId);
    if (!sold) continue;
    const restoredSoFar = alreadyRestoredByMaterial.get(materialId) ?? 0;
    const maxRestorable = Math.max(0, roundQty(sold.qty - restoredSoFar));
    const restoreQty = roundQty(Math.min(neededQty, maxRestorable));
    if (restoreQty <= 0) continue;
    const avgCost = sold.costQty > 0 ? roundMoney(sold.costSum / sold.costQty) : null;
    restorePlan.set(materialId, { qty: restoreQty, avgCost });
  }

  const sortedMaterialIds = [...restorePlan.keys()].sort();
  if (sortedMaterialIds.length === 0) {
    return;
  }

  await ensureAndLockInventoryBalances(tx, params.branchId, sortedMaterialIds);

  for (const materialId of sortedMaterialIds) {
    const plan = restorePlan.get(materialId)!;
    await tx.inventoryBalance.upsert({
      where: { branchId_materialId: { branchId: params.branchId, materialId } },
      update: { quantity: { increment: plan.qty } },
      create: { branchId: params.branchId, materialId, quantity: plan.qty },
    });

    const batches = await tx.$queryRaw<
      Array<{ id: string; initialQty: unknown; remainingQty: unknown }>
    >(
      Prisma.sql`
        SELECT "id", "initialQty", "remainingQty"
        FROM "StockBatch"
        WHERE "branchId" = ${params.branchId}
          AND "materialId" = ${materialId}
          AND "remainingQty" < "initialQty"
        ORDER BY "expiryDate" DESC NULLS FIRST, "receivedDate" DESC, "id" DESC
        FOR UPDATE
      `,
    );

    let remainingToRestore = plan.qty;
    for (const batch of batches) {
      if (remainingToRestore <= 0) break;
      const initialQty = toNumber(batch.initialQty, 0);
      const currentRemaining = toNumber(batch.remainingQty, 0);
      const capacity = Math.max(0, roundQty(initialQty - currentRemaining));
      if (capacity <= 0) continue;

      const addBack = roundQty(Math.min(capacity, remainingToRestore));
      await tx.stockBatch.update({
        where: { id: batch.id },
        data: { remainingQty: roundQty(currentRemaining + addBack) },
      });
      remainingToRestore = Math.max(0, roundQty(remainingToRestore - addBack));
    }

    await tx.inventoryTransaction.create({
      data: {
        branchId: params.branchId,
        materialId,
        type: TransactionType.ADJUSTMENT,
        quantity: plan.qty,
        documentId: restoreDocId,
        cost: plan.avgCost,
        userId: params.userId,
      },
    });
  }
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
  return `${baseCode}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
}

export async function POST(
  request: Request,
  ctx: { params: Promise<{ orderId: string }> },
) {
  try {
    const guard = await requirePermission("order.read");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const { orderId } = await ctx.params;
    if (!OrderIdSchema.safeParse(orderId).success) {
      return Response.json({ error: "Invalid orderId", code: "VALIDATION_ERROR" }, { status: 400 });
    }

    const parsedBody = await parseJsonBody(request, RefundBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const ipAddress = getClientIp(request);

    const txResult = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
        );
        if (lockedRows.length === 0) {
          throw new RefundOrderError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }

        const order = await tx.order.findUnique({
          where: { id: orderId },
          select: {
            id: true,
            branchId: true,
            tableId: true,
            customerId: true,
            status: true,
            paymentStatus: true,
            paymentMethod: true,
            totalAmount: true,
            debtAmount: true,
            pointsRedeemed: true,
            pointsDiscount: true,
            pricing: true,
            version: true,
            branch: {
              select: {
                taxRate: true,
              },
            },
            customer: {
              select: {
                id: true,
                name: true,
              },
            },
            items: {
              select: {
                id: true,
                status: true,
                variantId: true,
                quantity: true,
                modifiers: true,
                itemModifiers: {
                  select: {
                    modifierOptionId: true,
                  },
                },
              },
            },
          },
        });
        if (!order) {
          throw new RefundOrderError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }

        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: order.branchId,
          })
        ) {
          throw new RefundOrderError(403, "FORBIDDEN", "Forbidden");
        }

        if (body.expectedVersion !== undefined && order.version !== body.expectedVersion) {
          throw new RefundOrderError(
            409,
            "ORDER_VERSION_CONFLICT",
            "Đơn hàng đã thay đổi, vui lòng tải lại trước khi hoàn tiền",
            {
              currentVersion: order.version,
              expectedVersion: body.expectedVersion,
            },
          );
        }

        if (order.status === OrderStatus.CANCELLED) {
          throw new RefundOrderError(
            409,
            "ORDER_ALREADY_CANCELLED",
            "Đơn hàng đã bị hủy/hoàn tiền trước đó",
          );
        }

        if (
          order.paymentStatus !== PayStatus.PAID &&
          order.paymentStatus !== PayStatus.PARTIAL
        ) {
          throw new RefundOrderError(
            409,
            "ORDER_NOT_PAID",
            "Chỉ có thể hoàn tiền cho đơn hàng đã thanh toán hoặc thanh toán một phần",
          );
        }

        let approvedByUserId: string | null = null;
        let overrideApprovalId: string | null = null;

        if (body.overrideToken) {
          const consumed = await consumeOverrideApproval(tx, {
            overrideToken: body.overrideToken,
            branchId: order.branchId,
            action: OverrideAction.PAID_REFUND,
            resourceType: "Order",
            resourceId: order.id,
          });
          approvedByUserId = consumed.approvedByUserId;
          overrideApprovalId = consumed.id;
        } else if (await canAsync(auth.role, "payment.refund")) {
          approvedByUserId = auth.userId;
        } else {
          throw new RefundOrderError(
            403,
            "OVERRIDE_REQUIRED",
            "Cần quyền hoàn tiền hoặc mã PIN quản lý phê duyệt",
            { action: OverrideAction.PAID_REFUND },
          );
        }

        // Load all SUCCEEDED Payment rows for this order
        const succeededPayments = await tx.payment.findMany({
          where: {
            orderId: order.id,
            status: PaymentStatus.SUCCEEDED,
          },
          select: {
            id: true,
            provider: true,
            amount: true,
          },
        });

        const orderTotal = Math.max(0, Math.round(toNumber(order.totalAmount, 0)));
        const orderDebt = Math.max(0, Math.round(toNumber(order.debtAmount, 0)));

        let cashCollected = 0;
        let bankCollected = 0;

        if (succeededPayments.length > 0) {
          for (const payment of succeededPayments) {
            const amt = Math.max(0, Math.round(toNumber(payment.amount, 0)));
            if (amt <= 0) continue;
            if (payment.provider === PaymentProvider.CASH) {
              cashCollected += amt;
            } else if (payment.provider !== PaymentProvider.DEBT) {
              bankCollected += amt;
            }
          }

          await tx.payment.updateMany({
            where: {
              id: { in: succeededPayments.map((p) => p.id) },
              status: PaymentStatus.SUCCEEDED,
            },
            data: {
              status: PaymentStatus.REFUNDED,
            },
          });
        } else {
          // Legacy paid/partial order with 0 Payment rows
          const legacyCollected =
            order.paymentStatus === PayStatus.PAID
              ? orderTotal
              : Math.max(0, orderTotal - orderDebt);

          if (
            !order.paymentMethod ||
            order.paymentMethod === PaymentMethod.CASH ||
            order.paymentMethod === PaymentMethod.DEBT
          ) {
            cashCollected = legacyCollected;
          } else {
            bankCollected = legacyCollected;
          }
        }

        const rawTotalCollected = cashCollected + bankCollected;

        // Cumulative refund guard: subtract any prior partial returns from /admin/returns
        const priorRefundCashAgg = await tx.cashEntry.aggregate({
          where: {
            branchId: order.branchId,
            orderId: order.id,
            type: CashEntryType.EXPENSE,
            status: CashEntryStatus.ACTIVE,
            category: "Hoàn tiền đơn hàng",
          },
          _sum: { amount: true },
        });
        const alreadyRefunded = Math.max(
          0,
          Math.round(toNumber(priorRefundCashAgg._sum.amount, 0)),
        );
        const remainingRefundable = Math.max(0, rawTotalCollected - alreadyRefunded);
        if (rawTotalCollected > 0 && alreadyRefunded > 0) {
          const ratio = remainingRefundable / rawTotalCollected;
          cashCollected = Math.round(cashCollected * ratio);
          bankCollected = Math.max(0, remainingRefundable - cashCollected);
        }

        const totalCollected = cashCollected + bankCollected;
        const shortId = order.id.slice(0, 8).toUpperCase();
        const partnerName = order.customer?.name ?? "Khách lẻ";
        const vnDate = getVnDateKey();
        const refundCodePrefix = `REF-${order.id.slice(0, 8)}-${Date.now().toString(36)}`;

        // Strictly append-only compensating reversal CashEntry rows (type: EXPENSE)
        const activeIncomeCashEntries =
          alreadyRefunded === 0
            ? await tx.cashEntry.findMany({
                where: {
                  branchId: order.branchId,
                  orderId: order.id,
                  type: CashEntryType.INCOME,
                  status: CashEntryStatus.ACTIVE,
                  reversesEntryId: null,
                  reversedBy: { is: null },
                },
                orderBy: { createdAt: "asc" },
                select: {
                  id: true,
                  code: true,
                  amount: true,
                  partner: true,
                },
              })
            : [];

        const createdCashEntryIds: string[] = [];
        let reversedViaOriginals = 0;

        if (totalCollected > 0) {
          const originalSum = activeIncomeCashEntries.reduce(
            (sum, e) => sum + Math.max(0, Math.round(toNumber(e.amount, 0))),
            0,
          );
          const hasRemainder = totalCollected > originalSum;

          for (let i = 0; i < activeIncomeCashEntries.length; i += 1) {
            const orig = activeIncomeCashEntries[i]!;
            const origAmt = Math.max(0, Math.round(toNumber(orig.amount, 0)));
            if (origAmt <= 0) continue;

            const candidateCode =
              activeIncomeCashEntries.length === 1 && !hasRemainder
                ? refundCodePrefix
                : `${refundCodePrefix}-${i + 1}`;
            const uniqueCode = await resolveUniqueCashCode(tx, order.branchId, candidateCode);

            const rev = await tx.cashEntry.create({
              data: {
                branchId: order.branchId,
                code: uniqueCode,
                type: CashEntryType.EXPENSE,
                category: "Hoàn tiền đơn hàng",
                partner: orig.partner || partnerName,
                amount: origAmt,
                createdDate: vnDate,
                note: `Hoàn tiền đơn #${shortId} (đảo ${orig.code}): ${body.reason}`,
                status: CashEntryStatus.ACTIVE,
                orderId: order.id,
                userId: auth.userId,
                reversesEntryId: orig.id,
              },
              select: { id: true },
            });
            createdCashEntryIds.push(rev.id);
            reversedViaOriginals += origAmt;
          }

          const remainingCashToReverse = Math.max(0, totalCollected - reversedViaOriginals);
          if (remainingCashToReverse > 0) {
            const candidateCode =
              createdCashEntryIds.length === 0 ? refundCodePrefix : `${refundCodePrefix}-R`;
            const uniqueCode = await resolveUniqueCashCode(tx, order.branchId, candidateCode);

            const rev = await tx.cashEntry.create({
              data: {
                branchId: order.branchId,
                code: uniqueCode,
                type: CashEntryType.EXPENSE,
                category: "Hoàn tiền đơn hàng",
                partner: partnerName,
                amount: remainingCashToReverse,
                createdDate: vnDate,
                note: `Hoàn tiền đơn #${shortId}: ${body.reason}`,
                status: CashEntryStatus.ACTIVE,
                orderId: order.id,
                userId: auth.userId,
              },
              select: { id: true },
            });
            createdCashEntryIds.push(rev.id);
          }
        }

        // Append balanced compensating AccountingEntry rows:
        // Debit 5212 (Sales Returns / Revenue Reversal) + Debit 33311 (Output VAT Reversal)
        // Credit 1111 (Cash) + Credit 1121 (Bank/QR/Card) + Credit 131 (Receivables)
        const pricingRecord = extractPricingRecord(order.pricing);
        const rawTax = pricingRecord.taxTotal ?? pricingRecord.totalTax ?? pricingRecord.tax;
        const creditBaseTotal = cashCollected + bankCollected + orderDebt;
        const accountingTotal = Math.max(orderTotal, creditBaseTotal);

        let taxToReverse: number;
        if (rawTax !== undefined && rawTax !== null) {
          taxToReverse = Math.max(0, Math.min(accountingTotal, Math.round(toNumber(rawTax, 0))));
        } else {
          const fallbackRate = Math.max(0, toNumber(order.branch.taxRate, 0));
          const netEst = fallbackRate > 0 ? Math.round(accountingTotal / (1 + fallbackRate)) : accountingTotal;
          taxToReverse = Math.max(0, accountingTotal - netEst);
        }
        const revenueToReverse = Math.max(0, accountingTotal - taxToReverse);
        const receivableToReverse =
          creditBaseTotal < accountingTotal
            ? orderDebt + (accountingTotal - creditBaseTotal)
            : orderDebt;

        const accountingRows = buildBalancedJournalEntries(
          [
            { account: "5212", amount: revenueToReverse, label: "giảm trừ doanh thu" },
            { account: "33311", amount: taxToReverse, label: "đảo thuế GTGT đầu ra" },
          ],
          [
            { account: "1111", amount: cashCollected, label: "hoàn tiền mặt" },
            { account: "1121", amount: bankCollected, label: "hoàn chuyển khoản/thẻ/QR" },
            { account: "131", amount: receivableToReverse, label: "hủy công nợ phải thu" },
          ],
          (debitLeg, creditLeg) =>
            `Hoàn tiền đơn #${shortId} (${debitLeg.label} / ${creditLeg.label}): ${body.reason}`,
        );

        const refundDocCode = `REF-${shortId}`;
        if (accountingRows.length > 0) {
          await tx.accountingEntry.createMany({
            data: accountingRows.map((row) => ({
              branchId: order.branchId,
              doc: refundDocCode,
              debit: row.debit,
              credit: row.credit,
              amount: row.amount,
              note: row.note,
              orderId: order.id,
            })),
          });
        }

        // Lock Customer FOR UPDATE, reverse debt, claw back earned loyalty points, AND restore redeemed points
        let debtDecremented = 0;
        let pointsClawedBack = 0;
        let pointsRestored = 0;

        if (order.customerId) {
          await tx.$queryRaw(
            Prisma.sql`SELECT "id" FROM "Customer" WHERE "id" = ${order.customerId} FOR UPDATE`,
          );

          const [customer, loyaltyConfig] = await Promise.all([
            tx.customer.findUnique({
              where: { id: order.customerId },
              select: { id: true, debt: true, points: true },
            }),
            loadBranchLoyaltyConfigInTx(tx, order.branchId),
          ]);

          if (customer) {
            const currentDebt = Math.max(0, Math.round(toNumber(customer.debt, 0)));
            debtDecremented = Math.min(currentDebt, orderDebt);

            const recordedPointsRaw = pricingRecord.pointsEarned;
            const targetClawback =
              typeof recordedPointsRaw === "number" && Number.isFinite(recordedPointsRaw)
                ? Math.max(0, Math.floor(recordedPointsRaw))
                : calculateEarnedPoints(totalCollected, loyaltyConfig);
            pointsRestored = Math.max(0, Math.floor(order.pointsRedeemed ?? 0));

            const nextPoints = Math.max(0, customer.points - targetClawback + pointsRestored);
            pointsClawedBack = Math.min(
              Math.max(0, customer.points + pointsRestored),
              targetClawback,
            );

            if (debtDecremented > 0 || nextPoints !== customer.points) {
              await tx.customer.update({
                where: { id: customer.id },
                data: {
                  ...(debtDecremented > 0
                    ? { debt: Math.max(0, currentDebt - debtDecremented) }
                    : {}),
                  ...(nextPoints !== customer.points ? { points: nextPoints } : {}),
                },
              });
            }
          }
        }

        // Optionally restore inventory for non-CANCELLED items
        if (body.restoreInventory) {
          await restoreNonCancelledOrderItemsInventory(tx, {
            branchId: order.branchId,
            orderId: order.id,
            items: order.items,
            userId: auth.userId,
          });
        }

        const now = new Date();
        const activeItemIds = order.items
          .filter((item) => item.status !== ItemStatus.CANCELLED)
          .map((item) => item.id);
        if (activeItemIds.length > 0) {
          await tx.orderItem.updateMany({
            where: {
              id: { in: activeItemIds },
              status: { not: ItemStatus.CANCELLED },
            },
            data: {
              status: ItemStatus.CANCELLED,
              voidedByUserId: auth.userId,
              voidedAt: now,
            },
          });
        }

        const refundSnapshot = {
          refundedAt: now.toISOString(),
          refundedByUserId: auth.userId,
          approvedByUserId,
          overrideApprovalId,
          reason: body.reason,
          restoreInventory: body.restoreInventory,
          previousStatus: order.status,
          previousPaymentStatus: order.paymentStatus,
          cashRefunded: cashCollected,
          bankRefunded: bankCollected,
          totalRefunded: totalCollected,
          debtReversed: debtDecremented,
          pointsClawedBack,
          pointsRestored,
          pointsDiscountReversed: Math.max(0, Math.round(toNumber(order.pointsDiscount, 0))),
          refundedPaymentIds: succeededPayments.map((p) => p.id),
          reversalCashEntryIds: createdCashEntryIds,
        };

        const nextPricing: Prisma.InputJsonValue = {
          ...pricingRecord,
          refund: refundSnapshot,
        } as Prisma.InputJsonValue;

        await tx.order.update({
          where: { id: order.id },
          data: {
            status: OrderStatus.CANCELLED,
            paymentStatus: PayStatus.UNPAID,
            debtAmount: 0,
            version: { increment: 1 },
            pricing: nextPricing,
          },
        });

        const releasedTables = await releaseAllOrderTablesInTx(tx, order.id, order.tableId);

        const updatedOrder = await tx.order.findUniqueOrThrow({
          where: { id: order.id },
          include: ORDER_FULL_INCLUDE,
        });

        await tx.auditLog.create({
          data: {
            branchId: order.branchId,
            userId: auth.userId,
            action: "order.refund",
            entity: "Order",
            entityId: order.id,
            oldValue: {
              status: order.status,
              paymentStatus: order.paymentStatus,
              paymentMethod: order.paymentMethod,
              totalAmount: orderTotal,
              debtAmount: orderDebt,
              pointsRedeemed: order.pointsRedeemed,
              pointsDiscount: toNumber(order.pointsDiscount, 0),
              version: order.version,
            },
            newValue: {
              status: updatedOrder.status,
              paymentStatus: updatedOrder.paymentStatus,
              debtAmount: 0,
              version: updatedOrder.version,
              ...refundSnapshot,
              accountingEntryCount: accountingRows.length,
              releasedTableId: releasedTables[0]?.id ?? null,
              releasedTableIds: releasedTables.map((t) => t.id),
            },
            ipAddress,
          },
        });

        return {
          order: updatedOrder,
          releasedTables,
          refund: refundSnapshot,
        };
      }),
    );

    const serialized = serializeOrder(txResult.order);
    emitOrderRealtime("order:updated", serialized);
    for (const table of txResult.releasedTables) {
      emitBranchEvent(table.branchId, "table:updated", table);
      emitTableEvent(table.id, "table:updated", table);
    }

    return Response.json({
      order: serialized,
      refund: txResult.refund,
    });
  } catch (error) {
    if (error instanceof OverrideError) {
      return Response.json(
        { error: error.message, code: error.code },
        { status: error.status },
      );
    }
    if (error instanceof RefundOrderError) {
      return Response.json(
        {
          error: error.message,
          code: error.code,
          ...(error.details ?? {}),
        },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "POST /api/orders/[orderId]/refund");
  }
}
