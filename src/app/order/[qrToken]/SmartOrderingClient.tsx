"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Socket } from "socket.io-client";
import {
  BellRing,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock3,
  CreditCard,
  Minus,
  Plus,
  QrCode,
  Receipt,
  RefreshCw,
  Search,
  ShoppingBag,
  Trash2,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";
import { computeOrderPricing } from "@/lib/pos/pricing";
import { joinOrder, joinTable, subscribeBfcacheResync } from "@/lib/socketClient";

type Station = "HOT" | "COLD" | "BAR";
type PaymentProviderChoice = "VIETQR" | "MOMO" | "VNPAY";
type ServiceRequestType =
  | "CALL_WAITER"
  | "REQUEST_BILL_CASH"
  | "REQUEST_BILL_CARD"
  | "REQUEST_BILL_VIETQR";

type ModifierOption = {
  id: string;
  name: string;
  extraPrice: number;
  isAvailable?: boolean;
  isDefault?: boolean;
};

type ModifierGroup = {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: ModifierOption[];
};

type MenuVariant = {
  id: string;
  name: string | null;
  sku: string;
  price: number;
  isAvailable?: boolean;
};

type MenuProduct = {
  id: string;
  name: string;
  description?: string | null;
  category: string;
  taxRate?: number;
  kitchenStation?: Station;
  station?: Station;
  variants: MenuVariant[];
  modifierGroups?: ModifierGroup[];
};

type BranchInfo = {
  id: string;
  name: string;
  currency?: string;
  taxRate: number;
  serviceChargeRate: number;
  serviceChargeTaxRate: number;
  taxInclusive: boolean;
  qrRequireStaffApproval: boolean;
};

type TableInfo = {
  id: string;
  name: string;
  group?: string;
  qrToken: string;
  branchId: string;
};

type OrderItemModifier = {
  id: string;
  modifierOptionId?: string | null;
  nameSnapshot: string;
  extraPriceSnapshot?: number;
};

type OrderItem = {
  id: string;
  quantity: number;
  unitPrice?: number;
  status: "PENDING" | "PREPARING" | "READY" | "SERVED" | "CANCELLED";
  note: string | null;
  itemModifiers?: OrderItemModifier[];
  variant: {
    id: string;
    name: string | null;
    sku: string;
    price?: number;
    product: {
      id: string;
      name: string;
      category?: string;
      kitchenStation?: Station;
      station?: Station;
    };
  };
};

type OrderPaymentSummary = {
  id: string;
  provider: string;
  status: "INITIATED" | "PENDING" | "SUCCEEDED" | "FAILED" | "REFUNDED" | string;
  amount: number;
  createdAt?: string;
};

type Order = {
  id: string;
  status: "PENDING" | "PREPARING" | "SERVED" | "COMPLETED" | "CANCELLED";
  paymentStatus: "UNPAID" | "PARTIAL" | "PAID";
  paymentMethod: string | null;
  totalAmount: number;
  debtAmount?: number;
  tableId: string | null;
  qrApprovedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
  items: OrderItem[];
  payments?: OrderPaymentSummary[];
};

type CartModifierSnapshot = {
  id: string;
  name: string;
  extraPrice: number;
};

type CartLine = {
  key: string;
  productId: string;
  productName: string;
  variantId: string;
  variantName: string | null;
  basePrice: number;
  taxRate: number;
  modifierIds: string[];
  modifiers: CartModifierSnapshot[];
  note: string;
  quantity: number;
};

type MenuAvailabilityEvent = {
  targetType: "VARIANT" | "MODIFIER_OPTION";
  targetId: string;
  isAvailable: boolean;
};

const ORDER_STATUS_VI: Record<Order["status"], string> = {
  PENDING: "Chờ chế biến",
  PREPARING: "Đang chế biến",
  SERVED: "Đã phục vụ",
  COMPLETED: "Hoàn tất",
  CANCELLED: "Đã hủy",
};

const ITEM_STATUS_VI: Record<OrderItem["status"], string> = {
  PENDING: "Chờ bếp",
  PREPARING: "Đang chế biến",
  READY: "Sẵn sàng",
  SERVED: "Đã phục vụ",
  CANCELLED: "Đã hủy",
};

const PAYMENT_STATUS_VI: Record<Order["paymentStatus"], string> = {
  UNPAID: "Chưa thanh toán",
  PARTIAL: "Thanh toán một phần",
  PAID: "Đã thanh toán",
};

const PAYMENT_METHOD_VI: Record<string, string> = {
  VIETQR: "Chuyển khoản VietQR",
  MOMO: "Ví MoMo",
  VNPAY: "VNPay",
  CASH: "Tiền mặt",
  CARD: "Thẻ ngân hàng",
  TRANSFER: "Chuyển khoản",
  DEBT: "Ghi nợ",
};

const STATION_VI: Record<Station, string> = {
  HOT: "Bếp nóng",
  COLD: "Bếp lạnh",
  BAR: "Quầy bar",
};

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .trim();
}

function normalizeNote(note: string): string {
  return note.trim().replace(/\s+/g, " ");
}

function buildCartLineKey(
  variantId: string,
  modifierIds: readonly string[],
  note: string,
): string {
  const sortedMods = [...modifierIds].sort().join(",");
  const normNote = normalizeNote(note).toLowerCase();
  return `${variantId}::${sortedMods}::${normNote}`;
}

function pickActiveOrder(orders: Order[] | undefined): Order | null {
  if (!Array.isArray(orders) || orders.length === 0) return null;
  const activeUnpaid = orders.find(
    (o) => o.status !== "CANCELLED" && o.status !== "COMPLETED" && o.paymentStatus !== "PAID",
  );
  if (activeUnpaid) return activeUnpaid;
  return null;
}

function computeOrderBalanceDue(order: Order | null): number {
  if (!order) return 0;
  const total = Math.max(0, Math.round(toNumber(order.totalAmount, 0)));
  if (order.paymentStatus === "PAID") return 0;
  const succeededSum = (order.payments ?? [])
    .filter((p) => p.status === "SUCCEEDED")
    .reduce((sum, p) => sum + Math.round(toNumber(p.amount, 0)), 0);
  return Math.max(0, total - succeededSum);
}

function hasFullOrderShape(payload: unknown): payload is Order {
  if (!payload || typeof payload !== "object") return false;
  const rec = payload as Record<string, unknown>;
  return typeof rec.id === "string" && rec.id.length > 0 && Array.isArray(rec.items);
}

function productNeedsPicker(product: MenuProduct): boolean {
  return (product.variants?.length ?? 0) > 1 || (product.modifierGroups?.length ?? 0) > 0;
}

function buildDefaultModifiersMap(product: MenuProduct): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const group of product.modifierGroups ?? []) {
    const defaults = group.options
      .filter((opt) => opt.isDefault === true && opt.isAvailable !== false)
      .map((opt) => opt.id);
    const maxCap = group.maxSelect >= 0 ? group.maxSelect : defaults.length;
    map[group.id] = defaults.slice(0, maxCap);
  }
  return map;
}

