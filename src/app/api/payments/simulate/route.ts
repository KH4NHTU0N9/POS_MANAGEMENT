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
import { can } from "@/lib/auth/rbac";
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

