import { CourseHoldState, ItemStatus, OrderStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { canAsync } from "@/lib/auth/rbac";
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

export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ itemId: string }> },
) {
  try {
    let guard = await requirePermission("kds.write");
    if (!guard.ok && guard.response.status === 403) {
      guard = await requirePermission("order.write");
    }
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const { itemId } = await ctx.params;
    if (!ItemIdSchema.safeParse(itemId).success) {
      return Response.json({ error: "Invalid itemId", code: "VALIDATION_ERROR" }, { status: 400 });
    }

    const parsedBody = await parseJsonBody(request, PatchItemBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const { status: nextItemStatus, action, reason } = parsedBody.data;

    if (nextItemStatus === ItemStatus.CANCELLED) {
      return Response.json(
        {
          error: "Không thể chuyển món sang CANCELLED trực tiếp; hãy sử dụng endpoint hủy món (/void)",
          code: "USE_VOID_ENDPOINT",
        },
        { status: 400 },
      );
    }

    const isRecall = action === "RECALL";
    if (isRecall) {
      if (!(await canAsync(auth.role, "kds.write"))) {
        return Response.json(
          {
            error: "Chỉ bếp hoặc quản lý (kds.write) mới được gọi lại món (Recall)",
            code: "FORBIDDEN",
          },
          { status: 403 },
        );
      }
      if (nextItemStatus !== ItemStatus.READY && nextItemStatus !== ItemStatus.PREPARING) {
        return Response.json(
          {
            error: "Thao tác Recall chỉ hỗ trợ chuyển trạng thái về READY hoặc PREPARING",
            code: "INVALID_RECALL_STATUS",
          },
          { status: 400 },
        );
      }
    }

    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lookupItem = await tx.orderItem.findUnique({
          where: { id: itemId },
          select: {
            id: true,
            orderId: true,
            order: {
              select: { branchId: true },
            },
          },
        });

        if (!lookupItem) {
          throw new PatchItemError(404, "NOT_FOUND", "Order item not found");
        }

        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: lookupItem.order.branchId,
          })
        ) {
          throw new PatchItemError(403, "FORBIDDEN", "Forbidden");
        }

        // Lock parent Order row FOR UPDATE before reading authoritative item & order state
        await tx.$queryRaw(
          Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${lookupItem.orderId} FOR UPDATE`,
        );

        const [parentOrder, existingItem] = await Promise.all([
          tx.order.findUnique({
            where: { id: lookupItem.orderId },
            select: { id: true, branchId: true, tableId: true, status: true },
          }),
          tx.orderItem.findUnique({
            where: { id: itemId },
            include: {
              variant: { include: { product: true } },
              voidReason: { select: { code: true, label: true } },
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
          }),
        ]);

        if (!parentOrder || !existingItem) {
          throw new PatchItemError(404, "NOT_FOUND", "Order or item not found");
        }

        if (
          parentOrder.status === OrderStatus.COMPLETED ||
          parentOrder.status === OrderStatus.CANCELLED
        ) {
          throw new PatchItemError(
            409,
            "ORDER_CLOSED",
            "Đơn hàng đã hoàn tất hoặc đã hủy, không thể cập nhật món",
          );
        }

        if (existingItem.status === ItemStatus.CANCELLED) {
          throw new PatchItemError(
            409,
            "ITEM_CANCELLED",
            "Món đã bị hủy, không thể cập nhật trạng thái",
          );
        }

        if (existingItem.holdState === CourseHoldState.HELD) {
          throw new PatchItemError(
            409,
            "ITEM_HELD",
            "Món đang giữ (Hold), cần bấm Ra món (Fire) trước khi chế biến",
          );
        }

        const currentRank = FORWARD_STATUS_RANK[existingItem.status];
        const nextRank = FORWARD_STATUS_RANK[nextItemStatus];

        if (isRecall) {
          if (nextRank >= currentRank) {
            throw new PatchItemError(
              409,
              "INVALID_RECALL_TRANSITION",
              `Không thể Recall từ trạng thái ${existingItem.status} sang ${nextItemStatus}`,
            );
          }
        } else if (nextRank < currentRank) {
          throw new PatchItemError(
            409,
            "INVALID_STATUS_TRANSITION",
            `Không thể chuyển ngược trạng thái món từ ${existingItem.status} về ${nextItemStatus}. Hãy dùng thao tác Recall nếu cần gọi lại món.`,
          );
        } else if (nextRank === currentRank) {
          // Idempotent no-op for duplicate forward tap
          const currentOrder = await tx.order.findUniqueOrThrow({
            where: { id: parentOrder.id },
            include: ORDER_FULL_INCLUDE,
          });
          return { item: existingItem, order: currentOrder, changed: false };
        }

        const updatedItem = await tx.orderItem.update({
          where: { id: itemId },
          data: {
            status: nextItemStatus,
            ...(nextItemStatus === ItemStatus.SERVED
              ? { servedByUserId: auth.userId }
              : isRecall
                ? { servedByUserId: null }
                : {}),
          },
          include: {
            variant: { include: { product: true } },
            voidReason: { select: { code: true, label: true } },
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

        const activeItems = await tx.orderItem.findMany({
          where: {
            orderId: parentOrder.id,
            status: { not: ItemStatus.CANCELLED },
          },
          select: { status: true },
        });
        const statuses = activeItems.map((i) => i.status);

        const nextOrderStatus =
          statuses.length > 0 && statuses.every((s) => s === ItemStatus.SERVED)
            ? OrderStatus.SERVED
            : statuses.some(
                  (s) =>
                    s === ItemStatus.PREPARING ||
                    s === ItemStatus.READY ||
                    s === ItemStatus.SERVED,
                )
              ? OrderStatus.PREPARING
              : OrderStatus.PENDING;

        const updatedOrder = await tx.order.update({
          where: { id: parentOrder.id },
          data: {
            status: nextOrderStatus,
            version: { increment: 1 },
          },
          include: ORDER_FULL_INCLUDE,
        });

        await tx.auditLog.create({
          data: {
            branchId: parentOrder.branchId,
            userId: auth.userId,
            action: isRecall ? "kds.recall" : "UPDATE_ORDER_ITEM_STATUS",
            entity: "OrderItem",
            entityId: itemId,
            oldValue: { status: existingItem.status, orderStatus: parentOrder.status },
            newValue: {
              status: nextItemStatus,
              orderStatus: nextOrderStatus,
              ...(nextItemStatus === ItemStatus.SERVED ? { servedByUserId: auth.userId } : {}),
              ...(isRecall ? { recall: true, reason: reason ?? null, servedByUserId: null } : {}),
            },
          },
        });

        return { item: updatedItem, order: updatedOrder, changed: true };
      }),
    );

    const serializedItem = serializeOrderItem(result.item);
    const serializedOrder = serializeOrder(result.order);

    if (result.changed) {
      emitKdsItemAndOrderRealtime(serializedItem, serializedOrder);
    }

    return Response.json({ item: serializedItem, order: serializedOrder });
  } catch (error) {
    if (error instanceof PatchItemError) {
      return Response.json(
        { error: error.message, code: error.code },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "PATCH /api/order-items/[itemId]");
  }
}
