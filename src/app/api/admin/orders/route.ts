import { OrderStatus, PayStatus, SaleChannel } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  handleAdminApiError,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const PatchOrderSchema = z.object({
  id: z.string().uuid(),
  status: z.nativeEnum(OrderStatus),
});

export async function GET(request: Request) {
  const guard = await requirePermission("order.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      guard.auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;

    const channelParam = url.searchParams.get("channel")?.trim() || "ALL";
    const statusParam = url.searchParams.get("status")?.trim() || "ALL";
    const q = url.searchParams.get("q")?.trim() || "";

    const orders = await prisma.order.findMany({
      where: {
        branchId: branchScope.branchId,
        ...(channelParam !== "ALL" && channelParam in SaleChannel
          ? { channel: channelParam as SaleChannel }
          : {
              OR: [
                { channel: { in: [SaleChannel.DELIVERY, SaleChannel.TAKE_AWAY] } },
                { orderSource: { not: null } },
                { status: { in: [OrderStatus.PENDING, OrderStatus.PREPARING] } },
              ],
            }),
        ...(statusParam !== "ALL" && statusParam in OrderStatus
          ? { status: statusParam as OrderStatus }
          : {}),
        ...(q
          ? {
              OR: [
                { externalOrderCode: { contains: q, mode: "insensitive" } },
                { customerPhone: { contains: q, mode: "insensitive" } },
                { customerAddress: { contains: q, mode: "insensitive" } },
                { note: { contains: q, mode: "insensitive" } },
                { customer: { name: { contains: q, mode: "insensitive" } } },
              ],
            }
          : {}),
      },
      include: {
        table: { select: { id: true, name: true } },
        customer: { select: { id: true, name: true, phone: true } },
        deliveryPartner: { select: { id: true, name: true, code: true } },
        items: {
          where: { status: { not: "CANCELLED" } },
          include: {
            variant: {
              select: { name: true, product: { select: { name: true } } },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 150,
    });

    return Response.json({
      orders: orders.map((o) => ({
        id: o.id,
        code: `HD-${o.id.slice(0, 8).toUpperCase()}`,
        externalOrderCode: o.externalOrderCode,
        orderSource: o.orderSource,
        channel: o.channel,
        status: o.status,
        paymentStatus: o.paymentStatus as PayStatus,
        tableName: o.table?.name ?? null,
        customerName: o.customer?.name ?? "Khách lẻ",
        customerPhone: o.customerPhone ?? o.customer?.phone ?? null,
        customerAddress: o.customerAddress ?? null,
        deliveryPartnerName: o.deliveryPartner?.name ?? null,
        deliveryFee: o.deliveryFee,
        totalAmount: Math.round(toNumber(o.totalAmount, 0)),
        note: o.note ?? null,
        createdAt: o.createdAt.toISOString(),
        items: o.items.map((it) => ({
          id: it.id,
          name: it.variant.name
            ? `${it.variant.product.name} (${it.variant.name})`
            : it.variant.product.name,
          quantity: toNumber(it.quantity, 1),
          unitPrice: Math.round(toNumber(it.unitPrice, 0)),
        })),
      })),
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.orders.GET");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("order.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, PatchOrderSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const existing = await prisma.order.findUnique({
      where: { id: parsed.data.id },
      select: { id: true, branchId: true, status: true },
    });
    if (!existing) {
      return Response.json({ error: "Không tìm thấy đơn hàng" }, { status: 404 });
    }
    if (guard.auth.branchId && existing.branchId !== guard.auth.branchId) {
      return Response.json({ error: "Branch access denied" }, { status: 403 });
    }

    const updated = await prisma.order.update({
      where: { id: existing.id },
      data: { status: parsed.data.status },
      select: { id: true, status: true },
    });

    await prisma.auditLog.create({
      data: {
        branchId: existing.branchId,
        userId: guard.auth.userId,
        action: "order.status_update",
        entity: "Order",
        entityId: existing.id,
        oldValue: toAuditJson({ status: existing.status }),
        newValue: toAuditJson({ status: updated.status }),
        ipAddress: getClientIp(request),
      },
    });

    return Response.json({ ok: true, order: updated });
  } catch (error) {
    return handleAdminApiError(error, "admin.orders.PATCH");
  }
}
