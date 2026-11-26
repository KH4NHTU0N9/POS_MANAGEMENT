import crypto from "node:crypto";
import {
  OrderStatus,
  PaymentProvider,
  PaymentStatus,
  PayStatus,
  Prisma,
  ShiftStatus,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { withSerializableRetry } from "@/lib/db-retry";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import type { QrSessionPayload } from "@/lib/auth/qr-token";
import { toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import {
  buildVietQrImageUrl,
  buildVietQrPayload,
  getConfiguredVietQrAccount,
  signPaymentViewToken,
} from "@/lib/payments/vietqr";
import { authenticateStaffOrQr } from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const ONLINE_PAYMENT_PROVIDERS = [
  PaymentProvider.MOMO,
  PaymentProvider.VNPAY,
  PaymentProvider.VIETQR,
] as const;

const CreatePaymentBodySchema = z.object({
  orderId: z.string().uuid(),
  provider: z.enum(ONLINE_PAYMENT_PROVIDERS),
  idempotencyKey: z.string().trim().min(8).max(128),
  amount: z.number().finite().positive().optional(),
});

class PaymentCreateError extends Error {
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

function buildOrderVietQrAddInfo(orderId: string): string {
  return `POS${orderId.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

function serializePayment<T extends { amount: unknown }>(payment: T) {
  return {
    ...payment,
    amount: toNumber(payment.amount, 0),
  };
}

function isSameIdempotentRequest(
  existing: { orderId: string; provider: PaymentProvider; amount: unknown },
  expected: { orderId: string; provider: PaymentProvider; amount: number },
): boolean {
  return (
    existing.orderId === expected.orderId &&
    existing.provider === expected.provider &&
    Math.abs(toNumber(existing.amount, 0) - expected.amount) < 0.01
  );
}

function buildVietQrArtifacts(orderId: string, amount: number): {
  qrCode: string | null;
  vietQrImageUrl: string | null;
  configured: boolean;
} {
  const account = getConfiguredVietQrAccount();
  if (!account) {
    return { qrCode: null, vietQrImageUrl: null, configured: false };
  }
  const addInfo = buildOrderVietQrAddInfo(orderId);
  return {
    configured: true,
    qrCode: buildVietQrPayload({
      bankBin: account.bankBin,
      accountNo: account.accountNo,
      amount,
      addInfo,
    }),
    vietQrImageUrl: buildVietQrImageUrl({
      bankBin: account.bankBin,
      accountNo: account.accountNo,
      accountName: account.accountName,
      amount,
      addInfo,
      template: "compact2",
    }),
  };
}

export async function POST(request: Request) {
  try {
    const authRes = await authenticateStaffOrQr(request, "order.write");
    if (!authRes.ok) return authRes.response;

    const parsedBody = await parseJsonBody(request, CreatePaymentBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const { orderId, provider, idempotencyKey, amount: requestedAmount } = parsedBody.data;

    try {
      const txResult = await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          // Lock the Order row first so concurrent payment initiations serialize cleanly
          await tx.$queryRaw(
            Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
          );

          const order = await tx.order.findUnique({
            where: { id: orderId },
            select: {
              id: true,
              branchId: true,
              tableId: true,
              shiftId: true,
              status: true,
              paymentStatus: true,
              totalAmount: true,
              table: {
                select: {
                  id: true,
                  qrVersion: true,
                },
              },
            },
          });

          if (!order) {
            throw new PaymentCreateError(404, "Order not found");
          }

          if (authRes.kind === "qr") {
            if (order.branchId !== authRes.qr.branchId || order.tableId !== authRes.qr.tableId) {
              throw new PaymentCreateError(403, "Forbidden");
            }
            const tokenQrVersion = extractQrSessionVersion(authRes.qr);
            if (
              tokenQrVersion !== undefined &&
              (!order.table || order.table.qrVersion !== tokenQrVersion)
            ) {
              throw new PaymentCreateError(
                401,
                "Phiên QR đã hết hạn. Vui lòng quét lại mã QR trên bàn.",
              );
            }
          } else if (
            !isBranchScopeAllowed({
              role: authRes.auth.role,
              userBranchId: authRes.auth.branchId,
              requestedBranchId: order.branchId,
            })
          ) {
            throw new PaymentCreateError(403, "Forbidden");
          }

          if (order.status === OrderStatus.CANCELLED) {
            throw new PaymentCreateError(409, "Đơn hàng đã bị hủy");
          }
          if (order.paymentStatus === PayStatus.PAID) {
            throw new PaymentCreateError(409, "Đơn hàng đã được thanh toán");
          }

          const succeededAgg = await tx.payment.aggregate({
            where: {
              orderId,
              status: PaymentStatus.SUCCEEDED,
            },
            _sum: { amount: true },
          });

          const totalAmount = Math.round(toNumber(order.totalAmount, 0));
          const succeededPaymentsSum = Math.round(toNumber(succeededAgg._sum.amount, 0));
          const balanceDue = Math.max(0, totalAmount - succeededPaymentsSum);

          if (balanceDue <= 0) {
            throw new PaymentCreateError(409, "Đơn hàng không còn số dư cần thanh toán");
          }

          let chargeAmount = balanceDue;
          if (requestedAmount !== undefined) {
            const roundedRequested = Math.round(requestedAmount);
            if (roundedRequested <= 0) {
              throw new PaymentCreateError(400, "Số tiền thanh toán phải lớn hơn 0");
            }
            if (roundedRequested > balanceDue) {
              throw new PaymentCreateError(
                400,
                "Số tiền thanh toán vượt quá số tiền còn lại của đơn hàng",
              );
            }
            if (authRes.kind === "qr" && roundedRequested !== balanceDue) {
              throw new PaymentCreateError(
                400,
                "Số tiền thanh toán phải khớp số dư còn lại của đơn hàng",
              );
            }
            chargeAmount = roundedRequested;
          }

          const existing = await tx.payment.findUnique({ where: { idempotencyKey } });
          if (existing) {
            if (!isSameIdempotentRequest(existing, { orderId, provider, amount: chargeAmount })) {
              throw new PaymentCreateError(
                409,
                "Idempotency key conflict: payment parameters do not match",
              );
            }
            const existingAmount = Math.round(toNumber(existing.amount, chargeAmount));
            const viewToken = signPaymentViewToken(existing.id, existing.orderId);
            const vietQr = buildVietQrArtifacts(existing.orderId, existingAmount);
            const payUrl =
              existing.payUrl ??
              `/pay?paymentId=${existing.id}&token=${encodeURIComponent(viewToken)}`;
            return {
              status: 200 as const,
              payment: existing,
              viewToken,
              payUrl,
              qrCode: existing.qrCode ?? vietQr.qrCode,
              vietQrImageUrl: vietQr.vietQrImageUrl,
            };
          }

          const vietQr = buildVietQrArtifacts(orderId, chargeAmount);
          if (provider === PaymentProvider.VIETQR && !vietQr.configured) {
            throw new PaymentCreateError(503, "Tài khoản VietQR chưa được cấu hình");
          }

          // Supersede any prior PENDING/INITIATED payments so an order never holds unlimited parallel pending intents
          await tx.payment.updateMany({
            where: {
              orderId,
              status: { in: [PaymentStatus.PENDING, PaymentStatus.INITIATED] },
            },
            data: {
              status: PaymentStatus.FAILED,
            },
          });

          const activeShift =
            order.shiftId === null
              ? await tx.shift.findFirst({
                  where: { branchId: order.branchId, status: ShiftStatus.OPEN },
                  select: { id: true },
                  orderBy: { openedAt: "desc" },
                })
              : null;

          const paymentId = crypto.randomUUID();
          const viewToken = signPaymentViewToken(paymentId, orderId);
          const payUrl = `/pay?paymentId=${paymentId}&token=${encodeURIComponent(viewToken)}`;

          const created = await tx.payment.create({
            data: {
              id: paymentId,
              orderId,
              shiftId: order.shiftId ?? activeShift?.id ?? null,
              recordedByUserId: authRes.kind === "staff" ? authRes.auth.userId : null,
              provider,
              status: PaymentStatus.PENDING,
              amount: chargeAmount,
              idempotencyKey,
              payUrl,
              qrCode: vietQr.qrCode,
            },
          });

          return {
            status: 201 as const,
            payment: created,
            viewToken,
            payUrl: created.payUrl,
            qrCode: created.qrCode,
            vietQrImageUrl: vietQr.vietQrImageUrl,
          };
        }),
      );

      return Response.json(
        {
          payment: serializePayment(txResult.payment),
          viewToken: txResult.viewToken,
          payUrl: txResult.payUrl,
          qrCode: txResult.qrCode,
          vietQrImageUrl: txResult.vietQrImageUrl,
        },
        { status: txResult.status },
      );
    } catch (err) {
      if (err instanceof PaymentCreateError) {
        return Response.json({ error: err.message }, { status: err.status });
      }
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        const raced = await prisma.payment.findUnique({ where: { idempotencyKey } });
        if (raced) {
          const racedAmount = Math.round(toNumber(raced.amount, 0));
          const expectedAmount =
            requestedAmount !== undefined ? Math.round(requestedAmount) : racedAmount;
          if (!isSameIdempotentRequest(raced, { orderId, provider, amount: expectedAmount })) {
            return Response.json(
              { error: "Idempotency key conflict: payment parameters do not match" },
              { status: 409 },
            );
          }
          const viewToken = signPaymentViewToken(raced.id, raced.orderId);
          const vietQr = buildVietQrArtifacts(raced.orderId, racedAmount);
          return Response.json({
            payment: serializePayment(raced),
            viewToken,
            payUrl:
              raced.payUrl ?? `/pay?paymentId=${raced.id}&token=${encodeURIComponent(viewToken)}`,
            qrCode: raced.qrCode ?? vietQr.qrCode,
            vietQrImageUrl: vietQr.vietQrImageUrl,
          });
        }
      }
      throw err;
    }
  } catch (error) {
    return mapPrismaError(error, "POST /api/payments");
  }
}

export async function PATCH() {
  return Response.json(
    { error: "Direct payment mutation is disabled. Use signed webhooks." },
    { status: 405, headers: { Allow: "POST" } },
  );
}
