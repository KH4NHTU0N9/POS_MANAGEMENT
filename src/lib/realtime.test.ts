import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { io as createClient, type Socket as ClientSocket } from "socket.io-client";
import { Role } from "@prisma/client";
import { signQrSession } from "@/lib/auth/qr-token";
import { signPaymentViewToken } from "@/lib/payments/vietqr";

const mockTableFindUnique = vi.fn();
const mockOrderFindUnique = vi.fn();
const mockPaymentFindUnique = vi.fn();
const mockRequireAuth = vi.fn();

vi.mock("@/lib/db", () => ({
  prisma: {
    table: {
      findUnique: (...args: unknown[]) => mockTableFindUnique(...args),
    },
    order: {
      findUnique: (...args: unknown[]) => mockOrderFindUnique(...args),
    },
    payment: {
      findUnique: (...args: unknown[]) => mockPaymentFindUnique(...args),
    },
  },
}));

vi.mock("@/lib/auth/session", () => ({
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
}));

import {
  JOIN_RATE_LIMIT_MAX,
  JOIN_RATE_LIMIT_WINDOW_MS,
  buildOrderBroadcastRooms,
  createJoinRateLimiter,
  dedupeRooms,
  disconnectTableQrSockets,
  emitKdsEvent,
  emitOrderBroadcast,
  emitPosEvent,
  initIO,
  isOriginAllowed,
  parseJoinBranchPayload,
  resolveBranchJoinRooms,
} from "@/lib/realtime";
import { subscribeBfcacheResync } from "@/lib/socketClient";

describe("Realtime Origin Security (isOriginAllowed)", () => {
  const originalNodeEnv = process.env["NODE_ENV"];
  const originalAppUrl = process.env["NEXT_PUBLIC_APP_URL"];
  const originalAllowedOrigins = process.env["REALTIME_ALLOWED_ORIGINS"];

  afterEach(() => {
    const env = process.env as Record<string, string | undefined>;
    if (originalNodeEnv === undefined) delete env["NODE_ENV"];
    else env["NODE_ENV"] = originalNodeEnv;

    if (originalAppUrl === undefined) delete env["NEXT_PUBLIC_APP_URL"];
    else env["NEXT_PUBLIC_APP_URL"] = originalAppUrl;

    if (originalAllowedOrigins === undefined) delete env["REALTIME_ALLOWED_ORIGINS"];
    else env["REALTIME_ALLOWED_ORIGINS"] = originalAllowedOrigins;
  });

  it("allows requests without an Origin header (same-origin / non-browser)", () => {
    const env = process.env as Record<string, string | undefined>;
    env["NODE_ENV"] = "production";
    env["NEXT_PUBLIC_APP_URL"] = "https://pos.krinnt.vn";
    expect(isOriginAllowed(undefined)).toBe(true);
  });

  it("allows configured NEXT_PUBLIC_APP_URL origin and rejects spoofing in production", () => {
    const env = process.env as Record<string, string | undefined>;
    env["NODE_ENV"] = "production";
    env["NEXT_PUBLIC_APP_URL"] = "https://pos.krinnt.vn/app";

    expect(isOriginAllowed("https://pos.krinnt.vn")).toBe(true);
    expect(isOriginAllowed("https://pos.krinnt.vn.evil.com")).toBe(false);
    expect(isOriginAllowed("http://pos.krinnt.vn")).toBe(false);
    expect(isOriginAllowed("https://evil.com")).toBe(false);
    expect(isOriginAllowed("null")).toBe(false);
    expect(isOriginAllowed("http://localhost:3000")).toBe(false);
    expect(isOriginAllowed("http://localhost.evil.com")).toBe(false);
  });

  it("allows loopback origins in development or when NEXT_PUBLIC_APP_URL is local", () => {
    const env = process.env as Record<string, string | undefined>;
    env["NODE_ENV"] = "development";
    env["NEXT_PUBLIC_APP_URL"] = "https://staging.krinnt.vn";

    expect(isOriginAllowed("https://staging.krinnt.vn")).toBe(true);
    expect(isOriginAllowed("http://localhost:3000")).toBe(true);
    expect(isOriginAllowed("http://127.0.0.1:3000")).toBe(true);
    expect(isOriginAllowed("http://[::1]:3000")).toBe(true);
    expect(isOriginAllowed("http://127.0.0.1.evil.com")).toBe(false);
    expect(isOriginAllowed("https://evil.com")).toBe(false);

    env["NODE_ENV"] = "production";
    env["NEXT_PUBLIC_APP_URL"] = "http://localhost:3000";
    expect(isOriginAllowed("http://127.0.0.1:3000")).toBe(true);
    expect(isOriginAllowed("https://evil.com")).toBe(false);
  });

  it("supports additional origins via REALTIME_ALLOWED_ORIGINS", () => {
    const env = process.env as Record<string, string | undefined>;
    env["NODE_ENV"] = "production";
    env["NEXT_PUBLIC_APP_URL"] = "https://pos.krinnt.vn";
    env["REALTIME_ALLOWED_ORIGINS"] = "https://kds.krinnt.vn, https://qr.krinnt.vn/menu";

    expect(isOriginAllowed("https://kds.krinnt.vn")).toBe(true);
    expect(isOriginAllowed("https://qr.krinnt.vn")).toBe(true);
    expect(isOriginAllowed("https://other.krinnt.vn")).toBe(false);
  });
});

describe("Room Deduplication & Multi-Room Broadcast Helpers", () => {
  const globalRealtime = globalThis as unknown as { io?: unknown };
  const originalIo = globalRealtime.io;

  afterEach(() => {
    globalRealtime.io = originalIo;
  });

  it("deduplicates room lists while dropping empty or nullish entries", () => {
    expect(
      dedupeRooms([
        "branch:b1",
        "branch:b1:pos",
        "branch:b1",
        " table:t1 ",
        "",
        "   ",
        null,
        undefined,
        "table:t1",
      ]),
    ).toEqual(["branch:b1", "branch:b1:pos", "table:t1"]);
  });

  it("builds deduplicated room lists for order broadcasts with optional table & KDS rooms", () => {
    expect(
      buildOrderBroadcastRooms({
        branchId: "b1",
        orderId: "o1",
      }),
    ).toEqual(["branch:b1", "branch:b1:pos", "order:o1"]);

    expect(
      buildOrderBroadcastRooms({
        branchId: "b1",
        tableId: "t1",
        orderId: "o1",
        includeKds: true,
      }),
    ).toEqual(["branch:b1", "branch:b1:pos", "branch:b1:kds", "table:t1", "order:o1"]);

    expect(
      buildOrderBroadcastRooms({
        branchId: "b1",
        tableId: null,
        orderId: "o1",
        includeKds: false,
      }),
    ).toEqual(["branch:b1", "branch:b1:pos", "order:o1"]);
  });

  it("emits POS, KDS, and Order broadcasts once via a single io.to(rooms).emit call", () => {
    const emitSpy = vi.fn();
    const toSpy = vi.fn(() => ({ emit: emitSpy }));
    globalRealtime.io = { to: toSpy };

    emitPosEvent("b1", "qr:service_request", { type: "CALL_WAITER" });
    expect(toSpy).toHaveBeenCalledTimes(1);
    expect(toSpy).toHaveBeenLastCalledWith(["branch:b1:pos", "branch:b1"]);
    expect(emitSpy).toHaveBeenLastCalledWith("qr:service_request", { type: "CALL_WAITER" });

    emitKdsEvent("b1", "item:voided", { itemId: "i1" });
    expect(toSpy).toHaveBeenCalledTimes(2);
    expect(toSpy).toHaveBeenLastCalledWith(["branch:b1:kds", "branch:b1"]);
    expect(emitSpy).toHaveBeenLastCalledWith("item:voided", { itemId: "i1" });

    emitOrderBroadcast({
      branchId: "b1",
      tableId: "t1",
      orderId: "o1",
      event: "order:updated",
      payload: { id: "o1" },
      includeKds: true,
    });
    expect(toSpy).toHaveBeenCalledTimes(3);
    expect(toSpy).toHaveBeenLastCalledWith([
      "branch:b1",
      "branch:b1:pos",
      "branch:b1:kds",
      "table:t1",
      "order:o1",
    ]);
    expect(emitSpy).toHaveBeenLastCalledWith("order:updated", { id: "o1" });
  });

  it("disconnects only QR sockets attached to the settled tableId", async () => {
    const qrMatchDisconnect = vi.fn();
    const qrOtherTableDisconnect = vi.fn();
    const staffDisconnect = vi.fn();
    const paymentDisconnect = vi.fn();
    const remoteQrMatchDisconnect = vi.fn();

    const localSockets = new Map([
      [
        "s-qr-1",
        {
          id: "s-qr-1",
          data: {
            auth: {
              kind: "qr",
              tableId: "table-1",
              branchId: "b1",
              qrToken: "tok",
              qrVersion: 1,
            },
          },
          disconnect: qrMatchDisconnect,
        },
      ],
      [
        "s-qr-2",
        {
          id: "s-qr-2",
          data: {
            auth: {
              kind: "qr",
              tableId: "table-2",
              branchId: "b1",
              qrToken: "tok2",
              qrVersion: 1,
            },
          },
          disconnect: qrOtherTableDisconnect,
        },
      ],
      [
        "s-staff-1",
        {
          id: "s-staff-1",
          data: {
            auth: {
              kind: "user",
              userId: "u1",
              role: Role.CASHIER,
              branchId: "b1",
              channel: "POS",
            },
          },
          disconnect: staffDisconnect,
        },
      ],
      [
        "s-pay-1",
        {
          id: "s-pay-1",
          data: {
            auth: {
              kind: "payment",
              paymentId: "p1",
              orderId: "o1",
              branchId: "b1",
            },
          },
          disconnect: paymentDisconnect,
        },
      ],
    ]);

    globalRealtime.io = {
      sockets: { sockets: localSockets },
      fetchSockets: vi.fn(async () => [
        {
          id: "s-qr-1",
          data: { auth: { kind: "qr", tableId: "table-1" } },
          disconnect: qrMatchDisconnect,
        },
        {
          id: "s-remote-qr",
          data: { auth: { kind: "qr", tableId: "table-1" } },
          disconnect: remoteQrMatchDisconnect,
        },
      ]),
    };

    const count = await disconnectTableQrSockets("table-1");
    expect(count).toBe(2);
    expect(qrMatchDisconnect).toHaveBeenCalledTimes(1);
    expect(qrMatchDisconnect).toHaveBeenCalledWith(true);
    expect(remoteQrMatchDisconnect).toHaveBeenCalledTimes(1);
    expect(remoteQrMatchDisconnect).toHaveBeenCalledWith(true);
    expect(qrOtherTableDisconnect).not.toHaveBeenCalled();
    expect(staffDisconnect).not.toHaveBeenCalled();
    expect(paymentDisconnect).not.toHaveBeenCalled();
  });
});

describe("Per-Socket join:* Sliding-Window Rate Limiter", () => {
  it("allows up to 25 join:* events per 10s window and blocks the 26th before DB lookup", () => {
    const limiter = createJoinRateLimiter();
    const start = 1_700_000_000_000;

    for (let i = 0; i < JOIN_RATE_LIMIT_MAX; i += 1) {
      expect(limiter.consume(start + i * 100)).toBe(true);
    }

    expect(limiter.remaining(start + 2_500)).toBe(0);
    expect(limiter.consume(start + 3_000)).toBe(false);
    expect(limiter.consume(start + JOIN_RATE_LIMIT_WINDOW_MS - 1)).toBe(false);

    // Once the first timestamp slides past 10s, a new join slot opens
    expect(limiter.consume(start + JOIN_RATE_LIMIT_WINDOW_MS)).toBe(true);
    expect(limiter.remaining(start + JOIN_RATE_LIMIT_WINDOW_MS)).toBe(0);

    // After full window expiry, all 25 slots are available again
    expect(limiter.remaining(start + JOIN_RATE_LIMIT_WINDOW_MS + 10_000)).toBe(
      JOIN_RATE_LIMIT_MAX,
    );

    limiter.reset();
    expect(limiter.remaining(start)).toBe(JOIN_RATE_LIMIT_MAX);
  });
});

describe("Branch Join Payload Parsing & CHEF Room Isolation", () => {
  it("parses both string and scoped object payloads cleanly", () => {
    expect(parseJoinBranchPayload("branch-1")).toEqual({ branchId: "branch-1", scope: "all" });
    expect(parseJoinBranchPayload({ branchId: "branch-1", scope: "pos" })).toEqual({
      branchId: "branch-1",
      scope: "pos",
    });
    expect(parseJoinBranchPayload({ branchId: "branch-1", scope: "kds" })).toEqual({
      branchId: "branch-1",
      scope: "kds",
    });
    expect(parseJoinBranchPayload({ branchId: "branch-1" })).toEqual({
      branchId: "branch-1",
      scope: "all",
    });
    expect(parseJoinBranchPayload({ branchId: "branch-1", scope: "invalid" })).toBeNull();
    expect(parseJoinBranchPayload("   ")).toBeNull();
    expect(parseJoinBranchPayload(123)).toBeNull();
  });

  it("blocks CHEF from joining POS rooms and restricts CHEF to KDS room only", () => {
    expect(resolveBranchJoinRooms(Role.CHEF, "b1", "pos")).toBeNull();
    expect(resolveBranchJoinRooms(Role.CHEF, "b1", "kds")).toEqual(["branch:b1:kds"]);
    expect(resolveBranchJoinRooms(Role.CHEF, "b1", "all")).toEqual(["branch:b1:kds"]);

    expect(resolveBranchJoinRooms(Role.CASHIER, "b1", "pos")).toEqual(["branch:b1:pos"]);
    expect(resolveBranchJoinRooms(Role.MANAGER, "b1", "kds")).toEqual(["branch:b1:kds"]);
    expect(resolveBranchJoinRooms(Role.ADMIN, "b1", "all")).toEqual(["branch:b1"]);
  });
});

describe("Live Socket.IO Server Handshake, Deduplication & Rate-Limit Integration", () => {
  const globalRealtime = globalThis as unknown as { io?: ReturnType<typeof initIO> };
  const activeClients: ClientSocket[] = [];
  let httpServer: http.Server | null = null;
  let baseUrl = "";

  async function startServer() {
    globalRealtime.io = undefined;
    httpServer = http.createServer();
    initIO(httpServer);
    await new Promise<void>((resolve) => {
      httpServer!.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  function connectClient(opts: Parameters<typeof createClient>[1]): ClientSocket {
    const client = createClient(baseUrl, {
      path: "/api/socketio",
      addTrailingSlash: false,
      reconnection: false,
      transports: ["websocket"],
      ...opts,
    });
    activeClients.push(client);
    return client;
  }

  afterEach(async () => {
    for (const c of activeClients.splice(0)) {
      c.disconnect();
    }
    const io = globalRealtime.io;
    globalRealtime.io = undefined;
    if (io) {
      await new Promise<void>((resolve) => {
        io.close(() => resolve());
      });
    }
    if (httpServer) {
      const serverToClose = httpServer;
      httpServer = null;
      await new Promise<void>((resolve) => {
        serverToClose.close(() => resolve());
      });
    }
    mockTableFindUnique.mockReset();
    mockOrderFindUnique.mockReset();
    mockPaymentFindUnique.mockReset();
    mockRequireAuth.mockReset();
  });

  it("rejects stale QR qrVersion at handshake and delivers deduplicated order broadcast ONCE to QR socket in both table & order rooms", async () => {
    await startServer();

    mockTableFindUnique.mockResolvedValue({
      qrVersion: 2,
      branchId: "branch-1",
      qrToken: "tbl-qr-1",
    });
    mockOrderFindUnique.mockResolvedValue({
      branchId: "branch-1",
      tableId: "table-1",
    });

    // Stale qrVersion (1 !== DB 2) must be rejected with Unauthorized
    const staleToken = signQrSession({
      tableId: "table-1",
      branchId: "branch-1",
      qrToken: "tbl-qr-1",
      qrVersion: 1,
    });
    const staleClient = connectClient({ auth: { qrToken: staleToken } });
    const staleErr = await new Promise<Error>((resolve) => {
      staleClient.once("connect_error", resolve);
    });
    expect(staleErr.message).toBe("Unauthorized");

    // Current qrVersion (2 === DB 2) connects cleanly
    const freshToken = signQrSession({
      tableId: "table-1",
      branchId: "branch-1",
      qrToken: "tbl-qr-1",
      qrVersion: 2,
    });
    const qrClient = connectClient({ auth: { qrToken: freshToken } });
    await new Promise<void>((resolve, reject) => {
      qrClient.once("connect", resolve);
      qrClient.once("connect_error", reject);
    });

    qrClient.emit("join:table", "table-1");
    qrClient.emit("join:order", "order-1");
    await new Promise((r) => setTimeout(r, 40));

    const received: unknown[] = [];
    qrClient.on("order:updated", (payload) => received.push(payload));

    emitOrderBroadcast({
      branchId: "branch-1",
      tableId: "table-1",
      orderId: "order-1",
      event: "order:updated",
      payload: { id: "order-1", totalAmount: 95000 },
      includeKds: true,
    });

    await new Promise((r) => setTimeout(r, 40));
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({ id: "order-1", totalAmount: 95000 });

    // Rotating/settling the table disconnects the live QR socket
    const disconnectedPromise = new Promise<string>((resolve) => {
      qrClient.once("disconnect", resolve);
    });
    const count = await disconnectTableQrSockets("table-1");
    expect(count).toBe(1);
    await disconnectedPromise;
  });

  it("authenticates paymentToken + paymentId and scopes join:order strictly to payment.orderId", async () => {
    await startServer();

    mockPaymentFindUnique.mockResolvedValue({
      id: "pay-1",
      orderId: "order-pay-1",
      order: { branchId: "branch-1" },
    });

    const paymentToken = signPaymentViewToken("pay-1", "order-pay-1");
    const payClient = connectClient({
      auth: { paymentToken, paymentId: "pay-1" },
    });

    await new Promise<void>((resolve, reject) => {
      payClient.once("connect", resolve);
      payClient.once("connect_error", reject);
    });

    // Attempt to join both own order and a different order
    payClient.emit("join:order", "order-pay-1");
    payClient.emit("join:order", "order-other-2");
    await new Promise((r) => setTimeout(r, 40));

    const events: string[] = [];
    payClient.on("payment:updated", (p: { orderId: string }) => events.push(p.orderId));

    emitOrderBroadcast({
      branchId: "branch-1",
      orderId: "order-other-2",
      event: "payment:updated",
      payload: { orderId: "order-other-2" },
    });
    emitOrderBroadcast({
      branchId: "branch-1",
      orderId: "order-pay-1",
      event: "payment:updated",
      payload: { orderId: "order-pay-1" },
    });

    await new Promise((r) => setTimeout(r, 40));
    expect(events).toEqual(["order-pay-1"]);
    // Payment socket join:order never hits prisma.order.findUnique
    expect(mockOrderFindUnique).not.toHaveBeenCalled();
  });

  it("enforces per-socket join:* rate limiting BEFORE executing Prisma DB lookups", async () => {
    await startServer();

    mockRequireAuth.mockResolvedValue({
      userId: "user-1",
      role: Role.CASHIER,
      branchId: "branch-1",
      channel: "POS",
      jti: "jti-1",
    });
    mockTableFindUnique.mockResolvedValue({ branchId: "branch-1" });

    const staffClient = connectClient({
      extraHeaders: {
        cookie: "pos_session=valid-staff-token",
      },
    });

    await new Promise<void>((resolve, reject) => {
      staffClient.once("connect", resolve);
      staffClient.once("connect_error", reject);
    });

    // Emit 35 join:table events rapidly; only the first 25 may reach Prisma
    for (let i = 0; i < 35; i += 1) {
      staffClient.emit("join:table", `table-${i % 15}`);
    }

    await new Promise((r) => setTimeout(r, 80));
    expect(mockTableFindUnique).toHaveBeenCalledTimes(JOIN_RATE_LIMIT_MAX);
  });
});

describe("Client bfcache & Online Resync Subscription (socketClient.ts)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is SSR-safe when window is undefined", () => {
    const unsubscribe = subscribeBfcacheResync(() => {});
    expect(typeof unsubscribe).toBe("function");
    expect(() => unsubscribe()).not.toThrow();
  });

  it("invokes callback on pageshow (persisted=true) and online, and cleans up on unsubscribe", () => {
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const mockWindow = {
      addEventListener: vi.fn((type: string, fn: (event: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      }),
      removeEventListener: vi.fn((type: string, fn: (event: unknown) => void) => {
        listeners.get(type)?.delete(fn);
      }),
    };
    vi.stubGlobal("window", mockWindow);

    const cb = vi.fn();
    const unsubscribe = subscribeBfcacheResync(cb);

    for (const fn of listeners.get("pageshow") ?? []) {
      fn({ persisted: false });
    }
    expect(cb).not.toHaveBeenCalled();

    for (const fn of listeners.get("pageshow") ?? []) {
      fn({ persisted: true });
    }
    expect(cb).toHaveBeenCalledTimes(1);

    for (const fn of listeners.get("online") ?? []) {
      fn({});
    }
    expect(cb).toHaveBeenCalledTimes(2);

    unsubscribe();
    expect(listeners.get("pageshow")?.size ?? 0).toBe(0);
    expect(listeners.get("online")?.size ?? 0).toBe(0);
  });
});
