import {
  CourseHoldState,
  ItemStatus,
  OrderStatus,
  OverrideAction,
  PayStatus,
  Prisma,
  SaleChannel,
  ShiftStatus,
  TableStatus,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { consumeOverrideApproval, OverrideError } from "@/lib/auth/override";
import { can } from "@/lib/auth/rbac";
import { withSerializableRetry } from "@/lib/db-retry";
import {
  deductInventory,
  ensureAndLockInventoryBalances,
  ExpiredInventoryError,
  getFlattenedBOM,
  InsufficientInventoryError,
} from "@/lib/enterprise/inventory";
import { toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { hashRequestPayload, withIdempotency } from "@/lib/idempotency";
import { requirePosPermission } from "@/lib/pos/auth";
import { posError, posSuccess } from "@/lib/pos/http";
import type { DiscountInput } from "@/lib/pos/pricing";
import { emitBranchEvent, emitTableEvent, getIO } from "@/lib/realtime";
import {
  buildMergedOrderPricing,
  calculateOrderTotalsInTx,
  DiscountSchema,
  emitOrderRealtime,
  getAllowNegativeStock,
  ModifierInputSchema,
  normalizeModifierSelections,
  ORDER_FULL_INCLUDE,
  PromotionCodeError,
  resolvePricesMapInTx,
  serializeOrder,
  type NormalizedModifierSelection,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const QuerySchema = z.object({
  tableId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const PosOrderItemInputSchema = z
  .object({
    variantId: z.string().uuid(),
    qty: z.number().int().min(1).max(200).optional(),
    quantity: z.number().int().min(1).max(200).optional(),
    unitPrice: z.number().finite().min(0).optional(),
    discount: DiscountSchema.optional(),
    note: z.string().trim().max(500).nullable().optional(),
    modifiers: z.array(ModifierInputSchema).optional(),
    course: z.number().int().min(1).max(5).optional(),
    holdState: z.nativeEnum(CourseHoldState).optional(),
    seatLabel: z.string().trim().max(40).nullable().optional(),
  })
  .refine((item) => (item.qty ?? item.quantity) !== undefined, {
    message: "qty or quantity is required",
  });

const CreateOrderSchema = z.object({
  tableId: z.string().uuid().nullable().optional(),
  channel: z.nativeEnum(SaleChannel).default(SaleChannel.DINE_IN),
  customerId: z.string().uuid().nullable().optional(),
  guestCount: z.number().int().min(1).max(200).default(1),
  priceBookId: z.string().uuid().nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
  discount: DiscountSchema.optional(),
  orderDiscount: DiscountSchema.optional(),
  promoCode: z.string().trim().max(64).nullable().optional(),
  surcharge: z.number().finite().min(0).default(0),
  overrideToken: z.string().trim().min(1).optional(),
  items: z.array(PosOrderItemInputSchema).max(100).optional(),
});

class PosOrderError extends Error {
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

function isActiveTableUniqueViolation(error: unknown): boolean {
  let code: string | undefined;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    code = error.code;
  } else if (error && typeof error === "object" && "code" in error) {
    const raw = (error as { code?: unknown }).code;
    if (typeof raw === "string") code = raw;
  }
  if (code !== "P2002") return false;

  const textParts: string[] = [];
  if (error instanceof Error && error.message) {
    textParts.push(error.message);
  }
  if (error && typeof error === "object" && "meta" in error) {
    try {
      textParts.push(JSON.stringify((error as { meta?: unknown }).meta));
    } catch {
      // ignore
    }
  }
  const combined = textParts.join(" ");
  return (
    combined.includes("Order_one_active_per_table_uidx") ||
    combined.includes("tableId")
  );
}

function hasPositiveManualDiscount(discount: DiscountInput): boolean {
  return discount.type !== "NONE" && discount.value > 0;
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

async function deductOrderItemsInventoryInTx(
  tx: Prisma.TransactionClient,
  params: {
    branchId: string;
    orderId: string;
    items: Array<{
      id: string;
      variantId: string;
      quantity: number;
      modifierOptionIds: NormalizedModifierSelection[];
    }>;
    userId?: string;
    allowNegative: boolean;
  },
) {
  if (params.items.length === 0) return;

  const allMaterialIds = new Set<string>();
  const allModifierIds = new Set<string>();

  for (const item of params.items) {
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue;
    const bom = await getFlattenedBOM(tx, item.variantId, item.quantity);
    for (const entry of bom) {
      if (entry.totalQuantity > 0) allMaterialIds.add(entry.materialId);
    }
    for (const sel of item.modifierOptionIds) {
      if (sel.modifierOptionId) allModifierIds.add(sel.modifierOptionId);
    }
  }

  if (allModifierIds.size > 0) {
    const modOptions = await tx.modifierOption.findMany({
      where: { id: { in: [...allModifierIds] } },
      select: { materialId: true, materialAmount: true },
    });
    for (const opt of modOptions) {
      if (opt.materialId && toNumber(opt.materialAmount, 0) > 0) {
        allMaterialIds.add(opt.materialId);
      }
    }
  }

  if (allMaterialIds.size > 0) {
    await ensureAndLockInventoryBalances(tx, params.branchId, [...allMaterialIds]);
  }

  for (const item of params.items) {
    await deductInventory(tx, {
      branchId: params.branchId,
      orderId: `${params.orderId}:item:${item.id}`,
      items: [
        {
          variantId: item.variantId,
          quantity: item.quantity,
          modifierOptionIds: item.modifierOptionIds,
        },
      ],
      userId: params.userId,
      allowNegative: params.allowNegative,
    });
  }
}

export async function GET(request: Request) {
  try {
    const authResult = await requirePosPermission("order.read");
    if (!authResult.ok) return authResult.response;
    const auth = authResult.auth;

    const url = new URL(request.url);
    const parsed = QuerySchema.safeParse({
      tableId: url.searchParams.get("tableId")?.trim() || undefined,
      limit: url.searchParams.get("limit")?.trim() || undefined,
    });
    if (!parsed.success) {
      return posError("VALIDATION_ERROR", "Invalid query parameters", 400, parsed.error.flatten());
    }

    const { tableId, limit = 200 } = parsed.data;

    const orders = await prisma.order.findMany({
      where: {
        branchId: auth.branchId,
        status: { in: [OrderStatus.PENDING, OrderStatus.PREPARING, OrderStatus.SERVED] },
        ...(tableId ? { tableId } : {}),
      },
      include: ORDER_FULL_INCLUDE,
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    return posSuccess({
      orders: orders.map((order) => serializeOrder(order)),
    });
  } catch (error) {
    return mapPrismaError(error, "GET /api/pos/orders");
  }
}

