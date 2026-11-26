import { CourseHoldState, ItemStatus, OrderStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { can } from "@/lib/auth/rbac";
import { withSerializableRetry } from "@/lib/db-retry";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { emitBranchEvent, emitOrderEvent, emitTableEvent, getIO } from "@/lib/realtime";
import {
  emitOrderRealtime,
  ORDER_FULL_INCLUDE,
  serializeOrder,
  serializeOrderItem,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const ItemIdSchema = z.string().uuid();

const PatchItemBodySchema = z
  .object({
    status: z.nativeEnum(ItemStatus),
    action: z.enum(["ADVANCE", "RECALL"]).optional(),
    reason: z.string().trim().max(300).optional(),
  })
  .strict();

const FORWARD_STATUS_RANK: Record<Exclude<ItemStatus, "CANCELLED">, number> = {
  [ItemStatus.PENDING]: 0,
  [ItemStatus.PREPARING]: 1,
  [ItemStatus.READY]: 2,
  [ItemStatus.SERVED]: 3,
};

class PatchItemError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type SerializedFullOrder = {
  id: string;
  branchId: string;
  tableId: string | null;
  [key: string]: unknown;
};

function emitKdsItemAndOrderRealtime(
  serializedItem: ReturnType<typeof serializeOrderItem>,
  serializedOrder: SerializedFullOrder,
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
    broadcast.emit("item:updated", serializedItem);
    broadcast.emit("order:updated", serializedOrder);
  } else {
    emitBranchEvent(serializedOrder.branchId, "item:updated", serializedItem);
    emitOrderEvent(serializedOrder.id, "item:updated", serializedItem);
    if (serializedOrder.tableId) {
      emitTableEvent(serializedOrder.tableId, "item:updated", serializedItem);
    }
    emitOrderRealtime("order:updated", serializedOrder);
  }
}

