import { OrderStatus, PaymentStatus, PayStatus, Prisma, SaleChannel } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { toNumber } from "@/lib/format";
import {
  handleAdminApiError,
  parsePagination,
  resolveScopedBranchId,
} from "@/app/api/admin/_helpers";
import { extractPricingRecord } from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

function parseDateBound(raw: string | null, boundary: "start" | "end"): Date | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? boundary === "start"
      ? `${trimmed}T00:00:00.000+07:00`
      : `${trimmed}T23:59:59.999+07:00`
    : trimmed;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatChannelLabel(channel: SaleChannel): string {
  switch (channel) {
    case SaleChannel.TAKE_AWAY:
      return "Mang đi";
    case SaleChannel.DELIVERY:
      return "Giao hàng";
    case SaleChannel.DINE_IN:
    default:
      return "Tại quán";
  }
}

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

    const branchId = branchScope.branchId;
    const { page, pageSize, skip, take } = parsePagination(request, 50, 200);
    const q = url.searchParams.get("q")?.trim() ?? "";
    const statusParam = url.searchParams.get("status")?.trim().toUpperCase() ?? "ALL";
    const channelParam = url.searchParams.get("channel")?.trim().toUpperCase() ?? "ALL";
    const fromDate = parseDateBound(url.searchParams.get("from"), "start");
    const toDate = parseDateBound(url.searchParams.get("to"), "end");
    const includeEligible = url.searchParams.get("includeEligible") === "1";

    const andWhere: Prisma.OrderWhereInput[] = [
      { branchId },
      { status: OrderStatus.CANCELLED },
    ];

    if (statusParam === "REFUNDED") {
      andWhere.push({
        payments: { some: { status: PaymentStatus.REFUNDED } },
      });
    } else if (statusParam === "CANCELLED_ONLY") {
      andWhere.push({
        payments: { none: { status: PaymentStatus.REFUNDED } },
      });
    } else {
      andWhere.push({
        OR: [
          { payments: { some: { status: PaymentStatus.REFUNDED } } },
          { paymentStatus: { in: [PayStatus.PAID, PayStatus.PARTIAL] } },
          { note: { contains: "Hoàn", mode: "insensitive" } },
        ],
      });
    }

    if (channelParam !== "ALL" && channelParam in SaleChannel) {
      andWhere.push({ channel: channelParam as SaleChannel });
    }

    if (fromDate || toDate) {
      andWhere.push({
        updatedAt: {
          ...(fromDate ? { gte: fromDate } : {}),
          ...(toDate ? { lte: toDate } : {}),
        },
      });
    }

    if (q) {
      andWhere.push({
        OR: [
          { id: { contains: q, mode: "insensitive" } },
          { note: { contains: q, mode: "insensitive" } },
          { customer: { name: { contains: q, mode: "insensitive" } } },
          { customer: { phone: { contains: q, mode: "insensitive" } } },
          { table: { name: { contains: q, mode: "insensitive" } } },
        ],
      });
    }

    const where: Prisma.OrderWhereInput = { AND: andWhere };

    const [orders, total, refundRowsForAgg] = await Promise.all([
      prisma.order.findMany({
        where,
        include: {
          table: { select: { id: true, name: true } },
          customer: { select: { id: true, code: true, name: true, phone: true } },
          user: { select: { id: true, name: true } },
          items: {
            include: {
              variant: {
                select: {
                  sku: true,
                  name: true,
                  product: { select: { name: true, unit: true } },
                },
              },
            },
          },
          payments: {
            select: { id: true, provider: true, status: true, amount: true, createdAt: true },
          },
          cashEntries: {
            where: { status: "ACTIVE" },
            select: { id: true, code: true, type: true, amount: true, note: true },
          },
        },
        orderBy: [{ updatedAt: "desc" }],
        skip,
        take,
      }),
      prisma.order.count({ where }),
      prisma.order.findMany({
        where,
        select: {
          id: true,
          totalAmount: true,
          pricing: true,
          payments: { select: { status: true, amount: true } },
        },
      }),
    ]);

    let totalRefundedAmount = 0;
    let refundedCount = 0;
    let restoredStockCount = 0;

    for (const row of refundRowsForAgg) {
      const refundedAmt = row.payments
        .filter((p) => p.status === PaymentStatus.REFUNDED)
        .reduce((sum, p) => sum + Math.round(toNumber(p.amount, 0)), 0);
      const pricing = extractPricingRecord(row.pricing);
      if (refundedAmt > 0 || pricing.refundedAt) {
        refundedCount += 1;
        totalRefundedAmount += refundedAmt > 0 ? refundedAmt : Math.round(toNumber(row.totalAmount, 0));
      }
      if (pricing.refundRestoredInventory === true) {
        restoredStockCount += 1;
      }
    }

    const serialized = orders.map((o) => {
      const pricing = extractPricingRecord(o.pricing);
      const refundedPayments = o.payments.filter((p) => p.status === PaymentStatus.REFUNDED);
      const refundedAmount = refundedPayments.reduce(
        (sum, p) => sum + Math.round(toNumber(p.amount, 0)),
        0,
      );
      const orderTotal = Math.round(toNumber(o.totalAmount, 0));
      const isRefunded = refundedPayments.length > 0 || Boolean(pricing.refundedAt);
      const returnCode = `TH-${o.id.slice(0, 8).toUpperCase()}`;
      const invoiceCode = `HD-${o.id.slice(0, 8).toUpperCase()}`;
      return {
        id: o.id,
        returnCode,
        invoiceCode,
        branchId: o.branchId,
        createdAt: o.createdAt.toISOString(),
        returnedAt:
          typeof pricing.refundedAt === "string"
            ? pricing.refundedAt
            : o.updatedAt.toISOString(),
        channel: o.channel,
        channelLabel: formatChannelLabel(o.channel),
        tableName: o.table?.name ?? formatChannelLabel(o.channel),
        customerName: o.customer?.name ?? "Khách lẻ",
        customerPhone: o.customer?.phone ?? "",
        staffName: o.user?.name ?? "Thu ngân",
        orderTotal,
        refundedAmount: refundedAmount > 0 ? refundedAmount : isRefunded ? orderTotal : 0,
        status: isRefunded ? "Đã trả hàng" : "Đã hủy đơn",
        rawStatus: isRefunded ? "REFUNDED" : "CANCELLED_ONLY",
        reason:
          typeof pricing.refundReason === "string" && pricing.refundReason.trim()
            ? pricing.refundReason
            : (o.note ?? "Hoàn trả đơn hàng"),
        restoredInventory: pricing.refundRestoredInventory === true,
        paymentMethod: o.paymentMethod ?? null,
        version: o.version,
        items: o.items.map((item) => ({
          id: item.id,
          name: item.variant.product.name,
          variantName: item.variant.name,
          sku: item.variant.sku,
          unit: item.variant.product.unit,
          quantity: toNumber(item.quantity, 0),
          unitPrice: Math.round(toNumber(item.unitPrice, 0)),
          status: item.status,
        })),
        cashEntries: o.cashEntries.map((c) => ({
          id: c.id,
          code: c.code,
          type: c.type,
          amount: Math.round(toNumber(c.amount, 0)),
          note: c.note ?? "",
        })),
      };
    });

    let eligibleInvoices: Array<{
      id: string;
      invoiceCode: string;
      tableName: string;
      customerName: string;
      totalAmount: number;
      paymentMethod: string | null;
      version: number;
      createdAt: string;
    }> = [];

    if (includeEligible) {
      const paidOrders = await prisma.order.findMany({
        where: {
          branchId,
          status: { not: OrderStatus.CANCELLED },
          paymentStatus: { in: [PayStatus.PAID, PayStatus.PARTIAL] },
        },
        include: {
          table: { select: { name: true } },
          customer: { select: { name: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 40,
      });

      eligibleInvoices = paidOrders.map((p) => ({
        id: p.id,
        invoiceCode: `HD-${p.id.slice(0, 8).toUpperCase()}`,
        tableName: p.table?.name ?? formatChannelLabel(p.channel),
        customerName: p.customer?.name ?? "Khách lẻ",
        totalAmount: Math.round(toNumber(p.totalAmount, 0)),
        paymentMethod: p.paymentMethod ?? null,
        version: p.version,
        createdAt: p.createdAt.toISOString(),
      }));
    }

    return Response.json({
      rows: serialized,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      summary: {
        totalCount: total,
        refundedCount,
        totalRefundedAmount,
        restoredStockCount,
      },
      ...(includeEligible ? { eligibleInvoices } : {}),
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.returns.GET");
  }
}
