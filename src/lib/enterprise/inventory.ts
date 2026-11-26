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

