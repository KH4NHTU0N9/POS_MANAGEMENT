import { ItemStatus, OrderStatus, Prisma, TableStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { withSerializableRetry } from "@/lib/db-retry";
import {
  deductInventory,
  ensureAndLockInventoryBalances,
  ExpiredInventoryError,
  getFlattenedBOM,
  InsufficientInventoryError,
} from "@/lib/enterprise/inventory";
import { toNumber } from "@/lib/format";
import { mapPrismaError } from "@/lib/http";
import { emitBranchEvent, emitTableEvent, getIO } from "@/lib/realtime";
import {
  buildMergedOrderPricing,
  calculateOrderTotalsInTx,
  emitOrderRealtime,
  freeTableIfSafe,
  getAllowNegativeStock,
  ORDER_FULL_INCLUDE,
  restoreOrderInventoryAll,
  serializeOrder,
  type NormalizedModifierSelection,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const OrderIdSchema = z.string().uuid();

const ApproveQrBodySchema = z.object({
  action: z.enum(["APPROVE", "REJECT"]).default("APPROVE"),
  reason: z.string().trim().max(300).optional(),
});

class ApproveQrError extends Error {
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

function extractSelectedModifiers(modifiers: unknown): NormalizedModifierSelection[] {
  if (!modifiers) return [];
  const rawList: unknown[] = Array.isArray(modifiers)
    ? modifiers
    : typeof modifiers === "object" &&
        "selected" in modifiers &&
        Array.isArray((modifiers as { selected?: unknown }).selected)
      ? (modifiers as { selected: unknown[] }).selected
      : [];

  const out: NormalizedModifierSelection[] = [];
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

function emitFullOrderRealtime(
  event: "order:created" | "order:updated",
  serializedOrder: { id: string; branchId: string; tableId: string | null },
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
    broadcast.emit(event, serializedOrder);
  } else {
    emitOrderRealtime(event, serializedOrder);
  }
}

function emitTableUpdatedRealtime(
  branchId: string,
  table: { id: string; name: string; status: TableStatus; qrVersion: number },
) {
  const io = getIO();
  if (io) {
    io.to(`branch:${branchId}`)
      .to(`branch:${branchId}:pos`)
      .to(`branch:${branchId}:kds`)
      .to(`table:${table.id}`)
      .emit("table:updated", table);
  } else {
    emitBranchEvent(branchId, "table:updated", table);
    emitTableEvent(table.id, "table:updated", table);
  }
}

