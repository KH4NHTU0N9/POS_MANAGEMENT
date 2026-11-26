import { ItemStatus, PaymentStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getSessionCookie } from "@/lib/auth/cookies";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { verifyQrSession, type QrSessionPayload } from "@/lib/auth/qr-token";
import { can } from "@/lib/auth/rbac";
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

