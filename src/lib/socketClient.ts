import { io, type Socket } from "socket.io-client";

export type SocketConnectOptions = {
  qrToken?: string;
  paymentToken?: string;
  paymentId?: string;
};

type BranchScope = "all" | "pos" | "kds";

type NormalizedAuthOptions = {
  qrToken?: string;
  paymentToken?: string;
  paymentId?: string;
};

let socket: Socket | null = null;
let currentAuthFingerprint: string | undefined;
let pendingSocketPromise: Promise<Socket> | null = null;
let pendingAuthFingerprint: string | undefined;
let pendingConnectionEpoch = 0;
let connectionEpoch = 0;

const joinedBranches = new Map<string, BranchScope>();
const joinedTables = new Set<string>();
const joinedOrders = new Set<string>();

function normalizeAuthOptions(
  tokenOrOpts?: string | SocketConnectOptions,
): NormalizedAuthOptions {
  if (typeof tokenOrOpts === "string") {
    const trimmed = tokenOrOpts.trim();
    return trimmed ? { qrToken: trimmed } : {};
  }
  if (tokenOrOpts && typeof tokenOrOpts === "object") {
    const qrToken = tokenOrOpts.qrToken?.trim() || undefined;
    const paymentToken = tokenOrOpts.paymentToken?.trim() || undefined;
    const paymentId = tokenOrOpts.paymentId?.trim() || undefined;
    return {
      ...(qrToken ? { qrToken } : {}),
      ...(paymentToken ? { paymentToken } : {}),
      ...(paymentId ? { paymentId } : {}),
    };
  }
  return {};
}

function computeAuthFingerprint(opts: NormalizedAuthOptions): string {
  return `${opts.qrToken ?? ""}|${opts.paymentId ?? ""}|${opts.paymentToken ?? ""}`;
}

function buildSocketAuthPayload(
  opts: NormalizedAuthOptions,
): Record<string, string> | undefined {
  const payload: Record<string, string> = {};
  if (opts.qrToken) payload.qrToken = opts.qrToken;
  if (opts.paymentToken) payload.paymentToken = opts.paymentToken;
  if (opts.paymentId) payload.paymentId = opts.paymentId;
  return Object.keys(payload).length > 0 ? payload : undefined;
}

function clearTrackedRooms(): void {
  joinedBranches.clear();
  joinedTables.clear();
  joinedOrders.clear();
}

function replayTrackedJoins(target: Socket): void {
  for (const [branchId, scope] of joinedBranches.entries()) {
    target.emit("join:branch", { branchId, scope });
  }
  for (const tableId of joinedTables.values()) {
    target.emit("join:table", tableId);
  }
  for (const orderId of joinedOrders.values()) {
    target.emit("join:order", orderId);
  }
}

export async function getSocket(
  tokenOrOpts?: string | SocketConnectOptions,
): Promise<Socket> {
  const normalized = normalizeAuthOptions(tokenOrOpts);
  const nextFingerprint = computeAuthFingerprint(normalized);

  if (socket && currentAuthFingerprint === nextFingerprint) {
    return socket;
  }

  if (pendingSocketPromise && pendingAuthFingerprint === nextFingerprint) {
    return pendingSocketPromise;
  }

  const myEpoch = ++connectionEpoch;

  if (socket) {
    socket.disconnect();
    socket = null;
    currentAuthFingerprint = undefined;
    clearTrackedRooms();
  }

  pendingAuthFingerprint = nextFingerprint;
  pendingConnectionEpoch = myEpoch;

  const connectPromise = (async (): Promise<Socket> => {
    // Ensure idempotent fallback server initializes IO when running via standard `next start`/`next dev`.
    try {
      await fetch("/api/socket", { credentials: "include" });
    } catch {
      // Allow Socket.IO reconnection loop to recover if temporarily offline or using eager server.ts.
    }

    if (myEpoch !== connectionEpoch) {
      if (pendingSocketPromise && pendingConnectionEpoch !== myEpoch) {
        return pendingSocketPromise;
      }
      if (socket) {
        return socket;
      }
      // Teardown/reset occurred mid-flight; return an idle socket without opening a leaked connection.
      return io({
        path: "/api/socketio",
        addTrailingSlash: false,
        withCredentials: true,
        autoConnect: false,
      });
    }

    const authPayload = buildSocketAuthPayload(normalized);
    const nextSocket = io({
      path: "/api/socketio",
      addTrailingSlash: false,
      withCredentials: true,
      auth: authPayload,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
    });

    nextSocket.on("connect", () => {
      if (socket === nextSocket) {
        replayTrackedJoins(nextSocket);
      }
    });

    nextSocket.on("connect_error", (err) => {
      if (err?.message === "Unauthorized") {
        nextSocket.disconnect();
        if (socket === nextSocket) {
          socket = null;
          currentAuthFingerprint = undefined;
        }
      }
    });

    socket = nextSocket;
    currentAuthFingerprint = nextFingerprint;
    if (pendingConnectionEpoch === myEpoch) {
      pendingSocketPromise = null;
      pendingAuthFingerprint = undefined;
      pendingConnectionEpoch = 0;
    }

    return nextSocket;
  })();

  pendingSocketPromise = connectPromise;
  return connectPromise;
}

export async function joinBranch(
  branchId: string,
  scope?: "all" | "pos" | "kds",
): Promise<Socket> {
  const expectedFingerprint = computeAuthFingerprint({});
  const s = await getSocket();
  const trimmed = branchId.trim();
  if (!trimmed || s !== socket || currentAuthFingerprint !== expectedFingerprint) {
    return s;
  }

  const effectiveScope: BranchScope = scope ?? "all";
  joinedBranches.set(trimmed, effectiveScope);
  if (s.connected) {
    s.emit("join:branch", { branchId: trimmed, scope: effectiveScope });
  }
  return s;
}

export async function joinTable(
  tableId: string,
  qrToken?: string,
): Promise<Socket> {
  const expectedFingerprint = computeAuthFingerprint(normalizeAuthOptions(qrToken));
  const s = await getSocket(qrToken);
  const trimmed = tableId.trim();
  if (!trimmed || s !== socket || currentAuthFingerprint !== expectedFingerprint) {
    return s;
  }

  joinedTables.add(trimmed);
  if (s.connected) {
    s.emit("join:table", trimmed);
  }
  return s;
}

export async function joinOrder(
  orderId: string,
  tokenOrOpts?: string | SocketConnectOptions,
): Promise<Socket> {
  const expectedFingerprint = computeAuthFingerprint(normalizeAuthOptions(tokenOrOpts));
  const s = await getSocket(tokenOrOpts);
  const trimmed = orderId.trim();
  if (!trimmed || s !== socket || currentAuthFingerprint !== expectedFingerprint) {
    return s;
  }

  joinedOrders.add(trimmed);
  if (s.connected) {
    s.emit("join:order", trimmed);
  }
  return s;
}

export function disconnectSocket(): void {
  connectionEpoch += 1;
  pendingSocketPromise = null;
  pendingAuthFingerprint = undefined;
  pendingConnectionEpoch = 0;
  if (socket) {
    socket.disconnect();
    socket = null;
  }
  currentAuthFingerprint = undefined;
}

export function resetSocketForSession(): void {
  clearTrackedRooms();
  disconnectSocket();
}

export function subscribeBfcacheResync(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const handlePageShow = (event: PageTransitionEvent) => {
    if (event.persisted) {
      if (socket && !socket.connected) {
        socket.connect();
      }
      callback();
    }
  };

  const handleOnline = () => {
    if (socket && !socket.connected) {
      socket.connect();
    }
    callback();
  };

  window.addEventListener("pageshow", handlePageShow);
  window.addEventListener("online", handleOnline);

  return () => {
    window.removeEventListener("pageshow", handlePageShow);
    window.removeEventListener("online", handleOnline);
  };
}
