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
  TableStatus,
  TransactionType,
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
  ensureAndLockInventoryBalances,
  getFlattenedBOM,
} from "@/lib/enterprise/inventory";
import { getVnDateKey, toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { emitBranchEvent, emitTableEvent } from "@/lib/realtime";
import {
  emitOrderRealtime,
  extractPricingRecord,
  ORDER_FULL_INCLUDE,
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
  quantity: number;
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
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue;
    const bomItems = await getFlattenedBOM(tx, item.variantId, item.quantity);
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
        (modifierMultById.get(sel.modifierOptionId) ?? 0) + sel.qty * item.quantity,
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

