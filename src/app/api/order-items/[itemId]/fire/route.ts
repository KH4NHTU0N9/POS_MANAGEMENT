import { CourseHoldState, ItemStatus, OrderStatus, PayStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { withSerializableRetry } from "@/lib/db-retry";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { getIO } from "@/lib/realtime";
import {
  emitOrderRealtime,
  ORDER_FULL_INCLUDE,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const ItemIdSchema = z.string().uuid();

const FireItemBodySchema = z.object({
  holdState: z.enum([CourseHoldState.HELD, CourseHoldState.FIRED]),
  fireCourse: z.boolean().optional(),
});

class FireItemError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function emitFullOrderRealtime(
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
    broadcast.emit("order:updated", serializedOrder);
  } else {
    emitOrderRealtime("order:updated", serializedOrder);
  }
}

