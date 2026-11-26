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

export default function AdminAuditPage() {
  const { withBranchParam } = useAdminBranch();

  const urlTab = useSyncExternalStore(
    subscribeUrlTab,
    getUrlTabSnapshot,
    getServerTabSnapshot,
  );
  const [selectedTab, setSelectedTab] = useState<AuditTab | null>(null);
  const activeTab: AuditTab = selectedTab ?? urlTab;

  const [fromDate, setFromDate] = useState<string>(() => getOffsetVnDate(6));
  const [toDate, setToDate] = useState<string>(() => getVnDateKey());
  const [actionFilter, setActionFilter] = useState<string>("");
  const [page, setPage] = useState<number>(1);
  const [refreshTick, setRefreshTick] = useState<number>(0);
  const pageSize = 25;

  const [data, setData] = useState<AuditApiResponse | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inspectLog, setInspectLog] = useState<AuditLogRow | null>(null);

  const requestUrl = useMemo(() => {
    const params = new URLSearchParams();
    params.set("tab", activeTab);
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));
    if (fromDate) params.set("from", fromDate);
    if (toDate) params.set("to", toDate);
    if (actionFilter.trim()) params.set("action", actionFilter.trim());
    return withBranchParam(`/api/admin/audit?${params.toString()}`);
  }, [actionFilter, activeTab, fromDate, page, pageSize, toDate, withBranchParam]);

  const requestKey = `${requestUrl}#${refreshTick}`;
  const loading = loadedKey !== requestKey;

  const triggerReload = useCallback(() => {
    setRefreshTick((prev) => prev + 1);
  }, []);

  const switchTab = useCallback((nextTab: AuditTab) => {
    setSelectedTab(nextTab);
    setPage(1);
    if (typeof window !== "undefined") {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set("tab", nextTab);
        window.history.replaceState(
          window.history.state,
          "",
          `${url.pathname}${url.search}${url.hash}`,
        );
      } catch {
        // Ignore history API errors
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    async function fetchAuditData() {
      try {
        const res = await fetch(requestUrl, {
          credentials: "include",
          cache: "no-store",
          signal: controller.signal,
        });

        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `Không thể tải dữ liệu kiểm toán (HTTP ${res.status})`);
        }

        const json = (await res.json()) as AuditApiResponse;
        if (!controller.signal.aborted) {
          setData(json);
          setError(null);
          setLoadedKey(requestKey);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "Đã xảy ra lỗi khi tải báo cáo kiểm toán.");
          setLoadedKey(requestKey);
        }
      }
    }

    void fetchAuditData();

    return () => {
      controller.abort();
    };
  }, [requestKey, requestUrl]);

  const applyPreset = (days: number | null) => {
    setPage(1);
    if (days === null) {
      setFromDate("");
      setToDate("");
    } else if (days === 0) {
      const today = getVnDateKey();
      setFromDate(today);
      setToDate(today);
    } else {
      setFromDate(getOffsetVnDate(days - 1));
      setToDate(getVnDateKey());
    }
  };

  const handleExportCsv = () => {
    if (!data) return;

    let headers: string[] = [];
    let rows: unknown[][] = [];

    if (activeTab === "print_anomalies") {
      headers = [
        "Thời gian in",
        "Chi nhánh",
        "Mã đơn",
        "Bàn",
        "Nhân viên in",
        "Lần in",
        "Tổng lúc in (VND)",
        "Tổng hiện tại (VND)",
        "Chênh lệch (VND)",
        "Trạng thái đơn",
        "Cảnh báo",
      ];
      rows = data.printAnomalies.map((r) => [
        formatDateTime(r.createdAt),
        r.branchName,
        r.orderCode,
        r.tableName,
        r.user?.name ?? "—",
        r.printSeq,
        r.orderTotalAtPrint,
        r.currentOrderTotal,
        r.varianceAmount,
        ORDER_STATUS_LABELS[r.orderStatus] ?? r.orderStatus,
        r.reasons.join("; "),
      ]);
    } else if (activeTab === "voids") {
      headers = [
        "Thời gian hủy",
        "Chi nhánh",
        "Mã đơn",
        "Bàn",
        "Món",
        "Biến thể",
        "SL",
        "Giá trị hủy (VND)",
        "Lý do hủy",
        "Hoàn kho",
        "Người hủy",
      ];
      rows = data.postSendVoids.map((r) => [
        formatDateTime(r.voidedAt),
        r.branchName,
        r.orderCode,
        r.tableName,
        r.productName,
        r.variantName ?? "Mặc định",
        r.quantity,
        r.voidedAmount,
        r.voidReason?.label ?? "Không có mã lý do",
        r.voidReason?.restoresInventory ? "Có" : "Không",
        r.voidedBy?.name ?? "—",
      ]);
    } else if (activeTab === "drawer") {
      headers = [
        "Thời gian",
        "Chi nhánh",
        "Loại sự kiện",
        "Số tiền (VND)",
        "Lý do",
        "Nhân viên",
        "Quản lý duyệt",
      ];
      rows = data.drawerEvents.map((r) => [
        formatDateTime(r.createdAt),
        r.branchName,
        DRAWER_EVENT_LABELS[r.type] ?? r.type,
        r.amount ?? "",
        r.reason ?? "",
        r.user?.name ?? "—",
        r.approvedBy?.name ?? "—",
      ]);
    } else if (activeTab === "shifts") {
      headers = [
        "Mở ca",
        "Đóng ca",
        "Chi nhánh",
        "Người mở",
        "Người chốt",
        "Tiền đầu ca",
        "Lý thuyết",
        "Thực đếm",
        "Chênh lệch",
        "Trạng thái",
        "Ghi chú",
      ];
      rows = data.shiftVariances.map((r) => [
        formatDateTime(r.openedAt),
        formatDateTime(r.closedAt),
        r.branchName,
        r.openedBy?.name ?? "—",
        r.closedBy?.name ?? "—",
        r.openingFloat,
        r.expectedCash ?? "",
        r.countedCash ?? "",
        r.cashVariance ?? "",
        SHIFT_STATUS_LABELS[r.status] ?? r.status,
        r.notes ?? "",
      ]);
    } else {
      headers = [
        "Thời gian",
        "Chi nhánh",
        "Nhân viên",
        "Hành động",
        "Đối tượng",
        "Mã đối tượng",
        "Địa chỉ IP",
      ];
      rows = data.auditLogs.map((r) => [
        formatDateTime(r.createdAt),
        r.branchName,
        r.user?.name ?? "Hệ thống",
        r.action,
        r.entity,
        r.entityId ?? "",
        r.ipAddress ?? "",
      ]);
    }

    const csvLines = [
      headers.map(escapeCsvCell).join(","),
      ...rows.map((row) => row.map(escapeCsvCell).join(",")),
    ];
    const blob = new Blob([`\uFEFF${csvLines.join("\r\n")}`], {
      type: "text/csv;charset=utf-8;",
    });
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = `kiem-toan-${activeTab}-${getVnDateKey()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(blobUrl);
  };

  const summary = data?.summary;
  const pagination = data?.pagination;

  const totalAlerts = useMemo(() => {
    if (!summary) return 0;
    return (
      summary.printAnomalyCount +
      summary.postSendVoidCount +
      summary.noSaleDrawerCount +
      summary.nonZeroVarianceShiftCount
    );
  }, [summary]);

  return (
    <AppShell
      title="Kiểm toán & Chống gian lận"
      subtitle="Giám sát chênh lệch in tạm tính, hủy món sau báo bếp, mở két không bán hàng, lệch ca thu ngân và nhật ký hệ thống."
      right={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={triggerReload}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            Làm mới
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!data || loading}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0066cc] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-60 transition"
          >
            <Download size={14} />
            Xuất CSV
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        {/* Summary Risk KPI Cards */}
        <section
          aria-label="Tổng quan cảnh báo kiểm toán"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
        >
          <button
            type="button"
            onClick={() => switchTab("print_anomalies")}
            className={`text-left rounded-2xl border p-4 shadow-xs transition hover:border-[#0066cc] ${
              (summary?.printAnomalyCount ?? 0) > 0
                ? "border-rose-200 bg-rose-50/40"
                : "border-slate-200 bg-white"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  In tạm tính vs Thanh toán
                </div>
                <div
                  className={`mt-1.5 text-2xl font-black ${
                    (summary?.printAnomalyCount ?? 0) > 0 ? "text-rose-700" : "text-slate-900"
                  }`}
                >
                  {(summary?.printAnomalyCount ?? 0).toLocaleString("vi-VN")} cảnh báo
                </div>
              </div>
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-700">
                <Printer size={19} />
              </div>
            </div>
            <div className="mt-2 text-xs font-semibold text-slate-600">
              In lại tạm tính, đổi tiền sau in hoặc hủy đơn sau in
            </div>
          </button>

          <button
            type="button"
            onClick={() => switchTab("voids")}
            className={`text-left rounded-2xl border p-4 shadow-xs transition hover:border-[#0066cc] ${
              (summary?.postSendVoidCount ?? 0) > 0
                ? "border-amber-200 bg-amber-50/40"
                : "border-slate-200 bg-white"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Hủy món sau báo bếp
                </div>
                <div
                  className={`mt-1.5 text-2xl font-black ${
                    (summary?.postSendVoidCount ?? 0) > 0 ? "text-amber-800" : "text-slate-900"
                  }`}
                >
                  {(summary?.postSendVoidCount ?? 0).toLocaleString("vi-VN")} lượt
                </div>
              </div>
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-800">
                <Trash2 size={19} />
              </div>
            </div>
            <div className="mt-2 text-xs font-semibold text-amber-800">
              Tổng giá trị hủy: {formatVnd(summary?.postSendVoidTotalAmount ?? 0)}
            </div>
          </button>

          <button
            type="button"
            onClick={() => switchTab("drawer")}
            className={`text-left rounded-2xl border p-4 shadow-xs transition hover:border-[#0066cc] ${
              (summary?.noSaleDrawerCount ?? 0) > 0
                ? "border-orange-200 bg-orange-50/40"
                : "border-slate-200 bg-white"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Mở két không bán hàng
                </div>
                <div
                  className={`mt-1.5 text-2xl font-black ${
                    (summary?.noSaleDrawerCount ?? 0) > 0 ? "text-orange-700" : "text-slate-900"
                  }`}
                >
                  {(summary?.noSaleDrawerCount ?? 0).toLocaleString("vi-VN")} lần
                </div>
              </div>
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-100 text-orange-700">
                <Vault size={19} />
              </div>
            </div>
            <div className="mt-2 text-xs font-semibold text-slate-600">
              Sự kiện két rủi ro (No-Sale/Chi/Nộp):{" "}
              {(summary?.riskDrawerEventCount ?? 0).toLocaleString("vi-VN")}
            </div>
          </button>

          <button
            type="button"
            onClick={() => switchTab("shifts")}
            className={`text-left rounded-2xl border p-4 shadow-xs transition hover:border-[#0066cc] ${
              Math.round(toNumber(summary?.totalShiftVariance, 0)) < 0
                ? "border-rose-200 bg-rose-50/40"
                : Math.round(toNumber(summary?.totalShiftVariance, 0)) > 0
                  ? "border-amber-200 bg-amber-50/30"
                  : "border-emerald-200 bg-white"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Tổng chênh lệch ca
                </div>
                <div
                  className={`mt-1.5 text-2xl font-black ${
                    toNumber(summary?.totalShiftVariance, 0) < 0
                      ? "text-rose-700"
                      : toNumber(summary?.totalShiftVariance, 0) > 0
                        ? "text-amber-800"
                        : "text-emerald-700"
                  }`}
                >
                  {formatVnd(summary?.totalShiftVariance ?? 0)}
                </div>
              </div>
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#0066cc]">
                <Scale size={19} />
              </div>
            </div>
            <div className="mt-2 text-xs font-semibold text-slate-600">
              {(summary?.nonZeroVarianceShiftCount ?? 0).toLocaleString("vi-VN")} /{" "}
              {(summary?.closedShiftCount ?? 0).toLocaleString("vi-VN")} ca có chênh lệch
            </div>
          </button>
        </section>

        {/* Filter Bar */}
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Từ ngày
                </label>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => {
                    setFromDate(e.target.value);
                    setPage(1);
                  }}
                  className="mt-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 focus:border-[#0066cc] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Đến ngày
                </label>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => {
                    setToDate(e.target.value);
                    setPage(1);
                  }}
                  className="mt-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 focus:border-[#0066cc] focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => applyPreset(0)}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  Hôm nay
                </button>
                <button
                  type="button"
                  onClick={() => applyPreset(7)}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  7 ngày
                </button>
                <button
                  type="button"
                  onClick={() => applyPreset(30)}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  30 ngày
                </button>
                <button
                  type="button"
                  onClick={() => applyPreset(null)}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  Tất cả
                </button>
              </div>
            </div>

            {activeTab === "logs" && (
              <div className="relative min-w-[240px] flex-1 sm:max-w-xs">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                />
                <input
                  type="search"
                  value={actionFilter}
                  onChange={(e) => {
                    setActionFilter(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Lọc theo hành động hoặc đối tượng..."
                  className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-[#0066cc] focus:outline-none"
                />
              </div>
            )}
          </div>

          {/* Tab Strip */}
          <div
            role="tablist"
            aria-label="Danh mục kiểm toán"
            className="mt-4 flex items-center gap-1.5 overflow-x-auto border-t border-slate-100 pt-3 no-scrollbar"
          >
            {TAB_CONFIG.map((t) => {
              const Icon = t.icon;
              const isActive = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  role="tab"
                  type="button"
                  aria-selected={isActive}
                  onClick={() => switchTab(t.id)}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                    isActive
                      ? "bg-[#0066cc] text-white shadow-xs"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  <Icon size={14} />
                  {t.label}
                </button>
              );
            })}
          </div>
        </section>

        {/* Error Alert */}
        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle size={16} className="shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={triggerReload}
              className="rounded-xl bg-rose-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-800"
            >
              Thử lại
            </button>
          </div>
        )}

        {/* Loading State */}
        {loading && !data ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm font-semibold text-slate-500 animate-pulse">
            Đang tải dữ liệu kiểm toán từ máy chủ...
          </div>
        ) : null}

        {/* OVERVIEW TAB */}
        {data && activeTab === "overview" && (
          <div className="space-y-6">
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Tình trạng tuân thủ vận hành
                  </h2>
                  <p className="text-xs text-slate-600">
                    Tổng hợp các dấu hiệu gian lận phổ biến (in tạm tính nhiều lần, hủy món sau báo
                    bếp, mở két không bán hàng, lệch tiền ca và phê duyệt vượt quyền).
                  </p>
                </div>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${
                    totalAlerts > 0
                      ? "bg-rose-100 text-rose-700"
                      : "bg-emerald-100 text-emerald-700"
                  }`}
                >
                  <ShieldAlert size={14} />
                  {totalAlerts > 0
                    ? `${totalAlerts.toLocaleString("vi-VN")} sự kiện cần rà soát`
                    : "Hệ thống vận hành bình thường"}
                </span>
              </div>

              <div className="mt-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Recent Print Anomalies */}
                <div className="rounded-xl border border-slate-200 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900">
                      Cảnh báo in tạm tính gần đây
                    </h3>
                    <button
                      type="button"
                      onClick={() => switchTab("print_anomalies")}
                      className="text-xs font-bold text-[#0066cc] hover:underline"
                    >
                      Xem tất cả
                    </button>
                  </div>
                  {data.printAnomalies.length === 0 ? (
                    <p className="mt-3 text-xs text-slate-500">
                      Không có cảnh báo chênh lệch in tạm tính trong khoảng thời gian này.
                    </p>
                  ) : (
                    <ul className="mt-3 divide-y divide-slate-100">
                      {data.printAnomalies.slice(0, 5).map((item) => (
                        <li key={item.id} className="py-2.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-slate-900">
                              Đơn #{item.orderCode} • {item.tableName}
                            </span>
                            <span className="font-bold text-rose-700">
                              Lần in #{item.printSeq}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-slate-600">
                            <span>{item.reasons.join(" • ")}</span>
                            <span className="font-semibold text-slate-800">
                              {formatVnd(item.orderTotalAtPrint)} → {formatVnd(item.currentOrderTotal)}
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Recent Override Approvals */}
                <div className="rounded-xl border border-slate-200 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                      <KeyRound size={15} className="text-[#0066cc]" />
                      Phê duyệt vượt quyền (PIN Quản lý)
                    </h3>
                    <span className="text-xs font-semibold text-slate-500">
                      {(summary?.overrideCount ?? 0).toLocaleString("vi-VN")} lượt
                    </span>
                  </div>
                  {data.overrideApprovals.length === 0 ? (
                    <p className="mt-3 text-xs text-slate-500">
                      Chưa ghi nhận lượt phê duyệt vượt quyền nào trong khoảng thời gian này.
                    </p>
                  ) : (
                    <ul className="mt-3 divide-y divide-slate-100">
                      {data.overrideApprovals.slice(0, 5).map((ov) => (
                        <li key={ov.id} className="py-2.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-slate-900">
                              {OVERRIDE_ACTION_LABELS[ov.action] ?? ov.action}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                                ov.usedAt
                                  ? "bg-emerald-50 text-emerald-700"
                                  : "bg-amber-50 text-amber-800"
                              }`}
                            >
                              {ov.usedAt ? "Đã sử dụng" : "Chưa sử dụng"}
                            </span>
                          </div>
                          <div className="mt-1 text-slate-600">
                            Yêu cầu: <strong>{ov.requestedBy?.name ?? "—"}</strong> → Duyệt:{" "}
                            <strong>{ov.approvedBy?.name ?? "—"}</strong>
                          </div>
                          <div className="mt-0.5 text-slate-500">
                            Lý do: {ov.reason} • {formatDateTime(ov.createdAt)}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Recent Post-Send Voids */}
                <div className="rounded-xl border border-slate-200 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900">Hủy món sau báo bếp gần đây</h3>
                    <button
                      type="button"
                      onClick={() => switchTab("voids")}
                      className="text-xs font-bold text-[#0066cc] hover:underline"
                    >
                      Xem tất cả
                    </button>
                  </div>
                  {data.postSendVoids.length === 0 ? (
                    <p className="mt-3 text-xs text-slate-500">
                      Không có lượt hủy món sau báo bếp nào trong khoảng thời gian này.
                    </p>
                  ) : (
                    <ul className="mt-3 divide-y divide-slate-100">
                      {data.postSendVoids.slice(0, 5).map((v) => (
                        <li key={v.id} className="py-2.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-slate-900">
                              {v.quantity}× {v.productName}
                              {v.variantName ? ` (${v.variantName})` : ""}
                            </span>
                            <span className="font-bold text-amber-800">
                              {formatVnd(v.voidedAmount)}
                            </span>
                          </div>
                          <div className="mt-1 text-slate-600">
                            Đơn #{v.orderCode} • {v.voidReason?.label ?? "Chưa phân loại lý do"} •{" "}
                            {v.voidedBy?.name ?? "—"}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Recent Drawer Events */}
                <div className="rounded-xl border border-slate-200 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900">Sự kiện két tiền mặt gần đây</h3>
                    <button
                      type="button"
                      onClick={() => switchTab("drawer")}
                      className="text-xs font-bold text-[#0066cc] hover:underline"
                    >
                      Xem tất cả
                    </button>
                  </div>
                  {data.drawerEvents.length === 0 ? (
                    <p className="mt-3 text-xs text-slate-500">
                      Chưa ghi nhận thao tác mở két nào trong khoảng thời gian này.
                    </p>
                  ) : (
                    <ul className="mt-3 divide-y divide-slate-100">
                      {data.drawerEvents.slice(0, 5).map((ev) => (
                        <li key={ev.id} className="py-2.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`font-bold ${
                                ev.type === "NO_SALE" ? "text-rose-700" : "text-slate-900"
                              }`}
                            >
                              {DRAWER_EVENT_LABELS[ev.type] ?? ev.type}
                            </span>
                            <span className="font-semibold text-slate-700">
                              {ev.amount !== null ? formatVnd(ev.amount) : "—"}
                            </span>
                          </div>
                          <div className="mt-1 text-slate-600">
                            {ev.user?.name ?? "—"}
                            {ev.approvedBy ? ` (Duyệt: ${ev.approvedBy.name})` : ""} •{" "}
                            {ev.reason || "Không có ghi chú"}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* PRINT ANOMALIES TAB */}
        {data && activeTab === "print_anomalies" && (
          <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider">
                  <tr>
                    <th className="px-4 py-3 font-bold">Thời gian</th>
                    <th className="px-4 py-3 font-bold">Đơn hàng / Bàn</th>
                    <th className="px-4 py-3 font-bold">Nhân viên in</th>
                    <th className="px-4 py-3 font-bold text-center">Lần in</th>
                    <th className="px-4 py-3 font-bold text-right">Tổng lúc in</th>
                    <th className="px-4 py-3 font-bold text-right">Tổng hiện tại</th>
                    <th className="px-4 py-3 font-bold text-right">Chênh lệch</th>
                    <th className="px-4 py-3 font-bold">Trạng thái</th>
                    <th className="px-4 py-3 font-bold">Cảnh báo rủi ro</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.printAnomalies.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-10 text-center text-slate-500 font-medium">
                        Không phát hiện bất thường in tạm tính trong kỳ lọc.
                      </td>
                    </tr>
                  ) : (
                    data.printAnomalies.map((row) => (
                      <tr key={row.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                          {formatDateTime(row.createdAt)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900">#{row.orderCode}</div>
                          <div className="text-slate-500">
                            {row.tableName} • {row.branchName}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">
                            {row.user?.name ?? "—"}
                          </div>
                          {row.approvedBy && (
                            <div className="text-[11px] text-emerald-700">
                              Duyệt: {row.approvedBy.name}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-0.5 font-bold ${
                              row.printSeq >= 2
                                ? "bg-rose-100 text-rose-700"
                                : "bg-slate-100 text-slate-700"
                            }`}
                          >
                            #{row.printSeq}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-700 whitespace-nowrap">
                          {formatVnd(row.orderTotalAtPrint)}
                        </td>
                        <td className="px-4 py-3 text-right font-bold text-slate-900 whitespace-nowrap">
                          {formatVnd(row.currentOrderTotal)}
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-bold whitespace-nowrap ${
                            row.varianceAmount < 0
                              ? "text-rose-700"
                              : row.varianceAmount > 0
                                ? "text-amber-700"
                                : "text-slate-600"
                          }`}
                        >
                          {formatVnd(row.varianceAmount)}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="font-semibold text-slate-800">
                            {ORDER_STATUS_LABELS[row.orderStatus] ?? row.orderStatus}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {PAY_STATUS_LABELS[row.paymentStatus] ?? row.paymentStatus}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-1">
                            {row.reasons.map((reason) => (
                              <span
                                key={reason}
                                className="inline-flex rounded-lg bg-rose-50 border border-rose-200 px-2 py-0.5 text-[11px] font-bold text-rose-700"
                              >
                                {reason}
                              </span>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* POST-SEND VOIDS TAB */}
        {data && activeTab === "voids" && (
          <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider">
                  <tr>
                    <th className="px-4 py-3 font-bold">Thời gian hủy</th>
                    <th className="px-4 py-3 font-bold">Đơn hàng / Bàn</th>
                    <th className="px-4 py-3 font-bold">Món bị hủy</th>
                    <th className="px-4 py-3 font-bold text-center">SL</th>
                    <th className="px-4 py-3 font-bold text-right">Giá trị hủy</th>
                    <th className="px-4 py-3 font-bold">Lý do & Kho</th>
                    <th className="px-4 py-3 font-bold">Người thực hiện</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.postSendVoids.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-slate-500 font-medium">
                        Không có món bị hủy sau khi báo bếp trong kỳ lọc.
                      </td>
                    </tr>
                  ) : (
                    data.postSendVoids.map((row) => (
                      <tr key={row.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                          {formatDateTime(row.voidedAt)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900">#{row.orderCode}</div>
                          <div className="text-slate-500">
                            {row.tableName} • {row.branchName}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900">{row.productName}</div>
                          <div className="text-slate-500">
                            {row.variantName ? `${row.variantName} • ` : ""}SKU: {row.sku}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-center font-bold text-slate-900">
                          {row.quantity}
                        </td>
                        <td className="px-4 py-3 text-right font-bold text-rose-700 whitespace-nowrap">
                          {formatVnd(row.voidedAmount)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-800">
                            {row.voidReason?.label ?? "Không có mã lý do"}
                          </div>
                          <div className="mt-0.5 flex flex-wrap gap-1">
                            <span
                              className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                row.voidReason?.restoresInventory
                                  ? "bg-emerald-50 text-emerald-700"
                                  : "bg-amber-50 text-amber-800"
                              }`}
                            >
                              {row.voidReason?.restoresInventory
                                ? "Đã hoàn tồn kho"
                                : "Ghi nhận hao hụt"}
                            </span>
                            {row.note && (
                              <span className="text-[11px] text-slate-500">({row.note})</span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-semibold text-slate-800">
                          {row.voidedBy?.name ?? "—"}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* CASH DRAWER EVENTS TAB */}
        {data && activeTab === "drawer" && (
          <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider">
                  <tr>
                    <th className="px-4 py-3 font-bold">Thời gian</th>
                    <th className="px-4 py-3 font-bold">Chi nhánh</th>
                    <th className="px-4 py-3 font-bold">Loại sự kiện</th>
                    <th className="px-4 py-3 font-bold text-right">Số tiền</th>
                    <th className="px-4 py-3 font-bold">Lý do</th>
                    <th className="px-4 py-3 font-bold">Nhân viên</th>
                    <th className="px-4 py-3 font-bold">Quản lý duyệt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.drawerEvents.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-slate-500 font-medium">
                        Chưa ghi nhận sự kiện két tiền mặt nào trong kỳ lọc.
                      </td>
                    </tr>
                  ) : (
                    data.drawerEvents.map((row) => (
                      <tr
                        key={row.id}
                        className={row.type === "NO_SALE" ? "bg-rose-50/40 hover:bg-rose-50/70" : "hover:bg-slate-50/70"}
                      >
                        <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                          {formatDateTime(row.createdAt)}
                        </td>
                        <td className="px-4 py-3 font-semibold text-slate-700">
                          {row.branchName}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-0.5 font-bold ${
                              row.type === "NO_SALE"
                                ? "bg-rose-100 text-rose-700"
                                : row.type === "PAY_OUT" || row.type === "CASH_DROP"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-slate-100 text-slate-700"
                            }`}
                          >
                            {DRAWER_EVENT_LABELS[row.type] ?? row.type}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-bold text-slate-900 whitespace-nowrap">
                          {row.amount !== null ? formatVnd(row.amount) : "—"}
                        </td>
                        <td className="px-4 py-3 text-slate-700">{row.reason || "—"}</td>
                        <td className="px-4 py-3 font-semibold text-slate-900">
                          {row.user?.name ?? "—"}
                        </td>
                        <td className="px-4 py-3 font-semibold text-emerald-700">
                          {row.approvedBy?.name ?? "—"}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* SHIFT VARIANCES TAB */}
        {data && activeTab === "shifts" && (
          <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider">
                  <tr>
                    <th className="px-4 py-3 font-bold">Thời gian ca</th>
                    <th className="px-4 py-3 font-bold">Chi nhánh</th>
                    <th className="px-4 py-3 font-bold">Nhân sự ca</th>
                    <th className="px-4 py-3 font-bold text-right">Đầu ca</th>
                    <th className="px-4 py-3 font-bold text-right">Tiền lý thuyết</th>
                    <th className="px-4 py-3 font-bold text-right">Tiền thực đếm</th>
                    <th className="px-4 py-3 font-bold text-right">Chênh lệch</th>
                    <th className="px-4 py-3 font-bold">Trạng thái</th>
                    <th className="px-4 py-3 font-bold">Ghi chú</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.shiftVariances.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-10 text-center text-slate-500 font-medium">
                        Chưa có ca thu ngân nào được đóng trong kỳ lọc.
                      </td>
                    </tr>
                  ) : (
                    data.shiftVariances.map((row) => {
                      const variance = toNumber(row.cashVariance, 0);
                      return (
                        <tr key={row.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                            <div>Mở: {formatDateTime(row.openedAt)}</div>
                            <div className="font-semibold text-slate-800">
                              Chốt: {formatDateTime(row.closedAt)}
                            </div>
                          </td>
                          <td className="px-4 py-3 font-semibold text-slate-700">
                            {row.branchName}
                          </td>
                          <td className="px-4 py-3">
                            <div>Mở: {row.openedBy?.name ?? "—"}</div>
                            <div className="text-slate-500">
                              Chốt: {row.closedBy?.name ?? "—"}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap text-slate-700">
                            {formatVnd(row.openingFloat)}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap font-semibold text-slate-800">
                            {row.expectedCash !== null ? formatVnd(row.expectedCash) : "—"}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap font-semibold text-slate-900">
                            {row.countedCash !== null ? formatVnd(row.countedCash) : "—"}
                          </td>
                          <td
                            className={`px-4 py-3 text-right whitespace-nowrap font-black ${
                              variance < 0
                                ? "text-rose-700"
                                : variance > 0
                                  ? "text-amber-700"
                                  : "text-emerald-700"
                            }`}
                          >
                            {row.cashVariance !== null ? formatVnd(variance) : "—"}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span
                              className={`inline-flex rounded-full px-2.5 py-0.5 font-bold ${
                                row.status === "REVIEWED"
                                  ? "bg-emerald-100 text-emerald-700"
                                  : "bg-blue-50 text-[#0066cc]"
                              }`}
                            >
                              {SHIFT_STATUS_LABELS[row.status] ?? row.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-slate-600 max-w-[200px] truncate" title={row.notes ?? ""}>
                            {row.notes || "—"}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* AUDIT LOGS TAB */}
        {data && activeTab === "logs" && (
          <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider">
                  <tr>
                    <th className="px-4 py-3 font-bold">Thời gian</th>
                    <th className="px-4 py-3 font-bold">Chi nhánh</th>
                    <th className="px-4 py-3 font-bold">Nhân viên</th>
                    <th className="px-4 py-3 font-bold">Hành động</th>
                    <th className="px-4 py-3 font-bold">Đối tượng</th>
                    <th className="px-4 py-3 font-bold">IP</th>
                    <th className="px-4 py-3 font-bold text-right">Dữ liệu</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.auditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-slate-500 font-medium">
                        Không tìm thấy bản ghi nhật ký hệ thống nào khớp điều kiện lọc.
                      </td>
                    </tr>
                  ) : (
                    data.auditLogs.map((row) => (
                      <tr key={row.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                          {formatDateTime(row.createdAt)}
                        </td>
                        <td className="px-4 py-3 text-slate-700">{row.branchName}</td>
                        <td className="px-4 py-3 font-semibold text-slate-900">
                          {row.user?.name ?? "Hệ thống"}
                        </td>
                        <td className="px-4 py-3">
                          <code className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-800">
                            {row.action}
                          </code>
                        </td>
                        <td className="px-4 py-3 text-slate-700">
                          <span className="font-semibold">{row.entity}</span>
                          {row.entityId && (
                            <span className="ml-1.5 font-mono text-[11px] text-slate-500">
                              {row.entityId.slice(0, 12)}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-500">
                          {row.ipAddress || "—"}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => setInspectLog(row)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-bold text-[#0066cc] hover:bg-blue-50"
                          >
                            <Eye size={13} />
                            Chi tiết
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Pagination Bar (shown on tabbed list views) */}
        {data && activeTab !== "overview" && pagination && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-xs shadow-xs">
            <div className="font-semibold text-slate-600">
              Trang <span className="font-black text-slate-900">{pagination.page}</span> /{" "}
              <span className="font-black text-slate-900">{pagination.totalPages}</span> • Tổng{" "}
              <span className="font-black text-slate-900">
                {pagination.total.toLocaleString("vi-VN")}
              </span>{" "}
              bản ghi
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={pagination.page <= 1 || loading}
                onClick={() => setPage((prev) => Math.max(1, prev - 1))}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <ChevronLeft size={14} />
                Trang trước
              </button>
              <button
                type="button"
                disabled={pagination.page >= pagination.totalPages || loading}
                onClick={() => setPage((prev) => Math.min(pagination.totalPages, prev + 1))}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Trang sau
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* AuditLog JSON Detail Modal */}
      {inspectLog && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Chi tiết bản ghi nhật ký"
          className="fixed inset-0 z-[80] flex items-center justify-center p-4"
        >
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
            onClick={() => setInspectLog(null)}
          />
          <div className="relative z-10 w-full max-w-3xl max-h-[85vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-lg font-black text-slate-900">Chi tiết nhật ký kiểm toán</h2>
                <p className="mt-0.5 text-xs text-slate-600">
                  {inspectLog.action} • {inspectLog.entity}
                  {inspectLog.entityId ? ` (${inspectLog.entityId})` : ""} •{" "}
                  {formatDateTime(inspectLog.createdAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectLog(null)}
                aria-label="Đóng hộp thoại"
                className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="rounded-xl bg-slate-50 p-3 border border-slate-200">
                <div className="text-[11px] font-bold uppercase text-slate-500">Nhân viên</div>
                <div className="mt-1 font-bold text-slate-900">
                  {inspectLog.user?.name ?? "Hệ thống"}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 p-3 border border-slate-200">
                <div className="text-[11px] font-bold uppercase text-slate-500">Chi nhánh</div>
                <div className="mt-1 font-bold text-slate-900">{inspectLog.branchName}</div>
              </div>
              <div className="rounded-xl bg-slate-50 p-3 border border-slate-200">
                <div className="text-[11px] font-bold uppercase text-slate-500">Địa chỉ IP</div>
                <div className="mt-1 font-mono font-bold text-slate-900">
                  {inspectLog.ipAddress || "—"}
                </div>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Giá trị trước (oldValue)
                </div>
                <pre className="mt-1.5 max-h-64 overflow-auto rounded-xl border border-slate-200 bg-slate-950 p-3 text-[11px] text-slate-100">
                  {inspectLog.oldValue !== null && inspectLog.oldValue !== undefined
                    ? JSON.stringify(inspectLog.oldValue, null, 2)
                    : "null"}
                </pre>
              </div>
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Giá trị sau (newValue)
                </div>
                <pre className="mt-1.5 max-h-64 overflow-auto rounded-xl border border-slate-200 bg-slate-950 p-3 text-[11px] text-emerald-200">
                  {inspectLog.newValue !== null && inspectLog.newValue !== undefined
                    ? JSON.stringify(inspectLog.newValue, null, 2)
                    : "null"}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
