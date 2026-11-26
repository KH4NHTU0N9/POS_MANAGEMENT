import { OrderStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { mapPrismaError } from "@/lib/http";
import { requirePosPermission } from "@/lib/pos/auth";
import { posError, posSuccess } from "@/lib/pos/http";
import { ORDER_FULL_INCLUDE, serializeOrder } from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const QuerySchema = z.object({
  tableId: z.string().uuid(),
});

export async function GET(request: Request) {
  try {
    const authResult = await requirePosPermission("order.read");
    if (!authResult.ok) return authResult.response;
    const auth = authResult.auth;

    const url = new URL(request.url);
    const parsed = QuerySchema.safeParse({
      tableId: url.searchParams.get("tableId")?.trim(),
    });
    if (!parsed.success) {
      return posError("VALIDATION_ERROR", "tableId is required", 400, parsed.error.flatten());
    }

    const activeOrders = await prisma.order.findMany({
      where: {
        branchId: auth.branchId,
        tableId: parsed.data.tableId,
        status: { in: [OrderStatus.PENDING, OrderStatus.PREPARING, OrderStatus.SERVED] },
      },
      include: ORDER_FULL_INCLUDE,
      orderBy: { createdAt: "desc" },
      take: 50,
    });

    const serialized = activeOrders.map((order) => serializeOrder(order));
    return posSuccess({
      order: serialized[0] ?? null,
      orders: serialized,
    });
  } catch (error) {
    return mapPrismaError(error, "GET /api/pos/orders/active");
  }
}
