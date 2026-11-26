import {
  ItemStatus,
  OrderStatus,
  OverrideAction,
  PayStatus,
  Prisma,
  TableStatus,
  TransactionType,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { consumeOverrideApproval, OverrideError } from "@/lib/auth/override";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { can } from "@/lib/auth/rbac";
import { withSerializableRetry } from "@/lib/db-retry";
import {
  ensureAndLockInventoryBalances,
  getFlattenedBOM,
} from "@/lib/enterprise/inventory";
import { toNumber } from "@/lib/format";
import { mapPrismaError } from "@/lib/http";
import { emitBranchEvent, emitTableEvent } from "@/lib/realtime";
import {
  authenticateStaffOrQr,
  emitOrderRealtime,
  ORDER_FULL_INCLUDE,
  restoreOrderInventoryAll,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const OrderIdSchema = z.string().uuid();

const PatchOrderSchema = z
  .object({
    status: z.nativeEnum(OrderStatus).optional(),
    note: z.string().trim().max(500).nullable().optional(),
    expectedVersion: z.number().int().min(0).optional(),
    overrideToken: z.string().trim().min(1).optional(),
    reason: z.string().trim().max(300).optional(),
  })
  .strict()
  .refine((data) => data.status !== undefined || data.note !== undefined, {
    message: "At least one updatable field is required",
  });

class PatchOrderError extends Error {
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
    this.name = "PatchOrderError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type OrderItemForRestore = {
  id: string;
  status: ItemStatus;
  variantId: string;
  quantity: number;
  modifiers: unknown;
  itemModifiers: Array<{ modifierOptionId: string | null }>;
};

function roundQty(value: number): number {
  const rounded = Number(value.toFixed(4));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function roundMoney(value: number): number {
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function extractModifierSelectionsForRestore(
  item: OrderItemForRestore,
): Array<{ modifierOptionId: string; qty: number }> {
  const fromJson: Array<{ modifierOptionId: string; qty: number }> = [];
  const rawList: unknown[] = Array.isArray(item.modifiers)
    ? item.modifiers
    : item.modifiers &&
        typeof item.modifiers === "object" &&
        "selected" in item.modifiers &&
        Array.isArray((item.modifiers as { selected?: unknown }).selected)
      ? (item.modifiers as { selected: unknown[] }).selected
      : [];

  for (const entry of rawList) {
    if (typeof entry === "string" && entry.length > 0) {
      fromJson.push({ modifierOptionId: entry, qty: 1 });
    } else if (entry && typeof entry === "object" && "modifierOptionId" in entry) {
      const id = (entry as { modifierOptionId?: unknown }).modifierOptionId;
      const qtyRaw = (entry as { qty?: unknown }).qty;
      const qty =
        typeof qtyRaw === "number" && Number.isFinite(qtyRaw) && qtyRaw > 0
          ? Math.floor(qtyRaw)
          : 1;
      if (typeof id === "string" && id.length > 0) {
        fromJson.push({ modifierOptionId: id, qty });
      }
    }
  }

  if (fromJson.length > 0) {
    return fromJson;
  }

  const fromRelation: Array<{ modifierOptionId: string; qty: number }> = [];
  for (const mod of item.itemModifiers) {
    if (mod.modifierOptionId) {
      fromRelation.push({ modifierOptionId: mod.modifierOptionId, qty: 1 });
    }
  }
  return fromRelation;
}

/**
 * Restores inventory ONLY for currently non-CANCELLED order items.
 * - When no item was previously cancelled, delegates to `restoreOrderInventoryAll`
 *   so exact SALE transaction documentIds and costs are reversed idempotently.
 * - When some items were previously voided/cancelled, computes exact BOM + modifier
 *   materials for the remaining non-CANCELLED items, capped by remaining un-restored
 *   SALE quantities for this order, avoiding double-restoring or restoring wasted items.
 */
async function restoreNonCancelledOrderItemsInventory(
  tx: Prisma.TransactionClient,
  params: {
    branchId: string;
    orderId: string;
    items: OrderItemForRestore[];
    userId?: string;
  },
) {
  const activeItems = params.items.filter((item) => item.status !== ItemStatus.CANCELLED);
  if (activeItems.length === 0) {
    return;
  }

  const hasPreviouslyCancelled = params.items.some((item) => item.status === ItemStatus.CANCELLED);
  if (!hasPreviouslyCancelled) {
    await restoreOrderInventoryAll(tx, {
      branchId: params.branchId,
      orderId: params.orderId,
      userId: params.userId,
    });
    return;
  }

  const restoreDocId = `RESTORE:${params.orderId}:active`;
  const alreadyRestoredActive = await tx.inventoryTransaction.findFirst({
    where: {
      branchId: params.branchId,
      type: TransactionType.ADJUSTMENT,
      documentId: restoreDocId,
    },
    select: { id: true },
  });
  if (alreadyRestoredActive) {
    return;
  }

  const saleTxns = await tx.inventoryTransaction.findMany({
    where: {
      branchId: params.branchId,
      type: TransactionType.SALE,
      OR: [
        { documentId: params.orderId },
        { documentId: { startsWith: `${params.orderId}:` } },
      ],
    },
    select: {
      materialId: true,
      quantity: true,
      cost: true,
    },
  });
  if (saleTxns.length === 0) {
    return;
  }

  const existingRestores = await tx.inventoryTransaction.findMany({
    where: {
      branchId: params.branchId,
      type: TransactionType.ADJUSTMENT,
      OR: [
        { documentId: `RESTORE:${params.orderId}` },
        { documentId: { startsWith: `RESTORE:${params.orderId}:` } },
      ],
    },
    select: {
      materialId: true,
      quantity: true,
    },
  });

  const soldByMaterial = new Map<string, { qty: number; costSum: number; costQty: number }>();
  for (const txn of saleTxns) {
    const qty = Math.abs(toNumber(txn.quantity, 0));
    if (qty <= 0) continue;
    const entry = soldByMaterial.get(txn.materialId) ?? { qty: 0, costSum: 0, costQty: 0 };
    entry.qty = roundQty(entry.qty + qty);
    if (txn.cost !== null && txn.cost !== undefined) {
      entry.costSum += qty * toNumber(txn.cost, 0);
      entry.costQty = roundQty(entry.costQty + qty);
    }
    soldByMaterial.set(txn.materialId, entry);
  }

  const alreadyRestoredByMaterial = new Map<string, number>();
  for (const txn of existingRestores) {
    const qty = Math.max(0, toNumber(txn.quantity, 0));
    if (qty <= 0) continue;
    alreadyRestoredByMaterial.set(
      txn.materialId,
      roundQty((alreadyRestoredByMaterial.get(txn.materialId) ?? 0) + qty),
    );
  }

  const activeNeededByMaterial = new Map<string, number>();
  const modifierMultById = new Map<string, number>();

  for (const item of activeItems) {
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue;
    const bomItems = await getFlattenedBOM(tx, item.variantId, item.quantity);
    for (const b of bomItems) {
      activeNeededByMaterial.set(
        b.materialId,
        roundQty((activeNeededByMaterial.get(b.materialId) ?? 0) + b.totalQuantity),
      );
    }

    const modSelections = extractModifierSelectionsForRestore(item);
    for (const sel of modSelections) {
      modifierMultById.set(
        sel.modifierOptionId,
        (modifierMultById.get(sel.modifierOptionId) ?? 0) + sel.qty * item.quantity,
      );
    }
  }

  const modIds = [...modifierMultById.keys()];
  if (modIds.length > 0) {
    const modOpts = await tx.modifierOption.findMany({
      where: { id: { in: modIds } },
      select: { id: true, materialId: true, materialAmount: true },
    });
    for (const opt of modOpts) {
      if (!opt.materialId) continue;
      const amt = toNumber(opt.materialAmount, 0);
      const mult = modifierMultById.get(opt.id) ?? 0;
      if (amt > 0 && mult > 0) {
        activeNeededByMaterial.set(
          opt.materialId,
          roundQty((activeNeededByMaterial.get(opt.materialId) ?? 0) + amt * mult),
        );
      }
    }
  }

  const restorePlan = new Map<string, { qty: number; avgCost: number | null }>();
  for (const [materialId, neededQty] of activeNeededByMaterial.entries()) {
    const sold = soldByMaterial.get(materialId);
    if (!sold) continue;
    const alreadyRestored = alreadyRestoredByMaterial.get(materialId) ?? 0;
    const maxRestorable = Math.max(0, roundQty(sold.qty - alreadyRestored));
    const restoreQty = roundQty(Math.min(neededQty, maxRestorable));
    if (restoreQty <= 0) continue;
    const avgCost = sold.costQty > 0 ? roundMoney(sold.costSum / sold.costQty) : null;
    restorePlan.set(materialId, { qty: restoreQty, avgCost });
  }

  const sortedMaterialIds = [...restorePlan.keys()].sort();
  if (sortedMaterialIds.length === 0) {
    return;
  }

  await ensureAndLockInventoryBalances(tx, params.branchId, sortedMaterialIds);

  for (const materialId of sortedMaterialIds) {
    const plan = restorePlan.get(materialId)!;
    await tx.inventoryBalance.upsert({
      where: { branchId_materialId: { branchId: params.branchId, materialId } },
      update: { quantity: { increment: plan.qty } },
      create: { branchId: params.branchId, materialId, quantity: plan.qty },
    });

    const batches = await tx.$queryRaw<
      Array<{ id: string; initialQty: unknown; remainingQty: unknown }>
    >(
      Prisma.sql`
        SELECT "id", "initialQty", "remainingQty"
        FROM "StockBatch"
        WHERE "branchId" = ${params.branchId}
          AND "materialId" = ${materialId}
          AND "remainingQty" < "initialQty"
        ORDER BY "expiryDate" DESC NULLS FIRST, "receivedDate" DESC, "id" DESC
        FOR UPDATE
      `,
    );

    let remainingToRestore = plan.qty;
    for (const batch of batches) {
      if (remainingToRestore <= 0) break;
      const initialQty = toNumber(batch.initialQty, 0);
      const currentRemaining = toNumber(batch.remainingQty, 0);
      const capacity = Math.max(0, roundQty(initialQty - currentRemaining));
      if (capacity <= 0) continue;

      const addBack = roundQty(Math.min(capacity, remainingToRestore));
      await tx.stockBatch.update({
        where: { id: batch.id },
        data: { remainingQty: roundQty(currentRemaining + addBack) },
      });
      remainingToRestore = Math.max(0, roundQty(remainingToRestore - addBack));
    }

    await tx.inventoryTransaction.create({
      data: {
        branchId: params.branchId,
        materialId,
        type: TransactionType.ADJUSTMENT,
        quantity: plan.qty,
        documentId: restoreDocId,
        cost: plan.avgCost,
        userId: params.userId,
      },
    });
  }
}

async function releaseTableIfEmptyInTx(
  tx: Prisma.TransactionClient,
  tableId: string | null | undefined,
  excludeOrderId: string,
) {
  if (!tableId) return null;

  const remainingActive = await tx.order.count({
    where: {
      tableId,
      id: { not: excludeOrderId },
      status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
      paymentStatus: { not: PayStatus.PAID },
    },
  });

  if (remainingActive > 0) {
    return null;
  }

  return tx.table.update({
    where: { id: tableId },
    data: {
      status: TableStatus.AVAILABLE,
      qrVersion: { increment: 1 },
    },
    select: {
      id: true,
      branchId: true,
      name: true,
      group: true,
      capacity: true,
      status: true,
      qrVersion: true,
    },
  });
}

export async function GET(
  request: Request,
  ctx: { params: Promise<{ orderId: string }> },
) {
  try {
    const authRes = await authenticateStaffOrQr(request, "order.read");
    if (!authRes.ok) return authRes.response;

    const { orderId } = await ctx.params;
    if (!OrderIdSchema.safeParse(orderId).success) {
      return Response.json({ error: "Invalid orderId" }, { status: 400 });
    }

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: ORDER_FULL_INCLUDE,
    });
    if (!order) {
      return Response.json({ error: "Not found" }, { status: 404 });
    }

    if (authRes.kind === "qr") {
      if (order.branchId !== authRes.qr.branchId || order.tableId !== authRes.qr.tableId) {
        return Response.json({ error: "Forbidden" }, { status: 403 });
      }
    } else {
      if (
        !isBranchScopeAllowed({
          role: authRes.auth.role,
          userBranchId: authRes.auth.branchId,
          requestedBranchId: order.branchId,
        })
      ) {
        return Response.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    return Response.json({ order: serializeOrder(order) });
  } catch (error) {
    return mapPrismaError(error, "GET /api/orders/[orderId]");
  }
}

export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ orderId: string }> },
) {
  try {
    const guard = await requirePermission("order.write");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const { orderId } = await ctx.params;
    if (!OrderIdSchema.safeParse(orderId).success) {
      return Response.json({ error: "Invalid orderId" }, { status: 400 });
    }

    let rawJson: unknown;
    try {
      rawJson = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    if (rawJson && typeof rawJson === "object" && !Array.isArray(rawJson)) {
      if (
        Object.prototype.hasOwnProperty.call(rawJson, "paymentStatus") ||
        Object.prototype.hasOwnProperty.call(rawJson, "paymentMethod")
      ) {
        return Response.json(
          {
            error:
              "Không thể cập nhật trạng thái thanh toán qua endpoint này; vui lòng dùng /checkout hoặc /refund",
            code: "PAYMENT_UPDATE_FORBIDDEN",
          },
          { status: 400 },
        );
      }
    }

    const parsedBody = PatchOrderSchema.safeParse(rawJson);
    if (!parsedBody.success) {
      return Response.json(
        {
          error: "Invalid payload",
          details: parsedBody.error.flatten(),
        },
        { status: 400 },
      );
    }
    const body = parsedBody.data;
    const ipAddress = getClientIp(request);

    const txResult = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
        );
        if (lockedRows.length === 0) {
          throw new PatchOrderError(404, "NOT_FOUND", "Order not found");
        }

        const existing = await tx.order.findUnique({
          where: { id: orderId },
          select: {
            id: true,
            branchId: true,
            tableId: true,
            customerId: true,
            status: true,
            paymentStatus: true,
            paymentMethod: true,
            debtAmount: true,
            note: true,
            version: true,
            items: {
              select: {
                id: true,
                status: true,
                variantId: true,
                quantity: true,
                modifiers: true,
                itemModifiers: {
                  select: {
                    modifierOptionId: true,
                  },
                },
              },
            },
          },
        });
        if (!existing) {
          throw new PatchOrderError(404, "NOT_FOUND", "Order not found");
        }

        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: existing.branchId,
          })
        ) {
          throw new PatchOrderError(403, "FORBIDDEN", "Forbidden");
        }

        if (existing.status === OrderStatus.CANCELLED) {
          throw new PatchOrderError(
            409,
            "ORDER_ALREADY_CANCELLED",
            "Đơn hàng đã hủy không thể chỉnh sửa",
          );
        }

        if (body.expectedVersion !== undefined && existing.version !== body.expectedVersion) {
          throw new PatchOrderError(
            409,
            "ORDER_VERSION_CONFLICT",
            "Đơn hàng đã thay đổi, vui lòng tải lại trước khi cập nhật",
            {
              currentVersion: existing.version,
              expectedVersion: body.expectedVersion,
            },
          );
        }

        const isCancelling = body.status === OrderStatus.CANCELLED;
        let approvedByUserId: string | null = null;
        let overrideApprovalId: string | null = null;

        if (isCancelling) {
          if (
            existing.paymentStatus === PayStatus.PAID ||
            existing.paymentStatus === PayStatus.PARTIAL
          ) {
            throw new PatchOrderError(
              409,
              "USE_REFUND_ENDPOINT",
              "Không thể hủy đơn đã thanh toán; vui lòng dùng chức năng Hoàn tiền",
            );
          }

          const hasKitchenSentItems = existing.items.some(
            (item) =>
              item.status === ItemStatus.PREPARING ||
              item.status === ItemStatus.READY ||
              item.status === ItemStatus.SERVED,
          );

          if (hasKitchenSentItems) {
            if (body.overrideToken) {
              const consumed = await consumeOverrideApproval(tx, {
                overrideToken: body.overrideToken,
                branchId: existing.branchId,
                action: OverrideAction.CANCEL_ORDER,
                resourceType: "Order",
                resourceId: existing.id,
              });
              approvedByUserId = consumed.approvedByUserId;
              overrideApprovalId = consumed.id;
            } else if (can(auth.role, "override.approve")) {
              approvedByUserId = auth.userId;
            } else {
              throw new PatchOrderError(
                403,
                "OVERRIDE_REQUIRED",
                "Cần mã PIN quản lý để hủy đơn đã gửi bếp",
                { action: OverrideAction.CANCEL_ORDER },
              );
            }
          }
        }

        const updateData: Prisma.OrderUpdateInput = {
          version: { increment: 1 },
        };
        if (body.status !== undefined) updateData.status = body.status;
        if (body.note !== undefined) updateData.note = body.note;
        if (isCancelling) updateData.debtAmount = 0;

        let releasedTable: {
          id: string;
          branchId: string;
          name: string;
          group: string;
          capacity: number;
          status: TableStatus;
          qrVersion: number;
        } | null = null;

        if (isCancelling) {
          const existingDebt = Math.max(0, Math.round(toNumber(existing.debtAmount, 0)));
          if (existing.customerId && existingDebt > 0) {
            await tx.$queryRaw(
              Prisma.sql`SELECT "id" FROM "Customer" WHERE "id" = ${existing.customerId} FOR UPDATE`,
            );
            const customer = await tx.customer.findUnique({
              where: { id: existing.customerId },
              select: { id: true, debt: true },
            });
            if (customer) {
              const currentDebt = Math.max(0, Math.round(toNumber(customer.debt, 0)));
              await tx.customer.update({
                where: { id: customer.id },
                data: { debt: Math.max(0, currentDebt - existingDebt) },
              });
            }
          }

          await restoreNonCancelledOrderItemsInventory(tx, {
            branchId: existing.branchId,
            orderId: existing.id,
            items: existing.items,
            userId: auth.userId,
          });

          const activeItemIds = existing.items
            .filter((item) => item.status !== ItemStatus.CANCELLED)
            .map((item) => item.id);

          if (activeItemIds.length > 0) {
            await tx.orderItem.updateMany({
              where: {
                id: { in: activeItemIds },
                status: { not: ItemStatus.CANCELLED },
              },
              data: {
                status: ItemStatus.CANCELLED,
                voidedByUserId: auth.userId,
                voidedAt: new Date(),
              },
            });
          }
        }

        await tx.order.update({
          where: { id: orderId },
          data: updateData,
        });

        const nextStatus = body.status ?? existing.status;
        if (
          isCancelling ||
          (nextStatus === OrderStatus.COMPLETED && existing.paymentStatus === PayStatus.PAID)
        ) {
          releasedTable = await releaseTableIfEmptyInTx(tx, existing.tableId, existing.id);
        }

        const updated = await tx.order.findUniqueOrThrow({
          where: { id: orderId },
          include: ORDER_FULL_INCLUDE,
        });

        await tx.auditLog.create({
          data: {
            branchId: existing.branchId,
            userId: auth.userId,
            action: isCancelling ? "CANCEL_ORDER" : "UPDATE_ORDER",
            entity: "Order",
            entityId: existing.id,
            oldValue: {
              status: existing.status,
              paymentStatus: existing.paymentStatus,
              paymentMethod: existing.paymentMethod,
              note: existing.note,
              version: existing.version,
            },
            newValue: {
              status: updated.status,
              paymentStatus: updated.paymentStatus,
              paymentMethod: updated.paymentMethod,
              note: updated.note,
              version: updated.version,
              reason: body.reason ?? null,
              approvedByUserId,
              overrideApprovalId,
              releasedTableId: releasedTable?.id ?? null,
            },
            ipAddress,
          },
        });

        return { order: updated, releasedTable };
      }),
    );

    const serialized = serializeOrder(txResult.order);
    emitOrderRealtime("order:updated", serialized);
    if (txResult.releasedTable) {
      emitBranchEvent(txResult.releasedTable.branchId, "table:updated", txResult.releasedTable);
      emitTableEvent(txResult.releasedTable.id, "table:updated", txResult.releasedTable);
    }

    return Response.json({ order: serialized });
  } catch (error) {
    if (error instanceof OverrideError) {
      return Response.json(
        { error: error.message, code: error.code },
        { status: error.status },
      );
    }
    if (error instanceof PatchOrderError) {
      return Response.json(
        {
          error: error.message,
          code: error.code,
          ...(error.details ?? {}),
        },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "PATCH /api/orders/[orderId]");
  }
}
