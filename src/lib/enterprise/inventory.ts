import { DocumentType, Prisma, TransactionType, type PrismaClient } from "@prisma/client";
import { toNumber } from "@/lib/format";

export type InventoryTx = Prisma.TransactionClient | PrismaClient;

export const MAX_BOM_DEPTH = 10;

function roundQty(value: number): number {
  const rounded = Number(value.toFixed(4));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function roundMoney(value: number): number {
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function parseOptionalDate(raw: Date | string | null | undefined): Date | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw;
  }
  const trimmed = String(raw).trim();
  if (trimmed.length === 0) return null;
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export class InsufficientInventoryError extends Error {
  readonly status = 409;
  readonly materialId: string;
  readonly available: number;
  readonly required: number;

  constructor(materialId: string, available: number, required: number) {
    super(
      `Insufficient inventory for material ${materialId}: available ${available}, required ${required}`,
    );
    this.name = "InsufficientInventoryError";
    this.materialId = materialId;
    this.available = available;
    this.required = required;
  }
}

export class ExpiredInventoryError extends Error {
  readonly status = 409;
  readonly materialId: string;
  readonly available: number;
  readonly required: number;
  readonly expiredQuantity: number;

  constructor(
    materialId: string,
    available: number,
    required: number,
    expiredQuantity = 0,
  ) {
    super(
      `Expired stock blocks usable inventory for material ${materialId}: non-expired available ${available}, required ${required}`,
    );
    this.name = "ExpiredInventoryError";
    this.materialId = materialId;
    this.available = available;
    this.required = required;
    this.expiredQuantity = expiredQuantity;
  }
}

export class InventoryDocumentError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, message: string, code = "INVENTORY_DOCUMENT_INVALID") {
    super(message);
    this.name = "InventoryDocumentError";
    this.status = status;
    this.code = code;
  }
}

export type ModifierSelectionInput = string | { modifierOptionId: string; qty?: number };

export type DeductInventoryItem = {
  variantId: string;
  quantity: number;
  modifierOptionIds?: ModifierSelectionInput[];
  modifiers?: unknown;
};

export type DeductInventoryParams = {
  branchId: string;
  orderId: string;
  items: DeductInventoryItem[];
  userId?: string;
  allowNegative?: boolean;
};

export type DeductInventoryResult = {
  skipped: boolean;
  deductions: Array<{ materialId: string; quantity: number; cost: number | null }>;
};

export type RestoreInventoryParams = {
  branchId: string;
  orderId: string;
  userId?: string;
};

export type RestoreInventoryResult = {
  skipped: boolean;
  restored: Array<{ materialId: string; quantity: number; cost: number | null }>;
};

export type FlattenedBomItem = {
  materialId: string;
  totalQuantity: number;
};

export type InventoryDocumentStockLineInput = {
  id?: string;
  materialId: string;
  quantity: unknown;
  unitCost?: unknown;
  batchCode?: string | null;
  expiryDate?: Date | string | null;
  countedQty?: unknown;
};

export type ApplyInventoryDocumentStockParams = {
  document: {
    id: string;
    branchId: string;
    type: DocumentType;
    fromBranchId?: string | null;
    toBranchId?: string | null;
  };
  lines: InventoryDocumentStockLineInput[];
  userId?: string | null;
  allowNegative?: boolean;
};

export type ApplyInventoryDocumentStockResult = {
  applied: boolean;
  lineVariances: Array<{ lineId?: string; materialId: string; varianceQty: number }>;
  totalVariance: number;
};

export type SyncInventoryBatchDeltaParams = {
  branchId: string;
  materialId: string;
  delta: number;
  unitCost?: number;
  expiryDate?: Date | null;
  allowExpiredDrain?: boolean;
};

export type SyncInventoryBatchDeltaResult = {
  weightedUnitCost: number | null;
  consumedQty: number;
  createdBatchId: string | null;
};

type RawBatchRow = {
  id: string;
  remainingQty: unknown;
  unitCost: unknown;
  expiryDate?: Date | string | null;
};

type LockedBatchRow = {
  id: string;
  remainingQty: number;
  unitCost: number;
  expiryDate: Date | null;
};

function extractModifierSelections(
  item: DeductInventoryItem,
): Array<{ modifierOptionId: string; qty: number }> {
  const rawList: unknown[] = [];

  if (Array.isArray(item.modifierOptionIds)) {
    rawList.push(...item.modifierOptionIds);
  } else if (Array.isArray(item.modifiers)) {
    rawList.push(...item.modifiers);
  } else if (
    item.modifiers &&
    typeof item.modifiers === "object" &&
    "selected" in item.modifiers &&
    Array.isArray((item.modifiers as { selected?: unknown }).selected)
  ) {
    rawList.push(...(item.modifiers as { selected: unknown[] }).selected);
  }

  const out: Array<{ modifierOptionId: string; qty: number }> = [];
  for (const entry of rawList) {
    if (typeof entry === "string" && entry.length > 0) {
      out.push({ modifierOptionId: entry, qty: 1 });
    } else if (entry && typeof entry === "object" && "modifierOptionId" in entry) {
      const id = (entry as { modifierOptionId?: unknown }).modifierOptionId;
      const qtyRaw = (entry as { qty?: unknown }).qty;
      const qty =
        typeof qtyRaw === "number" && Number.isFinite(qtyRaw) && qtyRaw > 0
          ? Math.floor(qtyRaw)
          : 1;
      if (typeof id === "string" && id.length > 0) {
        out.push({ modifierOptionId: id, qty });
      }
    }
  }
  return out;
}

/**
 * Atomically pre-inserts missing InventoryBalance rows (ON CONFLICT DO NOTHING) in deterministic
 * sorted materialId order and locks them with SELECT ... FOR UPDATE to prevent lost updates,
 * duplicate key races, and AB-BA deadlocks (PostgreSQL Explicit Locking).
 */
export async function ensureAndLockInventoryBalances(
  tx: InventoryTx,
  branchId: string,
  materialIds: readonly string[],
): Promise<Map<string, number>> {
  const sortedMaterialIds = [...new Set(materialIds.filter(Boolean))].sort();
  const balanceByMaterial = new Map<string, number>();
  if (sortedMaterialIds.length === 0) {
    return balanceByMaterial;
  }

  const valueTuples = sortedMaterialIds.map(
    (materialId) => Prisma.sql`(${branchId}, ${materialId}, 0, 0)`,
  );

  await tx.$executeRaw(
    Prisma.sql`
      INSERT INTO "InventoryBalance" ("branchId", "materialId", "quantity", "minThreshold")
      VALUES ${Prisma.join(valueTuples)}
      ON CONFLICT ("branchId", "materialId") DO NOTHING
    `,
  );

  const lockedBalances = await tx.$queryRaw<Array<{ materialId: string; quantity: unknown }>>(
    Prisma.sql`
      SELECT "materialId", "quantity"
      FROM "InventoryBalance"
      WHERE "branchId" = ${branchId}
        AND "materialId" IN (${Prisma.join(sortedMaterialIds)})
      ORDER BY "materialId" ASC
      FOR UPDATE
    `,
  );

  for (const row of lockedBalances) {
    balanceByMaterial.set(row.materialId, toNumber(row.quantity, 0));
  }

  return balanceByMaterial;
}

async function lockNonExpiredFefoBatches(
  tx: InventoryTx,
  branchId: string,
  materialId: string,
): Promise<LockedBatchRow[]> {
  const rows = await tx.$queryRaw<RawBatchRow[]>(
    Prisma.sql`
      SELECT "id", "remainingQty", "unitCost", "expiryDate"
      FROM "StockBatch"
      WHERE "branchId" = ${branchId}
        AND "materialId" = ${materialId}
        AND "remainingQty" > 0
        AND ("expiryDate" IS NULL OR "expiryDate" >= NOW())
      ORDER BY "expiryDate" ASC NULLS LAST, "receivedDate" ASC, "id" ASC
      FOR UPDATE
    `,
  );

  return rows.map((row) => ({
    id: row.id,
    remainingQty: roundQty(toNumber(row.remainingQty, 0)),
    unitCost: toNumber(row.unitCost, 0),
    expiryDate: parseOptionalDate(row.expiryDate),
  }));
}

async function lockExpiredFefoBatches(
  tx: InventoryTx,
  branchId: string,
  materialId: string,
): Promise<LockedBatchRow[]> {
  const rows = await tx.$queryRaw<RawBatchRow[]>(
    Prisma.sql`
      SELECT "id", "remainingQty", "unitCost", "expiryDate"
      FROM "StockBatch"
      WHERE "branchId" = ${branchId}
        AND "materialId" = ${materialId}
        AND "remainingQty" > 0
        AND "expiryDate" < NOW()
      ORDER BY "expiryDate" ASC, "receivedDate" ASC, "id" ASC
      FOR UPDATE
    `,
  );

  return rows.map((row) => ({
    id: row.id,
    remainingQty: roundQty(toNumber(row.remainingQty, 0)),
    unitCost: toNumber(row.unitCost, 0),
    expiryDate: parseOptionalDate(row.expiryDate),
  }));
}

async function queryExpiredBatchRemainingSum(
  tx: InventoryTx,
  branchId: string,
  materialId: string,
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ expiredQty: unknown }>>(
    Prisma.sql`
      SELECT COALESCE(SUM("remainingQty"), 0) AS "expiredQty"
      FROM "StockBatch"
      WHERE "branchId" = ${branchId}
        AND "materialId" = ${materialId}
        AND "remainingQty" > 0
        AND "expiryDate" < NOW()
    `,
  );
  return roundQty(toNumber(rows[0]?.expiredQty, 0));
}

async function loadAndValidateFefoBatchesInTx(
  tx: InventoryTx,
  params: {
    branchId: string;
    sortedMaterialIds: string[];
    requiredByMaterial: Map<string, number>;
    balanceByMaterial: Map<string, number>;
    allowNegative: boolean;
    enforceExpiry: boolean;
  },
): Promise<Map<string, LockedBatchRow[]>> {
  const {
    branchId,
    sortedMaterialIds,
    requiredByMaterial,
    balanceByMaterial,
    allowNegative,
    enforceExpiry,
  } = params;

  if (!allowNegative) {
    for (const materialId of sortedMaterialIds) {
      const available = roundQty(balanceByMaterial.get(materialId) ?? 0);
      const required = roundQty(requiredByMaterial.get(materialId) ?? 0);
      if (available < required) {
        throw new InsufficientInventoryError(materialId, available, required);
      }
    }
  }

  const batchesByMaterial = new Map<string, LockedBatchRow[]>();

  for (const materialId of sortedMaterialIds) {
    const required = roundQty(requiredByMaterial.get(materialId) ?? 0);
    const available = roundQty(balanceByMaterial.get(materialId) ?? 0);
    const batches = await lockNonExpiredFefoBatches(tx, branchId, materialId);
    batchesByMaterial.set(materialId, batches);

    if (!allowNegative && enforceExpiry && required > 0) {
      const nonExpiredAvailable = roundQty(
        batches.reduce((sum, batch) => sum + Math.max(0, batch.remainingQty), 0),
      );

      if (nonExpiredAvailable < required) {
        const expiredQty = await queryExpiredBatchRemainingSum(tx, branchId, materialId);
        const totalBatchRemaining = roundQty(nonExpiredAvailable + expiredQty);

        if (
          expiredQty > 0 &&
          (totalBatchRemaining >= required || roundQty(available - expiredQty) < required)
        ) {
          throw new ExpiredInventoryError(materialId, nonExpiredAvailable, required, expiredQty);
        }
      }
    }
  }

  return batchesByMaterial;
}

async function consumeLockedFefoBatchesInTx(
  tx: InventoryTx,
  batches: LockedBatchRow[],
  required: number,
): Promise<{
  consumedQty: number;
  remainingDeficit: number;
  weightedUnitCost: number | null;
  earliestExpiryDate: Date | null;
}> {
  let remainingToDeduct = roundQty(required);
  let totalCost = 0;
  let costedQty = 0;
  let earliestExpiryDate: Date | null = null;

  for (const batch of batches) {
    if (remainingToDeduct <= 0) break;
    if (batch.remainingQty <= 0) continue;

    const take = roundQty(Math.min(batch.remainingQty, remainingToDeduct));
    if (take <= 0) continue;

    const nextRemaining = Math.max(0, roundQty(batch.remainingQty - take));
    await tx.stockBatch.update({
      where: { id: batch.id },
      data: { remainingQty: nextRemaining },
    });

    batch.remainingQty = nextRemaining;
    totalCost += take * batch.unitCost;
    costedQty = roundQty(costedQty + take);
    remainingToDeduct = Math.max(0, roundQty(remainingToDeduct - take));

    if (batch.expiryDate) {
      if (!earliestExpiryDate || batch.expiryDate.getTime() < earliestExpiryDate.getTime()) {
        earliestExpiryDate = batch.expiryDate;
      }
    }
  }

  const weightedUnitCost = costedQty > 0 ? roundMoney(totalCost / costedQty) : null;
  return {
    consumedQty: costedQty,
    remainingDeficit: remainingToDeduct,
    weightedUnitCost,
    earliestExpiryDate,
  };
}

/**
 * Synchronizes StockBatch records with an InventoryBalance delta inside an already-locked transaction
 * so StockBatch totals never diverge from InventoryBalance.
 */
export async function syncInventoryBatchDeltaInTx(
  tx: InventoryTx,
  params: SyncInventoryBatchDeltaParams,
): Promise<SyncInventoryBatchDeltaResult> {
  const delta = roundQty(params.delta);
  if (delta === 0) {
    return { weightedUnitCost: null, consumedQty: 0, createdBatchId: null };
  }

  if (delta > 0) {
    const unitCost = roundMoney(Math.max(0, toNumber(params.unitCost, 0)));
    const batch = await tx.stockBatch.create({
      data: {
        branchId: params.branchId,
        materialId: params.materialId,
        initialQty: delta,
        remainingQty: delta,
        unitCost,
        expiryDate: params.expiryDate ?? null,
      },
      select: { id: true },
    });
    return {
      weightedUnitCost: unitCost > 0 ? unitCost : null,
      consumedQty: 0,
      createdBatchId: batch.id,
    };
  }

  const absDelta = roundQty(Math.abs(delta));
  const nonExpiredBatches = await lockNonExpiredFefoBatches(
    tx,
    params.branchId,
    params.materialId,
  );
  const firstPass = await consumeLockedFefoBatchesInTx(tx, nonExpiredBatches, absDelta);

  if (firstPass.remainingDeficit > 0 && params.allowExpiredDrain) {
    const expiredBatches = await lockExpiredFefoBatches(
      tx,
      params.branchId,
      params.materialId,
    );
    const secondPass = await consumeLockedFefoBatchesInTx(
      tx,
      expiredBatches,
      firstPass.remainingDeficit,
    );
    const totalConsumed = roundQty(firstPass.consumedQty + secondPass.consumedQty);
    const totalValue =
      (firstPass.weightedUnitCost ?? 0) * firstPass.consumedQty +
      (secondPass.weightedUnitCost ?? 0) * secondPass.consumedQty;
    return {
      weightedUnitCost: totalConsumed > 0 ? roundMoney(totalValue / totalConsumed) : null,
      consumedQty: totalConsumed,
      createdBatchId: null,
    };
  }

  return {
    weightedUnitCost: firstPass.weightedUnitCost,
    consumedQty: firstPass.consumedQty,
    createdBatchId: null,
  };
}

/**
 * Recursively flattens the BOM for a product variant with cycle detection and max depth guard.
 * Handles both direct materialId and nested childVariantId independently.
 */
export async function getFlattenedBOM(
  tx: InventoryTx,
  variantId: string,
  multiplier: number,
  visited: Set<string> = new Set(),
  depth = 0,
): Promise<FlattenedBomItem[]> {
  if (depth > MAX_BOM_DEPTH) {
    throw new Error(`BOM recursion depth exceeded max (${MAX_BOM_DEPTH}) at variant ${variantId}`);
  }
  if (visited.has(variantId)) {
    throw new Error(`Cyclic BOM detected at variant ${variantId}`);
  }
  if (!Number.isFinite(multiplier) || multiplier <= 0) {
    return [];
  }

  const nextVisited = new Set(visited);
  nextVisited.add(variantId);

  const bomEntries = await tx.bOM.findMany({
    where: { variantId },
    select: {
      materialId: true,
      childVariantId: true,
      quantity: true,
    },
  });

  const flattened: FlattenedBomItem[] = [];

  for (const entry of bomEntries) {
    const qty = toNumber(entry.quantity, 0);
    if (qty <= 0) continue;
    const scaled = qty * multiplier;

    if (entry.materialId) {
      flattened.push({ materialId: entry.materialId, totalQuantity: scaled });
    }

    if (entry.childVariantId) {
      const subItems = await getFlattenedBOM(
        tx,
        entry.childVariantId,
        scaled,
        nextVisited,
        depth + 1,
      );
      flattened.push(...subItems);
    }
  }

  return flattened;
}

/**
 * Atomically deducts inventory for an order inside the caller's Prisma transaction.
 * Features:
 * - Idempotent by (branchId, SALE, documentId=orderId)
 * - Aggregates recursive BOM + ModifierOption materials
 * - Pre-inserts missing InventoryBalance rows (ON CONFLICT DO NOTHING) + deterministic sorted FOR UPDATE lock
 * - Respects allowNegative flag (throws InsufficientInventoryError or ExpiredInventoryError when false)
 * - Non-expired FEFO / FIFO StockBatch consumption scoped by branchId with weighted cost ledger recording
 */
export async function deductInventory(
  tx: InventoryTx,
  params: DeductInventoryParams,
): Promise<DeductInventoryResult> {
  const { branchId, orderId, items, userId, allowNegative = false } = params;

  // 1. Idempotency check
  const existing = await tx.inventoryTransaction.findFirst({
    where: {
      branchId,
      type: TransactionType.SALE,
      documentId: orderId,
    },
    select: { id: true },
  });
  if (existing) {
    return { skipped: true, deductions: [] };
  }

  // 2. Aggregate required materials from BOM + Modifiers
  const requiredByMaterial = new Map<string, number>();
  const modifierMultiplierById = new Map<string, number>();

  for (const item of items) {
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue;

    const bomItems = await getFlattenedBOM(tx, item.variantId, item.quantity);
    for (const b of bomItems) {
      requiredByMaterial.set(
        b.materialId,
        roundQty((requiredByMaterial.get(b.materialId) ?? 0) + b.totalQuantity),
      );
    }

    const modSelections = extractModifierSelections(item);
    for (const sel of modSelections) {
      const totalModQty = sel.qty * item.quantity;
      modifierMultiplierById.set(
        sel.modifierOptionId,
        (modifierMultiplierById.get(sel.modifierOptionId) ?? 0) + totalModQty,
      );
    }
  }

  const modifierIds = [...modifierMultiplierById.keys()];
  if (modifierIds.length > 0) {
    const modifierOptions = await tx.modifierOption.findMany({
      where: { id: { in: modifierIds } },
      select: { id: true, materialId: true, materialAmount: true },
    });

    for (const opt of modifierOptions) {
      if (!opt.materialId) continue;
      const amount = toNumber(opt.materialAmount, 0);
      const mult = modifierMultiplierById.get(opt.id) ?? 0;
      if (amount > 0 && mult > 0) {
        requiredByMaterial.set(
          opt.materialId,
          roundQty((requiredByMaterial.get(opt.materialId) ?? 0) + amount * mult),
        );
      }
    }
  }

  for (const [materialId, qty] of requiredByMaterial.entries()) {
    if (!Number.isFinite(qty) || qty <= 0) {
      requiredByMaterial.delete(materialId);
    }
  }

  const sortedMaterialIds = [...requiredByMaterial.keys()].sort();
  if (sortedMaterialIds.length === 0) {
    return { skipped: false, deductions: [] };
  }

  // 3. Pre-insert missing InventoryBalance rows & lock in sorted materialId order
  const balanceByMaterial = await ensureAndLockInventoryBalances(
    tx,
    branchId,
    sortedMaterialIds,
  );

  // 4. Validate balance sufficiency and non-expired FEFO batches before any mutations
  const batchesByMaterial = await loadAndValidateFefoBatchesInTx(tx, {
    branchId,
    sortedMaterialIds,
    requiredByMaterial,
    balanceByMaterial,
    allowNegative,
    enforceExpiry: true,
  });

  // 5. Consume StockBatches (FEFO then FIFO) scoped by branchId, update InventoryBalance & append ledger
  const deductions: Array<{ materialId: string; quantity: number; cost: number | null }> = [];

  for (const materialId of sortedMaterialIds) {
    const required = requiredByMaterial.get(materialId)!;
    const batches = batchesByMaterial.get(materialId) ?? [];
    const { weightedUnitCost } = await consumeLockedFefoBatchesInTx(tx, batches, required);

    await tx.inventoryBalance.upsert({
      where: { branchId_materialId: { branchId, materialId } },
      update: { quantity: { decrement: required } },
      create: { branchId, materialId, quantity: -required },
    });

    await tx.inventoryTransaction.create({
      data: {
        branchId,
        materialId,
        type: TransactionType.SALE,
        quantity: -required,
        documentId: orderId,
        cost: weightedUnitCost,
        userId,
      },
    });

    deductions.push({
      materialId,
      quantity: required,
      cost: weightedUnitCost,
    });
  }

  return { skipped: false, deductions };
}

/**
 * Atomically and idempotently restores inventory previously deducted for an order (e.g. on order cancel).
 */
export async function restoreInventory(
  tx: InventoryTx,
  params: RestoreInventoryParams,
): Promise<RestoreInventoryResult> {
  const { branchId, orderId, userId } = params;
  const restoreDocId = `RESTORE:${orderId}`;

  // 1. Idempotency check
  const alreadyRestored = await tx.inventoryTransaction.findFirst({
    where: {
      branchId,
      type: TransactionType.ADJUSTMENT,
      documentId: restoreDocId,
    },
    select: { id: true },
  });
  if (alreadyRestored) {
    return { skipped: true, restored: [] };
  }

  // 2. Find original SALE transactions for this order
  const saleTxns = await tx.inventoryTransaction.findMany({
    where: {
      branchId,
      type: TransactionType.SALE,
      documentId: orderId,
    },
    select: {
      materialId: true,
      quantity: true,
      cost: true,
    },
  });

  if (saleTxns.length === 0) {
    return { skipped: true, restored: [] };
  }

  const restoreByMaterial = new Map<string, { qty: number; costSum: number; costQty: number }>();
  for (const txn of saleTxns) {
    const deductedQty = Math.abs(toNumber(txn.quantity, 0));
    if (deductedQty <= 0) continue;
    const entry = restoreByMaterial.get(txn.materialId) ?? { qty: 0, costSum: 0, costQty: 0 };
    entry.qty += deductedQty;
    if (txn.cost !== null && txn.cost !== undefined) {
      entry.costSum += deductedQty * toNumber(txn.cost, 0);
      entry.costQty += deductedQty;
    }
    restoreByMaterial.set(txn.materialId, entry);
  }

  const sortedMaterialIds = [...restoreByMaterial.keys()].sort();
  if (sortedMaterialIds.length === 0) {
    return { skipped: true, restored: [] };
  }

  // 3. Pre-insert missing InventoryBalance rows & lock in sorted materialId order
  await ensureAndLockInventoryBalances(tx, branchId, sortedMaterialIds);

  // 4. Restore balances, batches & append ledger
  const restored: Array<{ materialId: string; quantity: number; cost: number | null }> = [];

  for (const materialId of sortedMaterialIds) {
    const entry = restoreByMaterial.get(materialId)!;
    const restoreQty = roundQty(entry.qty);
    const avgCost = entry.costQty > 0 ? roundMoney(entry.costSum / entry.costQty) : null;

    await tx.inventoryBalance.upsert({
      where: { branchId_materialId: { branchId, materialId } },
      update: { quantity: { increment: restoreQty } },
      create: { branchId, materialId, quantity: restoreQty },
    });

    // Restore StockBatch capacity (reverse of FEFO/FIFO consumption)
    const batches = await tx.$queryRaw<
      Array<{ id: string; initialQty: unknown; remainingQty: unknown }>
    >(
      Prisma.sql`
        SELECT "id", "initialQty", "remainingQty"
        FROM "StockBatch"
        WHERE "branchId" = ${branchId}
          AND "materialId" = ${materialId}
          AND "remainingQty" < "initialQty"
        ORDER BY "expiryDate" DESC NULLS FIRST, "receivedDate" DESC, "id" DESC
        FOR UPDATE
      `,
    );

    let remainingToRestore = restoreQty;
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
        branchId,
        materialId,
        type: TransactionType.ADJUSTMENT,
        quantity: restoreQty,
        documentId: restoreDocId,
        cost: avgCost,
        userId,
      },
    });

    restored.push({
      materialId,
      quantity: restoreQty,
      cost: avgCost,
    });
  }

  return { skipped: false, restored };
}

async function resolveAllowNegativeInTx(tx: InventoryTx, branchId: string): Promise<boolean> {
  const settings = await tx.branchSetting.findMany({
    where: {
      branchId,
      key: { in: ["allow_negative_stock", "inventory.allow_negative"] },
    },
    select: { key: true, value: true, enabled: true },
  });

  const preferred =
    settings.find((s) => s.key === "allow_negative_stock") ??
    settings.find((s) => s.key === "inventory.allow_negative");

  if (!preferred || !preferred.enabled) return false;
  const normalized = preferred.value.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "bật";
}

