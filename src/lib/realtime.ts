import type { Server as HTTPServer } from "node:http";
import type { Socket } from "socket.io";
import { Server } from "socket.io";
import { Role } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getAuthCookieName, type SessionChannel } from "@/lib/auth/jwt";
import { verifyQrSession } from "@/lib/auth/qr-token";
import { requireAuth } from "@/lib/auth/session";
import { verifyPaymentViewToken } from "@/lib/payments/vietqr";
import {
  getBranchDisplaySnapshot,
  setBranchDisplaySnapshot,
  verifyDisplayToken,
  type DisplayStatePayload,
} from "@/lib/pos/display-token";

const MAX_ROOMS_PER_SOCKET = 20;
const DEV_LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export const JOIN_RATE_LIMIT_MAX = 25;
export const JOIN_RATE_LIMIT_WINDOW_MS = 10_000;

export type BranchJoinScope = "all" | "pos" | "kds" | "display";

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

type SocketDisplayAuth = {
  kind: "display";
  branchId: string;
};

type SocketAuth = SocketUserAuth | SocketQrAuth | SocketPaymentAuth | SocketDisplayAuth;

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
      candidate.scope === "kds" ||
      candidate.scope === "display"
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
    if (scope === "pos" || scope === "display") {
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
  if (scope === "display") {
    return [`branch:${branchId}:display`];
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

export function getIO() {
  return globalForRealtime.io;
}

export function emitBranchEvent(branchId: string, event: string, payload: unknown) {
  if (!isValidRoomId(branchId)) return;
  const trimmed = branchId.trim();
  const rooms = KDS_FORWARDED_BRANCH_EVENTS.has(event)
    ? [`branch:${trimmed}`, `branch:${trimmed}:pos`, `branch:${trimmed}:kds`]
    : [`branch:${trimmed}`, `branch:${trimmed}:pos`];
  getIO()?.to(dedupeRooms(rooms)).emit(event, payload);
}

export function emitPosEvent(branchId: string, event: string, payload: unknown) {
  if (!isValidRoomId(branchId)) return;
  const trimmed = branchId.trim();
  const rooms = dedupeRooms([`branch:${trimmed}:pos`, `branch:${trimmed}`]);
  getIO()?.to(rooms).emit(event, payload);
}

export function emitKdsEvent(branchId: string, event: string, payload: unknown) {
  if (!isValidRoomId(branchId)) return;
  const trimmed = branchId.trim();
  const rooms = dedupeRooms([`branch:${trimmed}:kds`, `branch:${trimmed}`]);
  getIO()?.to(rooms).emit(event, payload);
}

export function emitDisplayState(branchId: string, payload: DisplayStatePayload): DisplayStatePayload | null {
  if (!isValidRoomId(branchId)) return null;
  const trimmed = branchId.trim();
  const stored = setBranchDisplaySnapshot(trimmed, payload);
  getIO()?.to(`branch:${trimmed}:display`).emit("display:state", stored);
  return stored;
}

export function emitTableEvent(tableId: string, event: string, payload: unknown) {
  if (!isValidRoomId(tableId)) return;
  getIO()?.to(`table:${tableId.trim()}`).emit(event, payload);
}

export function emitOrderEvent(orderId: string, event: string, payload: unknown) {
  if (!isValidRoomId(orderId)) return;
  getIO()?.to(`order:${orderId.trim()}`).emit(event, payload);
}

export function emitOrderBroadcast(params: OrderBroadcastParams) {
  const rooms = buildOrderBroadcastRooms(params);
  if (rooms.length === 0) return;
  getIO()?.to(rooms).emit(params.event, params.payload);
}

export async function disconnectTableQrSockets(tableId: string): Promise<number> {
  if (!isValidRoomId(tableId)) return 0;
  const io = getIO();
  if (!io) return 0;

  const targetTableId = tableId.trim();
  const seenSocketIds = new Set<string>();
  let disconnected = 0;

  // Disconnect matching local QR sockets immediately on the current tick
  for (const socket of io.sockets.sockets.values()) {
    const auth = (socket.data as { auth?: SocketAuth }).auth;
    if (auth?.kind === "qr" && auth.tableId === targetTableId) {
      seenSocketIds.add(socket.id);
      socket.disconnect(true);
      disconnected += 1;
    }
  }

  // Sweep any remote cluster sockets when a multi-node adapter is attached
  try {
    const remoteSockets = await io.fetchSockets();
    for (const remote of remoteSockets) {
      if (seenSocketIds.has(remote.id)) continue;
      const auth = (remote.data as { auth?: SocketAuth }).auth;
      if (auth?.kind === "qr" && auth.tableId === targetTableId) {
        remote.disconnect(true);
        disconnected += 1;
      }
    }
  } catch (error) {
    console.error("[realtime] disconnectTableQrSockets remote sweep failed:", error);
  }

  return disconnected;
}

export function initIO(httpServer: HTTPServer) {
  if (globalForRealtime.io) return globalForRealtime.io;

  const io = new Server(httpServer, {
    path: "/api/socketio",
    addTrailingSlash: false,
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      if (isOriginAllowed(origin)) {
        callback(null, true);
      } else {
        callback("Origin not allowed", false);
      }
    },
    connectionStateRecovery: {
      maxDisconnectionDuration: 2 * 60 * 1000,
      skipMiddlewares: false,
    },
    cors: {
      origin: (origin, callback) => {
        if (isOriginAllowed(origin)) {
          callback(null, true);
        } else {
          callback(new Error("Origin not allowed"));
        }
      },
      methods: ["GET", "POST"],
      credentials: true,
    },
  });

  void attachOptionalRedisAdapter(io);

  io.use(async (socket, next) => {
    try {
      // Priority 1: Staff session cookie validated against DB Session + User.isActive
      const cookies = parseCookieHeader(socket.handshake.headers.cookie);
      const sessionToken = cookies[getAuthCookieName()];
      if (sessionToken) {
        try {
          const auth = await requireAuth(sessionToken);
          (socket.data as { auth?: SocketAuth }).auth = {
            kind: "user",
            userId: auth.userId,
            role: auth.role,
            branchId: auth.branchId,
            channel: auth.channel,
          };
          return next();
        } catch {
          // Fall through to QR / payment token auth if staff cookie is invalid or expired
        }
      }

      // Priority 2: QR guest session token verified cryptographically + against DB Table.qrVersion
      const rawQrToken = socket.handshake.auth?.qrToken;
      if (typeof rawQrToken === "string" && rawQrToken.trim().length > 0) {
        const qrPayload = verifyQrSession(rawQrToken.trim());
        if (!qrPayload) {
          return next(new Error("Unauthorized"));
        }

        const table = await prisma.table.findUnique({
          where: { id: qrPayload.tableId },
          select: { qrVersion: true, branchId: true, qrToken: true },
        });

        if (
          !table ||
          table.branchId !== qrPayload.branchId ||
          table.qrToken !== qrPayload.qrToken
        ) {
          return next(new Error("Unauthorized"));
        }

        if (qrPayload.qrVersion !== undefined && table.qrVersion !== qrPayload.qrVersion) {
          return next(new Error("Unauthorized"));
        }

        (socket.data as { auth?: SocketAuth }).auth = {
          kind: "qr",
          tableId: qrPayload.tableId,
          branchId: table.branchId,
          qrToken: qrPayload.qrToken,
          qrVersion: table.qrVersion,
        };
        return next();
      }

      // Priority 3: Payment-scoped view token authorizing /pay to subscribe to order:${payment.orderId}
      const rawPaymentToken = socket.handshake.auth?.paymentToken;
      const rawPaymentId = socket.handshake.auth?.paymentId;
      if (
        typeof rawPaymentToken === "string" &&
        rawPaymentToken.trim().length > 0 &&
        typeof rawPaymentId === "string" &&
        rawPaymentId.trim().length > 0
      ) {
        const paymentToken = rawPaymentToken.trim();
        const paymentId = rawPaymentId.trim();
        if (!verifyPaymentViewToken(paymentToken, paymentId)) {
          return next(new Error("Unauthorized"));
        }

        const payment = await prisma.payment.findUnique({
          where: { id: paymentId },
          select: {
            id: true,
            orderId: true,
            order: {
              select: {
                branchId: true,
              },
            },
          },
        });

        if (!payment || !payment.order) {
          return next(new Error("Unauthorized"));
        }

        (socket.data as { auth?: SocketAuth }).auth = {
          kind: "payment",
          paymentId: payment.id,
          orderId: payment.orderId,
          branchId: payment.order.branchId,
        };
        return next();
      }

      // Priority 4: Branch-scoped Customer Facing Display token (/display?token=...)
      const rawDisplayToken = socket.handshake.auth?.displayToken;
      if (typeof rawDisplayToken === "string" && rawDisplayToken.trim().length > 0) {
        const displayPayload = verifyDisplayToken(rawDisplayToken.trim());
        if (!displayPayload) {
          return next(new Error("Unauthorized"));
        }
        const branchExists = await prisma.branch.findUnique({
          where: { id: displayPayload.branchId },
          select: { id: true, isActive: true },
        });
        if (!branchExists || !branchExists.isActive) {
          return next(new Error("Unauthorized"));
        }
        (socket.data as { auth?: SocketAuth }).auth = {
          kind: "display",
          branchId: branchExists.id,
        };
        return next();
      }

      return next(new Error("Unauthorized"));
    } catch {
      return next(new Error("Unauthorized"));
    }
  });

  io.on("connection", (socket: Socket) => {
    const auth = (socket.data as { auth?: SocketAuth }).auth;
    if (!auth) {
      socket.disconnect(true);
      return;
    }

    const joinRateLimiter = createJoinRateLimiter();

    socket.on("join:branch", (rawPayload: unknown) => {
      if (!joinRateLimiter.consume()) return;

      const parsed = parseJoinBranchPayload(rawPayload);
      if (!parsed) return;

      if (auth.kind === "display") {
        if (parsed.scope !== "display" || parsed.branchId !== auth.branchId) return;
        const room = `branch:${auth.branchId}:display`;
        if (!hasRoomCapacity(socket, room)) return;
        void socket.join(room);
        const latest = getBranchDisplaySnapshot(auth.branchId);
        if (latest) {
          socket.emit("display:state", latest);
        }
        return;
      }

      if (auth.kind !== "user") return;
      if (!canUserAccessBranch(auth, parsed.branchId)) return;

      const rooms = resolveBranchJoinRooms(auth.role, parsed.branchId, parsed.scope);
      if (!rooms) return;

      for (const room of rooms) {
        if (!hasRoomCapacity(socket, room)) continue;
        void socket.join(room);
      }

      if (parsed.scope === "display") {
        const latest = getBranchDisplaySnapshot(parsed.branchId);
        if (latest) {
          socket.emit("display:state", latest);
        }
      }
    });

    socket.on("join:table", async (rawTableId: unknown) => {
      if (!joinRateLimiter.consume()) return;
      if (!isValidRoomId(rawTableId)) return;
      if (auth.kind === "payment" || auth.kind === "display") return;

      const tableId = rawTableId.trim();
      const room = `table:${tableId}`;
      if (!hasRoomCapacity(socket, room)) return;

      try {
        if (auth.kind === "qr") {
          if (auth.tableId !== tableId) return;
          void socket.join(room);
          return;
        }

        const table = await prisma.table.findUnique({
          where: { id: tableId },
          select: { branchId: true },
        });
        if (!table) return;
        if (!canUserAccessBranch(auth, table.branchId)) return;
        void socket.join(room);
      } catch (error) {
        console.error("[realtime] join:table failed:", error);
      }
    });

    socket.on("join:order", async (rawOrderId: unknown) => {
      if (!joinRateLimiter.consume()) return;
      if (!isValidRoomId(rawOrderId)) return;
      if (auth.kind === "display") return;

      const orderId = rawOrderId.trim();
      const room = `order:${orderId}`;
      if (!hasRoomCapacity(socket, room)) return;

      try {
        if (auth.kind === "payment") {
          if (orderId !== auth.orderId) return;
          void socket.join(room);
          return;
        }

        const order = await prisma.order.findUnique({
          where: { id: orderId },
          select: { branchId: true, tableId: true },
        });
        if (!order) return;

        if (auth.kind === "qr") {
          if (order.branchId !== auth.branchId || order.tableId !== auth.tableId) return;
          void socket.join(room);
          return;
        }

        if (!canUserAccessBranch(auth, order.branchId)) return;
        void socket.join(room);
      } catch (error) {
        console.error("[realtime] join:order failed:", error);
      }
    });
  });

  globalForRealtime.io = io;
  return io;
}
