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
  Settings,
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
type ViewMode = "EXPO" | "BATCH" | "PRIORITY";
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

function getSlaTier(waitMinutes: number, warnMin = 10, overdueMin = 20): SlaTier {
  if (waitMinutes > overdueMin) return "OVERDUE";
  if (waitMinutes >= warnMin) return "WARN";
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
  const [kdsSearch, setKdsSearch] = useState("");
  const [channelFilter, setChannelFilter] = useState<"ALL" | "DINE_IN" | "TAKE_AWAY" | "DELIVERY">("ALL");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [warnMinutes, setWarnMinutes] = useState(10);
  const [overdueMinutes, setOverdueMinutes] = useState(20);
  const [largeCards, setLargeCards] = useState(false);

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
        const slaTier = getSlaTier(waitMinutes, warnMinutes, overdueMinutes);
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
  }, [orders, nowMs, warnMinutes, overdueMinutes]);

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

  // Filtered active items by station + SLA + Search + Channel
  const filteredActiveItems = useMemo(() => {
    const q = normalizeSearchText(kdsSearch);
    return allActiveItems.filter((entry) => {
      if (stationFilter !== "ALL" && entry.station !== stationFilter) return false;
      if (slaFilter === "WARN" && entry.waitMinutes < warnMinutes) return false;
      if (slaFilter === "OVERDUE" && entry.waitMinutes <= overdueMinutes) return false;
      if (channelFilter !== "ALL" && entry.order.channel !== channelFilter) return false;
      if (q) {
        const hay = normalizeSearchText(
          `${entry.productName} ${entry.variantName ?? ""} ${getOrderLocation(entry.order)} ${entry.item.note ?? ""}`,
        );
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allActiveItems, channelFilter, kdsSearch, overdueMinutes, slaFilter, stationFilter, warnMinutes]);

  const priorityItems = useMemo(() => {
    return [...filteredActiveItems].sort((a, b) => {
      const rank = (t: SlaTier) => (t === "OVERDUE" ? 2 : t === "WARN" ? 1 : 0);
      const rd = rank(b.slaTier) - rank(a.slaTier);
      if (rd !== 0) return rd;
      return b.waitMinutes - a.waitMinutes || a.createdMs - b.createdMs;
    });
  }, [filteredActiveItems]);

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
                  POSmangement · Màn hình Bếp (KDS)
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

            {/* Kitchen SLA & Display Settings */}
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/20 transition"
              title="Cài đặt SLA & cỡ chữ hiển thị bếp"
            >
              <Settings size={14} />
              Cài đặt
            </button>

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
            <button
              type="button"
              onClick={() => setViewMode("PRIORITY")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-black transition ${
                viewMode === "PRIORITY"
                  ? "bg-rose-600 text-white shadow-xs"
                  : "text-slate-300 hover:text-white hover:bg-slate-800"
              }`}
            >
              <AlertTriangle size={14} />
              Ưu tiên ({priorityItems.length})
            </button>
          </div>

          {/* Search & Channel Filter */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="relative">
              <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={kdsSearch}
                onChange={(e) => setKdsSearch(e.target.value)}
                placeholder="Tìm món, bàn, ghi chú..."
                className="h-8 w-44 rounded-lg border border-slate-700 bg-slate-900 pl-8 pr-2.5 text-xs font-semibold text-white placeholder:text-slate-400 focus:border-[#0066cc] focus:outline-none"
              />
            </div>
            <select
              aria-label="Lọc theo kênh phục vụ"
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value as typeof channelFilter)}
              className="h-8 rounded-lg border border-slate-700 bg-slate-900 px-2 text-xs font-bold text-slate-200 focus:border-[#0066cc] focus:outline-none"
            >
              <option value="ALL">Mọi kênh</option>
              <option value="DINE_IN">Tại bàn</option>
              <option value="TAKE_AWAY">Mang đi</option>
              <option value="DELIVERY">Giao hàng</option>
            </select>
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
              >
                <div className="flex items-center gap-3 min-w-0">
                  <AlertTriangle size={22} className="shrink-0 text-amber-200" />
                  <div className="text-sm font-black break-words">
                    Phiếu hủy món: {alert.tableName ?? "Mang đi"} - {alert.quantity} x{" "}
                    {alert.itemName} ({alert.reasonLabel})
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setVoidAlerts((prev) => prev.filter((entry) => entry.id !== alert.id))
                  }
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-3 py-1.5 text-xs font-black text-rose-700 hover:bg-rose-50 transition"
                >
                  <X size={14} />
                  Đã xem
                </button>
              </div>
            ))}
          </section>
        )}

        {actionError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700"
          >
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="text-xs font-bold underline hover:text-rose-900"
            >
              Đóng
            </button>
          </div>
        )}

        {actionSuccess && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800"
          >
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 size={16} className="text-emerald-600" />
              {actionSuccess}
            </span>
            <button
              type="button"
              onClick={() => setActionSuccess(null)}
              className="text-xs font-bold underline hover:text-emerald-950"
            >
              Đóng
            </button>
          </div>
        )}

        {unauthorized ? (
          <div className="mx-auto max-w-lg mt-10 rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
            <ChefHat size={36} className="mx-auto text-[#0066cc]" />
            <h2 className="mt-3 text-lg font-black text-slate-900">
              Yêu cầu đăng nhập nhân viên
            </h2>
            <p className="mt-1.5 text-sm text-slate-600">
              Vui lòng đăng nhập tài khoản Bếp / Thu ngân (POS) hoặc Quản trị để xem và xử lý đơn
              hàng KDS.
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-3">
              <Link
                href="/pos"
                className="rounded-xl bg-[#0066cc] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#0052a3]"
              >
                Đăng nhập qua POS
              </Link>
              <Link
                href="/auth/admin?next=/kds"
                className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 hover:bg-slate-50"
              >
                Đăng nhập Quản trị
              </Link>
            </div>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="mx-auto max-w-lg mt-10 rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm"
          >
            <div className="text-base font-bold text-rose-700">Không tải được dữ liệu KDS</div>
            <p className="mt-1 text-sm text-slate-600">{error}</p>
            {/* Kitchen SLA & Display Settings */}
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/20 transition"
              title="Cài đặt SLA & cỡ chữ hiển thị bếp"
            >
              <Settings size={14} />
              Cài đặt
            </button>

            <button
              type="button"
              onClick={() => void loadOrders()}
              className="mt-4 inline-flex items-center gap-2 rounded-xl bg-[#0066cc] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#0052a3]"
            >
              <RefreshCw size={15} />
              Thử lại
            </button>
          </div>
        ) : loading && orders.length === 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 animate-pulse">
            {[1, 2, 3].map((idx) => (
              <div key={idx} className="h-80 rounded-2xl border border-slate-200 bg-white p-5" />
            ))}
          </div>
        ) : viewMode === "EXPO" ? (
          /* ===================== MODE 1: THEO BÀN / EXPO ===================== */
          expoOrders.length === 0 ? (
            <div className="mx-auto max-w-md mt-12 rounded-2xl border border-slate-200 bg-white p-10 text-center shadow-sm">
              <CheckCircle2 size={40} className="mx-auto text-emerald-500" />
              <h2 className="mt-3 text-base font-black text-slate-900">Bếp đang trống</h2>
              <p className="mt-1 text-xs text-slate-600">
                Chưa có ticket nào khớp bộ lọc hiện tại. Đơn mới sẽ tự động hiển thị kèm chuông báo.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-start">
              {expoOrders.map((card) => {
                const isOrderFlashing = Boolean(flashingOrderIds[card.order.id]);
                const anyCardUpdating = card.items.some((e) => Boolean(updatingIds[e.item.id]));

                return (
                  <section
                    key={card.order.id}
                    className={`flex flex-col rounded-2xl border-2 shadow-sm overflow-hidden transition ${getSlaCardBorderClasses(
                      card.slaTier,
                    )} ${isOrderFlashing ? "animate-pulse ring-4 ring-[#0066cc]/60" : ""}`}
                  >
                    {/* Order / Table Ticket Header */}
                    <div className="flex items-start justify-between gap-2 border-b border-slate-200 bg-slate-900 px-4 py-3 text-white">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-lg bg-[#0066cc] px-2.5 py-0.5 text-sm font-black text-white">
                            {card.location}
                          </span>
                          <span className="font-mono text-xs font-bold text-slate-300">
                            #{card.order.id.slice(0, 8).toUpperCase()}
                          </span>
                          {card.order.guestCount && card.order.guestCount > 1 ? (
                            <span className="rounded bg-white/10 px-1.5 py-0.5 text-[11px] font-semibold text-slate-200">
                              {card.order.guestCount} khách
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-1 text-[11px] font-semibold text-slate-300">
                          Đơn tạo {card.orderWaitMinutes}p trước · {card.items.length} món cần xử lý
                        </div>
                      </div>

                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-black ${getSlaBadgeClasses(
                          card.slaTier,
                        )}`}
                        title="Thời gian chờ của món lâu nhất trong bàn"
                      >
                        <Clock3 size={13} />
                        {card.oldestItemWaitMinutes}p
                      </span>
                    </div>

                    {/* Order-level Note */}
                    {card.order.note && (
                      <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs font-bold text-amber-900">
                        Ghi chú bàn: {card.order.note}
                      </div>
                    )}

                    {/* Order Items List */}
                    <div className="p-3.5 space-y-3 flex-1">
                      {card.items.map((entry) => {
                        const { item } = entry;
                        const isUpdating = Boolean(updatingIds[item.id]);
                        const isItemFlashing = Boolean(flashingItemIds[item.id]);

                        const canStart =
                          !entry.isHeld && !isUpdating && item.status === "PENDING";
                        const canReady =
                          !entry.isHeld &&
                          !isUpdating &&
                          (item.status === "PENDING" || item.status === "PREPARING");
                        const canServe = !entry.isHeld && !isUpdating;

                        return (
                          <article
                            key={item.id}
                            className={`rounded-xl border p-3 transition ${
                              entry.isHeld
                                ? "border-dashed border-rose-300 bg-rose-50/70 opacity-80"
                                : isItemFlashing
                                  ? "border-[#0066cc] bg-blue-50/60 ring-2 ring-[#0066cc]/40"
                                  : "border-slate-200 bg-white"
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="inline-flex items-center rounded-md bg-slate-900 px-1.5 py-0.5 text-xs font-black text-white">
                                    x{item.quantity}
                                  </span>
                                  <span className="text-sm font-black text-slate-900 break-words">
                                    {entry.productName}
                                  </span>
                                  {entry.variantName && (
                                    <span className="text-xs font-bold text-slate-600">
                                      ({entry.variantName})
                                    </span>
                                  )}
                                </div>

                                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                  {stationFilter === "ALL" && (
                                    <span
                                      className={`rounded px-1.5 py-0.5 text-[10px] font-black ${getStationBadgeClass(
                                        entry.station,
                                      )}`}
                                    >
                                      {entry.station}
                                    </span>
                                  )}
                                  {item.course && item.course > 1 && (
                                    <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-black text-indigo-800">
                                      Món {item.course}
                                    </span>
                                  )}
                                  {item.seatLabel && (
                                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                                      Ghế {item.seatLabel}
                                    </span>
                                  )}
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                      item.status === "READY"
                                        ? "bg-emerald-100 text-emerald-800"
                                        : item.status === "PREPARING"
                                          ? "bg-amber-100 text-amber-900"
                                          : "bg-slate-100 text-slate-700"
                                    }`}
                                  >
                                    {ITEM_STATUS_LABELS[item.status]}
                                  </span>
                                </div>
                              </div>

                              {/* Per-Item SLA Clock (strictly from item.createdAt) */}
                              <span
                                className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-0.5 text-xs font-black ${getSlaBadgeClasses(
                                  entry.slaTier,
                                )}`}
                                title="Thời gian chờ riêng của món này"
                              >
                                <Clock3 size={11} />
                                {entry.waitMinutes}p
                              </span>
                            </div>

                            {/* Held Course Indicator */}
                            {entry.isHeld && (
                              <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-100 px-2.5 py-1.5 text-xs font-black text-rose-800">
                                <PauseCircle size={14} className="shrink-0" />
                                <span>Đang giữ món — Chờ phục vụ bấm Ra món (Fire)</span>
                              </div>
                            )}

                            {/* Prominent Modifiers Tags */}
                            {entry.modifierTags.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-1">
                                {entry.modifierTags.map((tag, idx) => (
                                  <span
                                    key={`${item.id}-mod-${idx}`}
                                    className="rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-xs font-bold text-[#0052a3]"
                                  >
                                    + {tag}
                                  </span>
                                ))}
                              </div>
                            )}

                            {/* Item Note */}
                            {item.note && (
                              <div className="mt-2 rounded-lg border border-amber-300 bg-amber-100/90 px-2.5 py-1.5 text-xs font-bold text-amber-950 break-words">
                                Ghi chú: {item.note}
                              </div>
                            )}

                            {/* Forward-only explicit click buttons (NO swipe-to-bump) */}
                            <div className="mt-2.5 grid grid-cols-3 gap-1.5">
                              <button
                                type="button"
                                disabled={!canStart}
                                onClick={() =>
                                  handleSetItemStatus(card.order.id, item.id, "PREPARING")
                                }
                                className={`rounded-xl px-2 py-2 text-xs font-bold transition ${
                                  item.status === "PREPARING"
                                    ? "bg-amber-500 text-white ring-2 ring-amber-300 cursor-default"
                                    : "bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed"
                                }`}
                              >
                                Bắt đầu
                              </button>
                              <button
                                type="button"
                                disabled={!canReady}
                                onClick={() =>
                                  handleSetItemStatus(card.order.id, item.id, "READY")
                                }
                                className={`rounded-xl px-2 py-2 text-xs font-bold transition ${
                                  item.status === "READY"
                                    ? "bg-[#0066cc] text-white ring-2 ring-blue-300 cursor-default"
                                    : "border border-slate-300 bg-white text-slate-900 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                                }`}
                              >
                                Xong món
                              </button>
                              <button
                                type="button"
                                disabled={!canServe}
                                onClick={() =>
                                  handleSetItemStatus(card.order.id, item.id, "SERVED")
                                }
                                className="rounded-xl bg-emerald-600 px-2 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed transition"
                              >
                                Đã ra món
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </div>

                    {/* Bump All Ready Footer */}
                    {card.readyItems.length > 0 && (
                      <div className="border-t border-slate-200 bg-emerald-50/70 px-3.5 py-2.5">
                        <button
                          type="button"
                          disabled={anyCardUpdating}
                          onClick={() =>
                            handleBumpMultiple(
                              card.readyItems.map((e) => ({
                                orderId: card.order.id,
                                itemId: e.item.id,
                              })),
                              "SERVED",
                              `Đã ra ${card.readyItems.length} món sẵn sàng cho ${card.location}.`,
                            )
                          }
                          className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-black text-white hover:bg-emerald-700 disabled:opacity-50 transition shadow-xs"
                        >
                          <CheckCircle2 size={15} />
                          Ra tất cả món sẵn sàng ({card.readyItems.length})
                        </button>
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )
        ) : viewMode === "PRIORITY" ? (
          /* ===================== MODE 3: ƯU TIÊN SLA (PRIORITY QUEUE) ===================== */
          priorityItems.length === 0 ? (
            <div className="mx-auto max-w-md mt-12 rounded-2xl border border-slate-200 bg-white p-10 text-center shadow-sm">
              <CheckCircle2 size={40} className="mx-auto text-emerald-500" />
              <h2 className="mt-3 text-base font-black text-slate-900">Không có món ưu tiên chờ</h2>
              <p className="mt-1 text-xs text-slate-600">
                Các món sắp quá hạn SLA hoặc đang chế biến được sắp xếp ưu tiên từ trên xuống dưới.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5 items-start">
              {priorityItems.map((entry) => {
                const { item } = entry;
                const isUpdating = Boolean(updatingIds[item.id]);
                const canStart = !entry.isHeld && !isUpdating && item.status === "PENDING";
                const canReady = !entry.isHeld && !isUpdating && (item.status === "PENDING" || item.status === "PREPARING");
                const canServe = !entry.isHeld && !isUpdating && (item.status === "PREPARING" || item.status === "READY");
                return (
                  <article
                    key={item.id}
                    className={`rounded-2xl border-2 p-4 shadow-sm ${getSlaCardBorderClasses(entry.slaTier)}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-[#0066cc] px-2 py-0.5 text-xs font-black text-white">
                            {getOrderLocation(entry.order)}
                          </span>
                          <span className={`rounded px-2 py-0.5 text-[10px] font-bold ${getStationBadgeClass(entry.station)}`}>
                            {entry.station}
                          </span>
                        </div>
                        <div className={`mt-1.5 font-black text-slate-900 ${largeCards ? "text-base" : "text-sm"}`}>
                          {item.quantity} × {entry.productName}
                          {entry.variantName ? ` (${entry.variantName})` : ""}
                        </div>
                        {entry.modifierTags.length > 0 && (
                          <div className="mt-0.5 text-xs font-semibold text-emerald-700">
                            + {entry.modifierTags.join(", ")}
                          </div>
                        )}
                        {item.note && (
                          <div className="mt-0.5 text-xs font-bold text-amber-800">
                            Ghi chú: {item.note}
                          </div>
                        )}
                      </div>
                      <span className={`shrink-0 rounded-lg px-2.5 py-1 text-xs font-black ${getSlaBadgeClasses(entry.slaTier)}`}>
                        {entry.waitMinutes}p
                      </span>
                    </div>
                    <div className="mt-3 grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        disabled={!canStart}
                        onClick={() => handleSetItemStatus(entry.order.id, item.id, "PREPARING")}
                        className="rounded-xl bg-slate-900 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-35"
                      >
                        Bắt đầu
                      </button>
                      <button
                        type="button"
                        disabled={!canReady}
                        onClick={() => handleSetItemStatus(entry.order.id, item.id, "READY")}
                        className="rounded-xl border border-slate-300 bg-white py-2 text-xs font-bold text-slate-900 hover:bg-slate-100 disabled:opacity-35"
                      >
                        Xong món
                      </button>
                      <button
                        type="button"
                        disabled={!canServe}
                        onClick={() => handleSetItemStatus(entry.order.id, item.id, "SERVED")}
                        className="rounded-xl bg-emerald-600 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-35"
                      >
                        Đã ra món
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )
        ) : (
          /* ===================== MODE 2: THEO MÓN (BATCH PRODUCTION VIEW) ===================== */
          <div className="space-y-4">
            {heldHiddenInBatchCount > 0 && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-bold text-amber-900">
                <span className="inline-flex items-center gap-2">
                  <PauseCircle size={15} className="text-amber-700" />
                  Đang ẩn {heldHiddenInBatchCount} món ở trạng thái Giữ món (Hold) khỏi danh sách
                  nấu gộp.
                </span>
                <button
                  type="button"
                  onClick={() => setViewMode("EXPO")}
                  className="underline hover:text-amber-950 shrink-0"
                >
                  Xem theo bàn
                </button>
              </div>
            )}

            {batchGroups.length === 0 ? (
              <div className="mx-auto max-w-md mt-12 rounded-2xl border border-slate-200 bg-white p-10 text-center shadow-sm">
                <CheckCircle2 size={40} className="mx-auto text-emerald-500" />
                <h2 className="mt-3 text-base font-black text-slate-900">
                  Không có lô món cần chế biến
                </h2>
                <p className="mt-1 text-xs text-slate-600">
                  Các món giống nhau về biến thể, topping và ghi chú sẽ tự động gom lô tại đây.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-start">
                {batchGroups.map((batch) => {
                  const hasCookable = batch.cookableEntries.length > 0;
                  const targetEntries = hasCookable ? batch.cookableEntries : batch.readyEntries;
                  const nextStatus: "READY" | "SERVED" = hasCookable ? "READY" : "SERVED";
                  const oldestEntry = targetEntries[0];
                  const isBatchBusy = batch.entries.some((e) => Boolean(updatingIds[e.item.id]));
                  const isBatchFlashing = batch.entries.some(
                    (e) =>
                      Boolean(flashingItemIds[e.item.id]) || Boolean(flashingOrderIds[e.order.id]),
                  );

                  return (
                    <article
                      key={batch.batchKey}
                      className={`flex flex-col rounded-2xl border-2 p-4 shadow-sm transition ${getSlaCardBorderClasses(
                        batch.slaTier,
                      )} ${isBatchFlashing ? "animate-pulse ring-4 ring-[#0066cc]/50" : ""}`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-black ${getStationBadgeClass(
                                batch.station,
                              )}`}
                            >
                              {batch.station}
                            </span>
                            <span className="inline-flex items-center rounded-lg bg-slate-900 px-2.5 py-0.5 text-sm font-black text-white">
                              Tổng x{batch.totalQuantity}
                            </span>
                            {batch.readyEntries.length > 0 && hasCookable && (
                              <span className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                                {batch.readyEntries.length} sẵn sàng
                              </span>
                            )}
                          </div>

                          <h3 className="mt-2 text-base font-black text-slate-900 break-words">
                            {batch.productName}
                            {batch.variantName ? (
                              <span className="ml-1.5 text-sm font-semibold text-slate-600">
                                ({batch.variantName})
                              </span>
                            ) : null}
                          </h3>
                        </div>

                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-black ${getSlaBadgeClasses(
                            batch.slaTier,
                          )}`}
                          title="Món chờ lâu nhất trong lô"
                        >
                          <Clock3 size={12} />
                          {batch.oldestWaitMinutes}p
                        </span>
                      </div>

                      {/* Exact Modifier Tags shared by this batch */}
                      {batch.modifierTags.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-1">
                          {batch.modifierTags.map((tag, idx) => (
                            <span
                              key={`${batch.batchKey}-mod-${idx}`}
                              className="rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-xs font-bold text-[#0052a3]"
                            >
                              + {tag}
                            </span>
                          ))}
                        </div>
                      )}

                      {/* Exact Note shared by this batch */}
                      {batch.displayNote && (
                        <div className="mt-2.5 rounded-lg border border-amber-300 bg-amber-100 px-2.5 py-1.5 text-xs font-bold text-amber-950 break-words">
                          Ghi chú: {batch.displayNote}
                        </div>
                      )}

                      {/* Table Badges Breakdown */}
                      <div className="mt-3 border-t border-slate-200/80 pt-3">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                          Danh sách bàn ({batch.entries.length} dòng)
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {batch.entries.map((entry) => (
                            <span
                              key={entry.item.id}
                              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-bold ${
                                entry.item.status === "READY"
                                  ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                                  : entry.item.status === "PREPARING"
                                    ? "border-amber-300 bg-amber-50 text-amber-900"
                                    : "border-slate-200 bg-slate-50 text-slate-800"
                              }`}
                            >
                              <span>{getOrderLocation(entry.order)}</span>
                              <span className="font-black">x{entry.item.quantity}</span>
                              <span className="text-[10px] opacity-75">· {entry.waitMinutes}p</span>
                            </span>
                          ))}
                        </div>
                      </div>

                      {/* Batch Action Buttons */}
                      <div className="mt-4 grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={isBatchBusy || !oldestEntry}
                          onClick={() => {
                            if (!oldestEntry) return;
                            handleSetItemStatus(
                              oldestEntry.order.id,
                              oldestEntry.item.id,
                              nextStatus,
                            );
                          }}
                          title={
                            oldestEntry
                              ? `Cập nhật món cũ nhất (${getOrderLocation(oldestEntry.order)})`
                              : undefined
                          }
                          className={`rounded-xl px-3 py-2.5 text-xs font-black transition disabled:opacity-45 ${
                            hasCookable
                              ? "border border-[#0066cc] bg-blue-50 text-[#0052a3] hover:bg-blue-100"
                              : "border border-emerald-600 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                          }`}
                        >
                          {hasCookable ? "Xong 1 món" : "Ra 1 món"}
                        </button>
                        <button
                          type="button"
                          disabled={isBatchBusy || targetEntries.length === 0}
                          onClick={() =>
                            handleBumpMultiple(
                              targetEntries.map((e) => ({
                                orderId: e.order.id,
                                itemId: e.item.id,
                              })),
                              nextStatus,
                              hasCookable
                                ? `Đã báo xong ${targetEntries.length} dòng ${batch.productName}.`
                                : `Đã ra hết ${targetEntries.length} dòng ${batch.productName}.`,
                            )
                          }
                          className={`rounded-xl px-3 py-2.5 text-xs font-black text-white transition disabled:opacity-45 ${
                            hasCookable
                              ? "bg-[#0066cc] hover:bg-[#0052a3]"
                              : "bg-emerald-600 hover:bg-emerald-700"
                          }`}
                        >
                          {hasCookable
                            ? `Xong hết (${targetEntries.length})`
                            : `Ra hết (${targetEntries.length})`}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </main>

      {/* ===================== RECALL / UNDO DRAWER ===================== */}
      {recallOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/50 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-label="Danh sách món đã ra và khôi phục"
          onClick={(e) => {
            if (e.target === e.currentTarget) setRecallOpen(false);
          }}
        >
          <div className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <History size={18} className="text-[#0066cc]" />
                  Đã ra món / Recall ({servedItemsForRecall.length})
                </h2>
                <p className="text-xs text-slate-600">
                  Khôi phục các món bấm nhầm từ các bàn đang hoạt động
                </p>
              </div>
              <button
                type="button"
                aria-label="Đóng ngăn Recall"
                onClick={() => setRecallOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {servedItemsForRecall.length === 0 ? (
                <div className="py-12 text-center text-sm text-slate-500">
                  Chưa có món nào đã ra từ các đơn đang phục vụ.
                </div>
              ) : (
                servedItemsForRecall.map((entry) => {
                  const isBusy = Boolean(updatingIds[entry.item.id]);
                  return (
                    <div
                      key={entry.item.id}
                      className="rounded-xl border border-slate-200 bg-slate-50 p-3.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-black text-slate-900 break-words">
                            <span className="mr-1.5 inline-flex rounded bg-slate-800 px-1.5 py-0.5 text-xs text-white">
                              x{entry.item.quantity}
                            </span>
                            {entry.productName}
                            {entry.variantName ? (
                              <span className="ml-1 text-xs font-semibold text-slate-600">
                                ({entry.variantName})
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
                            <span className="rounded bg-blue-50 px-1.5 py-0.5 font-bold text-[#0066cc]">
                              {entry.location}
                            </span>
                            <span className="font-mono">
                              #{entry.order.id.slice(0, 8).toUpperCase()}
                            </span>
                          </div>
                        </div>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-black ${getStationBadgeClass(
                            entry.station,
                          )}`}
                        >
                          {entry.station}
                        </span>
                      </div>

                      {entry.modifierTags.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {entry.modifierTags.map((tag, idx) => (
                            <span
                              key={`${entry.item.id}-rmod-${idx}`}
                              className="rounded bg-white border border-slate-200 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700"
                            >
                              + {tag}
                            </span>
                          ))}
                        </div>
                      )}

                      {entry.item.note && (
                        <div className="mt-1.5 text-xs font-semibold text-amber-800">
                          Ghi chú: {entry.item.note}
                        </div>
                      )}

                      {canRecall ? (
                        <div className="mt-3 flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              handleRecallItem(entry.order.id, entry.item.id, "READY")
                            }
                            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0066cc] px-3 py-2 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-50 transition"
                          >
                            <RotateCcw size={13} />
                            Khôi phục (Recall)
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              handleRecallItem(entry.order.id, entry.item.id, "PREPARING")
                            }
                            className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-50 transition"
                          >
                            Về Đang làm
                          </button>
                        </div>
                      ) : (
                        <div className="mt-2 text-[11px] font-semibold text-slate-500">
                          Tài khoản không có quyền Recall (kds.write).
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================== 1-TAP 86'ING DRAWER ===================== */}
      {drawer86Open && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/50 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-label="Báo hết món (86)"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawer86Open(false);
          }}
        >
          <div className="flex h-full w-full max-w-lg flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <Ban size={18} className="text-rose-600" />
                  Báo hết món (86) — Đồng bộ tức thì POS &amp; QR
                </h2>
                <p className="text-xs text-slate-600">
                  Chạm 1 lần để khóa / mở bán biến thể món hoặc topping
                </p>
              </div>
              <button
                type="button"
                aria-label="Đóng ngăn Báo hết món"
                onClick={() => setDrawer86Open(false)}
                className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <div className="border-b border-slate-200 p-4 bg-slate-50">
              <div className="relative">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                />
                <input
                  type="search"
                  value={search86}
                  onChange={(e) => setSearch86(e.target.value)}
                  placeholder="Tìm tên món, biến thể, topping..."
                  className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0066cc] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {loadingMenu86 ? (
                <div className="py-10 text-center text-sm font-semibold text-slate-500">
                  Đang tải danh sách thực đơn...
                </div>
              ) : filteredMenu86.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  Không tìm thấy món phù hợp.
                </div>
              ) : (
                filteredMenu86.map((product) => {
                  const station = product.kitchenStation ?? product.station ?? "HOT";
                  return (
                    <div
                      key={product.id}
                      className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-black text-sm text-slate-900">{product.name}</div>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-black ${getStationBadgeClass(
                            station,
                          )}`}
                        >
                          {station}
                        </span>
                      </div>

                      {/* Variants */}
                      <div className="space-y-1.5">
                        {product.variants.map((variant) => {
                          const available = variant.isAvailable !== false;
                          const busy = Boolean(toggling86Ids[variant.id]);
                          return (
                            <div
                              key={variant.id}
                              className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-bold text-slate-800 truncate">
                                  {variant.name || "Mặc định"}{" "}
                                  <span className="font-mono text-[11px] text-slate-500">
                                    ({variant.sku})
                                  </span>
                                </div>
                              </div>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void handleToggle86("VARIANT", variant.id, !available)
                                }
                                className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-black transition disabled:opacity-50 ${
                                  available
                                    ? "bg-emerald-100 text-emerald-800 hover:bg-rose-600 hover:text-white"
                                    : "bg-rose-600 text-white hover:bg-emerald-600"
                                }`}
                              >
                                {busy ? "..." : available ? "Còn hàng" : "Tạm hết (86)"}
                              </button>
                            </div>
                          );
                        })}
                      </div>

                      {/* Modifier Options (if product has modifier groups) */}
                      {product.modifierGroups && product.modifierGroups.length > 0 && (
                        <div className="border-t border-slate-100 pt-2 space-y-2">
                          {product.modifierGroups.map((group) => (
                            <div key={group.id} className="space-y-1">
                              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                                Tùy chọn: {group.name}
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {group.options.map((opt) => {
                                  const available = opt.isAvailable !== false;
                                  const busy = Boolean(toggling86Ids[opt.id]);
                                  return (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        void handleToggle86("MODIFIER_OPTION", opt.id, !available)
                                      }
                                      className={`rounded-lg border px-2.5 py-1 text-xs font-bold transition disabled:opacity-50 ${
                                        available
                                          ? "border-emerald-200 bg-emerald-50 text-emerald-800 hover:border-rose-400 hover:bg-rose-50 hover:text-rose-700"
                                          : "border-rose-300 bg-rose-600 text-white hover:bg-emerald-600"
                                      }`}
                                    >
                                      {opt.name}: {available ? "Còn" : "Hết (86)"}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* KDS Settings Modal */}
      {settingsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSettingsOpen(false);
          }}
        >
          <div className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-black text-slate-900">Cài đặt hiển thị & SLA Bếp (KDS)</h3>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X size={16} />
              </button>
            </div>
            <div className="space-y-3 p-5 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700">Cảnh báo Vàng (phút)</label>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={warnMinutes}
                    onChange={(e) => setWarnMinutes(Math.max(1, Number(e.target.value) || 10))}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700">Quá hạn Đỏ SLA (phút)</label>
                  <input
                    type="number"
                    min={2}
                    max={120}
                    value={overdueMinutes}
                    onChange={(e) => setOverdueMinutes(Math.max(warnMinutes + 1, Number(e.target.value) || 20))}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 font-bold"
                  />
                </div>
              </div>
              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 p-3 font-bold text-slate-800">
                <span>Phóng to tên món trên thẻ Ưu tiên</span>
                <input
                  type="checkbox"
                  checked={largeCards}
                  onChange={(e) => setLargeCards(e.target.checked)}
                  className="h-4 w-4 accent-[#0066cc]"
                />
              </label>
            </div>
            <div className="flex justify-end border-t border-slate-200 bg-slate-50 px-5 py-3">
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="h-9 rounded-xl bg-[#0066cc] px-4 text-xs font-bold text-white"
              >
                Xong
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
