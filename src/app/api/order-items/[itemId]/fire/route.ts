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

export async function POST(
  request: Request,
  ctx: { params: Promise<{ itemId: string }> },
) {
  try {
    const guard = await requirePermission("order.write");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const { itemId } = await ctx.params;
    if (!ItemIdSchema.safeParse(itemId).success) {
      return Response.json({ error: "Invalid itemId", code: "VALIDATION_ERROR" }, { status: 400 });
    }

    const parsedBody = await parseJsonBody(request, FireItemBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const { holdState, fireCourse = false } = parsedBody.data;

    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lookupItem = await tx.orderItem.findUnique({
          where: { id: itemId },
          select: {
            id: true,
            orderId: true,
            order: { select: { branchId: true } },
          },
        });
        if (!lookupItem) {
          throw new FireItemError(404, "NOT_FOUND", "Không tìm thấy món");
        }

        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: lookupItem.order.branchId,
          })
        ) {
          throw new FireItemError(403, "FORBIDDEN", "Forbidden");
        }

        await tx.$queryRaw(
          Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${lookupItem.orderId} FOR UPDATE`,
        );

        const [order, item] = await Promise.all([
          tx.order.findUnique({
            where: { id: lookupItem.orderId },
            select: {
              id: true,
              branchId: true,
              tableId: true,
              status: true,
              paymentStatus: true,
            },
          }),
          tx.orderItem.findUnique({
            where: { id: itemId },
            select: {
              id: true,
              orderId: true,
              status: true,
              course: true,
              holdState: true,
              firedAt: true,
            },
          }),
        ]);

        if (!order || !item) {
          throw new FireItemError(404, "NOT_FOUND", "Không tìm thấy đơn hàng hoặc món");
        }

        if (
          order.status === OrderStatus.COMPLETED ||
          order.status === OrderStatus.CANCELLED ||
          order.paymentStatus === PayStatus.PAID
        ) {
          throw new FireItemError(
            409,
            "ORDER_CLOSED",
            "Đơn hàng đã thanh toán, hoàn tất hoặc đã hủy",
          );
        }

        if (item.status === ItemStatus.CANCELLED) {
          throw new FireItemError(409, "ITEM_CANCELLED", "Món đã bị hủy, không thể giữ hoặc ra món");
        }

        if (holdState === CourseHoldState.HELD && item.status !== ItemStatus.PENDING) {
          throw new FireItemError(
            409,
            "ITEM_ALREADY_IN_KITCHEN",
            "Chỉ có thể giữ món (Hold) khi món đang ở trạng thái chờ chế biến (PENDING)",
          );
        }

        const now = new Date();
        let affectedItemIds: string[];

        if (holdState === CourseHoldState.FIRED && fireCourse) {
          const targets = await tx.orderItem.findMany({
            where: {
              orderId: order.id,
              course: item.course,
              status: { not: ItemStatus.CANCELLED },
              OR: [{ id: item.id }, { holdState: CourseHoldState.HELD }],
            },
            select: { id: true },
          });
          affectedItemIds = targets.map((t) => t.id);

          await tx.orderItem.updateMany({
            where: { id: { in: affectedItemIds } },
            data: {
              holdState: CourseHoldState.FIRED,
              firedAt: now,
            },
          });
        } else {
          affectedItemIds = [item.id];
          await tx.orderItem.update({
            where: { id: item.id },
            data: {
              holdState,
              firedAt: holdState === CourseHoldState.FIRED ? now : null,
            },
          });
        }

        const updatedOrder = await tx.order.update({
          where: { id: order.id },
          data: { version: { increment: 1 } },
          include: ORDER_FULL_INCLUDE,
        });

        await tx.auditLog.create({
          data: {
            branchId: order.branchId,
            userId: auth.userId,
            action: "order_item.fire",
            entity: "OrderItem",
            entityId: item.id,
            oldValue: {
              holdState: item.holdState,
              firedAt: item.firedAt ? item.firedAt.toISOString() : null,
            },
            newValue: {
              orderId: order.id,
              holdState,
              fireCourse,
              course: item.course,
              affectedItemIds,
              firedAt: holdState === CourseHoldState.FIRED ? now.toISOString() : null,
            },
          },
        });

        return { order: updatedOrder, affectedItemIds };
      }),
    );

    const serializedOrder = serializeOrder(result.order);
    emitFullOrderRealtime(serializedOrder);

    return Response.json({
      order: serializedOrder,
      affectedItemIds: result.affectedItemIds,
    });
  } catch (error) {
    if (error instanceof FireItemError) {
      return Response.json(
        { error: error.message, code: error.code },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "POST /api/order-items/[itemId]/fire");
  }
}
