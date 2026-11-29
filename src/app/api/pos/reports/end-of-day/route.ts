import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSessionCookie } from "@/lib/auth/cookies";
import { canWithMatrix, resolveRolePermissionsMatrix } from "@/lib/auth/rbac";
import { AuthError, requireAuth, type AuthContext } from "@/lib/auth/session";
import { getVnDateKey, toNumber } from "@/lib/format";
import { handleAdminApiError, resolveScopedBranchId } from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function roundQty(value: unknown): number {
  const rounded = Number(toNumber(value, 0).toFixed(3));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function parseVnDateParam(raw: string | null): string | null {
  if (!raw || raw.trim().length === 0) {
    return getVnDateKey(new Date());
  }
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return null;
  }
  const [yearStr, monthStr, dayStr] = trimmed.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(probe.getTime()) ||
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return trimmed;
}

async function authenticatePosOrAdmin(): Promise<
  { ok: true; auth: AuthContext } | { ok: false; response: Response }
> {
  const token = await getSessionCookie();
  if (!token) {
    return {
      ok: false,
      response: Response.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  try {
    const auth = await requireAuth(token);
    return { ok: true, auth };
  } catch (error) {
    if (error instanceof AuthError) {
      return {
        ok: false,
        response: Response.json({ error: "Unauthorized" }, { status: 401 }),
      };
    }
    console.error("[pos.reports.end-of-day] Unexpected auth error:", error);
    return {
      ok: false,
      response: Response.json({ error: "Internal server error" }, { status: 500 }),
    };
  }
}

type EodOrderRow = {
  totalOrders: number;
  paidOrders: number;
  partialOrders: number;
  cancelledOrders: number;
  revenue: number;
  discounts: number;
  pointsDiscount: number;
  taxTotal: number;
};

type RefundTotalRow = {
  refunds: number;
};

type CashflowCategoryRow = {
  type: string;
  category: string;
  count: number;
  amount: number;
};

type EodProductRow = {
  productId: string;
  name: string;
  unit: string;
  qty: number;
  amount: number;
  totalQtySold: number;
  totalRevenue: number;
};

type ChannelMixRow = {
  channel: string;
  orders: number;
  revenue: number;
};

type TopTableRow = {
  tableName: string;
  orders: number;
  revenue: number;
};

type PaymentMixRow = {
  method: string;
  count: number;
  amount: number;
};

export async function GET(request: Request) {
  const authResult = await authenticatePosOrAdmin();
  if (!authResult.ok) return authResult.response;
  const auth = authResult.auth;

  const rbacMatrix = await resolveRolePermissionsMatrix();
  if (!canWithMatrix(auth.role, "report.read", rbacMatrix) && !canWithMatrix(auth.role, "shift.manage", rbacMatrix)) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;
    const branchId = branchScope.branchId;

    const date = parseVnDateParam(url.searchParams.get("date"));
    if (!date) {
      return Response.json(
        { error: "Ngày không hợp lệ (định dạng yêu cầu YYYY-MM-DD)" },
        { status: 400 },
      );
    }

    const dayStart = new Date(`${date}T00:00:00.000+07:00`);
    const dayEnd = new Date(dayStart.getTime() + MS_PER_DAY);

    const [
      branch,
      orderRows,
      refundRows,
      cashflowRows,
      productRows,
      channelMixRows,
      topTableRows,
      paymentMixRows,
    ] = await Promise.all([
      prisma.branch.findUnique({
        where: { id: branchId },
        select: { id: true, name: true },
      }),

      prisma.$queryRaw<EodOrderRow[]>(Prisma.sql`
        SELECT
          COUNT(*) FILTER (WHERE o."status" <> 'CANCELLED'::"OrderStatus")::int AS "totalOrders",
          COUNT(*) FILTER (
            WHERE o."status" <> 'CANCELLED'::"OrderStatus"
              AND o."paymentStatus" = 'PAID'::"PayStatus"
          )::int AS "paidOrders",
          COUNT(*) FILTER (
            WHERE o."status" <> 'CANCELLED'::"OrderStatus"
              AND o."paymentStatus" = 'PARTIAL'::"PayStatus"
          )::int AS "partialOrders",
          COUNT(*) FILTER (WHERE o."status" = 'CANCELLED'::"OrderStatus")::int AS "cancelledOrders",
          COALESCE(SUM(
            CASE
              WHEN o."status" <> 'CANCELLED'::"OrderStatus" AND o."paymentStatus" = 'PAID'::"PayStatus"
                THEN o."totalAmount"
              WHEN o."status" <> 'CANCELLED'::"OrderStatus" AND o."paymentStatus" = 'PARTIAL'::"PayStatus"
                THEN GREATEST(o."totalAmount" - o."debtAmount", 0)
              ELSE 0
            END
          ), 0)::double precision AS "revenue",
          COALESCE(SUM(
            CASE
              WHEN o."status" <> 'CANCELLED'::"OrderStatus"
                AND o."paymentStatus" IN ('PAID'::"PayStatus", 'PARTIAL'::"PayStatus")
                THEN CASE
                  WHEN jsonb_typeof(o."pricing"->'totalDiscount') = 'number'
                    THEN (o."pricing"->>'totalDiscount')::double precision
                  WHEN (o."pricing"->>'totalDiscount') ~ '^-?[0-9]+([.][0-9]+)?$'
                    THEN (o."pricing"->>'totalDiscount')::double precision
                  ELSE 0
                END
              ELSE 0
            END
          ), 0)::double precision AS "discounts",
          COALESCE(SUM(
            CASE
              WHEN o."status" <> 'CANCELLED'::"OrderStatus"
                AND o."paymentStatus" IN ('PAID'::"PayStatus", 'PARTIAL'::"PayStatus")
                THEN o."pointsDiscount"
              ELSE 0
            END
          ), 0)::double precision AS "pointsDiscount",
          COALESCE(SUM(
            CASE
              WHEN o."status" <> 'CANCELLED'::"OrderStatus"
                AND o."paymentStatus" IN ('PAID'::"PayStatus", 'PARTIAL'::"PayStatus")
                THEN CASE
                  WHEN jsonb_typeof(o."pricing"->'taxTotal') = 'number'
                    THEN (o."pricing"->>'taxTotal')::double precision
                  WHEN (o."pricing"->>'taxTotal') ~ '^-?[0-9]+([.][0-9]+)?$'
                    THEN (o."pricing"->>'taxTotal')::double precision
                  WHEN jsonb_typeof(o."pricing"->'totalTax') = 'number'
                    THEN (o."pricing"->>'totalTax')::double precision
                  WHEN (o."pricing"->>'totalTax') ~ '^-?[0-9]+([.][0-9]+)?$'
                    THEN (o."pricing"->>'totalTax')::double precision
                  WHEN jsonb_typeof(o."pricing"->'tax') = 'number'
                    THEN (o."pricing"->>'tax')::double precision
                  WHEN (o."pricing"->>'tax') ~ '^-?[0-9]+([.][0-9]+)?$'
                    THEN (o."pricing"->>'tax')::double precision
                  ELSE 0
                END
              ELSE 0
            END
          ), 0)::double precision AS "taxTotal"
        FROM "Order" o
        WHERE o."branchId" = ${branchId}
          AND o."createdAt" >= ${dayStart}
          AND o."createdAt" < ${dayEnd}
      `),

      prisma.$queryRaw<RefundTotalRow[]>(Prisma.sql`
        SELECT
          COALESCE(SUM(ce."amount"), 0)::double precision AS "refunds"
        FROM "CashEntry" ce
        WHERE ce."branchId" = ${branchId}
          AND ce."createdAt" >= ${dayStart}
          AND ce."createdAt" < ${dayEnd}
          AND ce."type" = 'EXPENSE'::"CashEntryType"
          AND ce."status" = 'ACTIVE'::"CashEntryStatus"
          AND ce."category" = 'Hoàn tiền đơn hàng'
          AND NOT EXISTS (
            SELECT 1
            FROM "CashEntry" rev
            WHERE rev."reversesEntryId" = ce."id"
              AND rev."status" = 'ACTIVE'::"CashEntryStatus"
          )
      `),

      prisma.$queryRaw<CashflowCategoryRow[]>(Prisma.sql`
        SELECT
          ce."type"::text AS "type",
          ce."category" AS "category",
          COUNT(*)::int AS "count",
          COALESCE(SUM(ce."amount"), 0)::double precision AS "amount"
        FROM "CashEntry" ce
        WHERE ce."branchId" = ${branchId}
          AND ce."createdAt" >= ${dayStart}
          AND ce."createdAt" < ${dayEnd}
          AND ce."status" = 'ACTIVE'::"CashEntryStatus"
        GROUP BY ce."type", ce."category"
        ORDER BY "amount" DESC, ce."type" ASC, ce."category" ASC
      `),

      prisma.$queryRaw<EodProductRow[]>(Prisma.sql`
        SELECT
          p."id" AS "productId",
          p."name" AS "name",
          p."unit" AS "unit",
          COALESCE(SUM(oi."quantity"), 0)::double precision AS "qty",
          COALESCE(SUM(oi."quantity" * oi."unitPrice"), 0)::double precision AS "amount",
          SUM(COALESCE(SUM(oi."quantity"), 0)) OVER ()::double precision AS "totalQtySold",
          SUM(COALESCE(SUM(oi."quantity" * oi."unitPrice"), 0)) OVER ()::double precision AS "totalRevenue"
        FROM "OrderItem" oi
        INNER JOIN "Order" o ON o."id" = oi."orderId"
        INNER JOIN "ProductVariant" pv ON pv."id" = oi."variantId"
        INNER JOIN "Product" p ON p."id" = pv."productId"
        WHERE o."branchId" = ${branchId}
          AND o."createdAt" >= ${dayStart}
          AND o."createdAt" < ${dayEnd}
          AND o."status" <> 'CANCELLED'::"OrderStatus"
          AND o."paymentStatus" IN ('PAID'::"PayStatus", 'PARTIAL'::"PayStatus")
          AND oi."status" <> 'CANCELLED'::"ItemStatus"
        GROUP BY p."id", p."name", p."unit"
        ORDER BY "amount" DESC, "qty" DESC
        LIMIT 100
      `),

      prisma.$queryRaw<ChannelMixRow[]>(Prisma.sql`
        SELECT
          o."channel"::text AS "channel",
          COUNT(*)::int AS "orders",
          COALESCE(SUM(
            CASE
              WHEN o."paymentStatus" = 'PAID'::"PayStatus" THEN o."totalAmount"
              WHEN o."paymentStatus" = 'PARTIAL'::"PayStatus" THEN GREATEST(o."totalAmount" - o."debtAmount", 0)
              ELSE 0
            END
          ), 0)::double precision AS "revenue"
        FROM "Order" o
        WHERE o."branchId" = ${branchId}
          AND o."createdAt" >= ${dayStart}
          AND o."createdAt" < ${dayEnd}
          AND o."status" <> 'CANCELLED'::"OrderStatus"
        GROUP BY 1
        ORDER BY "revenue" DESC
      `),

      prisma.$queryRaw<TopTableRow[]>(Prisma.sql`
        SELECT
          t."name" AS "tableName",
          COUNT(*)::int AS "orders",
          COALESCE(SUM(
            CASE
              WHEN o."paymentStatus" = 'PAID'::"PayStatus" THEN o."totalAmount"
              WHEN o."paymentStatus" = 'PARTIAL'::"PayStatus" THEN GREATEST(o."totalAmount" - o."debtAmount", 0)
              ELSE 0
            END
          ), 0)::double precision AS "revenue"
        FROM "Order" o
        INNER JOIN "Table" t ON t."id" = o."tableId"
        WHERE o."branchId" = ${branchId}
          AND o."createdAt" >= ${dayStart}
          AND o."createdAt" < ${dayEnd}
          AND o."status" <> 'CANCELLED'::"OrderStatus"
        GROUP BY t."name"
        ORDER BY "revenue" DESC, "orders" DESC
        LIMIT 20
      `),

      prisma.$queryRaw<PaymentMixRow[]>(Prisma.sql`
        SELECT
          combined."method" AS "method",
          SUM(combined."cnt")::int AS "count",
          COALESCE(SUM(combined."amt"), 0)::double precision AS "amount"
        FROM (
          SELECT
            p."provider"::text AS "method",
            COUNT(*)::int AS "cnt",
            COALESCE(SUM(p."amount"), 0)::double precision AS "amt"
          FROM "Payment" p
          INNER JOIN "Order" o ON o."id" = p."orderId"
          WHERE o."branchId" = ${branchId}
            AND o."createdAt" >= ${dayStart}
            AND o."createdAt" < ${dayEnd}
            AND o."status" <> 'CANCELLED'::"OrderStatus"
            AND p."status" = 'SUCCEEDED'::"PaymentStatus"
            AND p."provider" <> 'DEBT'::"PaymentProvider"
          GROUP BY 1

          UNION ALL

          SELECT
            COALESCE(o."paymentMethod"::text, 'OTHER') AS "method",
            COUNT(*)::int AS "cnt",
            COALESCE(SUM(
              CASE
                WHEN o."paymentStatus" = 'PAID'::"PayStatus" THEN o."totalAmount"
                WHEN o."paymentStatus" = 'PARTIAL'::"PayStatus" THEN GREATEST(o."totalAmount" - o."debtAmount", 0)
                ELSE 0
              END
            ), 0)::double precision AS "amt"
          FROM "Order" o
          WHERE o."branchId" = ${branchId}
            AND o."createdAt" >= ${dayStart}
            AND o."createdAt" < ${dayEnd}
            AND o."status" <> 'CANCELLED'::"OrderStatus"
            AND o."paymentStatus" IN ('PAID'::"PayStatus", 'PARTIAL'::"PayStatus")
            AND NOT EXISTS (
              SELECT 1 FROM "Payment" p2
              WHERE p2."orderId" = o."id"
                AND p2."status" = 'SUCCEEDED'::"PaymentStatus"
                AND p2."provider" <> 'DEBT'::"PaymentProvider"
            )
          GROUP BY 1
        ) combined
        GROUP BY combined."method"
        ORDER BY "amount" DESC
      `),
    ]);

    if (!branch) {
      return Response.json({ error: "Branch not found" }, { status: 404 });
    }

    const orderAgg = orderRows[0] ?? {
      totalOrders: 0,
      paidOrders: 0,
      partialOrders: 0,
      cancelledOrders: 0,
      revenue: 0,
      discounts: 0,
      pointsDiscount: 0,
      taxTotal: 0,
    };

    const revenue = Math.round(toNumber(orderAgg.revenue, 0));
    const orders = Math.round(toNumber(orderAgg.totalOrders, 0));
    const paidOrders = Math.round(toNumber(orderAgg.paidOrders, 0));
    const partialOrders = Math.round(toNumber(orderAgg.partialOrders, 0));
    const cancelledOrders = Math.round(toNumber(orderAgg.cancelledOrders, 0));
    const collectedOrderCount = paidOrders + partialOrders;
    const avgTicketSize = collectedOrderCount > 0 ? Math.round(revenue / collectedOrderCount) : 0;
    const refunds = Math.round(toNumber(refundRows[0]?.refunds, 0));
    const totalDiscount = Math.round(toNumber(orderAgg.discounts, 0));
    const pointsDiscount = Math.round(toNumber(orderAgg.pointsDiscount, 0));
    const taxTotal = Math.round(toNumber(orderAgg.taxTotal, 0));

    const cashflowByCategory = cashflowRows.map((row) => ({
      type: row.type,
      category: row.category,
      count: Math.round(toNumber(row.count, 0)),
      amount: Math.round(toNumber(row.amount, 0)),
    }));
    const totalIncome = cashflowByCategory
      .filter((entry) => entry.type === "INCOME")
      .reduce((sum, entry) => sum + entry.amount, 0);
    const totalExpense = cashflowByCategory
      .filter((entry) => entry.type === "EXPENSE")
      .reduce((sum, entry) => sum + entry.amount, 0);

    const channels = channelMixRows.map((row) => ({
      channel: row.channel,
      orders: Math.round(toNumber(row.orders, 0)),
      revenue: Math.round(toNumber(row.revenue, 0)),
    }));

    const topTables = topTableRows.map((row) => ({
      tableName: row.tableName,
      orders: Math.round(toNumber(row.orders, 0)),
      revenue: Math.round(toNumber(row.revenue, 0)),
    }));

    const paymentMethodMix = paymentMixRows.map((row) => ({
      method: row.method,
      count: Math.round(toNumber(row.count, 0)),
      amount: Math.round(toNumber(row.amount, 0)),
    }));

    return Response.json({
      date,
      branchId: branch.id,
      branchName: branch.name,
      sales: {
        revenue,
        orders,
        paidOrders,
        cancelledOrders,
        refunds,
        avgTicketSize,
        totalDiscount,
        pointsDiscount,
        taxTotal,
      },
      cashflow: {
        totalIncome,
        totalExpense,
        netCashflow: totalIncome - totalExpense,
        byCategory: cashflowByCategory,
      },
      products: {
        totalQtySold: roundQty(productRows[0]?.totalQtySold ?? 0),
        totalRevenue: Math.round(toNumber(productRows[0]?.totalRevenue, 0)),
        items: productRows.map((entry) => ({
          productId: entry.productId,
          name: entry.name,
          unit: entry.unit,
          qty: roundQty(entry.qty),
          revenue: Math.round(toNumber(entry.amount, 0)),
        })),
      },
      channelsAndTables: {
        channels,
        topTables,
      },
      paymentMethodMix,
    });
  } catch (error) {
    return handleAdminApiError(error, "pos.reports.end-of-day.GET");
  }
}
