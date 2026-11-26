import {
  BillPrintType,
  ItemStatus,
  OrderStatus,
  OverrideAction,
  PayStatus,
  Prisma,
  TransactionType,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { consumeOverrideApproval, OverrideError } from "@/lib/auth/override";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { can } from "@/lib/auth/rbac";
import { withSerializableRetry } from "@/lib/db-retry";
import {
  ensureAndLockInventoryBalances,
  getFlattenedBOM,
  restoreInventory,
} from "@/lib/enterprise/inventory";
import { toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { emitBranchEvent, emitOrderEvent, emitTableEvent, getIO } from "@/lib/realtime";
import {
  buildMergedOrderPricing,
  calculateOrderTotalsInTx,
  emitOrderRealtime,
  ORDER_FULL_INCLUDE,
  serializeOrder,
  serializeOrderItem,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const ItemIdSchema = z.string().uuid();

const VoidItemBodySchema = z.object({
  voidReasonId: z.string().uuid(),
  note: z.string().trim().max(300).optional(),
  overrideToken: z.string().trim().min(1).optional(),
});

class VoidItemError extends Error {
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
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function roundQty(value: number): number {
  const rounded = Number(value.toFixed(4));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function extractModifierSelections(modifiers: unknown): Array<{ modifierOptionId: string; qty: number }> {
  if (!modifiers) return [];
  const rawList: unknown[] = Array.isArray(modifiers)
    ? modifiers
    : typeof modifiers === "object" &&
        "selected" in modifiers &&
        Array.isArray((modifiers as { selected?: unknown }).selected)
      ? (modifiers as { selected: unknown[] }).selected
      : [];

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
 * Restores inventory for a single voided OrderItem.
 * 1. Primary path: restores the per-item SALE ledger (`<orderId>:item:<itemId>`, including items moved by merge/split).
 * 2. Fallback path: for legacy orders whose deduction used a single whole-order `documentId = order.id`,
 *    computes this item's flattened BOM + modifier materials and restores them idempotently under `RESTORE:<orderId>:item:<itemId>`.
 */
async function restoreSingleItemInventoryInTx(
  tx: Prisma.TransactionClient,
  params: {
    branchId: string;
    orderId: string;
    itemId: string;
    variantId: string;
    quantity: number;
    modifiers: unknown;
    userId: string;
  },
): Promise<boolean> {
  const exactDocId = `${params.orderId}:item:${params.itemId}`;
  const itemSaleTxn = await tx.inventoryTransaction.findFirst({
    where: {
      branchId: params.branchId,
      type: TransactionType.SALE,
      OR: [
        { documentId: exactDocId },
        { documentId: { endsWith: `:item:${params.itemId}` } },
      ],
    },
    select: { documentId: true },
  });

  if (itemSaleTxn?.documentId) {
    const res = await restoreInventory(tx, {
      branchId: params.branchId,
      orderId: itemSaleTxn.documentId,
      userId: params.userId,
    });
    return !res.skipped && res.restored.length > 0;
  }

  // Fallback for legacy whole-order SALE deductions (`documentId === orderId`)
  const restoreDocId = `RESTORE:${exactDocId}`;
  const [alreadyRestored, legacyOrderSale] = await Promise.all([
    tx.inventoryTransaction.findFirst({
      where: {
        branchId: params.branchId,
        type: TransactionType.ADJUSTMENT,
        documentId: { in: [restoreDocId, `RESTORE:${params.orderId}`] },
      },
      select: { id: true },
    }),
    tx.inventoryTransaction.findFirst({
      where: {
        branchId: params.branchId,
        type: TransactionType.SALE,
        documentId: params.orderId,
      },
      select: { id: true },
    }),
  ]);

  if (alreadyRestored || !legacyOrderSale) {
    return false;
  }

  const restoreByMaterial = new Map<string, number>();
  const bomItems = await getFlattenedBOM(tx, params.variantId, params.quantity);
  for (const b of bomItems) {
    if (b.totalQuantity > 0) {
      restoreByMaterial.set(
        b.materialId,
        roundQty((restoreByMaterial.get(b.materialId) ?? 0) + b.totalQuantity),
      );
    }
  }

  const modSelections = extractModifierSelections(params.modifiers);
  if (modSelections.length > 0) {
    const modIds = [...new Set(modSelections.map((s) => s.modifierOptionId))];
    const modOptions = await tx.modifierOption.findMany({
      where: { id: { in: modIds } },
      select: { id: true, materialId: true, materialAmount: true },
    });
    const modById = new Map(modOptions.map((m) => [m.id, m]));
    for (const sel of modSelections) {
      const opt = modById.get(sel.modifierOptionId);
      if (!opt?.materialId) continue;
      const amt = toNumber(opt.materialAmount, 0);
      if (amt > 0) {
        restoreByMaterial.set(
          opt.materialId,
          roundQty((restoreByMaterial.get(opt.materialId) ?? 0) + amt * sel.qty * params.quantity),
        );
      }
    }
  }

  const sortedMaterialIds = [...restoreByMaterial.keys()].sort();
  if (sortedMaterialIds.length === 0) return false;

  await ensureAndLockInventoryBalances(tx, params.branchId, sortedMaterialIds);

  for (const materialId of sortedMaterialIds) {
    const qty = restoreByMaterial.get(materialId)!;
    if (qty <= 0) continue;

    await tx.inventoryBalance.upsert({
      where: { branchId_materialId: { branchId: params.branchId, materialId } },
      update: { quantity: { increment: qty } },
      create: { branchId: params.branchId, materialId, quantity: qty },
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

    let remaining = qty;
    for (const batch of batches) {
      if (remaining <= 0) break;
      const initQty = toNumber(batch.initialQty, 0);
      const currRem = toNumber(batch.remainingQty, 0);
      const cap = Math.max(0, roundQty(initQty - currRem));
      if (cap <= 0) continue;
      const addBack = roundQty(Math.min(cap, remaining));
      await tx.stockBatch.update({
        where: { id: batch.id },
        data: { remainingQty: roundQty(currRem + addBack) },
      });
      remaining = Math.max(0, roundQty(remaining - addBack));
    }

    await tx.inventoryTransaction.create({
      data: {
        branchId: params.branchId,
        materialId,
        type: TransactionType.ADJUSTMENT,
        quantity: qty,
        documentId: restoreDocId,
        userId: params.userId,
      },
    });
  }

  return true;
}

type SerializedFullOrder = {
  id: string;
  branchId: string;
  tableId: string | null;
  [key: string]: unknown;
};

function emitVoidRealtime(
  serializedOrder: SerializedFullOrder,
  voidedPayload: {
    orderId: string;
    itemId: string;
    tableName: string | null;
    itemName: string;
    quantity: number;
    reasonLabel: string;
    voidedAt: string;
  },
) {
  const io = getIO();
  if (io) {
    let broadcast = io
      .to(`branch:${serializedOrder.branchId}`)
      .to(`branch:${serializedOrder.branchId}:pos`)
      .to(`branch:${serializedOrder.branchId}:kds`)
      .to(`order:${serializedOrder.id}`);
    if (serializedOrder.tableId) {
      broadcast = broadcast.to(`table:${serializedOrder.tableId}`);
    }
    broadcast.emit("order:updated", serializedOrder);
    broadcast.emit("item:voided", voidedPayload);
  } else {
    emitOrderRealtime("order:updated", serializedOrder);
    emitBranchEvent(serializedOrder.branchId, "item:voided", voidedPayload);
    emitOrderEvent(serializedOrder.id, "item:voided", voidedPayload);
    if (serializedOrder.tableId) {
      emitTableEvent(serializedOrder.tableId, "item:voided", voidedPayload);
    }
  }
}

