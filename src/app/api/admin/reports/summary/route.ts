import { Prisma, Role, SaleChannel } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getVnDateKey, getVnRangeStart, toNumber } from "@/lib/format";
import {
  handleAdminApiError,
  parseRangeParam,
  parseTake,
  resolveScopedBranchId,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const VN_TIMEZONE = "Asia/Ho_Chi_Minh";
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const NEAR_EXPIRY_DAYS = 14;

function parseChannelFilter(raw: string | null): SaleChannel | "ALL" | null {
  if (!raw) return "ALL";
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "Tất cả") return "ALL";
  if (trimmed === "Tại quán") return SaleChannel.DINE_IN;
  if (trimmed === "Mang đi") return SaleChannel.TAKE_AWAY;
  if (trimmed === "Giao hàng") return SaleChannel.DELIVERY;

  const upper = trimmed.toUpperCase();
  if (upper === "ALL") return "ALL";
  if (upper === SaleChannel.DINE_IN) return SaleChannel.DINE_IN;
  if (upper === SaleChannel.TAKE_AWAY) return SaleChannel.TAKE_AWAY;
  if (upper === SaleChannel.DELIVERY) return SaleChannel.DELIVERY;
  return null;
}

type SummaryOrderRow = {
  totalOrders: number;
  paidOrders: number;
  unpaidOrders: number;
  partialOrders: number;
  revenue: number;
  totalDebt: number;
};

type TopItemRow = {
  productId: string;
  name: string;
  qty: number;
  amount: number;
};

type PaymentMixRow = {
  method: string;
  count: number;
  amount: number;
};

type ChannelMixRow = {
  channel: string;
  orders: number;
  revenue: number;
};

type DayBucketRow = {
  dateKey: string;
  orders: number;
  revenue: number;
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
    const channelFilter = parseChannelFilter(url.searchParams.get("channel"));
    if (channelFilter === null) {
      return Response.json(
        { error: "Kênh bán không hợp lệ (chấp nhận ALL, DINE_IN, TAKE_AWAY, DELIVERY)" },
        { status: 400 },
      );
    }

    const topLimit = parseTake(request, 15, 50);
    const now = new Date();
    const todayStart = getVnRangeStart("today", now);
    const rangeStart = getVnRangeStart(range, now);
    const chartDays = range === "30d" ? 30 : range === "7d" ? 7 : 1;
    const nearExpiryCutoff = new Date(now.getTime() + NEAR_EXPIRY_DAYS * MS_PER_DAY);

    const orderBranchFilter = scopedBranchId
      ? Prisma.sql`AND o."branchId" = ${scopedBranchId}`
      : Prisma.empty;
    const channelSqlFilter =
      channelFilter !== "ALL"
        ? Prisma.sql`AND o."channel" = ${channelFilter}::"SaleChannel"`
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
      orderRows,
      topItemRows,
      paymentMixRows,
      channelMixRows,
      dayBucketRows,
      cogsRows,
      shiftRows,
      lowStockRows,
      nearExpiryRows,
      fraudRows,
    ] = await Promise.all([
      prisma.$queryRaw<SummaryOrderRow[]>(Prisma.sql`
        SELECT
          COUNT(*)::int AS "totalOrders",
          COUNT(*) FILTER (WHERE o."paymentStatus" = 'PAID'::"PayStatus")::int AS "paidOrders",
          COUNT(*) FILTER (WHERE o."paymentStatus" = 'UNPAID'::"PayStatus")::int AS "unpaidOrders",
          COUNT(*) FILTER (WHERE o."paymentStatus" = 'PARTIAL'::"PayStatus")::int AS "partialOrders",
          COALESCE(SUM(
            CASE
              WHEN o."paymentStatus" = 'PAID'::"PayStatus" THEN o."totalAmount"
              WHEN o."paymentStatus" = 'PARTIAL'::"PayStatus" THEN GREATEST(o."totalAmount" - o."debtAmount", 0)
              ELSE 0
            END
          ), 0)::double precision AS "revenue",
          COALESCE(SUM(o."debtAmount"), 0)::double precision AS "totalDebt"
        FROM "Order" o
        WHERE o."createdAt" >= ${rangeStart}
          AND o."status" <> 'CANCELLED'::"OrderStatus"
          ${orderBranchFilter}
          ${channelSqlFilter}
      `),

      prisma.$queryRaw<TopItemRow[]>(Prisma.sql`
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
          ${channelSqlFilter}
        GROUP BY p."id", p."name"
        ORDER BY "amount" DESC, "qty" DESC
        LIMIT ${topLimit}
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
            ${channelSqlFilter}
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
            ${channelSqlFilter}
          GROUP BY 1
        ) combined
        GROUP BY combined."method"
        ORDER BY "amount" DESC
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
        WHERE o."createdAt" >= ${rangeStart}
          AND o."status" <> 'CANCELLED'::"OrderStatus"
          ${orderBranchFilter}
        GROUP BY 1
        ORDER BY "revenue" DESC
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
        WHERE o."createdAt" >= ${rangeStart}
          AND o."status" <> 'CANCELLED'::"OrderStatus"
          ${orderBranchFilter}
          ${channelSqlFilter}
        GROUP BY 1
        ORDER BY 1 ASC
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

    const orderAgg = orderRows[0] ?? {
      totalOrders: 0,
      paidOrders: 0,
      unpaidOrders: 0,
      partialOrders: 0,
      revenue: 0,
      totalDebt: 0,
    };
    const revenue = Math.round(toNumber(orderAgg.revenue, 0));
    const orders = Math.round(toNumber(orderAgg.totalOrders, 0));
    const paidOrders = Math.round(toNumber(orderAgg.paidOrders, 0));
    const unpaidOrders = Math.round(toNumber(orderAgg.unpaidOrders, 0));
    const partialOrders = Math.round(toNumber(orderAgg.partialOrders, 0));
    const collectedOrderCount = paidOrders + partialOrders;
    const avgTicketSize = collectedOrderCount > 0 ? Math.round(revenue / collectedOrderCount) : 0;

    const cogs = Math.round(toNumber(cogsRows[0]?.cogs, 0));
    const grossProfit = revenue - cogs;
    const grossMarginPct = revenue > 0 ? Number(((grossProfit / revenue) * 100).toFixed(2)) : 0;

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
      const dayLabel = dayDate.toLocaleDateString("vi-VN", {
        timeZone: VN_TIMEZONE,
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

    const topItems = topItemRows.map((entry) => ({
      productId: entry.productId,
      name: entry.name,
      qty: Math.round(toNumber(entry.qty, 0)),
      amount: Math.round(toNumber(entry.amount, 0)),
    }));

    const paymentMethodMix = paymentMixRows.map((row) => ({
      method: row.method,
      count: Math.round(toNumber(row.count, 0)),
      amount: Math.round(toNumber(row.amount, 0)),
    }));

    const channelMix = channelMixRows.map((row) => ({
      channel: row.channel,
      orders: Math.round(toNumber(row.orders, 0)),
      revenue: Math.round(toNumber(row.revenue, 0)),
    }));

    const fraudAlertCount =
      Math.round(toNumber(fraudAgg.printAnomalies, 0)) +
      Math.round(toNumber(fraudAgg.postSendVoids, 0)) +
      Math.round(toNumber(fraudAgg.noSaleDrawer, 0));

    return Response.json({
      summary: {
        range,
        channel: channelFilter,
        branchId: scopedBranchId,
        isHqAggregate: wantsHqAggregate,
        revenue,
        orders,
        paidOrders,
        unpaidOrders,
        partialOrders,
        avgTicketSize,
        totalDebt: Math.round(toNumber(orderAgg.totalDebt, 0)),
        cogs,
        grossProfit,
        grossMarginPct,
        shiftVariance: Math.round(toNumber(shiftAgg.totalVariance, 0)),
        varianceShiftCount: Math.round(toNumber(shiftAgg.varianceShiftCount, 0)),
        closedShiftCount: Math.round(toNumber(shiftAgg.closedShiftCount, 0)),
        lowStockCount: Math.round(toNumber(lowStockRows[0]?.cnt, 0)),
        nearExpiryCount: Math.round(toNumber(nearExpiryRows[0]?.cnt, 0)),
        fraudAlertCount,
        paymentMethodMix,
        channelMix,
        revenueByDay,
        topItems,
      },
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.reports.summary.GET");
  }
}
