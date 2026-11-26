import "dotenv/config";
import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthChannel,
  CashEntryType,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PayStatus,
  ReservationStatus,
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
import { resetRateLimit } from "@/lib/auth/rate-limit";
import { toNumber } from "@/lib/format";
import { calculateEarnedPoints, resolveCustomerTier } from "@/lib/pos/loyalty";
import { loadBranchLoyaltyConfigInTx } from "@/lib/pos/loyalty-server";

import {
  GET as reservationsGET,
  PATCH as reservationsPATCH,
  POST as reservationsPOST,
} from "@/app/api/pos/reservations/route";
import { POST as reservationSeatPOST } from "@/app/api/pos/reservations/[id]/seat/route";
import { POST as posOrdersPOST } from "@/app/api/pos/orders/route";
import { POST as checkoutPOST } from "@/app/api/pos/orders/[orderId]/checkout/route";
import { POST as orderRefundPOST } from "@/app/api/orders/[orderId]/refund/route";
import { GET as displayTokenGET } from "@/app/api/pos/display/token/route";
import {
  GET as displayStateGET,
  POST as displayStatePOST,
} from "@/app/api/pos/display/state/route";
import {
  DELETE as quickNotesDELETE,
  GET as quickNotesGET,
  PATCH as quickNotesPATCH,
  POST as quickNotesPOST,
} from "@/app/api/admin/quick-notes/route";
import { POST as transferItemsPOST } from "@/app/api/pos/orders/[orderId]/transfer-items/route";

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

describe("KiotViet Parity P0 Integration Suite (G1, G2, G3, G5 — Real Route Handlers + PostgreSQL 16)", () => {
  let mainBranchId: string;
  let zeroBomVariantId: string;
  let zeroBomUnitPrice: number;
  let adminActor: SeededActor;
  let managerActor: SeededActor;
  let cashierActor: SeededActor;

  const createdSessionJtis: string[] = [];
  const createdReservationIds: string[] = [];
  const createdQuickNoteIds: string[] = [];
  const createdOrderIds: string[] = [];
  const createdTableIds: string[] = [];
  const createdCustomerIds: string[] = [];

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
        name: `QA-P0-${tag}-${uniq}`,
        qrToken: `qa-p0-qr-${tag}-${uniq}`,
        group: "QA KiotViet P0",
        capacity: 4,
        status: TableStatus.AVAILABLE,
      },
    });
    createdTableIds.push(table.id);
    return table;
  }

  async function createTempCustomer(tag: string, initialPoints = 0, group = "Thường") {
    const uniq = crypto.randomBytes(4).toString("hex").toUpperCase();
    const customer = await prisma.customer.create({
      data: {
        branchId: mainBranchId,
        code: `QAP0-${tag}-${uniq}`,
        name: `QA P0 Customer ${tag} ${uniq}`,
        phone: `096${Math.floor(1000000 + Math.random() * 8999999)}`,
        group,
        debt: 0,
        points: initialPoints,
      },
    });
    createdCustomerIds.push(customer.id);
    return customer;
  }

  async function createPosOrder(
    actorToken: string,
    tableId: string,
    items: Array<{ variantId: string; qty: number; note?: string }>,
    customerId?: string,
  ) {
    cookieJar.token = actorToken;
    const res = await posOrdersPOST(
      jsonReq("http://localhost/api/pos/orders", "POST", {
        tableId,
        channel: "DINE_IN",
        guestCount: 2,
        ...(customerId ? { customerId } : {}),
        items,
      }),
    );
    const body = (await res.json()) as {
      success?: boolean;
      data?: {
        order?: {
          id: string;
          totalAmount: number;
          version: number;
          items: Array<{ id: string; quantity: number; unitPrice: number; note: string | null }>;
        };
      };
      error?: string;
    };
    expect(res.status, `createPosOrder failed: ${JSON.stringify(body)}`).toBe(201);
    const order = body.data?.order;
    expect(order?.id).toBeTruthy();
    createdOrderIds.push(order!.id);
    return order!;
  }

  beforeAll(async () => {
    resetRateLimit();

    const branch = await prisma.branch.findUniqueOrThrow({
      where: { name: "Main Branch" },
      select: { id: true },
    });
    mainBranchId = branch.id;

    // Pick a zero-BOM, non-decimal, non-open-price variant with no required modifiers so seeded inventory stays untouched
    const zeroBomVariants = await prisma.productVariant.findMany({
      where: {
        isActive: true,
        isAvailable: true,
        bomItems: { none: {} },
        product: {
          isActive: true,
          allowDecimalQty: false,
          isOpenPrice: false,
          modifierGroups: { none: { minSelect: { gt: 0 } } },
        },
      },
      orderBy: { sku: "asc" },
      select: {
        id: true,
        priceEntries: {
          where: {
            priceBook: {
              isActive: true,
              OR: [{ branchId: mainBranchId }, { branchId: null }],
            },
          },
          select: { price: true },
          take: 1,
        },
      },
    });
    expect(zeroBomVariants.length).toBeGreaterThan(0);

    // Choose highest-priced zero-BOM variant so tier threshold orders need a small item count
    let bestVariant = zeroBomVariants[0]!;
    let bestPrice = toNumber(bestVariant.priceEntries[0]?.price, 0);
    for (const v of zeroBomVariants) {
      const p = toNumber(v.priceEntries[0]?.price, 0);
      if (p > bestPrice) {
        bestVariant = v;
        bestPrice = p;
      }
    }
    expect(bestPrice).toBeGreaterThan(0);
    zeroBomVariantId = bestVariant.id;
    zeroBomUnitPrice = bestPrice;

    const seededUsers = await prisma.user.findMany({
      where: { phone: { in: ["0900000000", "0900000001", "0900000002"] } },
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

    await prisma.user.updateMany({
      where: { id: { in: [adminActor.id, managerActor.id, cashierActor.id] } },
      data: { isActive: true, failedAttempts: 0, lockedUntil: null },
    });
  });

  beforeEach(() => {
    cookieJar.token = null;
    resetRateLimit();
  });

  afterAll(async () => {
    cookieJar.token = null;
    resetRateLimit();

    // 1. Delete test sessions
    if (createdSessionJtis.length > 0) {
      await prisma.session.deleteMany({ where: { jti: { in: createdSessionJtis } } });
    }

    // 2. Delete Reservations & QuickNotes BEFORE Orders / Tables / Customers (strict reverse-FK order)
    if (createdReservationIds.length > 0) {
      await prisma.reservation.deleteMany({ where: { id: { in: createdReservationIds } } });
    }
    if (createdQuickNoteIds.length > 0) {
      await prisma.quickNote.deleteMany({ where: { id: { in: createdQuickNoteIds } } });
    }

    // 3. Delete OrderTable rows
    if (createdOrderIds.length > 0 || createdTableIds.length > 0) {
      await prisma.orderTable.deleteMany({
        where: {
          OR: [
            ...(createdOrderIds.length > 0 ? [{ orderId: { in: createdOrderIds } }] : []),
            ...(createdTableIds.length > 0 ? [{ tableId: { in: createdTableIds } }] : []),
          ],
        },
      });
    }

    // 4. Clean up Orders WITHOUT violating append-only triggers on BillPrintLog / CashEntry / AccountingEntry
    if (createdOrderIds.length > 0) {
      // Clear self-FKs (mergedIntoOrderId / splitParentOrderId) first
      await prisma.order.updateMany({
        where: { id: { in: createdOrderIds } },
        data: { mergedIntoOrderId: null, splitParentOrderId: null },
      });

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

      // Remove child PaymentEvent, Payment, and OrderItem rows for all test orders
      const payments = await prisma.payment.findMany({
        where: { orderId: { in: createdOrderIds } },
        select: { id: true },
      });
      const paymentIds = payments.map((p) => p.id);
      if (paymentIds.length > 0) {
        await prisma.paymentEvent.deleteMany({ where: { paymentId: { in: paymentIds } } });
        await prisma.payment.deleteMany({ where: { id: { in: paymentIds } } });
      }
      await prisma.orderItem.deleteMany({ where: { orderId: { in: createdOrderIds } } });

      // Detach FKs on orders pinned by immutable ledgers so temp Tables/Customers delete cleanly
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
        await prisma.order.deleteMany({ where: { id: { in: deletableList } } });
      }
    }

    // 5. Delete temp Tables & Customers
    if (createdTableIds.length > 0) {
      await prisma.table.deleteMany({ where: { id: { in: createdTableIds } } });
    }
    if (createdCustomerIds.length > 0) {
      await prisma.customer.deleteMany({ where: { id: { in: createdCustomerIds } } });
    }
  });

  // =========================================================================
  // G1: Reservations (Deposit, Overlap 409, Seat + Pre-Order, Deposit Refund)
  // =========================================================================
  describe("G1: Reservations lifecycle, deposit ledger, seating & cancellation refund", () => {
    it("creates deposit reservation with CashEntry+AccountingEntry, blocks overlap (409), seats with pre-order & deposit payment, and refunds cancelled deposit", async () => {
      const cashierToken = await issueSession(cashierActor, "POS");
      const table1 = await createTempTable("g1-seat");
      const table2 = await createTempTable("g1-cancel");
      const customer = await createTempCustomer("G1");

      const depositAmount = 100_000;
      const preOrderQty = Math.max(2, Math.ceil(250_000 / zeroBomUnitPrice));
      const reservedAt = new Date(Date.now() + 2 * 60 * 60 * 1000);

      // 1. POST reservation with CASH deposit + preOrderItems
      cookieJar.token = cashierToken;
      const createRes = await reservationsPOST(
        jsonReq("http://localhost/api/pos/reservations", "POST", {
          tableId: table1.id,
          customerId: customer.id,
          customerName: customer.name,
          customerPhone: customer.phone,
          guestCount: 4,
          reservedAt: reservedAt.toISOString(),
          durationMinutes: 120,
          depositAmount,
          depositMethod: PaymentMethod.CASH,
          preOrderItems: [{ variantId: zeroBomVariantId, qty: preOrderQty, note: "Ít cay" }],
          note: "Bàn gần cửa sổ",
        }),
      );
      const createBody = (await createRes.json()) as {
        reservation?: {
          id: string;
          code: string;
          status: string;
          depositAmount: number;
          preOrderItems: Array<{ variantId: string; qty: number; note: string | null }>;
        };
      };
      expect(createRes.status, `POST reservation failed: ${JSON.stringify(createBody)}`).toBe(201);
      const reservation1 = createBody.reservation!;
      expect(reservation1.id).toBeTruthy();
      expect(reservation1.code).toMatch(/^DB-/);
      expect(reservation1.depositAmount).toBe(depositAmount);
      expect(reservation1.preOrderItems).toHaveLength(1);
      createdReservationIds.push(reservation1.id);

      // Verify append-only CashEntry(INCOME, "Đặt cọc đặt bàn") & AccountingEntry(1111 -> 131_DEPOSIT)
      const depositCash = await prisma.cashEntry.findFirst({
        where: {
          branchId: mainBranchId,
          code: { startsWith: `PT-COC-${reservation1.code}` },
        },
      });
      expect(depositCash).not.toBeNull();
      expect(depositCash?.type).toBe(CashEntryType.INCOME);
      expect(depositCash?.category).toBe("Đặt cọc đặt bàn");
      expect(Math.round(toNumber(depositCash?.amount, 0))).toBe(depositAmount);

      const depositAcct = await prisma.accountingEntry.findFirst({
        where: {
          branchId: mainBranchId,
          doc: reservation1.code,
          debit: "1111",
          credit: "131_DEPOSIT",
        },
      });
      expect(depositAcct).not.toBeNull();
      expect(Math.round(toNumber(depositAcct?.amount, 0))).toBe(depositAmount);

      // Verify GET /api/pos/reservations returns the created reservation
      const listRes = await reservationsGET(
        new Request(`http://localhost/api/pos/reservations?tableId=${table1.id}`),
      );
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as {
        reservations: Array<{ id: string }>;
      };
      expect(listBody.reservations.some((r) => r.id === reservation1.id)).toBe(true);

      // 2. Overlapping reservation on the same table returns 409 RESERVATION_CONFLICT
      const overlapRes = await reservationsPOST(
        jsonReq("http://localhost/api/pos/reservations", "POST", {
          tableId: table1.id,
          customerName: "Khách trùng giờ",
          customerPhone: "0901234567",
          guestCount: 2,
          reservedAt: new Date(reservedAt.getTime() + 60 * 60 * 1000).toISOString(),
          durationMinutes: 90,
        }),
      );
      const overlapBody = (await overlapRes.json()) as { code?: string };
      expect(overlapRes.status).toBe(409);
      expect(overlapBody.code).toBe("RESERVATION_CONFLICT");

      // 3. POST /api/pos/reservations/[id]/seat -> creates Order + OrderTable + deposit Payment(SUCCEEDED)
      const seatRes = await reservationSeatPOST(
        jsonReq(`http://localhost/api/pos/reservations/${reservation1.id}/seat`, "POST", {}),
        { params: Promise.resolve({ id: reservation1.id }) },
      );
      const seatBody = (await seatRes.json()) as {
        reservation?: { id: string; status: string; orderId: string | null };
        order?: {
          id: string;
          paymentStatus: string;
          totalAmount: number;
          items: Array<{ variantId: string; quantity: number; note: string | null }>;
        };
        table?: { id: string; status: string };
      };
      expect(seatRes.status, `Seat reservation failed: ${JSON.stringify(seatBody)}`).toBe(200);
      expect(seatBody.reservation?.status).toBe(ReservationStatus.SEATED);
      expect(seatBody.table?.status).toBe(TableStatus.OCCUPIED);

      const seatedOrder = seatBody.order!;
      expect(seatedOrder.id).toBeTruthy();
      createdOrderIds.push(seatedOrder.id);
      expect(seatBody.reservation?.orderId).toBe(seatedOrder.id);
      expect(seatedOrder.paymentStatus).toBe(PayStatus.PARTIAL);
      expect(seatedOrder.items).toHaveLength(1);
      expect(seatedOrder.items[0]?.variantId).toBe(zeroBomVariantId);
      expect(seatedOrder.items[0]?.quantity).toBe(preOrderQty);
      expect(seatedOrder.items[0]?.note).toBe("Ít cay");
      expect(seatedOrder.totalAmount).toBeGreaterThan(depositAmount);

      // Verify OrderTable binding & SUCCEEDED deposit Payment
      const orderTable = await prisma.orderTable.findUnique({
        where: { orderId_tableId: { orderId: seatedOrder.id, tableId: table1.id } },
      });
      expect(orderTable).not.toBeNull();
      expect(orderTable?.isPrimary).toBe(true);

      const depositPayment = await prisma.payment.findFirst({
        where: {
          orderId: seatedOrder.id,
          idempotencyKey: `reservation-deposit:${reservation1.id}`,
        },
      });
      expect(depositPayment).not.toBeNull();
      expect(depositPayment?.status).toBe(PaymentStatus.SUCCEEDED);
      expect(Math.round(toNumber(depositPayment?.amount, 0))).toBe(depositAmount);

      // 4. Checkout only needs remaining balance (totalAmount - depositAmount)
      const remainingBalance = seatedOrder.totalAmount - depositAmount;
      expect(remainingBalance).toBeGreaterThan(0);

      // Paying less than remaining balance fails 400 INSUFFICIENT_PAYMENT
      const underpayRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${seatedOrder.id}/checkout`, "POST", {
          paymentMethod: PaymentMethod.CASH,
          amountPaid: remainingBalance - 1_000,
        }),
        { params: Promise.resolve({ orderId: seatedOrder.id }) },
      );
      const underpayBody = (await underpayRes.json()) as { code?: string };
      expect(underpayRes.status).toBe(400);
      expect(underpayBody.code).toBe("INSUFFICIENT_PAYMENT");

      // Paying exact remaining balance succeeds with 0 change and releases table1
      const checkoutRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${seatedOrder.id}/checkout`, "POST", {
          paymentMethod: PaymentMethod.CASH,
          amountPaid: remainingBalance,
        }),
        { params: Promise.resolve({ orderId: seatedOrder.id }) },
      );
      const checkoutBody = (await checkoutRes.json()) as {
        success?: boolean;
        data?: {
          order?: { paymentStatus: string; totalAmount: number };
          collectedAmount?: number;
          changeAmount?: number;
        };
      };
      expect(checkoutRes.status, `Checkout seated order failed: ${JSON.stringify(checkoutBody)}`).toBe(200);
      expect(checkoutBody.success).toBe(true);
      expect(checkoutBody.data?.order?.paymentStatus).toBe(PayStatus.PAID);
      expect(checkoutBody.data?.collectedAmount).toBe(remainingBalance);
      expect(checkoutBody.data?.changeAmount).toBe(0);

      const freedTable1 = await prisma.table.findUniqueOrThrow({
        where: { id: table1.id },
        select: { status: true },
      });
      expect(freedTable1.status).toBe(TableStatus.AVAILABLE);

      // 5. Cancel another deposit reservation with refundDeposit: true -> posts append-only EXPENSE "Hoàn cọc đặt bàn"
      const refundDepositAmount = 150_000;
      const createRes2 = await reservationsPOST(
        jsonReq("http://localhost/api/pos/reservations", "POST", {
          tableId: table2.id,
          customerName: "Khách hủy hoàn cọc",
          customerPhone: "0908887766",
          guestCount: 3,
          reservedAt: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString(),
          durationMinutes: 120,
          depositAmount: refundDepositAmount,
          depositMethod: PaymentMethod.TRANSFER,
        }),
      );
      const createBody2 = (await createRes2.json()) as {
        reservation?: { id: string; code: string };
      };
      expect(createRes2.status).toBe(201);
      const reservation2 = createBody2.reservation!;
      createdReservationIds.push(reservation2.id);

      const origDepositCash2 = await prisma.cashEntry.findFirst({
        where: {
          branchId: mainBranchId,
          code: `PT-COC-${reservation2.code}`,
        },
        select: { id: true },
      });
      expect(origDepositCash2).not.toBeNull();

      const cancelRes = await reservationsPATCH(
        jsonReq("http://localhost/api/pos/reservations", "PATCH", {
          id: reservation2.id,
          status: ReservationStatus.CANCELLED,
          refundDeposit: true,
        }),
      );
      const cancelBody = (await cancelRes.json()) as {
        reservation?: { status: string };
        depositRefunded?: boolean;
      };
      expect(cancelRes.status, `Cancel reservation failed: ${JSON.stringify(cancelBody)}`).toBe(200);
      expect(cancelBody.reservation?.status).toBe(ReservationStatus.CANCELLED);
      expect(cancelBody.depositRefunded).toBe(true);

      const refundCash = await prisma.cashEntry.findFirst({
        where: {
          branchId: mainBranchId,
          code: { startsWith: `PC-HC-${reservation2.code}` },
        },
      });
      expect(refundCash).not.toBeNull();
      expect(refundCash?.type).toBe(CashEntryType.EXPENSE);
      expect(refundCash?.category).toBe("Hoàn cọc đặt bàn");
      expect(Math.round(toNumber(refundCash?.amount, 0))).toBe(refundDepositAmount);
      expect(refundCash?.reversesEntryId).toBe(origDepositCash2!.id);

      const refundAcct = await prisma.accountingEntry.findFirst({
        where: {
          branchId: mainBranchId,
          doc: `HC-${reservation2.code}`,
          debit: "131_DEPOSIT",
          credit: "1121",
        },
      });
      expect(refundAcct).not.toBeNull();
      expect(Math.round(toNumber(refundAcct?.amount, 0))).toBe(refundDepositAmount);
    });
  });

  // =========================================================================
  // G2: Loyalty Redemption, Validation, Auto-Tiering & Refund Reversal
  // =========================================================================
  describe("G2: Loyalty redemption, max % validation, auto-tiering & refund clawback/restore", () => {
    it("redeems points at checkout, rejects > balance or > max %, earns only on collected VND, restores+claws back on refund, and auto-upgrades tier", async () => {
      const cashierToken = await issueSession(cashierActor, "POS");
      const managerToken = await issueSession(managerActor, "POS");
      const loyaltyConfig = await loadBranchLoyaltyConfigInTx(prisma, mainBranchId);

      const initialPoints = 80;
      const customer = await createTempCustomer("G2-REDEEM", initialPoints, "Thường");
      const richCustomer = await createTempCustomer("G2-RICH", 5_000, "Thường");
      const table1 = await createTempTable("g2-redeem");

      // Create an order worth at least 200,000 VND so 50 pts (50,000 VND) is strictly <= 50% max
      const qtyForRedeem = Math.max(2, Math.ceil(220_000 / zeroBomUnitPrice));
      const order1 = await createPosOrder(
        cashierToken,
        table1.id,
        [{ variantId: zeroBomVariantId, qty: qtyForRedeem }],
        customer.id,
      );
      const order1TotalBeforePoints = order1.totalAmount;
      expect(order1TotalBeforePoints).toBeGreaterThanOrEqual(200_000);

      // 1. Reject pointsToRedeem > customer balance -> 400 INSUFFICIENT_POINTS
      cookieJar.token = cashierToken;
      const overBalanceRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order1.id}/checkout`, "POST", {
          paymentMethod: PaymentMethod.CASH,
          amountPaid: order1TotalBeforePoints,
          customerId: customer.id,
          pointsToRedeem: initialPoints + 10,
        }),
        { params: Promise.resolve({ orderId: order1.id }) },
      );
      const overBalanceBody = (await overBalanceRes.json()) as { code?: string };
      expect(overBalanceRes.status).toBe(400);
      expect(overBalanceBody.code).toBe("INSUFFICIENT_POINTS");

      // 2. Reject pointsToRedeem > maxRedeemPct of bill -> 400 POINTS_EXCEED_LIMIT
      const maxAllowedPts = Math.floor(
        Math.floor(order1TotalBeforePoints * (loyaltyConfig.maxRedeemPct / 100)) /
          loyaltyConfig.redeemVndPerPoint,
      );
      const overMaxRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order1.id}/checkout`, "POST", {
          paymentMethod: PaymentMethod.CASH,
          amountPaid: order1TotalBeforePoints,
          customerId: richCustomer.id,
          pointsToRedeem: maxAllowedPts + 5,
        }),
        { params: Promise.resolve({ orderId: order1.id }) },
      );
      const overMaxBody = (await overMaxRes.json()) as { code?: string };
      expect(overMaxRes.status).toBe(400);
      expect(overMaxBody.code).toBe("POINTS_EXCEED_LIMIT");

      // 3. Valid redemption: redeem 50 points (or maxAllowedPts if lower)
      const redeemPts = Math.min(50, maxAllowedPts, initialPoints);
      expect(redeemPts).toBeGreaterThanOrEqual(10);
      const expectedPointsDiscount = redeemPts * loyaltyConfig.redeemVndPerPoint;
      const expectedPayable = order1TotalBeforePoints - expectedPointsDiscount;
      const expectedEarned = calculateEarnedPoints(expectedPayable, loyaltyConfig);
      // Confirm earning is computed strictly on collected VND (not full bill before points)
      const earnedIfFullBill = calculateEarnedPoints(order1TotalBeforePoints, loyaltyConfig);
      expect(expectedEarned).toBeLessThan(earnedIfFullBill);

      const checkoutRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order1.id}/checkout`, "POST", {
          paymentMethod: PaymentMethod.CASH,
          amountPaid: expectedPayable,
          customerId: customer.id,
          pointsToRedeem: redeemPts,
        }),
        { params: Promise.resolve({ orderId: order1.id }) },
      );
      const checkoutBody = (await checkoutRes.json()) as {
        success?: boolean;
        data?: {
          order?: {
            paymentStatus: string;
            totalAmount: number;
            pointsRedeemed: number;
            pointsDiscount: number;
          };
          collectedAmount?: number;
          pointsRedeemed?: number;
          pointsDiscount?: number;
          pointsEarned?: number;
        };
      };
      expect(checkoutRes.status, `Loyalty checkout failed: ${JSON.stringify(checkoutBody)}`).toBe(200);
      expect(checkoutBody.success).toBe(true);
      expect(checkoutBody.data?.order?.paymentStatus).toBe(PayStatus.PAID);
      expect(checkoutBody.data?.order?.pointsRedeemed).toBe(redeemPts);
      expect(checkoutBody.data?.order?.pointsDiscount).toBe(expectedPointsDiscount);
      expect(checkoutBody.data?.order?.totalAmount).toBe(expectedPayable);
      expect(checkoutBody.data?.collectedAmount).toBe(expectedPayable);
      expect(checkoutBody.data?.pointsRedeemed).toBe(redeemPts);
      expect(checkoutBody.data?.pointsDiscount).toBe(expectedPointsDiscount);
      expect(checkoutBody.data?.pointsEarned).toBe(expectedEarned);

      const afterCheckoutCustomer = await prisma.customer.findUniqueOrThrow({
        where: { id: customer.id },
        select: { points: true },
      });
      expect(afterCheckoutCustomer.points).toBe(initialPoints - redeemPts + expectedEarned);

      // 4. Refund order -> claws back earned points AND restores redeemed points back to initialPoints
      cookieJar.token = managerToken;
      const refundRes = await orderRefundPOST(
        jsonReq(`http://localhost/api/orders/${order1.id}/refund`, "POST", {
          reason: "QA kiểm thử hoàn điểm loyalty",
          restoreInventory: false,
        }),
        { params: Promise.resolve({ orderId: order1.id }) },
      );
      const refundBody = (await refundRes.json()) as {
        order?: { status: string; paymentStatus: string };
        refund?: { pointsClawedBack: number; pointsRestored: number };
      };
      expect(refundRes.status, `Refund failed: ${JSON.stringify(refundBody)}`).toBe(200);
      expect(refundBody.order?.status).toBe(OrderStatus.CANCELLED);
      expect(refundBody.refund?.pointsClawedBack).toBe(expectedEarned);
      expect(refundBody.refund?.pointsRestored).toBe(redeemPts);

      const afterRefundCustomer = await prisma.customer.findUniqueOrThrow({
        where: { id: customer.id },
        select: { points: true },
      });
      expect(afterRefundCustomer.points).toBe(initialPoints);

      // 5. Auto-upgrade customer tier when crossing next tier threshold (Thường -> Bạc)
      const nextTierRule = loyaltyConfig.tierRules.find((r) => r.minSpent > 0);
      expect(nextTierRule).toBeDefined();
      const targetSpent = nextTierRule!.minSpent;

      const tierCustomer = await createTempCustomer("G2-TIER", 0, "Thường");
      const table2 = await createTempTable("g2-tier");
      const totalNeededQty = Math.ceil(targetSpent / zeroBomUnitPrice);
      const tierItems: Array<{ variantId: string; qty: number }> = [];
      let rem = totalNeededQty;
      while (rem > 0) {
        const chunk = Math.min(rem, 200);
        tierItems.push({ variantId: zeroBomVariantId, qty: chunk });
        rem -= chunk;
      }

      const tierOrder = await createPosOrder(cashierToken, table2.id, tierItems, tierCustomer.id);
      expect(tierOrder.totalAmount).toBeGreaterThanOrEqual(targetSpent);

      cookieJar.token = cashierToken;
      const tierCheckoutRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${tierOrder.id}/checkout`, "POST", {
          paymentMethod: PaymentMethod.TRANSFER,
          amountPaid: tierOrder.totalAmount,
          customerId: tierCustomer.id,
        }),
        { params: Promise.resolve({ orderId: tierOrder.id }) },
      );
      expect(tierCheckoutRes.status).toBe(200);

      const expectedTier = resolveCustomerTier({
        totalSpent: tierOrder.totalAmount,
        currentGroup: "Thường",
        config: loyaltyConfig,
      });
      expect(expectedTier).not.toBe("Thường");

      const upgradedCustomer = await prisma.customer.findUniqueOrThrow({
        where: { id: tierCustomer.id },
        select: { group: true, points: true },
      });
      expect(upgradedCustomer.group).toBe(expectedTier);
      expect(upgradedCustomer.points).toBe(
        calculateEarnedPoints(tierOrder.totalAmount, loyaltyConfig),
      );
    });
  });

  // =========================================================================
  // G3: Customer Facing Display (Signed Token, Live State, No Cookie, 401)
  // =========================================================================
  describe("G3: Customer Display token auth & live state sync", () => {
    it("issues display token, publishes state, allows unauthenticated GET with valid token, and rejects invalid/tampered tokens with 401", async () => {
      const cashierToken = await issueSession(cashierActor, "POS");

      // 1. GET /api/pos/display/token as POS cashier
      cookieJar.token = cashierToken;
      const tokenRes = await displayTokenGET(
        new Request("http://localhost/api/pos/display/token"),
      );
      const tokenBody = (await tokenRes.json()) as {
        token?: string;
        branchId?: string;
        displayUrl?: string;
      };
      expect(tokenRes.status).toBe(200);
      expect(tokenBody.token).toBeTruthy();
      expect(tokenBody.branchId).toBe(mainBranchId);
      expect(tokenBody.displayUrl).toContain("/display?token=");
      const displayToken = tokenBody.token!;

      // 2. POST /api/pos/display/state as POS cashier
      const postStateRes = await displayStatePOST(
        jsonReq("http://localhost/api/pos/display/state", "POST", {
          mode: "CART",
          tableName: "Bàn QA-G3",
          orderCode: "#QAG3001",
          customerName: "Anh Minh QA",
          items: [
            {
              name: "Bún bò Huế đặc biệt",
              variantName: "Tô lớn",
              quantity: 2,
              unit: "Tô",
              unitPrice: 75_000,
              lineTotal: 150_000,
              note: "Ít hành",
            },
          ],
          subtotal: 150_000,
          discount: 10_000,
          pointsDiscount: 0,
          serviceCharge: 0,
          tax: 11_200,
          totalAmount: 151_200,
        }),
      );
      const postStateBody = (await postStateRes.json()) as {
        ok?: boolean;
        state?: { mode: string; totalAmount: number };
      };
      expect(postStateRes.status).toBe(200);
      expect(postStateBody.ok).toBe(true);
      expect(postStateBody.state?.mode).toBe("CART");
      expect(postStateBody.state?.totalAmount).toBe(151_200);

      // 3. GET /api/pos/display/state?token=... WITHOUT staff cookie -> 200 + live state + featuredProducts
      cookieJar.token = null;
      const publicGetRes = await displayStateGET(
        new Request(
          `http://localhost/api/pos/display/state?token=${encodeURIComponent(displayToken)}`,
        ),
      );
      const publicGetBody = (await publicGetRes.json()) as {
        branchId?: string;
        storeName?: string;
        state?: {
          mode: string;
          tableName: string | null;
          orderCode: string | null;
          totalAmount: number;
          items: Array<{ name: string; quantity: number }>;
        };
        featuredProducts?: Array<{ id: string; name: string; imageUrl: string; minPrice: number }>;
      };
      expect(publicGetRes.status).toBe(200);
      expect(publicGetBody.branchId).toBe(mainBranchId);
      expect(publicGetBody.storeName).toBeTruthy();
      expect(publicGetBody.state?.mode).toBe("CART");
      expect(publicGetBody.state?.tableName).toBe("Bàn QA-G3");
      expect(publicGetBody.state?.orderCode).toBe("#QAG3001");
      expect(publicGetBody.state?.totalAmount).toBe(151_200);
      expect(publicGetBody.state?.items).toHaveLength(1);
      expect(Array.isArray(publicGetBody.featuredProducts)).toBe(true);

      // 4. Invalid token -> 401 UNAUTHORIZED
      const invalidRes = await displayStateGET(
        new Request("http://localhost/api/pos/display/state?token=not-a-valid-token"),
      );
      const invalidBody = (await invalidRes.json()) as { code?: string };
      expect(invalidRes.status).toBe(401);
      expect(invalidBody.code).toBe("UNAUTHORIZED");

      // 5. Tampered signature token -> 401 UNAUTHORIZED
      const lastChar = displayToken.slice(-1);
      const tamperedChar = lastChar === "A" ? "B" : "A";
      const tamperedToken = `${displayToken.slice(0, -1)}${tamperedChar}`;
      const tamperedRes = await displayStateGET(
        new Request(
          `http://localhost/api/pos/display/state?token=${encodeURIComponent(tamperedToken)}`,
        ),
      );
      const tamperedBody = (await tamperedRes.json()) as { code?: string };
      expect(tamperedRes.status).toBe(401);
      expect(tamperedBody.code).toBe("UNAUTHORIZED");

      // Reset display state back to IDLE so in-memory snapshot stays clean
      cookieJar.token = cashierToken;
      await displayStatePOST(
        jsonReq("http://localhost/api/pos/display/state", "POST", {
          mode: "IDLE",
          items: [],
          subtotal: 0,
          discount: 0,
          pointsDiscount: 0,
          serviceCharge: 0,
          tax: 0,
          totalAmount: 0,
        }),
      );
    });
  });

  // =========================================================================
  // G5: Quick Notes CRUD & Transfer Individual Items
  // =========================================================================
  describe("G5: Quick Notes Admin CRUD + POS GET and Transfer Individual Items", () => {
    it("supports Admin CRUD on /api/admin/quick-notes and POS GET visibility", async () => {
      const adminToken = await issueSession(adminActor, "ADMIN");
      const cashierToken = await issueSession(cashierActor, "POS");
      const uniq = crypto.randomBytes(3).toString("hex").toUpperCase();
      const labelCreate = `QA Không hành ${uniq}`;
      const labelUpdated = `QA Ít đá riêng ${uniq}`;

      // 1. Admin POST creates quick note
      cookieJar.token = adminToken;
      const createRes = await quickNotesPOST(
        jsonReq("http://localhost/api/admin/quick-notes", "POST", {
          branchId: mainBranchId,
          label: labelCreate,
          sortOrder: 15,
          isActive: true,
        }),
      );
      const createBody = (await createRes.json()) as {
        quickNote?: { id: string; label: string; sortOrder: number; isActive: boolean };
      };
      expect(createRes.status, `Create quickNote failed: ${JSON.stringify(createBody)}`).toBe(201);
      const createdNote = createBody.quickNote!;
      expect(createdNote.label).toBe(labelCreate);
      createdQuickNoteIds.push(createdNote.id);

      // 2. POS cashier GET sees the newly created quick note
      cookieJar.token = cashierToken;
      const posGetRes = await quickNotesGET(
        new Request(`http://localhost/api/admin/quick-notes?q=${encodeURIComponent(uniq)}`),
      );
      const posGetBody = (await posGetRes.json()) as {
        quickNotes: Array<{ id: string; label: string }>;
      };
      expect(posGetRes.status).toBe(200);
      expect(posGetBody.quickNotes.some((n) => n.id === createdNote.id)).toBe(true);

      // POS cashier cannot mutate quick notes (403)
      const posPostBlocked = await quickNotesPOST(
        jsonReq("http://localhost/api/admin/quick-notes", "POST", {
          label: `QA Forbidden ${uniq}`,
        }),
      );
      expect(posPostBlocked.status).toBe(403);

      // 3. Admin PATCH updates label & sortOrder
      cookieJar.token = adminToken;
      const patchRes = await quickNotesPATCH(
        jsonReq("http://localhost/api/admin/quick-notes", "PATCH", {
          id: createdNote.id,
          label: labelUpdated,
          sortOrder: 3,
        }),
      );
      const patchBody = (await patchRes.json()) as {
        quickNote?: { id: string; label: string; sortOrder: number };
      };
      expect(patchRes.status).toBe(200);
      expect(patchBody.quickNote?.label).toBe(labelUpdated);
      expect(patchBody.quickNote?.sortOrder).toBe(3);

      // 4. Admin DELETE removes quick note
      const deleteRes = await quickNotesDELETE(
        new Request(`http://localhost/api/admin/quick-notes?id=${createdNote.id}`, {
          method: "DELETE",
        }),
      );
      const deleteBody = (await deleteRes.json()) as { ok?: boolean; id?: string };
      expect(deleteRes.status).toBe(200);
      expect(deleteBody.ok).toBe(true);
      expect(deleteBody.id).toBe(createdNote.id);

      // POS GET no longer returns deleted quick note
      cookieJar.token = cashierToken;
      const afterDelRes = await quickNotesGET(
        new Request(`http://localhost/api/admin/quick-notes?q=${encodeURIComponent(uniq)}`),
      );
      const afterDelBody = (await afterDelRes.json()) as {
        quickNotes: Array<{ id: string }>;
      };
      expect(afterDelRes.status).toBe(200);
      expect(afterDelBody.quickNotes.some((n) => n.id === createdNote.id)).toBe(false);
    });

    it("transfers partial and full items between two active occupied tables, recalculates both orders, and auto-cancels/frees emptied source table", async () => {
      const cashierToken = await issueSession(cashierActor, "POS");
      const srcTable = await createTempTable("g5-src");
      const dstTable = await createTempTable("g5-dst");

      // Source order: Item A (qty 3) + Item B (qty 2) = 5 units
      const srcOrder = await createPosOrder(cashierToken, srcTable.id, [
        { variantId: zeroBomVariantId, qty: 3, note: "Món A" },
        { variantId: zeroBomVariantId, qty: 2, note: "Món B" },
      ]);
      // Target order: Item C (qty 1) = 1 unit
      const dstOrder = await createPosOrder(cashierToken, dstTable.id, [
        { variantId: zeroBomVariantId, qty: 1, note: "Món C" },
      ]);

      const itemA = srcOrder.items.find((i) => i.note === "Món A")!;
      const itemB = srcOrder.items.find((i) => i.note === "Món B")!;
      expect(itemA).toBeDefined();
      expect(itemB).toBeDefined();

      const initialCombinedTotal = srcOrder.totalAmount + dstOrder.totalAmount;

      // 1. Partial transfer: move qty=1 from Item A (3 -> 2 on source, +1 split row on target)
      cookieJar.token = cashierToken;
      const partialRes = await transferItemsPOST(
        jsonReq(`http://localhost/api/pos/orders/${srcOrder.id}/transfer-items`, "POST", {
          targetOrderId: dstOrder.id,
          items: [{ orderItemId: itemA.id, quantity: 1 }],
        }),
        { params: Promise.resolve({ orderId: srcOrder.id }) },
      );
      const partialBody = (await partialRes.json()) as {
        sourceOrder?: {
          id: string;
          status: string;
          totalAmount: number;
          items: Array<{ id: string; quantity: number; status: string }>;
        };
        targetOrder?: {
          id: string;
          status: string;
          totalAmount: number;
          items: Array<{ id: string; quantity: number; status: string }>;
        };
        sourceCancelled?: boolean;
        releasedTables?: Array<{ id: string; status: string }>;
      };
      expect(partialRes.status, `Partial transfer failed: ${JSON.stringify(partialBody)}`).toBe(200);
      expect(partialBody.sourceCancelled).toBe(false);
      expect(partialBody.releasedTables).toEqual([]);

      const srcQtyAfterPartial = partialBody.sourceOrder!.items.reduce((s, i) => s + i.quantity, 0);
      const dstQtyAfterPartial = partialBody.targetOrder!.items.reduce((s, i) => s + i.quantity, 0);
      expect(srcQtyAfterPartial).toBe(4);
      expect(dstQtyAfterPartial).toBe(2);
      expect(partialBody.sourceOrder!.totalAmount).toBeLessThan(srcOrder.totalAmount);
      expect(partialBody.targetOrder!.totalAmount).toBeGreaterThan(dstOrder.totalAmount);
      expect(
        Math.abs(
          partialBody.sourceOrder!.totalAmount +
            partialBody.targetOrder!.totalAmount -
            initialCombinedTotal,
        ),
      ).toBeLessThanOrEqual(2);

      // Source table remains OCCUPIED
      const srcTableMid = await prisma.table.findUniqueOrThrow({
        where: { id: srcTable.id },
        select: { status: true },
      });
      expect(srcTableMid.status).toBe(TableStatus.OCCUPIED);

      // 2. Full transfer of remaining items (Item A remaining 2 + Item B full 2) -> empties & cancels source, frees srcTable
      const fullRes = await transferItemsPOST(
        jsonReq(`http://localhost/api/pos/orders/${srcOrder.id}/transfer-items`, "POST", {
          targetOrderId: dstOrder.id,
          items: [{ orderItemId: itemA.id }, { orderItemId: itemB.id }],
        }),
        { params: Promise.resolve({ orderId: srcOrder.id }) },
      );
      const fullBody = (await fullRes.json()) as {
        sourceOrder?: {
          id: string;
          status: string;
          totalAmount: number;
          mergedIntoOrderId: string | null;
          items: Array<{ id: string; quantity: number }>;
        };
        targetOrder?: {
          id: string;
          status: string;
          totalAmount: number;
          items: Array<{ id: string; quantity: number }>;
        };
        sourceCancelled?: boolean;
        releasedTables?: Array<{ id: string; status: string }>;
      };
      expect(fullRes.status, `Full transfer failed: ${JSON.stringify(fullBody)}`).toBe(200);
      expect(fullBody.sourceCancelled).toBe(true);
      expect(fullBody.sourceOrder?.status).toBe(OrderStatus.CANCELLED);
      expect(fullBody.sourceOrder?.totalAmount).toBe(0);
      expect(fullBody.sourceOrder?.mergedIntoOrderId).toBe(dstOrder.id);
      expect(fullBody.releasedTables?.some((t) => t.id === srcTable.id && t.status === TableStatus.AVAILABLE)).toBe(true);

      const dstQtyAfterFull = fullBody.targetOrder!.items.reduce((s, i) => s + i.quantity, 0);
      expect(dstQtyAfterFull).toBe(6);
      expect(Math.abs(fullBody.targetOrder!.totalAmount - initialCombinedTotal)).toBeLessThanOrEqual(2);

      const [srcTableEnd, dstTableEnd] = await Promise.all([
        prisma.table.findUniqueOrThrow({ where: { id: srcTable.id }, select: { status: true } }),
        prisma.table.findUniqueOrThrow({ where: { id: dstTable.id }, select: { status: true } }),
      ]);
      expect(srcTableEnd.status).toBe(TableStatus.AVAILABLE);
      expect(dstTableEnd.status).toBe(TableStatus.OCCUPIED);
    });
  });
});
