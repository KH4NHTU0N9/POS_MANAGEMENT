import { ItemStatus, PaymentStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getSessionCookie } from "@/lib/auth/cookies";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { verifyQrSession, type QrSessionPayload } from "@/lib/auth/qr-token";
import { canAsync } from "@/lib/auth/rbac";
import { AuthError, requireAuth, type AuthContext } from "@/lib/auth/session";
import { toNumber } from "@/lib/format";
import { mapPrismaError } from "@/lib/http";
import {
  buildVietQrImageUrl,
  buildVietQrPayload,
  getConfiguredVietQrAccount,
  verifyPaymentViewToken,
} from "@/lib/payments/vietqr";

export const runtime = "nodejs";

const PaymentIdSchema = z.string().uuid();

type SafeModifierSummary = {
  name: string;
  extraPrice: number;
};

function extractQrSessionVersion(qr: QrSessionPayload): number | undefined {
  const raw = (qr as QrSessionPayload & { qrVersion?: unknown }).qrVersion;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

function extractViewToken(request: Request): string {
  const headerToken = request.headers.get("x-payment-token")?.trim();
  if (headerToken) return headerToken;
  try {
    const url = new URL(request.url);
    return url.searchParams.get("token")?.trim() ?? "";
  } catch {
    return "";
  }
}

function extractSafeItemModifiers(item: {
  itemModifiers?: Array<{ nameSnapshot: string; extraPriceSnapshot: unknown }>;
  modifiers?: unknown;
}): SafeModifierSummary[] {
  if (Array.isArray(item.itemModifiers) && item.itemModifiers.length > 0) {
    return item.itemModifiers.map((m) => ({
      name: m.nameSnapshot,
      extraPrice: toNumber(m.extraPriceSnapshot, 0),
    }));
  }

  if (item.modifiers && typeof item.modifiers === "object" && !Array.isArray(item.modifiers)) {
    const labels = (item.modifiers as { labels?: unknown }).labels;
    if (Array.isArray(labels)) {
      return labels
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((name) => ({ name: name.trim(), extraPrice: 0 }));
    }
  }

  return [];
}

export async function GET(
  request: Request,
  ctx: { params: Promise<{ paymentId: string }> },
) {
  try {
    const { paymentId } = await ctx.params;
    if (!PaymentIdSchema.safeParse(paymentId).success) {
      return Response.json({ error: "Invalid paymentId" }, { status: 400 });
    }

    // Resolve all 3 authentication paths BEFORE querying payment to close IDOR & UUID enumeration (OWASP API1:2023)
    let staffAuth: AuthContext | null = null;
    const sessionToken = await getSessionCookie();
    if (sessionToken) {
      try {
        staffAuth = await requireAuth(sessionToken);
      } catch (error) {
        if (!(error instanceof AuthError)) {
          throw error;
        }
      }
    }

    const qrHeader = request.headers.get("x-qr-session")?.trim();
    const qrAuth = qrHeader ? verifyQrSession(qrHeader) : null;

    const rawViewToken = extractViewToken(request);
    const hasValidViewToken =
      rawViewToken.length > 0 && verifyPaymentViewToken(rawViewToken, paymentId);

    if (!staffAuth && !qrAuth && !hasValidViewToken) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const payment = await prisma.payment.findUnique({
      where: { id: paymentId },
      select: {
        id: true,
        orderId: true,
        provider: true,
        status: true,
        amount: true,
        currency: true,
        qrCode: true,
        createdAt: true,
        updatedAt: true,
        order: {
          select: {
            id: true,
            branchId: true,
            tableId: true,
            status: true,
            paymentStatus: true,
            totalAmount: true,
            table: {
              select: {
                id: true,
                name: true,
                qrVersion: true,
              },
            },
            items: {
              where: {
                status: { not: ItemStatus.CANCELLED },
              },
              orderBy: { createdAt: "asc" },
              select: {
                quantity: true,
                unitPrice: true,
                modifiers: true,
                variant: {
                  select: {
                    name: true,
                    product: {
                      select: {
                        name: true,
                      },
                    },
                  },
                },
                itemModifiers: {
                  select: {
                    nameSnapshot: true,
                    extraPriceSnapshot: true,
                  },
                },
              },
            },
            payments: {
              where: {
                status: PaymentStatus.SUCCEEDED,
              },
              select: {
                amount: true,
              },
            },
          },
        },
      },
    });

    if (!payment) {
      return Response.json({ error: "Payment not found" }, { status: 404 });
    }

    const staffAuthorized =
      staffAuth !== null &&
      (await canAsync(staffAuth.role, "order.read")) &&
      isBranchScopeAllowed({
        role: staffAuth.role,
        userBranchId: staffAuth.branchId,
        requestedBranchId: payment.order.branchId,
      });

    const qrVersion = qrAuth ? extractQrSessionVersion(qrAuth) : undefined;
    const qrAuthorized =
      qrAuth !== null &&
      payment.order.tableId !== null &&
      qrAuth.tableId === payment.order.tableId &&
      qrAuth.branchId === payment.order.branchId &&
      (qrVersion === undefined ||
        (payment.order.table !== null && payment.order.table.qrVersion === qrVersion));

    if (!staffAuthorized && !qrAuthorized && !hasValidViewToken) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const paymentAmount = Math.round(toNumber(payment.amount, 0));
    const totalAmount = Math.round(toNumber(payment.order.totalAmount, 0));
    const succeededSum = payment.order.payments.reduce(
      (sum, entry) => sum + Math.round(toNumber(entry.amount, 0)),
      0,
    );
    const balanceDue = Math.max(0, totalAmount - succeededSum);

    const vietQrAccount = getConfiguredVietQrAccount();
    const addInfo = `POS${payment.orderId.replace(/-/g, "").slice(0, 8).toUpperCase()}`;

    const qrCode =
      payment.qrCode ??
      (vietQrAccount && paymentAmount > 0
        ? buildVietQrPayload({
            bankBin: vietQrAccount.bankBin,
            accountNo: vietQrAccount.accountNo,
            amount: paymentAmount,
            addInfo,
          })
        : null);

    const vietQrImageUrl =
      vietQrAccount && paymentAmount > 0
        ? buildVietQrImageUrl({
            bankBin: vietQrAccount.bankBin,
            accountNo: vietQrAccount.accountNo,
            accountName: vietQrAccount.accountName,
            amount: paymentAmount,
            addInfo,
            template: "compact2",
          })
        : null;

    const orderSummary = {
      orderId: payment.order.id,
      orderCode: `ORD-${payment.order.id.slice(0, 8).toUpperCase()}`,
      tableName: payment.order.table?.name ?? null,
      orderStatus: payment.order.status,
      paymentStatus: payment.order.paymentStatus,
      totalAmount,
      balanceDue,
      items: payment.order.items.map((item) => ({
        name: item.variant.product.name,
        variantName: item.variant.name ?? null,
        quantity: toNumber(item.quantity, 0),
        unitPrice: toNumber(item.unitPrice, 0),
        modifiers: extractSafeItemModifiers(item),
      })),
    };

    const paymentPayload = {
      id: payment.id,
      orderId: payment.orderId,
      provider: payment.provider,
      status: payment.status,
      amount: paymentAmount,
      currency: payment.currency,
      qrCode,
      vietQrImageUrl,
      createdAt: payment.createdAt,
      updatedAt: payment.updatedAt,
    };

    const simulatorEnabled =
      process.env["NODE_ENV"] !== "production" &&
      process.env["ENABLE_PAYMENT_SIMULATOR"] === "true";

    return Response.json({
      payment: paymentPayload,
      order: orderSummary,
      ...orderSummary,
      simulatorEnabled,
    });
  } catch (error) {
    return mapPrismaError(error, "GET /api/payments/[paymentId]");
  }
}
