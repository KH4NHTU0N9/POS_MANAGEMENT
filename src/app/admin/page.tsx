"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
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
  UserCheck,
  UtensilsCrossed,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { DashboardMetrics } from "@/components/DashboardMetrics";
import { formatVnd, toNumber, type DateRangeKey } from "@/lib/format";

type DayPoint = {
  day: string;
  revenue: number;
  orders: number;
  guests: number;
};

type HourPoint = {
  hour: string;
  revenue: number;
  orders: number;
  guests: number;
};

type WeekdayPoint = {
  weekday: string;
  isoDow: number;
  revenue: number;
  orders: number;
  guests: number;
};

type ChannelMixItem = {
  channel: string;
  orders: number;
  revenue: number;
};

type PaymentMixItem = {
  method: string;
  count: number;
  amount: number;
};

type TopProductItem = {
  productId: string;
  name: string;
  categoryName: string;
  productType?: string;
  unit: string;
  qty: number;
  amount: number;
  estimatedCogs: number;
  grossProfit: number;
  marginPct: number;
};

type VoidBreakdown = {
  postSendVoids: number;
  postSendVoidAmount: number;
  afterPreBillAnomalies: number;
  afterPreBillAnomalyAmount: number;
  noSaleDrawerCount: number;
  topVoidReasons: Array<{ reason: string; count: number; amount: number }>;
};

type StaffInShiftItem = {
  userId: string;
  name: string;
  role: string;
  branchName: string;
  checkInAt: string;
  lateMinutes: number;
  workedMinutes: number;
  status: string;
};

type SmartAlertItem = {
  id: string;
  type: string;
  severity: "warning" | "danger";
  title: string;
  detail: string;
  href: string;
};

type RecentActivityItem = {
  id: string;
  action: string;
  entity: string;
  entityId: string | null;
  userName: string;
  branchName: string;
  createdAt: string;
};

type Stats = {
  totalRevenue: number;
  discountTotal: number;
  taxTotal: number;
  returnsCount: number;
  returnsAmount: number;
  activeGuests: number;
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
  revenueByWeekday: WeekdayPoint[];
  channelMix: ChannelMixItem[];
  paymentMethodMix: PaymentMixItem[];
  topProducts: TopProductItem[];
  voidBreakdown: VoidBreakdown;
  staffInShift: StaffInShiftItem[];
  smartAlerts: SmartAlertItem[];
  recentActivity: RecentActivityItem[];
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

const CHANNEL_LABELS: Record<string, string> = {
  DINE_IN: "Tại bàn",
  TAKE_AWAY: "Mang đi",
  DELIVERY: "Giao hàng",
};

function formatCompactVnd(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}tỷ`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}tr`;
  if (abs >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(Math.round(value));
}

function formatWorkedDuration(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${h}g ${String(m).padStart(2, "0")}p`;
}

function formatVnTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
  });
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
  chartMode: "revenue" | "orders" | "guests";
}) {
  if (!active || !payload || payload.length === 0) return null;
  const val = toNumber(payload[0]?.value, 0);
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg">
      <div className="font-bold text-slate-700">{label}</div>
      <div className="mt-1 font-black text-[#0066cc]">
        {chartMode === "revenue"
          ? `Doanh thu: ${formatVnd(val)}`
          : chartMode === "guests"
            ? `Lượng khách: ${val.toLocaleString("vi-VN")} lượt`
            : `Lượt đơn: ${val.toLocaleString("vi-VN")} đơn`}
      </div>
    </div>
  );
}

export default function EnterpriseDashboard() {
  const {
    user,
    branches,
    activeBranchId,
    effectiveBranchId,
    isHqAggregate,
    setActiveBranchId,
    withBranchParam,
  } = useAdminBranch();

  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<DateRangeKey>("today");
  const [chartMode, setChartMode] = useState<"revenue" | "orders" | "guests">("revenue");
  const [chartGranularity, setChartGranularity] = useState<"hour" | "day" | "weekday">("hour");
  const [menuViewMode, setMenuViewMode] = useState<"items" | "groups" | "types">("items");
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

      return {
        totalRevenue: toNumber(raw.totalRevenue, 0),
        discountTotal: toNumber(raw.discountTotal, 0),
        taxTotal: toNumber(raw.taxTotal, 0),
        returnsCount: toNumber(raw.returnsCount, 0),
        returnsAmount: toNumber(raw.returnsAmount, 0),
        activeGuests: toNumber(raw.activeGuests, 0),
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
        revenueByDay: Array.isArray(raw.revenueByDay)
          ? raw.revenueByDay.map((pt) => ({
              day: String(pt.day ?? ""),
              revenue: toNumber(pt.revenue, 0),
              orders: toNumber(pt.orders, 0),
              guests: toNumber(pt.guests, 0),
            }))
          : [],
        revenueByHour: Array.isArray(raw.revenueByHour)
          ? raw.revenueByHour.map((pt) => ({
              hour: String(pt.hour ?? ""),
              revenue: toNumber(pt.revenue, 0),
              orders: toNumber(pt.orders, 0),
              guests: toNumber(pt.guests, 0),
            }))
          : [],
        revenueByWeekday: Array.isArray(raw.revenueByWeekday)
          ? raw.revenueByWeekday.map((pt) => ({
              weekday: String(pt.weekday ?? ""),
              isoDow: toNumber(pt.isoDow, 1),
              revenue: toNumber(pt.revenue, 0),
              orders: toNumber(pt.orders, 0),
              guests: toNumber(pt.guests, 0),
            }))
          : [],
        channelMix: Array.isArray(raw.channelMix)
          ? raw.channelMix.map((c) => ({
              channel: String(c.channel ?? "DINE_IN"),
              orders: toNumber(c.orders, 0),
              revenue: toNumber(c.revenue, 0),
            }))
          : [],
        paymentMethodMix: Array.isArray(raw.paymentMethodMix)
          ? raw.paymentMethodMix.map((pt) => ({
              method: String(pt.method ?? "OTHER"),
              count: toNumber(pt.count, 0),
              amount: toNumber(pt.amount, 0),
            }))
          : [],
        topProducts: Array.isArray(raw.topProducts)
          ? raw.topProducts.map((p) => ({
              productId: String(p.productId ?? ""),
              name: String(p.name ?? ""),
              categoryName: String(p.categoryName ?? ""),
              productType: String(p.productType ?? "STANDARD"),
              unit: String(p.unit ?? "Phần"),
              qty: toNumber(p.qty, 0),
              amount: toNumber(p.amount, 0),
              estimatedCogs: toNumber(p.estimatedCogs, 0),
              grossProfit: toNumber(p.grossProfit, 0),
              marginPct: toNumber(p.marginPct, 0),
            }))
          : [],
        voidBreakdown: {
          postSendVoids: toNumber(raw.voidBreakdown?.postSendVoids, 0),
          postSendVoidAmount: toNumber(raw.voidBreakdown?.postSendVoidAmount, 0),
          afterPreBillAnomalies: toNumber(raw.voidBreakdown?.afterPreBillAnomalies, 0),
          afterPreBillAnomalyAmount: toNumber(raw.voidBreakdown?.afterPreBillAnomalyAmount, 0),
          noSaleDrawerCount: toNumber(raw.voidBreakdown?.noSaleDrawerCount, 0),
          topVoidReasons: Array.isArray(raw.voidBreakdown?.topVoidReasons)
            ? raw.voidBreakdown.topVoidReasons.map((r) => ({
                reason: String(r.reason ?? ""),
                count: toNumber(r.count, 0),
                amount: toNumber(r.amount, 0),
              }))
            : [],
        },
        staffInShift: Array.isArray(raw.staffInShift) ? raw.staffInShift : [],
        smartAlerts: Array.isArray(raw.smartAlerts) ? raw.smartAlerts : [],
        recentActivity: Array.isArray(raw.recentActivity) ? raw.recentActivity : [],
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
    if (nextRange !== "today" && chartGranularity === "hour") {
      setChartGranularity("day");
    }
  }

  const trendData = useMemo(() => {
    const pickValue = (item: { revenue: number; orders: number; guests: number }) =>
      chartMode === "revenue" ? item.revenue : chartMode === "guests" ? item.guests : item.orders;

    if (chartGranularity === "hour" && range === "today") {
      return (stats?.revenueByHour ?? []).map((item) => ({
        label: item.hour,
        value: pickValue(item),
      }));
    }
    if (chartGranularity === "weekday") {
      return (stats?.revenueByWeekday ?? []).map((item) => ({
        label: item.weekday,
        value: pickValue(item),
      }));
    }
    return (stats?.revenueByDay ?? []).map((item) => ({
      label: item.day,
      value: pickValue(item),
    }));
  }, [
    chartGranularity,
    chartMode,
    range,
    stats?.revenueByDay,
    stats?.revenueByHour,
    stats?.revenueByWeekday,
  ]);

  const menuGroupBreakdown = useMemo(() => {
    const map = new Map<string, { label: string; qty: number; amount: number; estimatedCogs: number }>();
    for (const p of stats?.topProducts ?? []) {
      const key = p.categoryName || "Khác";
      const cur = map.get(key) ?? { label: key, qty: 0, amount: 0, estimatedCogs: 0 };
      cur.qty += p.qty;
      cur.amount += p.amount;
      cur.estimatedCogs += p.estimatedCogs;
      map.set(key, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.amount - a.amount);
  }, [stats?.topProducts]);

  const menuTypeBreakdown = useMemo(() => {
    const buckets: Record<"FOOD" | "DRINK" | "COMBO" | "SERVICE", { label: string; qty: number; amount: number; estimatedCogs: number }> = {
      FOOD: { label: "Món ăn / Chế biến", qty: 0, amount: 0, estimatedCogs: 0 },
      DRINK: { label: "Đồ uống / Pha chế", qty: 0, amount: 0, estimatedCogs: 0 },
      COMBO: { label: "Combo trọn gói", qty: 0, amount: 0, estimatedCogs: 0 },
      SERVICE: { label: "Dịch vụ tính giờ", qty: 0, amount: 0, estimatedCogs: 0 },
    };
    for (const p of stats?.topProducts ?? []) {
      const cat = p.categoryName.toLowerCase();
      let bucketKey: keyof typeof buckets = "FOOD";
      if (p.productType === "TIMED_SERVICE") bucketKey = "SERVICE";
      else if (p.productType === "COMBO") bucketKey = "COMBO";
      else if (/(đồ uống|uống|trà|cà phê|coffee|nước|bia|bar|sinh tố|cocktail)/i.test(cat)) {
        bucketKey = "DRINK";
      }
      buckets[bucketKey].qty += p.qty;
      buckets[bucketKey].amount += p.amount;
      buckets[bucketKey].estimatedCogs += p.estimatedCogs;
    }
    return Object.values(buckets).filter((b) => b.qty > 0 || b.amount > 0);
  }, [stats?.topProducts]);

  const menuAverages = useMemo(() => {
    const rows = stats?.topProducts ?? [];
    const totalQty = rows.reduce((s, r) => s + r.qty, 0);
    const totalRev = rows.reduce((s, r) => s + r.amount, 0);
    const drinkEntry = menuTypeBreakdown.find((b) => b.label.startsWith("Đồ uống"));
    const foodEntry = menuTypeBreakdown.find((b) => b.label.startsWith("Món ăn"));
    return {
      totalQty,
      avgPerItem: totalQty > 0 ? Math.round(totalRev / totalQty) : 0,
      avgPerFood: foodEntry && foodEntry.qty > 0 ? Math.round(foodEntry.amount / foodEntry.qty) : 0,
      avgPerDrink: drinkEntry && drinkEntry.qty > 0 ? Math.round(drinkEntry.amount / drinkEntry.qty) : 0,
    };
  }, [menuTypeBreakdown, stats?.topProducts]);

  const hasChartActivity = useMemo(() => trendData.some((pt) => pt.value > 0), [trendData]);
  const activeRangeMeta = RANGE_OPTIONS.find((opt) => opt.key === range) ?? RANGE_OPTIONS[0];
  const paymentMixTotal = useMemo(
    () => (stats?.paymentMethodMix ?? []).reduce((sum, item) => sum + item.amount, 0),
    [stats?.paymentMethodMix],
  );
  const channelMixTotal = useMemo(
    () => (stats?.channelMix ?? []).reduce((sum, item) => sum + item.revenue, 0),
    [stats?.channelMix],
  );

  return (
    <AppShell
      title="Tổng quan vận hành"
      subtitle="Theo dõi KPI doanh thu, hiệu quả thực đơn, hủy món, nhân sự trong ca và cảnh báo thông minh."
      right={
        <div className="flex flex-wrap items-center gap-2">
          {user?.role === "ADMIN" && !user?.branchId && branches.length > 0 && (
            <select
              aria-label="Lọc theo chi nhánh"
              value={activeBranchId ?? "ALL"}
              onChange={(e) => setActiveBranchId(e.target.value === "ALL" ? null : e.target.value)}
              className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700"
            >
              <option value="ALL">Tất cả chi nhánh ({branches.length})</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          )}
          {RANGE_OPTIONS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => handleSelectRange(item.key)}
              className={`h-9 rounded-lg px-3 text-xs font-black transition-colors ${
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
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
            title="Làm mới"
            aria-label="Làm mới dữ liệu"
          >
            <RefreshCw size={15} className={refreshing ? "animate-spin" : ""} />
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

          {/* ROW 1: KPI Vận hành hôm nay */}
          <DashboardMetrics
            revenue={stats?.totalRevenue ?? 0}
            taxTotal={stats?.taxTotal ?? 0}
            discountTotal={stats?.discountTotal ?? 0}
            returnsAmount={stats?.returnsAmount ?? 0}
            returnsCount={stats?.returnsCount ?? 0}
            ordersCount={stats?.orderCount ?? 0}
            occupancyRate={stats?.occupancyRate ?? 0}
            occupiedTables={stats?.occupiedTables ?? 0}
            totalTables={stats?.totalTables ?? 0}
            activeGuests={stats?.activeGuests ?? 0}
            grossProfit={stats?.grossProfit ?? 0}
            cogs={stats?.cogs ?? 0}
            shiftVariance={stats?.shiftVariance ?? 0}
            lowStockCount={stats?.lowStockCount ?? 0}
            nearExpiryCount={stats?.nearExpiryCount ?? 0}
            fraudAlertCount={stats?.fraudAlertCount ?? 0}
            loading={loading && !stats}
          />

          {/* ROW 2: Biểu đồ Doanh thu/Lượt đơn + Cơ cấu kênh bán & Thanh toán */}
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.45fr_1fr]">
            <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-black text-slate-900">Biểu đồ Doanh thu / Lượng khách</h2>
                  <p className="text-xs font-semibold text-slate-600">
                    Số liệu tổng hợp trực tiếp ({activeRangeMeta.hint.toLowerCase()}) · {statusText}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {range === "today" && (
                    <button
                      type="button"
                      onClick={() => setChartGranularity("hour")}
                      className={`h-8 rounded-lg px-2.5 text-xs font-black transition-colors ${
                        chartGranularity === "hour"
                          ? "bg-slate-900 text-white"
                          : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                      }`}
                    >
                      Theo giờ
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setChartGranularity("day")}
                    className={`h-8 rounded-lg px-2.5 text-xs font-black transition-colors ${
                      chartGranularity === "day" || (range !== "today" && chartGranularity === "hour")
                        ? "bg-slate-900 text-white"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    Theo ngày
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartGranularity("weekday")}
                    className={`h-8 rounded-lg px-2.5 text-xs font-black transition-colors ${
                      chartGranularity === "weekday"
                        ? "bg-slate-900 text-white"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    Theo thứ
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartMode("revenue")}
                    className={`h-8 rounded-lg px-2.5 text-xs font-black transition-colors ${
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
                    className={`h-8 rounded-lg px-2.5 text-xs font-black transition-colors ${
                      chartMode === "orders"
                        ? "bg-[#0066cc] text-white"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    Lượt đơn
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartMode("guests")}
                    className={`h-8 rounded-lg px-2.5 text-xs font-black transition-colors ${
                      chartMode === "guests"
                        ? "bg-[#0066cc] text-white"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    Lượng khách
                  </button>
                </div>
              </div>

              {trendData.length === 0 ? (
                <div className="flex h-[320px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 text-sm font-semibold text-slate-600">
                  Chưa có dữ liệu biểu đồ cho khoảng thời gian này.
                </div>
              ) : (
                <div className="space-y-2">
                  {!hasChartActivity && (
                    <div className="rounded-md bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600">
                      Chưa phát sinh{" "}
                      {chartMode === "revenue"
                        ? "doanh thu đã thu"
                        : chartMode === "guests"
                          ? "lượt khách"
                          : "đơn hàng"}{" "}
                      trong giai đoạn này.
                    </div>
                  )}
                  <div className="h-[320px] w-full min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      {chartGranularity === "weekday" ? (
                        <BarChart data={trendData} margin={{ top: 10, right: 12, left: 4, bottom: 0 }}>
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
                          <Bar dataKey="value" fill="#0066cc" radius={[6, 6, 0, 0]} />
                        </BarChart>
                      ) : (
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
                      )}
                    </ResponsiveContainer>
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-4">
              {/* Cơ cấu kênh bán */}
              <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-base font-black text-slate-900">Cơ cấu kênh bán</h2>
                  <span className="text-xs font-bold text-slate-500">
                    {stats?.paidOrderCount ?? 0} đã thu · {stats?.unpaidOrderCount ?? 0} chưa thu
                  </span>
                </div>
                {(stats?.channelMix?.length ?? 0) === 0 ? (
                  <p className="text-xs font-semibold text-slate-500">Chưa có dữ liệu kênh bán trong kỳ.</p>
                ) : (
                  <div className="space-y-2.5">
                    {stats!.channelMix.map((ch) => {
                      const pct =
                        channelMixTotal > 0 ? Math.round((ch.revenue / channelMixTotal) * 100) : 0;
                      return (
                        <div key={ch.channel} className="space-y-1">
                          <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                            <span>
                              {CHANNEL_LABELS[ch.channel] ?? ch.channel} ({ch.orders} đơn)
                            </span>
                            <span className="tabular-nums text-slate-900">
                              {formatVnd(ch.revenue)} ({pct}%)
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                            <div
                              className="h-full rounded-full bg-emerald-600"
                              style={{ width: `${Math.min(100, Math.max(2, pct))}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Phương thức thanh toán */}
              <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
                <h2 className="mb-3 text-base font-black text-slate-900">Phương thức thanh toán</h2>
                {(stats?.paymentMethodMix?.length ?? 0) === 0 ? (
                  <p className="text-xs font-semibold text-slate-500">Chưa ghi nhận giao dịch thanh toán.</p>
                ) : (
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
                )}
              </div>

              {/* Hành động nhanh & Auto refresh */}
              <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-black text-slate-900 flex items-center gap-1.5">
                    <Sparkles size={15} className="text-[#0066cc]" />
                    Thao tác nhanh
                  </h2>
                  <button
                    type="button"
                    onClick={() => setAutoRefresh((prev) => !prev)}
                    aria-pressed={autoRefresh}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-black transition-colors ${
                      autoRefresh ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-700"
                    }`}
                  >
                    {autoRefresh ? "Auto refresh ON" : "Auto refresh OFF"}
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { href: "/pos", label: "Mở thu ngân", icon: <TrendingUp size={14} /> },
                    { href: "/admin/menu", label: "Thực đơn", icon: <ListChecks size={14} /> },
                    { href: "/admin/tables", label: "Phòng/Bàn", icon: <Clock3 size={14} /> },
                    { href: "/admin/reports", label: "Báo cáo P&L", icon: <Bell size={14} /> },
                  ].map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-blue-50 hover:text-[#0066cc]"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        {item.icon}
                        {item.label}
                      </span>
                      <ChevronRight size={13} />
                    </Link>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* ROW 3: Hiệu quả thực đơn (Top 10 / Nhóm hàng / Loại món) + Tình trạng hủy món */}
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.45fr_1fr]">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <UtensilsCrossed size={18} className="text-[#0066cc]" />
                  <div>
                    <h2 className="text-base font-black text-slate-900">
                      Hiệu quả thực đơn
                    </h2>
                    <p className="text-xs text-slate-500">
                      Giá vốn BOM · TB/món: <b>{formatVnd(menuAverages.avgPerItem)}</b> · TB đồ ăn:{" "}
                      <b>{formatVnd(menuAverages.avgPerFood)}</b> · TB đồ uống:{" "}
                      <b>{formatVnd(menuAverages.avgPerDrink)}</b>
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {[
                    { id: "items" as const, label: "Top 10 món" },
                    { id: "groups" as const, label: "Theo nhóm" },
                    { id: "types" as const, label: "Theo loại" },
                  ].map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => setMenuViewMode(mode.id)}
                      className={`h-7 rounded-lg px-2.5 text-[11px] font-bold transition ${
                        menuViewMode === mode.id
                          ? "bg-[#0066cc] text-white"
                          : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                  <Link href="/admin/reports" className="ml-1 text-xs font-bold text-[#0066cc] hover:underline">
                    Chi tiết
                  </Link>
                </div>
              </div>

              {(stats?.topProducts?.length ?? 0) === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-8 text-center text-xs font-semibold text-slate-500">
                  Chưa có dữ liệu món bán ra trong kỳ báo cáo.
                </div>
              ) : menuViewMode === "items" ? (
                <div className="overflow-x-auto">
                  <table className="kv-table-compact w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="px-3 py-2 font-black">#</th>
                        <th className="px-3 py-2 font-black">Món ăn / Đồ uống</th>
                        <th className="px-3 py-2 text-right font-black">SL</th>
                        <th className="px-3 py-2 text-right font-black">Doanh thu</th>
                        <th className="px-3 py-2 text-right font-black">Giá vốn</th>
                        <th className="px-3 py-2 text-right font-black">Biên LN</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {stats!.topProducts.map((p, idx) => (
                        <tr key={p.productId} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-black text-slate-400">{idx + 1}</td>
                          <td className="px-3 py-2">
                            <div className="font-bold text-slate-900">{p.name}</div>
                            <div className="text-[11px] text-slate-500">{p.categoryName}</div>
                          </td>
                          <td className="px-3 py-2 text-right font-bold tabular-nums text-slate-800">
                            {p.qty.toLocaleString("vi-VN")} {p.unit}
                          </td>
                          <td className="px-3 py-2 text-right font-bold tabular-nums text-slate-900">
                            {formatVnd(p.amount)}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-slate-600">
                            {formatVnd(p.estimatedCogs)}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <span
                              className={`inline-block rounded-md px-2 py-0.5 font-black ${
                                p.marginPct >= 60
                                  ? "bg-emerald-50 text-emerald-700"
                                  : p.marginPct >= 30
                                    ? "bg-blue-50 text-[#0066cc]"
                                    : "bg-amber-50 text-amber-800"
                              }`}
                            >
                              {p.marginPct.toFixed(1)}%
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="kv-table-compact w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="px-3 py-2 font-black">
                          {menuViewMode === "groups" ? "Nhóm thực đơn" : "Phân loại thực đơn"}
                        </th>
                        <th className="px-3 py-2 text-right font-black">SL bán</th>
                        <th className="px-3 py-2 text-right font-black">Doanh thu</th>
                        <th className="px-3 py-2 text-right font-black">TB / phần</th>
                        <th className="px-3 py-2 text-right font-black">Biên LN gộp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(menuViewMode === "groups" ? menuGroupBreakdown : menuTypeBreakdown).map(
                        (row) => {
                          const profit = row.amount - row.estimatedCogs;
                          const marginPct = row.amount > 0 ? (profit / row.amount) * 100 : 0;
                          const avgDish = row.qty > 0 ? Math.round(row.amount / row.qty) : 0;
                          return (
                            <tr key={row.label} className="hover:bg-slate-50">
                              <td className="px-3 py-2 font-bold text-slate-900">{row.label}</td>
                              <td className="px-3 py-2 text-right font-bold tabular-nums">
                                {row.qty.toLocaleString("vi-VN")}
                              </td>
                              <td className="px-3 py-2 text-right font-bold tabular-nums text-[#0066cc]">
                                {formatVnd(row.amount)}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums text-slate-600">
                                {formatVnd(avgDish)}
                              </td>
                              <td className="px-3 py-2 text-right font-bold text-emerald-700">
                                {marginPct.toFixed(1)}%
                              </td>
                            </tr>
                          );
                        },
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldAlert size={18} className="text-rose-600" />
                  <h2 className="text-base font-black text-slate-900">
                    Tình trạng hủy món &amp; Thất thoát
                  </h2>
                </div>
                <Link href="/admin/audit" className="text-xs font-bold text-[#0066cc] hover:underline">
                  Kiểm toán
                </Link>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div className="rounded-xl border border-rose-100 bg-rose-50/50 p-3">
                  <div className="text-[11px] font-bold text-slate-600">Hủy sau báo bếp</div>
                  <div className="mt-1 text-lg font-black text-rose-700">
                    {stats?.voidBreakdown.postSendVoids ?? 0}
                  </div>
                  <div className="text-[11px] font-semibold text-rose-700">
                    {formatVnd(stats?.voidBreakdown.postSendVoidAmount ?? 0)}
                  </div>
                </div>
                <div className="rounded-xl border border-amber-100 bg-amber-50/50 p-3">
                  <div className="text-[11px] font-bold text-slate-600">Sau tạm tính</div>
                  <div className="mt-1 text-lg font-black text-amber-800">
                    {stats?.voidBreakdown.afterPreBillAnomalies ?? 0}
                  </div>
                  <div className="text-[11px] font-semibold text-amber-800">
                    {formatVnd(stats?.voidBreakdown.afterPreBillAnomalyAmount ?? 0)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-bold text-slate-600">Mở két không bán</div>
                  <div className="mt-1 text-lg font-black text-slate-900">
                    {stats?.voidBreakdown.noSaleDrawerCount ?? 0}
                  </div>
                  <div className="text-[11px] font-semibold text-slate-500">lần mở két</div>
                </div>
              </div>

              <div>
                <div className="mb-2 text-xs font-black uppercase tracking-wider text-slate-500">
                  Top lý do hủy món
                </div>
                {(stats?.voidBreakdown.topVoidReasons.length ?? 0) === 0 ? (
                  <p className="rounded-lg bg-emerald-50/60 px-3 py-2.5 text-xs font-semibold text-emerald-700">
                    Không có món hủy sau khi báo bếp trong kỳ này.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {stats!.voidBreakdown.topVoidReasons.map((r) => (
                      <div
                        key={r.reason}
                        className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs"
                      >
                        <span className="font-bold text-slate-800 truncate">{r.reason}</span>
                        <span className="shrink-0 font-black text-rose-700">
                          {r.count} món · {formatVnd(r.amount)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* ROW 4: Nhân viên trong ca + Cảnh báo thông minh + Hoạt động gần đây */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            {/* Column 1: Nhân viên trong ca */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <UserCheck size={17} className="text-[#0066cc]" />
                  Nhân viên trong ca ({stats?.staffInShift.length ?? 0})
                </h2>
                <Link href="/admin/staff" className="text-xs font-bold text-[#0066cc] hover:underline">
                  Nhân sự
                </Link>
              </div>
              {(stats?.staffInShift.length ?? 0) === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-xs font-semibold text-slate-500">
                  Chưa có nhân viên chấm công hoặc mở ca hôm nay.
                </div>
              ) : (
                <div className="space-y-2">
                  {stats!.staffInShift.map((s) => (
                    <div
                      key={s.userId}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 truncate">{s.name}</div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {s.role} · {s.branchName} · Vào {formatVnTime(s.checkInAt)}
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="font-black text-[#0066cc]">
                          {formatWorkedDuration(s.workedMinutes)}
                        </div>
                        {s.lateMinutes > 0 ? (
                          <span className="inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                            Muộn {s.lateMinutes}p
                          </span>
                        ) : (
                          <span className="inline-block rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                            Đúng giờ
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Column 2: Cảnh báo thông minh */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <AlertTriangle size={17} className="text-amber-600" />
                  Cảnh báo thông minh ({stats?.smartAlerts.length ?? 0})
                </h2>
                <Link href="/admin/inventory" className="text-xs font-bold text-[#0066cc] hover:underline">
                  Kho FEFO
                </Link>
              </div>
              {(stats?.smartAlerts.length ?? 0) === 0 ? (
                <div className="rounded-lg border border-emerald-100 bg-emerald-50/60 p-6 text-center text-xs font-semibold text-emerald-700">
                  Mọi chỉ số tồn kho, hạn dùng FEFO và công nợ đều trong ngưỡng an toàn.
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {stats!.smartAlerts.map((alert) => (
                    <Link
                      key={alert.id}
                      href={alert.href}
                      prefetch={false}
                      className={`block rounded-lg border px-3 py-2.5 text-xs transition hover:shadow-2xs ${
                        alert.severity === "danger"
                          ? "border-rose-200 bg-rose-50/60 hover:border-rose-300"
                          : "border-amber-200 bg-amber-50/60 hover:border-amber-300"
                      }`}
                    >
                      <div
                        className={`font-black ${
                          alert.severity === "danger" ? "text-rose-800" : "text-amber-900"
                        }`}
                      >
                        {alert.title}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-700">{alert.detail}</div>
                    </Link>
                  ))}
                </div>
              )}
            </div>

            {/* Column 3: Hoạt động gần đây */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <Activity size={17} className="text-emerald-600" />
                  Hoạt động gần đây
                </h2>
                <Link href="/admin/audit" className="text-xs font-bold text-[#0066cc] hover:underline">
                  Nhật ký
                </Link>
              </div>
              {(stats?.recentActivity.length ?? 0) === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-xs font-semibold text-slate-500">
                  Chưa có hoạt động kiểm toán nào được ghi nhận.
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {stats!.recentActivity.map((act) => (
                    <div
                      key={act.id}
                      className="flex items-start justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 truncate">{act.action}</div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {act.userName} · {act.entity} · {act.branchName}
                        </div>
                      </div>
                      <span className="shrink-0 font-semibold text-slate-400 tabular-nums">
                        {formatVnTime(act.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
