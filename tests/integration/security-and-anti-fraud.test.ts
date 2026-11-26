import "dotenv/config";
import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthChannel,
  BillPrintType,
  CashEntryType,
  OrderStatus,
  OverrideAction,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  PayStatus,
  Prisma,
  Role,
  TableStatus,
} from "@prisma/client";

const cookieJar = vi.hoisted(() => ({
  token: null as string | null,
}));

vi.mock("@/lib/auth/cookies", () => ({
  setSessionCookie: vi.fn(async (token: string) => {
    cookieJar.token = token;
  }),
  clearSessionCookie: vi.fn(async () => {
    cookieJar.token = null;
  }),
  getSessionCookie: vi.fn(async () => cookieJar.token),
}));

import { prisma } from "@/lib/db";
import { signSessionToken, type SessionChannel } from "@/lib/auth/jwt";
import { hashPassword } from "@/lib/auth/password";
import { resetRateLimit } from "@/lib/auth/rate-limit";
import { AuthError, requireAuth } from "@/lib/auth/session";
import { toNumber } from "@/lib/format";
import {
  buildCanonicalQuery,
  hmacSha256Hex,
  hmacSha512Hex,
  WEBHOOK_MAX_BODY_BYTES,
} from "@/lib/payments/signature";

import { POST as posLoginPOST } from "@/app/api/auth/pos/login/route";
import { POST as adminLoginPOST } from "@/app/api/auth/admin/login/route";
import { POST as posOverridePOST } from "@/app/api/auth/pos/override/route";
import { POST as posOrdersPOST, GET as posOrdersGET } from "@/app/api/pos/orders/route";
import { POST as checkoutPOST } from "@/app/api/pos/orders/[orderId]/checkout/route";
import { POST as printBillPOST } from "@/app/api/pos/orders/[orderId]/print-bill/route";
import { PATCH as orderPATCH } from "@/app/api/orders/[orderId]/route";
import { POST as orderRefundPOST } from "@/app/api/orders/[orderId]/refund/route";
import { POST as paymentsPOST } from "@/app/api/payments/route";
import { GET as paymentByIdGET } from "@/app/api/payments/[paymentId]/route";
import { POST as momoWebhookPOST } from "@/app/api/webhooks/momo/route";
import { POST as vnpayWebhookPOST } from "@/app/api/webhooks/vnpay/route";
import { POST as adminProductsPOST } from "@/app/api/admin/products/route";
import { PATCH as adminSettingsPATCH, POST as adminSettingsPOST } from "@/app/api/admin/settings/route";
import { PATCH as adminCustomersPATCH } from "@/app/api/admin/customers/route";

const QA_LOCKOUT_PHONE = "0999000001";
const QA_LOCKOUT_PIN = "741852";
const QA_INACTIVE_PHONE = "0999000002";
const QA_INACTIVE_EMAIL = "qa-inactive@krinnt.local";
const QA_INACTIVE_PIN = "852963";
const QA_INACTIVE_PASS = "Inactive@12345";

type SeededActor = {
  id: string;
  role: Role;
  branchId: string | null;
  phone: string;
  email: string | null;
};

function jsonReq(
  url: string,
  method: string,
  body?: unknown,
  headers?: Record<string, string>,
): Request {
  return new Request(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(headers ?? {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function getPgErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const errObj = error as {
    code?: unknown;
    meta?: { code?: unknown; message?: unknown };
    cause?: { code?: unknown };
    message?: unknown;
  };
  if (typeof errObj.meta?.code === "string") return errObj.meta.code;
  if (typeof errObj.cause?.code === "string") return errObj.cause.code;
  if (typeof errObj.code === "string" && /^\d{5}$/.test(errObj.code)) return errObj.code;
  const msg = String(errObj.meta?.message ?? errObj.message ?? "");
  const match = msg.match(/SQLSTATE\s*`?(\d{5})`?/i) ?? msg.match(/\b(23001)\b/);
  return match?.[1] ?? null;
}

