import type { Server as HTTPServer } from "node:http";
import type { Socket } from "socket.io";
import { Server } from "socket.io";
import { Role } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getAuthCookieName, type SessionChannel } from "@/lib/auth/jwt";
import { verifyQrSession } from "@/lib/auth/qr-token";
import { requireAuth } from "@/lib/auth/session";
import { verifyPaymentViewToken } from "@/lib/payments/vietqr";

const MAX_ROOMS_PER_SOCKET = 20;
const DEV_LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export const JOIN_RATE_LIMIT_MAX = 25;
export const JOIN_RATE_LIMIT_WINDOW_MS = 10_000;

export type BranchJoinScope = "all" | "pos" | "kds";

export type ParsedBranchJoinPayload = {
  branchId: string;
  scope: BranchJoinScope;
};

export type OrderBroadcastParams = {
  branchId: string;
  tableId?: string | null;
  orderId: string;
  event: string;
  payload: unknown;
  includeKds?: boolean;
};

export type SocketJoinRateLimiter = {
  consume: (now?: number) => boolean;
  remaining: (now?: number) => number;
  reset: () => void;
};

type SocketUserAuth = {
  kind: "user";
  userId: string;
  role: Role;
  branchId: string | null;
  channel: SessionChannel;
};

type SocketQrAuth = {
  kind: "qr";
  tableId: string;
  branchId: string;
  qrToken: string;
  qrVersion: number;
};

type SocketPaymentAuth = {
  kind: "payment";
  paymentId: string;
  orderId: string;
  branchId: string;
};

type SocketAuth = SocketUserAuth | SocketQrAuth | SocketPaymentAuth;

type RealtimeState = {
  io?: Server;
};

const globalForRealtime = globalThis as unknown as RealtimeState;

const KDS_FORWARDED_BRANCH_EVENTS = new Set([
  "order:created",
  "order:updated",
  "item:updated",
  "item:voided",
  "menu:availability",
]);

function parseCookieHeader(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

function getAllowedOrigins(): Set<string> {
  const origins = new Set<string>();
  const appUrl = process.env["NEXT_PUBLIC_APP_URL"]?.trim();
  if (appUrl) {
    try {
      origins.add(new URL(appUrl).origin);
    } catch {
      // ignore malformed NEXT_PUBLIC_APP_URL
    }
  }

  const extraOrigins = process.env["REALTIME_ALLOWED_ORIGINS"]?.trim();
  if (extraOrigins) {
    for (const raw of extraOrigins.split(",")) {
      const candidate = raw.trim();
      if (!candidate) continue;
      try {
        origins.add(new URL(candidate).origin);
      } catch {
        // ignore malformed extra origin entry
      }
    }
  }

  return origins;
}

export function isOriginAllowed(origin: string | undefined): boolean {
  // Same-origin or non-browser requests omit Origin header
  if (!origin) return true;
  const allowed = getAllowedOrigins();
  if (allowed.has(origin)) return true;
  const appUrlIsLocal =
    allowed.size === 0 || [...allowed].every((o) => DEV_LOCAL_ORIGIN_RE.test(o));
  if (
    (process.env["NODE_ENV"] !== "production" || appUrlIsLocal) &&
    DEV_LOCAL_ORIGIN_RE.test(origin)
  ) {
    return true;
  }
  return false;
}

export function dedupeRooms(rooms: Iterable<string | null | undefined>): string[] {
  const unique = new Set<string>();
  for (const room of rooms) {
    if (typeof room !== "string") continue;
    const trimmed = room.trim();
    if (trimmed.length > 0) {
      unique.add(trimmed);
    }
  }
  return [...unique];
}

export function buildOrderBroadcastRooms(params: {
  branchId: string;
  tableId?: string | null;
  orderId: string;
  includeKds?: boolean;
}): string[] {
  const rooms: string[] = [];
  if (isValidRoomId(params.branchId)) {
    const branchId = params.branchId.trim();
    rooms.push(`branch:${branchId}`, `branch:${branchId}:pos`);
    if (params.includeKds) {
      rooms.push(`branch:${branchId}:kds`);
    }
  }
  if (isValidRoomId(params.tableId)) {
    rooms.push(`table:${params.tableId.trim()}`);
  }
  if (isValidRoomId(params.orderId)) {
    rooms.push(`order:${params.orderId.trim()}`);
  }
  return dedupeRooms(rooms);
}

export function createJoinRateLimiter(
  maxEvents: number = JOIN_RATE_LIMIT_MAX,
  windowMs: number = JOIN_RATE_LIMIT_WINDOW_MS,
): SocketJoinRateLimiter {
  const timestamps: number[] = [];

  const prune = (now: number) => {
    const cutoff = now - windowMs;
    while (timestamps.length > 0 && timestamps[0]! <= cutoff) {
      timestamps.shift();
    }
  };

  return {
    consume(now: number = Date.now()): boolean {
      prune(now);
      if (timestamps.length >= maxEvents) {
        return false;
      }
      timestamps.push(now);
      return true;
    },
    remaining(now: number = Date.now()): number {
      prune(now);
      return Math.max(0, maxEvents - timestamps.length);
    },
    reset(): void {
      timestamps.length = 0;
    },
  };
}

function hasRoomCapacity(socket: Socket, roomName: string): boolean {
  if (socket.rooms.has(roomName)) return true;
  let count = 0;
  for (const room of socket.rooms) {
    if (room !== socket.id) count += 1;
  }
  return count < MAX_ROOMS_PER_SOCKET;
}

function isValidRoomId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 128;
}

function canUserAccessBranch(auth: SocketUserAuth, branchId: string): boolean {
  if (auth.branchId === null) {
    return auth.role === Role.ADMIN;
  }
  return auth.branchId === branchId;
}

export function parseJoinBranchPayload(payload: unknown): ParsedBranchJoinPayload | null {
  if (typeof payload === "string") {
    const branchId = payload.trim();
    return isValidRoomId(branchId) ? { branchId, scope: "all" } : null;
  }

  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const candidate = payload as { branchId?: unknown; scope?: unknown };
    if (typeof candidate.branchId !== "string") return null;
    const branchId = candidate.branchId.trim();
    if (!isValidRoomId(branchId)) return null;

    if (candidate.scope === undefined) {
      return { branchId, scope: "all" };
    }
    if (
      candidate.scope === "all" ||
      candidate.scope === "pos" ||
      candidate.scope === "kds"
    ) {
      return { branchId, scope: candidate.scope };
    }
    return null;
  }

  return null;
}

export function resolveBranchJoinRooms(
  role: Role,
  branchId: string,
  scope: BranchJoinScope,
): string[] | null {
  if (role === Role.CHEF) {
    if (scope === "pos") {
      return null;
    }
    return [`branch:${branchId}:kds`];
  }

  if (scope === "pos") {
    return [`branch:${branchId}:pos`];
  }
  if (scope === "kds") {
    return [`branch:${branchId}:kds`];
  }
  return [`branch:${branchId}`];
}

type OptionalRedisClient = {
  connect: () => Promise<void>;
  duplicate: () => OptionalRedisClient;
  on?: (event: string, listener: (err: unknown) => void) => void;
};

async function attachOptionalRedisAdapter(io: Server): Promise<void> {
  const redisUrl = process.env["REDIS_URL"]?.trim();
  if (!redisUrl) return;

  try {
    // Indirect package specifiers avoid static tsc/bundler failures when optional Redis packages are uninstalled.
    const redisAdapterPkg = ["@socket.io", "redis-adapter"].join("/");
    const redisPkg = ["red", "is"].join("");

    const [adapterMod, redisMod] = (await Promise.all([
      import(/* webpackIgnore: true */ redisAdapterPkg),
      import(/* webpackIgnore: true */ redisPkg),
    ])) as [
      { createAdapter?: (pub: unknown, sub: unknown) => Parameters<Server["adapter"]>[0] },
      { createClient?: (opts: { url: string }) => OptionalRedisClient },
    ];

    if (typeof adapterMod.createAdapter !== "function" || typeof redisMod.createClient !== "function") {
      console.warn(
        "[realtime] REDIS_URL is configured, but @socket.io/redis-adapter or redis exports are unavailable; staying on in-memory adapter.",
      );
      return;
    }

    const pubClient = redisMod.createClient({ url: redisUrl });
    const subClient = pubClient.duplicate();
    pubClient.on?.("error", (err) => console.error("[realtime] Redis pubClient error:", err));
    subClient.on?.("error", (err) => console.error("[realtime] Redis subClient error:", err));

    await Promise.all([pubClient.connect(), subClient.connect()]);
    io.adapter(adapterMod.createAdapter(pubClient, subClient));
    console.info("[realtime] Attached @socket.io/redis-adapter for horizontal scaling.");
  } catch (error) {
    console.warn(
      "[realtime] REDIS_URL is configured, but optional @socket.io/redis-adapter could not be attached (using in-memory adapter):",
      error instanceof Error ? error.message : String(error),
    );
  }
}

