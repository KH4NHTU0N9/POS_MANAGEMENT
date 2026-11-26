import { OrderStatus, PayStatus, Prisma, TableStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getVnRangeStart, toNumber } from "@/lib/format";
import { mapPrismaError } from "@/lib/http";

export const runtime = "nodejs";

const QuerySchema = z.object({
  branchId: z.string().uuid().optional(),
});

export async function GET(request: Request) {
  try {
    let guard = await requirePermission("report.read");
    if (!guard.ok && guard.response.status === 403) {
      guard = await requirePermission("order.read");
    }
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const url = new URL(request.url);
    const parsed = QuerySchema.safeParse({
      branchId: url.searchParams.get("branchId")?.trim() || undefined,
    });
    if (!parsed.success) {
      return Response.json(
        { error: "Invalid query parameters", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const queryBranchId = parsed.data.branchId;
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

    const effectiveBranchId = auth.branchId ?? queryBranchId;
    const startOfDay = getVnRangeStart("today");
    const branchWhere = effectiveBranchId ? { branchId: effectiveBranchId } : {};

    const [ordersCount, paidRevenueAgg, activeTables, avgRows] = await Promise.all([
      prisma.order.count({
        where: {
          ...branchWhere,
          createdAt: { gte: startOfDay },
          status: { not: OrderStatus.CANCELLED },
        },
      }),
      prisma.order.aggregate({
        where: {
          ...branchWhere,
          createdAt: { gte: startOfDay },
          status: { not: OrderStatus.CANCELLED },
          paymentStatus: PayStatus.PAID,
        },
        _sum: { totalAmount: true },
      }),
      prisma.table.count({
        where: {
          ...branchWhere,
          status: TableStatus.OCCUPIED,
        },
      }),
      prisma.$queryRaw<Array<{ avg_seconds: number | string | null }>>(
        effectiveBranchId
          ? Prisma.sql`
              SELECT AVG(EXTRACT(EPOCH FROM ("updatedAt" - "createdAt"))) AS avg_seconds
              FROM "Order"
              WHERE "branchId" = ${effectiveBranchId}
                AND "createdAt" >= ${startOfDay}
                AND "status" = 'COMPLETED'::"OrderStatus"
            `
          : Prisma.sql`
              SELECT AVG(EXTRACT(EPOCH FROM ("updatedAt" - "createdAt"))) AS avg_seconds
              FROM "Order"
              WHERE "createdAt" >= ${startOfDay}
                AND "status" = 'COMPLETED'::"OrderStatus"
            `,
      ),
    ]);

    const revenueToday = toNumber(paidRevenueAgg._sum.totalAmount, 0);
    const avgSeconds = toNumber(avgRows[0]?.avg_seconds, 0);
    const avgTicketTime = avgSeconds > 0 ? Math.round(avgSeconds / 60) : 0;

    return Response.json({
      revenueToday,
      ordersCount,
      activeTables,
      avgTicketTime,
    });
  } catch (error) {
    return mapPrismaError(error, "GET /api/dashboard");
  }
}
