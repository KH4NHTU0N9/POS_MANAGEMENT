import { ItemStatus, OrderStatus, PayStatus, Prisma, TableStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { withSerializableRetry } from "@/lib/db-retry";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { emitBranchEvent, emitTableEvent, getIO } from "@/lib/realtime";
import {
  buildMergedOrderPricing,
  calculateOrderTotalsInTx,
  emitOrderRealtime,
  ORDER_FULL_INCLUDE,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const MergeBodySchema = z
  .object({
    sourceOrderId: z.string().uuid(),
    targetOrderId: z.string().uuid(),
  })
  .refine((data) => data.sourceOrderId !== data.targetOrderId, {
    message: "sourceOrderId must differ from targetOrderId",
    path: ["targetOrderId"],
  });

type TableSnapshot = { id: string; name: string; status: TableStatus; qrVersion: number };

class MergeError extends Error {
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

function emitOrderToAllRooms(
  serializedOrder: { id: string; branchId: string; tableId: string | null },
  extraTableIds: string[] = [],
) {
  const io = getIO();
  if (io) {
    let broadcast = io
      .to(`branch:${serializedOrder.branchId}`)
      .to(`branch:${serializedOrder.branchId}:pos`)
      .to(`branch:${serializedOrder.branchId}:kds`)
      .to(`order:${serializedOrder.id}`);
    const tableIds = new Set<string>(extraTableIds);
    if (serializedOrder.tableId) tableIds.add(serializedOrder.tableId);
    for (const tid of tableIds) {
      broadcast = broadcast.to(`table:${tid}`);
    }
    broadcast.emit("order:updated", serializedOrder);
  } else {
    emitOrderRealtime("order:updated", serializedOrder);
    for (const tid of extraTableIds) {
      if (tid !== serializedOrder.tableId) {
        emitTableEvent(tid, "order:updated", serializedOrder);
      }
    }
  }
}

function emitTableUpdated(branchId: string, table: TableSnapshot) {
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

