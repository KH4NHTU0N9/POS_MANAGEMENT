"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertCircle,
  Bell,
  ChevronRight,
  Clock3,
  Globe,
  ListChecks,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { DashboardMetrics } from "@/components/DashboardMetrics";
import { formatVnd, toNumber, type DateRangeKey } from "@/lib/format";

type DayPoint = {
  day: string;
  revenue: number;
  orders: number;
};

type HourPoint = {
  hour: string;
  revenue: number;
  orders: number;
};

type PaymentMixItem = {
  method: string;
  count: number;
  amount: number;
};

type Stats = {
  totalRevenue: number;
  orderCount: number;
  paidOrderCount: number;
  unpaidOrderCount: number;
  partialOrderCount: number;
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
  occupancyRate: number;
  totalTables: number;
  occupiedTables: number;
  isHqAggregate: boolean;
  revenueByDay: DayPoint[];
  revenueByHour: HourPoint[];
  paymentMethodMix: PaymentMixItem[];
};

const RANGE_OPTIONS: ReadonlyArray<{ key: DateRangeKey; label: string; hint: string }> = [
  { key: "today", label: "Hôm nay", hint: "Trong hôm nay" },
  { key: "7d", label: "7 ngày", hint: "7 ngày gần nhất" },
  { key: "30d", label: "30 ngày", hint: "30 ngày gần nhất" },
];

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

function formatCompactVnd(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}tỷ`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}tr`;
  if (abs >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(Math.round(value));
}

function DashboardTooltip({
  active,
  payload,
  label,
  chartMode,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ value?: number }>;
  label?: string;
  chartMode: "revenue" | "orders";
}) {
  if (!active || !payload || payload.length === 0) return null;
  const val = toNumber(payload[0]?.value, 0);
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg">
      <div className="font-bold text-slate-700">{label}</div>
      <div className="mt-1 font-black text-[#0066cc]">
        {chartMode === "revenue" ? `Doanh thu: ${formatVnd(val)}` : `Lượt đơn: ${val.toLocaleString("vi-VN")} đơn`}
      </div>
    </div>
  );
}

export default function EnterpriseDashboard() {
  const { activeBranchId, effectiveBranchId, isHqAggregate, withBranchParam } = useAdminBranch();

  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<DateRangeKey>("today");
  const [chartMode, setChartMode] = useState<"revenue" | "orders">("revenue");
  const [chartGranularity, setChartGranularity] = useState<"day" | "hour">("day");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [statusText, setStatusText] = useState("Đang đồng bộ...");
  const activeControllerRef = useRef<AbortController | null>(null);

  const fetchStats = useCallback(
    async (targetRange: DateRangeKey, signal?: AbortSignal): Promise<Stats> => {
      const url = withBranchParam(
        `/api/admin/stats?range=${encodeURIComponent(targetRange)}`,
        { allowAggregate: true },
      );
      const res = await fetch(url, {
        signal,
        cache: "no-store",
      });
      if (!res.ok) {
        let message = `Không thể tải thống kê (HTTP ${res.status})`;
        try {
          const body = (await res.json()) as { error?: string };
          if (body.error) message = body.error;
        } catch {
          // Ignore non-JSON body
        }
        if (res.status === 401) message = "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
        if (res.status === 403) message = "Bạn không có quyền xem thống kê vận hành.";
        throw new Error(message);
      }

      const data = (await res.json()) as { stats?: Partial<Stats> };
      const raw = data.stats ?? {};
      const revenueByDay = Array.isArray(raw.revenueByDay)
        ? raw.revenueByDay.map((pt) => ({
            day: String(pt.day ?? ""),
            revenue: toNumber(pt.revenue, 0),
            orders: toNumber(pt.orders, 0),
          }))
        : [];
      const revenueByHour = Array.isArray(raw.revenueByHour)
        ? raw.revenueByHour.map((pt) => ({
            hour: String(pt.hour ?? ""),
            revenue: toNumber(pt.revenue, 0),
            orders: toNumber(pt.orders, 0),
          }))
        : [];
      const paymentMethodMix = Array.isArray(raw.paymentMethodMix)
        ? raw.paymentMethodMix.map((pt) => ({
            method: String(pt.method ?? "OTHER"),
            count: toNumber(pt.count, 0),
            amount: toNumber(pt.amount, 0),
          }))
        : [];

      return {
        totalRevenue: toNumber(raw.totalRevenue, 0),
        orderCount: toNumber(raw.orderCount, 0),
        paidOrderCount: toNumber(raw.paidOrderCount, 0),
        unpaidOrderCount: toNumber(raw.unpaidOrderCount, 0),
        partialOrderCount: toNumber(raw.partialOrderCount, 0),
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
        occupancyRate: toNumber(raw.occupancyRate, 0),
        totalTables: toNumber(raw.totalTables, 0),
        occupiedTables: toNumber(raw.occupiedTables, 0),
        isHqAggregate: Boolean(raw.isHqAggregate),
        revenueByDay,
        revenueByHour,
        paymentMethodMix,
      };
    },
    [withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    activeControllerRef.current = controller;
    let alive = true;

    async function loadInitial() {
      try {
        const loaded = await fetchStats(range, controller.signal);
        if (!alive) return;
        setStats(loaded);
        setError(null);
        setStatusText("Đồng bộ dữ liệu thành công");
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : "Không thể tải dữ liệu thống kê.";
        setError(msg);
        setStatusText("Lỗi đồng bộ dữ liệu");
      } finally {
        if (alive) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }

    void loadInitial();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [activeBranchId, effectiveBranchId, isHqAggregate, fetchStats, range]);

  useEffect(() => {
    if (!autoRefresh) return;
    let alive = true;
    let tickController: AbortController | null = null;

    const timer = setInterval(() => {
      tickController?.abort();
      tickController = new AbortController();
      void (async () => {
        try {
          const loaded = await fetchStats(range, tickController.signal);
          if (!alive) return;
          setStats(loaded);
          setError(null);
          setStatusText("Đồng bộ dữ liệu thành công");
        } catch (err) {
          if (!alive || tickController?.signal.aborted) return;
          const msg = err instanceof Error ? err.message : "Mất kết nối dữ liệu";
          setError(msg);
          setStatusText("Lỗi đồng bộ dữ liệu");
        }
      })();
    }, 25000);

    return () => {
      alive = false;
      clearInterval(timer);
      tickController?.abort();
    };
  }, [autoRefresh, fetchStats, range]);

  async function handleManualRefresh() {
    activeControllerRef.current?.abort();
    const controller = new AbortController();
    activeControllerRef.current = controller;
    setRefreshing(true);
    try {
      const loaded = await fetchStats(range, controller.signal);
      setStats(loaded);
      setError(null);
      setStatusText("Đồng bộ dữ liệu thành công");
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : "Không thể làm mới dữ liệu.";
      setError(msg);
      setStatusText("Lỗi đồng bộ dữ liệu");
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }

  function handleSelectRange(nextRange: DateRangeKey) {
    if (nextRange === range) return;
    setRefreshing(true);
    setRange(nextRange);
    if (nextRange !== "today") {
      setChartGranularity("day");
    }
  }

  const trendData = useMemo(() => {
    if (range === "today" && chartGranularity === "hour") {
      const hours = stats?.revenueByHour ?? [];
      return hours.map((item) => ({
        label: item.hour,
        value: chartMode === "revenue" ? item.revenue : item.orders,
      }));
    }
    const days = stats?.revenueByDay ?? [];
    return days.map((item) => ({
      label: item.day,
      value: chartMode === "revenue" ? item.revenue : item.orders,
    }));
  }, [chartGranularity, chartMode, range, stats?.revenueByDay, stats?.revenueByHour]);

  const hasChartActivity = useMemo(() => trendData.some((pt) => pt.value > 0), [trendData]);
  const activeRangeMeta = RANGE_OPTIONS.find((opt) => opt.key === range) ?? RANGE_OPTIONS[0];
  const paymentMixTotal = useMemo(
    () => (stats?.paymentMethodMix ?? []).reduce((sum, item) => sum + item.amount, 0),
    [stats?.paymentMethodMix],
  );

  return (
    <AppShell
      title="Tổng quan vận hành"
      subtitle="Theo dõi KPI doanh thu, giá vốn, lợi nhuận gộp, tồn kho FEFO và cảnh báo chống gian lận."
      right={
        <div className="flex flex-wrap items-center gap-2">
          {RANGE_OPTIONS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => handleSelectRange(item.key)}
              className={`h-10 rounded-lg px-3.5 text-xs font-black transition-colors ${
                range === item.key
                  ? "bg-[#0066cc] text-white"
                  : "border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
              }`}
            >
              {item.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void handleManualRefresh()}
            disabled={refreshing}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
            title="Làm mới"
            aria-label="Làm mới dữ liệu"
          >
            <RefreshCw size={16} className={refreshing ? "animate-spin" : ""} />
            <span className="hidden sm:inline">Làm mới</span>
          </button>
        </div>
      }
    >
      {loading && !stats ? (
        <div className="flex h-[50vh] flex-col items-center justify-center gap-3 text-slate-600">
          <Loader2 size={36} className="animate-spin text-[#0066cc]" />
          <p className="text-sm font-semibold">Đang tải dữ liệu tổng quan...</p>
        </div>
      ) : (
        <div className="space-y-6">
          {isHqAggregate && (
            <div className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-bold text-[#0066cc]">
              <Globe size={15} />
              <span>Đang hiển thị số liệu tổng hợp toàn hệ thống (HQ Aggregate — tất cả chi nhánh).</span>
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
                onClick={() => void handleManualRefresh()}
                className="rounded-md bg-rose-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-800"
              >
                Thử lại
              </button>
            </div>
          )}

          <DashboardMetrics
            revenue={stats?.totalRevenue ?? 0}
            ordersCount={stats?.orderCount ?? 0}
            grossProfit={stats?.grossProfit ?? 0}
            cogs={stats?.cogs ?? 0}
            shiftVariance={stats?.shiftVariance ?? 0}
            lowStockCount={stats?.lowStockCount ?? 0}
            nearExpiryCount={stats?.nearExpiryCount ?? 0}
            fraudAlertCount={stats?.fraudAlertCount ?? 0}
            loading={loading && !stats}
          />

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Công suất bàn</div>
              <div className="mt-1.5 text-xl font-black text-slate-900">
                {Math.round((stats?.occupancyRate ?? 0) * 100)}%{" "}
                <span className="text-xs font-semibold text-slate-600">
                  ({stats?.occupiedTables ?? 0}/{stats?.totalTables ?? 0} bàn đang phục vụ)
                </span>
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Đơn hàng ({activeRangeMeta.label})
              </div>
              <div className="mt-1.5 text-xs font-bold text-slate-700">
                Đã thu: <span className="text-emerald-700">{stats?.paidOrderCount ?? 0}</span> · Trả một phần:{" "}
                <span className="text-orange-700">{stats?.partialOrderCount ?? 0}</span> · Chưa thu:{" "}
                <span className="text-amber-700">{stats?.unpaidOrderCount ?? 0}</span>
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Trạng thái hệ thống</div>
              <div className="mt-1.5 text-sm font-bold text-[#0066cc]">{statusText}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.4fr_1fr]">
            <div className="min-w-0 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-lg font-black text-slate-900">Biểu đồ hoạt động</h3>
                  <p className="text-xs font-semibold text-slate-600">
                    Số liệu tổng hợp trực tiếp từ PostgreSQL ({activeRangeMeta.hint.toLowerCase()}).
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {range === "today" && (
                    <>
                      <button
                        type="button"
                        onClick={() => setChartGranularity("hour")}
                        className={`h-9 rounded-lg px-3 text-xs font-black transition-colors ${
                          chartGranularity === "hour"
                            ? "bg-slate-900 text-white"
                            : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                        }`}
                      >
                        Theo giờ
                      </button>
                      <button
                        type="button"
                        onClick={() => setChartGranularity("day")}
                        className={`h-9 rounded-lg px-3 text-xs font-black transition-colors ${
                          chartGranularity === "day"
                            ? "bg-slate-900 text-white"
                            : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                        }`}
                      >
                        7 ngày
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setChartMode("revenue")}
                    className={`h-9 rounded-lg px-3 text-xs font-black transition-colors ${
                      chartMode === "revenue"
                        ? "bg-[#0066cc] text-white"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    Doanh thu
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartMode("orders")}
                    className={`h-9 rounded-lg px-3 text-xs font-black transition-colors ${
                      chartMode === "orders"
                        ? "bg-[#0066cc] text-white"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    Lượt đơn
                  </button>
                </div>
              </div>

              {trendData.length === 0 ? (
                <div className="flex h-[340px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 text-sm font-semibold text-slate-600">
                  Chưa có dữ liệu biểu đồ cho khoảng thời gian này.
                </div>
              ) : (
                <div className="space-y-2">
                  {!hasChartActivity && (
                    <div className="rounded-md bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600">
                      Chưa phát sinh {chartMode === "revenue" ? "doanh thu đã thu" : "đơn hàng"} trong giai đoạn này.
                    </div>
                  )}
                  <div className="h-[340px] w-full min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={trendData} margin={{ top: 10, right: 12, left: 4, bottom: 0 }}>
                        <defs>
                          <linearGradient id="revGradient" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#0066cc" stopOpacity={0.22} />
                            <stop offset="95%" stopColor="#0066cc" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="#e2e8f0" />
                        <XAxis
                          dataKey="label"
                          axisLine={false}
                          tickLine={false}
                          tick={{ fill: "#475569", fontSize: 12, fontWeight: 600 }}
                        />
                        <YAxis
                          axisLine={false}
                          tickLine={false}
                          width={58}
                          allowDecimals={false}
                          tickFormatter={(val: number) =>
                            chartMode === "revenue" ? formatCompactVnd(val) : String(Math.round(val))
                          }
                          tick={{ fill: "#475569", fontSize: 12, fontWeight: 600 }}
                        />
                        <Tooltip content={<DashboardTooltip chartMode={chartMode} />} />
                        <Area
                          type="monotone"
                          dataKey="value"
                          stroke="#0066cc"
                          strokeWidth={3}
                          fill="url(#revGradient)"
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-4">
              <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-base font-black text-slate-900">Hành động nhanh</h3>
                  <Sparkles size={16} className="text-[#0066cc]" aria-hidden="true" />
                </div>
                <div className="space-y-2">
                  {[
                    { href: "/pos", label: "Mở thu ngân", icon: <TrendingUp size={16} /> },
                    { href: "/admin/menu", label: "Cập nhật hàng hóa", icon: <ListChecks size={16} /> },
                    { href: "/admin/tables", label: "Điều phối phòng/bàn", icon: <Clock3 size={16} /> },
                    { href: "/admin/reports", label: "Đối soát báo cáo P&L", icon: <Bell size={16} /> },
                    { href: "/admin/audit", label: "Kiểm toán & Chống gian lận", icon: <ShieldAlert size={16} /> },
                  ].map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      className="flex items-center justify-between rounded-lg bg-slate-50 px-3.5 py-2.5 text-sm font-bold text-slate-700 transition-colors hover:bg-blue-50 hover:text-[#0066cc]"
                    >
                      <span className="inline-flex items-center gap-2">
                        {item.icon}
                        {item.label}
                      </span>
                      <ChevronRight size={15} />
                    </Link>
                  ))}
                </div>
              </div>

              {(stats?.paymentMethodMix?.length ?? 0) > 0 && (
                <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                  <h3 className="mb-3 text-base font-black text-slate-900">Cơ cấu thanh toán</h3>
                  <div className="space-y-2.5">
                    {stats!.paymentMethodMix.map((entry) => {
                      const pct = paymentMixTotal > 0 ? Math.round((entry.amount / paymentMixTotal) * 100) : 0;
                      return (
                        <div key={entry.method} className="space-y-1">
                          <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                            <span>
                              {PAYMENT_LABELS[entry.method] ?? entry.method} ({entry.count})
                            </span>
                            <span className="tabular-nums text-slate-900">
                              {formatVnd(entry.amount)} ({pct}%)
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                            <div
                              className="h-full rounded-full bg-[#0066cc]"
                              style={{ width: `${Math.min(100, Math.max(2, pct))}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-base font-black text-slate-900">Thiết lập giám sát</h3>
                  <button
                    type="button"
                    onClick={() => setAutoRefresh((prev) => !prev)}
                    aria-pressed={autoRefresh}
                    className={`rounded-md px-3 py-1.5 text-xs font-black transition-colors ${
                      autoRefresh ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-700"
                    }`}
                  >
                    {autoRefresh ? "Auto refresh ON" : "Auto refresh OFF"}
                  </button>
                </div>
                <p className="text-xs font-semibold text-slate-600">
                  Khi bật, trang tự đồng bộ số liệu mỗi 25 giây để đội vận hành theo dõi sát giờ cao điểm.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
