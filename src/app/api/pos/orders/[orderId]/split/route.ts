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
  extractPricingRecord,
  ORDER_FULL_INCLUDE,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const OrderIdSchema = z.string().uuid();

const SplitOrderBodySchema = z
  .object({
    mode: z.enum(["BY_ITEMS", "EQUAL"]),
    items: z
      .array(
        z.object({
          orderItemId: z.string().uuid(),
          quantity: z.number().int().min(1).max(200),
        }),
      )
      .min(1)
      .max(100)
      .optional(),
    splitCount: z.number().int().min(2).max(10).optional(),
    targetTableId: z.string().uuid().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.mode === "BY_ITEMS" && (!data.items || data.items.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Danh sách món cần tách không được để trống khi mode là BY_ITEMS",
        path: ["items"],
      });
    }
    if (
      data.mode === "EQUAL" &&
      (data.splitCount === undefined || data.splitCount < 2 || data.splitCount > 10)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "splitCount phải nằm trong khoảng 2 đến 10 khi mode là EQUAL",
        path: ["splitCount"],
      });
    }
  });

type TableSnapshot = { id: string; name: string; status: TableStatus; qrVersion: number };
type FullOrderRow = Prisma.OrderGetPayload<{ include: typeof ORDER_FULL_INCLUDE }>;

class SplitOrderError extends Error {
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

function rollupOrderStatus(statuses: ItemStatus[], fallback: OrderStatus): OrderStatus {
  if (statuses.length === 0) return fallback;
  if (statuses.every((s) => s === ItemStatus.SERVED)) return OrderStatus.SERVED;
  if (
    statuses.some(
      (s) => s === ItemStatus.PREPARING || s === ItemStatus.READY || s === ItemStatus.SERVED,
    )
  ) {
    return OrderStatus.PREPARING;
  }
  return OrderStatus.PENDING;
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

