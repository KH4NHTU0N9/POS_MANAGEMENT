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

