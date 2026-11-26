import { Prisma, Role } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getVnDateKey, getVnRangeStart, toNumber } from "@/lib/format";
import {
  handleAdminApiError,
  parseRangeParam,
  resolveScopedBranchId,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const VN_TIMEZONE = "Asia/Ho_Chi_Minh";
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const NEAR_EXPIRY_DAYS = 14;

type OrderAggRow = {
  orderCount: number;
  paidOrderCount: number;
  unpaidOrderCount: number;
  partialOrderCount: number;
  totalRevenue: number;
  totalDebt: number;
};

type DayBucketRow = {
  dateKey: string;
  orders: number;
  revenue: number;
};

type HourBucketRow = {
  hour: number;
  orders: number;
  revenue: number;
};

type TableCountRow = {
  totalTables: number;
  occupiedTables: number;
};

type PaymentMixRow = {
  method: string;
  count: number;
  amount: number;
};

type TopProductRow = {
  productId: string;
  name: string;
  qty: number;
  amount: number;
};

type CogsRow = {
  cogs: number;
};

type ShiftVarianceRow = {
  totalVariance: number;
  varianceShiftCount: number;
  closedShiftCount: number;
};

type CountRow = {
  cnt: number;
};

type FraudCountRow = {
  printAnomalies: number;
  postSendVoids: number;
  noSaleDrawer: number;
};

export async function GET(request: Request) {
  const guard = await requirePermission("report.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const rawBranchId = url.searchParams.get("branchId")?.trim() || null;
    const isHqAdmin = guard.auth.role === Role.ADMIN && !guard.auth.branchId;
    const wantsHqAggregate =
      isHqAdmin && (!rawBranchId || rawBranchId.toUpperCase() === "ALL");

    let scopedBranchId: string | null = null;
    if (!wantsHqAggregate) {
      const branchScope = await resolveScopedBranchId(guard.auth, rawBranchId, request);
      if (!branchScope.ok) return branchScope.response;
      scopedBranchId = branchScope.branchId;
    }

    const range = parseRangeParam(url.searchParams.get("range"));
    const now = new Date();
    const todayStart = getVnRangeStart("today", now);
    const rangeStart = getVnRangeStart(range, now);
    const chartDays = range === "30d" ? 30 : 7;
    const chartStart = getVnRangeStart(range === "30d" ? "30d" : "7d", now);
    const nearExpiryCutoff = new Date(now.getTime() + NEAR_EXPIRY_DAYS * MS_PER_DAY);

    const orderBranchFilter = scopedBranchId
      ? Prisma.sql`AND o."branchId" = ${scopedBranchId}`
      : Prisma.empty;
    const tableBranchWhere = scopedBranchId
      ? Prisma.sql`WHERE t."branchId" = ${scopedBranchId}`
      : Prisma.empty;
    const invTxBranchFilter = scopedBranchId
      ? Prisma.sql`AND it."branchId" = ${scopedBranchId}`
      : Prisma.empty;
    const shiftBranchFilter = scopedBranchId
      ? Prisma.sql`AND s."branchId" = ${scopedBranchId}`
      : Prisma.empty;
    const balanceBranchFilter = scopedBranchId
      ? Prisma.sql`AND ib."branchId" = ${scopedBranchId}`
      : Prisma.empty;
    const batchBranchFilter = scopedBranchId
      ? Prisma.sql`AND sb."branchId" = ${scopedBranchId}`
      : Prisma.empty;
    const printBranchFilter = scopedBranchId
      ? Prisma.sql`AND bpl."branchId" = ${scopedBranchId}`
      : Prisma.empty;
    const drawerBranchFilter = scopedBranchId
      ? Prisma.sql`AND cde."branchId" = ${scopedBranchId}`
      : Prisma.empty;

    const [
      orderAggRows,
      dayBucketRows,
      hourBucketRows,
      tableRows,
      paymentMixRows,
      topProductRows,
      cogsRows,
      shiftRows,
      lowStockRows,
      nearExpiryRows,
      fraudRows,
    ] = await Promise.all([
      prisma.$queryRaw<OrderAggRow[]>(Prisma.sql`
        SELECT
          COUNT(*)::int AS "orderCount",
          COUNT(*) FILTER (WHERE o."paymentStatus" = 'PAID'::"PayStatus")::int AS "paidOrderCount",
          COUNT(*) FILTER (WHERE o."paymentStatus" = 'UNPAID'::"PayStatus")::int AS "unpaidOrderCount",
          COUNT(*) FILTER (WHERE o."paymentStatus" = 'PARTIAL'::"PayStatus")::int AS "partialOrderCount",
          COALESCE(SUM(
            CASE
              WHEN o."paymentStatus" = 'PAID'::"PayStatus" THEN o."totalAmount"
              WHEN o."paymentStatus" = 'PARTIAL'::"PayStatus" THEN GREATEST(o."totalAmount" - o."debtAmount", 0)
              ELSE 0
            END
          ), 0)::double precision AS "totalRevenue",
          COALESCE(SUM(o."debtAmount"), 0)::double precision AS "totalDebt"
        FROM "Order" o
        WHERE o."createdAt" >= ${rangeStart}
          AND o."status" <> 'CANCELLED'::"OrderStatus"
          ${orderBranchFilter}
      `),

      prisma.$queryRaw<DayBucketRow[]>(Prisma.sql`
        SELECT
          TO_CHAR(o."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') AS "dateKey",
          COUNT(*)::int AS "orders",
          COALESCE(SUM(
            CASE
              WHEN o."paymentStatus" = 'PAID'::"PayStatus" THEN o."totalAmount"
              WHEN o."paymentStatus" = 'PARTIAL'::"PayStatus" THEN GREATEST(o."totalAmount" - o."debtAmount", 0)
              ELSE 0
            END
          ), 0)::double precision AS "revenue"
        FROM "Order" o
        WHERE o."createdAt" >= ${chartStart}
          AND o."status" <> 'CANCELLED'::"OrderStatus"
          ${orderBranchFilter}
        GROUP BY 1
        ORDER BY 1 ASC
      `),

      prisma.$queryRaw<HourBucketRow[]>(Prisma.sql`
        SELECT
          EXTRACT(HOUR FROM (o."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh'))::int AS "hour",
          COUNT(*)::int AS "orders",
          COALESCE(SUM(
            CASE
              WHEN o."paymentStatus" = 'PAID'::"PayStatus" THEN o."totalAmount"
              WHEN o."paymentStatus" = 'PARTIAL'::"PayStatus" THEN GREATEST(o."totalAmount" - o."debtAmount", 0)
              ELSE 0
            END
          ), 0)::double precision AS "revenue"
        FROM "Order" o
        WHERE o."createdAt" >= ${todayStart}
          AND o."status" <> 'CANCELLED'::"OrderStatus"
          ${orderBranchFilter}
        GROUP BY 1
        ORDER BY 1 ASC
      `),

      prisma.$queryRaw<TableCountRow[]>(Prisma.sql`
        SELECT
          COUNT(*)::int AS "totalTables",
          COUNT(*) FILTER (WHERE t."status" = 'OCCUPIED'::"TableStatus")::int AS "occupiedTables"
        FROM "Table" t
        ${tableBranchWhere}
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
          WHERE o."createdAt" >= ${rangeStart}
            AND o."status" <> 'CANCELLED'::"OrderStatus"
            AND p."status" = 'SUCCEEDED'::"PaymentStatus"
            AND p."provider" <> 'DEBT'::"PaymentProvider"
            ${orderBranchFilter}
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
          WHERE o."createdAt" >= ${rangeStart}
            AND o."status" <> 'CANCELLED'::"OrderStatus"
            AND o."paymentStatus" IN ('PAID'::"PayStatus", 'PARTIAL'::"PayStatus")
            AND NOT EXISTS (
              SELECT 1 FROM "Payment" p2
              WHERE p2."orderId" = o."id"
                AND p2."status" = 'SUCCEEDED'::"PaymentStatus"
                AND p2."provider" <> 'DEBT'::"PaymentProvider"
            )
            ${orderBranchFilter}
          GROUP BY 1
        ) combined
        GROUP BY combined."method"
        ORDER BY "amount" DESC
      `),

      prisma.$queryRaw<TopProductRow[]>(Prisma.sql`
        SELECT
          p."id" AS "productId",
          p."name" AS "name",
          COALESCE(SUM(oi."quantity"), 0)::int AS "qty",
          COALESCE(SUM(oi."quantity" * oi."unitPrice"), 0)::double precision AS "amount"
        FROM "OrderItem" oi
        INNER JOIN "Order" o ON o."id" = oi."orderId"
        INNER JOIN "ProductVariant" pv ON pv."id" = oi."variantId"
        INNER JOIN "Product" p ON p."id" = pv."productId"
        WHERE o."createdAt" >= ${rangeStart}
          AND o."status" <> 'CANCELLED'::"OrderStatus"
          AND o."paymentStatus" IN ('PAID'::"PayStatus", 'PARTIAL'::"PayStatus")
          AND oi."status" <> 'CANCELLED'::"ItemStatus"
          ${orderBranchFilter}
        GROUP BY p."id", p."name"
        ORDER BY "amount" DESC, "qty" DESC
        LIMIT 8
      `),

      prisma.$queryRaw<CogsRow[]>(Prisma.sql`
        SELECT
          COALESCE(SUM(ABS(it."quantity") * COALESCE(it."cost", 0)), 0)::double precision AS "cogs"
        FROM "InventoryTransaction" it
        WHERE it."createdAt" >= ${rangeStart}
          AND it."type" = 'SALE'::"TransactionType"
          ${invTxBranchFilter}
      `),

      prisma.$queryRaw<ShiftVarianceRow[]>(Prisma.sql`
        SELECT
          COALESCE(SUM(COALESCE(s."cashVariance", 0)), 0)::double precision AS "totalVariance",
          COUNT(*) FILTER (WHERE COALESCE(s."cashVariance", 0) <> 0)::int AS "varianceShiftCount",
          COUNT(*)::int AS "closedShiftCount"
        FROM "Shift" s
        WHERE s."status" IN ('CLOSED'::"ShiftStatus", 'REVIEWED'::"ShiftStatus")
          AND COALESCE(s."closedAt", s."openedAt") >= ${rangeStart}
          ${shiftBranchFilter}
      `),

      prisma.$queryRaw<CountRow[]>(Prisma.sql`
        SELECT COUNT(*)::int AS "cnt"
        FROM "InventoryBalance" ib
        WHERE ib."minThreshold" > 0
          AND ib."quantity" <= ib."minThreshold"
          ${balanceBranchFilter}
      `),

      prisma.$queryRaw<CountRow[]>(Prisma.sql`
        SELECT COUNT(*)::int AS "cnt"
        FROM "StockBatch" sb
        WHERE sb."remainingQty" > 0
          AND sb."expiryDate" IS NOT NULL
          AND sb."expiryDate" <= ${nearExpiryCutoff}
          ${batchBranchFilter}
      `),

      prisma.$queryRaw<FraudCountRow[]>(Prisma.sql`
        SELECT
          (
            SELECT COUNT(*)::int
            FROM "BillPrintLog" bpl
            INNER JOIN "Order" o ON o."id" = bpl."orderId"
            WHERE bpl."createdAt" >= ${rangeStart}
              AND bpl."printType" = 'PRE_BILL'::"BillPrintType"
              AND (
                bpl."printSeq" >= 2
                OR bpl."orderTotalAtPrint" <> o."totalAmount"
                OR o."status" = 'CANCELLED'::"OrderStatus"
              )
              ${printBranchFilter}
          ) AS "printAnomalies",
          (
            SELECT COUNT(*)::int
            FROM "OrderItem" oi
            INNER JOIN "Order" o ON o."id" = oi."orderId"
            WHERE oi."status" = 'CANCELLED'::"ItemStatus"
              AND oi."voidedAt" IS NOT NULL
              AND oi."voidedAt" >= ${rangeStart}
              ${orderBranchFilter}
          ) AS "postSendVoids",
          (
            SELECT COUNT(*)::int
            FROM "CashDrawerEvent" cde
            WHERE cde."createdAt" >= ${rangeStart}
              AND cde."type" = 'NO_SALE'::"CashDrawerEventType"
              ${drawerBranchFilter}
          ) AS "noSaleDrawer"
      `),
    ]);

    const orderAgg = orderAggRows[0] ?? {
      orderCount: 0,
      paidOrderCount: 0,
      unpaidOrderCount: 0,
      partialOrderCount: 0,
      totalRevenue: 0,
      totalDebt: 0,
    };
    const tableAgg = tableRows[0] ?? { totalTables: 0, occupiedTables: 0 };
    const cogs = Math.round(toNumber(cogsRows[0]?.cogs, 0));
    const shiftAgg = shiftRows[0] ?? {
      totalVariance: 0,
      varianceShiftCount: 0,
      closedShiftCount: 0,
    };
    const fraudAgg = fraudRows[0] ?? {
      printAnomalies: 0,
      postSendVoids: 0,
      noSaleDrawer: 0,
    };

    const totalRevenue = Math.round(toNumber(orderAgg.totalRevenue, 0));
    const orderCount = Math.round(toNumber(orderAgg.orderCount, 0));
    const paidOrderCount = Math.round(toNumber(orderAgg.paidOrderCount, 0));
    const unpaidOrderCount = Math.round(toNumber(orderAgg.unpaidOrderCount, 0));
    const partialOrderCount = Math.round(toNumber(orderAgg.partialOrderCount, 0));
    const settledOrPartialCount = paidOrderCount + partialOrderCount;
    const avgTicketSize =
      settledOrPartialCount > 0 ? Math.round(totalRevenue / settledOrPartialCount) : 0;

    const grossProfit = totalRevenue - cogs;
    const grossMarginPct =
      totalRevenue > 0 ? Number(((grossProfit / totalRevenue) * 100).toFixed(2)) : 0;

    const totalTables = Math.round(toNumber(tableAgg.totalTables, 0));
    const occupiedTables = Math.round(toNumber(tableAgg.occupiedTables, 0));
    const occupancyRate = totalTables > 0 ? occupiedTables / totalTables : 0;

    const dayMap = new Map<string, { revenue: number; orders: number }>();
    for (const row of dayBucketRows) {
      dayMap.set(row.dateKey, {
        revenue: Math.round(toNumber(row.revenue, 0)),
        orders: Math.round(toNumber(row.orders, 0)),
      });
    }

    const revenueByDay: Array<{ day: string; date: string; revenue: number; orders: number }> = [];
    for (let i = chartDays - 1; i >= 0; i -= 1) {
      const dayDate = new Date(todayStart.getTime() - i * MS_PER_DAY);
      const key = getVnDateKey(dayDate);
      const dayLabel =
        chartDays === 30
          ? dayDate.toLocaleDateString("vi-VN", {
              timeZone: VN_TIMEZONE,
              day: "2-digit",
              month: "2-digit",
            })
          : dayDate.toLocaleDateString("vi-VN", {
              timeZone: VN_TIMEZONE,
              weekday: "short",
              day: "2-digit",
              month: "2-digit",
            });
      const bucket = dayMap.get(key);
      revenueByDay.push({
        day: dayLabel,
        date: key,
        revenue: bucket?.revenue ?? 0,
        orders: bucket?.orders ?? 0,
      });
    }

    const hourMap = new Map<number, { revenue: number; orders: number }>();
    for (const row of hourBucketRows) {
      hourMap.set(Math.round(toNumber(row.hour, 0)), {
        revenue: Math.round(toNumber(row.revenue, 0)),
        orders: Math.round(toNumber(row.orders, 0)),
      });
    }

    const revenueByHour: Array<{ hour: string; revenue: number; orders: number }> = [];
    for (let h = 0; h < 24; h += 1) {
      const bucket = hourMap.get(h);
      revenueByHour.push({
        hour: `${String(h).padStart(2, "0")}:00`,
        revenue: bucket?.revenue ?? 0,
        orders: bucket?.orders ?? 0,
      });
    }

    const paymentMethodMix = paymentMixRows.map((row) => ({
      method: row.method,
      count: Math.round(toNumber(row.count, 0)),
      amount: Math.round(toNumber(row.amount, 0)),
    }));

    const topProducts = topProductRows.map((row) => ({
      productId: row.productId,
      name: row.name,
      qty: Math.round(toNumber(row.qty, 0)),
      amount: Math.round(toNumber(row.amount, 0)),
    }));

    const shiftVariance = Math.round(toNumber(shiftAgg.totalVariance, 0));
    const varianceShiftCount = Math.round(toNumber(shiftAgg.varianceShiftCount, 0));
    const closedShiftCount = Math.round(toNumber(shiftAgg.closedShiftCount, 0));
    const lowStockCount = Math.round(toNumber(lowStockRows[0]?.cnt, 0));
    const nearExpiryCount = Math.round(toNumber(nearExpiryRows[0]?.cnt, 0));
    const fraudAlertCount =
      Math.round(toNumber(fraudAgg.printAnomalies, 0)) +
      Math.round(toNumber(fraudAgg.postSendVoids, 0)) +
      Math.round(toNumber(fraudAgg.noSaleDrawer, 0));

    return Response.json({
      stats: {
        range,
        branchId: scopedBranchId,
        isHqAggregate: wantsHqAggregate,
        totalRevenue,
        orderCount,
        paidOrderCount,
        unpaidOrderCount,
        partialOrderCount,
        avgTicketSize,
        totalDebt: Math.round(toNumber(orderAgg.totalDebt, 0)),
        cogs,
        grossProfit,
        grossMarginPct,
        shiftVariance,
        varianceShiftCount,
        closedShiftCount,
        lowStockCount,
        nearExpiryCount,
        fraudAlertCount,
        occupancyRate,
        totalTables,
        occupiedTables,
        revenueByDay,
        revenueByHour,
        paymentMethodMix,
        topProducts,
      },
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.stats.GET");
  }
}
