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

