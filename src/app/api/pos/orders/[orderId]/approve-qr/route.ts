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

    let bodyData: z.infer<typeof ApproveQrBodySchema> = { action: "APPROVE" };
    const rawText = (await request.text()).trim();
    if (rawText.length > 0) {
      let json: unknown;
      try {
        json = JSON.parse(rawText);
      } catch {
        return Response.json(
          { error: "Invalid JSON payload", code: "VALIDATION_ERROR" },
          { status: 400 },
        );
      }
      const parsed = ApproveQrBodySchema.safeParse(json);
      if (!parsed.success) {
        return Response.json(
          {
            error: "Invalid payload",
            code: "VALIDATION_ERROR",
            details: parsed.error.flatten(),
          },
          { status: 400 },
        );
      }
      bodyData = parsed.data;
    }

    const txResult = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        // Pre-read tableId so deterministic lock order (Table -> Order -> InventoryBalance) is upheld
        const preOrder = await tx.order.findUnique({
          where: { id: orderId },
          select: { id: true, branchId: true, tableId: true },
        });
        if (!preOrder) {
          throw new ApproveQrError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }

        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: preOrder.branchId,
          })
        ) {
          throw new ApproveQrError(403, "FORBIDDEN", "Forbidden");
        }

        if (preOrder.tableId) {
          await tx.$queryRaw(
            Prisma.sql`SELECT "id" FROM "Table" WHERE "id" = ${preOrder.tableId} FOR UPDATE`,
          );
        }

        const lockedRows = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
        );
        if (lockedRows.length === 0) {
          throw new ApproveQrError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }

        const order = await tx.order.findUnique({
          where: { id: orderId },
          include: {
            items: {
              orderBy: { createdAt: "asc" },
              select: {
                id: true,
                variantId: true,
                quantity: true,
                status: true,
                modifiers: true,
              },
            },
          },
        });
        if (!order) {
          throw new ApproveQrError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }

        if (
          order.status === OrderStatus.CANCELLED ||
          order.status === OrderStatus.COMPLETED
        ) {
          throw new ApproveQrError(
            409,
            "ORDER_ALREADY_CLOSED",
            "Đơn hàng đã đóng hoặc đã bị hủy",
          );
        }

        if (order.qrApprovedAt !== null) {
          throw new ApproveQrError(
            409,
            "ORDER_ALREADY_APPROVED",
            "Đơn hàng QR này đã được xác nhận trước đó",
          );
        }

        if (bodyData.action === "REJECT") {
          const rejectReason = bodyData.reason?.trim() || null;
          const nextNote = rejectReason
            ? order.note
              ? `${order.note} | [Từ chối QR: ${rejectReason}]`
              : `[Từ chối QR: ${rejectReason}]`
            : order.note;

          // Safely restore any inventory if an earlier round of this order had been deducted
          await restoreOrderInventoryAll(tx, {
            branchId: order.branchId,
            orderId: order.id,
            userId: auth.userId,
          });

          const rejectedOrder = await tx.order.update({
            where: { id: order.id },
            data: {
              status: OrderStatus.CANCELLED,
              note: nextNote,
              version: { increment: 1 },
            },
            include: ORDER_FULL_INCLUDE,
          });

          let freedTable: {
            id: string;
            name: string;
            status: TableStatus;
            qrVersion: number;
          } | null = null;

          if (order.tableId) {
            const wasFreed = await freeTableIfSafe(tx, order.tableId, order.id);
            if (wasFreed) {
              freedTable = await tx.table.findUnique({
                where: { id: order.tableId },
                select: { id: true, name: true, status: true, qrVersion: true },
              });
            }
          }

          await tx.auditLog.create({
            data: {
              branchId: order.branchId,
              userId: auth.userId,
              action: "order.qr_reject",
              entity: "Order",
              entityId: order.id,
              oldValue: { status: order.status, qrApprovedAt: null },
              newValue: {
                status: OrderStatus.CANCELLED,
                reason: rejectReason,
                tableFreed: Boolean(freedTable),
              },
            },
          });

          return {
            action: "REJECT" as const,
            order: rejectedOrder,
            freedTable,
          };
        }

        // APPROVE flow: deduct inventory atomically for all non-CANCELLED items
        const activeItems = order.items.filter((item) => item.status !== ItemStatus.CANCELLED);
        const allowNegative = await getAllowNegativeStock(tx, order.branchId);

        if (activeItems.length > 0) {
          const allMaterialIds = new Set<string>();
          const allModifierIds = new Set<string>();
          const preparedDeductions = activeItems.map((item) => ({
            id: item.id,
            variantId: item.variantId,
            quantity: toNumber(item.quantity, 0),
            modifierOptionIds: extractSelectedModifiers(item.modifiers),
          }));

          for (const item of preparedDeductions) {
            const bom = await getFlattenedBOM(tx, item.variantId, item.quantity);
            for (const entry of bom) {
              if (entry.totalQuantity > 0) allMaterialIds.add(entry.materialId);
            }
            for (const sel of item.modifierOptionIds) {
              allModifierIds.add(sel.modifierOptionId);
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
            await ensureAndLockInventoryBalances(tx, order.branchId, [...allMaterialIds]);
          }

          for (const item of preparedDeductions) {
            await deductInventory(tx, {
              branchId: order.branchId,
              orderId: `${order.id}:item:${item.id}`,
              items: [
                {
                  variantId: item.variantId,
                  quantity: item.quantity,
                  modifierOptionIds: item.modifierOptionIds,
                },
              ],
              userId: auth.userId,
              allowNegative,
            });
          }
        }

        const {
          computed,
          orderDiscount,
          surcharge,
          promoCode,
          appliedPromotions,
          finalGrandTotal,
        } = await calculateOrderTotalsInTx(tx, order.id);

        const approvedAt = new Date();
        const approvedOrder = await tx.order.update({
          where: { id: order.id },
          data: {
            qrApprovedAt: approvedAt,
            qrApprovedById: auth.userId,
            totalAmount: finalGrandTotal,
            pricing: buildMergedOrderPricing(order.pricing, computed, {
              orderDiscount,
              surcharge,
              promoCode,
              appliedPromotions,
            }),
            version: { increment: 1 },
          },
          include: ORDER_FULL_INCLUDE,
        });

        await tx.auditLog.create({
          data: {
            branchId: order.branchId,
            userId: auth.userId,
            action: "order.qr_approve",
            entity: "Order",
            entityId: order.id,
            oldValue: { qrApprovedAt: null },
            newValue: {
              qrApprovedAt: approvedAt.toISOString(),
              qrApprovedById: auth.userId,
              activeItemCount: activeItems.length,
              totalAmount: finalGrandTotal,
            },
          },
        });

        return {
          action: "APPROVE" as const,
          order: approvedOrder,
          freedTable: null,
        };
      }),
    );

    const serialized = serializeOrder(txResult.order);
    emitFullOrderRealtime("order:updated", serialized);
    if (txResult.freedTable) {
      emitTableUpdatedRealtime(serialized.branchId, txResult.freedTable);
    }

    return Response.json({
      action: txResult.action,
      order: serialized,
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
    if (error instanceof ApproveQrError) {
      return Response.json(
        {
          error: error.message,
          code: error.code,
          ...(error.details ? { details: error.details } : {}),
        },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "POST /api/pos/orders/[orderId]/approve-qr");
  }
}
