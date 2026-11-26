import crypto from "node:crypto";
import { z } from "zod";
import { getAuthSecretString } from "@/lib/auth/jwt";

const DISPLAY_TOKEN_TTL_SECONDS = 24 * 60 * 60; // 24h branch display pairing token

export type DisplayTokenPayload = {
  branchId: string;
  exp: number;
};

export const DisplayItemSchema = z.object({
  name: z.string().trim().min(1).max(160),
  variantName: z.string().trim().max(80).nullable().optional(),
  quantity: z.number().finite().positive(),
  unit: z.string().trim().max(30).optional(),
  unitPrice: z.number().finite().min(0),
  lineTotal: z.number().finite().min(0),
  note: z.string().trim().max(240).nullable().optional(),
});

export const DisplayStateSchema = z.object({
  mode: z.enum(["IDLE", "CART", "PAYMENT", "PAID"]),
  branchName: z.string().trim().max(120).optional(),
  tableName: z.string().trim().max(120).nullable().optional(),
  orderCode: z.string().trim().max(40).nullable().optional(),
  customerName: z.string().trim().max(120).nullable().optional(),
  items: z.array(DisplayItemSchema).max(200).default([]),
  subtotal: z.number().finite().min(0).default(0),
  discount: z.number().finite().min(0).default(0),
  pointsDiscount: z.number().finite().min(0).default(0),
  serviceCharge: z.number().finite().min(0).default(0),
  tax: z.number().finite().min(0).default(0),
  totalAmount: z.number().finite().min(0).default(0),
  paidAmount: z.number().finite().min(0).optional(),
  changeAmount: z.number().finite().min(0).optional(),
  qrUrl: z.string().trim().max(1000).nullable().optional(),
  bankAccountLabel: z.string().trim().max(160).nullable().optional(),
  paymentRef: z.string().trim().max(120).nullable().optional(),
  updatedAt: z.string().optional(),
});

export type DisplayStatePayload = z.infer<typeof DisplayStateSchema>;

type DisplayStoreState = {
  snapshots?: Map<string, DisplayStatePayload>;
};

const globalDisplayStore = globalThis as unknown as DisplayStoreState;
if (!globalDisplayStore.snapshots) {
  globalDisplayStore.snapshots = new Map<string, DisplayStatePayload>();
}

function getSigningKey(): Buffer {
  return crypto
    .createHmac("sha256", getAuthSecretString())
    .update("krinnt-display-v1")
    .digest();
}

export function signDisplayToken(
  branchId: string,
  ttlSeconds: number = DISPLAY_TOKEN_TTL_SECONDS,
): string {
  const payload: DisplayTokenPayload = {
    branchId: branchId.trim(),
    exp: Math.floor(Date.now() / 1000) + Math.max(60, Math.floor(ttlSeconds)),
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSigningKey())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyDisplayToken(token: string): DisplayTokenPayload | null {
  const parts = token.trim().split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac("sha256", getSigningKey())
    .update(encoded)
    .digest("base64url");

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const candidate = parsed as { branchId?: unknown; exp?: unknown };
    if (typeof candidate.branchId !== "string" || candidate.branchId.trim().length === 0) {
      return null;
    }
    if (typeof candidate.exp !== "number" || !Number.isFinite(candidate.exp)) {
      return null;
    }
    if (candidate.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return {
      branchId: candidate.branchId.trim(),
      exp: candidate.exp,
    };
  } catch {
    return null;
  }
}

export function setBranchDisplaySnapshot(
  branchId: string,
  state: DisplayStatePayload,
): DisplayStatePayload {
  const normalized: DisplayStatePayload = {
    ...state,
    updatedAt: state.updatedAt ?? new Date().toISOString(),
  };
  globalDisplayStore.snapshots!.set(branchId, normalized);
  return normalized;
}

export function getBranchDisplaySnapshot(branchId: string): DisplayStatePayload | null {
  return globalDisplayStore.snapshots!.get(branchId) ?? null;
}
