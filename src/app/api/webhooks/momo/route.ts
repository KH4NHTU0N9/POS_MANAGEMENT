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
import { getClientIp } from "@/lib/auth/rate-limit";
import { toNumber } from "@/lib/format";
import {
  readRawBodyWithLimit,
  verifyMomoSignature,
  WEBHOOK_MAX_BODY_BYTES,
} from "@/lib/payments/signature";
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

const UuidSchema = z.string().uuid();

const SAFE_HEADER_ALLOWLIST = [
  "content-type",
  "content-length",
  "user-agent",
  "x-request-id",
  "x-forwarded-for",
  "x-momo-signature",
] as const;

class DuplicatePaymentEventError extends Error {
  constructor() {
    super("Duplicate provider payment event");
  }
}

function isPrismaUniqueViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === "P2002";
  }
  if (error && typeof error === "object" && "code" in error) {
    return (error as { code?: unknown }).code === "P2002";
  }
  return false;
}

function pickSafeHeaders(headers: Headers): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const name of SAFE_HEADER_ALLOWLIST) {
    const val = headers.get(name);
    if (val !== null) safe[name] = val;
  }
  return safe;
}

function parseMomoSuccess(payload: Record<string, unknown>): boolean | null {
  if (typeof payload.success === "boolean") return payload.success;
  if (typeof payload.resultCode === "number" && Number.isFinite(payload.resultCode)) {
    return payload.resultCode === 0;
  }
  if (typeof payload.resultCode === "string" && /^\d+$/.test(payload.resultCode.trim())) {
    return Number(payload.resultCode.trim()) === 0;
  }
  return null;
}

function parseStrictPositiveAmount(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function extractMomoEventRef(payload: Record<string, unknown>): string | null {
  const candidates = [payload["transId"], payload["requestId"], payload["providerEventRef"]];
  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate !== 0) {
      return String(candidate);
    }
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed.length > 0 && trimmed !== "0") {
        return trimmed.slice(0, 128);
      }
    }
  }
  return null;
}

