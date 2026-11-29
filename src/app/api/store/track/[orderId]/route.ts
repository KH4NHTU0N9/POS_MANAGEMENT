import { z } from "zod";
import { prisma } from "@/lib/db";
import { toNumber } from "@/lib/format";
import { mapPrismaError } from "@/lib/http";
import { extractPricingRecord } from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const OrderIdSchema = z.string().uuid();

function maskPhone(phone: string | null | undefined): string {
  if (!phone || phone.length < 4) return "—";
  return `${"*".repeat(Math.max(0, phone.length - 4))}${phone.slice(-4)}`;
}

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ orderId: string }> },
) {
  try {
    const { orderId } = await ctx.params;
    if (!OrderIdSchema.safeParse(orderId).success) {
      return Response.json({ error: "Mã theo dõi đơn hàng không hợp lệ" }, { status: 400 });
    }

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        branch: { select: { name: true, slug: true, address: true } },
        items: {
          where: { status: { not: "CANCELLED" } },
          include: {
            variant: {
              select: {
                name: true,
                product: { select: { name: true, unit: true, imageUrl: true } },
              },
            },
            itemModifiers: { select: { nameSnapshot: true, extraPriceSnapshot: true } },
          },
        },
      },
    });

    if (!order) {
      return Response.json({ error: "Không tìm thấy đơn hàng" }, { status: 404 });
    }

    const pricing = extractPricingRecord(order.pricing);

    return Response.json({
      order: {
        id: order.id,
        orderCode: `WEB-${order.id.slice(0, 8).toUpperCase()}`,
        branchName: order.branch.name,
        branchSlug: order.branch.slug || order.branchId,
        branchAddress: order.branch.address ?? "",
        channel: order.channel,
        orderSource: order.orderSource ?? "POS",
        status: order.status,
        paymentStatus: order.paymentStatus,
        paymentMethod: order.paymentMethod,
        totalAmount: Math.round(toNumber(order.totalAmount, 0)),
        deliveryFee: order.deliveryFee,
        customerName:
          typeof pricing.storefrontCustomerName === "string"
            ? pricing.storefrontCustomerName
            : "Quý khách",
        maskedPhone: maskPhone(order.customerPhone),
        qrApprovedAt: order.qrApprovedAt ? order.qrApprovedAt.toISOString() : null,
        createdAt: order.createdAt.toISOString(),
        updatedAt: order.updatedAt.toISOString(),
        items: order.items.map((item) => ({
          id: item.id,
          name: item.variant.product.name,
          variantName: item.variant.name,
          imageUrl: item.variant.product.imageUrl,
          quantity: toNumber(item.quantity, 0),
          unitPrice: Math.round(toNumber(item.unitPrice, 0)),
          status: item.status,
          modifiers: item.itemModifiers.map((m) => m.nameSnapshot),
        })),
      },
    });
  } catch (error) {
    return mapPrismaError(error, "GET /api/store/track/[orderId]");
  }
}
