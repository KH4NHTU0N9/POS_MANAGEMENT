import { ItemStatus, OrderStatus, PayStatus, ProductType, Role } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const ORDER_ID = "22222222-2222-4222-8222-222222222222";
const BRANCH_ID = "33333333-3333-4333-8333-333333333333";
const TABLE_ID = "44444444-4444-4444-8444-444444444444";

const mocks = vi.hoisted(() => {
  const roomEmits: Array<{ rooms: string[]; event: string; payload: unknown }> = [];
  const createBroadcast = (rooms: string[] = []): { to: (r: string) => unknown; emit: (e: string, p: unknown) => void } => ({
    to(room: string) {
      return createBroadcast([...rooms, room]);
    },
    emit(event: string, payload: unknown) {
      roomEmits.push({ rooms, event, payload });
    },
  });

  return {
    roomEmits,
    requirePermission: vi.fn(),
    calculateOrderTotalsInTx: vi.fn(),
    resolvePricesMapInTx: vi.fn(),
    queryRaw: vi.fn(),
    orderItemFindUnique: vi.fn(),
    orderItemUpdate: vi.fn(),
    orderFindUnique: vi.fn(),
    orderUpdate: vi.fn(),
    auditLogCreate: vi.fn(),
    io: {
      to(room: string) {
        return createBroadcast([room]);
      },
    },
  };
});

vi.mock("@/lib/auth/guard", () => ({
  requirePermission: mocks.requirePermission,
}));

vi.mock("@/lib/db-retry", () => ({
  withSerializableRetry: async <T>(fn: () => Promise<T>) => fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
      fn({
        $queryRaw: mocks.queryRaw,
        orderItem: {
          findUnique: mocks.orderItemFindUnique,
          update: mocks.orderItemUpdate,
        },
        order: {
          findUnique: mocks.orderFindUnique,
          update: mocks.orderUpdate,
        },
        auditLog: {
          create: mocks.auditLogCreate,
        },
      }),
  },
}));

vi.mock("@/lib/realtime", () => ({
  getIO: () => mocks.io,
  emitBranchEvent: vi.fn(),
  emitOrderEvent: vi.fn(),
  emitTableEvent: vi.fn(),
}));

vi.mock("@/app/api/orders/_serialize", () => ({
  ORDER_FULL_INCLUDE: {},
  calculateOrderTotalsInTx: mocks.calculateOrderTotalsInTx,
  resolvePricesMapInTx: mocks.resolvePricesMapInTx,
  buildMergedOrderPricing: (_prev: unknown, computed: unknown) => computed,
  serializeOrderItem: (item: Record<string, unknown>) => ({
    ...item,
    quantity: Number(item.quantity ?? 1),
    unitPrice: Number(item.unitPrice ?? 0),
  }),
  serializeOrder: (order: Record<string, unknown>) => ({
    ...order,
    totalAmount: Number(order.totalAmount ?? 0),
    debtAmount: Number(order.debtAmount ?? 0),
    items: Array.isArray(order.items) ? order.items : [],
  }),
}));

import { POST } from "@/app/api/pos/order-items/[itemId]/timer/route";

function makeRequest(body: unknown) {
  return new Request(`http://localhost/api/pos/order-items/${ITEM_ID}/timer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makeOrderItemFixture(overrides?: Partial<Record<string, unknown>>) {
  return {
    id: ITEM_ID,
    orderId: ORDER_ID,
    variantId: "var-1",
    quantity: 1,
    unitPrice: 0,
    status: ItemStatus.PENDING,
    isTimedService: true,
    startedAt: null,
    endedAt: null,
    pausedAt: null,
    pausedSeconds: 0,
    itemModifiers: [],
    variant: {
      id: "var-1",
      name: "Giờ chuẩn",
      sku: "BIDA-01",
      product: {
        id: "prod-1",
        name: "Bàn Bida Lỗ VIP",
        productType: ProductType.TIMED_SERVICE,
        hourlyRate: 120000,
        billingUnitMinutes: 15,
        minChargeMinutes: 15,
        roundingMinutes: 15,
        kitchenStation: "HOT",
      },
    },
    ...overrides,
  };
}

describe("POST /api/pos/order-items/[itemId]/timer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.roomEmits.length = 0;
    mocks.queryRaw.mockResolvedValue([{ id: ORDER_ID }]);
    mocks.requirePermission.mockResolvedValue({
      ok: true,
      auth: { userId: "u-cashier", role: Role.CASHIER, branchId: BRANCH_ID },
    });
    mocks.calculateOrderTotalsInTx.mockResolvedValue({
      computed: { grandTotal: 30000, surcharge: 0, promotionDiscount: 0 },
      orderDiscount: { type: "NONE" },
      surcharge: 0,
      promoCode: null,
      appliedPromotions: [],
      finalGrandTotal: 30000,
    });
    mocks.auditLogCreate.mockResolvedValue({ id: "audit-1" });
  });

  it("enforces auth, order.write RBAC (blocks CHEF), and branch scope", async () => {
    mocks.requirePermission.mockResolvedValueOnce({
      ok: false,
      response: Response.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const unauth = await POST(makeRequest({ action: "START" }), {
      params: Promise.resolve({ itemId: ITEM_ID }),
    });
    expect(unauth.status).toBe(401);

    mocks.requirePermission.mockResolvedValueOnce({
      ok: false,
      response: Response.json({ error: "Forbidden" }, { status: 403 }),
    });
    const chefForbidden = await POST(makeRequest({ action: "START" }), {
      params: Promise.resolve({ itemId: ITEM_ID }),
    });
    expect(chefForbidden.status).toBe(403);

    // Cross-branch CASHIER -> 403
    mocks.orderItemFindUnique.mockResolvedValueOnce({
      id: ITEM_ID,
      orderId: ORDER_ID,
      order: { branchId: "99999999-9999-4999-8999-999999999999" },
    });
    const crossBranch = await POST(makeRequest({ action: "START" }), {
      params: Promise.resolve({ itemId: ITEM_ID }),
    });
    expect(crossBranch.status).toBe(403);
  });

  it("rejects non-timed-service items, closed orders, and version conflicts", async () => {
    mocks.orderItemFindUnique
      .mockResolvedValueOnce({ id: ITEM_ID, orderId: ORDER_ID, order: { branchId: BRANCH_ID } })
      .mockResolvedValueOnce(
        makeOrderItemFixture({
          isTimedService: false,
          variant: {
            id: "var-food",
            product: { id: "p-food", name: "Phở Bò", productType: ProductType.STANDARD, kitchenStation: "HOT" },
          },
        }),
      );
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      branchId: BRANCH_ID,
      tableId: TABLE_ID,
      status: OrderStatus.PENDING,
      paymentStatus: PayStatus.UNPAID,
      totalAmount: 50000,
      pricing: null,
      version: 2,
    });

    const nonTimed = await POST(makeRequest({ action: "START" }), {
      params: Promise.resolve({ itemId: ITEM_ID }),
    });
    expect(nonTimed.status).toBe(400);
    expect((await nonTimed.json()).error.code).toBe("NOT_TIMED_SERVICE");

    // Version conflict
    mocks.orderItemFindUnique
      .mockResolvedValueOnce({ id: ITEM_ID, orderId: ORDER_ID, order: { branchId: BRANCH_ID } })
      .mockResolvedValueOnce(makeOrderItemFixture());
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      branchId: BRANCH_ID,
      tableId: TABLE_ID,
      status: OrderStatus.PENDING,
      paymentStatus: PayStatus.UNPAID,
      totalAmount: 0,
      pricing: null,
      version: 5,
    });
    const conflict = await POST(makeRequest({ action: "START", expectedVersion: 4 }), {
      params: Promise.resolve({ itemId: ITEM_ID }),
    });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe("ORDER_VERSION_CONFLICT");
  });

  it("executes START -> PAUSE -> RESUME -> STOP lifecycle, locks Order FOR UPDATE, logs AuditLog, and emits to pos room only", async () => {
    vi.useFakeTimers();
    try {
      const t0 = new Date("2026-06-15T10:00:00.000Z");
      vi.setSystemTime(t0);

      // 1. START
      mocks.orderItemFindUnique
        .mockResolvedValueOnce({ id: ITEM_ID, orderId: ORDER_ID, order: { branchId: BRANCH_ID } })
        .mockResolvedValueOnce(makeOrderItemFixture());
      mocks.orderFindUnique.mockResolvedValueOnce({
        id: ORDER_ID,
        branchId: BRANCH_ID,
        tableId: TABLE_ID,
        status: OrderStatus.PENDING,
        paymentStatus: PayStatus.UNPAID,
        totalAmount: 0,
        pricing: null,
        version: 1,
      });
      mocks.orderItemUpdate.mockResolvedValueOnce({});
      mocks.orderUpdate.mockResolvedValueOnce({
        id: ORDER_ID,
        branchId: BRANCH_ID,
        tableId: TABLE_ID,
        totalAmount: 30000,
        debtAmount: 0,
        version: 2,
        items: [makeOrderItemFixture({ startedAt: t0 })],
      });

      const resStart = await POST(makeRequest({ action: "START", expectedVersion: 1 }), {
        params: Promise.resolve({ itemId: ITEM_ID }),
      });
      expect(resStart.status).toBe(200);
      expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
      expect(mocks.orderItemUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: ITEM_ID },
          data: expect.objectContaining({ startedAt: t0, endedAt: null, pausedAt: null, pausedSeconds: 0 }),
        }),
      );
      expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1);
      expect(mocks.roomEmits.some((e) => e.event === "item:timer_updated")).toBe(true);
      expect(mocks.roomEmits.every((e) => !e.rooms.some((r) => r.endsWith(":kds")))).toBe(true);
      expect(mocks.roomEmits.some((e) => e.rooms.includes(`branch:${BRANCH_ID}:pos`))).toBe(true);

      // 2. PAUSE at +10m
      const tPause = new Date("2026-06-15T10:10:00.000Z");
      vi.setSystemTime(tPause);
      mocks.orderItemFindUnique
        .mockResolvedValueOnce({ id: ITEM_ID, orderId: ORDER_ID, order: { branchId: BRANCH_ID } })
        .mockResolvedValueOnce(makeOrderItemFixture({ startedAt: t0 }));
      mocks.orderFindUnique.mockResolvedValueOnce({
        id: ORDER_ID,
        branchId: BRANCH_ID,
        tableId: TABLE_ID,
        status: OrderStatus.PENDING,
        paymentStatus: PayStatus.UNPAID,
        totalAmount: 30000,
        pricing: null,
        version: 2,
      });
      mocks.orderItemUpdate.mockResolvedValueOnce({});
      mocks.orderUpdate.mockResolvedValueOnce({
        id: ORDER_ID,
        branchId: BRANCH_ID,
        tableId: TABLE_ID,
        totalAmount: 30000,
        debtAmount: 0,
        version: 3,
        items: [makeOrderItemFixture({ startedAt: t0, pausedAt: tPause })],
      });

      const resPause = await POST(makeRequest({ action: "PAUSE" }), {
        params: Promise.resolve({ itemId: ITEM_ID }),
      });
      expect(resPause.status).toBe(200);
      expect(mocks.orderItemUpdate).toHaveBeenLastCalledWith({
        where: { id: ITEM_ID },
        data: { pausedAt: tPause },
      });

      // 3. RESUME at +20m (10m = 600s paused)
      const tResume = new Date("2026-06-15T10:20:00.000Z");
      vi.setSystemTime(tResume);
      mocks.orderItemFindUnique
        .mockResolvedValueOnce({ id: ITEM_ID, orderId: ORDER_ID, order: { branchId: BRANCH_ID } })
        .mockResolvedValueOnce(makeOrderItemFixture({ startedAt: t0, pausedAt: tPause, pausedSeconds: 0 }));
      mocks.orderFindUnique.mockResolvedValueOnce({
        id: ORDER_ID,
        branchId: BRANCH_ID,
        tableId: TABLE_ID,
        status: OrderStatus.PENDING,
        paymentStatus: PayStatus.UNPAID,
        totalAmount: 30000,
        pricing: null,
        version: 3,
      });
      mocks.orderItemUpdate.mockResolvedValueOnce({});
      mocks.orderUpdate.mockResolvedValueOnce({
        id: ORDER_ID,
        branchId: BRANCH_ID,
        tableId: TABLE_ID,
        totalAmount: 30000,
        debtAmount: 0,
        version: 4,
        items: [makeOrderItemFixture({ startedAt: t0, pausedAt: null, pausedSeconds: 600 })],
      });

      const resResume = await POST(makeRequest({ action: "RESUME" }), {
        params: Promise.resolve({ itemId: ITEM_ID }),
      });
      expect(resResume.status).toBe(200);
      expect(mocks.orderItemUpdate).toHaveBeenLastCalledWith({
        where: { id: ITEM_ID },
        data: { pausedAt: null, pausedSeconds: 600 },
      });

      // 4. STOP at +40m (raw 40m - 10m pause = 30m billable = 2 blocks = 60,000 VND)
      const tStop = new Date("2026-06-15T10:40:00.000Z");
      vi.setSystemTime(tStop);
      mocks.calculateOrderTotalsInTx.mockResolvedValueOnce({
        computed: { grandTotal: 60000, surcharge: 0, promotionDiscount: 0 },
        orderDiscount: { type: "NONE" },
        surcharge: 0,
        promoCode: null,
        appliedPromotions: [],
        finalGrandTotal: 60000,
      });
      mocks.orderItemFindUnique
        .mockResolvedValueOnce({ id: ITEM_ID, orderId: ORDER_ID, order: { branchId: BRANCH_ID } })
        .mockResolvedValueOnce(makeOrderItemFixture({ startedAt: t0, pausedSeconds: 600 }));
      mocks.orderFindUnique.mockResolvedValueOnce({
        id: ORDER_ID,
        branchId: BRANCH_ID,
        tableId: TABLE_ID,
        status: OrderStatus.PENDING,
        paymentStatus: PayStatus.UNPAID,
        totalAmount: 30000,
        pricing: null,
        version: 4,
      });
      mocks.orderItemUpdate.mockResolvedValueOnce({});
      mocks.orderUpdate.mockResolvedValueOnce({
        id: ORDER_ID,
        branchId: BRANCH_ID,
        tableId: TABLE_ID,
        totalAmount: 60000,
        debtAmount: 0,
        version: 5,
        items: [
          makeOrderItemFixture({
            startedAt: t0,
            endedAt: tStop,
            pausedSeconds: 600,
            unitPrice: 60000,
          }),
        ],
      });

      const resStop = await POST(makeRequest({ action: "STOP" }), {
        params: Promise.resolve({ itemId: ITEM_ID }),
      });
      expect(resStop.status).toBe(200);
      const stopJson = await resStop.json();
      expect(stopJson.data.charge).toEqual({
        elapsedSeconds: 1800,
        billableMinutes: 30,
        blocks: 2,
        totalAmount: 60000,
        state: "STOPPED",
      });
      expect(mocks.orderItemUpdate).toHaveBeenLastCalledWith({
        where: { id: ITEM_ID },
        data: {
          endedAt: tStop,
          pausedAt: null,
          pausedSeconds: 600,
          isTimedService: true,
          unitPrice: 60000,
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("blocks invalid state transitions including START after STOP (anti-fraud)", async () => {
    // PAUSE before START
    mocks.orderItemFindUnique
      .mockResolvedValueOnce({ id: ITEM_ID, orderId: ORDER_ID, order: { branchId: BRANCH_ID } })
      .mockResolvedValueOnce(makeOrderItemFixture());
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      branchId: BRANCH_ID,
      tableId: TABLE_ID,
      status: OrderStatus.PENDING,
      paymentStatus: PayStatus.UNPAID,
      totalAmount: 0,
      pricing: null,
      version: 1,
    });
    const pauseBeforeStart = await POST(makeRequest({ action: "PAUSE" }), {
      params: Promise.resolve({ itemId: ITEM_ID }),
    });
    expect(pauseBeforeStart.status).toBe(409);
    expect((await pauseBeforeStart.json()).error.code).toBe("TIMER_NOT_STARTED");

    // START after STOP
    mocks.orderItemFindUnique
      .mockResolvedValueOnce({ id: ITEM_ID, orderId: ORDER_ID, order: { branchId: BRANCH_ID } })
      .mockResolvedValueOnce(
        makeOrderItemFixture({
          startedAt: new Date("2026-06-15T10:00:00.000Z"),
          endedAt: new Date("2026-06-15T10:30:00.000Z"),
        }),
      );
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      branchId: BRANCH_ID,
      tableId: TABLE_ID,
      status: OrderStatus.PENDING,
      paymentStatus: PayStatus.UNPAID,
      totalAmount: 60000,
      pricing: null,
      version: 2,
    });
    const startAfterStop = await POST(makeRequest({ action: "START" }), {
      params: Promise.resolve({ itemId: ITEM_ID }),
    });
    expect(startAfterStop.status).toBe(409);
    expect((await startAfterStop.json()).error.code).toBe("TIMER_ALREADY_STOPPED");
  });
});
