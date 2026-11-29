import { Role, TableStatus } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const TABLE_ID = "11111111-1111-4111-8111-111111111111";
const ORDER_ID = "22222222-2222-4222-8222-222222222222";
const BRANCH_ID = "33333333-3333-4333-8333-333333333333";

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
    checkPersistentRateLimit: vi.fn(),
    tableFindUnique: vi.fn(),
    orderFindFirst: vi.fn(),
    userFindUnique: vi.fn(),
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

vi.mock("@/lib/auth/rate-limit", () => ({
  checkPersistentRateLimit: mocks.checkPersistentRateLimit,
  getClientIp: () => "127.0.0.1",
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    table: { findUnique: mocks.tableFindUnique },
    order: { findFirst: mocks.orderFindFirst },
    user: { findUnique: mocks.userFindUnique },
    auditLog: { create: mocks.auditLogCreate },
  },
}));

vi.mock("@/lib/realtime", () => ({
  getIO: () => mocks.io,
  emitBranchEvent: vi.fn(),
}));

import { POST } from "@/app/api/pos/service-request/route";

function makeRequest(body: unknown) {
  return new Request("http://localhost/api/pos/service-request", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/pos/service-request", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.roomEmits.length = 0;
    mocks.requirePermission.mockResolvedValue({
      ok: true,
      auth: { userId: "waiter-1", role: Role.WAITER, branchId: BRANCH_ID },
    });
    mocks.checkPersistentRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 9,
      resetAt: new Date().toISOString(),
      retryAfterSeconds: 0,
    });
    mocks.tableFindUnique.mockResolvedValue({
      id: TABLE_ID,
      branchId: BRANCH_ID,
      name: "Bàn 05",
      group: "Tầng 1",
      status: TableStatus.OCCUPIED,
    });
    mocks.orderFindFirst.mockResolvedValue({ id: ORDER_ID });
    mocks.userFindUnique.mockResolvedValue({ name: "Lan Phục Vụ" });
    mocks.auditLogCreate.mockResolvedValue({ id: "aud-sr-1" });
  });

  it("rejects unauthenticated (401), CHEF lacking order.write (403), cross-branch (403), and missing table (404)", async () => {
    mocks.requirePermission.mockResolvedValueOnce({
      ok: false,
      response: Response.json({ error: "Unauthorized" }, { status: 401 }),
    });
    expect((await POST(makeRequest({ tableId: TABLE_ID, type: "CALL_WAITER" }))).status).toBe(401);

    mocks.requirePermission.mockResolvedValueOnce({
      ok: false,
      response: Response.json({ error: "Forbidden" }, { status: 403 }),
    });
    expect((await POST(makeRequest({ tableId: TABLE_ID, type: "CALL_WAITER" }))).status).toBe(403);

    mocks.tableFindUnique.mockResolvedValueOnce({
      id: TABLE_ID,
      branchId: "99999999-9999-4999-8999-999999999999",
      name: "Bàn khác",
      group: "Tầng 2",
      status: TableStatus.OCCUPIED,
    });
    expect((await POST(makeRequest({ tableId: TABLE_ID, type: "CALL_WAITER" }))).status).toBe(403);

    mocks.tableFindUnique.mockResolvedValueOnce(null);
    expect((await POST(makeRequest({ tableId: TABLE_ID, type: "CALL_WAITER" }))).status).toBe(404);
  });

  it("enforces persistent rate limit with 429 and Retry-After header", async () => {
    mocks.checkPersistentRateLimit.mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetAt: new Date().toISOString(),
      retryAfterSeconds: 45,
    });

    const res = await POST(
      makeRequest({ tableId: TABLE_ID, type: "REQUEST_BILL_CASH" }),
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("45");
  });

  it("allows WAITER to emit pos:service_request to branch and pos rooms and records AuditLog", async () => {
    const res = await POST(
      makeRequest({
        tableId: TABLE_ID,
        orderId: ORDER_ID,
        type: "REQUEST_BILL_VIETQR",
        note: "Khách xin mã QR",
      }),
    );

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.request).toMatchObject({
      id: "aud-sr-1",
      tableId: TABLE_ID,
      tableName: "Bàn 05",
      group: "Tầng 1",
      orderId: ORDER_ID,
      type: "REQUEST_BILL_VIETQR",
      note: "Khách xin mã QR",
      requestedByUserId: "waiter-1",
      requestedByName: "Lan Phục Vụ",
      source: "WAITER",
    });

    expect(mocks.auditLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          branchId: BRANCH_ID,
          userId: "waiter-1",
          action: "pos.service_request",
          entity: "Table",
          entityId: TABLE_ID,
        }),
      }),
    );
    expect(mocks.roomEmits).toHaveLength(1);
    expect(mocks.roomEmits[0]?.event).toBe("pos:service_request");
    expect(mocks.roomEmits[0]?.rooms).toEqual([
      `branch:${BRANCH_ID}`,
      `branch:${BRANCH_ID}:pos`,
    ]);
  });
});
