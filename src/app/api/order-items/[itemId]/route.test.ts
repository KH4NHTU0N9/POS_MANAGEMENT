import { CourseHoldState, ItemStatus, OrderStatus, Role } from "@prisma/client";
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
    canAsync: vi.fn(),
    queryRaw: vi.fn(),
    orderItemFindUnique: vi.fn(),
    orderItemFindMany: vi.fn(),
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

vi.mock("@/lib/auth/rbac", () => ({
  canAsync: mocks.canAsync,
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
          findMany: mocks.orderItemFindMany,
          update: mocks.orderItemUpdate,
        },
        order: {
          findUnique: mocks.orderFindUnique,
          findUniqueOrThrow: mocks.orderFindUnique,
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
  emitOrderRealtime: vi.fn(),
  serializeOrderItem: (item: Record<string, unknown>) => item,
  serializeOrder: (order: Record<string, unknown>) => order,
}));

import { PATCH } from "@/app/api/order-items/[itemId]/route";

function makeRequest(body: unknown) {
  return new Request(`http://localhost/api/order-items/${ITEM_ID}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makeItem(overrides?: Partial<Record<string, unknown>>) {
  return {
    id: ITEM_ID,
    orderId: ORDER_ID,
    status: ItemStatus.READY,
    holdState: CourseHoldState.NONE,
    variant: {
      product: { id: "p1", name: "Trà Đào", kitchenStation: "BAR" },
    },
    voidReason: null,
    itemModifiers: [],
    ...overrides,
  };
}

describe("PATCH /api/order-items/[itemId] (Waiter READY -> SERVED & servedByUserId)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.roomEmits.length = 0;
    mocks.queryRaw.mockResolvedValue([{ id: ORDER_ID }]);
    mocks.auditLogCreate.mockResolvedValue({ id: "aud-1" });
  });

  it("allows WAITER via order.write fallback to mark READY -> SERVED and stamps servedByUserId", async () => {
    // First call: kds.write -> 403; Second call: order.write -> ok (WAITER)
    mocks.requirePermission
      .mockResolvedValueOnce({
        ok: false,
        response: Response.json({ error: "Forbidden" }, { status: 403 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        auth: { userId: "waiter-1", role: Role.WAITER, branchId: BRANCH_ID },
      });

    mocks.orderItemFindUnique
      .mockResolvedValueOnce({ id: ITEM_ID, orderId: ORDER_ID, order: { branchId: BRANCH_ID } })
      .mockResolvedValueOnce(makeItem({ status: ItemStatus.READY }));
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      branchId: BRANCH_ID,
      tableId: TABLE_ID,
      status: OrderStatus.PREPARING,
    });
    mocks.orderItemUpdate.mockResolvedValueOnce(
      makeItem({ status: ItemStatus.SERVED, servedByUserId: "waiter-1" }),
    );
    mocks.orderItemFindMany.mockResolvedValueOnce([{ status: ItemStatus.SERVED }]);
    mocks.orderUpdate.mockResolvedValueOnce({
      id: ORDER_ID,
      branchId: BRANCH_ID,
      tableId: TABLE_ID,
      status: OrderStatus.SERVED,
      version: 2,
    });

    const res = await PATCH(makeRequest({ status: ItemStatus.SERVED }), {
      params: Promise.resolve({ itemId: ITEM_ID }),
    });
    expect(res.status).toBe(200);

    expect(mocks.orderItemUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ITEM_ID },
        data: { status: ItemStatus.SERVED, servedByUserId: "waiter-1" },
      }),
    );
    expect(mocks.orderUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: OrderStatus.SERVED }),
      }),
    );
    expect(mocks.roomEmits.some((e) => e.event === "item:updated")).toBe(true);
    expect(mocks.roomEmits.some((e) => e.event === "order:updated")).toBe(true);
  });

  it("blocks WAITER from RECALL action with 403", async () => {
    mocks.requirePermission
      .mockResolvedValueOnce({
        ok: false,
        response: Response.json({ error: "Forbidden" }, { status: 403 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        auth: { userId: "waiter-1", role: Role.WAITER, branchId: BRANCH_ID },
      });
    mocks.canAsync.mockResolvedValueOnce(false);

    const res = await PATCH(
      makeRequest({ status: ItemStatus.PREPARING, action: "RECALL", reason: "Nhầm bàn" }),
      { params: Promise.resolve({ itemId: ITEM_ID }) },
    );
    expect(res.status).toBe(403);
    expect(mocks.orderItemUpdate).not.toHaveBeenCalled();
  });

  it("clears servedByUserId on CHEF RECALL and blocks HELD items / backward transition without RECALL", async () => {
    // CHEF RECALL SERVED -> PREPARING clears servedByUserId
    mocks.requirePermission.mockResolvedValueOnce({
      ok: true,
      auth: { userId: "chef-1", role: Role.CHEF, branchId: BRANCH_ID },
    });
    mocks.canAsync.mockResolvedValueOnce(true);
    mocks.orderItemFindUnique
      .mockResolvedValueOnce({ id: ITEM_ID, orderId: ORDER_ID, order: { branchId: BRANCH_ID } })
      .mockResolvedValueOnce(makeItem({ status: ItemStatus.SERVED }));
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      branchId: BRANCH_ID,
      tableId: TABLE_ID,
      status: OrderStatus.SERVED,
    });
    mocks.orderItemUpdate.mockResolvedValueOnce(
      makeItem({ status: ItemStatus.PREPARING, servedByUserId: null }),
    );
    mocks.orderItemFindMany.mockResolvedValueOnce([{ status: ItemStatus.PREPARING }]);
    mocks.orderUpdate.mockResolvedValueOnce({
      id: ORDER_ID,
      branchId: BRANCH_ID,
      tableId: TABLE_ID,
      status: OrderStatus.PREPARING,
      version: 3,
    });

    const recallRes = await PATCH(
      makeRequest({ status: ItemStatus.PREPARING, action: "RECALL", reason: "Làm lại" }),
      { params: Promise.resolve({ itemId: ITEM_ID }) },
    );
    expect(recallRes.status).toBe(200);
    expect(mocks.orderItemUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: ItemStatus.PREPARING, servedByUserId: null },
      }),
    );

    // HELD item blocked -> 409 ITEM_HELD
    mocks.requirePermission.mockResolvedValueOnce({
      ok: true,
      auth: { userId: "chef-1", role: Role.CHEF, branchId: BRANCH_ID },
    });
    mocks.orderItemFindUnique
      .mockResolvedValueOnce({ id: ITEM_ID, orderId: ORDER_ID, order: { branchId: BRANCH_ID } })
      .mockResolvedValueOnce(makeItem({ status: ItemStatus.PENDING, holdState: CourseHoldState.HELD }));
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      branchId: BRANCH_ID,
      tableId: TABLE_ID,
      status: OrderStatus.PENDING,
    });

    const heldRes = await PATCH(makeRequest({ status: ItemStatus.SERVED }), {
      params: Promise.resolve({ itemId: ITEM_ID }),
    });
    expect(heldRes.status).toBe(409);
    expect((await heldRes.json()).code).toBe("ITEM_HELD");

    // Backward status without RECALL -> 409 INVALID_STATUS_TRANSITION
    mocks.requirePermission.mockResolvedValueOnce({
      ok: true,
      auth: { userId: "chef-1", role: Role.CHEF, branchId: BRANCH_ID },
    });
    mocks.orderItemFindUnique
      .mockResolvedValueOnce({ id: ITEM_ID, orderId: ORDER_ID, order: { branchId: BRANCH_ID } })
      .mockResolvedValueOnce(makeItem({ status: ItemStatus.READY }));
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      branchId: BRANCH_ID,
      tableId: TABLE_ID,
      status: OrderStatus.PREPARING,
    });

    const backwardRes = await PATCH(makeRequest({ status: ItemStatus.PENDING }), {
      params: Promise.resolve({ itemId: ITEM_ID }),
    });
    expect(backwardRes.status).toBe(409);
    expect((await backwardRes.json()).code).toBe("INVALID_STATUS_TRANSITION");
  });
});
