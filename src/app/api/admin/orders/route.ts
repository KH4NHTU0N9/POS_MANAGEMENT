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
