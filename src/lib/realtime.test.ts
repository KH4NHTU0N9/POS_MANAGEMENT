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

