import {
  CampaignStatus,
  DeliveryLogStatus,
  MarketingChannel,
  MarketingSegment,
  OrderStatus,
  PayStatus,
  TransactionType,
} from "@prisma/client";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { toNumber } from "@/lib/format";
import {
  classifyMenuEngineering,
  computeCustomerRfm,
} from "@/lib/analytics/forecast";
import {
  handleAdminApiError,
  parseRangeParam,
  resolveScopedBranchId,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const guard = await requirePermission("report.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      guard.auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;

    const range = parseRangeParam(url.searchParams.get("range") ?? "30d");
    const days = range === "today" ? 1 : range === "7d" ? 7 : 30;
    const since = new Date(Date.now() - days * 86400_000);

    const [orders, tables, customers] = await Promise.all([
      prisma.order.findMany({
        where: {
          branchId: branchScope.branchId,
          status: { not: OrderStatus.CANCELLED },
          paymentStatus: { in: [PayStatus.PAID, PayStatus.PARTIAL] },
          createdAt: { gte: since },
        },
        include: {
          table: { select: { id: true, name: true, group: true, capacity: true } },
          items: {
            where: { status: { not: "CANCELLED" } },
            include: {
              variant: {
                select: {
                  id: true,
                  productId: true,
                  product: {
                    select: {
                      id: true,
                      name: true,
                      category: { select: { name: true } },
                    },
                  },
                },
              },
            },
          },
        },
        take: 1000,
      }),
      prisma.table.findMany({
        where: { branchId: branchScope.branchId },
        select: { id: true, name: true, group: true, capacity: true },
        orderBy: [{ group: "asc" }, { name: "asc" }],
      }),
      prisma.customer.findMany({
        where: { branchId: branchScope.branchId },
        include: {
          orders: {
            where: {
              status: { not: OrderStatus.CANCELLED },
              paymentStatus: { in: [PayStatus.PAID, PayStatus.PARTIAL] },
            },
            select: { totalAmount: true, createdAt: true },
            orderBy: { createdAt: "desc" },
          },
        },
        take: 500,
      }),
    ]);

    // Estimate unit COGS from recent SALE/PURCHASE transactions by product/material via BOM
    const boms = await prisma.bOM.findMany({
      where: { materialId: { not: null } },
      select: {
        variantId: true,
        quantity: true,
        material: {
          select: {
            stockBatches: {
              where: { branchId: branchScope.branchId },
              orderBy: { receivedDate: "desc" },
              take: 1,
              select: { unitCost: true },
            },
          },
        },
      },
    });
    const variantCostMap = new Map<string, number>();
    for (const b of boms) {
      const unitCost = toNumber(b.material?.stockBatches[0]?.unitCost, 0);
      const addCost = toNumber(b.quantity, 0) * unitCost;
      variantCostMap.set(b.variantId, (variantCostMap.get(b.variantId) ?? 0) + addCost);
    }

    // Aggregate menu items
    const productAgg = new Map<
      string,
      {
        productId: string;
        name: string;
        categoryName: string;
        qtySold: number;
        revenue: number;
        cogs: number;
      }
    >();

    // Aggregate table stats
    const tableAgg = new Map<
      string,
      { tableId: string; tableName: string; group: string; capacity: number; orders: number; revenue: number; totalMins: number }
    >();
    for (const t of tables) {
      tableAgg.set(t.id, {
        tableId: t.id,
        tableName: t.name,
        group: t.group,
        capacity: t.capacity,
        orders: 0,
        revenue: 0,
        totalMins: 0,
      });
    }

    for (const ord of orders) {
      const ordRev = Math.round(toNumber(ord.totalAmount, 0));
      if (ord.tableId && tableAgg.has(ord.tableId)) {
        const entry = tableAgg.get(ord.tableId)!;
        entry.orders += 1;
        entry.revenue += ordRev;
        entry.totalMins += Math.max(
          15,
          Math.min(360, Math.round((ord.updatedAt.getTime() - ord.createdAt.getTime()) / 60_000)),
        );
      }

      for (const item of ord.items) {
        const pid = item.variant.product.id;
        const qty = toNumber(item.quantity, 0);
        const lineRev = Math.round(toNumber(item.unitPrice, 0) * qty);
        const estUnitCost = variantCostMap.get(item.variant.id) ?? Math.round(toNumber(item.unitPrice, 0) * 0.35);
        const cur = productAgg.get(pid) ?? {
          productId: pid,
          name: item.variant.product.name,
          categoryName: item.variant.product.category.name,
          qtySold: 0,
          revenue: 0,
          cogs: 0,
        };
        cur.qtySold += qty;
        cur.revenue += lineRev;
        cur.cogs += Math.round(estUnitCost * qty);
        productAgg.set(pid, cur);
      }
    }

    const menuEngineering = classifyMenuEngineering([...productAgg.values()]);
    const tableEfficiency = [...tableAgg.values()]
      .map((t) => ({
        ...t,
        avgDurationMinutes: t.orders > 0 ? Math.round(t.totalMins / t.orders) : 0,
        revenuePerOrder: t.orders > 0 ? Math.round(t.revenue / t.orders) : 0,
      }))
      .sort((a, b) => b.revenue - a.revenue);

    const rfmRows = computeCustomerRfm(
      customers.map((c) => ({
        customerId: c.id,
        name: c.name,
        phone: c.phone,
        group: c.group,
        orderCount: c.orders.length,
        totalSpent: c.orders.reduce((s, o) => s + Math.round(toNumber(o.totalAmount, 0)), 0),
        lastOrderAt: c.orders[0]?.createdAt ?? null,
      })),
    );

    const rfmSummary = {
      CHAMPION: rfmRows.filter((r) => r.segment === "CHAMPION").length,
      LOYAL: rfmRows.filter((r) => r.segment === "LOYAL").length,
      PROMISING: rfmRows.filter((r) => r.segment === "PROMISING").length,
      AT_RISK: rfmRows.filter((r) => r.segment === "AT_RISK").length,
      NEW: rfmRows.filter((r) => r.segment === "NEW").length,
    };

    // Unused enum references kept tidy for TS if needed
    void TransactionType.SALE;
    void CampaignStatus.DRAFT;
    void DeliveryLogStatus.SENT;
    void MarketingChannel.ZALO_ZNS;
    void MarketingSegment.VIP;

    return Response.json({
      range,
      menuEngineering,
      tableEfficiency,
      rfm: {
        summary: rfmSummary,
        customers: rfmRows.slice(0, 100),
      },
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.reports.deep.GET");
  }
}
