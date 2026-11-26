"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BarChart3,
  CreditCard,
  Download,
  FileSpreadsheet,
  Filter,
  Globe,
  Loader2,
  Package,
  RefreshCw,
  Scale,
  Search,
  Table as TableIcon,
  TrendingUp,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber, type DateRangeKey } from "@/lib/format";

type TopItem = {
  productId?: string;
  name: string;
  qty: number;
  amount: number;
};

type PaymentMixItem = {
  method: string;
  count: number;
  amount: number;
};

type ChannelMixItem = {
  channel: string;
  orders: number;
  revenue: number;
};

type Summary = {
  revenue: number;
  orders: number;
  paidOrders: number;
  unpaidOrders: number;
  partialOrders: number;
  avgTicketSize: number;
  cogs: number;
  grossProfit: number;
  grossMarginPct: number;
  shiftVariance: number;
  varianceShiftCount: number;
  closedShiftCount: number;
  lowStockCount: number;
  nearExpiryCount: number;
  fraudAlertCount: number;
  isHqAggregate: boolean;
  paymentMethodMix: PaymentMixItem[];
  channelMix: ChannelMixItem[];
  topItems: TopItem[];
};

type ChannelFilter = "Tất cả" | "Tại quán" | "Mang đi" | "Giao hàng";

const CHANNEL_TO_API: Record<ChannelFilter, string> = {
  "Tất cả": "ALL",
  "Tại quán": "DINE_IN",
  "Mang đi": "TAKE_AWAY",
  "Giao hàng": "DELIVERY",
};

const CHANNEL_LABELS: Record<string, string> = {
  DINE_IN: "Tại quán",
  TAKE_AWAY: "Mang đi",
  DELIVERY: "Giao hàng",
};

const PAYMENT_LABELS: Record<string, string> = {
  CASH: "Tiền mặt",
  TRANSFER: "Chuyển khoản",
  VIETQR: "VietQR",
  CARD: "Thẻ",
  MOMO: "MoMo",
  VNPAY: "VNPay",
  APPLE_PAY: "Apple Pay",
  DEBT: "Ghi nợ",
  OTHER: "Khác",
};

const RANGE_OPTIONS: ReadonlyArray<{ key: DateRangeKey; label: string }> = [
  { key: "today", label: "Hôm nay" },
  { key: "7d", label: "7 ngày" },
  { key: "30d", label: "30 ngày" },
];

function formatCompactVnd(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}tỷ`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}tr`;
  if (abs >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(Math.round(value));
}

function TopItemsTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: TopItem }>;
}) {
  if (!active || !payload || payload.length === 0 || !payload[0]?.payload) return null;
  const item = payload[0].payload;
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg">
      <div className="font-black text-slate-900">{item.name}</div>
      <div className="mt-1 font-bold text-[#0066cc]">Doanh thu: {formatVnd(item.amount)}</div>
      <div className="font-semibold text-slate-600">Số lượng bán: {item.qty.toLocaleString("vi-VN")}</div>
    </div>
  );
}

export default function AdminReportsPage() {
  const { activeBranchId, effectiveBranchId, isHqAggregate, withBranchParam } = useAdminBranch();

  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<DateRangeKey>("today");
  const [channel, setChannel] = useState<ChannelFilter>("Tất cả");
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<"table" | "chart">("table");
  const [notice, setNotice] = useState("Đang tải dữ liệu báo cáo...");
  const controllerRef = useRef<AbortController | null>(null);

  const fetchSummary = useCallback(
    async (
      targetRange: DateRangeKey,
      targetChannel: ChannelFilter,
      signal?: AbortSignal,
    ): Promise<Summary> => {
      const apiChannel = CHANNEL_TO_API[targetChannel];
      const url = withBranchParam(
        `/api/admin/reports/summary?range=${encodeURIComponent(targetRange)}&channel=${encodeURIComponent(apiChannel)}`,
        { allowAggregate: true },
      );
      const res = await fetch(url, { signal, cache: "no-store" });

      if (!res.ok) {
        let message = `Lỗi tải báo cáo (HTTP ${res.status})`;
        try {
          const body = (await res.json()) as { error?: string };
          if (body.error) message = body.error;
        } catch {
          // Ignore non-JSON body
        }
        if (res.status === 401 || res.status === 403) {
          message = "Bạn không có quyền xem báo cáo kinh doanh.";
        }
        throw new Error(message);
      }

      const data = (await res.json()) as { summary?: Partial<Summary> };
      const raw = data.summary ?? {};
      const topItems = Array.isArray(raw.topItems)
        ? raw.topItems.map((it) => ({
            productId: it.productId,
            name: String(it.name ?? ""),
            qty: toNumber(it.qty, 0),
            amount: toNumber(it.amount, 0),
          }))
        : [];
      const paymentMethodMix = Array.isArray(raw.paymentMethodMix)
        ? raw.paymentMethodMix.map((it) => ({
            method: String(it.method ?? "OTHER"),
            count: toNumber(it.count, 0),
            amount: toNumber(it.amount, 0),
          }))
        : [];
      const channelMix = Array.isArray(raw.channelMix)
        ? raw.channelMix.map((it) => ({
            channel: String(it.channel ?? "DINE_IN"),
            orders: toNumber(it.orders, 0),
            revenue: toNumber(it.revenue, 0),
          }))
        : [];

      return {
        revenue: toNumber(raw.revenue, 0),
        orders: toNumber(raw.orders, 0),
        paidOrders: toNumber(raw.paidOrders, 0),
        unpaidOrders: toNumber(raw.unpaidOrders, 0),
        partialOrders: toNumber(raw.partialOrders, 0),
        avgTicketSize: toNumber(raw.avgTicketSize, 0),
        cogs: toNumber(raw.cogs, 0),
        grossProfit: toNumber(raw.grossProfit, 0),
        grossMarginPct: toNumber(raw.grossMarginPct, 0),
        shiftVariance: toNumber(raw.shiftVariance, 0),
        varianceShiftCount: toNumber(raw.varianceShiftCount, 0),
        closedShiftCount: toNumber(raw.closedShiftCount, 0),
        lowStockCount: toNumber(raw.lowStockCount, 0),
        nearExpiryCount: toNumber(raw.nearExpiryCount, 0),
        fraudAlertCount: toNumber(raw.fraudAlertCount, 0),
        isHqAggregate: Boolean(raw.isHqAggregate),
        paymentMethodMix,
        channelMix,
        topItems,
      };
    },
    [withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    let alive = true;

    async function load() {
      try {
        const loaded = await fetchSummary(range, channel, controller.signal);
        if (!alive) return;
        setSummary(loaded);
        setError(null);
        setNotice("Đồng bộ báo cáo SQL GROUP BY thành công");
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Không thể tải báo cáo.");
        setNotice("Lỗi tải báo cáo");
      } finally {
        if (alive) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }

    void load();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [activeBranchId, effectiveBranchId, isHqAggregate, channel, fetchSummary, range]);

  async function handleRefresh() {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setRefreshing(true);
    try {
      const loaded = await fetchSummary(range, channel, controller.signal);
      setSummary(loaded);
      setError(null);
      setNotice("Đã làm mới dữ liệu báo cáo từ máy chủ");
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "Không thể làm mới báo cáo.");
      setNotice("Lỗi làm mới báo cáo");
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }

  const filteredTopItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    const items = summary?.topItems ?? [];
    return items.filter((item) => !q || item.name.toLowerCase().includes(q));
  }, [summary?.topItems, search]);

  const paymentTotal = useMemo(
    () => (summary?.paymentMethodMix ?? []).reduce((sum, item) => sum + item.amount, 0),
    [summary?.paymentMethodMix],
  );

  function downloadCsvReport(mode: "csv" | "excel") {
    if (!summary) return;
    const rangeLabel = RANGE_OPTIONS.find((r) => r.key === range)?.label ?? range;
    const headers = ["Hạng mục", "Số lượng / Chỉ số", "Giá trị (VND)"];
    const rows: Array<Array<string | number>> = [
      ["Phạm vi", summary.isHqAggregate ? "Toàn hệ thống (HQ)" : "Chi nhánh đang chọn", ""],
      ["Khoảng thời gian", rangeLabel, ""],
      ["Kênh bán", channel, ""],
      ["Doanh thu thực thu", "", summary.revenue],
      ["Giá vốn hàng bán (COGS)", "", summary.cogs],
      ["Lợi nhuận gộp", `${summary.grossMarginPct}%`, summary.grossProfit],
      ["Chênh lệch ca thu ngân", `${summary.varianceShiftCount}/${summary.closedShiftCount} ca lệch`, summary.shiftVariance],
      ["Tổng đơn hàng hợp lệ", summary.orders, ""],
      ["Đơn đã thanh toán đủ", summary.paidOrders, ""],
      ["Đơn trả một phần", summary.partialOrders, ""],
      ["Giá trị trung bình/đơn", "", summary.avgTicketSize],
      ["--- Cơ cấu thanh toán ---", "Số lượt", "Số tiền (VND)"],
      ...summary.paymentMethodMix.map((p) => [PAYMENT_LABELS[p.method] ?? p.method, p.count, p.amount]),
      ["--- Top sản phẩm ---", "Số lượng bán", "Doanh thu (VND)"],
      ...filteredTopItems.map((item) => [item.name, item.qty, item.amount]),
    ];

    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `bao-cao-${range}-${CHANNEL_TO_API[channel].toLowerCase()}-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(
      mode === "excel"
        ? "Đã xuất tệp CSV (UTF-8 BOM tương thích Microsoft Excel)"
        : "Đã xuất báo cáo CSV",
    );
  }

  return (
    <AppShell
      title="Báo cáo"
      subtitle="Phân tích Doanh thu, Giá vốn (COGS), Lợi nhuận gộp, Chênh lệch ca thu ngân, Cơ cấu thanh toán và Top sản phẩm."
      right={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => downloadCsvReport("csv")}
            disabled={!summary || loading}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0066cc] px-4 text-xs font-black text-white hover:bg-[#0052a3] disabled:opacity-50"
          >
            <Download size={14} />
            CSV
          </button>
          <button
            type="button"
            onClick={() => downloadCsvReport("excel")}
            disabled={!summary || loading}
            title="Xuất tệp CSV chuẩn UTF-8 BOM mở trực tiếp bằng Excel"
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 text-xs font-black text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <FileSpreadsheet size={14} />
            Excel (CSV UTF-8)
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {isHqAggregate && (
          <div className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-bold text-[#0066cc]">
            <Globe size={15} />
            <span>Đang tổng hợp báo cáo tài chính toàn hệ thống (HQ Aggregate — tất cả chi nhánh).</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800"
          >
            <div className="flex items-center gap-2">
              <AlertCircle size={18} className="shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              className="rounded-md bg-rose-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-800"
            >
              Thử lại
            </button>
          </div>
        )}

        {/* Primary Financial P&L Cards */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Doanh thu</div>
            <div className="mt-2 text-2xl font-black text-slate-900">
              {formatVnd(summary?.revenue ?? 0)}
            </div>
            <div className="mt-1 text-xs font-semibold text-slate-600">
              TB/đơn: {formatVnd(summary?.avgTicketSize ?? 0)} · {(summary?.paidOrders ?? 0).toLocaleString("vi-VN")}/
              {(summary?.orders ?? 0).toLocaleString("vi-VN")} đơn đã thu
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Giá vốn (COGS)
              </span>
              <Package size={15} className="text-slate-500" />
            </div>
            <div className="mt-2 text-2xl font-black text-slate-900">
              {formatVnd(summary?.cogs ?? 0)}
            </div>
            <div className="mt-1 text-xs font-semibold text-slate-600">
              {summary && summary.revenue > 0
                ? `${((summary.cogs / summary.revenue) * 100).toFixed(1)}% doanh thu (theo xuất BOM)`
                : "Tổng giá vốn xuất bán (SALE)"}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Lợi nhuận gộp
              </span>
              <TrendingUp size={15} className="text-emerald-600" />
            </div>
            <div
              className={`mt-2 text-2xl font-black ${
                (summary?.grossProfit ?? 0) < 0 ? "text-rose-700" : "text-emerald-700"
              }`}
            >
              {formatVnd(summary?.grossProfit ?? 0)}
            </div>
            <div className="mt-1 text-xs font-semibold text-emerald-700">
              Biên lợi nhuận gộp: {(summary?.grossMarginPct ?? 0).toFixed(1)}%
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Chênh lệch ca thu ngân
              </span>
              <Scale size={15} className="text-amber-600" />
            </div>
            <div
              className={`mt-2 text-2xl font-black ${
                (summary?.shiftVariance ?? 0) === 0
                  ? "text-emerald-700"
                  : (summary?.shiftVariance ?? 0) < 0
                    ? "text-rose-700"
                    : "text-amber-700"
              }`}
            >
              {formatVnd(summary?.shiftVariance ?? 0)}
            </div>
            <div className="mt-1 text-xs font-semibold text-slate-600">
              {summary?.varianceShiftCount ?? 0} / {summary?.closedShiftCount ?? 0} ca đóng có lệch két · {notice}
            </div>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="flex gap-2">
              {RANGE_OPTIONS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    if (item.key !== range) {
                      setRefreshing(true);
                      setRange(item.key);
                    }
                  }}
                  className={`h-9 rounded-lg px-3 text-xs font-black transition-colors ${
                    range === item.key
                      ? "bg-[#0066cc] text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <select
              value={channel}
              aria-label="Lọc theo kênh bán"
              onChange={(event) => {
                setRefreshing(true);
                setChannel(event.target.value as ChannelFilter);
              }}
              className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800 outline-none focus:border-[#0066cc]"
            >
              {(["Tất cả", "Tại quán", "Mang đi", "Giao hàng"] as const).map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
            <div className="relative flex-1">
              <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Tìm trong top sản phẩm..."
                aria-label="Tìm trong top sản phẩm"
                className="h-9 w-full rounded-lg border border-slate-300 pl-8 pr-3 text-xs font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
              />
            </div>
            <button
              type="button"
              onClick={() => setViewMode((prev) => (prev === "table" ? "chart" : "table"))}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-slate-100 px-3 text-xs font-black text-slate-700 hover:bg-slate-200"
            >
              {viewMode === "table" ? <BarChart3 size={14} /> : <TableIcon size={14} />}
              {viewMode === "table" ? "Biểu đồ" : "Bảng"}
            </button>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-black text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
            >
              <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />
              Refresh
            </button>
          </div>
        </div>

        {/* Payment Mix + Channel Breakdown */}
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="inline-flex items-center gap-2 text-base font-black text-slate-900">
                <CreditCard size={16} className="text-[#0066cc]" />
                Cơ cấu phương thức thanh toán
              </h3>
              <span className="text-xs font-bold text-slate-600">{formatVnd(paymentTotal)}</span>
            </div>
            {(summary?.paymentMethodMix?.length ?? 0) === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-xs font-semibold text-slate-600">
                Chưa có giao dịch thanh toán trong kỳ báo cáo này.
              </div>
            ) : (
              <div className="space-y-3">
                {summary!.paymentMethodMix.map((entry) => {
                  const pct = paymentTotal > 0 ? Math.round((entry.amount / paymentTotal) * 100) : 0;
                  return (
                    <div key={entry.method} className="space-y-1">
                      <div className="flex items-center justify-between text-xs font-bold">
                        <span className="text-slate-800">
                          {PAYMENT_LABELS[entry.method] ?? entry.method}{" "}
                          <span className="font-semibold text-slate-500">
                            ({entry.count.toLocaleString("vi-VN")} lượt)
                          </span>
                        </span>
                        <span className="tabular-nums text-[#0066cc]">
                          {formatVnd(entry.amount)} · {pct}%
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-[#0066cc]"
                          style={{ width: `${Math.min(100, Math.max(2, pct))}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-base font-black text-slate-900">Phân bổ theo kênh bán hàng</h3>
              <span className="text-xs font-bold text-slate-600">
                {(summary?.channelMix?.length ?? 0)} kênh
              </span>
            </div>
            {(summary?.channelMix?.length ?? 0) === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-xs font-semibold text-slate-600">
                Chưa có dữ liệu kênh bán trong kỳ này.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-sm">
                  <thead className="bg-slate-50 text-xs uppercase text-slate-600">
                    <tr>
                      <th className="px-3 py-2 font-black">Kênh bán</th>
                      <th className="px-3 py-2 text-right font-black">Số đơn</th>
                      <th className="px-3 py-2 text-right font-black">Doanh thu</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {summary!.channelMix.map((ch) => (
                      <tr key={ch.channel}>
                        <td className="px-3 py-2.5 font-bold text-slate-800">
                          {CHANNEL_LABELS[ch.channel] ?? ch.channel}
                        </td>
                        <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-slate-700">
                          {ch.orders.toLocaleString("vi-VN")}
                        </td>
                        <td className="px-3 py-2.5 text-right font-black tabular-nums text-[#0066cc]">
                          {formatVnd(ch.revenue)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Top Products */}
        <div className="min-w-0 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-base font-black text-slate-900">Top sản phẩm theo doanh thu</h3>
            <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700">
              <Filter size={12} aria-hidden="true" />
              {filteredTopItems.length} mặt hàng
            </span>
          </div>

          {loading && !summary ? (
            <div className="flex h-64 items-center justify-center gap-2 text-sm font-semibold text-slate-600">
              <Loader2 size={18} className="animate-spin text-[#0066cc]" />
              Đang tổng hợp báo cáo...
            </div>
          ) : filteredTopItems.length === 0 ? (
            <div className="flex h-52 items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 text-sm font-semibold text-slate-600">
              Chưa có sản phẩm phát sinh doanh thu theo bộ lọc hiện tại.
            </div>
          ) : viewMode === "table" ? (
            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-black">Sản phẩm</th>
                    <th className="px-4 py-3 text-right font-black">Số lượng</th>
                    <th className="px-4 py-3 text-right font-black">Doanh thu</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredTopItems.map((item, index) => (
                    <tr key={item.productId ?? item.name} className="hover:bg-blue-50/40">
                      <td className="px-4 py-3.5 font-bold text-slate-900">
                        {index + 1}. {item.name}
                      </td>
                      <td className="px-4 py-3.5 text-right font-semibold tabular-nums text-slate-700">
                        {item.qty.toLocaleString("vi-VN")}
                      </td>
                      <td className="px-4 py-3.5 text-right font-black tabular-nums text-[#0066cc]">
                        {formatVnd(item.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="h-[360px] w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={filteredTopItems} margin={{ top: 10, right: 16, left: 8, bottom: 24 }}>
                  <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="#e2e8f0" />
                  <XAxis
                    dataKey="name"
                    axisLine={false}
                    tickLine={false}
                    interval={0}
                    angle={-15}
                    textAnchor="end"
                    height={56}
                    tick={{ fill: "#475569", fontSize: 12, fontWeight: 600 }}
                  />
                  <YAxis
                    axisLine={false}
                    tickLine={false}
                    width={62}
                    tickFormatter={(val: number) => formatCompactVnd(val)}
                    tick={{ fill: "#475569", fontSize: 12, fontWeight: 600 }}
                  />
                  <Tooltip content={<TopItemsTooltip />} />
                  <Bar dataKey="amount" fill="#0066cc" radius={[6, 6, 0, 0]} maxBarSize={48} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
