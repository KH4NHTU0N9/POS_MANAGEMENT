import "dotenv/config";
import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthChannel,
  KitchenStation,
  OrderStatus,
  Role,
  TableStatus,
  TransactionType,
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
import { withSerializableRetry } from "@/lib/db-retry";
import { signSessionToken } from "@/lib/auth/jwt";
import { resetRateLimit } from "@/lib/auth/rate-limit";
import {
  deductInventory,
  ExpiredInventoryError,
  InsufficientInventoryError,
} from "@/lib/enterprise/inventory";
import { toNumber } from "@/lib/format";
import { POST as posOrdersPOST } from "@/app/api/pos/orders/route";
import { POST as checkoutPOST } from "@/app/api/pos/orders/[orderId]/checkout/route";

function jsonReq(
  url: string,
  method: string,
  body: unknown,
  headers?: Record<string, string>,
): Request {
  return new Request(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(headers ?? {}),
    },
    body: JSON.stringify(body),
  });
}

