import { EInvoiceProvider, EInvoiceStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { toNumber } from "@/lib/format";
import { getEInvoiceAdapter } from "@/lib/einvoice/provider";
import { parseJsonBody } from "@/lib/http";
import { posError, posSuccess } from "@/lib/pos/http";
import { extractPricingRecord } from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const BodySchema = z.object({
  provider: z.nativeEnum(EInvoiceProvider).default(EInvoiceProvider.SANDBOX),
  buyerName: z.string().trim().max(150).optional(),
  buyerTaxCode: z.string().trim().max(40).nullable().optional(),
  buyerAddress: z.string().trim().max(255).nullable().optional(),
  buyerEmail: z.string().trim().max(120).nullable().optional(),
});

export async function POST(
  request: Request,
  ctx: { params: Promise<{ orderId: string }> },
) {
  try {
    const guard = await requirePermission("order.checkout");
    if (!guard.ok) return guard.response;
    const { orderId } = await ctx.params;

    const parsed = await parseJsonBody(request, BodySchema);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        branch: { select: { id: true, name: true, taxRate: true } },
        customer: { select: { name: true, taxCode: true, address: true, email: true } },
        items: {
          where: { status: { not: "CANCELLED" } },
          include: {
            variant: { select: { product: { select: { name: true, unit: true } } } },
          },
        },
      },
    });
    if (!order) {
      return posError("NOT_FOUND", "Không tìm thấy hóa đơn", 404);
    }
    if (
      !isBranchScopeAllowed({
        role: guard.auth.role,
        userBranchId: guard.auth.branchId,
        requestedBranchId: order.branchId,
      })
    ) {
      return posError("FORBIDDEN", "Forbidden", 403);
    }

    const existingIssued = await prisma.eInvoiceRecord.findFirst({
      where: { orderId: order.id, status: EInvoiceStatus.ISSUED },
    });
    if (existingIssued) {
      return posSuccess({ record: existingIssued, alreadyIssued: true });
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

    const provider = body.provider ?? EInvoiceProvider.SANDBOX;
    const adapter = getEInvoiceAdapter(provider);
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

    const record = await prisma.eInvoiceRecord.create({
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
        providerResponse: JSON.parse(JSON.stringify(res.rawResponse)),
        errorMessage: res.errorMessage ?? null,
        issuedAt: res.ok ? new Date() : null,
        createdByUserId: guard.auth.userId,
      },
    });

    return posSuccess({ record, alreadyIssued: false });
  } catch (error) {
    return posError(
      "EINVOICE_ERROR",
      error instanceof Error ? error.message : "Lỗi phát hành hóa đơn điện tử",
      500,
    );
  }
}
