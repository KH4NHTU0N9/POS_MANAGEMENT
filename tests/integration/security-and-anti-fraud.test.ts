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

describe("Security & Anti-Fraud Integration Suite (Real Route Handlers + PostgreSQL 16)", () => {
  let mainBranchId: string;
  let zeroBomVariantId: string;
  let zeroBomUnitPrice: number;
  let adminActor: SeededActor;
  let managerActor: SeededActor;
  let cashierActor: SeededActor;
  let waiterActor: SeededActor;
  let qaLockoutUserId: string;
  let qaInactiveUserId: string;

  const createdSessionJtis: string[] = [];
  const createdTableIds: string[] = [];
  const createdOrderIds: string[] = [];
  const createdCustomerIds: string[] = [];
  const createdOverrideIds: string[] = [];
  const createdIdempotencyScopes: string[] = [];

  const originalTrustedProxies = process.env["TRUSTED_PROXY_CIDRS"];

  async function issueSession(actor: SeededActor, channel: SessionChannel): Promise<string> {
    const jti = crypto.randomUUID();
    const ttlSeconds = 3600;
    await prisma.session.create({
      data: {
        userId: actor.id,
        jti,
        channel: channel === "ADMIN" ? AuthChannel.ADMIN : AuthChannel.POS,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      },
    });
    createdSessionJtis.push(jti);
    return signSessionToken(
      {
        sub: actor.id,
        jti,
        branchId: actor.branchId,
        role: actor.role,
        channel,
      },
      ttlSeconds,
    );
  }

  async function createTempTable(tag: string) {
    const uniq = crypto.randomBytes(4).toString("hex");
    const table = await prisma.table.create({
      data: {
        branchId: mainBranchId,
        name: `QA-${tag}-${uniq}`,
        qrToken: `qa-qr-${tag}-${uniq}`,
        group: "QA Isolation",
        capacity: 4,
        status: TableStatus.AVAILABLE,
      },
    });
    createdTableIds.push(table.id);
    return table;
  }

  async function createTempCustomer(tag: string, initialDebt = 0, initialPoints = 50) {
    const uniq = crypto.randomBytes(4).toString("hex").toUpperCase();
    const customer = await prisma.customer.create({
      data: {
        branchId: mainBranchId,
        code: `QA-${tag}-${uniq}`,
        name: `QA Customer ${tag} ${uniq}`,
        phone: `097${Math.floor(1000000 + Math.random() * 8999999)}`,
        group: "Thường",
        debt: initialDebt,
        points: initialPoints,
      },
    });
    createdCustomerIds.push(customer.id);
    return customer;
  }

  async function createPosOrderViaRoute(
    actorToken: string,
    tableId: string,
    qty = 2,
  ): Promise<{ id: string; totalAmount: number; version: number }> {
    cookieJar.token = actorToken;
    const res = await posOrdersPOST(
      jsonReq("http://localhost/api/pos/orders", "POST", {
        tableId,
        channel: "DINE_IN",
        guestCount: 2,
        items: [{ variantId: zeroBomVariantId, qty }],
      }),
    );
    const body = (await res.json()) as {
      success?: boolean;
      data?: { order?: { id: string; totalAmount: number; version: number } };
      error?: string;
    };
    expect(res.status, `createPosOrderViaRoute failed: ${JSON.stringify(body)}`).toBe(201);
    const order = body.data?.order;
    expect(order?.id).toBeTruthy();
    createdOrderIds.push(order!.id);
    return order!;
  }

  beforeAll(async () => {
    delete process.env["TRUSTED_PROXY_CIDRS"];
    resetRateLimit();

    const branch = await prisma.branch.findUniqueOrThrow({
      where: { name: "Main Branch" },
      select: { id: true },
    });
    mainBranchId = branch.id;

    // Use zero-BOM seeded variant (Ếch chiên giòn Tiêu chuẩn) so seeded inventory stays untouched
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { isActive: true, isAvailable: true, bomItems: { none: {} } },
      orderBy: { sku: "asc" },
      select: {
        id: true,
        priceEntries: {
          where: { priceBook: { branchId: mainBranchId, isActive: true } },
          select: { price: true },
          take: 1,
        },
      },
    });
    zeroBomVariantId = variant.id;
    zeroBomUnitPrice = toNumber(variant.priceEntries[0]?.price, 100000);

    const seededUsers = await prisma.user.findMany({
      where: { phone: { in: ["0900000000", "0900000001", "0900000002", "0900000004"] } },
      include: { role: true },
    });
    const byPhone = new Map(seededUsers.map((u) => [u.phone, u]));

    const makeActor = (phone: string, role: Role): SeededActor => {
      const u = byPhone.get(phone);
      if (!u) throw new Error(`Seeded user ${phone} not found; run prisma db seed first`);
      return {
        id: u.id,
        role,
        branchId: u.branchId,
        phone: u.phone,
        email: u.email,
      };
    };

    adminActor = makeActor("0900000000", Role.ADMIN);
    managerActor = makeActor("0900000002", Role.MANAGER);
    cashierActor = makeActor("0900000001", Role.CASHIER);
    waiterActor = makeActor("0900000004", Role.WAITER);

    // Ensure seeded users have clean lockout state
    await prisma.user.updateMany({
      where: { id: { in: [adminActor.id, managerActor.id, cashierActor.id, waiterActor.id] } },
      data: { isActive: true, failedAttempts: 0, lockedUntil: null },
    });

    const cashierRole = await prisma.userRole.findUniqueOrThrow({ where: { name: "CASHIER" } });
    const managerRole = await prisma.userRole.findUniqueOrThrow({ where: { name: "MANAGER" } });

    const [lockoutPinHash, inactivePinHash, inactivePassHash] = await Promise.all([
      hashPassword(QA_LOCKOUT_PIN),
      hashPassword(QA_INACTIVE_PIN),
      hashPassword(QA_INACTIVE_PASS),
    ]);

    const lockoutUser = await prisma.user.upsert({
      where: { phone: QA_LOCKOUT_PHONE },
      update: {
        name: "QA Lockout Test Cashier",
        roleId: cashierRole.id,
        branchId: mainBranchId,
        passcode: lockoutPinHash,
        isActive: true,
        failedAttempts: 0,
        lockedUntil: null,
      },
      create: {
        phone: QA_LOCKOUT_PHONE,
        name: "QA Lockout Test Cashier",
        roleId: cashierRole.id,
        branchId: mainBranchId,
        passcode: lockoutPinHash,
        isActive: true,
        failedAttempts: 0,
        lockedUntil: null,
      },
    });
    qaLockoutUserId = lockoutUser.id;

    const inactiveUser = await prisma.user.upsert({
      where: { phone: QA_INACTIVE_PHONE },
      update: {
        email: QA_INACTIVE_EMAIL,
        name: "QA Inactive Test User",
        roleId: managerRole.id,
        branchId: mainBranchId,
        passcode: inactivePinHash,
        passwordHash: inactivePassHash,
        isActive: true,
        failedAttempts: 0,
        lockedUntil: null,
      },
      create: {
        phone: QA_INACTIVE_PHONE,
        email: QA_INACTIVE_EMAIL,
        name: "QA Inactive Test User",
        roleId: managerRole.id,
        branchId: mainBranchId,
        passcode: inactivePinHash,
        passwordHash: inactivePassHash,
        isActive: true,
        failedAttempts: 0,
        lockedUntil: null,
      },
    });
    qaInactiveUserId = inactiveUser.id;
  });

  beforeEach(() => {
    cookieJar.token = null;
    resetRateLimit();
  });

  afterAll(async () => {
    cookieJar.token = null;
    resetRateLimit();

    if (originalTrustedProxies === undefined) {
      delete process.env["TRUSTED_PROXY_CIDRS"];
    } else {
      process.env["TRUSTED_PROXY_CIDRS"] = originalTrustedProxies;
    }

    // 1. Clean up sessions created by tests (plus any sessions created by login routes for QA users)
    if (createdSessionJtis.length > 0) {
      await prisma.session.deleteMany({ where: { jti: { in: createdSessionJtis } } });
    }
    await prisma.session.deleteMany({
      where: { userId: { in: [qaLockoutUserId, qaInactiveUserId] } },
    });

    // 2. Clean up idempotency records & override approvals
    if (createdIdempotencyScopes.length > 0) {
      await prisma.idempotencyRecord.deleteMany({
        where: { scope: { in: createdIdempotencyScopes } },
      });
    }
    if (createdOverrideIds.length > 0) {
      await prisma.overrideApproval.deleteMany({
        where: { id: { in: createdOverrideIds } },
      });
    }

    // 3. Clean up test orders WITHOUT breaking append-only triggers on BillPrintLog / CashEntry / AccountingEntry
    if (createdOrderIds.length > 0) {
      const [printRefs, cashRefs, acctRefs] = await Promise.all([
        prisma.billPrintLog.findMany({
          where: { orderId: { in: createdOrderIds } },
          select: { orderId: true },
        }),
        prisma.cashEntry.findMany({
          where: { orderId: { in: createdOrderIds } },
          select: { orderId: true },
        }),
        prisma.accountingEntry.findMany({
          where: { orderId: { in: createdOrderIds } },
          select: { orderId: true },
        }),
      ]);

      const pinnedOrderIds = new Set<string>([
        ...printRefs.map((r) => r.orderId),
        ...cashRefs.map((r) => r.orderId).filter((id): id is string => Boolean(id)),
        ...acctRefs.map((r) => r.orderId).filter((id): id is string => Boolean(id)),
      ]);

      const pinnedList = createdOrderIds.filter((id) => pinnedOrderIds.has(id));
      const deletableList = createdOrderIds.filter((id) => !pinnedOrderIds.has(id));

      // Detach temp Table & Customer FKs on orders pinned by immutable logs so temp Tables/Customers delete cleanly
      if (pinnedList.length > 0) {
        await prisma.order.updateMany({
          where: { id: { in: pinnedList } },
          data: {
            tableId: null,
            customerId: null,
            status: OrderStatus.CANCELLED,
            debtAmount: 0,
          },
        });
      }

      if (deletableList.length > 0) {
        const payments = await prisma.payment.findMany({
          where: { orderId: { in: deletableList } },
          select: { id: true },
        });
        const paymentIds = payments.map((p) => p.id);
        if (paymentIds.length > 0) {
          await prisma.paymentEvent.deleteMany({ where: { paymentId: { in: paymentIds } } });
          await prisma.payment.deleteMany({ where: { id: { in: paymentIds } } });
        }
        await prisma.orderItem.deleteMany({ where: { orderId: { in: deletableList } } });
        await prisma.order.deleteMany({ where: { id: { in: deletableList } } });
      }
    }

    // 4. Delete temporary Tables & Customers
    if (createdTableIds.length > 0) {
      await prisma.orderTable.deleteMany({ where: { tableId: { in: createdTableIds } } });
      await prisma.table.deleteMany({ where: { id: { in: createdTableIds } } });
    }
    if (createdCustomerIds.length > 0) {
      await prisma.customer.deleteMany({ where: { id: { in: createdCustomerIds } } });
    }

    // 5. Reset reusable QA users cleanly (never DELETE users referenced by immutable AuditLog)
    await prisma.user.updateMany({
      where: { id: { in: [qaLockoutUserId, qaInactiveUserId] } },
      data: { isActive: false, failedAttempts: 0, lockedUntil: null },
    });
    await prisma.user.updateMany({
      where: { id: { in: [adminActor.id, managerActor.id, cashierActor.id, waiterActor.id] } },
      data: { isActive: true, failedAttempts: 0, lockedUntil: null },
    });
  });

  // =========================================================================
  // 1. Auth & Lockout (T4)
  // =========================================================================
  describe("1. Auth & Lockout (T4)", () => {
    it("blocks ADMIN and MANAGER PIN login on POST /api/auth/pos/login with 403", async () => {
      const adminRes = await posLoginPOST(
        jsonReq("http://localhost/api/auth/pos/login", "POST", {
          phone: "0900000000",
          pin: "246890",
          branchId: mainBranchId,
        }),
      );
      expect(adminRes.status).toBe(403);
      expect(cookieJar.token).toBeNull();

      const managerRes = await posLoginPOST(
        jsonReq("http://localhost/api/auth/pos/login", "POST", {
          phone: "0900000002",
          pin: "258091",
          branchId: mainBranchId,
        }),
      );
      expect(managerRes.status).toBe(403);
      expect(cookieJar.token).toBeNull();
    });

    it("ignores rotating spoofed X-Forwarded-For headers and triggers 423 Locked after 5 wrong PINs", async () => {
      delete process.env["TRUSTED_PROXY_CIDRS"];

      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const res = await posLoginPOST(
          jsonReq(
            "http://localhost/api/auth/pos/login",
            "POST",
            {
              phone: QA_LOCKOUT_PHONE,
              pin: "999999",
              branchId: mainBranchId,
            },
            {
              "x-forwarded-for": `198.51.100.${attempt}`,
              "x-real-ip": `203.0.113.${attempt}`,
            },
          ),
        );
        expect(res.status, `Attempt ${attempt} should return 401`).toBe(401);
      }

      const lockedUser = await prisma.user.findUniqueOrThrow({
        where: { id: qaLockoutUserId },
        select: { failedAttempts: true, lockedUntil: true },
      });
      expect(lockedUser.failedAttempts).toBe(5);
      expect(lockedUser.lockedUntil).not.toBeNull();
      expect(lockedUser.lockedUntil!.getTime()).toBeGreaterThan(Date.now());

      // 6th request with a freshly spoofed X-Forwarded-For + even the CORRECT PIN MUST return 423 Locked
      const lockedRes = await posLoginPOST(
        jsonReq(
          "http://localhost/api/auth/pos/login",
          "POST",
          {
            phone: QA_LOCKOUT_PHONE,
            pin: QA_LOCKOUT_PIN,
            branchId: mainBranchId,
          },
          {
            "x-forwarded-for": "198.51.100.99",
          },
        ),
      );
      expect(lockedRes.status).toBe(423);
      expect(Number(lockedRes.headers.get("retry-after"))).toBeGreaterThan(0);

      // Verify AUTH_LOCKOUT audit entry recorded with direct-client (not spoofed header)
      const lockoutAudit = await prisma.auditLog.findFirst({
        where: {
          action: "AUTH_LOCKOUT",
          entity: "User",
          entityId: qaLockoutUserId,
        },
        orderBy: { createdAt: "desc" },
      });
      expect(lockoutAudit).not.toBeNull();
      expect(lockoutAudit?.ipAddress).toBe("direct-client");
    });

    it("rejects deactivated isActive:false user on login (403) and invalidates existing session in requireAuth", async () => {
      // Issue a valid real DB session while user is active
      const activeSessionToken = await issueSession(
        {
          id: qaInactiveUserId,
          role: Role.MANAGER,
          branchId: mainBranchId,
          phone: QA_INACTIVE_PHONE,
          email: QA_INACTIVE_EMAIL,
        },
        "POS",
      );
      const validBefore = await requireAuth(activeSessionToken);
      expect(validBefore.userId).toBe(qaInactiveUserId);

      // Deactivate user in DB
      await prisma.user.update({
        where: { id: qaInactiveUserId },
        data: { isActive: false },
      });

      // POS PIN login rejected with 403
      const posLoginRes = await posLoginPOST(
        jsonReq("http://localhost/api/auth/pos/login", "POST", {
          phone: QA_INACTIVE_PHONE,
          pin: QA_INACTIVE_PIN,
          branchId: mainBranchId,
        }),
      );
      expect(posLoginRes.status).toBe(403);

      // Admin password login rejected with 403
      const adminLoginRes = await adminLoginPOST(
        jsonReq("http://localhost/api/auth/admin/login", "POST", {
          email: QA_INACTIVE_EMAIL,
          password: QA_INACTIVE_PASS,
        }),
      );
      expect(adminLoginRes.status).toBe(403);

      // Existing session immediately fails requireAuth & protected route
      await expect(requireAuth(activeSessionToken)).rejects.toThrow(AuthError);
      await expect(requireAuth(activeSessionToken)).rejects.toThrow(/disabled/i);

      cookieJar.token = activeSessionToken;
      const routeRes = await posOrdersGET(new Request("http://localhost/api/pos/orders"));
      expect(routeRes.status).toBe(401);
    });
  });

  // =========================================================================
  // 2. Order & Checkout Anti-Fraud (T1, T2)
  // =========================================================================
  describe("2. Order & Checkout Anti-Fraud (T1, T2)", () => {
    it("blocks direct paymentStatus/paymentMethod mutation via PATCH /api/orders/[id] (400 PAYMENT_UPDATE_FORBIDDEN)", async () => {
      const cashierToken = await issueSession(cashierActor, "POS");
      const table = await createTempTable("t1-patch");
      const order = await createPosOrderViaRoute(cashierToken, table.id, 1);

      cookieJar.token = cashierToken;
      const patchRes = await orderPATCH(
        jsonReq(`http://localhost/api/orders/${order.id}`, "PATCH", {
          paymentStatus: "PAID",
        }),
        { params: Promise.resolve({ orderId: order.id }) },
      );
      const patchBody = (await patchRes.json()) as { code?: string };
      expect(patchRes.status).toBe(400);
      expect(patchBody.code).toBe("PAYMENT_UPDATE_FORBIDDEN");

      const dbOrder = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
        select: { paymentStatus: true },
      });
      expect(dbOrder.paymentStatus).toBe(PayStatus.UNPAID);
    });

    it("blocks WAITER from calling POST /api/pos/orders/[id]/checkout with 403", async () => {
      const cashierToken = await issueSession(cashierActor, "POS");
      const waiterToken = await issueSession(waiterActor, "POS");
      const table = await createTempTable("t1-waiter");
      const order = await createPosOrderViaRoute(cashierToken, table.id, 1);

      cookieJar.token = waiterToken;
      const res = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order.id}/checkout`, "POST", {
          paymentMethod: "CASH",
          amountPaid: order.totalAmount,
        }),
        { params: Promise.resolve({ orderId: order.id }) },
      );
      expect(res.status).toBe(403);
    });

    it("enforces manager override on 100% manual discount and single-use overrideToken consumption", async () => {
      const cashierToken = await issueSession(cashierActor, "POS");
      const table1 = await createTempTable("t2-disc1");
      const table2 = await createTempTable("t2-disc2");
      const order1 = await createPosOrderViaRoute(cashierToken, table1.id, 2);
      const order2 = await createPosOrderViaRoute(cashierToken, table2.id, 2);
      const customer = await createTempCustomer("T2DISC");

      // 1. CASHIER 100% manual discount WITHOUT overrideToken -> 403 OVERRIDE_REQUIRED
      cookieJar.token = cashierToken;
      const blockedRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order1.id}/checkout`, "POST", {
          paymentMethod: "CASH",
          amountPaid: 0,
          orderDiscount: { type: "PERCENT", value: 100 },
        }),
        { params: Promise.resolve({ orderId: order1.id }) },
      );
      const blockedBody = (await blockedRes.json()) as { code?: string };
      expect(blockedRes.status).toBe(403);
      expect(blockedBody.code).toBe("OVERRIDE_REQUIRED");

      // 2. Obtain single-use overrideToken approved by MANAGER PIN 258091
      const overrideRes = await posOverridePOST(
        jsonReq("http://localhost/api/auth/pos/override", "POST", {
          action: OverrideAction.DISCOUNT_OVERRIDE,
          resourceType: "Order",
          resourceId: order1.id,
          reason: "VIP comp approved by manager",
          approverIdentifier: "0900000002",
          approverPin: "258091",
        }),
      );
      const overrideBody = (await overrideRes.json()) as {
        overrideToken?: string;
        approvedBy?: { id: string; role: string };
      };
      expect(overrideRes.status).toBe(201);
      expect(overrideBody.overrideToken).toBeTruthy();
      expect(overrideBody.approvedBy?.role).toBe("MANAGER");
      const token1 = overrideBody.overrideToken!;
      createdOverrideIds.push(token1);

      // 3. Checkout Order 1 with 100% manual discount + overrideToken -> 200 PAID
      const okRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order1.id}/checkout`, "POST", {
          paymentMethod: "CASH",
          amountPaid: 0,
          orderDiscount: { type: "PERCENT", value: 100 },
          overrideToken: token1,
        }),
        { params: Promise.resolve({ orderId: order1.id }) },
      );
      const okBody = (await okRes.json()) as {
        success?: boolean;
        data?: { order?: { paymentStatus: string; totalAmount: number } };
      };
      expect(okRes.status).toBe(200);
      expect(okBody.success).toBe(true);
      expect(okBody.data?.order?.paymentStatus).toBe("PAID");
      expect(okBody.data?.order?.totalAmount).toBe(0);

      const usedRow = await prisma.overrideApproval.findUniqueOrThrow({
        where: { id: token1 },
        select: { usedAt: true },
      });
      expect(usedRow.usedAt).not.toBeNull();

      // 4. Reusing token1 on Order 2 fails with 403 OVERRIDE_INVALID
      const replayOtherOrderRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order2.id}/checkout`, "POST", {
          paymentMethod: "CASH",
          amountPaid: 0,
          orderDiscount: { type: "PERCENT", value: 100 },
          overrideToken: token1,
        }),
        { params: Promise.resolve({ orderId: order2.id }) },
      );
      const replayOtherBody = (await replayOtherOrderRes.json()) as { code?: string };
      expect(replayOtherOrderRes.status).toBe(403);
      expect(replayOtherBody.code).toBe("OVERRIDE_INVALID");

      // 5. Prove single-use on the EXACT SAME Order (same resourceId & constraintHash) via PARTIAL debt checkout
      const overrideRes2 = await posOverridePOST(
        jsonReq("http://localhost/api/auth/pos/override", "POST", {
          action: OverrideAction.DISCOUNT_OVERRIDE,
          resourceType: "Order",
          resourceId: order2.id,
          reason: "Partial discount approval",
          approverIdentifier: "0900000002",
          approverPin: "258091",
        }),
      );
      expect(overrideRes2.status).toBe(201);
      const token2 = ((await overrideRes2.json()) as { overrideToken: string }).overrideToken;
      createdOverrideIds.push(token2);

      const partialWithOverride = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order2.id}/checkout`, "POST", {
          paymentMethod: "DEBT",
          amountPaid: 10000,
          customerId: customer.id,
          orderDiscount: { type: "PERCENT", value: 10 },
          overrideToken: token2,
        }),
        { params: Promise.resolve({ orderId: order2.id }) },
      );
      expect(partialWithOverride.status).toBe(200);

      // Replaying token2 on the exact same PARTIAL Order 2 MUST fail 403 OVERRIDE_INVALID
      const replaySameOrderRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order2.id}/checkout`, "POST", {
          paymentMethod: "CASH",
          amountPaid: order2.totalAmount,
          customerId: customer.id,
          orderDiscount: { type: "PERCENT", value: 10 },
          overrideToken: token2,
        }),
        { params: Promise.resolve({ orderId: order2.id }) },
      );
      const replaySameBody = (await replaySameOrderRes.json()) as { code?: string };
      expect(replaySameOrderRes.status).toBe(403);
      expect(replaySameBody.code).toBe("OVERRIDE_INVALID");
    });

    it("enforces DEBT customer requirement (400) and posts balanced CashEntry + AccountingEntry on PARTIAL debt", async () => {
      const cashierToken = await issueSession(cashierActor, "POS");
      const table = await createTempTable("t2-debt");
      const customer = await createTempCustomer("T2DEBT", 0, 0);
      const order = await createPosOrderViaRoute(cashierToken, table.id, 2);

      // 1. DEBT checkout with customerId: null -> 400 CUSTOMER_REQUIRED_FOR_DEBT
      cookieJar.token = cashierToken;
      const noCustomerRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order.id}/checkout`, "POST", {
          paymentMethod: "DEBT",
          amountPaid: 0,
          customerId: null,
        }),
        { params: Promise.resolve({ orderId: order.id }) },
      );
      const noCustomerBody = (await noCustomerRes.json()) as { code?: string };
      expect(noCustomerRes.status).toBe(400);
      expect(noCustomerBody.code).toBe("CUSTOMER_REQUIRED_FOR_DEBT");

      // 2. PARTIAL debt checkout with customerId and amountPaid > 0
      const partialPaid = 20000;
      const partialRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order.id}/checkout`, "POST", {
          paymentMethod: "DEBT",
          amountPaid: partialPaid,
          customerId: customer.id,
        }),
        { params: Promise.resolve({ orderId: order.id }) },
      );
      const partialBody = (await partialRes.json()) as {
        success?: boolean;
        data?: { order?: { paymentStatus: string; totalAmount: number; debtAmount: number } };
      };
      expect(partialRes.status).toBe(200);
      expect(partialBody.data?.order?.paymentStatus).toBe("PARTIAL");

      const grandTotal = partialBody.data!.order!.totalAmount;
      const expectedDebt = grandTotal - partialPaid;
      expect(partialBody.data?.order?.debtAmount).toBe(expectedDebt);

      // Verify CashEntry(INCOME) for partial cash collected
      const cashEntries = await prisma.cashEntry.findMany({
        where: { orderId: order.id },
      });
      expect(cashEntries.length).toBe(1);
      expect(cashEntries[0]?.type).toBe(CashEntryType.INCOME);
      expect(Math.round(toNumber(cashEntries[0]?.amount, 0))).toBe(partialPaid);

      // Verify balanced double-entry AccountingEntry rows: sum(Debits 1111+1121+131) === sum(Credits 5111+33311) === grandTotal
      const acctEntries = await prisma.accountingEntry.findMany({
        where: { orderId: order.id },
      });
      expect(acctEntries.length).toBeGreaterThanOrEqual(2);

      const sumByDebit = new Map<string, number>();
      const sumByCredit = new Map<string, number>();
      let totalDebit = 0;
      let totalCredit = 0;
      for (const row of acctEntries) {
        const amt = Math.round(toNumber(row.amount, 0));
        sumByDebit.set(row.debit, (sumByDebit.get(row.debit) ?? 0) + amt);
        sumByCredit.set(row.credit, (sumByCredit.get(row.credit) ?? 0) + amt);
        totalDebit += amt;
        totalCredit += amt;
      }

      expect(totalDebit).toBe(totalCredit);
      expect(totalDebit).toBe(grandTotal);
      expect(sumByDebit.get("1111")).toBe(partialPaid);
      expect(sumByDebit.get("131")).toBe(expectedDebt);
      expect((sumByCredit.get("5111") ?? 0) + (sumByCredit.get("33311") ?? 0)).toBe(grandTotal);
    });

    it("blocks cancelling PAID order via PATCH (409 USE_REFUND_ENDPOINT) and executes MANAGER refund with ledger reversals", async () => {
      const cashierToken = await issueSession(cashierActor, "POS");
      const managerToken = await issueSession(managerActor, "POS");
      const table = await createTempTable("t2-refund");
      const order = await createPosOrderViaRoute(cashierToken, table.id, 2);

      // Settle order with CASH
      cookieJar.token = cashierToken;
      const checkoutRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order.id}/checkout`, "POST", {
          paymentMethod: "CASH",
          amountPaid: order.totalAmount,
        }),
        { params: Promise.resolve({ orderId: order.id }) },
      );
      expect(checkoutRes.status).toBe(200);

      // Attempting PATCH { status: "CANCELLED" } on PAID order -> 409 USE_REFUND_ENDPOINT
      const cancelRes = await orderPATCH(
        jsonReq(`http://localhost/api/orders/${order.id}`, "PATCH", {
          status: OrderStatus.CANCELLED,
        }),
        { params: Promise.resolve({ orderId: order.id }) },
      );
      const cancelBody = (await cancelRes.json()) as { code?: string };
      expect(cancelRes.status).toBe(409);
      expect(cancelBody.code).toBe("USE_REFUND_ENDPOINT");

      // Refund via POST /api/orders/[id]/refund as MANAGER
      cookieJar.token = managerToken;
      const refundRes = await orderRefundPOST(
        jsonReq(`http://localhost/api/orders/${order.id}/refund`, "POST", {
          reason: "Khách hủy đơn sau thanh toán",
          restoreInventory: false,
        }),
        { params: Promise.resolve({ orderId: order.id }) },
      );
      const refundBody = (await refundRes.json()) as {
        order?: { status: string; paymentStatus: string };
        refund?: { totalRefunded: number; reversalCashEntryIds: string[] };
      };
      expect(refundRes.status).toBe(200);
      expect(refundBody.order?.status).toBe("CANCELLED");
      expect(refundBody.order?.paymentStatus).toBe("UNPAID");
      expect(refundBody.refund?.totalRefunded).toBe(order.totalAmount);

      // Verify Payment.status === REFUNDED
      const payments = await prisma.payment.findMany({ where: { orderId: order.id } });
      expect(payments.length).toBeGreaterThanOrEqual(1);
      expect(payments.every((p) => p.status === PaymentStatus.REFUNDED)).toBe(true);

      // Verify append-only compensating CashEntry(EXPENSE) reversing the original INCOME entry
      const cashEntries = await prisma.cashEntry.findMany({
        where: { orderId: order.id },
        orderBy: { createdAt: "asc" },
      });
      const incomeEntry = cashEntries.find((e) => e.type === CashEntryType.INCOME);
      const expenseReversal = cashEntries.find((e) => e.type === CashEntryType.EXPENSE);
      expect(incomeEntry).toBeDefined();
      expect(expenseReversal).toBeDefined();
      expect(expenseReversal?.reversesEntryId).toBe(incomeEntry?.id);
      expect(Math.round(toNumber(expenseReversal?.amount, 0))).toBe(order.totalAmount);

      // Verify compensating AccountingEntry reversals (Debit 5212/33311, Credit 1111)
      const reversalLedger = await prisma.accountingEntry.findMany({
        where: {
          orderId: order.id,
          doc: { startsWith: "REF-" },
        },
      });
      expect(reversalLedger.length).toBeGreaterThanOrEqual(1);
      const totalReversed = reversalLedger.reduce(
        (sum, r) => sum + Math.round(toNumber(r.amount, 0)),
        0,
      );
      expect(totalReversed).toBe(order.totalAmount);
      expect(reversalLedger.every((r) => ["5212", "33311"].includes(r.debit))).toBe(true);
      expect(reversalLedger.every((r) => r.credit === "1111")).toBe(true);
    });
  });

  // =========================================================================
  // 3. Pre-Bill Anti-Fraud (T3) & Append-Only Triggers
  // =========================================================================
  describe("3. Pre-Bill Anti-Fraud (T3) & Append-Only Triggers", () => {
    it("blocks PRE_BILL with unsaved drafts (409) and enforces bill.max_pre_bill_prints override (403)", async () => {
      const cashierToken = await issueSession(cashierActor, "POS");
      const table = await createTempTable("t3-print");
      const order = await createPosOrderViaRoute(cashierToken, table.id, 1);

      cookieJar.token = cashierToken;

      // 1. Unsaved draft changes -> 409 UNSAVED_DRAFT_CHANGES
      const draftBlocked = await printBillPOST(
        jsonReq(`http://localhost/api/pos/orders/${order.id}/print-bill`, "POST", {
          printType: BillPrintType.PRE_BILL,
          hasUnsavedDraftChanges: true,
        }),
        { params: Promise.resolve({ orderId: order.id }) },
      );
      const draftBody = (await draftBlocked.json()) as { code?: string };
      expect(draftBlocked.status).toBe(409);
      expect(draftBody.code).toBe("UNSAVED_DRAFT_CHANGES");

      // 2. Print 1 & 2 succeed (seeded bill.max_pre_bill_prints = 2)
      const p1 = await printBillPOST(
        jsonReq(`http://localhost/api/pos/orders/${order.id}/print-bill`, "POST", {
          printType: BillPrintType.PRE_BILL,
          hasUnsavedDraftChanges: false,
        }),
        { params: Promise.resolve({ orderId: order.id }) },
      );
      expect(p1.status).toBe(201);
      expect(((await p1.json()) as { printSeq: number }).printSeq).toBe(1);

      const p2 = await printBillPOST(
        jsonReq(`http://localhost/api/pos/orders/${order.id}/print-bill`, "POST", {
          printType: BillPrintType.PRE_BILL,
          hasUnsavedDraftChanges: false,
        }),
        { params: Promise.resolve({ orderId: order.id }) },
      );
      expect(p2.status).toBe(201);
      expect(((await p2.json()) as { printSeq: number }).printSeq).toBe(2);

      // 3. 3rd PRE_BILL without overrideToken -> 403 OVERRIDE_REQUIRED for CASHIER
      const p3Blocked = await printBillPOST(
        jsonReq(`http://localhost/api/pos/orders/${order.id}/print-bill`, "POST", {
          printType: BillPrintType.PRE_BILL,
          hasUnsavedDraftChanges: false,
        }),
        { params: Promise.resolve({ orderId: order.id }) },
      );
      const p3Body = (await p3Blocked.json()) as { code?: string };
      expect(p3Blocked.status).toBe(403);
      expect(p3Body.code).toBe("OVERRIDE_REQUIRED");
    });

    it("enforces PostgreSQL 23001 (restrict_violation) on UPDATE and DELETE across all 4 append-only tables", async () => {
      // Ensure at least one row exists in each of the 4 append-only tables
      const cashierToken = await issueSession(cashierActor, "POS");
      const table = await createTempTable("t3-trig");
      const order = await createPosOrderViaRoute(cashierToken, table.id, 1);

      cookieJar.token = cashierToken;
      const printRes = await printBillPOST(
        jsonReq(`http://localhost/api/pos/orders/${order.id}/print-bill`, "POST", {
          printType: BillPrintType.PRE_BILL,
        }),
        { params: Promise.resolve({ orderId: order.id }) },
      );
      expect(printRes.status).toBe(201);

      const payRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order.id}/checkout`, "POST", {
          paymentMethod: "CASH",
          amountPaid: order.totalAmount,
        }),
        { params: Promise.resolve({ orderId: order.id }) },
      );
      expect(payRes.status).toBe(200);

      const [auditRow, printRow, cashRow, acctRow] = await Promise.all([
        prisma.auditLog.findFirstOrThrow({
          where: { entityId: order.id },
          select: { id: true },
        }),
        prisma.billPrintLog.findFirstOrThrow({
          where: { orderId: order.id },
          select: { id: true },
        }),
        prisma.cashEntry.findFirstOrThrow({
          where: { orderId: order.id },
          select: { id: true },
        }),
        prisma.accountingEntry.findFirstOrThrow({
          where: { orderId: order.id },
          select: { id: true },
        }),
      ]);

      const expectRestrictViolation = async (fn: () => Promise<unknown>, label: string) => {
        let caught: unknown = null;
        try {
          await fn();
        } catch (err) {
          caught = err;
        }
        expect(caught, `${label} must reject via append-only trigger`).not.toBeNull();
        expect(getPgErrorCode(caught), `${label} must raise SQLSTATE 23001`).toBe("23001");
      };

      // AuditLog
      await expectRestrictViolation(
        () =>
          prisma.$executeRaw(
            Prisma.sql`UPDATE "AuditLog" SET "action" = 'TAMPERED' WHERE "id" = ${auditRow.id}`,
          ),
        "UPDATE AuditLog",
      );
      await expectRestrictViolation(
        () => prisma.$executeRaw(Prisma.sql`DELETE FROM "AuditLog" WHERE "id" = ${auditRow.id}`),
        "DELETE AuditLog",
      );

      // BillPrintLog
      await expectRestrictViolation(
        () =>
          prisma.$executeRaw(
            Prisma.sql`UPDATE "BillPrintLog" SET "printSeq" = 99 WHERE "id" = ${printRow.id}`,
          ),
        "UPDATE BillPrintLog",
      );
      await expectRestrictViolation(
        () =>
          prisma.$executeRaw(Prisma.sql`DELETE FROM "BillPrintLog" WHERE "id" = ${printRow.id}`),
        "DELETE BillPrintLog",
      );

      // CashEntry
      await expectRestrictViolation(
        () =>
          prisma.$executeRaw(
            Prisma.sql`UPDATE "CashEntry" SET "amount" = 1 WHERE "id" = ${cashRow.id}`,
          ),
        "UPDATE CashEntry",
      );
      await expectRestrictViolation(
        () => prisma.$executeRaw(Prisma.sql`DELETE FROM "CashEntry" WHERE "id" = ${cashRow.id}`),
        "DELETE CashEntry",
      );

      // AccountingEntry
      await expectRestrictViolation(
        () =>
          prisma.$executeRaw(
            Prisma.sql`UPDATE "AccountingEntry" SET "amount" = 1 WHERE "id" = ${acctRow.id}`,
          ),
        "UPDATE AccountingEntry",
      );
      await expectRestrictViolation(
        () =>
          prisma.$executeRaw(
            Prisma.sql`DELETE FROM "AccountingEntry" WHERE "id" = ${acctRow.id}`,
          ),
        "DELETE AccountingEntry",
      );
    });
  });

  // =========================================================================
  // 4. Payment IDOR & Webhook Hardening (T5, T6)
  // =========================================================================
  describe("4. Payment IDOR & Webhook Hardening (T5, T6)", () => {
    it("closes GET /api/payments/[id] IDOR (401 unauth) and serves VietQR + items via viewToken without leaking tableQrToken", async () => {
      const cashierToken = await issueSession(cashierActor, "POS");
      const table = await createTempTable("t5-idor");
      const order = await createPosOrderViaRoute(cashierToken, table.id, 1);

      cookieJar.token = cashierToken;
      const createPayRes = await paymentsPOST(
        jsonReq("http://localhost/api/payments", "POST", {
          orderId: order.id,
          provider: PaymentProvider.VIETQR,
          idempotencyKey: `qa-pay-idor-${crypto.randomUUID()}`,
        }),
      );
      const createPayBody = (await createPayRes.json()) as {
        payment?: { id: string };
        viewToken?: string;
      };
      expect(createPayRes.status).toBe(201);
      const paymentId = createPayBody.payment!.id;
      const viewToken = createPayBody.viewToken!;
      expect(viewToken.length).toBeGreaterThan(20);

      // 1. Unauthenticated request (no cookie, no x-qr-session, no token) -> 401
      cookieJar.token = null;
      const unauthRes = await paymentByIdGET(
        new Request(`http://localhost/api/payments/${paymentId}`),
        { params: Promise.resolve({ paymentId }) },
      );
      expect(unauthRes.status).toBe(401);

      // 2. Valid viewToken -> 200 with vietQrImageUrl + itemized items, NEVER leaking tableQrToken
      const authRes = await paymentByIdGET(
        new Request(
          `http://localhost/api/payments/${paymentId}?token=${encodeURIComponent(viewToken)}`,
        ),
        { params: Promise.resolve({ paymentId }) },
      );
      expect(authRes.status).toBe(200);
      const authText = await authRes.text();
      expect(authText).not.toContain("tableQrToken");
      expect(authText).not.toContain(table.qrToken);

      const authBody = JSON.parse(authText) as {
        payment?: { vietQrImageUrl?: string | null; qrCode?: string | null };
        order?: { items?: Array<{ name: string; quantity: number; unitPrice: number }> };
      };
      expect(authBody.payment?.vietQrImageUrl).toMatch(/^https:\/\/img\.vietqr\.io\/image\//);
      expect(Array.isArray(authBody.order?.items)).toBe(true);
      expect(authBody.order!.items!.length).toBe(1);
      expect(authBody.order!.items![0]?.unitPrice).toBe(zeroBomUnitPrice);
    });

    it("hardens MoMo & VNPay webhooks (413 >64KB, 400 bad amount/raw-SHA256, settle, deduplicate, 409 REFUNDED & PAID)", async () => {
      const momoSecret = process.env["MOMO_WEBHOOK_SECRET"]!.trim();
      const vnpaySecret = process.env["VNPAY_WEBHOOK_SECRET"]!.trim();
      expect(momoSecret.length).toBeGreaterThan(0);
      expect(vnpaySecret.length).toBeGreaterThan(0);

      const cashierToken = await issueSession(cashierActor, "POS");
      const managerToken = await issueSession(managerActor, "POS");

      // --- 4a. Oversized payload (> 64 KB) returns 413 on BOTH MoMo & VNPay ---
      const oversizedBody = JSON.stringify({
        padding: "A".repeat(WEBHOOK_MAX_BODY_BYTES + 2048),
      });
      const momo413 = await momoWebhookPOST(
        new Request("http://localhost/api/webhooks/momo", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: oversizedBody,
        }),
      );
      expect(momo413.status).toBe(413);

      const vnpay413 = await vnpayWebhookPOST(
        new Request("http://localhost/api/webhooks/vnpay", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: oversizedBody,
        }),
      );
      expect(vnpay413.status).toBe(413);

      // --- 4b. MoMo webhook: omitted/wrong amount (400), valid settlement, deduplicate, REFUNDED 409 ---
      const momoTable = await createTempTable("t6-momo");
      const momoOrder = await createPosOrderViaRoute(cashierToken, momoTable.id, 1);

      cookieJar.token = cashierToken;
      const momoPayRes = await paymentsPOST(
        jsonReq("http://localhost/api/payments", "POST", {
          orderId: momoOrder.id,
          provider: PaymentProvider.MOMO,
          idempotencyKey: `qa-momo-${crypto.randomUUID()}`,
        }),
      );
      expect(momoPayRes.status).toBe(201);
      const momoPaymentId = ((await momoPayRes.json()) as { payment: { id: string } }).payment.id;

      const signMomo = (payload: Record<string, unknown>) => {
        const sig = hmacSha256Hex(
          momoSecret,
          buildCanonicalQuery(payload, { encode: false, excludeKeys: ["signature"] }),
        );
        return { ...payload, signature: sig };
      };

      // Omitted amount -> 400
      const momoNoAmt = await momoWebhookPOST(
        jsonReq(
          "http://localhost/api/webhooks/momo",
          "POST",
          signMomo({
            paymentId: momoPaymentId,
            resultCode: 0,
            transId: `momo-noamt-${crypto.randomUUID()}`,
          }),
        ),
      );
      expect(momoNoAmt.status).toBe(400);

      // Wrong amount -> 400
      const momoWrongAmt = await momoWebhookPOST(
        jsonReq(
          "http://localhost/api/webhooks/momo",
          "POST",
          signMomo({
            paymentId: momoPaymentId,
            resultCode: 0,
            amount: momoOrder.totalAmount - 1000,
            transId: `momo-wrongamt-${crypto.randomUUID()}`,
          }),
        ),
      );
      expect(momoWrongAmt.status).toBe(400);

      // Valid signed MoMo webhook settles Payment -> SUCCEEDED & Order -> PAID
      const momoTransId = `momo-ok-${crypto.randomUUID()}`;
      const validMomoPayload = signMomo({
        paymentId: momoPaymentId,
        resultCode: 0,
        amount: momoOrder.totalAmount,
        transId: momoTransId,
      });
      const momoOk = await momoWebhookPOST(
        jsonReq("http://localhost/api/webhooks/momo", "POST", validMomoPayload),
      );
      expect(momoOk.status).toBe(200);
      expect(await momoOk.json()).toEqual({ ok: true });

      const [settledMomoPay, settledMomoOrder] = await Promise.all([
        prisma.payment.findUniqueOrThrow({ where: { id: momoPaymentId } }),
        prisma.order.findUniqueOrThrow({ where: { id: momoOrder.id } }),
      ]);
      expect(settledMomoPay.status).toBe(PaymentStatus.SUCCEEDED);
      expect(settledMomoOrder.paymentStatus).toBe(PayStatus.PAID);
      expect(settledMomoOrder.paymentMethod).toBe(PaymentMethod.MOMO);

      // Replay identical providerEventRef -> 200 { ok: true, deduplicated: true }
      const momoDup = await momoWebhookPOST(
        jsonReq("http://localhost/api/webhooks/momo", "POST", validMomoPayload),
      );
      expect(momoDup.status).toBe(200);
      expect(await momoDup.json()).toEqual({ ok: true, deduplicated: true });

      // Refund the MoMo order, then replay webhook with new transId against REFUNDED payment -> 409
      cookieJar.token = managerToken;
      const refundMomoRes = await orderRefundPOST(
        jsonReq(`http://localhost/api/orders/${momoOrder.id}/refund`, "POST", {
          reason: "Test terminal state webhook replay",
        }),
        { params: Promise.resolve({ orderId: momoOrder.id }) },
      );
      expect(refundMomoRes.status).toBe(200);

      const momoAfterRefund = await momoWebhookPOST(
        jsonReq(
          "http://localhost/api/webhooks/momo",
          "POST",
          signMomo({
            paymentId: momoPaymentId,
            resultCode: 0,
            amount: momoOrder.totalAmount,
            transId: `momo-resurrect-${crypto.randomUUID()}`,
          }),
        ),
      );
      expect(momoAfterRefund.status).toBe(409);
      const momoPayStillRefunded = await prisma.payment.findUniqueOrThrow({
        where: { id: momoPaymentId },
      });
      expect(momoPayStillRefunded.status).toBe(PaymentStatus.REFUNDED);

      // --- 4c. VNPay webhook: raw-SHA256 bypass rejected (400), wrong/omitted vnp_Amount (400), valid HMAC-SHA512, deduplicate ---
      const vnpTable = await createTempTable("t6-vnpay");
      const vnpOrder = await createPosOrderViaRoute(cashierToken, vnpTable.id, 1);

      cookieJar.token = cashierToken;
      const vnpPayRes = await paymentsPOST(
        jsonReq("http://localhost/api/payments", "POST", {
          orderId: vnpOrder.id,
          provider: PaymentProvider.VNPAY,
          idempotencyKey: `qa-vnpay-${crypto.randomUUID()}`,
        }),
      );
      expect(vnpPayRes.status).toBe(201);
      const vnpPaymentId = ((await vnpPayRes.json()) as { payment: { id: string } }).payment.id;

      const signVnpay = (params: Record<string, unknown>) => {
        const sig = hmacSha512Hex(
          vnpaySecret,
          buildCanonicalQuery(params, {
            encode: true,
            excludeKeys: ["vnp_SecureHash", "vnp_SecureHashType"],
          }),
        );
        return { ...params, vnp_SecureHashType: "HMACSHA512", vnp_SecureHash: sig };
      };

      // VNPay raw-body HMAC-SHA256 bypass attempt MUST be rejected (400) and leave Payment PENDING
      const rawBypassObj = {
        paymentId: vnpPaymentId,
        vnp_TxnRef: vnpPaymentId,
        vnp_ResponseCode: "00",
        vnp_Amount: String(vnpOrder.totalAmount * 100),
        vnp_TransactionNo: `vnp-bypass-${crypto.randomUUID()}`,
      };
      const rawBypassStr = JSON.stringify(rawBypassObj);
      const forgedRawSha256 = hmacSha256Hex(vnpaySecret, rawBypassStr);
      const bypassRes = await vnpayWebhookPOST(
        new Request("http://localhost/api/webhooks/vnpay", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-vnpay-signature": forgedRawSha256,
          },
          body: rawBypassStr,
        }),
      );
      expect(bypassRes.status).toBe(400);
      const stillPendingAfterBypass = await prisma.payment.findUniqueOrThrow({
        where: { id: vnpPaymentId },
      });
      expect(stillPendingAfterBypass.status).toBe(PaymentStatus.PENDING);

      // Omitted vnp_Amount -> 400
      const vnpNoAmt = await vnpayWebhookPOST(
        jsonReq(
          "http://localhost/api/webhooks/vnpay",
          "POST",
          signVnpay({
            paymentId: vnpPaymentId,
            vnp_TxnRef: vnpPaymentId,
            vnp_ResponseCode: "00",
            vnp_TransactionNo: `vnp-noamt-${crypto.randomUUID()}`,
          }),
        ),
      );
      expect(vnpNoAmt.status).toBe(400);

      // Wrong vnp_Amount -> 400
      const vnpWrongAmt = await vnpayWebhookPOST(
        jsonReq(
          "http://localhost/api/webhooks/vnpay",
          "POST",
          signVnpay({
            paymentId: vnpPaymentId,
            vnp_TxnRef: vnpPaymentId,
            vnp_ResponseCode: "00",
            vnp_Amount: String((vnpOrder.totalAmount - 500) * 100),
            vnp_TransactionNo: `vnp-wrong-${crypto.randomUUID()}`,
          }),
        ),
      );
      expect(vnpWrongAmt.status).toBe(400);

      // Valid canonical HMAC-SHA512 VNPay webhook settles Payment -> SUCCEEDED & Order -> PAID
      const validVnpPayload = signVnpay({
        paymentId: vnpPaymentId,
        vnp_TxnRef: vnpPaymentId,
        vnp_ResponseCode: "00",
        vnp_Amount: String(vnpOrder.totalAmount * 100),
        vnp_TransactionNo: `vnp-ok-${crypto.randomUUID()}`,
      });
      const vnpOk = await vnpayWebhookPOST(
        jsonReq("http://localhost/api/webhooks/vnpay", "POST", validVnpPayload),
      );
      expect(vnpOk.status).toBe(200);
      expect(await vnpOk.json()).toEqual({ ok: true });

      const [settledVnpPay, settledVnpOrder] = await Promise.all([
        prisma.payment.findUniqueOrThrow({ where: { id: vnpPaymentId } }),
        prisma.order.findUniqueOrThrow({ where: { id: vnpOrder.id } }),
      ]);
      expect(settledVnpPay.status).toBe(PaymentStatus.SUCCEEDED);
      expect(settledVnpOrder.paymentStatus).toBe(PayStatus.PAID);
      expect(settledVnpOrder.paymentMethod).toBe(PaymentMethod.VNPAY);

      // Replay identical VNPay providerEventRef -> 200 { ok: true, deduplicated: true }
      const vnpDup = await vnpayWebhookPOST(
        jsonReq("http://localhost/api/webhooks/vnpay", "POST", validVnpPayload),
      );
      expect(vnpDup.status).toBe(200);
      expect(await vnpDup.json()).toEqual({ ok: true, deduplicated: true });

      // --- 4d. Overpayment guard: webhook against ALREADY-PAID order returns 409 WITHOUT mutating order.paymentMethod ---
      const overpayTable = await createTempTable("t6-overpay");
      const overpayOrder = await createPosOrderViaRoute(cashierToken, overpayTable.id, 1);

      // Create PENDING MoMo intent before cashier settles the order in CASH
      cookieJar.token = cashierToken;
      const pendingMomoRes = await paymentsPOST(
        jsonReq("http://localhost/api/payments", "POST", {
          orderId: overpayOrder.id,
          provider: PaymentProvider.MOMO,
          idempotencyKey: `qa-overpay-${crypto.randomUUID()}`,
        }),
      );
      expect(pendingMomoRes.status).toBe(201);
      const pendingMomoId = ((await pendingMomoRes.json()) as { payment: { id: string } }).payment.id;

      // Cashier settles order in CASH
      const cashSettleRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${overpayOrder.id}/checkout`, "POST", {
          paymentMethod: "CASH",
          amountPaid: overpayOrder.totalAmount,
        }),
        { params: Promise.resolve({ orderId: overpayOrder.id }) },
      );
      expect(cashSettleRes.status).toBe(200);

      // Late MoMo webhook arrives for the already-PAID order -> 409, order.paymentMethod remains CASH
      const lateWebhookRes = await momoWebhookPOST(
        jsonReq(
          "http://localhost/api/webhooks/momo",
          "POST",
          signMomo({
            paymentId: pendingMomoId,
            resultCode: 0,
            amount: overpayOrder.totalAmount,
            transId: `momo-late-${crypto.randomUUID()}`,
          }),
        ),
      );
      expect(lateWebhookRes.status).toBe(409);

      const orderAfterLateWebhook = await prisma.order.findUniqueOrThrow({
        where: { id: overpayOrder.id },
        select: { paymentMethod: true, paymentStatus: true },
      });
      expect(orderAfterLateWebhook.paymentStatus).toBe(PayStatus.PAID);
      expect(orderAfterLateWebhook.paymentMethod).toBe(PaymentMethod.CASH);

      const overpaymentAudit = await prisma.auditLog.findFirst({
        where: {
          action: "OVERPAYMENT_REVIEW",
          entity: "Order",
          entityId: overpayOrder.id,
        },
        orderBy: { createdAt: "desc" },
      });
      expect(overpaymentAudit).not.toBeNull();
    });
  });

  // =========================================================================
  // 5. Admin RBAC Guards (W4)
  // =========================================================================
  describe("5. Admin RBAC Guards (W4)", () => {
    it("blocks single-branch MANAGER from mutating global catalog (POST /api/admin/products -> 403)", async () => {
      cookieJar.token = await issueSession(managerActor, "ADMIN");
      const res = await adminProductsPOST(
        jsonReq("http://localhost/api/admin/products", "POST", {
          name: `QA Forbidden Product ${Date.now()}`,
          price: 50000,
        }),
      );
      const body = (await res.json()) as { code?: string };
      expect(res.status).toBe(403);
      expect(body.code).toBe("HQ_ADMIN_ONLY");
    });

    it("blocks MANAGER from mutating sensitive inventory.allow_negative and tax.* settings (403)", async () => {
      cookieJar.token = await issueSession(managerActor, "ADMIN");

      const allowNegativeSetting = await prisma.branchSetting.findUniqueOrThrow({
        where: {
          branchId_key: {
            branchId: mainBranchId,
            key: "inventory.allow_negative",
          },
        },
        select: { id: true, value: true, enabled: true },
      });

      const patchRes = await adminSettingsPATCH(
        jsonReq("http://localhost/api/admin/settings", "PATCH", {
          id: allowNegativeSetting.id,
          value: "true",
          enabled: true,
        }),
      );
      expect(patchRes.status).toBe(403);

      // Also verify POST with sensitive key prefix (tax.*) is rejected 403 for MANAGER
      const postRes = await adminSettingsPOST(
        jsonReq("http://localhost/api/admin/settings", "POST", {
          group: "Thuế & Phí",
          key: "tax.qa_unauthorized_test",
          name: "Unauthorized Tax Setting",
          value: "0",
          enabled: true,
        }),
      );
      expect(postRes.status).toBe(403);

      // Verify setting in DB was NOT modified
      const unchanged = await prisma.branchSetting.findUniqueOrThrow({
        where: { id: allowNegativeSetting.id },
        select: { value: true, enabled: true },
      });
      expect(unchanged.value).toBe(allowNegativeSetting.value);
      expect(unchanged.enabled).toBe(allowNegativeSetting.enabled);
    });

    it("blocks PATCH /api/admin/customers mutating debt or points without adjustmentReason (400)", async () => {
      cookieJar.token = await issueSession(adminActor, "ADMIN");
      const customer = await createTempCustomer("W4CUST", 100000, 100);

      const noReasonDebtRes = await adminCustomersPATCH(
        jsonReq("http://localhost/api/admin/customers", "PATCH", {
          id: customer.id,
          debt: 0,
        }),
      );
      expect(noReasonDebtRes.status).toBe(400);

      const noReasonPointsRes = await adminCustomersPATCH(
        jsonReq("http://localhost/api/admin/customers", "PATCH", {
          id: customer.id,
          points: 9999,
        }),
      );
      expect(noReasonPointsRes.status).toBe(400);

      // Verify customer debt & points remain untouched
      const unchanged = await prisma.customer.findUniqueOrThrow({
        where: { id: customer.id },
        select: { debt: true, points: true },
      });
      expect(Math.round(toNumber(unchanged.debt, 0))).toBe(100000);
      expect(unchanged.points).toBe(100);
    });
  });
});
