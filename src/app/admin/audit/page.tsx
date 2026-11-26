"use client";

import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FileSearch,
  KeyRound,
  Printer,
  RefreshCw,
  Scale,
  Search,
  ShieldAlert,
  Trash2,
  Vault,
  X,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type AuditTab = "overview" | "print_anomalies" | "voids" | "drawer" | "shifts" | "logs";

type ActorInfo = {
  id: string;
  name: string;
  email: string | null;
  phone: string;
};

type PrintAnomalyRow = {
  id: string;
  orderId: string;
  orderCode: string;
  branchId: string;
  branchName: string;
  tableName: string;
  printType: string;
  printSeq: number;
  orderTotalAtPrint: number;
  currentOrderTotal: number;
  varianceAmount: number;
  orderStatus: string;
  paymentStatus: string;
  channel: string;
  isMultiPreBill: boolean;
  hasTotalVariance: boolean;
  isCancelledAfterPrint: boolean;
  reasons: string[];
  user: ActorInfo | null;
  approvedBy: ActorInfo | null;
  createdAt: string;
};

type PostSendVoidRow = {
  id: string;
  orderId: string;
  orderCode: string;
  branchId: string;
  branchName: string;
  tableName: string;
  productName: string;
  variantName: string | null;
  sku: string;
  quantity: number;
  unitPrice: number;
  voidedAmount: number;
  note: string | null;
  voidReason: {
    id: string;
    code: string;
    label: string;
    restoresInventory: boolean;
    requiresManagerPin: boolean;
  } | null;
  voidedBy: ActorInfo | null;
  voidedAt: string;
  createdAt: string;
};

type DrawerEventRow = {
  id: string;
  shiftId: string;
  branchId: string;
  branchName: string;
  type: string;
  isRiskEvent: boolean;
  reason: string | null;
  amount: number | null;
  user: ActorInfo | null;
  approvedBy: ActorInfo | null;
  createdAt: string;
};

type ShiftVarianceRow = {
  id: string;
  branchId: string;
  branchName: string;
  status: string;
  openingFloat: number;
  expectedCash: number | null;
  countedCash: number | null;
  cashVariance: number | null;
  notes: string | null;
  openedBy: ActorInfo | null;
  closedBy: ActorInfo | null;
  openedAt: string;
  closedAt: string | null;
};

type AuditLogRow = {
  id: string;
  branchId: string | null;
  branchName: string;
  action: string;
  entity: string;
  entityId: string | null;
  oldValue: unknown;
  newValue: unknown;
  ipAddress: string | null;
  user: ActorInfo | null;
  createdAt: string;
};

type OverrideApprovalRow = {
  id: string;
  branchId: string;
  branchName: string;
  action: string;
  resourceType: string;
  resourceId: string;
  reason: string;
  requestedBy: ActorInfo | null;
  approvedBy: ActorInfo | null;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
};

type AuditApiResponse = {
  tab: AuditTab;
  branchId: string;
  summary: {
    printAnomalyCount: number;
    postSendVoidCount: number;
    postSendVoidTotalAmount: number;
    noSaleDrawerCount: number;
    riskDrawerEventCount: number;
    totalShiftVariance: number;
    closedShiftCount: number;
    nonZeroVarianceShiftCount: number;
    overrideCount: number;
    auditLogTotal: number;
  };
  printAnomalies: PrintAnomalyRow[];
  postSendVoids: PostSendVoidRow[];
  drawerEvents: DrawerEventRow[];
  shiftVariances: ShiftVarianceRow[];
  overrideApprovals: OverrideApprovalRow[];
  auditLogs: AuditLogRow[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
};

const VALID_TABS = new Set<AuditTab>([
  "overview",
  "print_anomalies",
  "voids",
  "drawer",
  "shifts",
  "logs",
]);

const TAB_CONFIG: ReadonlyArray<{
  id: AuditTab;
  label: string;
  icon: React.ComponentType<{ size?: number }>;
}> = [
  { id: "overview", label: "Tổng quan rủi ro", icon: ShieldAlert },
  { id: "print_anomalies", label: "In tạm tính bất thường", icon: Printer },
  { id: "voids", label: "Hủy món sau bếp", icon: Trash2 },
  { id: "drawer", label: "Mở két tiền mặt", icon: Vault },
  { id: "shifts", label: "Chênh lệch ca", icon: Scale },
  { id: "logs", label: "Nhật ký hệ thống", icon: FileSearch },
];

const ORDER_STATUS_LABELS: Record<string, string> = {
  PENDING: "Chờ xử lý",
  PREPARING: "Đang chế biến",
  SERVED: "Đã phục vụ",
  COMPLETED: "Hoàn thành",
  CANCELLED: "Đã hủy",
};

const PAY_STATUS_LABELS: Record<string, string> = {
  UNPAID: "Chưa thanh toán",
  PARTIAL: "Trả một phần",
  PAID: "Đã thanh toán",
};

const DRAWER_EVENT_LABELS: Record<string, string> = {
  OPEN_SALE: "Mở két bán hàng",
  NO_SALE: "Mở két không bán hàng",
  PAY_IN: "Nạp tiền vào két",
  PAY_OUT: "Chi tiền từ két",
  CASH_DROP: "Nộp két về quỹ",
};

const SHIFT_STATUS_LABELS: Record<string, string> = {
  OPEN: "Đang mở ca",
  CLOSED: "Đã chốt ca",
  REVIEWED: "Đã kiểm duyệt",
};

const OVERRIDE_ACTION_LABELS: Record<string, string> = {
  DISCOUNT_OVERRIDE: "Duyệt chiết khấu vượt ngưỡng",
  ITEM_VOID: "Duyệt hủy món sau báo bếp",
  PRICE_OVERRIDE: "Duyệt sửa đơn giá",
  PAID_REFUND: "Duyệt hoàn tiền hóa đơn",
  NO_SALE_DRAWER: "Duyệt mở két không bán hàng",
  REPRINT_OVERRIDE: "Duyệt in lại hóa đơn",
  CANCEL_ORDER: "Duyệt hủy đơn hàng",
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function subscribeUrlTab(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("popstate", callback);
  return () => window.removeEventListener("popstate", callback);
}

function getUrlTabSnapshot(): AuditTab {
  if (typeof window === "undefined") return "overview";
  const raw = new URLSearchParams(window.location.search).get("tab");
  return raw && VALID_TABS.has(raw as AuditTab) ? (raw as AuditTab) : "overview";
}

function getServerTabSnapshot(): AuditTab {
  return "overview";
}

function getOffsetVnDate(daysAgo: number): string {
  const d = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
  return getVnDateKey(d);
}

