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
import { isBranchScopeAllowed } from "@/lib/auth/policy";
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
import type { DiscountInput } from "@/lib/pos/pricing";
import {
  emitBranchEvent,
  emitOrderEvent,
  emitTableEvent,
  getIO,
} from "@/lib/realtime";
import {
  authenticateStaffOrQr,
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

const GetOrdersQuerySchema = z.object({
  branchId: z.string().uuid().optional(),
  tableId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  approvedOnly: z
    .enum(["true", "false", "1", "0"])
    .transform((v) => v === "true" || v === "1")
    .optional(),
});

const CreateOrderItemSchema = z
  .object({
    variantId: z.string().uuid().optional(),
    productId: z.string().uuid().optional(),
    quantity: z.number().int().min(1).max(200),
    note: z.string().trim().max(500).nullable().optional(),
    discount: DiscountSchema.optional(),
    modifiers: z.array(ModifierInputSchema).optional(),
    course: z.number().int().min(1).max(5).optional(),
    holdState: z.nativeEnum(CourseHoldState).optional(),
    seatLabel: z.string().trim().max(40).nullable().optional(),
  })
  .refine((item) => Boolean(item.variantId || item.productId), {
    message: "Either variantId or productId is required",
  });

const CreateOrderBodySchema = z.object({
  tableId: z.string().uuid().nullable().optional(),
  branchId: z.string().uuid().optional(),
  channel: z.nativeEnum(SaleChannel).optional(),
  customerId: z.string().uuid().nullable().optional(),
  guestCount: z.number().int().min(1).max(200).optional(),
  note: z.string().trim().max(500).nullable().optional(),
  appendToOrderId: z.string().uuid().optional(),
  appendToActive: z.boolean().optional(),
  discount: DiscountSchema.optional(),
  orderDiscount: DiscountSchema.optional(),
  promoCode: z.string().trim().max(64).nullable().optional(),
  surcharge: z.number().finite().min(0).optional(),
  overrideToken: z.string().trim().min(1).optional(),
  items: z.array(CreateOrderItemSchema).min(1).max(100),
});

class OrderApiError extends Error {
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
      // ignore unserializable meta
    }
  }
  const combined = textParts.join(" ");
  return (
    combined.includes("Order_one_active_per_table_uidx") ||
    combined.includes("tableId")
  );
}

function isQrStaffApprovalEnabled(
  setting: { value: string; enabled: boolean } | null | undefined,
): boolean {
  if (!setting || !setting.enabled) return false;
  const val = setting.value.trim().toLowerCase();
  return val === "true" || val === "1" || val === "yes" || val === "bật";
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
  includeKds: boolean,
) {
  const io = getIO();
  if (io) {
    let broadcast = io
      .to(`branch:${branchId}`)
      .to(`branch:${branchId}:pos`)
      .to(`table:${table.id}`);
    if (includeKds) {
      broadcast = broadcast.to(`branch:${branchId}:kds`);
    }
    broadcast.emit("table:updated", table);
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
      if (entry.totalQuantity > 0) {
        allMaterialIds.add(entry.materialId);
      }
    }
    for (const sel of item.modifierOptionIds) {
      if (sel.modifierOptionId) {
        allModifierIds.add(sel.modifierOptionId);
      }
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
    const authRes = await authenticateStaffOrQr(request, "order.read");
    if (!authRes.ok) return authRes.response;

    const url = new URL(request.url);
    const parsedQuery = GetOrdersQuerySchema.safeParse({
      branchId: url.searchParams.get("branchId")?.trim() || undefined,
      tableId: url.searchParams.get("tableId")?.trim() || undefined,
      limit: url.searchParams.get("limit")?.trim() || undefined,
      approvedOnly: url.searchParams.get("approvedOnly")?.trim() || undefined,
    });
    if (!parsedQuery.success) {
      return Response.json(
        { error: "Invalid query parameters", details: parsedQuery.error.flatten() },
        { status: 400 },
      );
    }

    const {
      branchId: queryBranchId,
      tableId: queryTableId,
      limit = 50,
      approvedOnly = false,
    } = parsedQuery.data;

    let effectiveBranchId: string | undefined;
    let effectiveTableId: string | undefined;

    if (authRes.kind === "qr") {
      if (queryBranchId && queryBranchId !== authRes.qr.branchId) {
        return Response.json({ error: "Forbidden" }, { status: 403 });
      }
      if (queryTableId && queryTableId !== authRes.qr.tableId) {
        return Response.json({ error: "Forbidden" }, { status: 403 });
      }
      effectiveBranchId = authRes.qr.branchId;
      effectiveTableId = authRes.qr.tableId;
    } else {
      const { auth } = authRes;
      if (
        queryBranchId &&
        !isBranchScopeAllowed({
          role: auth.role,
          userBranchId: auth.branchId,
          requestedBranchId: queryBranchId,
        })
      ) {
        return Response.json({ error: "Forbidden" }, { status: 403 });
      }
      effectiveBranchId = auth.branchId ?? queryBranchId;
      effectiveTableId = queryTableId;
    }

    const orders = await prisma.order.findMany({
      where: {
        status: { in: [OrderStatus.PENDING, OrderStatus.PREPARING, OrderStatus.SERVED] },
        ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
        ...(effectiveTableId ? { tableId: effectiveTableId } : {}),
        ...(approvedOnly ? { qrApprovedAt: { not: null } } : {}),
      },
      include: ORDER_FULL_INCLUDE,
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    return Response.json({
      orders: orders.map((order) => serializeOrder(order)),
    });
  } catch (error) {
    return mapPrismaError(error, "GET /api/orders");
  }
}

export async function POST(request: Request) {
  try {
    const authRes = await authenticateStaffOrQr(request, "order.write");
    if (!authRes.ok) return authRes.response;

    const parsedBody = await parseJsonBody(request, CreateOrderBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;

    let effectiveTableId: string | null;
    let effectiveBranchId: string;
    let effectiveChannel: SaleChannel;
    let effectiveCustomerId: string | null = null;
    let effectiveDiscount: DiscountInput = { type: "NONE" };
    let effectiveSurcharge = 0;
    let effectivePromoCode: string | null = null;
    const actorUserId = authRes.kind === "staff" ? authRes.auth.userId : null;

    if (authRes.kind === "qr") {
      if (body.tableId && body.tableId !== authRes.qr.tableId) {
        return Response.json(
          { error: "Forbidden: table mismatch for QR session" },
          { status: 403 },
        );
      }
      if (body.branchId && body.branchId !== authRes.qr.branchId) {
        return Response.json(
          { error: "Forbidden: branch mismatch for QR session" },
          { status: 403 },
        );
      }
      effectiveTableId = authRes.qr.tableId;
      effectiveBranchId = authRes.qr.branchId;
      effectiveChannel = SaleChannel.DINE_IN;
    } else {
      const { auth } = authRes;
      effectiveTableId = body.tableId ?? null;
      effectiveChannel =
        body.channel ?? (effectiveTableId ? SaleChannel.DINE_IN : SaleChannel.TAKE_AWAY);
      effectiveCustomerId = body.customerId ?? null;
      effectiveDiscount = body.orderDiscount ?? body.discount ?? { type: "NONE" };
      effectiveSurcharge = Math.max(0, Math.round(body.surcharge ?? 0));
      effectivePromoCode = body.promoCode?.trim() || null;

      if (effectiveChannel === SaleChannel.DINE_IN && !effectiveTableId) {
        return Response.json(
          { error: "tableId is required for DINE_IN orders" },
          { status: 400 },
        );
      }

      if (effectiveTableId) {
        const table = await prisma.table.findUnique({
          where: { id: effectiveTableId },
          select: { id: true, branchId: true },
        });
        if (!table) {
          return Response.json({ error: "Table not found" }, { status: 404 });
        }
        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: table.branchId,
          })
        ) {
          return Response.json({ error: "Forbidden" }, { status: 403 });
        }
        effectiveBranchId = table.branchId;
      } else {
        const candidateBranchId = body.branchId ?? auth.branchId;
        if (!candidateBranchId) {
          return Response.json({ error: "branchId is required" }, { status: 400 });
        }
        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: candidateBranchId,
          })
        ) {
          return Response.json({ error: "Forbidden" }, { status: 403 });
        }
        effectiveBranchId = candidateBranchId;
      }
    }

    const idempotencyKey =
      request.headers.get("idempotency-key")?.trim() ||
      request.headers.get("x-idempotency-key")?.trim() ||
      null;

    type FullOrderRow = Prisma.OrderGetPayload<{ include: typeof ORDER_FULL_INCLUDE }>;
    type SerializedFullOrder = ReturnType<typeof serializeOrder<FullOrderRow>>;

    type PostOrderResponseBody = {
      order: SerializedFullOrder;
      appended: boolean;
      pendingQrApproval?: boolean;
    };

    type SideEffectPayload = {
      serialized: SerializedFullOrder;
      appended: boolean;
      pendingQrApproval: boolean;
      updatedTable: { id: string; name: string; status: TableStatus; qrVersion: number } | null;
    };

    const sideEffects: { payload: SideEffectPayload | null } = { payload: null };

    const idemResult = await withIdempotency<PostOrderResponseBody>({
      scope: `POST:/api/orders:${effectiveBranchId}`,
      key: idempotencyKey,
      userId: actorUserId,
      requestHash: hashRequestPayload({
        actorKind: authRes.kind,
        actorId: authRes.kind === "staff" ? authRes.auth.userId : authRes.qr.tableId,
        branchId: effectiveBranchId,
        tableId: effectiveTableId,
        body,
      }),
      execute: async () => {
        const txResult = await withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            // 1. Deterministic Lock Order: ALWAYS lock Table row FOR UPDATE FIRST when tableId is present
            let lockedTable: {
              id: string;
              branchId: string;
              status: TableStatus;
              qrVersion: number;
              name: string;
            } | null = null;

            if (effectiveTableId) {
              const lockedTables = await tx.$queryRaw<
                Array<{
                  id: string;
                  branchId: string;
                  status: TableStatus;
                  qrVersion: number;
                  name: string;
                }>
              >(
                Prisma.sql`
                  SELECT "id", "branchId", "status", "qrVersion", "name"
                  FROM "Table"
                  WHERE "id" = ${effectiveTableId} AND "branchId" = ${effectiveBranchId}
                  FOR UPDATE
                `,
              );
              lockedTable = lockedTables[0] ?? null;
              if (!lockedTable) {
                throw new OrderApiError(404, "NOT_FOUND", "Table not found");
              }

              // Validate QR session qrVersion against locked table row
              if (
                authRes.kind === "qr" &&
                authRes.qr.qrVersion !== undefined &&
                authRes.qr.qrVersion !== lockedTable.qrVersion
              ) {
                throw new OrderApiError(
                  401,
                  "QR_SESSION_EXPIRED",
                  "Phiên QR đã hết hạn. Vui lòng quét lại mã QR trên bàn.",
                );
              }
            }

            if (effectiveCustomerId) {
              const customer = await tx.customer.findFirst({
                where: { id: effectiveCustomerId, branchId: effectiveBranchId },
                select: { id: true },
              });
              if (!customer) {
                throw new OrderApiError(404, "NOT_FOUND", "Customer not found in this branch");
              }
            }

            // 2. Check QR staff approval policy & active shift inside tx
            const [qrApprovalSetting, openShift, allowNegative] = await Promise.all([
              authRes.kind === "qr"
                ? tx.branchSetting.findUnique({
                    where: {
                      branchId_key: {
                        branchId: effectiveBranchId,
                        key: "qr.require_staff_approval",
                      },
                    },
                    select: { value: true, enabled: true },
                  })
                : Promise.resolve(null),
              tx.shift.findFirst({
                where: { branchId: effectiveBranchId, status: ShiftStatus.OPEN },
                orderBy: { openedAt: "desc" },
                select: { id: true },
              }),
              getAllowNegativeStock(tx, effectiveBranchId),
            ]);

            const pendingQrApproval =
              authRes.kind === "qr" && isQrStaffApprovalEnabled(qrApprovalSetting);

            // 3. Bulk resolve & validate ProductVariants, ModifierOptions, and ModifierGroups
            const requestedVariantIds = [
              ...new Set(
                body.items.map((i) => i.variantId).filter((id): id is string => Boolean(id)),
              ),
            ];
            const requestedProductIds = [
              ...new Set(
                body.items
                  .filter((i) => !i.variantId && i.productId)
                  .map((i) => i.productId as string),
              ),
            ];

            const [directVariants, fallbackVariants] = await Promise.all([
              requestedVariantIds.length > 0
                ? tx.productVariant.findMany({
                    where: { id: { in: requestedVariantIds } },
                    include: { product: true },
                  })
                : Promise.resolve([]),
              requestedProductIds.length > 0
                ? tx.productVariant.findMany({
                    where: { productId: { in: requestedProductIds } },
                    include: { product: true },
                    orderBy: { id: "asc" },
                  })
                : Promise.resolve([]),
            ]);

            const variantById = new Map(directVariants.map((v) => [v.id, v]));
            const preferredFallbackByProductId = new Map<
              string,
              (typeof fallbackVariants)[number]
            >();
            for (const v of fallbackVariants) {
              const existing = preferredFallbackByProductId.get(v.productId);
              if (!existing) {
                preferredFallbackByProductId.set(v.productId, v);
              } else if (
                !(existing.isActive && existing.isAvailable) &&
                v.isActive &&
                v.isAvailable
              ) {
                preferredFallbackByProductId.set(v.productId, v);
              }
            }

            const resolvedItems: Array<{
              variant: (typeof directVariants)[number];
              quantity: number;
              note: string | null;
              discount: DiscountInput;
              modifiers: NormalizedModifierSelection[];
              course: number;
              holdState: CourseHoldState;
              seatLabel: string | null;
            }> = [];

            for (const rawItem of body.items) {
              const variant = rawItem.variantId
                ? variantById.get(rawItem.variantId)
                : rawItem.productId
                  ? preferredFallbackByProductId.get(rawItem.productId)
                  : undefined;

              if (!variant) {
                throw new OrderApiError(404, "NOT_FOUND", "Không tìm thấy món đã chọn");
              }
              if (!variant.isActive || !variant.product.isActive || !variant.isAvailable) {
                const label = variant.name
                  ? `${variant.product.name} (${variant.name})`
                  : variant.product.name;
                throw new OrderApiError(
                  409,
                  "ITEM_SOLD_OUT",
                  `Món "${label}" hiện đã hết hàng hoặc ngừng bán`,
                  { variantId: variant.id, productId: variant.productId },
                );
              }

              resolvedItems.push({
                variant,
                quantity: rawItem.quantity,
                note: rawItem.note ?? null,
                discount:
                  authRes.kind === "staff" && rawItem.discount
                    ? rawItem.discount
                    : { type: "NONE" },
                modifiers: normalizeModifierSelections(rawItem.modifiers),
                course: rawItem.course ?? 1,
                holdState: rawItem.holdState ?? CourseHoldState.NONE,
                seatLabel: rawItem.seatLabel?.trim() || null,
              });
            }

            const resolvedProductIds = [...new Set(resolvedItems.map((i) => i.variant.productId))];
            const allModifierIds = [
              ...new Set(resolvedItems.flatMap((i) => i.modifiers.map((m) => m.modifierOptionId))),
            ];

            const [modifierGroups, modifierOptions] = await Promise.all([
              resolvedProductIds.length > 0
                ? tx.modifierGroup.findMany({
                    where: { productId: { in: resolvedProductIds } },
                    select: {
                      id: true,
                      productId: true,
                      name: true,
                      minSelect: true,
                      maxSelect: true,
                    },
                  })
                : Promise.resolve([]),
              allModifierIds.length > 0
                ? tx.modifierOption.findMany({
                    where: { id: { in: allModifierIds } },
                    include: { group: { select: { id: true, productId: true, name: true } } },
                  })
                : Promise.resolve([]),
            ]);

            const modifierById = new Map(modifierOptions.map((opt) => [opt.id, opt]));
            const groupsByProductId = new Map<string, (typeof modifierGroups)[number][]>();
            for (const g of modifierGroups) {
              const list = groupsByProductId.get(g.productId) ?? [];
              list.push(g);
              groupsByProductId.set(g.productId, list);
            }

            for (const item of resolvedItems) {
              const groupCounts = new Map<string, number>();

              for (const sel of item.modifiers) {
                const opt = modifierById.get(sel.modifierOptionId);
                if (!opt || opt.group.productId !== item.variant.productId) {
                  throw new OrderApiError(
                    400,
                    "VALIDATION_ERROR",
                    "Modifier không hợp lệ hoặc không thuộc sản phẩm đã chọn",
                  );
                }
                if (!opt.isAvailable) {
                  throw new OrderApiError(
                    409,
                    "MODIFIER_SOLD_OUT",
                    `Tùy chọn "${opt.name}" hiện đã hết hàng`,
                    { modifierOptionId: opt.id },
                  );
                }
                groupCounts.set(opt.group.id, (groupCounts.get(opt.group.id) ?? 0) + sel.qty);
              }

              const productGroups = groupsByProductId.get(item.variant.productId) ?? [];
              for (const group of productGroups) {
                const count = groupCounts.get(group.id) ?? 0;
                if (group.minSelect > 0 && count < group.minSelect) {
                  throw new OrderApiError(
                    400,
                    "MODIFIER_CONSTRAINT_VIOLATION",
                    `Món "${item.variant.product.name}" yêu cầu chọn tối thiểu ${group.minSelect} tùy chọn cho "${group.name}"`,
                    { modifierGroupId: group.id, minSelect: group.minSelect, selected: count },
                  );
                }
                if (group.maxSelect >= 0 && count > group.maxSelect) {
                  throw new OrderApiError(
                    400,
                    "MODIFIER_CONSTRAINT_VIOLATION",
                    `Món "${item.variant.product.name}" chỉ cho phép chọn tối đa ${group.maxSelect} tùy chọn cho "${group.name}"`,
                    { modifierGroupId: group.id, maxSelect: group.maxSelect, selected: count },
                  );
                }
              }
            }

            // 4. Resolve prices inside tx and build prepared items
            const resolvedVariantIds = resolvedItems.map((i) => i.variant.id);
            const priceMap = await resolvePricesMapInTx(tx, effectiveBranchId, resolvedVariantIds);
            const now = new Date();

            const preparedOrderItems = resolvedItems.map((item) => {
              const basePrice = toNumber(priceMap.get(item.variant.id), 0);
              const itemModifiersCreate = item.modifiers.map((sel) => {
                const opt = modifierById.get(sel.modifierOptionId)!;
                const unitExtra = Math.max(0, toNumber(opt.extraPrice, 0));
                return {
                  modifierOptionId: opt.id,
                  nameSnapshot: sel.qty > 1 ? `${opt.name} x${sel.qty}` : opt.name,
                  extraPriceSnapshot: unitExtra * sel.qty,
                };
              });
              const modifierExtra = itemModifiersCreate.reduce(
                (sum, mod) => sum + mod.extraPriceSnapshot,
                0,
              );
              const effectiveUnitPrice = basePrice + modifierExtra;
              const isTimedService =
                item.variant.product.productType === ProductType.TIMED_SERVICE;
              const startedAt =
                isTimedService &&
                !pendingQrApproval &&
                item.holdState !== CourseHoldState.HELD
                  ? now
                  : null;

              return {
                variantId: item.variant.id,
                quantity: item.quantity,
                unitPrice: isTimedService ? modifierExtra : effectiveUnitPrice,
                note: item.note,
                course: item.course,
                holdState: item.holdState,
                firedAt: item.holdState === CourseHoldState.FIRED ? now : null,
                seatLabel: item.seatLabel,
                isTimedService,
                startedAt,
                modifiers: item.modifiers,
                itemModifiersCreate,
                modifiersJson: {
                  selected: item.modifiers,
                  pricing: {
                    unitPrice: basePrice,
                    discount: item.discount,
                  },
                } as Prisma.InputJsonValue,
              };
            });

            // 5. Determine append vs create new order under Table FOR UPDATE lock
            let targetOrderId: string | null = null;
            if (body.appendToOrderId) {
              const candidate = await tx.order.findFirst({
                where: {
                  id: body.appendToOrderId,
                  branchId: effectiveBranchId,
                  ...(authRes.kind === "qr" ? { tableId: authRes.qr.tableId } : {}),
                },
                select: { id: true, status: true, paymentStatus: true },
              });
              if (!candidate) {
                throw new OrderApiError(404, "NOT_FOUND", "Target order not found");
              }
              if (
                candidate.status === OrderStatus.COMPLETED ||
                candidate.status === OrderStatus.CANCELLED ||
                candidate.paymentStatus === PayStatus.PAID
              ) {
                throw new OrderApiError(
                  409,
                  "CONFLICT",
                  "Đơn hàng đã đóng hoặc đã thanh toán, không thể gọi thêm món",
                );
              }
              targetOrderId = candidate.id;
            } else if ((authRes.kind === "qr" || body.appendToActive) && effectiveTableId) {
              const activePrimary = await tx.order.findFirst({
                where: {
                  branchId: effectiveBranchId,
                  tableId: effectiveTableId,
                  splitParentOrderId: null,
                  status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
                  paymentStatus: { not: PayStatus.PAID },
                },
                orderBy: { createdAt: "desc" },
                select: { id: true },
              });
              if (activePrimary) {
                targetOrderId = activePrimary.id;
              }
            }

            if (targetOrderId) {
              await tx.$queryRaw(
                Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${targetOrderId} FOR UPDATE`,
              );
              const lockedOrder = await tx.order.findUnique({
                where: { id: targetOrderId },
                select: {
                  id: true,
                  status: true,
                  paymentStatus: true,
                  pricing: true,
                  shiftId: true,
                  qrApprovedAt: true,
                },
              });
              if (
                !lockedOrder ||
                lockedOrder.status === OrderStatus.COMPLETED ||
                lockedOrder.status === OrderStatus.CANCELLED ||
                lockedOrder.paymentStatus === PayStatus.PAID
              ) {
                throw new OrderApiError(409, "CONFLICT", "Đơn hàng đã đóng hoặc đã thanh toán");
              }

              const createdItems: Array<{
                id: string;
                variantId: string;
                quantity: number;
                modifierOptionIds: NormalizedModifierSelection[];
              }> = [];

              for (const item of preparedOrderItems) {
                const createdItem = await tx.orderItem.create({
                  data: {
                    orderId: targetOrderId,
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
                  },
                  select: { id: true },
                });
                createdItems.push({
                  id: createdItem.id,
                  variantId: item.variantId,
                  quantity: item.quantity,
                  modifierOptionIds: item.modifiers,
                });
              }

              if (!pendingQrApproval) {
                await deductOrderItemsInventoryInTx(tx, {
                  branchId: effectiveBranchId,
                  orderId: targetOrderId,
                  items: createdItems,
                  userId: actorUserId ?? undefined,
                  allowNegative,
                });
              }

              const {
                computed,
                orderDiscount,
                surcharge,
                promoCode,
                appliedPromotions,
                finalGrandTotal,
              } = await calculateOrderTotalsInTx(tx, targetOrderId);

              const nextStatus =
                lockedOrder.status === OrderStatus.SERVED
                  ? OrderStatus.PREPARING
                  : lockedOrder.status;

              const updatedOrder = await tx.order.update({
                where: { id: targetOrderId },
                data: {
                  status: nextStatus,
                  totalAmount: finalGrandTotal,
                  version: { increment: 1 },
                  ...(!lockedOrder.shiftId && openShift ? { shiftId: openShift.id } : {}),
                  ...(pendingQrApproval
                    ? { qrApprovedAt: null, qrApprovedById: null }
                    : {}),
                  pricing: buildMergedOrderPricing(lockedOrder.pricing, computed, {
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
                  branchId: effectiveBranchId,
                  userId: actorUserId,
                  action: "APPEND_ORDER_ITEMS",
                  entity: "Order",
                  entityId: targetOrderId,
                  newValue: {
                    addedCount: preparedOrderItems.length,
                    totalAmount: finalGrandTotal,
                    pendingQrApproval,
                  },
                },
              });

              return {
                order: updatedOrder,
                appended: true,
                pendingQrApproval,
                updatedTable: null,
              };
            }

            // 6. Creating NEW primary order: ensure table does not already have an active primary order
            if (effectiveTableId) {
              const existingActivePrimary = await tx.order.findFirst({
                where: {
                  tableId: effectiveTableId,
                  splitParentOrderId: null,
                  status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
                },
                select: { id: true },
              });
              if (existingActivePrimary) {
                throw new OrderApiError(
                  409,
                  "TABLE_ALREADY_HAS_ACTIVE_ORDER",
                  "Bàn này hiện đã có đơn hàng đang phục vụ",
                  { existingOrderId: existingActivePrimary.id },
                );
              }
            }

            // Enforce manual discount override if staff applied a manual order discount
            if (
              authRes.kind === "staff" &&
              hasPositiveManualDiscount(effectiveDiscount) &&
              !(await canAsync(authRes.auth.role, "discount.override"))
            ) {
              const overrideResourceId = effectiveTableId ?? effectiveBranchId;
              if (body.overrideToken) {
                await consumeOverrideApproval(tx, {
                  overrideToken: body.overrideToken,
                  branchId: effectiveBranchId,
                  action: OverrideAction.DISCOUNT_OVERRIDE,
                  resourceType: "Order",
                  resourceId: overrideResourceId,
                });
              } else {
                throw new OrderApiError(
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

            const createdOrder = await tx.order.create({
              data: {
                branchId: effectiveBranchId,
                tableId: effectiveTableId,
                userId: actorUserId,
                customerId: effectiveCustomerId,
                shiftId: openShift?.id ?? null,
                channel: effectiveChannel,
                guestCount: body.guestCount ?? 1,
                note: body.note ?? null,
                status: OrderStatus.PENDING,
                totalAmount: 0,
                debtAmount: 0,
                paymentStatus: PayStatus.UNPAID,
                qrApprovedAt: pendingQrApproval ? null : now,
                qrApprovedById: pendingQrApproval ? null : actorUserId,
                items: {
                  create: preparedOrderItems.map((item) => ({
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
              },
              include: {
                items: {
                  orderBy: { createdAt: "asc" },
                  select: { id: true, variantId: true, quantity: true, modifiers: true },
                },
              },
            });

            let updatedTable: {
              id: string;
              name: string;
              status: TableStatus;
              qrVersion: number;
            } | null = null;

            if (effectiveTableId) {
              updatedTable = await tx.table.update({
                where: { id: effectiveTableId },
                data: { status: TableStatus.OCCUPIED },
                select: { id: true, name: true, status: true, qrVersion: true },
              });
            }

            if (!pendingQrApproval) {
              const itemsToDeduct = createdOrder.items.map((createdItem) => {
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
                branchId: effectiveBranchId,
                orderId: createdOrder.id,
                items: itemsToDeduct,
                userId: actorUserId ?? undefined,
                allowNegative,
              });
            }

            const {
              computed,
              orderDiscount,
              surcharge,
              promoCode,
              appliedPromotions,
              finalGrandTotal,
            } = await calculateOrderTotalsInTx(tx, createdOrder.id, {
              orderDiscount: effectiveDiscount,
              surcharge: effectiveSurcharge,
              promoCode: effectivePromoCode,
            });

            const finalizedOrder = await tx.order.update({
              where: { id: createdOrder.id },
              data: {
                totalAmount: finalGrandTotal,
                pricing: buildMergedOrderPricing(null, computed, {
                  orderDiscount,
                  surcharge,
                  promoCode,
                  appliedPromotions,
                  channel: effectiveChannel,
                  customerId: effectiveCustomerId,
                  guestCount: body.guestCount ?? 1,
                  note: body.note ?? null,
                }),
              },
              include: ORDER_FULL_INCLUDE,
            });

            await tx.auditLog.create({
              data: {
                branchId: effectiveBranchId,
                userId: actorUserId,
                action: "CREATE_ORDER",
                entity: "Order",
                entityId: finalizedOrder.id,
                newValue: {
                  tableId: effectiveTableId,
                  channel: effectiveChannel,
                  itemCount: preparedOrderItems.length,
                  totalAmount: finalGrandTotal,
                  pendingQrApproval,
                  shiftId: openShift?.id ?? null,
                },
              },
            });

            return {
              order: finalizedOrder,
              appended: false,
              pendingQrApproval,
              updatedTable,
            };
          }),
        );

        const serialized = serializeOrder(txResult.order);
        sideEffects.payload = {
          serialized,
          appended: txResult.appended,
          pendingQrApproval: txResult.pendingQrApproval,
          updatedTable: txResult.updatedTable,
        };

        return {
          status: txResult.appended ? 200 : 201,
          body: {
            order: serialized,
            appended: txResult.appended,
            ...(txResult.pendingQrApproval ? { pendingQrApproval: true } : {}),
          },
        };
      },
    });

    if (!idemResult.replayed && sideEffects.payload) {
      const { serialized, appended, pendingQrApproval, updatedTable } = sideEffects.payload;

      if (pendingQrApproval) {
        const pendingPayload = {
          order: serialized,
          orderId: serialized.id,
          branchId: serialized.branchId,
          tableId: serialized.tableId,
          tableName:
            serialized.table &&
            typeof serialized.table === "object" &&
            "name" in serialized.table
              ? (serialized.table as { name?: string }).name ?? null
              : null,
          appended,
        };

        const io = getIO();
        if (io) {
          io.to(`branch:${serialized.branchId}`)
            .to(`branch:${serialized.branchId}:pos`)
            .emit("qr:order_pending", pendingPayload);
        } else {
          emitBranchEvent(serialized.branchId, "qr:order_pending", pendingPayload);
        }

        // Notify the guest's own table & order rooms without firing to KDS
        const guestEvent = appended ? "order:updated" : "order:created";
        if (serialized.tableId) {
          emitTableEvent(serialized.tableId, guestEvent, serialized);
        }
        emitOrderEvent(serialized.id, guestEvent, serialized);

        if (updatedTable) {
          emitTableUpdatedRealtime(serialized.branchId, updatedTable, false);
        }
      } else {
        emitFullOrderRealtime(appended ? "order:updated" : "order:created", serialized);
        if (updatedTable) {
          emitTableUpdatedRealtime(serialized.branchId, updatedTable, true);
        }
      }
    }

    return Response.json(idemResult.body, {
      status: idemResult.status,
      headers: idemResult.replayed ? { "X-Idempotent-Replay": "true" } : undefined,
    });
  } catch (error) {
    if (error instanceof InsufficientInventoryError) {
      return Response.json(
        {
          error: `Không đủ tồn kho nguyên liệu (${error.materialId}): còn ${error.available}, cần ${error.required}`,
          code: "INSUFFICIENT_INVENTORY",
          details: {
            materialId: error.materialId,
            available: error.available,
            required: error.required,
          },
        },
        { status: 409 },
      );
    }
    if (error instanceof ExpiredInventoryError) {
      return Response.json(
        {
          error: `Nguyên liệu (${error.materialId}) đã hết hạn sử dụng: còn ${error.available} khả dụng, cần ${error.required}`,
          code: "EXPIRED_INVENTORY",
          details: {
            materialId: error.materialId,
            available: error.available,
            required: error.required,
            expiredQuantity: error.expiredQuantity,
          },
        },
        { status: 409 },
      );
    }
    if (error instanceof OverrideError) {
      return Response.json(
        { error: error.message, code: error.code },
        { status: error.status },
      );
    }
    if (error instanceof PromotionCodeError) {
      return Response.json(
        { error: error.message, code: error.code },
        { status: error.status },
      );
    }
    if (isActiveTableUniqueViolation(error)) {
      return Response.json(
        {
          error: "Bàn này hiện đã có đơn hàng đang phục vụ",
          code: "TABLE_ALREADY_HAS_ACTIVE_ORDER",
        },
        { status: 409 },
      );
    }
    if (error instanceof OrderApiError) {
      return Response.json(
        {
          error: error.message,
          code: error.code,
          ...(error.details ? { details: error.details } : {}),
        },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "POST /api/orders");
  }
}
