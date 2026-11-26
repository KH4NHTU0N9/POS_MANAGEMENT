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
  verifyVnpaySignature,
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
  "x-vnpay-signature",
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

function parseVnpaySuccess(payload: Record<string, unknown>): boolean | null {
  if (typeof payload.success === "boolean") return payload.success;
  if (typeof payload.vnp_ResponseCode === "string" && payload.vnp_ResponseCode.trim().length > 0) {
    return payload.vnp_ResponseCode.trim() === "00";
  }
  return null;
}

function parseStrictPositiveInteger(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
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

type ParsedVnpayAmount =
  | { kind: "vnp_Amount"; minorUnits: number; majorVnd: number | null }
  | { kind: "amount"; majorVnd: number };

function parseVnpayPayloadAmount(payload: Record<string, unknown>): ParsedVnpayAmount | null {
  const hasVnpAmount = payload.vnp_Amount !== undefined && payload.vnp_Amount !== null;
  const hasAmount = payload.amount !== undefined && payload.amount !== null;

  if (!hasVnpAmount && !hasAmount) {
    return null;
  }

  if (hasVnpAmount) {
    const minorUnits = parseStrictPositiveInteger(payload.vnp_Amount);
    if (minorUnits === null) return null;

    if (hasAmount) {
      const majorVnd = parseStrictPositiveAmount(payload.amount);
      if (majorVnd === null) return null;
      return { kind: "vnp_Amount", minorUnits, majorVnd };
    }

    return { kind: "vnp_Amount", minorUnits, majorVnd: null };
  }

  const majorVnd = parseStrictPositiveAmount(payload.amount);
  if (majorVnd === null) return null;
  return { kind: "amount", majorVnd };
}

function doesVnpayAmountMatch(parsed: ParsedVnpayAmount, expectedVnd: number): boolean {
  if (parsed.kind === "vnp_Amount") {
    if (parsed.minorUnits !== expectedVnd * 100) {
      return false;
    }
    if (
      parsed.majorVnd !== null &&
      (Math.round(parsed.majorVnd) !== expectedVnd ||
        Math.abs(parsed.majorVnd - expectedVnd) >= 0.01)
    ) {
      return false;
    }
    return true;
  }

  return (
    Math.round(parsed.majorVnd) === expectedVnd && Math.abs(parsed.majorVnd - expectedVnd) < 0.01
  );
}

function extractVnpayEventRef(payload: Record<string, unknown>): string | null {
  const txNo = payload["vnp_TransactionNo"];
  if (typeof txNo === "number" && Number.isFinite(txNo) && txNo !== 0) {
    return String(txNo);
  }
  if (typeof txNo === "string") {
    const trimmed = txNo.trim();
    if (trimmed.length > 0 && trimmed !== "0") {
      return trimmed.slice(0, 128);
    }
  }

  const txnRef = payload["vnp_TxnRef"];
  if (typeof txnRef === "string" && txnRef.trim().length > 0) {
    return txnRef.trim().slice(0, 128);
  }

  const customRef = payload["providerEventRef"];
  if (typeof customRef === "string" && customRef.trim().length > 0) {
    return customRef.trim().slice(0, 128);
  }

  return null;
}

