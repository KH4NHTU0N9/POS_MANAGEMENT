import crypto from "node:crypto";
import { getAuthSecretString } from "@/lib/auth/jwt";

export const QR_SESSION_TTL_SECONDS = 4 * 60 * 60; // 4 hours

export type QrSessionInput = {
  tableId: string;
  branchId: string;
  qrToken: string;
  qrVersion?: number;
};

export type QrSessionPayload = QrSessionInput & {
  iat: number;
  exp: number;
};

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function signBody(body: string): string {
  return crypto
    .createHmac("sha256", getAuthSecretString())
    .update(body)
    .digest("base64url");
}

export function signQrSession(
  input: QrSessionInput,
  ttlSeconds: number = QR_SESSION_TTL_SECONDS,
): string {
  if (input.qrVersion !== undefined && !isPositiveInteger(input.qrVersion)) {
    throw new Error("Invalid qrVersion: must be a positive integer");
  }

  const now = Math.floor(Date.now() / 1000);
  const safeTtl = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? Math.floor(ttlSeconds) : QR_SESSION_TTL_SECONDS;
  const payload: QrSessionPayload = {
    tableId: input.tableId,
    branchId: input.branchId,
    qrToken: input.qrToken,
    ...(input.qrVersion !== undefined ? { qrVersion: input.qrVersion } : {}),
    iat: now,
    exp: now + safeTtl,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = signBody(body);
  return `${body}.${signature}`;
}

export function verifyQrSession(token: string): QrSessionPayload | null {
  if (typeof token !== "string" || token.length === 0) return null;
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf(".")) return null;

  const body = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  if (!body || !providedSig) return null;

  const expectedSig = signBody(body);
  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<QrSessionPayload>;
    if (
      typeof parsed.tableId !== "string" ||
      parsed.tableId.length === 0 ||
      typeof parsed.branchId !== "string" ||
      parsed.branchId.length === 0 ||
      typeof parsed.qrToken !== "string" ||
      parsed.qrToken.length === 0 ||
      typeof parsed.iat !== "number" ||
      !Number.isFinite(parsed.iat) ||
      typeof parsed.exp !== "number" ||
      !Number.isFinite(parsed.exp)
    ) {
      return null;
    }

    if (parsed.qrVersion !== undefined && !isPositiveInteger(parsed.qrVersion)) {
      return null;
    }

    const now = Math.floor(Date.now() / 1000);
    if (parsed.exp <= now) return null;

    return {
      tableId: parsed.tableId,
      branchId: parsed.branchId,
      qrToken: parsed.qrToken,
      ...(parsed.qrVersion !== undefined ? { qrVersion: parsed.qrVersion } : {}),
      iat: parsed.iat,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}
