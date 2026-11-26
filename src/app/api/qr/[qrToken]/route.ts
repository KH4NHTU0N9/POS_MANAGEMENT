import { OrderStatus, PayStatus, type Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { signQrSession, verifyQrSession } from "@/lib/auth/qr-token";
import { mapPrismaError } from "@/lib/http";
import {
  loadMenuProducts,
  ORDER_FULL_INCLUDE,
  resolveBranchPricingSettings,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const RECENT_PAID_WINDOW_MS = 2 * 60 * 60 * 1000; // 2 hours
const UuidSchema = z.string().uuid();

type FullOrderRow = Prisma.OrderGetPayload<{ include: typeof ORDER_FULL_INCLUDE }>;

function isQrStaffApprovalEnabled(
  setting: { value: string; enabled: boolean } | undefined,
): boolean {
  if (!setting || !setting.enabled) return false;
  const val = setting.value.trim().toLowerCase();
  return val === "true" || val === "1" || val === "yes" || val === "bật";
}

function serializePublicOrder(order: FullOrderRow) {
  const serialized = serializeOrder({ ...order, customer: null });
  return {
    ...serialized,
    userId: null,
    customerId: null,
    customer: null,
  };
}

export async function GET(
  request: Request,
  ctx: { params: Promise<{ qrToken: string }> },
) {
  try {
    const { qrToken: rawToken } = await ctx.params;
    const qrToken = decodeURIComponent(rawToken ?? "").trim();
    if (!qrToken || qrToken.length > 128) {
      return Response.json({ error: "Invalid QR token" }, { status: 400 });
    }

    const table = await prisma.table.findUnique({
      where: { qrToken },
      select: {
        id: true,
        branchId: true,
        name: true,
        group: true,
        capacity: true,
        status: true,
        qrToken: true,
        qrVersion: true,
      },
    });

    if (!table) {
      return Response.json({ error: "Table not found" }, { status: 404 });
    }

    const qrSessionToken = signQrSession({
      tableId: table.id,
      branchId: table.branchId,
      qrToken: table.qrToken,
      qrVersion: table.qrVersion,
    });

    const twoHoursAgo = new Date(Date.now() - RECENT_PAID_WINDOW_MS);
    let recentPaidSince = twoHoursAgo;

    const existingQrHeader = request.headers.get("x-qr-session")?.trim();
    if (existingQrHeader) {
      const existingSession = verifyQrSession(existingQrHeader);
      if (
        existingSession &&
        existingSession.tableId === table.id &&
        existingSession.branchId === table.branchId &&
        existingSession.qrToken === table.qrToken
      ) {
        const sessionIssuedAt = new Date(existingSession.iat * 1000);
        if (sessionIssuedAt.getTime() > recentPaidSince.getTime()) {
          recentPaidSince = sessionIssuedAt;
        }
      }
    }

    const url = new URL(request.url);
    const requestedPaidOrderIdRaw =
      url.searchParams.get("paidOrderId")?.trim() || url.searchParams.get("orderId")?.trim() || "";
    const requestedPaidOrderId = UuidSchema.safeParse(requestedPaidOrderIdRaw).success
      ? requestedPaidOrderIdRaw
      : null;

    const [branch, branchSettings, products, activeOrders, recentPaidCandidate] = await Promise.all([
      prisma.branch.findUnique({
        where: { id: table.branchId },
        select: {
          id: true,
          name: true,
          currency: true,
          taxRate: true,
          serviceChargeRate: true,
        },
      }),
      prisma.branchSetting.findMany({
        where: {
          branchId: table.branchId,
          key: {
            in: [
              "tax.inclusive",
              "tax.vat_mode",
              "vat_mode",
              "tax.service_charge_tax_rate",
              "tax.service_charge_taxable",
              "discount.override_threshold_pct",
              "qr.require_staff_approval",
            ],
          },
        },
        select: { key: true, value: true, enabled: true },
      }),
      loadMenuProducts({
        branchId: table.branchId,
        includeInactive: false,
        allowAnyActivePriceBookFallback: true,
      }),
      prisma.order.findMany({
        where: {
          tableId: table.id,
          branchId: table.branchId,
          status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
          paymentStatus: { not: PayStatus.PAID },
        },
        include: ORDER_FULL_INCLUDE,
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
      prisma.order.findFirst({
        where: {
          ...(requestedPaidOrderId ? { id: requestedPaidOrderId } : {}),
          tableId: table.id,
          branchId: table.branchId,
          status: { not: OrderStatus.CANCELLED },
          paymentStatus: PayStatus.PAID,
          updatedAt: { gte: recentPaidSince },
        },
        include: ORDER_FULL_INCLUDE,
        orderBy: { updatedAt: "desc" },
      }),
    ]);

    const resolvedPricing = resolveBranchPricingSettings(branch, branchSettings);
    const qrApprovalSetting = branchSettings.find((s) => s.key === "qr.require_staff_approval");
    const qrRequireStaffApproval = isQrStaffApprovalEnabled(qrApprovalSetting);

    return Response.json({
      table,
      branch: branch
        ? {
            id: branch.id,
            name: branch.name,
            currency: branch.currency,
            taxRate: resolvedPricing.branchTaxRate,
            serviceChargeRate: resolvedPricing.serviceChargeRate,
            serviceChargeTaxRate: resolvedPricing.serviceChargeTaxRate,
            taxInclusive: resolvedPricing.taxInclusive,
            qrRequireStaffApproval,
          }
        : null,
      qrSessionToken,
      products,
      orders: activeOrders.map((order) => serializePublicOrder(order)),
      recentPaidOrder: recentPaidCandidate ? serializePublicOrder(recentPaidCandidate) : null,
    });
  } catch (error) {
    return mapPrismaError(error, "GET /api/qr/[qrToken]");
  }
}
