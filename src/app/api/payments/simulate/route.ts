import {
  OrderStatus,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  PayStatus,
  Prisma,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { withSerializableRetry } from "@/lib/db-retry";
import { getSessionCookie } from "@/lib/auth/cookies";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { verifyQrSession, type QrSessionPayload } from "@/lib/auth/qr-token";
import { getClientIp } from "@/lib/auth/rate-limit";
import { canAsync } from "@/lib/auth/rbac";
import { AuthError, requireAuth, type AuthContext } from "@/lib/auth/session";
import { toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { verifyPaymentViewToken } from "@/lib/payments/vietqr";
import { emitBranchEvent, emitOrderEvent, emitTableEvent } from "@/lib/realtime";
import {
  emitOrderRealtime,
  extractPricingRecord,
  freeTableIfSafe,
  ORDER_FULL_INCLUDE,
  recordPaidOrderLedger,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const SimulateBodySchema = z.object({
  paymentId: z.string().uuid(),
  success: z.boolean(),
  providerRef: z.string().trim().max(128).optional(),
  token: z.string().trim().min(1).optional(),
});

class SimulatePaymentError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function extractQrSessionVersion(qr: QrSessionPayload): number | undefined {
  const raw = (qr as QrSessionPayload & { qrVersion?: unknown }).qrVersion;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

function extractViewToken(request: Request, bodyToken?: string): string {
  const headerToken = request.headers.get("x-payment-token")?.trim();
  if (headerToken) return headerToken;
  if (bodyToken && bodyToken.trim().length > 0) return bodyToken.trim();
  try {
    const url = new URL(request.url);
    return url.searchParams.get("token")?.trim() ?? "";
  } catch {
    return "";
  }
}

function mapProviderToPaymentMethod(provider: PaymentProvider): PaymentMethod {
  switch (provider) {
    case PaymentProvider.MOMO:
      return PaymentMethod.MOMO;
    case PaymentProvider.VNPAY:
      return PaymentMethod.VNPAY;
    case PaymentProvider.VIETQR:
      return PaymentMethod.VIETQR;
    case PaymentProvider.CASH:
      return PaymentMethod.CASH;
    case PaymentProvider.CARD:
      return PaymentMethod.CARD;
    case PaymentProvider.TRANSFER:
      return PaymentMethod.TRANSFER;
    case PaymentProvider.DEBT:
      return PaymentMethod.DEBT;
  }
}

export async function POST(request: Request) {
  const simulatorEnabled =
    process.env["NODE_ENV"] !== "production" &&
    process.env["ENABLE_PAYMENT_SIMULATOR"] === "true";

  if (!simulatorEnabled) {
    return Response.json(
      { error: "Payment simulator is disabled" },
      { status: 403 },
    );
  }

  try {
    const parsedBody = await parseJsonBody(request, SimulateBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const { paymentId, success, providerRef, token: bodyToken } = parsedBody.data;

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

    const rawViewToken = extractViewToken(request, bodyToken);
    const hasValidViewToken =
      rawViewToken.length > 0 && verifyPaymentViewToken(rawViewToken, paymentId);

    if (!staffAuth && !qrAuth && !hasValidViewToken) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const clientIp = getClientIp(request);

    const txResult = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw(
          Prisma.sql`SELECT "id" FROM "Payment" WHERE "id" = ${paymentId} FOR UPDATE`,
        );

        const existing = await tx.payment.findUnique({
          where: { id: paymentId },
          select: {
            id: true,
            orderId: true,
            provider: true,
            status: true,
            amount: true,
            currency: true,
            providerRef: true,
          },
        });

        if (!existing) {
          throw new SimulatePaymentError(404, "Payment not found");
        }

        await tx.$queryRaw(
          Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${existing.orderId} FOR UPDATE`,
        );

        const order = await tx.order.findUnique({
          where: { id: existing.orderId },
          include: {
            customer: { select: { name: true } },
            table: { select: { id: true, name: true, qrVersion: true } },
          },
        });

        if (!order) {
          throw new SimulatePaymentError(404, "Order not found");
        }

        const staffAuthorized =
          staffAuth !== null &&
          ((await canAsync(staffAuth.role, "order.write")) ||
            (await canAsync(staffAuth.role, "order.checkout"))) &&
          isBranchScopeAllowed({
            role: staffAuth.role,
            userBranchId: staffAuth.branchId,
            requestedBranchId: order.branchId,
          });

        const qrVersion = qrAuth ? extractQrSessionVersion(qrAuth) : undefined;
        const qrAuthorized =
          qrAuth !== null &&
          order.tableId !== null &&
          qrAuth.tableId === order.tableId &&
          qrAuth.branchId === order.branchId &&
          (qrVersion === undefined ||
            (order.table !== null && order.table.qrVersion === qrVersion));

        if (!staffAuthorized && !qrAuthorized && !hasValidViewToken) {
          throw new SimulatePaymentError(401, "Unauthorized");
        }

        if (order.status === OrderStatus.CANCELLED) {
          throw new SimulatePaymentError(409, "Đơn hàng đã bị hủy");
        }

        if (
          existing.status === PaymentStatus.SUCCEEDED ||
          existing.status === PaymentStatus.REFUNDED ||
          existing.status === PaymentStatus.FAILED
        ) {
          throw new SimulatePaymentError(
            409,
            `Giao dịch đã ở trạng thái kết thúc (${existing.status})`,
          );
        }

        if (order.paymentStatus === PayStatus.PAID) {
          throw new SimulatePaymentError(409, "Đơn hàng đã được thanh toán");
        }

        const nextStatus = success ? PaymentStatus.SUCCEEDED : PaymentStatus.FAILED;
        const nextProviderRef =
          providerRef ?? existing.providerRef ?? `SIM_${existing.id.slice(0, 8).toUpperCase()}`;

        const updatedPayment = await tx.payment.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            providerRef: nextProviderRef,
          },
        });

        if (success) {
          const succeededAgg = await tx.payment.aggregate({
            where: {
              orderId: existing.orderId,
              status: PaymentStatus.SUCCEEDED,
            },
            _sum: { amount: true },
          });

          const totalSucceeded = Math.round(toNumber(succeededAgg._sum.amount, 0));
          const orderTotal = Math.round(toNumber(order.totalAmount, 0));
          const paymentMethod = mapProviderToPaymentMethod(existing.provider);

          if (totalSucceeded >= orderTotal) {
            const autoCloseSetting = await tx.branchSetting.findFirst({
              where: {
                branchId: order.branchId,
                key: { in: ["pos.auto_close_on_qr_paid", "auto_close_on_qr_paid"] },
              },
              select: { enabled: true, value: true },
            });
            const autoClose =
              Boolean(autoCloseSetting?.enabled) &&
              autoCloseSetting?.value.trim().toLowerCase() === "true";

            const nextOrderStatus = autoClose ? OrderStatus.COMPLETED : order.status;
            const isCompleting = nextOrderStatus === OrderStatus.COMPLETED;

            await tx.order.update({
              where: { id: existing.orderId },
              data: {
                status: nextOrderStatus,
                paymentStatus: PayStatus.PAID,
                paymentMethod,
                debtAmount: 0,
                version: { increment: 1 },
              },
            });

            const pricingRecord = extractPricingRecord(order.pricing);
            const taxTotal = toNumber(pricingRecord.taxTotal ?? pricingRecord.totalTax, 0);

            await recordPaidOrderLedger(tx, {
              orderId: existing.orderId,
              branchId: order.branchId,
              grandTotal: orderTotal,
              taxTotal,
              paymentMethod,
              partnerName: order.customer?.name ?? "Khách lẻ",
              userId: staffAuth?.userId ?? null,
            });

            if (isCompleting && order.tableId) {
              await tx.table.update({
                where: { id: order.tableId },
                data: { qrVersion: { increment: 1 } },
              });
              await freeTableIfSafe(tx, order.tableId, existing.orderId);
            }
          } else {
            await tx.order.update({
              where: { id: existing.orderId },
              data: {
                paymentStatus: PayStatus.PARTIAL,
                debtAmount: Math.max(0, orderTotal - totalSucceeded),
                version: { increment: 1 },
              },
            });
          }

          await tx.auditLog.create({
            data: {
              branchId: order.branchId,
              userId: staffAuth?.userId ?? null,
              action: "payment.simulated_succeeded",
              entity: "Payment",
              entityId: existing.id,
              oldValue: { status: existing.status, orderPaymentStatus: order.paymentStatus },
              newValue: {
                status: nextStatus,
                provider: existing.provider,
                amount: toNumber(updatedPayment.amount, 0),
                providerRef: nextProviderRef,
                totalSucceeded,
                orderTotal,
              },
              ipAddress: clientIp,
            },
          });
        } else {
          await tx.auditLog.create({
            data: {
              branchId: order.branchId,
              userId: staffAuth?.userId ?? null,
              action: "payment.simulated_failed",
              entity: "Payment",
              entityId: existing.id,
              oldValue: { status: existing.status },
              newValue: {
                status: nextStatus,
                provider: existing.provider,
                providerRef: nextProviderRef,
              },
              ipAddress: clientIp,
            },
          });
        }

        const updatedOrder = await tx.order.findUniqueOrThrow({
          where: { id: existing.orderId },
          include: ORDER_FULL_INCLUDE,
        });

        return {
          payment: updatedPayment,
          order: updatedOrder,
          tableName: order.table?.name ?? null,
        };
      }),
    );

    const serializedPayment = {
      id: txResult.payment.id,
      orderId: txResult.payment.orderId,
      provider: txResult.payment.provider,
      status: txResult.payment.status,
      amount: toNumber(txResult.payment.amount, 0),
      currency: txResult.payment.currency,
      providerRef: txResult.payment.providerRef,
      createdAt: txResult.payment.createdAt,
      updatedAt: txResult.payment.updatedAt,
      tableName: txResult.tableName,
    };
    const serializedOrder = serializeOrder(txResult.order);

    emitBranchEvent(serializedOrder.branchId, "payment:updated", serializedPayment);
    emitOrderEvent(serializedOrder.id, "payment:updated", serializedPayment);
    if (serializedOrder.tableId) {
      emitTableEvent(serializedOrder.tableId, "payment:updated", serializedPayment);
    }
    emitOrderRealtime("order:updated", serializedOrder);

    return Response.json({
      ok: true,
      payment: serializedPayment,
      order: serializedOrder,
    });
  } catch (error) {
    if (error instanceof SimulatePaymentError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    return mapPrismaError(error, "POST /api/payments/simulate");
  }
}
