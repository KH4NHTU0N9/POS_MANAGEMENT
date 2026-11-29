import { ItemStatus, OrderStatus, PayStatus, Prisma, TableStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { withSerializableRetry } from "@/lib/db-retry";
import { toNumber } from "@/lib/format";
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
          quantity: z.number().finite().min(0.01).max(500),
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
      return Response.json({ error: "Invalid orderId", code: "VALIDATION_ERROR" }, { status: 400 });
    }

    const parsedBody = await parseJsonBody(request, SplitOrderBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;

    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        // 1. Pre-read parent order to determine tables to lock in deterministic ascending order
        const preOrder = await tx.order.findUnique({
          where: { id: orderId },
          select: { id: true, branchId: true, tableId: true },
        });
        if (!preOrder) {
          throw new SplitOrderError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }

        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: preOrder.branchId,
          })
        ) {
          throw new SplitOrderError(403, "FORBIDDEN", "Forbidden");
        }

        const tableIdsToLock = [
          ...new Set(
            [preOrder.tableId, body.mode === "BY_ITEMS" ? body.targetTableId : undefined].filter(
              (id): id is string => Boolean(id),
            ),
          ),
        ].sort();

        const lockedTables =
          tableIdsToLock.length > 0
            ? await tx.$queryRaw<
                Array<{ id: string; branchId: string; name: string; status: TableStatus; qrVersion: number }>
              >(
                Prisma.sql`
                  SELECT "id", "branchId", "name", "status", "qrVersion"
                  FROM "Table"
                  WHERE "id" IN (${Prisma.join(tableIdsToLock)})
                  ORDER BY "id" ASC
                  FOR UPDATE
                `,
              )
            : [];
        const lockedTableById = new Map(lockedTables.map((t) => [t.id, t]));

        // 2. Lock parent Order FOR UPDATE
        await tx.$queryRaw(
          Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
        );

        const parentOrder = await tx.order.findUnique({
          where: { id: orderId },
          include: {
            items: {
              orderBy: { createdAt: "asc" },
              include: {
                variant: {
                  select: {
                    product: {
                      select: {
                        allowDecimalQty: true,
                      },
                    },
                  },
                },
                itemModifiers: {
                  orderBy: { id: "asc" },
                },
              },
            },
          },
        });
        if (!parentOrder) {
          throw new SplitOrderError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }

        if (parentOrder.tableId !== preOrder.tableId) {
          throw new SplitOrderError(
            409,
            "ORDER_VERSION_CONFLICT",
            "Đơn hàng vừa thay đổi bàn bởi thao tác khác, vui lòng tải lại",
          );
        }

        if (
          parentOrder.status === OrderStatus.COMPLETED ||
          parentOrder.status === OrderStatus.CANCELLED
        ) {
          throw new SplitOrderError(
            409,
            "ORDER_CLOSED",
            "Đơn hàng đã hoàn tất hoặc đã hủy, không thể tách hóa đơn",
          );
        }

        if (parentOrder.paymentStatus !== PayStatus.UNPAID) {
          throw new SplitOrderError(
            409,
            "ORDER_NOT_UNPAID",
            "Chỉ có thể tách hóa đơn chưa thanh toán (UNPAID)",
          );
        }

        const prevPricing = extractPricingRecord(parentOrder.pricing);
        const parentPriceBookId =
          typeof prevPricing.priceBookId === "string" ? prevPricing.priceBookId : null;

        let updatedTargetTable: TableSnapshot | null = null;

        // =========================================================================
        // MODE 1: BY_ITEMS
        // =========================================================================
        if (body.mode === "BY_ITEMS") {
          const requestedItems = body.items!;
          const targetTableId = body.targetTableId ?? parentOrder.tableId;

          if (body.targetTableId) {
            const targetTable = lockedTableById.get(body.targetTableId);
            if (!targetTable || targetTable.branchId !== parentOrder.branchId) {
              throw new SplitOrderError(
                404,
                "TARGET_TABLE_NOT_FOUND",
                "Không tìm thấy bàn đích trong cùng chi nhánh",
              );
            }
          }

          const activeItems = parentOrder.items.filter(
            (item) => item.status !== ItemStatus.CANCELLED,
          );
          const activeById = new Map(activeItems.map((item) => [item.id, item]));

          // Aggregate requested split quantities per orderItemId
          const splitQtyByItemId = new Map<string, number>();
          for (const req of requestedItems) {
            splitQtyByItemId.set(
              req.orderItemId,
              (splitQtyByItemId.get(req.orderItemId) ?? 0) + req.quantity,
            );
          }

          for (const [reqItemId, rawReqQty] of splitQtyByItemId.entries()) {
            const existing = activeById.get(reqItemId);
            if (!existing) {
              throw new SplitOrderError(
                400,
                "INVALID_SPLIT_ITEM",
                `Món (${reqItemId}) không thuộc đơn hàng này hoặc đã bị hủy`,
              );
            }
            const allowDecimal = Boolean(existing.variant?.product?.allowDecimalQty);
            if (!allowDecimal && !Number.isInteger(rawReqQty)) {
              throw new SplitOrderError(
                400,
                "INTEGER_QTY_REQUIRED",
                "Món này chỉ cho phép tách theo số nguyên",
              );
            }
            const reqQty = allowDecimal ? Number(rawReqQty.toFixed(3)) : Math.round(rawReqQty);
            splitQtyByItemId.set(reqItemId, reqQty);
            const existingQty = toNumber(existing.quantity, 0);
            if (reqQty <= 0 || reqQty > existingQty + 1e-9) {
              throw new SplitOrderError(
                400,
                "INVALID_SPLIT_QUANTITY",
                `Số lượng tách (${reqQty}) vượt quá số lượng hiện có (${existingQty})`,
              );
            }
          }

          // Parent order MUST retain at least 1 active item unit
          let remainingParentQty = 0;
          for (const item of activeItems) {
            remainingParentQty += toNumber(item.quantity, 0) - (splitQtyByItemId.get(item.id) ?? 0);
          }
          if (remainingParentQty <= 1e-9) {
            throw new SplitOrderError(
              400,
              "CANNOT_LEAVE_PARENT_EMPTY",
              "Không thể tách hết toàn bộ món khỏi đơn gốc. Đơn gốc phải còn ít nhất 1 món.",
            );
          }

          const childOrder = await tx.order.create({
            data: {
              branchId: parentOrder.branchId,
              tableId: targetTableId,
              userId: auth.userId,
              customerId: parentOrder.customerId,
              shiftId: parentOrder.shiftId,
              channel: parentOrder.channel,
              status: parentOrder.status,
              guestCount: 1,
              note: parentOrder.note,
              totalAmount: 0,
              debtAmount: 0,
              paymentStatus: PayStatus.UNPAID,
              qrApprovedAt: parentOrder.qrApprovedAt,
              qrApprovedById: parentOrder.qrApprovedById,
              splitParentOrderId: parentOrder.id,
              pricing: (parentPriceBookId
                ? { priceBookId: parentPriceBookId, splitMode: "BY_ITEMS" }
                : { splitMode: "BY_ITEMS" }) as Prisma.InputJsonValue,
            },
            select: { id: true, pricing: true },
          });

          for (const [reqItemId, reqQty] of splitQtyByItemId.entries()) {
            const existing = activeById.get(reqItemId)!;
            const existingQty = toNumber(existing.quantity, 0);
            if (Math.abs(reqQty - existingQty) <= 1e-6) {
              await tx.orderItem.update({
                where: { id: existing.id },
                data: { orderId: childOrder.id },
              });
            } else {
              const nextQty = Number((existingQty - reqQty).toFixed(3));
              await tx.orderItem.update({
                where: { id: existing.id },
                data: { quantity: nextQty },
              });

              await tx.orderItem.create({
                data: {
                  orderId: childOrder.id,
                  variantId: existing.variantId,
                  quantity: reqQty,
                  unitPrice: existing.unitPrice,
                  modifiers:
                    existing.modifiers !== null
                      ? (existing.modifiers as Prisma.InputJsonValue)
                      : Prisma.JsonNull,
                  status: existing.status,
                  note: existing.note,
                  course: existing.course,
                  holdState: existing.holdState,
                  firedAt: existing.firedAt,
                  seatLabel: existing.seatLabel,
                  isTimedService: existing.isTimedService,
                  startedAt: existing.startedAt,
                  endedAt: existing.endedAt,
                  pausedAt: existing.pausedAt,
                  pausedSeconds: existing.pausedSeconds,
                  ...(existing.itemModifiers.length > 0
                    ? {
                        itemModifiers: {
                          create: existing.itemModifiers.map((mod) => ({
                            modifierOptionId: mod.modifierOptionId,
                            nameSnapshot: mod.nameSnapshot,
                            extraPriceSnapshot: mod.extraPriceSnapshot,
                          })),
                        },
                      }
                    : {}),
                },
              });
            }
          }

          if (body.targetTableId && body.targetTableId !== parentOrder.tableId) {
            updatedTargetTable = await tx.table.update({
              where: { id: body.targetTableId },
              data: { status: TableStatus.OCCUPIED },
              select: { id: true, name: true, status: true, qrVersion: true },
            });
          }

          const [parentCalc, childCalc, parentRemainingItems, childItems] = await Promise.all([
            calculateOrderTotalsInTx(tx, parentOrder.id),
            calculateOrderTotalsInTx(tx, childOrder.id),
            tx.orderItem.findMany({
              where: { orderId: parentOrder.id, status: { not: ItemStatus.CANCELLED } },
              select: { status: true },
            }),
            tx.orderItem.findMany({
              where: { orderId: childOrder.id, status: { not: ItemStatus.CANCELLED } },
              select: { status: true },
            }),
          ]);

          const nextParentStatus = rollupOrderStatus(
            parentRemainingItems.map((i) => i.status),
            parentOrder.status,
          );
          const nextChildStatus = rollupOrderStatus(
            childItems.map((i) => i.status),
            parentOrder.status,
          );

          const [finalParent, finalChild] = await Promise.all([
            tx.order.update({
              where: { id: parentOrder.id },
              data: {
                status: nextParentStatus,
                totalAmount: parentCalc.finalGrandTotal,
                pricing: buildMergedOrderPricing(parentOrder.pricing, parentCalc.computed, {
                  orderDiscount: parentCalc.orderDiscount,
                  surcharge: parentCalc.surcharge,
                  promoCode: parentCalc.promoCode,
                  appliedPromotions: parentCalc.appliedPromotions,
                }),
                version: { increment: 1 },
              },
              include: ORDER_FULL_INCLUDE,
            }),
            tx.order.update({
              where: { id: childOrder.id },
              data: {
                status: nextChildStatus,
                totalAmount: childCalc.finalGrandTotal,
                pricing: buildMergedOrderPricing(childOrder.pricing, childCalc.computed, {
                  orderDiscount: childCalc.orderDiscount,
                  surcharge: childCalc.surcharge,
                  promoCode: childCalc.promoCode,
                  appliedPromotions: childCalc.appliedPromotions,
                }),
              },
              include: ORDER_FULL_INCLUDE,
            }),
          ]);

          await tx.auditLog.create({
            data: {
              branchId: parentOrder.branchId,
              userId: auth.userId,
              action: "order.split",
              entity: "Order",
              entityId: parentOrder.id,
              oldValue: {
                totalAmount: Number(parentOrder.totalAmount),
                version: parentOrder.version,
              },
              newValue: {
                mode: "BY_ITEMS",
                childOrderIds: [finalChild.id],
                targetTableId,
                splitItems: [...splitQtyByItemId.entries()].map(([orderItemId, quantity]) => ({
                  orderItemId,
                  quantity,
                })),
                parentTotalAmount: parentCalc.finalGrandTotal,
                childTotalAmounts: [childCalc.finalGrandTotal],
              },
            },
          });

          return {
            parentOrder: finalParent,
            childOrders: [finalChild] as FullOrderRow[],
            updatedTargetTable,
          };
        }

        // =========================================================================
        // MODE 2: EQUAL (splitCount 2..10)
        // =========================================================================
        const splitCount = body.splitCount!;
        const originalCalc = await calculateOrderTotalsInTx(tx, parentOrder.id);
        const calcActiveItems = originalCalc.order.items.filter(
          (item) => item.status !== ItemStatus.CANCELLED,
        );
        if (calcActiveItems.length === 0) {
          throw new SplitOrderError(
            400,
            "NO_ACTIVE_ITEMS",
            "Đơn hàng không có món hợp lệ để chia đều",
          );
        }

        const originalGrandTotal = originalCalc.finalGrandTotal;
        const originalSurcharge = originalCalc.surcharge;
        const childSurcharge = Math.floor(originalSurcharge / splitCount);
        const parentBaseSurcharge = originalSurcharge - childSurcharge * (splitCount - 1);

        // Compute integer VND proportional line shares preserving quantity = 1 > 0 CHECK constraint
        const lineShares = calcActiveItems.map((item, idx) => {
          const lineResult = originalCalc.computed.lines[idx];
          const allocated = originalCalc.taxInclusive
            ? (lineResult?.totalAmount ?? 0)
            : (lineResult?.netAmount ?? 0);
          const childShare = Math.floor(allocated / splitCount);
          const parentShare = allocated - childShare * (splitCount - 1);
          return {
            item,
            originalQty: toNumber(item.quantity, 0),
            childShare,
            parentShare,
          };
        });

        // Update parent items to their proportional 1/N + remainder shares (qty = 1 > 0)
        const parentItemShares: Array<{
          id: string;
          unitPrice: number;
          originalQty: number;
        }> = [];

        for (const entry of lineShares) {
          parentItemShares.push({
            id: entry.item.id,
            unitPrice: entry.parentShare,
            originalQty: entry.originalQty,
          });

          await tx.orderItem.update({
            where: { id: entry.item.id },
            data: {
              quantity: 1,
              unitPrice: entry.parentShare,
              modifiers: {
                selected: [],
                pricing: {
                  unitPrice: entry.parentShare,
                  discount: { type: "NONE" },
                },
                splitInfo: {
                  mode: "EQUAL",
                  splitIndex: 1,
                  splitCount,
                  originalQty: entry.originalQty,
                },
              } as Prisma.InputJsonValue,
            },
          });

          // Zero out snapshot extraPrice on parent's OrderItemModifiers so modifiers
          // are not double-counted on top of the already-allocated proportional unitPrice
          if (entry.item.itemModifiers.length > 0) {
            await tx.orderItemModifier.updateMany({
              where: { orderItemId: entry.item.id },
              data: { extraPriceSnapshot: 0 },
            });
          }
        }

        // Create splitCount - 1 child orders sharing splitParentOrderId & tableId
        const createdChildren: FullOrderRow[] = [];
        let childrenTotalSum = 0;

        for (let splitIndex = 2; splitIndex <= splitCount; splitIndex += 1) {
          const child = await tx.order.create({
            data: {
              branchId: parentOrder.branchId,
              tableId: parentOrder.tableId,
              userId: auth.userId,
              customerId: parentOrder.customerId,
              shiftId: parentOrder.shiftId,
              channel: parentOrder.channel,
              status: parentOrder.status,
              guestCount: 1,
              note: parentOrder.note,
              totalAmount: 0,
              debtAmount: 0,
              paymentStatus: PayStatus.UNPAID,
              qrApprovedAt: parentOrder.qrApprovedAt,
              qrApprovedById: parentOrder.qrApprovedById,
              splitParentOrderId: parentOrder.id,
              pricing: {
                ...(parentPriceBookId ? { priceBookId: parentPriceBookId } : {}),
                splitMode: "EQUAL",
                splitRatio: {
                  numerator: 1,
                  denominator: splitCount,
                  splitIndex,
                  splitCount,
                },
              } as Prisma.InputJsonValue,
              items: {
                create: lineShares.map((entry) => ({
                  variantId: entry.item.variantId,
                  quantity: 1,
                  unitPrice: entry.childShare,
                  modifiers: {
                    selected: [],
                    pricing: {
                      unitPrice: entry.childShare,
                      discount: { type: "NONE" },
                    },
                    splitInfo: {
                      mode: "EQUAL",
                      splitIndex,
                      splitCount,
                      originalQty: entry.originalQty,
                    },
                  } as Prisma.InputJsonValue,
                  status: entry.item.status,
                  note: entry.item.note,
                  course: entry.item.course,
                  holdState: entry.item.holdState,
                  firedAt: entry.item.firedAt,
                  seatLabel: entry.item.seatLabel,
                  ...(entry.item.itemModifiers.length > 0
                    ? {
                        itemModifiers: {
                          create: entry.item.itemModifiers.map((mod) => ({
                            modifierOptionId: mod.modifierOptionId,
                            nameSnapshot: mod.nameSnapshot,
                            extraPriceSnapshot: 0,
                          })),
                        },
                      }
                    : {}),
                })),
              },
            },
            select: { id: true, pricing: true },
          });

          const childCalc = await calculateOrderTotalsInTx(tx, child.id, {
            orderDiscount: { type: "NONE" },
            clearPromo: true,
            autoApplyPromotions: false,
            surcharge: childSurcharge,
          });

          const finalizedChild = await tx.order.update({
            where: { id: child.id },
            data: {
              totalAmount: childCalc.finalGrandTotal,
              pricing: buildMergedOrderPricing(child.pricing, childCalc.computed, {
                orderDiscount: { type: "NONE" },
                surcharge: childCalc.surcharge,
                promoCode: null,
                appliedPromotions: [],
              }),
            },
            include: ORDER_FULL_INCLUDE,
          });

          createdChildren.push(finalizedChild);
          childrenTotalSum += childCalc.finalGrandTotal;
        }

        // Recalculate parent and reconcile any +/- integer VND rounding drift so
        // sum(parent + all children) === originalGrandTotal EXACTLY!
        const targetParentTotal = Math.max(0, originalGrandTotal - childrenTotalSum);
        let effectiveParentSurcharge = parentBaseSurcharge;

        let parentCalc = await calculateOrderTotalsInTx(tx, parentOrder.id, {
          orderDiscount: { type: "NONE" },
          clearPromo: true,
          autoApplyPromotions: false,
          surcharge: effectiveParentSurcharge,
        });

        let diff = targetParentTotal - parentCalc.finalGrandTotal;
        if (diff < 0 && effectiveParentSurcharge > 0) {
          const absorb = Math.min(effectiveParentSurcharge, -diff);
          effectiveParentSurcharge -= absorb;
          parentCalc = await calculateOrderTotalsInTx(tx, parentOrder.id, {
            orderDiscount: { type: "NONE" },
            clearPromo: true,
            autoApplyPromotions: false,
            surcharge: effectiveParentSurcharge,
          });
          diff = targetParentTotal - parentCalc.finalGrandTotal;
        }

        let guardSteps = 0;
        while (diff < 0 && guardSteps < 10) {
          guardSteps += 1;
          let largestIdx = 0;
          for (let i = 1; i < parentItemShares.length; i += 1) {
            if (parentItemShares[i]!.unitPrice > parentItemShares[largestIdx]!.unitPrice) {
              largestIdx = i;
            }
          }
          const targetItem = parentItemShares[largestIdx];
          if (!targetItem || targetItem.unitPrice <= 0) break;

          const stepDown = Math.min(targetItem.unitPrice, Math.max(1, Math.floor(-diff / 2)));
          targetItem.unitPrice -= stepDown;

          await tx.orderItem.update({
            where: { id: targetItem.id },
            data: {
              unitPrice: targetItem.unitPrice,
              modifiers: {
                selected: [],
                pricing: {
                  unitPrice: targetItem.unitPrice,
                  discount: { type: "NONE" },
                },
                splitInfo: {
                  mode: "EQUAL",
                  splitIndex: 1,
                  splitCount,
                  originalQty: targetItem.originalQty,
                },
              } as Prisma.InputJsonValue,
            },
          });

          parentCalc = await calculateOrderTotalsInTx(tx, parentOrder.id, {
            orderDiscount: { type: "NONE" },
            clearPromo: true,
            autoApplyPromotions: false,
            surcharge: effectiveParentSurcharge,
          });
          diff = targetParentTotal - parentCalc.finalGrandTotal;
        }

        if (diff > 0) {
          effectiveParentSurcharge += diff;
          parentCalc = await calculateOrderTotalsInTx(tx, parentOrder.id, {
            orderDiscount: { type: "NONE" },
            clearPromo: true,
            autoApplyPromotions: false,
            surcharge: effectiveParentSurcharge,
          });
        }

        const parentPricingBase = {
          ...prevPricing,
          splitMode: "EQUAL",
          splitRatio: {
            numerator: 1,
            denominator: splitCount,
            splitIndex: 1,
            splitCount,
          },
        };

        const finalParent = await tx.order.update({
          where: { id: parentOrder.id },
          data: {
            totalAmount: parentCalc.finalGrandTotal,
            pricing: buildMergedOrderPricing(parentPricingBase, parentCalc.computed, {
              orderDiscount: { type: "NONE" },
              surcharge: parentCalc.surcharge,
              promoCode: null,
              appliedPromotions: [],
            }),
            version: { increment: 1 },
          },
          include: ORDER_FULL_INCLUDE,
        });

        await tx.auditLog.create({
          data: {
            branchId: parentOrder.branchId,
            userId: auth.userId,
            action: "order.split",
            entity: "Order",
            entityId: parentOrder.id,
            oldValue: {
              totalAmount: originalGrandTotal,
              version: parentOrder.version,
            },
            newValue: {
              mode: "EQUAL",
              splitCount,
              childOrderIds: createdChildren.map((c) => c.id),
              parentTotalAmount: parentCalc.finalGrandTotal,
              childTotalAmounts: createdChildren.map((c) => Number(c.totalAmount)),
              reconciledTotalSum: parentCalc.finalGrandTotal + childrenTotalSum,
            },
          },
        });

        return {
          parentOrder: finalParent,
          childOrders: createdChildren,
          updatedTargetTable,
        };
      }),
    );

    const serializedParent = serializeOrder(result.parentOrder);
    const serializedChildren = result.childOrders.map((c) => serializeOrder(c));

    emitFullOrderRealtime("order:updated", serializedParent);
    for (const child of serializedChildren) {
      emitFullOrderRealtime("order:created", child);
    }
    if (result.updatedTargetTable) {
      emitTableUpdated(serializedParent.branchId, result.updatedTargetTable);
    }

    return Response.json(
      {
        mode: body.mode,
        parentOrder: serializedParent,
        childOrders: serializedChildren,
        targetTable: result.updatedTargetTable,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof SplitOrderError) {
      return Response.json(
        {
          error: error.message,
          code: error.code,
          ...(error.details ? { details: error.details } : {}),
        },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "POST /api/pos/orders/[orderId]/split");
  }
}
