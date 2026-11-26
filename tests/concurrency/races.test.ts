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

describe("PostgreSQL 16 Concurrency & Race Condition Suite (Real Locks & Constraints)", () => {
  let mainBranchId: string;
  let foodCategoryId: string;
  let foodTaxCategoryId: string;
  let zeroBomVariantId: string;
  let cashierUserId: string;
  let cashierSessionToken: string;

  const createdSessionJtis: string[] = [];
  const createdTableIds: string[] = [];
  const createdOrderIds: string[] = [];
  const createdMaterialIds: string[] = [];
  const createdVariantIds: string[] = [];
  const createdProductIds: string[] = [];
  const createdIdempotencyKeys: string[] = [];

  async function createTempTable(tag: string) {
    const uniq = crypto.randomBytes(4).toString("hex");
    const table = await prisma.table.create({
      data: {
        branchId: mainBranchId,
        name: `QA-RACE-${tag}-${uniq}`,
        qrToken: `qa-race-qr-${tag}-${uniq}`,
        group: "QA Concurrency",
        capacity: 4,
        status: TableStatus.AVAILABLE,
      },
    });
    createdTableIds.push(table.id);
    return table;
  }

  async function createTempMaterialAndBom(tag: string, bomQty: number) {
    const uniq = crypto.randomBytes(4).toString("hex");
    const material = await prisma.material.create({
      data: {
        name: `QA-MAT-${tag}-${uniq}`,
        unit: "g",
      },
    });
    createdMaterialIds.push(material.id);

    const product = await prisma.product.create({
      data: {
        name: `QA-PROD-${tag}-${uniq}`,
        categoryId: foodCategoryId,
        taxCategoryId: foodTaxCategoryId,
        kitchenStation: KitchenStation.HOT,
        isActive: true,
      },
    });
    createdProductIds.push(product.id);

    const variant = await prisma.productVariant.create({
      data: {
        productId: product.id,
        sku: `QA-SKU-${tag.toUpperCase()}-${uniq.toUpperCase()}`,
        name: "Standard",
        isActive: true,
        isAvailable: true,
      },
    });
    createdVariantIds.push(variant.id);

    await prisma.bOM.create({
      data: {
        variantId: variant.id,
        materialId: material.id,
        quantity: bomQty,
      },
    });

    return { material, product, variant };
  }

  beforeAll(async () => {
    resetRateLimit();

    const [branch, category, taxCat, zeroBomVariant, cashier] = await Promise.all([
      prisma.branch.findUniqueOrThrow({ where: { name: "Main Branch" }, select: { id: true } }),
      prisma.category.findFirstOrThrow({ select: { id: true } }),
      prisma.taxCategory.findFirstOrThrow({ select: { id: true } }),
      prisma.productVariant.findFirstOrThrow({
        where: { isActive: true, isAvailable: true, bomItems: { none: {} } },
        orderBy: { sku: "asc" },
        select: { id: true },
      }),
      prisma.user.findUniqueOrThrow({
        where: { phone: "0900000001" },
        select: { id: true, branchId: true },
      }),
    ]);

    mainBranchId = branch.id;
    foodCategoryId = category.id;
    foodTaxCategoryId = taxCat.id;
    zeroBomVariantId = zeroBomVariant.id;
    cashierUserId = cashier.id;

    const jti = crypto.randomUUID();
    const ttl = 3600;
    await prisma.session.create({
      data: {
        userId: cashier.id,
        jti,
        channel: AuthChannel.POS,
        expiresAt: new Date(Date.now() + ttl * 1000),
      },
    });
    createdSessionJtis.push(jti);
    cashierSessionToken = await signSessionToken(
      {
        sub: cashier.id,
        jti,
        branchId: mainBranchId,
        role: Role.CASHIER,
        channel: "POS",
      },
      ttl,
    );
  });

  beforeEach(() => {
    cookieJar.token = cashierSessionToken;
    resetRateLimit();
  });

  afterAll(async () => {
    cookieJar.token = null;
    resetRateLimit();

    if (createdSessionJtis.length > 0) {
      await prisma.session.deleteMany({ where: { jti: { in: createdSessionJtis } } });
    }
    if (createdIdempotencyKeys.length > 0) {
      await prisma.idempotencyRecord.deleteMany({
        where: { idempotencyKey: { in: createdIdempotencyKeys } },
      });
    }

    // Safely clean orders without touching append-only CashEntry / AccountingEntry / BillPrintLog triggers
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

      const pinned = new Set<string>([
        ...printRefs.map((r) => r.orderId),
        ...cashRefs.map((r) => r.orderId).filter((id): id is string => Boolean(id)),
        ...acctRefs.map((r) => r.orderId).filter((id): id is string => Boolean(id)),
      ]);
      const pinnedIds = createdOrderIds.filter((id) => pinned.has(id));
      const deletableIds = createdOrderIds.filter((id) => !pinned.has(id));

      if (pinnedIds.length > 0) {
        await prisma.order.updateMany({
          where: { id: { in: pinnedIds } },
          data: {
            tableId: null,
            customerId: null,
            status: OrderStatus.CANCELLED,
            debtAmount: 0,
          },
        });
      }

      if (deletableIds.length > 0) {
        const payments = await prisma.payment.findMany({
          where: { orderId: { in: deletableIds } },
          select: { id: true },
        });
        const paymentIds = payments.map((p) => p.id);
        if (paymentIds.length > 0) {
          await prisma.paymentEvent.deleteMany({ where: { paymentId: { in: paymentIds } } });
          await prisma.payment.deleteMany({ where: { id: { in: paymentIds } } });
        }
        await prisma.orderItem.deleteMany({ where: { orderId: { in: deletableIds } } });
        await prisma.order.deleteMany({ where: { id: { in: deletableIds } } });
      }
    }

    if (createdTableIds.length > 0) {
      await prisma.orderTable.deleteMany({ where: { tableId: { in: createdTableIds } } });
      await prisma.table.deleteMany({ where: { id: { in: createdTableIds } } });
    }

    // Clean temp BOM / Variant / Product / Material / Inventory rows in strict reverse-FK order
    if (createdVariantIds.length > 0) {
      await prisma.bOM.deleteMany({ where: { variantId: { in: createdVariantIds } } });
      await prisma.productVariant.deleteMany({ where: { id: { in: createdVariantIds } } });
    }
    if (createdProductIds.length > 0) {
      await prisma.product.deleteMany({ where: { id: { in: createdProductIds } } });
    }
    if (createdMaterialIds.length > 0) {
      await prisma.inventoryTransaction.deleteMany({
        where: { materialId: { in: createdMaterialIds } },
      });
      await prisma.stockBatch.deleteMany({ where: { materialId: { in: createdMaterialIds } } });
      await prisma.inventoryBalance.deleteMany({
        where: { materialId: { in: createdMaterialIds } },
      });
      await prisma.material.deleteMany({ where: { id: { in: createdMaterialIds } } });
    }
  });

  // =========================================================================
  // 1. Concurrent Table Open Race (T7)
  // =========================================================================
  it("1. Concurrent Table Open Race (T7): 10 parallel POST /api/pos/orders -> exactly 1x 201 and 9x 409", async () => {
    const table = await createTempTable("open");

    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        posOrdersPOST(
          jsonReq("http://localhost/api/pos/orders", "POST", {
            tableId: table.id,
            channel: "DINE_IN",
            guestCount: idx + 1,
            items: [{ variantId: zeroBomVariantId, qty: 1 }],
          }),
        ),
      ),
    );

    const parsed = await Promise.all(
      responses.map(async (res) => ({
        status: res.status,
        body: (await res.json()) as {
          code?: string;
          error?: { code?: string; message?: string };
          data?: { order?: { id: string } };
        },
      })),
    );

    const winners = parsed.filter((r) => r.status === 201);
    const conflicts = parsed.filter((r) => r.status === 409);

    for (const w of winners) {
      if (w.body.data?.order?.id) {
        createdOrderIds.push(w.body.data.order.id);
      }
    }

    expect(winners.length).toBe(1);
    expect(conflicts.length).toBe(9);
    expect(
      conflicts.every(
        (c) => (c.body.error?.code ?? c.body.code) === "TABLE_ALREADY_HAS_ACTIVE_ORDER",
      ),
    ).toBe(true);

    // Confirm DB contains EXACTLY 1 active order on that table
    const activeCount = await prisma.order.count({
      where: {
        tableId: table.id,
        status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
      },
    });
    expect(activeCount).toBe(1);
  });

  // =========================================================================
  // 2a. Concurrent Inventory Deduction Race (allowNegative: false, balance 50)
  // =========================================================================
  it("2a. Concurrent InventoryBalance Race (allowNegative: false, balance 50): 8x deduct(10) -> exactly 5 succeed, 3 InsufficientInventoryError, final balance === 0", async () => {
    const { material, variant } = await createTempMaterialAndBom("strict", 10);

    await prisma.inventoryBalance.create({
      data: {
        branchId: mainBranchId,
        materialId: material.id,
        quantity: 50,
        minThreshold: 5,
      },
    });

    await prisma.stockBatch.create({
      data: {
        branchId: mainBranchId,
        materialId: material.id,
        initialQty: 50,
        remainingQty: 50,
        unitCost: 100,
        expiryDate: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      },
    });

    const settled = await Promise.allSettled(
      Array.from({ length: 8 }, (_, idx) =>
        withSerializableRetry(() =>
          prisma.$transaction((tx) =>
            deductInventory(tx, {
              branchId: mainBranchId,
              orderId: `qa-race-strict-${material.id}-${idx}`,
              items: [{ variantId: variant.id, quantity: 1 }],
              userId: cashierUserId,
              allowNegative: false,
            }),
          ),
        ),
      ),
    );

    const successes = settled.filter((r) => r.status === "fulfilled");
    const failures = settled.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );

    expect(successes.length).toBe(5);
    expect(failures.length).toBe(3);
    for (const fail of failures) {
      expect(fail.reason).toBeInstanceOf(InsufficientInventoryError);
    }

    const finalBalance = await prisma.inventoryBalance.findUniqueOrThrow({
      where: { branchId_materialId: { branchId: mainBranchId, materialId: material.id } },
    });
    expect(toNumber(finalBalance.quantity, -999)).toBe(0);

    const saleTxns = await prisma.inventoryTransaction.findMany({
      where: {
        branchId: mainBranchId,
        materialId: material.id,
        type: TransactionType.SALE,
      },
    });
    expect(saleTxns.length).toBe(5);
    const totalDelta = saleTxns.reduce((sum, t) => sum + toNumber(t.quantity, 0), 0);
    expect(totalDelta).toBe(-50);
  });

  // =========================================================================
  // 2b. Concurrent Uninitialized InventoryBalance Race (NO prior row, allowNegative: true)
  // =========================================================================
  it("2b. Concurrent Uninitialized InventoryBalance Race (no prior row, allowNegative: true): 8x deduct(10) -> all 8 succeed, final balance === -80", async () => {
    const { material, variant } = await createTempMaterialAndBom("uninit", 10);

    // Confirm NO InventoryBalance row exists before the concurrent burst
    const preBalance = await prisma.inventoryBalance.findUnique({
      where: { branchId_materialId: { branchId: mainBranchId, materialId: material.id } },
    });
    expect(preBalance).toBeNull();

    const settled = await Promise.allSettled(
      Array.from({ length: 8 }, (_, idx) =>
        withSerializableRetry(() =>
          prisma.$transaction((tx) =>
            deductInventory(tx, {
              branchId: mainBranchId,
              orderId: `qa-race-uninit-${material.id}-${idx}`,
              items: [{ variantId: variant.id, quantity: 1 }],
              userId: cashierUserId,
              allowNegative: true,
            }),
          ),
        ),
      ),
    );

    const failures = settled.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(failures, `Unexpected failures: ${failures.map((f) => String(f.reason)).join("; ")}`).toHaveLength(0);
    expect(settled.length).toBe(8);

    const finalBalance = await prisma.inventoryBalance.findUniqueOrThrow({
      where: { branchId_materialId: { branchId: mainBranchId, materialId: material.id } },
    });
    expect(toNumber(finalBalance.quantity, 0)).toBe(-80);

    const saleTxns = await prisma.inventoryTransaction.findMany({
      where: {
        branchId: mainBranchId,
        materialId: material.id,
        type: TransactionType.SALE,
      },
    });
    expect(saleTxns.length).toBe(8);
  });

  // =========================================================================
  // 3. Idempotency-Key Replay & Payload Mismatch (Order & Checkout)
  // =========================================================================
  it("3. Idempotency-Key Replay & Payload Mismatch: identical key returns same order/checkout with 1 DB mutation; altered payload returns 422", async () => {
    // 3a. Sequential Order Replay + Payload Mismatch (422)
    const tableSeq = await createTempTable("idem-seq");
    const orderKey = `qa-idem-order-${crypto.randomUUID()}`;
    createdIdempotencyKeys.push(orderKey);

    const orderPayload = {
      tableId: tableSeq.id,
      channel: "DINE_IN",
      guestCount: 2,
      items: [{ variantId: zeroBomVariantId, qty: 1 }],
    };

    const firstRes = await posOrdersPOST(
      jsonReq("http://localhost/api/pos/orders", "POST", orderPayload, {
        "Idempotency-Key": orderKey,
      }),
    );
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as {
      data: { order: { id: string; totalAmount: number } };
    };
    const createdOrderId = firstBody.data.order.id;
    createdOrderIds.push(createdOrderId);

    // Exact replay returns identical order.id + replay header + zero extra DB rows
    const replayRes = await posOrdersPOST(
      jsonReq("http://localhost/api/pos/orders", "POST", orderPayload, {
        "Idempotency-Key": orderKey,
      }),
    );
    expect(replayRes.status).toBe(201);
    expect(replayRes.headers.get("x-idempotent-replay")).toBe("true");
    const replayBody = (await replayRes.json()) as {
      data: { order: { id: string } };
    };
    expect(replayBody.data.order.id).toBe(createdOrderId);

    const orderCountSeq = await prisma.order.count({ where: { tableId: tableSeq.id } });
    expect(orderCountSeq).toBe(1);

    // Reusing same Idempotency-Key with altered payload -> 422
    const mismatchRes = await posOrdersPOST(
      jsonReq(
        "http://localhost/api/pos/orders",
        "POST",
        { ...orderPayload, guestCount: 5 },
        { "Idempotency-Key": orderKey },
      ),
    );
    expect(mismatchRes.status).toBe(422);

    // 3b. Parallel Idempotency-Key burst on POST /api/pos/orders -> exactly 1 DB Order created
    const tablePar = await createTempTable("idem-par");
    const parKey = `qa-idem-par-${crypto.randomUUID()}`;
    createdIdempotencyKeys.push(parKey);

    const parPayload = {
      tableId: tablePar.id,
      channel: "DINE_IN",
      guestCount: 3,
      items: [{ variantId: zeroBomVariantId, qty: 1 }],
    };

    const parResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        posOrdersPOST(
          jsonReq("http://localhost/api/pos/orders", "POST", parPayload, {
            "Idempotency-Key": parKey,
          }),
        ),
      ),
    );
    const parStatuses = parResponses.map((r) => r.status);
    expect(parStatuses.every((s) => s === 201 || s === 409)).toBe(true);
    expect(parStatuses.filter((s) => s === 201).length).toBeGreaterThanOrEqual(1);

    const parDbOrders = await prisma.order.findMany({
      where: { tableId: tablePar.id },
      select: { id: true },
    });
    expect(parDbOrders.length).toBe(1);
    createdOrderIds.push(parDbOrders[0]!.id);

    // 3c. Checkout Idempotency-Key replay + payload mismatch (422)
    const checkoutKey = `qa-idem-checkout-${crypto.randomUUID()}`;
    createdIdempotencyKeys.push(checkoutKey);
    const checkoutPayload = {
      paymentMethod: "CASH",
      amountPaid: firstBody.data.order.totalAmount,
    };

    const ck1 = await checkoutPOST(
      jsonReq(`http://localhost/api/pos/orders/${createdOrderId}/checkout`, "POST", checkoutPayload, {
        "Idempotency-Key": checkoutKey,
      }),
      { params: Promise.resolve({ orderId: createdOrderId }) },
    );
    expect(ck1.status).toBe(200);
    const ck1Body = (await ck1.json()) as { data: { order: { id: string; paymentStatus: string } } };

    const ckReplay = await checkoutPOST(
      jsonReq(`http://localhost/api/pos/orders/${createdOrderId}/checkout`, "POST", checkoutPayload, {
        "Idempotency-Key": checkoutKey,
      }),
      { params: Promise.resolve({ orderId: createdOrderId }) },
    );
    expect(ckReplay.status).toBe(200);
    expect(ckReplay.headers.get("x-idempotent-replayed")).toBe("true");
    const ckReplayBody = (await ckReplay.json()) as {
      data: { order: { id: string; paymentStatus: string } };
    };
    expect(ckReplayBody.data.order.id).toBe(ck1Body.data.order.id);
    expect(ckReplayBody.data.order.paymentStatus).toBe("PAID");

    // Verify ONLY 1 Payment and 1 CashEntry were recorded despite replay
    const [payCount, cashCount] = await Promise.all([
      prisma.payment.count({ where: { orderId: createdOrderId } }),
      prisma.cashEntry.count({ where: { orderId: createdOrderId } }),
    ]);
    expect(payCount).toBe(1);
    expect(cashCount).toBe(1);

    // Altered checkout payload with same Idempotency-Key -> 422
    const ckMismatch = await checkoutPOST(
      jsonReq(
        `http://localhost/api/pos/orders/${createdOrderId}/checkout`,
        "POST",
        {
          paymentMethod: "TRANSFER",
          amountPaid: firstBody.data.order.totalAmount,
        },
        { "Idempotency-Key": checkoutKey },
      ),
      { params: Promise.resolve({ orderId: createdOrderId }) },
    );
    expect(ckMismatch.status).toBe(422);
  });

  // =========================================================================
  // 4. FEFO Expired Batch Block
  // =========================================================================
  it("4. FEFO Expired Batch Block: material with only expired StockBatch throws ExpiredInventoryError", async () => {
    const { material, variant } = await createTempMaterialAndBom("expired", 10);

    await prisma.inventoryBalance.create({
      data: {
        branchId: mainBranchId,
        materialId: material.id,
        quantity: 100,
        minThreshold: 10,
      },
    });

    const pastExpiry = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const expiredBatch = await prisma.stockBatch.create({
      data: {
        branchId: mainBranchId,
        materialId: material.id,
        initialQty: 100,
        remainingQty: 100,
        unitCost: 150,
        expiryDate: pastExpiry,
      },
    });

    let caught: unknown = null;
    try {
      await prisma.$transaction((tx) =>
        deductInventory(tx, {
          branchId: mainBranchId,
          orderId: `qa-fefo-expired-${material.id}`,
          items: [{ variantId: variant.id, quantity: 1 }],
          userId: cashierUserId,
          allowNegative: false,
        }),
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ExpiredInventoryError);
    const expiredErr = caught as ExpiredInventoryError;
    expect(expiredErr.materialId).toBe(material.id);
    expect(expiredErr.available).toBe(0);
    expect(expiredErr.required).toBe(10);
    expect(expiredErr.expiredQuantity).toBe(100);

    // Verify zero mutation occurred (balance & expired batch untouched)
    const [balAfter, batchAfter] = await Promise.all([
      prisma.inventoryBalance.findUniqueOrThrow({
        where: { branchId_materialId: { branchId: mainBranchId, materialId: material.id } },
      }),
      prisma.stockBatch.findUniqueOrThrow({ where: { id: expiredBatch.id } }),
    ]);
    expect(toNumber(balAfter.quantity, 0)).toBe(100);
    expect(toNumber(batchAfter.remainingQty, 0)).toBe(100);
  });
});
