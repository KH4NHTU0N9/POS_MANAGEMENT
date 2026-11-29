import {
  CourseHoldState,
  ItemStatus,
  OrderStatus,
  OverrideAction,
  PayStatus,
  Prisma,
  ProductType,
  SaleChannel,
  ShiftStatus,
  TableStatus,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { consumeOverrideApproval, OverrideError } from "@/lib/auth/override";
import { canAsync } from "@/lib/auth/rbac";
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
    qty: z.number().finite().min(0.01).max(500).optional(),
    quantity: z.number().finite().min(0.01).max(500).optional(),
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
  extraTableIds: z.array(z.string().uuid()).max(20).optional(),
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
  priceOverrideToken: z.string().trim().min(1).optional(),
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
    broadcast.emit(event, serializedOrder);
  } else {
    emitOrderRealtime(event, serializedOrder);
    for (const tid of extraTableIds) {
      if (tid !== serializedOrder.tableId) {
        emitTableEvent(tid, event, serializedOrder);
      }
    }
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
        ...(tableId
          ? {
              OR: [{ tableId }, { orderTables: { some: { tableId } } }],
            }
          : {}),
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

export async function POST(request: Request) {
  try {
    const authResult = await requirePosPermission("order.write");
    if (!authResult.ok) return authResult.response;
    const auth = authResult.auth;

    const parsedBody = await parseJsonBody(request, CreateOrderSchema);
    if (!parsedBody.ok) return parsedBody.response;
    const data = parsedBody.data;

    const tableId = data.tableId ?? null;
    const extraTableIds = [
      ...new Set((data.extraTableIds ?? []).filter((id) => id !== tableId)),
    ];
    if (data.channel === SaleChannel.DINE_IN && !tableId) {
      return posError("VALIDATION_ERROR", "tableId is required for DINE_IN orders", 400);
    }
    if (extraTableIds.length > 0 && !tableId) {
      return posError("VALIDATION_ERROR", "extraTableIds requires a primary tableId", 400);
    }

    const rawItems = data.items ?? [];

    const effectiveOrderDiscount: DiscountInput =
      data.orderDiscount ?? data.discount ?? { type: "NONE" };
    const safeSurcharge = Math.max(0, Math.round(data.surcharge ?? 0));
    const effectivePromoCode = data.promoCode?.trim() || null;

    const idempotencyKey =
      request.headers.get("idempotency-key")?.trim() ||
      request.headers.get("x-idempotency-key")?.trim() ||
      null;

    type FullOrderRow = Prisma.OrderGetPayload<{ include: typeof ORDER_FULL_INCLUDE }>;
    type SerializedFullOrder = ReturnType<typeof serializeOrder<FullOrderRow>>;

    type PosOrderSuccessEnvelope = {
      success: true;
      data: { order: SerializedFullOrder };
      meta: { serverTime: string };
    };

    type SideEffectPayload = {
      serialized: SerializedFullOrder;
      updatedTables: Array<{ id: string; name: string; status: TableStatus; qrVersion: number }>;
    };

    const sideEffects: { payload: SideEffectPayload | null } = { payload: null };

    const idemResult = await withIdempotency<PosOrderSuccessEnvelope>({
      scope: `POST:/api/pos/orders:${auth.branchId}`,
      key: idempotencyKey,
      userId: auth.userId,
      requestHash: hashRequestPayload({
        userId: auth.userId,
        branchId: auth.branchId,
        data,
      }),
      execute: async () => {
        const txResult = await withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            // 1. Deterministic Lock Order: lock all involved Tables FOR UPDATE FIRST in ascending ID order
            const allTableIdsToLock = [
              ...new Set([...(tableId ? [tableId] : []), ...extraTableIds]),
            ].sort();

            if (allTableIdsToLock.length > 0) {
              const lockedTables = await tx.$queryRaw<
                Array<{ id: string; branchId: string; status: TableStatus; name: string }>
              >(
                Prisma.sql`
                  SELECT "id", "branchId", "status", "name"
                  FROM "Table"
                  WHERE "id" IN (${Prisma.join(allTableIdsToLock)}) AND "branchId" = ${auth.branchId}
                  ORDER BY "id" ASC
                  FOR UPDATE
                `,
              );
              if (lockedTables.length !== allTableIdsToLock.length) {
                throw new PosOrderError(404, "NOT_FOUND", "Table not found");
              }

              const existingActiveOrder = await tx.order.findFirst({
                where: {
                  status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
                  OR: [
                    { tableId: { in: allTableIdsToLock }, splitParentOrderId: null },
                    { orderTables: { some: { tableId: { in: allTableIdsToLock } } } },
                  ],
                },
                select: { id: true },
              });
              if (existingActiveOrder) {
                throw new PosOrderError(
                  409,
                  "TABLE_ALREADY_HAS_ACTIVE_ORDER",
                  "Bàn này hiện đã có đơn hàng đang phục vụ",
                  { existingOrderId: existingActiveOrder.id },
                );
              }
            }

            if (data.priceBookId) {
              const priceBook = await tx.priceBook.findFirst({
                where: {
                  id: data.priceBookId,
                  isActive: true,
                  OR: [{ branchId: auth.branchId }, { branchId: null }],
                },
                select: { id: true },
              });
              if (!priceBook) {
                throw new PosOrderError(404, "NOT_FOUND", "Price book not found for this branch");
              }
            }

            if (data.customerId) {
              const customer = await tx.customer.findFirst({
                where: { id: data.customerId, branchId: auth.branchId },
                select: { id: true },
              });
              if (!customer) {
                throw new PosOrderError(404, "NOT_FOUND", "Customer not found for this branch");
              }
            }

            // 2. Enforce discount override permission or supervisor OverrideApproval
            let discountApprovedByUserId: string | null = null;
            if (hasPositiveManualDiscount(effectiveOrderDiscount)) {
              if (await canAsync(auth.role, "discount.override")) {
                discountApprovedByUserId = auth.userId;
              } else {
                const overrideResourceId = tableId ?? auth.branchId;
                if (data.overrideToken) {
                  const consumed = await consumeOverrideApproval(tx, {
                    overrideToken: data.overrideToken,
                    branchId: auth.branchId,
                    action: OverrideAction.DISCOUNT_OVERRIDE,
                    resourceType: "Order",
                    resourceId: overrideResourceId,
                  });
                  discountApprovedByUserId = consumed.approvedByUserId;
                } else {
                  throw new PosOrderError(
                    403,
                    "OVERRIDE_REQUIRED",
                    "Cần quyền giảm giá hoặc mã PIN quản lý để áp dụng giảm giá thủ công",
                    {
                      action: OverrideAction.DISCOUNT_OVERRIDE,
                      resourceType: "Order",
                      resourceId: overrideResourceId,
                    },
                  );
                }
              }
            }

            // 3. Find active open Shift on branch
            const openShift = await tx.shift.findFirst({
              where: { branchId: auth.branchId, status: ShiftStatus.OPEN },
              orderBy: { openedAt: "desc" },
              select: { id: true },
            });

            // 4. Validate items, availability, decimal qty, open price, modifier options & group constraints
            const now = new Date();
            let needsPriceOverride = false;
            const openPriceItems: Array<{
              variantId: string;
              productName: string;
              priceBookPrice: number;
              appliedUnitPrice: number;
              quantity: number;
            }> = [];
            const preparedItems: Array<{
              variantId: string;
              quantity: number;
              unitPrice: number;
              note: string | null;
              course: number;
              holdState: CourseHoldState;
              firedAt: Date | null;
              seatLabel: string | null;
              isTimedService: boolean;
              startedAt: Date | null;
              modifiers: NormalizedModifierSelection[];
              itemModifiersCreate: Array<{
                modifierOptionId: string;
                nameSnapshot: string;
                extraPriceSnapshot: number;
              }>;
              modifiersJson: Prisma.InputJsonValue;
            }> = [];

            if (rawItems.length > 0) {
              const variantIds = [...new Set(rawItems.map((i) => i.variantId))];
              const variants = await tx.productVariant.findMany({
                where: { id: { in: variantIds } },
                include: { product: true },
              });
              const variantMap = new Map(variants.map((v) => [v.id, v]));

              const productIds = [...new Set(variants.map((v) => v.productId))];
              const allModIds = [
                ...new Set(
                  rawItems.flatMap((i) =>
                    normalizeModifierSelections(i.modifiers).map((m) => m.modifierOptionId),
                  ),
                ),
              ];

              const [modifierGroups, modifierOptions, priceMap] = await Promise.all([
                productIds.length > 0
                  ? tx.modifierGroup.findMany({
                      where: { productId: { in: productIds } },
                      select: {
                        id: true,
                        productId: true,
                        name: true,
                        minSelect: true,
                        maxSelect: true,
                      },
                    })
                  : Promise.resolve([]),
                allModIds.length > 0
                  ? tx.modifierOption.findMany({
                      where: { id: { in: allModIds } },
                      include: { group: { select: { id: true, productId: true, name: true } } },
                    })
                  : Promise.resolve([]),
                resolvePricesMapInTx(tx, auth.branchId, variantIds, data.priceBookId),
              ]);

              const modifierMap = new Map(modifierOptions.map((m) => [m.id, m]));
              const groupsByProductId = new Map<string, (typeof modifierGroups)[number][]>();
              for (const g of modifierGroups) {
                const list = groupsByProductId.get(g.productId) ?? [];
                list.push(g);
                groupsByProductId.set(g.productId, list);
              }

              for (const rawItem of rawItems) {
                const variant = variantMap.get(rawItem.variantId);
                if (!variant) {
                  throw new PosOrderError(404, "NOT_FOUND", "Variant not found");
                }
                if (!variant.isActive || !variant.product.isActive || !variant.isAvailable) {
                  const label = variant.name
                    ? `${variant.product.name} (${variant.name})`
                    : variant.product.name;
                  throw new PosOrderError(
                    409,
                    "ITEM_SOLD_OUT",
                    `Món "${label}" hiện đã hết hàng hoặc ngừng bán`,
                    { variantId: variant.id, productId: variant.productId },
                  );
                }

                const mods = normalizeModifierSelections(rawItem.modifiers);
                const groupCounts = new Map<string, number>();

                for (const sel of mods) {
                  const opt = modifierMap.get(sel.modifierOptionId);
                  if (!opt || opt.group.productId !== variant.productId) {
                    throw new PosOrderError(
                      400,
                      "VALIDATION_ERROR",
                      "Modifier option does not belong to product",
                    );
                  }
                  if (!opt.isAvailable) {
                    throw new PosOrderError(
                      409,
                      "MODIFIER_SOLD_OUT",
                      `Tùy chọn "${opt.name}" hiện đã hết hàng`,
                      { modifierOptionId: opt.id },
                    );
                  }
                  groupCounts.set(opt.group.id, (groupCounts.get(opt.group.id) ?? 0) + sel.qty);
                }

                const productGroups = groupsByProductId.get(variant.productId) ?? [];
                for (const group of productGroups) {
                  const count = groupCounts.get(group.id) ?? 0;
                  if (group.minSelect > 0 && count < group.minSelect) {
                    throw new PosOrderError(
                      400,
                      "MODIFIER_CONSTRAINT_VIOLATION",
                      `Món "${variant.product.name}" yêu cầu chọn tối thiểu ${group.minSelect} tùy chọn cho "${group.name}"`,
                      { modifierGroupId: group.id, minSelect: group.minSelect, selected: count },
                    );
                  }
                  if (group.maxSelect >= 0 && count > group.maxSelect) {
                    throw new PosOrderError(
                      400,
                      "MODIFIER_CONSTRAINT_VIOLATION",
                      `Món "${variant.product.name}" chỉ cho phép chọn tối đa ${group.maxSelect} tùy chọn cho "${group.name}"`,
                      { modifierGroupId: group.id, maxSelect: group.maxSelect, selected: count },
                    );
                  }
                }

                const rawQty = rawItem.qty ?? rawItem.quantity ?? 1;
                if (!variant.product.allowDecimalQty && !Number.isInteger(rawQty)) {
                  throw new PosOrderError(
                    400,
                    "INTEGER_QTY_REQUIRED",
                    "Món này chỉ cho phép bán theo số nguyên",
                    {
                      variantId: variant.id,
                      productId: variant.productId,
                      quantity: rawQty,
                    },
                  );
                }
                const qty = variant.product.allowDecimalQty
                  ? Number(rawQty.toFixed(3))
                  : Math.round(rawQty);

                const priceBookPrice = Math.max(0, toNumber(priceMap.get(variant.id), 0));
                let basePrice = priceBookPrice;
                if (rawItem.unitPrice !== undefined) {
                  basePrice = rawItem.unitPrice;
                  if (variant.product.isOpenPrice) {
                    openPriceItems.push({
                      variantId: variant.id,
                      productName: variant.product.name,
                      priceBookPrice,
                      appliedUnitPrice: rawItem.unitPrice,
                      quantity: qty,
                    });
                  } else if (Math.abs(rawItem.unitPrice - priceBookPrice) >= 0.01) {
                    needsPriceOverride = true;
                  }
                }

                const itemModifiersCreate = mods.map((sel) => {
                  const opt = modifierMap.get(sel.modifierOptionId)!;
                  const unitExtra = Math.max(0, toNumber(opt.extraPrice, 0));
                  return {
                    modifierOptionId: opt.id,
                    nameSnapshot: sel.qty > 1 ? `${opt.name} x${sel.qty}` : opt.name,
                    extraPriceSnapshot: unitExtra * sel.qty,
                  };
                });
                const modExtra = itemModifiersCreate.reduce(
                  (sum, m) => sum + m.extraPriceSnapshot,
                  0,
                );
                const effectiveUnitPrice = basePrice + modExtra;
                const lineDiscount: DiscountInput = rawItem.discount ?? { type: "NONE" };
                const holdState = rawItem.holdState ?? CourseHoldState.NONE;
                const isTimedService = variant.product.productType === ProductType.TIMED_SERVICE;
                const startedAt =
                  isTimedService && holdState !== CourseHoldState.HELD ? now : null;

                preparedItems.push({
                  variantId: variant.id,
                  quantity: qty,
                  unitPrice: isTimedService ? modExtra : effectiveUnitPrice,
                  note: rawItem.note ?? null,
                  course: rawItem.course ?? 1,
                  holdState,
                  firedAt: holdState === CourseHoldState.FIRED ? now : null,
                  seatLabel: rawItem.seatLabel?.trim() || null,
                  isTimedService,
                  startedAt,
                  modifiers: mods,
                  itemModifiersCreate,
                  modifiersJson: {
                    selected: mods,
                    pricing: {
                      unitPrice: basePrice,
                      discount: lineDiscount,
                    },
                  } as Prisma.InputJsonValue,
                });
              }
            }

            // Enforce price.override permission for non-open-price items with modified unitPrice
            let priceApprovedByUserId: string | null = null;
            if (needsPriceOverride) {
              const overrideResourceId = tableId ?? auth.branchId;
              if (data.priceOverrideToken) {
                const consumed = await consumeOverrideApproval(tx, {
                  overrideToken: data.priceOverrideToken,
                  branchId: auth.branchId,
                  action: OverrideAction.PRICE_OVERRIDE,
                  resourceType: "Order",
                  resourceId: overrideResourceId,
                });
                priceApprovedByUserId = consumed.approvedByUserId;
              } else if (await canAsync(auth.role, "price.override")) {
                priceApprovedByUserId = auth.userId;
              } else {
                throw new PosOrderError(
                  403,
                  "FORBIDDEN",
                  "Insufficient permission to override unit price",
                );
              }
            }

            // 5. Create order & items
            const initialOrder = await tx.order.create({
              data: {
                branchId: auth.branchId,
                tableId,
                userId: auth.userId,
                customerId: data.customerId ?? null,
                shiftId: openShift?.id ?? null,
                channel: data.channel,
                guestCount: data.guestCount,
                note: data.note ?? null,
                status: OrderStatus.PENDING,
                totalAmount: 0,
                debtAmount: 0,
                paymentStatus: PayStatus.UNPAID,
                qrApprovedAt: now,
                qrApprovedById: auth.userId,
                pricing: {
                  priceBookId: data.priceBookId ?? null,
                } as Prisma.InputJsonValue,
                ...(preparedItems.length > 0
                  ? {
                      items: {
                        create: preparedItems.map((item) => ({
                          variantId: item.variantId,
                          quantity: item.quantity,
                          unitPrice: item.unitPrice,
                          modifiers: item.modifiersJson,
                          status: ItemStatus.PENDING,
                          note: item.note,
                          course: item.course,
                          holdState: item.holdState,
                          firedAt: item.firedAt,
                          seatLabel: item.seatLabel,
                          isTimedService: item.isTimedService,
                          startedAt: item.startedAt,
                          pausedSeconds: 0,
                          ...(item.itemModifiersCreate.length > 0
                            ? {
                                itemModifiers: {
                                  create: item.itemModifiersCreate,
                                },
                              }
                            : {}),
                        })),
                      },
                    }
                  : {}),
              },
              include: {
                items: {
                  orderBy: { createdAt: "asc" },
                  select: { id: true, variantId: true, quantity: true, modifiers: true },
                },
              },
            });

            const updatedTables: Array<{
              id: string;
              name: string;
              status: TableStatus;
              qrVersion: number;
            }> = [];

            if (tableId) {
              await tx.orderTable.createMany({
                data: [
                  { orderId: initialOrder.id, tableId, isPrimary: true },
                  ...extraTableIds.map((extraId) => ({
                    orderId: initialOrder.id,
                    tableId: extraId,
                    isPrimary: false,
                  })),
                ],
                skipDuplicates: true,
              });

              for (const tid of allTableIdsToLock) {
                const updatedTable = await tx.table.update({
                  where: { id: tid },
                  data: { status: TableStatus.OCCUPIED },
                  select: { id: true, name: true, status: true, qrVersion: true },
                });
                updatedTables.push(updatedTable);
              }
            }

            // 6. Deduct inventory atomically
            if (preparedItems.length > 0) {
              const allowNegative = await getAllowNegativeStock(tx, auth.branchId);
              const itemsToDeduct = initialOrder.items.map((createdItem) => {
                const rawSelected =
                  createdItem.modifiers &&
                  typeof createdItem.modifiers === "object" &&
                  !Array.isArray(createdItem.modifiers) &&
                  "selected" in createdItem.modifiers &&
                  Array.isArray((createdItem.modifiers as { selected?: unknown }).selected)
                    ? ((createdItem.modifiers as { selected: NormalizedModifierSelection[] })
                        .selected)
                    : [];
                return {
                  id: createdItem.id,
                  variantId: createdItem.variantId,
                  quantity: toNumber(createdItem.quantity, 0),
                  modifierOptionIds: rawSelected,
                };
              });
              await deductOrderItemsInventoryInTx(tx, {
                branchId: auth.branchId,
                orderId: initialOrder.id,
                items: itemsToDeduct,
                userId: auth.userId,
                allowNegative,
              });
            }

            // 7. Authoritative unified order total calculation
            const {
              computed,
              orderDiscount,
              surcharge,
              promoCode,
              appliedPromotions,
              finalGrandTotal,
            } = await calculateOrderTotalsInTx(tx, initialOrder.id, {
              orderDiscount: effectiveOrderDiscount,
              surcharge: safeSurcharge,
              promoCode: effectivePromoCode,
            });

            const finalizedOrder = await tx.order.update({
              where: { id: initialOrder.id },
              data: {
                totalAmount: finalGrandTotal,
                pricing: buildMergedOrderPricing(initialOrder.pricing, computed, {
                  channel: data.channel,
                  customerId: data.customerId ?? null,
                  guestCount: data.guestCount,
                  priceBookId: data.priceBookId ?? null,
                  note: data.note ?? null,
                  orderDiscount,
                  surcharge,
                  promoCode,
                  appliedPromotions,
                }),
              },
              include: ORDER_FULL_INCLUDE,
            });

            await tx.auditLog.create({
              data: {
                branchId: auth.branchId,
                userId: auth.userId,
                action: "CREATE_POS_ORDER",
                entity: "Order",
                entityId: finalizedOrder.id,
                newValue: {
                  tableId,
                  ...(extraTableIds.length > 0 ? { extraTableIds } : {}),
                  channel: data.channel,
                  itemCount: preparedItems.length,
                  totalAmount: finalGrandTotal,
                  shiftId: openShift?.id ?? null,
                  promoCode,
                  discountApprovedByUserId,
                  priceApprovedByUserId,
                  ...(openPriceItems.length > 0 ? { openPriceItems } : {}),
                },
              },
            });

            return { order: finalizedOrder, updatedTables };
          }),
        );

        const serialized = serializeOrder(txResult.order);
        sideEffects.payload = {
          serialized,
          updatedTables: txResult.updatedTables,
        };

        return {
          status: 201,
          body: {
            success: true as const,
            data: { order: serialized },
            meta: { serverTime: new Date().toISOString() },
          },
        };
      },
    });

    if (!idemResult.replayed && (idemResult.status === 409 || idemResult.status === 422)) {
      const errMsg =
        (idemResult.body as unknown as { error?: string })?.error ??
        "Idempotency conflict";
      return posError(
        idemResult.status === 422 ? "IDEMPOTENCY_PAYLOAD_MISMATCH" : "IDEMPOTENCY_IN_PROGRESS",
        errMsg,
        idemResult.status,
      );
    }

    if (!idemResult.replayed && sideEffects.payload) {
      emitFullOrderRealtime(
        "order:created",
        sideEffects.payload.serialized,
        sideEffects.payload.updatedTables.map((t) => t.id),
      );
      for (const updatedTable of sideEffects.payload.updatedTables) {
        emitTableUpdatedRealtime(auth.branchId, updatedTable);
      }
    }

    return Response.json(idemResult.body, {
      status: idemResult.status,
      headers: idemResult.replayed ? { "X-Idempotent-Replay": "true" } : undefined,
    });
  } catch (error) {
    if (error instanceof InsufficientInventoryError) {
      return posError(
        "INSUFFICIENT_INVENTORY",
        `Không đủ tồn kho nguyên liệu (${error.materialId}): còn ${error.available}, cần ${error.required}`,
        409,
        {
          materialId: error.materialId,
          available: error.available,
          required: error.required,
        },
      );
    }
    if (error instanceof ExpiredInventoryError) {
      return posError(
        "EXPIRED_INVENTORY",
        `Nguyên liệu (${error.materialId}) đã hết hạn sử dụng: còn ${error.available} khả dụng, cần ${error.required}`,
        409,
        {
          materialId: error.materialId,
          available: error.available,
          required: error.required,
          expiredQuantity: error.expiredQuantity,
        },
      );
    }
    if (error instanceof OverrideError) {
      return posError(error.code, error.message, error.status);
    }
    if (error instanceof PromotionCodeError) {
      return posError(error.code, error.message, error.status);
    }
    if (isActiveTableUniqueViolation(error)) {
      return posError(
        "TABLE_ALREADY_HAS_ACTIVE_ORDER",
        "Bàn này hiện đã có đơn hàng đang phục vụ",
        409,
      );
    }
    if (error instanceof PosOrderError) {
      return posError(error.code, error.message, error.status, error.details);
    }
    return mapPrismaError(error, "POST /api/pos/orders");
  }
}
