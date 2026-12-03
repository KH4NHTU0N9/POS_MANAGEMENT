import { EInvoiceProvider, EInvoiceStatus, OrderStatus, PayStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { toNumber } from "@/lib/format";
import { getEInvoiceAdapter } from "@/lib/einvoice/provider";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";
import { extractPricingRecord } from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const IssueEInvoiceSchema = z.object({
  orderIds: z.array(z.string().uuid()).min(1).max(50),
  provider: z.nativeEnum(EInvoiceProvider).default(EInvoiceProvider.SANDBOX),
  buyerName: z.string().trim().max(150).optional(),
  buyerTaxCode: z.string().trim().max(40).nullable().optional(),
  buyerAddress: z.string().trim().max(255).nullable().optional(),
  buyerEmail: z.string().trim().max(120).nullable().optional(),
});

const CancelEInvoiceSchema = z.object({
  id: z.string().uuid(),
  reason: z.string().trim().min(3).max(250),
});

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

    const statusParam = url.searchParams.get("status")?.trim() || "ALL";
    const [records, recentPaidOrders] = await Promise.all([
      prisma.eInvoiceRecord.findMany({
        where: {
          branchId: branchScope.branchId,
          ...(statusParam !== "ALL" && statusParam in EInvoiceStatus
            ? { status: statusParam as EInvoiceStatus }
            : {}),
        },
        include: {
          order: { select: { id: true, paymentMethod: true, createdAt: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
      prisma.order.findMany({
        where: {
          branchId: branchScope.branchId,
          status: { not: OrderStatus.CANCELLED },
          paymentStatus: PayStatus.PAID,
          eInvoiceRecords: { none: { status: EInvoiceStatus.ISSUED } },
        },
        include: {
          customer: { select: { name: true, taxCode: true, address: true, email: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 40,
      }),
    ]);

    return Response.json({
      records: records.map((r) => ({
        id: r.id,
        branchId: r.branchId,
        orderId: r.orderId,
        orderCode: `HD-${r.orderId.slice(0, 8).toUpperCase()}`,
        provider: r.provider,
        status: r.status,
        invoiceNo: r.invoiceNo,
        serial: r.serial,
        templateCode: r.templateCode,
        lookupCode: r.lookupCode,
        lookupUrl: r.lookupUrl,
        buyerName: r.buyerName,
        buyerTaxCode: r.buyerTaxCode,
        buyerAddress: r.buyerAddress,
        buyerEmail: r.buyerEmail,
        subtotalAmount: Math.round(toNumber(r.subtotalAmount, 0)),
        taxAmount: Math.round(toNumber(r.taxAmount, 0)),
        totalAmount: Math.round(toNumber(r.totalAmount, 0)),
        payloadXml: r.payloadXml ?? null,
        errorMessage: r.errorMessage,
        issuedAt: r.issuedAt ? r.issuedAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      })),
      eligibleOrders: recentPaidOrders.map((o) => ({
        id: o.id,
        orderCode: `HD-${o.id.slice(0, 8).toUpperCase()}`,
        totalAmount: Math.round(toNumber(o.totalAmount, 0)),
        buyerName: o.customer?.name ?? "Khách lẻ",
        buyerTaxCode: o.customer?.taxCode ?? null,
        buyerAddress: o.customer?.address ?? null,
        buyerEmail: o.customer?.email ?? null,
        createdAt: o.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.e-invoices.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("order.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, IssueEInvoiceSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;
  const ipAddress = getClientIp(request);

  const provider = body.provider ?? EInvoiceProvider.SANDBOX;

  try {
    const adapter = getEInvoiceAdapter(provider);
    const issuedRecords = [];

    for (const orderId of body.orderIds) {
      const order = await prisma.order.findUnique({
        where: { id: orderId },
        include: {
          branch: { select: { id: true, name: true, taxRate: true } },
          customer: { select: { name: true, taxCode: true, address: true, email: true } },
          items: {
            where: { status: { not: "CANCELLED" } },
            include: {
              variant: {
                select: {
                  product: { select: { name: true, unit: true } },
                },
              },
            },
          },
        },
      });

      if (!order) {
        throw new ApiHttpError(404, `Không tìm thấy đơn hàng ${orderId}`);
      }
      if (guard.auth.branchId && order.branchId !== guard.auth.branchId) {
        throw new ApiHttpError(403, "Không có quyền phát hành HĐĐT cho chi nhánh khác");
      }

      const existingIssued = await prisma.eInvoiceRecord.findFirst({
        where: { orderId: order.id, status: EInvoiceStatus.ISSUED },
      });
      if (existingIssued) {
        issuedRecords.push(existingIssued);
        continue;
      }

      const totalAmount = Math.round(toNumber(order.totalAmount, 0));
      const pricing = extractPricingRecord(order.pricing);
      const rawTax = toNumber(pricing.taxTotal, Number.NaN);
      const branchRate = toNumber(order.branch.taxRate, 0.08);
      const taxAmount = Number.isFinite(rawTax)
        ? Math.max(0, Math.round(rawTax))
        : Math.max(0, Math.round(totalAmount - totalAmount / (1 + branchRate)));
      const subtotalAmount = Math.max(0, totalAmount - taxAmount);

      const buyerName = body.buyerName?.trim() || order.customer?.name || "Khách lẻ";
      const buyerTaxCode = body.buyerTaxCode ?? order.customer?.taxCode ?? null;
      const buyerAddress = body.buyerAddress ?? order.customer?.address ?? null;
      const buyerEmail = body.buyerEmail ?? order.customer?.email ?? null;

      const res = await adapter.issueInvoice({
        orderId: order.id,
        orderCode: `HD-${order.id.slice(0, 8).toUpperCase()}`,
        branchName: order.branch.name,
        buyerName,
        buyerTaxCode,
        buyerAddress,
        buyerEmail,
        paymentMethod: order.paymentMethod ?? "CASH",
        subtotalAmount,
        taxAmount,
        totalAmount,
        items: order.items.map((i) => ({
          name: i.variant.product.name,
          unit: i.variant.product.unit,
          quantity: toNumber(i.quantity, 1),
          unitPrice: Math.round(toNumber(i.unitPrice, 0)),
          lineTotal: Math.round(toNumber(i.unitPrice, 0) * toNumber(i.quantity, 1)),
          taxRatePct: Math.round(branchRate * 100),
        })),
      });

      const saved = await prisma.eInvoiceRecord.create({
        data: {
          branchId: order.branchId,
          orderId: order.id,
          provider,
          status: res.ok ? EInvoiceStatus.ISSUED : EInvoiceStatus.ERROR,
          invoiceNo: res.invoiceNo,
          serial: res.serial,
          templateCode: res.templateCode,
          lookupCode: res.lookupCode,
          lookupUrl: res.lookupUrl,
          buyerName,
          buyerTaxCode,
          buyerAddress,
          buyerEmail,
          subtotalAmount,
          taxAmount,
          totalAmount,
          payloadXml: res.payloadXml,
          providerResponse: toAuditJson(res.rawResponse),
          errorMessage: res.errorMessage ?? null,
          issuedAt: res.ok ? new Date() : null,
          createdByUserId: guard.auth.userId,
        },
      });

      await prisma.auditLog.create({
        data: {
          branchId: order.branchId,
          userId: guard.auth.userId,
          action: "einvoice.issue",
          entity: "EInvoiceRecord",
          entityId: saved.id,
          newValue: toAuditJson({
            orderId: order.id,
            provider,
            invoiceNo: saved.invoiceNo,
            lookupCode: saved.lookupCode,
            status: saved.status,
          }),
          ipAddress,
        },
      });

      issuedRecords.push(saved);
    }

    return Response.json({ records: issuedRecords }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.e-invoices.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("order.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, CancelEInvoiceSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const existing = await prisma.eInvoiceRecord.findUnique({ where: { id: parsed.data.id } });
    if (!existing) throw new ApiHttpError(404, "Không tìm thấy hóa đơn điện tử");
    if (guard.auth.branchId && existing.branchId !== guard.auth.branchId) {
      throw new ApiHttpError(403, "Không có quyền hủy HĐĐT của chi nhánh khác");
    }
    const adapter = getEInvoiceAdapter(existing.provider);
    if (existing.invoiceNo && existing.serial) {
      await adapter.cancelInvoice({
        invoiceNo: existing.invoiceNo,
        serial: existing.serial,
        reason: parsed.data.reason,
      });
    }
    const updated = await prisma.eInvoiceRecord.update({
      where: { id: existing.id },
      data: {
        status: EInvoiceStatus.CANCELLED,
        cancelledAt: new Date(),
        errorMessage: parsed.data.reason,
      },
    });
    return Response.json({ record: updated });
  } catch (error) {
    return handleAdminApiError(error, "admin.e-invoices.PATCH");
  }
}
