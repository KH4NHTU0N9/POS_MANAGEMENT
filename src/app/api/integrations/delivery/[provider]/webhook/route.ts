import { ItemStatus, OrderStatus, PayStatus, SaleChannel } from "@prisma/client";
import { prisma } from "@/lib/db";
import { withSerializableRetry } from "@/lib/db-retry";
import { toNumber } from "@/lib/format";
import { mapPrismaError } from "@/lib/http";
import {
  calculatePartnerCommission,
  normalizeDeliveryWebhookPayload,
  verifyDeliveryWebhookSignature,
} from "@/lib/integrations/delivery";
import { emitBranchEvent } from "@/lib/realtime";
import { ORDER_FULL_INCLUDE, resolvePricesMapInTx, serializeOrder } from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  ctx: { params: Promise<{ provider: string }> },
) {
  try {
    const { provider: rawProvider } = await ctx.params;
    const providerCode = decodeURIComponent(rawProvider ?? "").trim().toUpperCase();
    if (!providerCode) {
      return Response.json({ error: "Missing delivery provider" }, { status: 400 });
    }

    const rawBody = await request.text();
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    const normalized = normalizeDeliveryWebhookPayload(providerCode, payload);
    if (!normalized || normalized.items.length === 0) {
      return Response.json(
        { error: "Webhook payload thiếu externalOrderCode hoặc danh sách món" },
        { status: 400 },
      );
    }

    const partner = await prisma.deliveryPartner.findFirst({
      where: {
        code: providerCode,
        isActive: true,
      },
      orderBy: { createdAt: "asc" },
    });

    if (!partner) {
      return Response.json(
        { error: `Chưa cấu hình đối tác giao hàng ${providerCode}` },
        { status: 404 },
      );
    }

    const signatureHeader =
      request.headers.get("x-delivery-signature") ??
      request.headers.get("x-hub-signature-256") ??
      request.headers.get("authorization");

    const sigOk = verifyDeliveryWebhookSignature({
      rawBody,
      signatureHeader,
      secret: partner.webhookSecret,
    });
    if (!sigOk) {
      return Response.json({ error: "Invalid webhook signature" }, { status: 401 });
    }

    // Resolve target branch
    let targetBranchId = partner.branchId;
    if (!targetBranchId && normalized.branchSlugOrId) {
      const b = await prisma.branch.findFirst({
        where: {
          isActive: true,
          OR: [{ id: normalized.branchSlugOrId }, { slug: normalized.branchSlugOrId }],
        },
        select: { id: true },
      });
      targetBranchId = b?.id ?? null;
    }
    if (!targetBranchId) {
      const firstBranch = await prisma.branch.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      });
      targetBranchId = firstBranch?.id ?? null;
    }
    if (!targetBranchId) {
      return Response.json({ error: "Không tìm thấy chi nhánh tiếp nhận đơn" }, { status: 404 });
    }

    // Idempotency by (branchId, externalOrderCode)
    const duplicate = await prisma.order.findFirst({
      where: {
        branchId: targetBranchId,
        externalOrderCode: normalized.externalOrderCode,
      },
      select: { id: true },
    });
    if (duplicate) {
      return Response.json({
        ok: true,
        deduplicated: true,
        orderId: duplicate.id,
        externalOrderCode: normalized.externalOrderCode,
      });
    }

    const created = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const skus = normalized.items.map((i) => i.sku).filter((s): s is string => Boolean(s));
        const variants = await tx.productVariant.findMany({
          where: {
            isActive: true,
            ...(skus.length > 0 ? { sku: { in: skus } } : {}),
          },
          include: { product: { select: { name: true } } },
          take: 100,
        });
        const variantBySku = new Map(variants.map((v) => [v.sku.toUpperCase(), v]));
        const fallbackVariant =
          variants[0] ??
          (await tx.productVariant.findFirst({
            where: { isActive: true },
            include: { product: { select: { name: true } } },
          }));

        if (!fallbackVariant) {
          throw new Error("Cửa hàng chưa có sản phẩm nào để map đơn giao hàng");
        }

        const priceMap = await resolvePricesMapInTx(
          tx,
          targetBranchId!,
          variants.map((v) => v.id),
          null,
        );

        let gross = 0;
        const orderLines = normalized.items.map((item) => {
          const matchedVariant =
            (item.sku ? variantBySku.get(item.sku.toUpperCase()) : undefined) ?? fallbackVariant;
          const unitPrice =
            item.unitPrice > 0
              ? item.unitPrice
              : Math.round(toNumber(priceMap.get(matchedVariant.id), 0));
          gross += unitPrice * item.quantity;
          return {
            variantId: matchedVariant.id,
            quantity: item.quantity,
            unitPrice,
            status: ItemStatus.PENDING,
            note: item.note ?? (matchedVariant === fallbackVariant ? item.name : null),
          };
        });

        const totalAmount = gross + normalized.deliveryFee;
        const commissionAmount = calculatePartnerCommission(
          gross,
          toNumber(partner.commissionRate, 0),
        );

        const order = await tx.order.create({
          data: {
            branchId: targetBranchId!,
            channel: SaleChannel.DELIVERY,
            deliveryPartnerId: partner.id,
            externalOrderCode: normalized.externalOrderCode,
            orderSource: providerCode,
            deliveryFee: normalized.deliveryFee,
            commissionAmount,
            customerPhone: normalized.customerPhone,
            customerAddress: normalized.customerAddress,
            status: OrderStatus.PENDING,
            paymentStatus: PayStatus.UNPAID,
            totalAmount,
            note: `[${partner.name}] ${normalized.customerName} · Mã app: ${normalized.externalOrderCode}${normalized.note ? ` · ${normalized.note}` : ""}`,
            items: { create: orderLines },
          },
          include: ORDER_FULL_INCLUDE,
        });

        const netReceivable = Math.max(0, totalAmount - commissionAmount);
        await tx.deliveryPartner.update({
          where: { id: partner.id },
          data: { debt: Math.round(toNumber(partner.debt, 0)) + netReceivable },
        });

        return { order, gross, commissionAmount };
      }),
    );

    emitBranchEvent(targetBranchId, "qr:order_pending", {
      orderId: created.order.id,
      order: serializeOrder(created.order),
      source: providerCode,
    });
    emitBranchEvent(targetBranchId, "notification:new", {
      type: "DELIVERY_ORDER",
      title: `Đơn ${partner.name} mới #${normalized.externalOrderCode}`,
      message: `${normalized.customerName} · ${created.gross.toLocaleString("vi-VN")}đ`,
      orderId: created.order.id,
      createdAt: new Date().toISOString(),
    });

    return Response.json(
      {
        ok: true,
        orderId: created.order.id,
        externalOrderCode: normalized.externalOrderCode,
        totalAmount: Math.round(toNumber(created.order.totalAmount, 0)),
        commissionAmount: created.commissionAmount,
      },
      { status: 201 },
    );
  } catch (error) {
    return mapPrismaError(error, "POST /api/integrations/delivery/[provider]/webhook");
  }
}
