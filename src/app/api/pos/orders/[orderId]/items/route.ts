import crypto from "node:crypto";
import {
  CourseHoldState,
  ItemStatus,
  OrderStatus,
  OverrideAction,
  PayStatus,
  Prisma,
  ProductType,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { consumeOverrideApproval, OverrideError } from "@/lib/auth/override";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { canWithMatrix, resolveRolePermissionsMatrix } from "@/lib/auth/rbac";
import { withSerializableRetry } from "@/lib/db-retry";
import {
  deductInventory,
  ExpiredInventoryError,
  InsufficientInventoryError,
} from "@/lib/enterprise/inventory";
import { toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { hashRequestPayload, withIdempotency } from "@/lib/idempotency";
import { posError } from "@/lib/pos/http";
import type { DiscountInput } from "@/lib/pos/pricing";
import {
  buildMergedOrderPricing,
  calculateOrderTotalsInTx,
  DiscountSchema,
  emitOrderRealtime,
  extractPricingRecord,
  getAllowNegativeStock,
  ModifierInputSchema,
  normalizeModifierSelections,
  ORDER_FULL_INCLUDE,
  resolvePricesMapInTx,
  serializeOrder,
  serializeOrderItem,
  type NormalizedModifierSelection,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const OrderIdSchema = z.string().uuid();

const ItemLineSchema = z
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
    seatLabel: z.string().trim().max(50).nullable().optional(),
  })
  .refine((item) => (item.qty ?? item.quantity) !== undefined, {
    message: "qty or quantity is required",
  });

const OverrideFieldsSchema = z.object({
  expectedVersion: z.number().int().min(0).optional(),
  overrideToken: z.string().trim().min(1).optional(),
  priceOverrideToken: z.string().trim().min(1).optional(),
  discountOverrideToken: z.string().trim().min(1).optional(),
});

const BatchBodySchema = OverrideFieldsSchema.extend({
  items: z.array(ItemLineSchema).min(1).max(100),
});

const SingleBodySchema = ItemLineSchema.and(OverrideFieldsSchema);

const AppendItemsBodySchema = z.union([BatchBodySchema, SingleBodySchema]);

class PosItemError extends Error {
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
    this.name = "PosItemError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function makePosSuccessBody<T>(data: T) {
  return {
    success: true as const,
    data,
    meta: {
      serverTime: new Date().toISOString(),
    },
  };
}

function isNonZeroDiscount(discount: DiscountInput | undefined): boolean {
  return Boolean(discount && discount.type !== "NONE" && discount.value > 0);
}

export async function POST(
  request: Request,
  ctx: { params: Promise<{ orderId: string }> },
) {
  try {
    const guard = await requirePermission("order.write");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const { orderId } = await ctx.params;
    if (!OrderIdSchema.safeParse(orderId).success) {
      return posError("VALIDATION_ERROR", "Invalid orderId", 400);
    }

    const parsedBody = await parseJsonBody(request, AppendItemsBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const payload = parsedBody.data;

    const rawItems: Array<z.infer<typeof ItemLineSchema>> =
      "items" in payload ? payload.items : [payload];
    const expectedVersion = payload.expectedVersion;
    const rawOverrideToken = payload.overrideToken;
    const rawPriceOverrideToken = payload.priceOverrideToken;
    const rawDiscountOverrideToken = payload.discountOverrideToken;

    const rawIdempotencyKey = request.headers.get("idempotency-key")?.trim() || null;
    const ipAddress = getClientIp(request);

    const idempResult = await withIdempotency({
      scope: `pos.orders.items:${orderId}`,
      key: rawIdempotencyKey,
      userId: auth.userId,
      requestHash: hashRequestPayload(payload),
      execute: async () => {
        const result = await withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            const lockedRows = await tx.$queryRaw<Array<{ id: string }>>(
              Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
            );
            if (lockedRows.length === 0) {
              throw new PosItemError(404, "NOT_FOUND", "Order not found");
            }

            const order = await tx.order.findUnique({
              where: { id: orderId },
              select: {
                id: true,
                branchId: true,
                status: true,
                paymentStatus: true,
                pricing: true,
                version: true,
              },
            });
            if (!order) {
              throw new PosItemError(404, "NOT_FOUND", "Order not found");
            }

            if (
              !isBranchScopeAllowed({
                role: auth.role,
                userBranchId: auth.branchId,
                requestedBranchId: order.branchId,
              })
            ) {
              throw new PosItemError(403, "FORBIDDEN", "Forbidden");
            }

            if (
              order.status === OrderStatus.COMPLETED ||
              order.status === OrderStatus.CANCELLED ||
              order.paymentStatus !== PayStatus.UNPAID
            ) {
              throw new PosItemError(
                409,
                "CONFLICT",
                "Đơn hàng đã đóng, đã hủy hoặc đã thanh toán không thể thêm món",
              );
            }

            if (expectedVersion !== undefined && order.version !== expectedVersion) {
              throw new PosItemError(
                409,
                "ORDER_VERSION_CONFLICT",
                "Đơn hàng đã thay đổi, vui lòng tải lại trước khi thêm món",
                {
                  currentVersion: order.version,
                  expectedVersion,
                },
              );
            }

            // Bulk load all variants, products, modifier groups & modifier options (zero N+1)
            const uniqueVariantIds = [...new Set(rawItems.map((i) => i.variantId))];
            const variants = await tx.productVariant.findMany({
              where: { id: { in: uniqueVariantIds } },
              include: {
                product: {
                  select: {
                    id: true,
                    name: true,
                    unit: true,
                    allowDecimalQty: true,
                    isOpenPrice: true,
                    productType: true,
                    isActive: true,
                    modifierGroups: {
                      select: {
                        id: true,
                        name: true,
                        minSelect: true,
                        maxSelect: true,
                        options: {
                          select: {
                            id: true,
                            name: true,
                            extraPrice: true,
                            isAvailable: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            });
            const variantMap = new Map(variants.map((v) => [v.id, v]));

            const prevPricing = extractPricingRecord(order.pricing);
            const preferredPriceBookId =
              typeof prevPricing.priceBookId === "string" ? prevPricing.priceBookId : null;
            const priceMap = await resolvePricesMapInTx(
              tx,
              order.branchId,
              uniqueVariantIds,
              preferredPriceBookId,
            );

            let needsPriceOverride = false;
            let needsDiscountOverride = false;
            const openPriceItems: Array<{
              variantId: string;
              productName: string;
              priceBookPrice: number;
              appliedUnitPrice: number;
              quantity: number;
            }> = [];

            const preparedItems: Array<{
              variantId: string;
              qty: number;
              baseUnitPrice: number;
              effectiveUnitPrice: number;
              lineDiscount: DiscountInput;
              note: string | null;
              course: number;
              holdState: CourseHoldState;
              firedAt: Date | null;
              seatLabel: string | null;
              isTimedService: boolean;
              startedAt: Date | null;
              normalizedMods: NormalizedModifierSelection[];
              modifierSnapshots: Array<{
                modifierOptionId: string;
                nameSnapshot: string;
                extraPriceSnapshot: number;
              }>;
            }> = [];

            const now = new Date();

            for (const rawItem of rawItems) {
              const variant = variantMap.get(rawItem.variantId);
              if (!variant || !variant.isActive || !variant.product.isActive) {
                throw new PosItemError(
                  404,
                  "NOT_FOUND",
                  "Món không tồn tại hoặc đã ngừng kinh doanh",
                  { variantId: rawItem.variantId },
                );
              }
              if (!variant.isAvailable) {
                throw new PosItemError(
                  409,
                  "ITEM_SOLD_OUT",
                  `Món "${variant.product.name}${variant.name ? ` (${variant.name})` : ""}" đã hết hàng`,
                  { variantId: variant.id },
                );
              }

              const optionLookup = new Map<
                string,
                {
                  id: string;
                  name: string;
                  extraPrice: number;
                  isAvailable: boolean;
                  groupId: string;
                }
              >();
              for (const group of variant.product.modifierGroups) {
                for (const opt of group.options) {
                  optionLookup.set(opt.id, {
                    id: opt.id,
                    name: opt.name,
                    extraPrice: Math.max(0, toNumber(opt.extraPrice, 0)),
                    isAvailable: opt.isAvailable,
                    groupId: group.id,
                  });
                }
              }

              const normalizedMods = normalizeModifierSelections(rawItem.modifiers);
              const countByGroup = new Map<string, number>();
              const modifierSnapshots: Array<{
                modifierOptionId: string;
                nameSnapshot: string;
                extraPriceSnapshot: number;
              }> = [];

              let modifierExtra = 0;

              for (const sel of normalizedMods) {
                const opt = optionLookup.get(sel.modifierOptionId);
                if (!opt) {
                  throw new PosItemError(
                    400,
                    "VALIDATION_ERROR",
                    "Tùy chọn món không hợp lệ hoặc không thuộc sản phẩm này",
                    { modifierOptionId: sel.modifierOptionId, variantId: variant.id },
                  );
                }
                if (!opt.isAvailable) {
                  throw new PosItemError(
                    409,
                    "MODIFIER_SOLD_OUT",
                    `Tùy chọn "${opt.name}" đã hết hàng`,
                    { modifierOptionId: opt.id, variantId: variant.id },
                  );
                }

                countByGroup.set(opt.groupId, (countByGroup.get(opt.groupId) ?? 0) + sel.qty);

                const extraTotal = Math.round(opt.extraPrice * sel.qty);
                modifierExtra += extraTotal;
                modifierSnapshots.push({
                  modifierOptionId: opt.id,
                  nameSnapshot: sel.qty > 1 ? `${opt.name} x${sel.qty}` : opt.name,
                  extraPriceSnapshot: extraTotal,
                });
              }

              // Validate ModifierGroup minSelect / maxSelect constraints
              for (const group of variant.product.modifierGroups) {
                const selectedCount = countByGroup.get(group.id) ?? 0;
                if (selectedCount < group.minSelect) {
                  throw new PosItemError(
                    400,
                    "MODIFIER_CONSTRAINT_VIOLATION",
                    `Nhóm tùy chọn "${group.name}" yêu cầu chọn tối thiểu ${group.minSelect}`,
                    {
                      modifierGroupId: group.id,
                      minSelect: group.minSelect,
                      selectedCount,
                    },
                  );
                }
                if (group.maxSelect > 0 && selectedCount > group.maxSelect) {
                  throw new PosItemError(
                    400,
                    "MODIFIER_CONSTRAINT_VIOLATION",
                    `Nhóm tùy chọn "${group.name}" chỉ được chọn tối đa ${group.maxSelect}`,
                    {
                      modifierGroupId: group.id,
                      maxSelect: group.maxSelect,
                      selectedCount,
                    },
                  );
                }
              }

              const rawQty = rawItem.qty ?? rawItem.quantity ?? 1;
              if (!variant.product.allowDecimalQty && !Number.isInteger(rawQty)) {
                throw new PosItemError(
                  400,
                  "INTEGER_QTY_REQUIRED",
                  "Món này chỉ cho phép bán theo số nguyên",
                  {
                    variantId: variant.id,
                    productId: variant.product.id,
                    quantity: rawQty,
                  },
                );
              }
              const qty = variant.product.allowDecimalQty
                ? Number(rawQty.toFixed(3))
                : Math.round(rawQty);

              const priceBookPrice = Math.max(0, toNumber(priceMap.get(variant.id), 0));
              let baseUnitPrice = priceBookPrice;

              if (rawItem.unitPrice !== undefined) {
                baseUnitPrice = rawItem.unitPrice;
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

              const lineDiscount: DiscountInput = rawItem.discount ?? { type: "NONE" };
              if (isNonZeroDiscount(lineDiscount)) {
                needsDiscountOverride = true;
              }

              const holdState = rawItem.holdState ?? CourseHoldState.NONE;
              const isTimedService = variant.product.productType === ProductType.TIMED_SERVICE;
              const startedAt =
                isTimedService && holdState !== CourseHoldState.HELD ? now : null;

              preparedItems.push({
                variantId: variant.id,
                qty,
                baseUnitPrice,
                effectiveUnitPrice: isTimedService ? modifierExtra : baseUnitPrice + modifierExtra,
                lineDiscount,
                note: rawItem.note ?? null,
                course: rawItem.course ?? 1,
                holdState,
                firedAt: holdState === CourseHoldState.FIRED ? now : null,
                seatLabel: rawItem.seatLabel ?? null,
                isTimedService,
                startedAt,
                normalizedMods,
                modifierSnapshots,
              });
            }

            const rbacMatrix = await resolveRolePermissionsMatrix();

            // Enforce price.override / OverrideApproval(PRICE_OVERRIDE)
            let priceApprovedByUserId: string | null = null;
            let priceOverrideApprovalId: string | null = null;
            if (needsPriceOverride) {
              const token = rawPriceOverrideToken ?? rawOverrideToken;
              if (rawPriceOverrideToken || (token && !canWithMatrix(auth.role, "price.override", rbacMatrix))) {
                const consumed = await consumeOverrideApproval(tx, {
                  overrideToken: token!,
                  branchId: order.branchId,
                  action: OverrideAction.PRICE_OVERRIDE,
                  resourceType: "Order",
                  resourceId: order.id,
                });
                priceApprovedByUserId = consumed.approvedByUserId;
                priceOverrideApprovalId = consumed.id;
              } else if (canWithMatrix(auth.role, "price.override", rbacMatrix)) {
                priceApprovedByUserId = auth.userId;
              } else {
                throw new PosItemError(
                  403,
                  "OVERRIDE_REQUIRED",
                  "Cần quyền sửa giá hoặc mã PIN quản lý phê duyệt",
                  { action: OverrideAction.PRICE_OVERRIDE },
                );
              }
            }

            // Enforce discount.override / OverrideApproval(DISCOUNT_OVERRIDE)
            let discountApprovedByUserId: string | null = null;
            let discountOverrideApprovalId: string | null = null;
            if (needsDiscountOverride) {
              const token = rawDiscountOverrideToken ?? rawOverrideToken;
              if (rawDiscountOverrideToken || (token && !canWithMatrix(auth.role, "discount.override", rbacMatrix))) {
                const consumed = await consumeOverrideApproval(tx, {
                  overrideToken: token!,
                  branchId: order.branchId,
                  action: OverrideAction.DISCOUNT_OVERRIDE,
                  resourceType: "Order",
                  resourceId: order.id,
                });
                discountApprovedByUserId = consumed.approvedByUserId;
                discountOverrideApprovalId = consumed.id;
              } else if (canWithMatrix(auth.role, "discount.override", rbacMatrix)) {
                discountApprovedByUserId = auth.userId;
              } else {
                throw new PosItemError(
                  403,
                  "OVERRIDE_REQUIRED",
                  "Cần quyền giảm giá hoặc mã PIN quản lý phê duyệt",
                  { action: OverrideAction.DISCOUNT_OVERRIDE },
                );
              }
            }

            // Create all OrderItem + normalized OrderItemModifier rows
            const createdItems = [];
            for (const entry of preparedItems) {
              const createdItem = await tx.orderItem.create({
                data: {
                  orderId: order.id,
                  variantId: entry.variantId,
                  quantity: entry.qty,
                  unitPrice: entry.effectiveUnitPrice,
                  status: ItemStatus.PENDING,
                  note: entry.note,
                  course: entry.course,
                  holdState: entry.holdState,
                  firedAt: entry.firedAt,
                  seatLabel: entry.seatLabel,
                  isTimedService: entry.isTimedService,
                  startedAt: entry.startedAt,
                  pausedSeconds: 0,
                  modifiers: {
                    selected: entry.normalizedMods,
                    pricing: {
                      unitPrice: entry.baseUnitPrice,
                      discount: entry.lineDiscount,
                    },
                  } as Prisma.InputJsonValue,
                  ...(entry.modifierSnapshots.length > 0
                    ? {
                        itemModifiers: {
                          create: entry.modifierSnapshots.map((snap) => ({
                            modifierOptionId: snap.modifierOptionId,
                            nameSnapshot: snap.nameSnapshot,
                            extraPriceSnapshot: snap.extraPriceSnapshot,
                          })),
                        },
                      }
                    : {}),
                },
                include: {
                  variant: {
                    include: { product: true },
                  },
                  voidReason: {
                    select: { code: true, label: true },
                  },
                  itemModifiers: {
                    orderBy: { id: "asc" },
                    select: {
                      id: true,
                      modifierOptionId: true,
                      nameSnapshot: true,
                      extraPriceSnapshot: true,
                    },
                  },
                },
              });
              createdItems.push(createdItem);
            }

            // Atomic SINGLE deductInventory call for the ENTIRE batch
            const allowNegative = await getAllowNegativeStock(tx, order.branchId);
            const batchDocId =
              createdItems.length === 1
                ? `${order.id}:item:${createdItems[0]!.id}`
                : `${order.id}:batch:${crypto.randomUUID()}`;

            await deductInventory(tx, {
              branchId: order.branchId,
              orderId: batchDocId,
              items: preparedItems.map((entry) => ({
                variantId: entry.variantId,
                quantity: entry.qty,
                modifierOptionIds: entry.normalizedMods,
              })),
              userId: auth.userId,
              allowNegative,
            });

            // Recalculate canonical totals via unified calculateOrderTotalsInTx
            const {
              computed,
              orderDiscount,
              surcharge,
              promoCode,
              appliedPromotions,
              finalGrandTotal,
            } = await calculateOrderTotalsInTx(tx, order.id);

            const nextStatus =
              order.status === OrderStatus.SERVED ? OrderStatus.PREPARING : order.status;

            const updatedOrder = await tx.order.update({
              where: { id: order.id },
              data: {
                status: nextStatus,
                totalAmount: finalGrandTotal,
                version: { increment: 1 },
                pricing: buildMergedOrderPricing(order.pricing, computed, {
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
                branchId: order.branchId,
                userId: auth.userId,
                action: "order.append_items",
                entity: "Order",
                entityId: order.id,
                oldValue: {
                  status: order.status,
                  version: order.version,
                },
                newValue: {
                  orderId: order.id,
                  addedCount: createdItems.length,
                  itemIds: createdItems.map((i) => i.id),
                  inventoryDocumentId: batchDocId,
                  orderStatus: updatedOrder.status,
                  orderTotalAmount: finalGrandTotal,
                  version: updatedOrder.version,
                  priceApprovedByUserId,
                  priceOverrideApprovalId,
                  discountApprovedByUserId,
                  discountOverrideApprovalId,
                  ...(openPriceItems.length > 0 ? { openPriceItems } : {}),
                },
                ipAddress,
              },
            });

            return {
              items: createdItems,
              order: updatedOrder,
            };
          }),
        );

        const serializedItems = result.items.map((item) => serializeOrderItem(item));
        const serializedOrder = serializeOrder(result.order);
        emitOrderRealtime("order:updated", serializedOrder);

        return {
          status: 201,
          body: makePosSuccessBody({
            item: serializedItems[0] ?? null,
            items: serializedItems,
            order: serializedOrder,
          }),
        };
      },
    });

    return Response.json(idempResult.body, {
      status: idempResult.status,
      headers: idempResult.replayed ? { "X-Idempotent-Replayed": "true" } : undefined,
    });
  } catch (error) {
    if (error instanceof OverrideError) {
      return Response.json(
        {
          success: false,
          code: error.code,
          error: error.message,
          meta: { serverTime: new Date().toISOString() },
        },
        { status: error.status },
      );
    }
    if (error instanceof ExpiredInventoryError) {
      return Response.json(
        {
          success: false,
          code: "EXPIRED_INVENTORY",
          error: `Nguyên liệu (${error.materialId}) đã hết hạn sử dụng: còn khả dụng ${error.available}, cần ${error.required}`,
          details: {
            materialId: error.materialId,
            available: error.available,
            required: error.required,
            expiredQuantity: error.expiredQuantity,
          },
          meta: { serverTime: new Date().toISOString() },
        },
        { status: 409 },
      );
    }
    if (error instanceof InsufficientInventoryError) {
      return Response.json(
        {
          success: false,
          code: "INSUFFICIENT_INVENTORY",
          error: `Không đủ tồn kho nguyên liệu (${error.materialId}): còn ${error.available}, cần ${error.required}`,
          details: {
            materialId: error.materialId,
            available: error.available,
            required: error.required,
          },
          meta: { serverTime: new Date().toISOString() },
        },
        { status: 409 },
      );
    }
    if (error instanceof PosItemError) {
      return Response.json(
        {
          success: false,
          code: error.code,
          error: error.message,
          details: error.details ?? null,
          meta: { serverTime: new Date().toISOString() },
        },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "POST /api/pos/orders/[orderId]/items");
  }
}
