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

function roundQty(value: unknown): number {
  const rounded = Number(toNumber(value, 0).toFixed(3));
  return Object.is(rounded, -0) ? 0 : rounded;
}

type SummaryOrderRow = {
  totalOrders: number;
  paidOrders: number;
  unpaidOrders: number;
  partialOrders: number;
  cancelledOrders: number;
  revenue: number;
  totalDebt: number;
  grossSales: number;
  discounts: number;
  pointsDiscount: number;
  taxTotal: number;
};

type TopItemRow = {
  productId: string;
  name: string;
  unit: string;
  qty: number;
  amount: number;
  totalQtySold: number;
  totalRevenue: number;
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

type InventoryCostRow = {
  cogs: number;
  wasteCost: number;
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

type DishProfitabilityRow = {
  productId: string;
  name: string;
  categoryName: string;
  unit: string;
  qtySold: number;
  revenue: number;
  estimatedCogs: number;
};

type RefundTotalRow = {
  refunds: number;
};

type ExpenseBreakdownRow = {
  category: string;
  amount: number;
};

type CashflowCategoryRow = {
  type: string;
  category: string;
  count: number;
  amount: number;
};

type TopTableRow = {
  tableName: string;
  orders: number;
  revenue: number;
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
    const refundChannelSqlFilter =
      channelFilter !== "ALL"
        ? Prisma.sql`AND (ce."orderId" IS NULL OR ro."channel" = ${channelFilter}::"SaleChannel")`
        : Prisma.empty;
    const invTxBranchFilter = scopedBranchId
      ? Prisma.sql`AND it."branchId" = ${scopedBranchId}`
      : Prisma.empty;
    const cashBranchFilter = scopedBranchId
      ? Prisma.sql`AND ce."branchId" = ${scopedBranchId}`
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
      productRows,
      paymentMixRows,
      channelMixRows,
      dayBucketRows,
      inventoryCostRows,
      shiftRows,
      lowStockRows,
      nearExpiryRows,
      fraudRows,
      dishProfitabilityRows,
      refundRows,
      expenseBreakdownRows,
      cashflowRows,
      topTableRows,
    ] = await Promise.all([
      prisma.$queryRaw<SummaryOrderRow[]>(Prisma.sql`
        SELECT
          COUNT(*) FILTER (WHERE o."status" <> 'CANCELLED'::"OrderStatus")::int AS "totalOrders",
          COUNT(*) FILTER (
            WHERE o."status" <> 'CANCELLED'::"OrderStatus"
              AND o."paymentStatus" = 'PAID'::"PayStatus"
          )::int AS "paidOrders",
          COUNT(*) FILTER (
            WHERE o."status" <> 'CANCELLED'::"OrderStatus"
              AND o."paymentStatus" = 'UNPAID'::"PayStatus"
          )::int AS "unpaidOrders",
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
              WHEN o."status" <> 'CANCELLED'::"OrderStatus" THEN o."debtAmount"
              ELSE 0
            END
          ), 0)::double precision AS "totalDebt",
          COALESCE(SUM(
            CASE
              WHEN o."status" <> 'CANCELLED'::"OrderStatus"
                AND o."paymentStatus" IN ('PAID'::"PayStatus", 'PARTIAL'::"PayStatus")
                THEN CASE
                  WHEN jsonb_typeof(o."pricing"->'subtotal') = 'number'
                    THEN (o."pricing"->>'subtotal')::double precision
                  WHEN (o."pricing"->>'subtotal') ~ '^-?[0-9]+([.][0-9]+)?$'
                    THEN (o."pricing"->>'subtotal')::double precision
                  ELSE o."totalAmount"::double precision
                END
              ELSE 0
            END
          ), 0)::double precision AS "grossSales",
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
        WHERE o."createdAt" >= ${rangeStart}
          ${orderBranchFilter}
          ${channelSqlFilter}
      `),

      prisma.$queryRaw<TopItemRow[]>(Prisma.sql`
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
        WHERE o."createdAt" >= ${rangeStart}
          AND o."status" <> 'CANCELLED'::"OrderStatus"
          AND o."paymentStatus" IN ('PAID'::"PayStatus", 'PARTIAL'::"PayStatus")
          AND oi."status" <> 'CANCELLED'::"ItemStatus"
          ${orderBranchFilter}
          ${channelSqlFilter}
        GROUP BY p."id", p."name", p."unit"
        ORDER BY "amount" DESC, "qty" DESC
        LIMIT 100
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

      prisma.$queryRaw<InventoryCostRow[]>(Prisma.sql`
        SELECT
          COALESCE(
            SUM(ABS(it."quantity") * COALESCE(it."cost", 0))
              FILTER (WHERE it."type" = 'SALE'::"TransactionType"),
            0
          )::double precision AS "cogs",
          COALESCE(
            SUM(ABS(it."quantity") * COALESCE(it."cost", 0))
              FILTER (WHERE it."type" = 'WASTE'::"TransactionType"),
            0
          )::double precision AS "wasteCost"
        FROM "InventoryTransaction" it
        WHERE it."createdAt" >= ${rangeStart}
          AND it."type" IN ('SALE'::"TransactionType", 'WASTE'::"TransactionType")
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

      prisma.$queryRaw<DishProfitabilityRow[]>(Prisma.sql`
        WITH RECURSIVE sold_by_variant AS (
          SELECT
            o."branchId" AS "branchId",
            oi."variantId" AS "variantId",
            p."id" AS "productId",
            p."name" AS "name",
            c."name" AS "categoryName",
            p."unit" AS "unit",
            COALESCE(SUM(oi."quantity"), 0)::double precision AS "qtySold",
            COALESCE(SUM(oi."quantity" * oi."unitPrice"), 0)::double precision AS "revenue"
          FROM "OrderItem" oi
          INNER JOIN "Order" o ON o."id" = oi."orderId"
          INNER JOIN "ProductVariant" pv ON pv."id" = oi."variantId"
          INNER JOIN "Product" p ON p."id" = pv."productId"
          INNER JOIN "Category" c ON c."id" = p."categoryId"
          WHERE o."createdAt" >= ${rangeStart}
            AND o."status" <> 'CANCELLED'::"OrderStatus"
            AND o."paymentStatus" IN ('PAID'::"PayStatus", 'PARTIAL'::"PayStatus")
            AND oi."status" <> 'CANCELLED'::"ItemStatus"
            ${orderBranchFilter}
            ${channelSqlFilter}
          GROUP BY o."branchId", oi."variantId", p."id", p."name", c."name", p."unit"
        ),
        bom_tree AS (
          SELECT
            b."variantId" AS "rootVariantId",
            b."materialId",
            b."childVariantId",
            b."quantity"::double precision AS "qty",
            1 AS "depth",
            ARRAY[b."variantId"]::text[] AS "visited"
          FROM "BOM" b
          WHERE b."quantity" > 0
            AND b."variantId" IN (SELECT DISTINCT "variantId" FROM sold_by_variant)

          UNION ALL

          SELECT
            bt."rootVariantId",
            child."materialId",
            child."childVariantId",
            (bt."qty" * child."quantity"::double precision) AS "qty",
            bt."depth" + 1 AS "depth",
            bt."visited" || child."variantId"
          FROM bom_tree bt
          INNER JOIN "BOM" child ON child."variantId" = bt."childVariantId"
          WHERE bt."childVariantId" IS NOT NULL
            AND bt."depth" < 10
            AND child."quantity" > 0
            AND NOT (child."variantId" = ANY(bt."visited"))
        ),
        variant_materials AS (
          SELECT
            "rootVariantId" AS "variantId",
            "materialId",
            SUM("qty")::double precision AS "materialQty"
          FROM bom_tree
          WHERE "materialId" IS NOT NULL
          GROUP BY "rootVariantId", "materialId"
        ),
        batch_cost_by_branch AS (
          SELECT
            sb."branchId",
            sb."materialId",
            CASE
              WHEN COALESCE(SUM(CASE WHEN sb."remainingQty" > 0 AND sb."unitCost" > 0 THEN sb."remainingQty" ELSE 0 END), 0) > 0
                THEN (
                  SUM(CASE WHEN sb."remainingQty" > 0 AND sb."unitCost" > 0 THEN sb."remainingQty" * sb."unitCost" ELSE 0 END)
                  / SUM(CASE WHEN sb."remainingQty" > 0 AND sb."unitCost" > 0 THEN sb."remainingQty" ELSE 0 END)
                )::double precision
              WHEN COALESCE(SUM(CASE WHEN sb."initialQty" > 0 AND sb."unitCost" > 0 THEN sb."initialQty" ELSE 0 END), 0) > 0
                THEN (
                  SUM(CASE WHEN sb."initialQty" > 0 AND sb."unitCost" > 0 THEN sb."initialQty" * sb."unitCost" ELSE 0 END)
                  / SUM(CASE WHEN sb."initialQty" > 0 AND sb."unitCost" > 0 THEN sb."initialQty" ELSE 0 END)
                )::double precision
              ELSE NULL
            END AS "avgUnitCost"
          FROM "StockBatch" sb
          WHERE sb."materialId" IN (SELECT DISTINCT "materialId" FROM variant_materials)
            ${batchBranchFilter}
          GROUP BY sb."branchId", sb."materialId"
        ),
        latest_tx_cost_by_branch AS (
          SELECT DISTINCT ON (it."branchId", it."materialId")
            it."branchId",
            it."materialId",
            it."cost"::double precision AS "latestCost"
          FROM "InventoryTransaction" it
          WHERE it."cost" IS NOT NULL
            AND it."cost" > 0
            AND it."materialId" IN (SELECT DISTINCT "materialId" FROM variant_materials)
            ${invTxBranchFilter}
          ORDER BY it."branchId", it."materialId", it."createdAt" DESC, it."id" DESC
        ),
        variant_unit_cogs AS (
          SELECT
            sv."branchId",
            sv."variantId",
            COALESCE(
              SUM(vm."materialQty" * COALESCE(bc."avgUnitCost", tc."latestCost", 0)),
              0
            )::double precision AS "unitCogs"
          FROM sold_by_variant sv
          INNER JOIN variant_materials vm ON vm."variantId" = sv."variantId"
          LEFT JOIN batch_cost_by_branch bc
            ON bc."branchId" = sv."branchId" AND bc."materialId" = vm."materialId"
          LEFT JOIN latest_tx_cost_by_branch tc
            ON tc."branchId" = sv."branchId" AND tc."materialId" = vm."materialId"
          GROUP BY sv."branchId", sv."variantId"
        )
        SELECT
          sv."productId" AS "productId",
          sv."name" AS "name",
          sv."categoryName" AS "categoryName",
          sv."unit" AS "unit",
          COALESCE(SUM(sv."qtySold"), 0)::double precision AS "qtySold",
          COALESCE(SUM(sv."revenue"), 0)::double precision AS "revenue",
          COALESCE(SUM(sv."qtySold" * COALESCE(vuc."unitCogs", 0)), 0)::double precision AS "estimatedCogs"
        FROM sold_by_variant sv
        LEFT JOIN variant_unit_cogs vuc
          ON vuc."branchId" = sv."branchId" AND vuc."variantId" = sv."variantId"
        GROUP BY sv."productId", sv."name", sv."categoryName", sv."unit"
        ORDER BY "revenue" DESC, "qtySold" DESC
        LIMIT 30
      `),

      prisma.$queryRaw<RefundTotalRow[]>(Prisma.sql`
        SELECT
          COALESCE(SUM(ce."amount"), 0)::double precision AS "refunds"
        FROM "CashEntry" ce
        LEFT JOIN "Order" ro ON ro."id" = ce."orderId"
        WHERE ce."createdAt" >= ${rangeStart}
          AND ce."type" = 'EXPENSE'::"CashEntryType"
          AND ce."status" = 'ACTIVE'::"CashEntryStatus"
          AND ce."category" = 'Hoàn tiền đơn hàng'
          AND NOT EXISTS (
            SELECT 1
            FROM "CashEntry" rev
            WHERE rev."reversesEntryId" = ce."id"
              AND rev."status" = 'ACTIVE'::"CashEntryStatus"
          )
          ${cashBranchFilter}
          ${refundChannelSqlFilter}
      `),

      prisma.$queryRaw<ExpenseBreakdownRow[]>(Prisma.sql`
        SELECT
          ce."category" AS "category",
          COALESCE(SUM(ce."amount"), 0)::double precision AS "amount"
        FROM "CashEntry" ce
        WHERE ce."createdAt" >= ${rangeStart}
          AND ce."type" = 'EXPENSE'::"CashEntryType"
          AND ce."status" = 'ACTIVE'::"CashEntryStatus"
          AND ce."reversesEntryId" IS NULL
          AND ce."category" NOT IN (
            'Hoàn tiền đơn hàng',
            'Trả nợ nhà cung cấp',
            'Thanh toán nhập hàng',
            'Hoàn cọc đặt bàn'
          )
          AND NOT EXISTS (
            SELECT 1
            FROM "CashEntry" rev
            WHERE rev."reversesEntryId" = ce."id"
              AND rev."status" = 'ACTIVE'::"CashEntryStatus"
          )
          ${cashBranchFilter}
        GROUP BY ce."category"
        ORDER BY "amount" DESC, ce."category" ASC
      `),

      prisma.$queryRaw<CashflowCategoryRow[]>(Prisma.sql`
        SELECT
          ce."type"::text AS "type",
          ce."category" AS "category",
          COUNT(*)::int AS "count",
          COALESCE(SUM(ce."amount"), 0)::double precision AS "amount"
        FROM "CashEntry" ce
        WHERE ce."createdAt" >= ${rangeStart}
          AND ce."status" = 'ACTIVE'::"CashEntryStatus"
          ${cashBranchFilter}
        GROUP BY ce."type", ce."category"
        ORDER BY "amount" DESC, ce."type" ASC, ce."category" ASC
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
        WHERE o."createdAt" >= ${rangeStart}
          AND o."status" <> 'CANCELLED'::"OrderStatus"
          ${orderBranchFilter}
          ${channelSqlFilter}
        GROUP BY t."name"
        ORDER BY "revenue" DESC, "orders" DESC
        LIMIT 20
      `),
    ]);

    const orderAgg = orderRows[0] ?? {
      totalOrders: 0,
      paidOrders: 0,
      unpaidOrders: 0,
      partialOrders: 0,
      cancelledOrders: 0,
      revenue: 0,
      totalDebt: 0,
      grossSales: 0,
      discounts: 0,
      pointsDiscount: 0,
      taxTotal: 0,
    };
    const revenue = Math.round(toNumber(orderAgg.revenue, 0));
    const orders = Math.round(toNumber(orderAgg.totalOrders, 0));
    const paidOrders = Math.round(toNumber(orderAgg.paidOrders, 0));
    const unpaidOrders = Math.round(toNumber(orderAgg.unpaidOrders, 0));
    const partialOrders = Math.round(toNumber(orderAgg.partialOrders, 0));
    const cancelledOrders = Math.round(toNumber(orderAgg.cancelledOrders, 0));
    const collectedOrderCount = paidOrders + partialOrders;
    const avgTicketSize = collectedOrderCount > 0 ? Math.round(revenue / collectedOrderCount) : 0;

    const grossSales = Math.round(toNumber(orderAgg.grossSales, 0));
    const discounts = Math.round(toNumber(orderAgg.discounts, 0));
    const pointsDiscount = Math.round(toNumber(orderAgg.pointsDiscount, 0));
    const taxTotal = Math.round(toNumber(orderAgg.taxTotal, 0));
    const refunds = Math.round(toNumber(refundRows[0]?.refunds, 0));

    const cogs = Math.round(toNumber(inventoryCostRows[0]?.cogs, 0));
    const wasteCost = Math.round(toNumber(inventoryCostRows[0]?.wasteCost, 0));
    const netRevenue = revenue;
    const grossProfit = netRevenue - cogs;
    const grossMarginPct = netRevenue > 0 ? Number(((grossProfit / netRevenue) * 100).toFixed(2)) : 0;

    const expenseBreakdown = expenseBreakdownRows.map((row) => ({
      category: row.category,
      amount: Math.round(toNumber(row.amount, 0)),
    }));
    const operatingExpenses = expenseBreakdown.reduce((sum, item) => sum + item.amount, 0);
    const netProfit = grossProfit - operatingExpenses - wasteCost;
    const netMarginPct = netRevenue > 0 ? Number(((netProfit / netRevenue) * 100).toFixed(2)) : 0;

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

    const topItems = productRows.slice(0, topLimit).map((entry) => ({
      productId: entry.productId,
      name: entry.name,
      qty: roundQty(entry.qty),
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

    const dishProfitability = dishProfitabilityRows.map((row) => {
      const itemRevenue = Math.round(toNumber(row.revenue, 0));
      const estimatedCogs = Math.round(toNumber(row.estimatedCogs, 0));
      const itemGrossProfit = itemRevenue - estimatedCogs;
      const itemGrossMarginPct =
        itemRevenue > 0 ? Number(((itemGrossProfit / itemRevenue) * 100).toFixed(2)) : 0;

      return {
        productId: row.productId,
        name: row.name,
        categoryName: row.categoryName,
        unit: row.unit,
        qtySold: roundQty(row.qtySold),
        revenue: itemRevenue,
        estimatedCogs,
        grossProfit: itemGrossProfit,
        grossMarginPct: itemGrossMarginPct,
      };
    });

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

    const topTables = topTableRows.map((row) => ({
      tableName: row.tableName,
      orders: Math.round(toNumber(row.orders, 0)),
      revenue: Math.round(toNumber(row.revenue, 0)),
    }));

    const pnl = {
      grossSales,
      discounts,
      pointsDiscount,
      refunds,
      netRevenue,
      cogs,
      grossProfit,
      grossMarginPct,
      operatingExpenses,
      wasteCost,
      netProfit,
      netMarginPct,
      expenseBreakdown,
    };

    const endOfDay = {
      sales: {
        revenue,
        orders,
        paidOrders,
        cancelledOrders,
        refunds,
        avgTicketSize,
        totalDiscount: discounts,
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
        channels: channelMix,
        topTables,
      },
    };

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
        dishProfitability,
        pnl,
        endOfDay,
      },
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.reports.summary.GET");
  }
}
