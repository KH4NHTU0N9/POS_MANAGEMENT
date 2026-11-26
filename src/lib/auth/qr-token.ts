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

