"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { Socket } from "socket.io-client";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChefHat,
  Clock3,
  Flame,
  History,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  PauseCircle,
  RefreshCw,
  RotateCcw,
  Search,
  Snowflake,
  Store,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  Wine,
  X,
} from "lucide-react";
import {
  getSocket,
  joinBranch,
  resetSocketForSession,
  subscribeBfcacheResync,
} from "@/lib/socketClient";

type Station = "HOT" | "COLD" | "BAR";
type ItemStatus = "PENDING" | "PREPARING" | "READY" | "SERVED" | "CANCELLED";
type OrderStatus = "PENDING" | "PREPARING" | "SERVED" | "COMPLETED" | "CANCELLED";
type HoldState = "NONE" | "HELD" | "FIRED";
type ViewMode = "EXPO" | "BATCH";
type SlaTier = "OK" | "WARN" | "OVERDUE";

type KdsProduct = {
  id: string;
  name: string;
  kitchenStation?: Station;
  station?: Station;
};

type KdsItemModifier = {
  id: string;
  modifierOptionId?: string | null;
  nameSnapshot: string;
  extraPriceSnapshot?: number;
};

type KdsOrderItem = {
  id: string;
  orderId?: string;
  variantId?: string;
  quantity: number;
  status: ItemStatus;
  note: string | null;
  createdAt?: string;
  course?: number;
  holdState?: HoldState;
  firedAt?: string | null;
  seatLabel?: string | null;
  itemModifiers?: KdsItemModifier[];
  modifiers?: unknown;
  variant?: {
    id: string;
    name?: string | null;
    sku?: string;
    product?: KdsProduct;
  };
  product?: KdsProduct;
};

type KdsOrder = {
  id: string;
  branchId?: string;
  channel?: "DINE_IN" | "TAKE_AWAY" | "DELIVERY";
  status: OrderStatus;
  guestCount?: number;
  note?: string | null;
  version?: number;
  qrApprovedAt?: string | null;
  createdAt: string;
  updatedAt?: string;
  table?: { id: string; name: string; group?: string } | null;
  items: KdsOrderItem[];
};

type KdsUser = {
  id: string;
  name: string;
  role: string;
  branchId: string | null;
  permissions: string[];
};

type BranchOption = {
  id: string;
  name: string;
};

type VoidSlipAlert = {
  id: string;
  orderId: string;
  itemId: string;
  tableName: string | null;
  itemName: string;
  quantity: number;
  reasonLabel: string;
  voidedAt: string;
};

type MenuAvailabilityEvent = {
  targetType: "VARIANT" | "MODIFIER_OPTION";
  targetId: string;
  isAvailable: boolean;
  branchId?: string | null;
};

type MenuProduct86 = {
  id: string;
  name: string;
  category: string;
  kitchenStation?: Station;
  station?: Station;
  variants: Array<{
    id: string;
    name: string | null;
    sku: string;
    isAvailable?: boolean;
  }>;
  modifierGroups?: Array<{
    id: string;
    name: string;
    options: Array<{
      id: string;
      name: string;
      isAvailable?: boolean;
    }>;
  }>;
};

type EnrichedItem = {
  order: KdsOrder;
  item: KdsOrderItem;
  productName: string;
  variantName: string | null;
  variantId: string;
  station: Station;
  modifierTags: string[];
  canonicalModifiersKey: string;
  normalizedNote: string;
  batchKey: string;
  waitMinutes: number;
  createdMs: number;
  slaTier: SlaTier;
  isHeld: boolean;
};

type BatchGroup = {
  batchKey: string;
  productName: string;
  variantName: string | null;
  station: Station;
  modifierTags: string[];
  displayNote: string | null;
  totalQuantity: number;
  entries: EnrichedItem[];
  cookableEntries: EnrichedItem[];
  readyEntries: EnrichedItem[];
  oldestWaitMinutes: number;
  oldestCreatedMs: number;
  slaTier: SlaTier;
};

const STATIONS: Array<{
  key: Station;
  label: string;
  shortLabel: string;
  icon: typeof Flame;
  accent: string;
  badgeBg: string;
}> = [
  {
    key: "HOT",
    label: "Bếp Nóng (HOT)",
    shortLabel: "HOT",
    icon: Flame,
    accent: "text-orange-600",
    badgeBg: "bg-orange-100 text-orange-800 border border-orange-200",
  },
  {
    key: "COLD",
    label: "Bếp Lạnh (COLD)",
    shortLabel: "COLD",
    icon: Snowflake,
    accent: "text-sky-600",
    badgeBg: "bg-sky-100 text-sky-800 border border-sky-200",
  },
  {
    key: "BAR",
    label: "Quầy Bar (BAR)",
    shortLabel: "BAR",
    icon: Wine,
    accent: "text-purple-600",
    badgeBg: "bg-purple-100 text-purple-800 border border-purple-200",
  },
];

const ITEM_STATUS_LABELS: Record<ItemStatus, string> = {
  PENDING: "Chờ chế biến",
  PREPARING: "Đang chế biến",
  READY: "Sẵn sàng ra món",
  SERVED: "Đã ra món",
  CANCELLED: "Đã hủy",
};

const SOUND_STORAGE_KEY = "krinnt_kds_sound_enabled";
const FLASH_DURATION_MS = 6_000;

function getItemProduct(item: KdsOrderItem): {
  name: string;
  station: Station;
  variantName: string | null;
  variantId: string;
} {
  const product = item.variant?.product ?? item.product;
  const station = product?.kitchenStation ?? product?.station ?? "HOT";
  return {
    name: product?.name ?? "Món chưa rõ tên",
    station,
    variantName: item.variant?.name ?? null,
    variantId: item.variantId ?? item.variant?.id ?? "unknown",
  };
}

function getOrderLocation(order: KdsOrder): string {
  if (order.table?.name) return order.table.name;
  if (order.channel === "TAKE_AWAY") return "Mang đi";
  if (order.channel === "DELIVERY") return "Giao hàng";
  return "Tại quầy";
}

function isOrderActiveForKds(order: KdsOrder): boolean {
  if (order.status === "COMPLETED" || order.status === "CANCELLED") return false;
  // Unapproved QR orders (qrApprovedAt === null) stay hidden from KDS until POS staff approves
  if (order.qrApprovedAt === null) return false;
  return true;
}

function hasFullOrderShape(payload: unknown): payload is KdsOrder {
  if (!payload || typeof payload !== "object") return false;
  const rec = payload as Record<string, unknown>;
  return typeof rec.id === "string" && rec.id.length > 0 && Array.isArray(rec.items);
}

function extractModifierTags(item: KdsOrderItem): string[] {
  if (Array.isArray(item.itemModifiers) && item.itemModifiers.length > 0) {
    return item.itemModifiers
      .map((m) => m.nameSnapshot?.trim())
      .filter((v): v is string => Boolean(v));
  }
  if (item.modifiers && typeof item.modifiers === "object" && !Array.isArray(item.modifiers)) {
    const labels = (item.modifiers as { labels?: unknown }).labels;
    if (Array.isArray(labels)) {
      return labels
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim());
    }
  }
  return [];
}

function buildCanonicalModifiersKey(item: KdsOrderItem): string {
  if (Array.isArray(item.itemModifiers) && item.itemModifiers.length > 0) {
    return item.itemModifiers
      .map((m) => `${m.modifierOptionId ?? ""}::${m.nameSnapshot.trim().toLowerCase()}`)
      .sort()
      .join("|");
  }
  if (item.modifiers && typeof item.modifiers === "object" && !Array.isArray(item.modifiers)) {
    const selected = (item.modifiers as { selected?: unknown }).selected;
    if (Array.isArray(selected) && selected.length > 0) {
      return selected
        .map((entry) => {
          if (typeof entry === "string") return `${entry}:1`;
          if (entry && typeof entry === "object" && "modifierOptionId" in entry) {
            const id = String((entry as { modifierOptionId?: unknown }).modifierOptionId ?? "");
            const qty = Number((entry as { qty?: unknown }).qty ?? 1);
            return `${id}:${Number.isFinite(qty) ? qty : 1}`;
          }
          return "";
        })
        .filter(Boolean)
        .sort()
        .join("|");
    }
    const labels = (item.modifiers as { labels?: unknown }).labels;
    if (Array.isArray(labels) && labels.length > 0) {
      return labels
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim().toLowerCase())
        .sort()
        .join("|");
    }
  }
  return "";
}

function normalizeNoteForBatch(note: string | null | undefined): string {
  return (note ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function computeCreatedMs(itemCreatedAt: string | undefined, orderCreatedAt: string): number {
  const itemMs = itemCreatedAt ? new Date(itemCreatedAt).getTime() : Number.NaN;
  if (Number.isFinite(itemMs)) return itemMs;
  const orderMs = new Date(orderCreatedAt).getTime();
  return Number.isFinite(orderMs) ? orderMs : 0;
}

function computeWaitMinutes(createdMs: number, nowMs: number | null): number {
  if (nowMs === null || !Number.isFinite(createdMs) || createdMs <= 0) return 0;
  return Math.max(0, Math.floor((nowMs - createdMs) / 60_000));
}

function getSlaTier(waitMinutes: number): SlaTier {
  if (waitMinutes > 20) return "OVERDUE";
  if (waitMinutes >= 10) return "WARN";
  return "OK";
}

function getSlaBadgeClasses(tier: SlaTier): string {
  if (tier === "OVERDUE") return "bg-rose-600 text-white shadow-xs";
  if (tier === "WARN") return "bg-amber-400 text-slate-950";
  return "bg-emerald-100 text-emerald-800 border border-emerald-200";
}

function getSlaCardBorderClasses(tier: SlaTier): string {
  if (tier === "OVERDUE") return "border-rose-400 bg-rose-50/40";
  if (tier === "WARN") return "border-amber-300 bg-amber-50/30";
  return "border-slate-200 bg-white";
}

function normalizeSearchText(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .trim();
}

function getStationBadgeClass(station: Station): string {
  return STATIONS.find((s) => s.key === station)?.badgeBg ?? "bg-slate-100 text-slate-700";
}

function playKitchenBell(
  kind: "NEW_TICKET" | "VOID",
  audioCtxRef: { current: AudioContext | null },
) {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
      audioCtxRef.current = new AudioCtx();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === "suspended") {
      void ctx.resume();
    }

    const now = ctx.currentTime;
    const tones =
      kind === "NEW_TICKET"
        ? [
            { freq: 880, start: 0, dur: 0.16, gain: 0.18 },
            { freq: 1174.66, start: 0.14, dur: 0.28, gain: 0.2 },
          ]
        : [
            { freq: 523.25, start: 0, dur: 0.14, gain: 0.2 },
            { freq: 392.0, start: 0.14, dur: 0.22, gain: 0.2 },
            { freq: 329.63, start: 0.34, dur: 0.28, gain: 0.18 },
          ];

    for (const tone of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = kind === "NEW_TICKET" ? "triangle" : "sawtooth";
      osc.frequency.setValueAtTime(tone.freq, now + tone.start);

      gain.gain.setValueAtTime(0.0001, now + tone.start);
      gain.gain.exponentialRampToValueAtTime(tone.gain, now + tone.start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.start + tone.dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + tone.start);
      osc.stop(now + tone.start + tone.dur + 0.02);
    }
  } catch {
    // Ignore autoplay restrictions before user gesture
  }
}

export default function KdsPage() {
  const [orders, setOrders] = useState<KdsOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unauthorized, setUnauthorized] = useState(false);

  const [user, setUser] = useState<KdsUser | null>(null);
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [branchId, setBranchId] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<ViewMode>("EXPO");
  const [stationFilter, setStationFilter] = useState<"ALL" | Station>("ALL");
  const [slaFilter, setSlaFilter] = useState<"ALL" | "WARN" | "OVERDUE">("ALL");

  const [soundEnabled, setSoundEnabled] = useState(true);
  const [socketConnected, setSocketConnected] = useState(false);

  const [updatingIds, setUpdatingIds] = useState<Record<string, boolean>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number | null>(null);

  const [voidAlerts, setVoidAlerts] = useState<VoidSlipAlert[]>([]);
  const [flashingOrderIds, setFlashingOrderIds] = useState<Record<string, boolean>>({});
  const [flashingItemIds, setFlashingItemIds] = useState<Record<string, boolean>>({});

  // Recall drawer
  const [recallOpen, setRecallOpen] = useState(false);

  // 86'ing drawer
  const [drawer86Open, setDrawer86Open] = useState(false);
  const [menuProducts, setMenuProducts] = useState<MenuProduct86[]>([]);
  const [loadingMenu86, setLoadingMenu86] = useState(false);
  const [search86, setSearch86] = useState("");
  const [toggling86Ids, setToggling86Ids] = useState<Record<string, boolean>>({});

  // Refs for clean async & realtime coordination
  const audioCtxRef = useRef<AudioContext | null>(null);
  const soundEnabledRef = useRef(true);
  const branchIdRef = useRef<string | null>(null);
  const mutationQueueRef = useRef<Promise<void>>(Promise.resolve());
  const flashTimersRef = useRef<Map<string, number>>(new Map());
  const refreshDebounceRef = useRef<number | null>(null);
  const ordersSnapshotRef = useRef<
    Map<string, { itemIds: Set<string>; heldItemIds: Set<string>; version: number }>
  >(new Map());

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    branchIdRef.current = branchId;
  }, [branchId]);

  useEffect(() => {
    const map = new Map<
      string,
      { itemIds: Set<string>; heldItemIds: Set<string>; version: number }
    >();
    for (const o of orders) {
      const heldIds = new Set<string>();
      for (const it of o.items ?? []) {
        if (it.holdState === "HELD") {
          heldIds.add(it.id);
        }
      }
      map.set(o.id, {
        itemIds: new Set((o.items ?? []).map((i) => i.id)),
        heldItemIds: heldIds,
        version: typeof o.version === "number" ? o.version : 0,
      });
    }
    ordersSnapshotRef.current = map;
  }, [orders]);

  // Restore saved sound preference without synchronous setState in effect body
  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        const stored = window.localStorage.getItem(SOUND_STORAGE_KEY);
        if (stored === "false") {
          setSoundEnabled(false);
        }
      } catch {
        // Ignore storage errors
      }
      setNowMs(Date.now());
    }, 0);

    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);

    const flashTimers = flashTimersRef.current;

    return () => {
      window.clearTimeout(id);
      window.clearInterval(timer);
      if (refreshDebounceRef.current !== null) {
        window.clearTimeout(refreshDebounceRef.current);
      }
      for (const t of flashTimers.values()) {
        window.clearTimeout(t);
      }
      flashTimers.clear();
    };
  }, []);

  // Close drawers on Escape key
  useEffect(() => {
    if (!recallOpen && !drawer86Open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setRecallOpen(false);
        setDrawer86Open(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [recallOpen, drawer86Open]);

  const triggerFlash = useCallback((orderId: string, itemIds: string[] = []) => {
    setFlashingOrderIds((prev) => ({ ...prev, [orderId]: true }));
    const existingOrderTimer = flashTimersRef.current.get(`order:${orderId}`);
    if (existingOrderTimer !== undefined) {
      window.clearTimeout(existingOrderTimer);
    }
    const orderTimer = window.setTimeout(() => {
      setFlashingOrderIds((prev) => {
        if (!prev[orderId]) return prev;
        const next = { ...prev };
        delete next[orderId];
        return next;
      });
      flashTimersRef.current.delete(`order:${orderId}`);
    }, FLASH_DURATION_MS);
    flashTimersRef.current.set(`order:${orderId}`, orderTimer);

    if (itemIds.length > 0) {
      setFlashingItemIds((prev) => {
        const next = { ...prev };
        for (const itemId of itemIds) {
          next[itemId] = true;
        }
        return next;
      });

      for (const itemId of itemIds) {
        const key = `item:${itemId}`;
        const existingTimer = flashTimersRef.current.get(key);
        if (existingTimer !== undefined) {
          window.clearTimeout(existingTimer);
        }
        const itemTimer = window.setTimeout(() => {
          setFlashingItemIds((prev) => {
            if (!prev[itemId]) return prev;
            const next = { ...prev };
            delete next[itemId];
            return next;
          });
          flashTimersRef.current.delete(key);
        }, FLASH_DURATION_MS);
        flashTimersRef.current.set(key, itemTimer);
      }
    }
  }, []);

  const fetchOrdersForBranch = useCallback(async (targetBranchId: string | null) => {
    const params = new URLSearchParams();
    params.set("approvedOnly", "true");
    params.set("limit", "100");
    if (targetBranchId) {
      params.set("branchId", targetBranchId);
    }

    const res = await fetch(`/api/orders?${params.toString()}`, {
      credentials: "include",
      cache: "no-store",
    });

    if (res.status === 401 || res.status === 403) {
      return {
        unauthorized: true,
        orders: [] as KdsOrder[],
        error: null as string | null,
      };
    }

    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      return {
        unauthorized: false,
        orders: [] as KdsOrder[],
        error: errBody.error || `Không thể tải danh sách ticket (${res.status}).`,
      };
    }

    const data = (await res.json()) as { orders?: KdsOrder[] };
    const list = Array.isArray(data.orders) ? data.orders : [];
    return {
      unauthorized: false,
      orders: list.filter(isOrderActiveForKds),
      error: null as string | null,
    };
  }, []);

  const fetchFullKdsBootstrap = useCallback(
    async (explicitBranchId?: string | null) => {
      const meRes = await fetch("/api/auth/me", { credentials: "include", cache: "no-store" });
      let currentUser: KdsUser | null = null;
      if (meRes.ok) {
        const me = (await meRes.json()) as { user?: KdsUser | null };
        currentUser = me.user ?? null;
      }

      if (!currentUser) {
        return {
          user: null as KdsUser | null,
          branches: [] as BranchOption[],
          branchId: null as string | null,
          unauthorized: true,
          orders: [] as KdsOrder[],
          error: null as string | null,
        };
      }

      let branchList: BranchOption[] = [];
      if (currentUser.role === "ADMIN") {
        const brRes = await fetch("/api/branches", { credentials: "include", cache: "no-store" });
        if (brRes.ok) {
          const brData = (await brRes.json()) as { branches?: BranchOption[] };
          branchList = Array.isArray(brData.branches) ? brData.branches : [];
        }
      }

      const resolvedBranchId =
        currentUser.role === "ADMIN"
          ? explicitBranchId !== undefined
            ? explicitBranchId
            : (currentUser.branchId ?? branchList[0]?.id ?? null)
          : (currentUser.branchId ?? null);

      const ordersResult = await fetchOrdersForBranch(resolvedBranchId);

      return {
        user: currentUser,
        branches: branchList,
        branchId: resolvedBranchId,
        unauthorized: ordersResult.unauthorized,
        orders: ordersResult.orders,
        error: ordersResult.error,
      };
    },
    [fetchOrdersForBranch],
  );

  const loadOrders = useCallback(
    async (opts?: { silent?: boolean; targetBranchId?: string | null }) => {
      if (!opts?.silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const effectiveBranchId =
          opts?.targetBranchId !== undefined ? opts.targetBranchId : branchIdRef.current;
        const result = await fetchOrdersForBranch(effectiveBranchId);
        setUnauthorized(result.unauthorized);
        if (!result.unauthorized && !result.error) {
          setOrders(result.orders);
        }
        if (result.error) {
          setError(result.error);
        } else if (!opts?.silent) {
          setError(null);
        }
      } catch (err) {
        if (!opts?.silent) {
          setError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ KDS.");
        }
      } finally {
        if (!opts?.silent) {
          setLoading(false);
        }
      }
    },
    [fetchOrdersForBranch],
  );

  const scheduleQuietRefresh = useCallback(() => {
    if (refreshDebounceRef.current !== null) {
      window.clearTimeout(refreshDebounceRef.current);
    }
    refreshDebounceRef.current = window.setTimeout(() => {
      refreshDebounceRef.current = null;
      void loadOrders({ silent: true });
    }, 220);
  }, [loadOrders]);

  // Initial bootstrap
  useEffect(() => {
    let alive = true;
    async function init() {
      try {
        const result = await fetchFullKdsBootstrap();
        if (!alive) return;
        setUser(result.user);
        setBranches(result.branches);
        setBranchId(result.branchId);
        setUnauthorized(result.unauthorized);
        setOrders(result.orders);
        setError(result.error);
      } catch (err) {
        if (alive) {
          setError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ KDS.");
        }
      } finally {
        if (alive) setLoading(false);
      }
    }
    void init();
    return () => {
      alive = false;
    };
  }, [fetchFullKdsBootstrap]);

  // bfcache resync (pageshow event.persisted)
  useEffect(() => {
    return subscribeBfcacheResync(() => {
      if (!unauthorized) {
        void loadOrders({ silent: true });
      }
    });
  }, [loadOrders, unauthorized]);

  // Realtime Socket.IO connection + reconnect recovery + stub guard
  useEffect(() => {
    if (loading || unauthorized) return;
    let alive = true;
    let activeSocket: Socket | null = null;
    const activeBranchId = branchId;

    const handleOrderUpsert = (incoming: unknown, isCreated: boolean) => {
      if (!alive) return;
      // Stub guard: ignore partial `{ id }` stubs and trigger clean HTTP snapshot reload
      if (!hasFullOrderShape(incoming)) {
        scheduleQuietRefresh();
        return;
      }

      if (activeBranchId && incoming.branchId && incoming.branchId !== activeBranchId) {
        return;
      }

      if (!isOrderActiveForKds(incoming)) {
        setOrders((prev) => prev.filter((o) => o.id !== incoming.id));
        return;
      }

      const prevSnap = ordersSnapshotRef.current.get(incoming.id);
      const addedOrFiredItemIds: string[] = [];
      if (!prevSnap) {
        for (const it of incoming.items) {
          if (it.status !== "CANCELLED" && it.status !== "SERVED") {
            addedOrFiredItemIds.push(it.id);
          }
        }
      } else {
        for (const it of incoming.items) {
          const isActiveItem = it.status !== "CANCELLED" && it.status !== "SERVED";
          const newlyAdded = !prevSnap.itemIds.has(it.id);
          const newlyFired = prevSnap.heldItemIds.has(it.id) && it.holdState !== "HELD";
          if (isActiveItem && (newlyAdded || newlyFired)) {
            addedOrFiredItemIds.push(it.id);
          }
        }
      }

      const isNewOrAppended = isCreated || !prevSnap || addedOrFiredItemIds.length > 0;
      if (isNewOrAppended) {
        triggerFlash(incoming.id, addedOrFiredItemIds);
        if (soundEnabledRef.current) {
          playKitchenBell("NEW_TICKET", audioCtxRef);
        }
      } else if (
        prevSnap &&
        typeof incoming.version === "number" &&
        incoming.version > prevSnap.version
      ) {
        triggerFlash(incoming.id, []);
      }

      setOrders((prev) => {
        const existing = prev.find((o) => o.id === incoming.id);
        if (
          existing &&
          typeof existing.version === "number" &&
          typeof incoming.version === "number" &&
          incoming.version < existing.version
        ) {
          return prev;
        }
        const without = prev.filter((o) => o.id !== incoming.id);
        return [incoming, ...without].slice(0, 100);
      });
    };

    const onOrderCreated = (payload: unknown) => handleOrderUpsert(payload, true);
    const onOrderUpdated = (payload: unknown) => handleOrderUpsert(payload, false);

    const onItemVoided = (payload: unknown) => {
      if (!alive || !payload || typeof payload !== "object") return;
      const p = payload as Partial<VoidSlipAlert> & { branchId?: string };
      if (!p.itemId || !p.itemName) return;
      if (activeBranchId && p.branchId && p.branchId !== activeBranchId) return;

      const alert: VoidSlipAlert = {
        id: `${p.itemId}-${p.voidedAt ?? Date.now()}`,
        orderId: p.orderId ?? "",
        itemId: p.itemId,
        tableName: p.tableName ?? null,
        itemName: p.itemName,
        quantity: typeof p.quantity === "number" && p.quantity > 0 ? p.quantity : 1,
        reasonLabel: p.reasonLabel || "Hủy món từ POS",
        voidedAt: p.voidedAt ?? new Date().toISOString(),
      };

      setVoidAlerts((prev) => {
        const filtered = prev.filter((entry) => entry.itemId !== alert.itemId);
        return [alert, ...filtered].slice(0, 8);
      });

      if (soundEnabledRef.current) {
        playKitchenBell("VOID", audioCtxRef);
      }
    };

    const onMenuAvailability = (payload: unknown) => {
      if (!alive || !payload || typeof payload !== "object") return;
      const ev = payload as Partial<MenuAvailabilityEvent>;
      if (!ev.targetId || typeof ev.isAvailable !== "boolean") return;
      setMenuProducts((prev) =>
        prev.map((prod) => ({
          ...prod,
          variants: prod.variants.map((v) =>
            ev.targetType === "VARIANT" && v.id === ev.targetId
              ? { ...v, isAvailable: ev.isAvailable }
              : v,
          ),
          modifierGroups: prod.modifierGroups?.map((g) => ({
            ...g,
            options: g.options.map((opt) =>
              ev.targetType === "MODIFIER_OPTION" && opt.id === ev.targetId
                ? { ...opt, isAvailable: ev.isAvailable }
                : opt,
            ),
          })),
        })),
      );
    };

    const onConnect = () => {
      if (!alive) return;
      setSocketConnected(true);
      if (activeBranchId && activeSocket) {
        activeSocket.emit("join:branch", { branchId: activeBranchId, scope: "kds" });
      }
    };

    const onDisconnect = () => {
      if (!alive) return;
      setSocketConnected(false);
    };

    const onReconnect = () => {
      if (!alive) return;
      setSocketConnected(true);
      if (activeBranchId && activeSocket) {
        activeSocket.emit("join:branch", { branchId: activeBranchId, scope: "kds" });
      }
      scheduleQuietRefresh();
    };

    async function connectSocket() {
      try {
        const socket = activeBranchId
          ? await joinBranch(activeBranchId, "kds")
          : await getSocket();
        if (!alive) return;
        activeSocket = socket;
        setSocketConnected(socket.connected);
        socket.on("connect", onConnect);
        socket.on("disconnect", onDisconnect);
        socket.io.on("reconnect", onReconnect);
        socket.on("order:created", onOrderCreated);
        socket.on("order:updated", onOrderUpdated);
        socket.on("item:voided", onItemVoided);
        socket.on("menu:availability", onMenuAvailability);
      } catch {
        if (alive) setSocketConnected(false);
      }
    }

    void connectSocket();

    return () => {
      alive = false;
      if (activeSocket) {
        activeSocket.off("connect", onConnect);
        activeSocket.off("disconnect", onDisconnect);
        activeSocket.io.off("reconnect", onReconnect);
        activeSocket.off("order:created", onOrderCreated);
        activeSocket.off("order:updated", onOrderUpdated);
        activeSocket.off("item:voided", onItemVoided);
        activeSocket.off("menu:availability", onMenuAvailability);
      }
    };
  }, [branchId, loading, unauthorized, scheduleQuietRefresh, triggerFlash]);

  const can86Menu = useMemo(() => {
    if (!user) return false;
    if (user.permissions?.includes("menu.86")) return true;
    return user.role === "CHEF" || user.role === "MANAGER" || user.role === "ADMIN";
  }, [user]);

  const canRecall = useMemo(() => {
    if (!user) return false;
    if (user.permissions?.includes("kds.write")) return true;
    return user.role === "CHEF" || user.role === "MANAGER" || user.role === "ADMIN";
  }, [user]);

  // Enriched active (non-CANCELLED, non-SERVED) items across active approved orders
  const allActiveItems = useMemo<EnrichedItem[]>(() => {
    const items: EnrichedItem[] = [];
    for (const order of orders) {
      if (!isOrderActiveForKds(order)) continue;
      for (const item of order.items ?? []) {
        if (item.status === "CANCELLED" || item.status === "SERVED") continue;
        const meta = getItemProduct(item);
        const createdMs = computeCreatedMs(item.createdAt, order.createdAt);
        const waitMinutes = computeWaitMinutes(createdMs, nowMs);
        const slaTier = getSlaTier(waitMinutes);
        const modifierTags = extractModifierTags(item);
        const canonicalModifiersKey = buildCanonicalModifiersKey(item);
        const normalizedNote = normalizeNoteForBatch(item.note);
        const batchKey = `${meta.variantId}::${canonicalModifiersKey}::${normalizedNote}`;

        items.push({
          order,
          item,
          productName: meta.name,
          variantName: meta.variantName,
          variantId: meta.variantId,
          station: meta.station,
          modifierTags,
          canonicalModifiersKey,
          normalizedNote,
          batchKey,
          waitMinutes,
          createdMs,
          slaTier,
          isHeld: item.holdState === "HELD",
        });
      }
    }
    return items.sort((a, b) => a.createdMs - b.createdMs);
  }, [orders, nowMs]);

  // Station badge counts (before station filter, after SLA filter)
  const stationCounts = useMemo(() => {
    const counts: Record<Station, number> = { HOT: 0, COLD: 0, BAR: 0 };
    for (const entry of allActiveItems) {
      counts[entry.station] += 1;
    }
    return counts;
  }, [allActiveItems]);

  const totalPendingTickets = allActiveItems.length;
  const overdueTicketsCount = useMemo(
    () => allActiveItems.filter((e) => e.slaTier === "OVERDUE").length,
    [allActiveItems],
  );

  // Filtered active items by station + SLA
  const filteredActiveItems = useMemo(() => {
    return allActiveItems.filter((entry) => {
      if (stationFilter !== "ALL" && entry.station !== stationFilter) return false;
      if (slaFilter === "WARN" && entry.waitMinutes < 10) return false;
      if (slaFilter === "OVERDUE" && entry.waitMinutes <= 20) return false;
      return true;
    });
  }, [allActiveItems, stationFilter, slaFilter]);

  // View 1: Expo / Table grouped orders
  const expoOrders = useMemo(() => {
    const grouped = new Map<
      string,
      {
        order: KdsOrder;
        location: string;
        orderWaitMinutes: number;
        oldestItemWaitMinutes: number;
        oldestItemCreatedMs: number;
        slaTier: SlaTier;
        items: EnrichedItem[];
        readyItems: EnrichedItem[];
      }
    >();

    for (const entry of filteredActiveItems) {
      let bucket = grouped.get(entry.order.id);
      if (!bucket) {
        const orderCreatedMs = computeCreatedMs(undefined, entry.order.createdAt);
        bucket = {
          order: entry.order,
          location: getOrderLocation(entry.order),
          orderWaitMinutes: computeWaitMinutes(orderCreatedMs, nowMs),
          oldestItemWaitMinutes: entry.waitMinutes,
          oldestItemCreatedMs: entry.createdMs,
          slaTier: entry.slaTier,
          items: [],
          readyItems: [],
        };
        grouped.set(entry.order.id, bucket);
      }

      bucket.items.push(entry);
      if (entry.item.status === "READY" && !entry.isHeld) {
        bucket.readyItems.push(entry);
      }
      if (entry.waitMinutes > bucket.oldestItemWaitMinutes) {
        bucket.oldestItemWaitMinutes = entry.waitMinutes;
        bucket.slaTier = entry.slaTier;
      }
      if (entry.createdMs < bucket.oldestItemCreatedMs) {
        bucket.oldestItemCreatedMs = entry.createdMs;
      }
    }

    const list = [...grouped.values()];
    for (const group of list) {
      group.items.sort((a, b) => {
        const courseDiff = (a.item.course ?? 1) - (b.item.course ?? 1);
        if (courseDiff !== 0) return courseDiff;
        return a.createdMs - b.createdMs;
      });
    }

    return list.sort((a, b) => a.oldestItemCreatedMs - b.oldestItemCreatedMs);
  }, [filteredActiveItems, nowMs]);

  // View 2: Batch Production groups (strictly identical variantId + canonicalSortedModifiersKey + normalizedNote; excludes HELD items)
  const { batchGroups, heldHiddenInBatchCount } = useMemo(() => {
    const map = new Map<string, BatchGroup>();
    let heldCount = 0;

    for (const entry of filteredActiveItems) {
      if (entry.isHeld) {
        heldCount += 1;
        continue;
      }
      let group = map.get(entry.batchKey);
      if (!group) {
        group = {
          batchKey: entry.batchKey,
          productName: entry.productName,
          variantName: entry.variantName,
          station: entry.station,
          modifierTags: entry.modifierTags,
          displayNote: entry.item.note?.trim() || null,
          totalQuantity: 0,
          entries: [],
          cookableEntries: [],
          readyEntries: [],
          oldestWaitMinutes: entry.waitMinutes,
          oldestCreatedMs: entry.createdMs,
          slaTier: entry.slaTier,
        };
        map.set(entry.batchKey, group);
      }

      group.totalQuantity += entry.item.quantity;
      group.entries.push(entry);
      if (entry.item.status === "PENDING" || entry.item.status === "PREPARING") {
        group.cookableEntries.push(entry);
      } else if (entry.item.status === "READY") {
        group.readyEntries.push(entry);
      }
      if (entry.waitMinutes > group.oldestWaitMinutes) {
        group.oldestWaitMinutes = entry.waitMinutes;
        group.slaTier = entry.slaTier;
      }
      if (entry.createdMs < group.oldestCreatedMs) {
        group.oldestCreatedMs = entry.createdMs;
      }
    }

    const groups = [...map.values()].sort((a, b) => a.oldestCreatedMs - b.oldestCreatedMs);
    for (const g of groups) {
      g.entries.sort((a, b) => a.createdMs - b.createdMs);
      g.cookableEntries.sort((a, b) => a.createdMs - b.createdMs);
      g.readyEntries.sort((a, b) => a.createdMs - b.createdMs);
    }

    return { batchGroups: groups, heldHiddenInBatchCount: heldCount };
  }, [filteredActiveItems]);

  // Recently SERVED items across active orders for Recall drawer
  const servedItemsForRecall = useMemo(() => {
    const list: Array<{
      order: KdsOrder;
      location: string;
      item: KdsOrderItem;
      productName: string;
      variantName: string | null;
      station: Station;
      modifierTags: string[];
      createdMs: number;
    }> = [];

    for (const order of orders) {
      if (!isOrderActiveForKds(order)) continue;
      const location = getOrderLocation(order);
      for (const item of order.items ?? []) {
        if (item.status !== "SERVED") continue;
        const meta = getItemProduct(item);
        list.push({
          order,
          location,
          item,
          productName: meta.name,
          variantName: meta.variantName,
          station: meta.station,
          modifierTags: extractModifierTags(item),
          createdMs: computeCreatedMs(item.createdAt, order.createdAt),
        });
      }
    }

    return list.sort((a, b) => b.createdMs - a.createdMs);
  }, [orders]);

  // Serialized mutation runner to prevent stale setOrders races
  const enqueueMutation = useCallback((task: () => Promise<void>) => {
    const next = mutationQueueRef.current.then(task, task);
    mutationQueueRef.current = next.catch(() => undefined);
    return next;
  }, []);

  const mutateSingleItem = useCallback(
    async (
      orderId: string,
      itemId: string,
      payload: { status: "PREPARING" | "READY" | "SERVED"; action?: "RECALL" },
    ) => {
      setUpdatingIds((prev) => ({ ...prev, [itemId]: true }));
      try {
        const res = await fetch(`/api/order-items/${encodeURIComponent(itemId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(payload),
        });

        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `Không thể cập nhật món (${res.status}).`);
        }

        const data = (await res.json().catch(() => ({}))) as {
          order?: KdsOrder;
          item?: { id: string; status: ItemStatus };
        };

        setOrders((prev) => {
          if (data.order && hasFullOrderShape(data.order)) {
            const incoming = data.order;
            const existing = prev.find((o) => o.id === incoming.id);
            if (
              existing &&
              typeof existing.version === "number" &&
              typeof incoming.version === "number" &&
              incoming.version < existing.version
            ) {
              return prev;
            }
            const without = prev.filter((o) => o.id !== incoming.id);
            if (!isOrderActiveForKds(incoming)) return without;
            return [incoming, ...without];
          }
          return prev.map((order) => {
            if (order.id !== orderId) return order;
            return {
              ...order,
              items: order.items.map((it) =>
                it.id === itemId ? { ...it, status: data.item?.status ?? payload.status } : it,
              ),
            };
          });
        });
      } finally {
        setUpdatingIds((prev) => {
          const next = { ...prev };
          delete next[itemId];
          return next;
        });
      }
    },
    [],
  );

  const handleSetItemStatus = useCallback(
    (orderId: string, itemId: string, status: "PREPARING" | "READY" | "SERVED") => {
      setActionError(null);
      setActionSuccess(null);
      void enqueueMutation(async () => {
        try {
          await mutateSingleItem(orderId, itemId, { status });
        } catch (err) {
          setActionError(err instanceof Error ? err.message : "Lỗi cập nhật trạng thái món.");
        }
      });
    },
    [enqueueMutation, mutateSingleItem],
  );

  const handleBumpMultiple = useCallback(
    (
      targets: Array<{ orderId: string; itemId: string }>,
      status: "PREPARING" | "READY" | "SERVED",
      successLabel?: string,
    ) => {
      if (targets.length === 0) return;
      setActionError(null);
      setActionSuccess(null);
      void enqueueMutation(async () => {
        let updatedCount = 0;
        let lastError: string | null = null;
        for (const target of targets) {
          try {
            await mutateSingleItem(target.orderId, target.itemId, { status });
            updatedCount += 1;
          } catch (err) {
            lastError = err instanceof Error ? err.message : "Lỗi cập nhật món.";
          }
        }
        if (lastError) {
          setActionError(
            updatedCount > 0
              ? `Đã cập nhật ${updatedCount}/${targets.length} món. Lỗi: ${lastError}`
              : lastError,
          );
        } else if (successLabel) {
          setActionSuccess(successLabel);
        }
      });
    },
    [enqueueMutation, mutateSingleItem],
  );

  const handleRecallItem = useCallback(
    (orderId: string, itemId: string, targetStatus: "READY" | "PREPARING") => {
      setActionError(null);
      setActionSuccess(null);
      void enqueueMutation(async () => {
        try {
          await mutateSingleItem(orderId, itemId, { action: "RECALL", status: targetStatus });
          setActionSuccess(
            targetStatus === "READY"
              ? "Đã khôi phục món về trạng thái Sẵn sàng ra món."
              : "Đã khôi phục món về trạng thái Đang chế biến.",
          );
          triggerFlash(orderId, [itemId]);
        } catch (err) {
          setActionError(err instanceof Error ? err.message : "Không thể khôi phục (Recall) món.");
        }
      });
    },
    [enqueueMutation, mutateSingleItem, triggerFlash],
  );

  const handleToggleSound = useCallback(() => {
    setSoundEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SOUND_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage errors
      }
      if (next) {
        playKitchenBell("NEW_TICKET", audioCtxRef);
      }
      return next;
    });
  }, []);

  const handleSwitchBranch = useCallback(
    async (nextBranchId: string) => {
      const normalized = nextBranchId === "ALL" ? null : nextBranchId;
      // Drop prior branch room membership cleanly before joining the newly selected branch
      resetSocketForSession();
      setSocketConnected(false);
      setBranchId(normalized);
      setVoidAlerts([]);
      await loadOrders({ targetBranchId: normalized });
    },
    [loadOrders],
  );

  const loadMenuFor86 = useCallback(async () => {
    setLoadingMenu86(true);
    try {
      const query = branchIdRef.current
        ? `?branchId=${encodeURIComponent(branchIdRef.current)}`
        : "";
      const res = await fetch(`/api/menu${query}`, { credentials: "include", cache: "no-store" });
      if (!res.ok) {
        throw new Error("Không tải được danh sách thực đơn để báo hết món.");
      }
      const data = (await res.json()) as { products?: MenuProduct86[] };
      setMenuProducts(Array.isArray(data.products) ? data.products : []);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Lỗi tải thực đơn 86.");
    } finally {
      setLoadingMenu86(false);
    }
  }, []);

  const handleOpen86Drawer = useCallback(() => {
    setDrawer86Open(true);
    void loadMenuFor86();
  }, [loadMenuFor86]);

  const handleToggle86 = useCallback(
    async (
      targetType: "VARIANT" | "MODIFIER_OPTION",
      targetId: string,
      nextIsAvailable: boolean,
    ) => {
      setActionError(null);
      setToggling86Ids((prev) => ({ ...prev, [targetId]: true }));
      try {
        const res = await fetch("/api/pos/menu/availability", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            targetType,
            targetId,
            isAvailable: nextIsAvailable,
            ...(branchIdRef.current ? { branchId: branchIdRef.current } : {}),
          }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `Không thể cập nhật trạng thái món (${res.status}).`);
        }

        setMenuProducts((prev) =>
          prev.map((prod) => ({
            ...prod,
            variants: prod.variants.map((v) =>
              targetType === "VARIANT" && v.id === targetId
                ? { ...v, isAvailable: nextIsAvailable }
                : v,
            ),
            modifierGroups: prod.modifierGroups?.map((g) => ({
              ...g,
              options: g.options.map((opt) =>
                targetType === "MODIFIER_OPTION" && opt.id === targetId
                  ? { ...opt, isAvailable: nextIsAvailable }
                  : opt,
              ),
            })),
          })),
        );
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Lỗi cập nhật báo hết món (86).");
      } finally {
        setToggling86Ids((prev) => {
          const next = { ...prev };
          delete next[targetId];
          return next;
        });
      }
    },
    [],
  );

  const handleLogout = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
    } catch {
      // Ignore network errors during logout
    } finally {
      resetSocketForSession();
      setUser(null);
      setOrders([]);
      setUnauthorized(true);
      setSocketConnected(false);
    }
  }, []);

  const filteredMenu86 = useMemo(() => {
    const q = normalizeSearchText(search86);
    return menuProducts.filter((prod) => {
      const station = prod.kitchenStation ?? prod.station ?? "HOT";
      if (stationFilter !== "ALL" && station !== stationFilter) return false;
      if (!q) return true;
      if (normalizeSearchText(prod.name).includes(q)) return true;
      if (normalizeSearchText(prod.category).includes(q)) return true;
      if (prod.variants.some((v) => normalizeSearchText(v.name ?? v.sku).includes(q))) return true;
      if (
        prod.modifierGroups?.some((g) =>
          g.options.some((opt) => normalizeSearchText(opt.name).includes(q)),
        )
      ) {
        return true;
      }
      return false;
    });
  }, [menuProducts, search86, stationFilter]);

  return (
    <div className="min-h-screen flex flex-col bg-slate-100 text-slate-900">
      {/* Compact Dedicated KDS Header */}
      <header className="sticky top-0 z-40 bg-slate-900 text-white border-b border-slate-800 shadow-md">
        <div className="px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0066cc] text-white font-black shadow-sm">
              <ChefHat size={20} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base sm:text-lg font-black tracking-tight">
                  KrinnT POS · Màn hình Bếp (KDS)
                </h1>
                <span className="rounded-full bg-emerald-500/20 border border-emerald-400/30 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
                  {totalPendingTickets} món chờ
                </span>
                {overdueTicketsCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-2.5 py-0.5 text-[11px] font-bold text-white">
                    <AlertTriangle size={12} />
                    {overdueTicketsCount} quá hạn SLA
                  </span>
                )}
                {!unauthorized && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      socketConnected
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-amber-500/20 text-amber-300"
                    }`}
                    title={socketConnected ? "Đã kết nối Realtime" : "Đang đồng bộ dự phòng"}
                  >
                    {socketConnected ? <Wifi size={11} /> : <WifiOff size={11} />}
                    {socketConnected ? "Live" : "Offline"}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-300 truncate">
                SLA theo từng món: Xanh &lt; 10p · Vàng 10–20p · Đỏ &gt; 20p
                {user ? ` · ${user.name || user.role} (${user.role})` : ""}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* HQ Admin Branch Switcher */}
            {user?.role === "ADMIN" && branches.length > 0 && (
              <select
                aria-label="Chọn chi nhánh KDS"
                value={branchId ?? "ALL"}
                onChange={(e) => void handleSwitchBranch(e.target.value)}
                className="rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-bold text-white focus:border-[#0066cc] focus:outline-none"
              >
                <option value="ALL">Tất cả chi nhánh (HQ)</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}

            {/* Web Audio Toggle */}
            <button
              type="button"
              onClick={handleToggleSound}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold transition ${
                soundEnabled
                  ? "bg-emerald-600/25 border border-emerald-400/40 text-emerald-200 hover:bg-emerald-600/35"
                  : "bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700"
              }`}
              title="Bật hoặc tắt chuông báo đơn mới / hủy món"
            >
              {soundEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
              Âm thanh: {soundEnabled ? "Bật" : "Tắt"}
            </button>

            {/* Recall / Undo Drawer */}
            {!unauthorized && (
              <button
                type="button"
                onClick={() => setRecallOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/20 transition"
              >
                <History size={14} />
                Đã ra món / Recall ({servedItemsForRecall.length})
              </button>
            )}

            {/* 1-Tap 86'ing Drawer */}
            {can86Menu && !unauthorized && (
              <button
                type="button"
                onClick={handleOpen86Drawer}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600/90 px-3 py-2 text-xs font-bold text-white hover:bg-rose-600 transition"
              >
                <Ban size={14} />
                Báo hết món
              </button>
            )}

            <button
              type="button"
              onClick={() => void loadOrders()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/20 disabled:opacity-50 transition"
            >
              <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
              Làm mới
            </button>

            <Link
              href="/pos"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0066cc] px-3 py-2 text-xs font-bold text-white hover:bg-[#0052a3] transition"
            >
              <Store size={14} />
              POS
            </Link>

            {(user?.role === "ADMIN" || user?.role === "MANAGER") && (
              <Link
                href="/admin"
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/20 transition"
              >
                <LayoutDashboard size={14} />
                Quản trị
              </Link>
            )}

            {user && !unauthorized && (
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-bold text-slate-200 hover:bg-rose-700 hover:border-rose-600 hover:text-white transition"
                title="Đăng xuất phiên KDS"
              >
                <LogOut size={14} />
                Đăng xuất
              </button>
            )}
          </div>
        </div>

        {/* Dual View Mode Toggle + Station & SLA Filters */}
        <div className="px-4 sm:px-6 py-2.5 bg-slate-800/95 border-t border-slate-700/80 flex flex-wrap items-center justify-between gap-3">
          {/* Dual Mode Switcher */}
          <div className="flex items-center gap-1 rounded-xl bg-slate-900 p-1 border border-slate-700">
            <button
              type="button"
              onClick={() => setViewMode("EXPO")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-black transition ${
                viewMode === "EXPO"
                  ? "bg-[#0066cc] text-white shadow-xs"
                  : "text-slate-300 hover:text-white hover:bg-slate-800"
              }`}
            >
              <LayoutGrid size={14} />
              Theo bàn / Expo ({expoOrders.length})
            </button>
            <button
              type="button"
              onClick={() => setViewMode("BATCH")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-black transition ${
                viewMode === "BATCH"
                  ? "bg-[#0066cc] text-white shadow-xs"
                  : "text-slate-300 hover:text-white hover:bg-slate-800"
              }`}
            >
              <Layers size={14} />
              Theo món ({batchGroups.length})
            </button>
          </div>

          {/* Station Filter */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setStationFilter("ALL")}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                stationFilter === "ALL"
                  ? "bg-white text-slate-900"
                  : "bg-slate-700 text-slate-200 hover:bg-slate-600"
              }`}
            >
              Tất cả trạm ({totalPendingTickets})
            </button>
            {STATIONS.map((s) => {
              const Icon = s.icon;
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => setStationFilter(s.key)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    stationFilter === s.key
                      ? "bg-white text-slate-900"
                      : "bg-slate-700 text-slate-200 hover:bg-slate-600"
                  }`}
                >
                  <Icon size={13} />
                  {s.shortLabel} ({stationCounts[s.key]})
                </button>
              );
            })}
          </div>

          {/* SLA Filter */}
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold text-slate-300 mr-0.5">SLA:</span>
            {(
              [
                { key: "ALL", label: "Tất cả" },
                { key: "WARN", label: "10–20p+" },
                { key: "OVERDUE", label: "> 20p" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setSlaFilter(opt.key)}
                className={`rounded-lg px-2.5 py-1 text-xs font-bold transition ${
                  slaFilter === opt.key
                    ? opt.key === "OVERDUE"
                      ? "bg-rose-600 text-white"
                      : opt.key === "WARN"
                        ? "bg-amber-400 text-slate-950"
                        : "bg-[#0066cc] text-white"
                    : "bg-slate-700 text-slate-200 hover:bg-slate-600"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="flex-1 p-4 sm:p-6 space-y-4">
        {/* Prominent Kitchen Void Slip Banners */}
        {voidAlerts.length > 0 && (
          <section aria-label="Thông báo phiếu hủy món" className="space-y-2">
            {voidAlerts.length > 1 && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setVoidAlerts([])}
                  className="text-xs font-bold text-rose-700 underline hover:text-rose-900"
                >
                  Đóng tất cả phiếu hủy ({voidAlerts.length})
                </button>
              </div>
            )}
            {voidAlerts.map((alert) => (
              <div
                key={alert.id}
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-rose-700 bg-rose-600 px-4 py-3 text-white shadow-md"
