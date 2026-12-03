import { AttendanceStatus, Prisma, Role, ShiftStatus } from "@prisma/client";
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

const WEEKDAY_LABELS: Record<number, string> = {
  1: "Thứ 2",
  2: "Thứ 3",
  3: "Thứ 4",
  4: "Thứ 5",
  5: "Thứ 6",
  6: "Thứ 7",
  7: "CN",
};

type OrderAggRow = {
  orderCount: number;
  paidOrderCount: number;
  unpaidOrderCount: number;
  partialOrderCount: number;
  totalRevenue: number;
  totalDebt: number;
  discountTotal: number;
  taxTotal: number;
  activeGuests: number;
};

type ReturnsAggRow = {
  returnsCount: number;
  returnsAmount: number;
};

type DayBucketRow = {
  dateKey: string;
  orders: number;
  guests: number;
  revenue: number;
};

type HourBucketRow = {
  hour: number;
  orders: number;
  guests: number;
  revenue: number;
};

type WeekdayBucketRow = {
  isoDow: number;
  orders: number;
  guests: number;
  revenue: number;
};

type ChannelMixRow = {
  channel: string;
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
  categoryName: string;
  productType: string;
  unit: string;
  qty: number;
  amount: number;
  estimatedCogs: number;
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

type LowStockAlertRow = {
  materialId: string;
  materialName: string;
  materialUnit: string;
  branchName: string;
  quantity: number;
  minThreshold: number;
};

type FraudCountRow = {
  printAnomalies: number;
  printAnomalyAmount: number;
  postSendVoids: number;
  postSendVoidAmount: number;
  noSaleDrawer: number;
};

type VoidReasonAggRow = {
  reason: string;
  count: number;
  amount: number;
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
    const cashBranchFilter = scopedBranchId
      ? Prisma.sql`AND ce."branchId" = ${scopedBranchId}`
      : Prisma.empty;

    const [
      orderAggRows,
      returnsAggRows,
      dayBucketRows,
      hourBucketRows,
      weekdayBucketRows,
      channelMixRows,
      tableRows,
      paymentMixRows,
      topProductRows,
      cogsRows,
      shiftRows,
      lowStockRows,
      nearExpiryRows,
      fraudRows,
      voidReasonRows,
      openShifts,
      todayAttendanceLogs,
      lowStockItems,
      nearExpiryBatches,
      debtAlertCustomers,
      recentAuditLogs,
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
          COALESCE(SUM(o."debtAmount"), 0)::double precision AS "totalDebt",
          COALESCE(SUM(
            CASE
              WHEN o."paymentStatus" IN ('PAID'::"PayStatus", 'PARTIAL'::"PayStatus")
                THEN (
                  CASE
                    WHEN jsonb_typeof(o."pricing"->'totalDiscount') = 'number'
                      THEN (o."pricing"->>'totalDiscount')::double precision
                    WHEN (o."pricing"->>'totalDiscount') ~ '^-?[0-9]+([.][0-9]+)?$'
                      THEN (o."pricing"->>'totalDiscount')::double precision
                    ELSE 0
                  END
                ) + o."pointsDiscount"::double precision
              ELSE 0
            END
          ), 0)::double precision AS "discountTotal",
          COALESCE(SUM(
            CASE
              WHEN o."paymentStatus" IN ('PAID'::"PayStatus", 'PARTIAL'::"PayStatus")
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
          ), 0)::double precision AS "taxTotal",
          COALESCE(SUM(o."guestCount") FILTER (
            WHERE o."status" IN ('PENDING'::"OrderStatus", 'PREPARING'::"OrderStatus", 'SERVED'::"OrderStatus")
              AND o."paymentStatus" <> 'PAID'::"PayStatus"
          ), 0)::int AS "activeGuests"
        FROM "Order" o
        WHERE o."createdAt" >= ${rangeStart}
          AND o."status" <> 'CANCELLED'::"OrderStatus"
          ${orderBranchFilter}
      `),

      prisma.$queryRaw<ReturnsAggRow[]>(Prisma.sql`
        SELECT
          COUNT(*)::int AS "returnsCount",
          COALESCE(SUM(ce."amount"), 0)::double precision AS "returnsAmount"
        FROM "CashEntry" ce
        WHERE ce."createdAt" >= ${rangeStart}
          AND ce."type" = 'EXPENSE'::"CashEntryType"
          AND ce."status" = 'ACTIVE'::"CashEntryStatus"
          AND ce."orderId" IS NOT NULL
          ${cashBranchFilter}
      `),

      prisma.$queryRaw<DayBucketRow[]>(Prisma.sql`
        SELECT
          TO_CHAR(o."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') AS "dateKey",
          COUNT(*)::int AS "orders",
          COALESCE(SUM(GREATEST(COALESCE(o."guestCount", 1), 1)), 0)::int AS "guests",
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
          COALESCE(SUM(GREATEST(COALESCE(o."guestCount", 1), 1)), 0)::int AS "guests",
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

      prisma.$queryRaw<WeekdayBucketRow[]>(Prisma.sql`
        SELECT
          EXTRACT(ISODOW FROM (o."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh'))::int AS "isoDow",
          COUNT(*)::int AS "orders",
          COALESCE(SUM(GREATEST(COALESCE(o."guestCount", 1), 1)), 0)::int AS "guests",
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
        ORDER BY "revenue" DESC, "orders" DESC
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
        WITH RECURSIVE sold_by_variant AS (
          SELECT
            o."branchId" AS "branchId",
            oi."variantId" AS "variantId",
            p."id" AS "productId",
            p."name" AS "name",
            c."name" AS "categoryName",
            p."productType"::text AS "productType",
            p."unit" AS "unit",
            COALESCE(SUM(oi."quantity"), 0)::double precision AS "qty",
            COALESCE(SUM(oi."quantity" * oi."unitPrice"), 0)::double precision AS "amount"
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
          GROUP BY o."branchId", oi."variantId", p."id", p."name", c."name", p."productType", p."unit"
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
          sv."productType" AS "productType",
          sv."unit" AS "unit",
          COALESCE(SUM(sv."qty"), 0)::double precision AS "qty",
          COALESCE(SUM(sv."amount"), 0)::double precision AS "amount",
          COALESCE(SUM(sv."qty" * COALESCE(vuc."unitCogs", 0)), 0)::double precision AS "estimatedCogs"
        FROM sold_by_variant sv
        LEFT JOIN variant_unit_cogs vuc
          ON vuc."branchId" = sv."branchId" AND vuc."variantId" = sv."variantId"
        GROUP BY sv."productId", sv."name", sv."categoryName", sv."productType", sv."unit"
        ORDER BY "amount" DESC, "qty" DESC
        LIMIT 10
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
            SELECT COALESCE(SUM(bpl."orderTotalAtPrint"), 0)::double precision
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
          ) AS "printAnomalyAmount",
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
            SELECT COALESCE(SUM(oi."quantity" * oi."unitPrice"), 0)::double precision
            FROM "OrderItem" oi
            INNER JOIN "Order" o ON o."id" = oi."orderId"
            WHERE oi."status" = 'CANCELLED'::"ItemStatus"
              AND oi."voidedAt" IS NOT NULL
              AND oi."voidedAt" >= ${rangeStart}
              ${orderBranchFilter}
          ) AS "postSendVoidAmount",
          (
            SELECT COUNT(*)::int
            FROM "CashDrawerEvent" cde
            WHERE cde."createdAt" >= ${rangeStart}
              AND cde."type" = 'NO_SALE'::"CashDrawerEventType"
              ${drawerBranchFilter}
          ) AS "noSaleDrawer"
      `),

      prisma.$queryRaw<VoidReasonAggRow[]>(Prisma.sql`
        SELECT
          COALESCE(vr."label", 'Không rõ lý do') AS "reason",
          COUNT(*)::int AS "count",
          COALESCE(SUM(oi."quantity" * oi."unitPrice"), 0)::double precision AS "amount"
        FROM "OrderItem" oi
        INNER JOIN "Order" o ON o."id" = oi."orderId"
        LEFT JOIN "VoidReason" vr ON vr."id" = oi."voidReasonId"
        WHERE oi."status" = 'CANCELLED'::"ItemStatus"
          AND oi."voidedAt" IS NOT NULL
          AND oi."voidedAt" >= ${rangeStart}
          ${orderBranchFilter}
        GROUP BY 1
        ORDER BY "count" DESC, "amount" DESC
        LIMIT 5
      `),

      prisma.shift.findMany({
        where: {
          status: ShiftStatus.OPEN,
          ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
        },
        select: {
          id: true,
          openedAt: true,
          branch: { select: { name: true } },
          openedBy: {
            select: {
              id: true,
              name: true,
              role: { select: { name: true } },
            },
          },
        },
        orderBy: { openedAt: "desc" },
        take: 10,
      }),

      prisma.attendanceLog.findMany({
        where: {
          ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
          OR: [{ workDate: { gte: todayStart } }, { checkOutAt: null }],
        },
        select: {
          id: true,
          userId: true,
          checkInAt: true,
          checkOutAt: true,
          lateMinutes: true,
          status: true,
          branch: { select: { name: true } },
          user: {
            select: {
              id: true,
              name: true,
              role: { select: { name: true } },
            },
          },
        },
        orderBy: { checkInAt: "desc" },
        take: 15,
      }),

      prisma.$queryRaw<LowStockAlertRow[]>(Prisma.sql`
        SELECT
          m."id" AS "materialId",
          m."name" AS "materialName",
          m."unit" AS "materialUnit",
          b."name" AS "branchName",
          ib."quantity"::double precision AS "quantity",
          ib."minThreshold"::double precision AS "minThreshold"
        FROM "InventoryBalance" ib
        INNER JOIN "Material" m ON m."id" = ib."materialId"
        INNER JOIN "Branch" b ON b."id" = ib."branchId"
        WHERE ib."minThreshold" > 0
          AND ib."quantity" <= ib."minThreshold"
          ${balanceBranchFilter}
        ORDER BY (ib."minThreshold" - ib."quantity") DESC, ib."quantity" ASC
        LIMIT 5
      `),

      prisma.stockBatch.findMany({
        where: {
          ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
          remainingQty: { gt: 0 },
          expiryDate: { lte: nearExpiryCutoff },
        },
        select: {
          id: true,
          remainingQty: true,
          expiryDate: true,
          branch: { select: { name: true } },
          material: { select: { name: true, unit: true } },
        },
        orderBy: { expiryDate: "asc" },
        take: 5,
      }),

      prisma.customer.findMany({
        where: {
          ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
          debt: { gt: 0 },
        },
        select: {
          id: true,
          name: true,
          phone: true,
          debt: true,
          creditLimit: true,
          debtDueDate: true,
          branch: { select: { name: true } },
        },
        orderBy: { debt: "desc" },
        take: 25,
      }),

      prisma.auditLog.findMany({
        where: scopedBranchId ? { branchId: scopedBranchId } : undefined,
        select: {
          id: true,
          action: true,
          entity: true,
          entityId: true,
          createdAt: true,
          user: { select: { name: true } },
          branch: { select: { name: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 8,
      }),
    ]);

    const orderAgg = orderAggRows[0] ?? {
      orderCount: 0,
      paidOrderCount: 0,
      unpaidOrderCount: 0,
      partialOrderCount: 0,
      totalRevenue: 0,
      totalDebt: 0,
      discountTotal: 0,
      taxTotal: 0,
      activeGuests: 0,
    };
    const returnsAgg = returnsAggRows[0] ?? { returnsCount: 0, returnsAmount: 0 };
    const tableAgg = tableRows[0] ?? { totalTables: 0, occupiedTables: 0 };
    const cogs = Math.round(toNumber(cogsRows[0]?.cogs, 0));
    const shiftAgg = shiftRows[0] ?? {
      totalVariance: 0,
      varianceShiftCount: 0,
      closedShiftCount: 0,
    };
    const fraudAgg = fraudRows[0] ?? {
      printAnomalies: 0,
      printAnomalyAmount: 0,
      postSendVoids: 0,
      postSendVoidAmount: 0,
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

    const dayMap = new Map<string, { revenue: number; orders: number; guests: number }>();
    for (const row of dayBucketRows) {
      dayMap.set(row.dateKey, {
        revenue: Math.round(toNumber(row.revenue, 0)),
        orders: Math.round(toNumber(row.orders, 0)),
        guests: Math.round(toNumber(row.guests, 0)),
      });
    }

    const revenueByDay: Array<{
      day: string;
      date: string;
      revenue: number;
      orders: number;
      guests: number;
    }> = [];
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
        guests: bucket?.guests ?? 0,
      });
    }

    const hourMap = new Map<number, { revenue: number; orders: number; guests: number }>();
    for (const row of hourBucketRows) {
      hourMap.set(Math.round(toNumber(row.hour, 0)), {
        revenue: Math.round(toNumber(row.revenue, 0)),
        orders: Math.round(toNumber(row.orders, 0)),
        guests: Math.round(toNumber(row.guests, 0)),
      });
    }

    const revenueByHour: Array<{ hour: string; revenue: number; orders: number; guests: number }> = [];
    for (let h = 0; h < 24; h += 1) {
      const bucket = hourMap.get(h);
      revenueByHour.push({
        hour: `${String(h).padStart(2, "0")}:00`,
        revenue: bucket?.revenue ?? 0,
        orders: bucket?.orders ?? 0,
        guests: bucket?.guests ?? 0,
      });
    }

    const weekdayMap = new Map<number, { revenue: number; orders: number; guests: number }>();
    for (const row of weekdayBucketRows) {
      weekdayMap.set(Math.round(toNumber(row.isoDow, 1)), {
        revenue: Math.round(toNumber(row.revenue, 0)),
        orders: Math.round(toNumber(row.orders, 0)),
        guests: Math.round(toNumber(row.guests, 0)),
      });
    }
    const revenueByWeekday: Array<{
      weekday: string;
      isoDow: number;
      revenue: number;
      orders: number;
      guests: number;
    }> = [];
    for (let dow = 1; dow <= 7; dow += 1) {
      const bucket = weekdayMap.get(dow);
      revenueByWeekday.push({
        weekday: WEEKDAY_LABELS[dow] ?? `T${dow + 1}`,
        isoDow: dow,
        revenue: bucket?.revenue ?? 0,
        orders: bucket?.orders ?? 0,
        guests: bucket?.guests ?? 0,
      });
    }

    const channelMix = channelMixRows.map((row) => ({
      channel: row.channel,
      orders: Math.round(toNumber(row.orders, 0)),
      revenue: Math.round(toNumber(row.revenue, 0)),
    }));

    const paymentMethodMix = paymentMixRows.map((row) => ({
      method: row.method,
      count: Math.round(toNumber(row.count, 0)),
      amount: Math.round(toNumber(row.amount, 0)),
    }));

    const topProducts = topProductRows.map((row) => {
      const amount = Math.round(toNumber(row.amount, 0));
      const estimatedCogs = Math.round(toNumber(row.estimatedCogs, 0));
      const profit = amount - estimatedCogs;
      const marginPct = amount > 0 ? Number(((profit / amount) * 100).toFixed(1)) : 0;
      return {
        productId: row.productId,
        name: row.name,
        categoryName: row.categoryName,
        productType: row.productType || "STANDARD",
        unit: row.unit,
        qty: Math.round(toNumber(row.qty, 0)),
        amount,
        estimatedCogs,
        grossProfit: profit,
        marginPct,
      };
    });

    const shiftVariance = Math.round(toNumber(shiftAgg.totalVariance, 0));
    const varianceShiftCount = Math.round(toNumber(shiftAgg.varianceShiftCount, 0));
    const closedShiftCount = Math.round(toNumber(shiftAgg.closedShiftCount, 0));
    const lowStockCount = Math.round(toNumber(lowStockRows[0]?.cnt, 0));
    const nearExpiryCount = Math.round(toNumber(nearExpiryRows[0]?.cnt, 0));
    const fraudAlertCount =
      Math.round(toNumber(fraudAgg.printAnomalies, 0)) +
      Math.round(toNumber(fraudAgg.postSendVoids, 0)) +
      Math.round(toNumber(fraudAgg.noSaleDrawer, 0));

    // Row 4: Staff in shift (AttendanceLogs merged with active open Shifts)
    const staffInShiftMap = new Map<
      string,
      {
        userId: string;
        name: string;
        role: string;
        branchName: string;
        checkInAt: string;
        lateMinutes: number;
        workedMinutes: number;
        status: string;
      }
    >();

    for (const log of todayAttendanceLogs) {
      const startTs = log.checkInAt ? log.checkInAt.getTime() : now.getTime();
      const endTs = log.checkOutAt ? log.checkOutAt.getTime() : now.getTime();
      const workedMinutes = Math.max(0, Math.round((endTs - startTs) / 60000));
      staffInShiftMap.set(log.userId, {
        userId: log.userId,
        name: log.user.name || "Nhân viên",
        role: log.user.role.name,
        branchName: log.branch.name,
        checkInAt: (log.checkInAt ?? now).toISOString(),
        lateMinutes: log.lateMinutes,
        workedMinutes,
        status: log.checkOutAt
          ? "CHECKED_OUT"
          : log.status === AttendanceStatus.LATE || log.status === AttendanceStatus.LATE_AND_EARLY
            ? "LATE"
            : "ACTIVE",
      });
    }

    for (const s of openShifts) {
      if (staffInShiftMap.has(s.openedBy.id)) continue;
      const workedMinutes = Math.max(0, Math.round((now.getTime() - s.openedAt.getTime()) / 60000));
      staffInShiftMap.set(s.openedBy.id, {
        userId: s.openedBy.id,
        name: s.openedBy.name || "Thu ngân ca",
        role: s.openedBy.role.name,
        branchName: s.branch.name,
        checkInAt: s.openedAt.toISOString(),
        lateMinutes: 0,
        workedMinutes,
        status: "SHIFT_OPEN",
      });
    }

    const staffInShift = [...staffInShiftMap.values()];

    // Row 4: Smart alerts
    const smartAlerts: Array<{
      id: string;
      type: "LOW_STOCK" | "NEAR_EXPIRY" | "OVERDUE_DEBT" | "FRAUD";
      severity: "warning" | "danger";
      title: string;
      detail: string;
      href: string;
    }> = [];

    for (const item of lowStockItems) {
      const qty = toNumber(item.quantity, 0);
      const minThreshold = toNumber(item.minThreshold, 0);
      smartAlerts.push({
        id: `low-${item.materialId}-${item.branchName}`,
        type: "LOW_STOCK",
        severity: qty <= 0 ? "danger" : "warning",
        title: `Sắp hết: ${item.materialName}`,
        detail: `${item.branchName} · Còn ${qty} / tối thiểu ${minThreshold} ${item.materialUnit}`,
        href: "/admin/inventory",
      });
    }

    for (const batch of nearExpiryBatches) {
      const expStr = batch.expiryDate
        ? batch.expiryDate.toLocaleDateString("vi-VN", { timeZone: VN_TIMEZONE })
        : "";
      smartAlerts.push({
        id: `exp-${batch.id}`,
        type: "NEAR_EXPIRY",
        severity: "warning",
        title: `Cận hạn: ${batch.material.name}`,
        detail: `${batch.branch.name} · Còn ${toNumber(batch.remainingQty, 0)} ${batch.material.unit} · HSD ${expStr}`,
        href: "/admin/inventory",
      });
    }

    let overdueDebtCount = 0;
    for (const cust of debtAlertCustomers) {
      const debt = toNumber(cust.debt, 0);
      const isOverdue = Boolean(cust.debtDueDate && cust.debtDueDate.getTime() <= now.getTime());
      const isOverLimit = Boolean(cust.creditLimit && cust.creditLimit > 0 && debt > cust.creditLimit);
      if (isOverdue || isOverLimit) {
        overdueDebtCount += 1;
        if (smartAlerts.length < 12) {
          smartAlerts.push({
            id: `debt-${cust.id}`,
            type: "OVERDUE_DEBT",
            severity: "danger",
            title: `Công nợ cảnh báo: ${cust.name}`,
            detail: `${cust.branch.name} · Nợ ${debt.toLocaleString("vi-VN")}đ${isOverdue ? " (Quá hạn)" : " (Vượt hạn mức)"}`,
            href: "/admin/customers",
          });
        }
      }
    }

    if (fraudAlertCount > 0) {
      smartAlerts.unshift({
        id: "fraud-summary",
        type: "FRAUD",
        severity: "danger",
        title: `${fraudAlertCount} cảnh báo kiểm toán vận hành`,
        detail: `Hủy món: ${fraudAgg.postSendVoids} · In tạm tính bất thường: ${fraudAgg.printAnomalies} · Mở két: ${fraudAgg.noSaleDrawer}`,
        href: "/admin/audit",
      });
    }

    const recentActivity = recentAuditLogs.map((log) => ({
      id: log.id,
      action: log.action,
      entity: log.entity,
      entityId: log.entityId,
      userName: log.user?.name || "Hệ thống",
      branchName: log.branch?.name || "HQ",
      createdAt: log.createdAt.toISOString(),
    }));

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
        discountTotal: Math.round(toNumber(orderAgg.discountTotal, 0)),
        taxTotal: Math.round(toNumber(orderAgg.taxTotal, 0)),
        returnsCount: Math.round(toNumber(returnsAgg.returnsCount, 0)),
        returnsAmount: Math.round(toNumber(returnsAgg.returnsAmount, 0)),
        activeGuests: Math.round(toNumber(orderAgg.activeGuests, 0)),
        cogs,
        grossProfit,
        grossMarginPct,
        shiftVariance,
        varianceShiftCount,
        closedShiftCount,
        lowStockCount,
        nearExpiryCount,
        fraudAlertCount,
        overdueDebtCount,
        occupancyRate,
        totalTables,
        occupiedTables,
        revenueByDay,
        revenueByHour,
        revenueByWeekday,
        channelMix,
        paymentMethodMix,
        topProducts,
        voidBreakdown: {
          postSendVoids: Math.round(toNumber(fraudAgg.postSendVoids, 0)),
          postSendVoidAmount: Math.round(toNumber(fraudAgg.postSendVoidAmount, 0)),
          afterPreBillAnomalies: Math.round(toNumber(fraudAgg.printAnomalies, 0)),
          afterPreBillAnomalyAmount: Math.round(toNumber(fraudAgg.printAnomalyAmount, 0)),
          noSaleDrawerCount: Math.round(toNumber(fraudAgg.noSaleDrawer, 0)),
          topVoidReasons: voidReasonRows.map((r) => ({
            reason: r.reason,
            count: Math.round(toNumber(r.count, 0)),
            amount: Math.round(toNumber(r.amount, 0)),
          })),
        },
        staffInShift,
        smartAlerts: smartAlerts.slice(0, 10),
        recentActivity,
      },
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.stats.GET");
  }
}
