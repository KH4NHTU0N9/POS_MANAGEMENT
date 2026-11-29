"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  ChevronDown,
  ChevronUp,
  CreditCard,
  Download,
  FileSpreadsheet,
  Filter,
  Globe,
  Layers,
  Loader2,
  Package,
  Receipt,
  RefreshCw,
  Scale,
  Search,
  Store,
  Table as TableIcon,
  TrendingUp,
  UtensilsCrossed,
  Wallet,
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

type RevenueDayPoint = {
  day: string;
  date: string;
  revenue: number;
  orders: number;
};

type DishProfitabilityItem = {
  productId: string;
  name: string;
  categoryName: string;
  unit: string;
  qtySold: number;
  revenue: number;
  estimatedCogs: number;
  grossProfit: number;
  grossMarginPct: number;
};

type ExpenseBreakdownItem = {
  category: string;
  amount: number;
};

type PnlSummary = {
  grossSales: number;
  discounts: number;
  pointsDiscount: number;
  refunds: number;
  netRevenue: number;
  cogs: number;
  grossProfit: number;
  grossMarginPct: number;
  operatingExpenses: number;
  wasteCost: number;
  netProfit: number;
  netMarginPct: number;
  expenseBreakdown: ExpenseBreakdownItem[];
};

type EndOfDayCashflowCategory = {
  type: string;
  category: string;
  count: number;
  amount: number;
};

type EndOfDayProductItem = {
  productId: string;
  name: string;
  unit: string;
  qty: number;
  revenue: number;
};

type TopTableItem = {
  tableName: string;
  orders: number;
  revenue: number;
};

type EndOfDaySummary = {
  sales: {
    revenue: number;
    orders: number;
    paidOrders: number;
    cancelledOrders: number;
    refunds: number;
    avgTicketSize: number;
    totalDiscount: number;
    pointsDiscount: number;
    taxTotal: number;
  };
  cashflow: {
    totalIncome: number;
    totalExpense: number;
    netCashflow: number;
    byCategory: EndOfDayCashflowCategory[];
  };
  products: {
    totalQtySold: number;
    totalRevenue: number;
    items: EndOfDayProductItem[];
  };
  channelsAndTables: {
    channels: ChannelMixItem[];
    topTables: TopTableItem[];
  };
};

type Summary = {
  revenue: number;
  orders: number;
  paidOrders: number;
  unpaidOrders: number;
  partialOrders: number;
  avgTicketSize: number;
  totalDebt: number;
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
  revenueByDay: RevenueDayPoint[];
  topItems: TopItem[];
  dishProfitability: DishProfitabilityItem[];
  pnl: PnlSummary;
  endOfDay: EndOfDaySummary;
};

type DeepMenuItem = {
  productId: string;
  name: string;
  categoryName: string;
  qtySold: number;
  revenue: number;
  cogs: number;
  grossProfit: number;
  unitMargin: number;
  marginPct: number;
  popularityPct: number;
  quadrant: "STAR" | "PLOWHORSE" | "PUZZLE" | "DOG";
};

type DeepTableEfficiencyItem = {
  tableId: string;
  tableName: string;
  group: string;
  capacity: number;
  orders: number;
  revenue: number;
  totalMins: number;
  avgDurationMinutes: number;
  revenuePerOrder: number;
};

type DeepRfmCustomer = {
  customerId: string;
  name: string;
  phone: string;
  group: string;
  orderCount: number;
  totalSpent: number;
  lastOrderAt: string | null;
  recencyDays: number | null;
  rScore: number;
  fScore: number;
  mScore: number;
  segment: "CHAMPION" | "LOYAL" | "PROMISING" | "AT_RISK" | "NEW";
};

type DeepAnalyticsReport = {
  range: string;
  menuEngineering: {
    items: DeepMenuItem[];
    avgPopularityPct: number;
    avgUnitMargin: number;
  };
  tableEfficiency: DeepTableEfficiencyItem[];
  rfm: {
    summary: {
      CHAMPION: number;
      LOYAL: number;
      PROMISING: number;
      AT_RISK: number;
      NEW: number;
    };
    customers: DeepRfmCustomer[];
  };
};

type ChannelFilter = "Tất cả" | "Tại quán" | "Mang đi" | "Giao hàng";
type ReportTab = "overview" | "end_of_day" | "dish_profit" | "pnl" | "deep_analytics";
type EodSubTab = "sales" | "cashflow" | "products" | "channels_tables";
type DishSortKey = "gross_profit_desc" | "revenue_desc" | "margin_desc" | "margin_asc";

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

const REPORT_TABS: ReadonlyArray<{ key: ReportTab; label: string }> = [
  { key: "overview", label: "Tổng quan" },
  { key: "end_of_day", label: "Báo cáo cuối ngày (4 tab)" },
  { key: "dish_profit", label: "Lợi nhuận từng món" },
  { key: "pnl", label: "Tài chính P&L (Lãi ròng)" },
  { key: "deep_analytics", label: "Phân tích chuyên sâu" },
];

const EOD_SUBTABS: ReadonlyArray<{ key: EodSubTab; label: string }> = [
  { key: "sales", label: "Bán hàng" },
  { key: "cashflow", label: "Thu chi" },
  { key: "products", label: "Hàng hóa" },
  { key: "channels_tables", label: "Kênh & Bàn" },
];

const DISH_SORT_OPTIONS: ReadonlyArray<{ key: DishSortKey; label: string }> = [
  { key: "gross_profit_desc", label: "Lãi gộp cao nhất" },
  { key: "revenue_desc", label: "Doanh thu cao nhất" },
  { key: "margin_desc", label: "Biên % cao nhất" },
  { key: "margin_asc", label: "Biên % thấp nhất" },
];

function formatCompactVnd(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}tỷ`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}tr`;
  if (abs >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(Math.round(value));
}

function formatQty(value: number): string {
  const rounded = Number(toNumber(value, 0).toFixed(3));
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return normalized.toLocaleString("vi-VN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  });
}

function formatDeductionVnd(value: number): string {
  const abs = Math.round(Math.abs(toNumber(value, 0)));
  return abs > 0 ? `-${formatVnd(abs)}` : formatVnd(0);
}

function getMarginStyle(pct: number): { text: string; bar: string; badge: string } {
  if (pct < 0) {
    return {
      text: "text-rose-700",
      bar: "bg-rose-500",
      badge: "bg-rose-100 text-rose-800",
    };
  }
  if (pct >= 50) {
    return {
      text: "text-emerald-700",
      bar: "bg-emerald-500",
      badge: "bg-emerald-100 text-emerald-800",
    };
  }
  if (pct >= 30) {
    return {
      text: "text-[#0066cc]",
      bar: "bg-[#0066cc]",
      badge: "bg-blue-100 text-[#0066cc]",
    };
  }
  return {
    text: "text-amber-700",
    bar: "bg-amber-500",
    badge: "bg-amber-100 text-amber-800",
  };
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
      <div className="font-semibold text-slate-600">Số lượng bán: {formatQty(item.qty)}</div>
    </div>
  );
}

function RevenueByDayTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: RevenueDayPoint }>;
}) {
  if (!active || !payload || payload.length === 0 || !payload[0]?.payload) return null;
  const point = payload[0].payload;
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg">
      <div className="font-black text-slate-900">
        Ngày {point.day} ({point.date})
      </div>
      <div className="mt-1 font-bold text-[#0066cc]">Doanh thu: {formatVnd(point.revenue)}</div>
      <div className="font-semibold text-slate-600">
        Số đơn hàng: {point.orders.toLocaleString("vi-VN")} đơn
      </div>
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
  const [activeTab, setActiveTab] = useState<ReportTab>("overview");
  const [eodSubTab, setEodSubTab] = useState<EodSubTab>("sales");
  const [search, setSearch] = useState("");
  const [eodProductSearch, setEodProductSearch] = useState("");
  const [dishSearch, setDishSearch] = useState("");
  const [dishSort, setDishSort] = useState<DishSortKey>("gross_profit_desc");
  const [showExpenseBreakdown, setShowExpenseBreakdown] = useState(true);
  const [viewMode, setViewMode] = useState<"table" | "chart">("table");
  const [notice, setNotice] = useState("Đang tải dữ liệu báo cáo...");
  const [deepReport, setDeepReport] = useState<DeepAnalyticsReport | null>(null);
  const [deepLoading, setDeepLoading] = useState(false);
  const [deepError, setDeepError] = useState<string | null>(null);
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

      const topItems: TopItem[] = Array.isArray(raw.topItems)
        ? raw.topItems.map((it) => ({
            productId: it.productId,
            name: String(it.name ?? ""),
            qty: toNumber(it.qty, 0),
            amount: toNumber(it.amount, 0),
          }))
        : [];

      const paymentMethodMix: PaymentMixItem[] = Array.isArray(raw.paymentMethodMix)
        ? raw.paymentMethodMix.map((it) => ({
            method: String(it.method ?? "OTHER"),
            count: toNumber(it.count, 0),
            amount: toNumber(it.amount, 0),
          }))
        : [];

      const channelMix: ChannelMixItem[] = Array.isArray(raw.channelMix)
        ? raw.channelMix.map((it) => ({
            channel: String(it.channel ?? "DINE_IN"),
            orders: toNumber(it.orders, 0),
            revenue: toNumber(it.revenue, 0),
          }))
        : [];

      const revenueByDay: RevenueDayPoint[] = Array.isArray(raw.revenueByDay)
        ? raw.revenueByDay.map((pt) => ({
            day: String(pt.day ?? ""),
            date: String(pt.date ?? ""),
            revenue: toNumber(pt.revenue, 0),
            orders: toNumber(pt.orders, 0),
          }))
        : [];

      const dishProfitability: DishProfitabilityItem[] = Array.isArray(raw.dishProfitability)
        ? raw.dishProfitability.map((row) => ({
            productId: String(row.productId ?? ""),
            name: String(row.name ?? ""),
            categoryName: String(row.categoryName ?? "Khác"),
            unit: String(row.unit ?? "phần"),
            qtySold: toNumber(row.qtySold, 0),
            revenue: toNumber(row.revenue, 0),
            estimatedCogs: toNumber(row.estimatedCogs, 0),
            grossProfit: toNumber(row.grossProfit, 0),
            grossMarginPct: toNumber(row.grossMarginPct, 0),
          }))
        : [];

      const rawPnl = raw.pnl;
      const pnl: PnlSummary = {
        grossSales: toNumber(rawPnl?.grossSales, 0),
        discounts: toNumber(rawPnl?.discounts, 0),
        pointsDiscount: toNumber(rawPnl?.pointsDiscount, 0),
        refunds: toNumber(rawPnl?.refunds, 0),
        netRevenue: toNumber(rawPnl?.netRevenue, toNumber(raw.revenue, 0)),
        cogs: toNumber(rawPnl?.cogs, toNumber(raw.cogs, 0)),
        grossProfit: toNumber(rawPnl?.grossProfit, toNumber(raw.grossProfit, 0)),
        grossMarginPct: toNumber(rawPnl?.grossMarginPct, toNumber(raw.grossMarginPct, 0)),
        operatingExpenses: toNumber(rawPnl?.operatingExpenses, 0),
        wasteCost: toNumber(rawPnl?.wasteCost, 0),
        netProfit: toNumber(rawPnl?.netProfit, toNumber(raw.grossProfit, 0)),
        netMarginPct: toNumber(rawPnl?.netMarginPct, 0),
        expenseBreakdown: Array.isArray(rawPnl?.expenseBreakdown)
          ? rawPnl.expenseBreakdown.map((item) => ({
              category: String(item.category ?? "Khác"),
              amount: toNumber(item.amount, 0),
            }))
          : [],
      };

      const rawEod = raw.endOfDay;
      const endOfDay: EndOfDaySummary = {
        sales: {
          revenue: toNumber(rawEod?.sales?.revenue, toNumber(raw.revenue, 0)),
          orders: toNumber(rawEod?.sales?.orders, toNumber(raw.orders, 0)),
          paidOrders: toNumber(rawEod?.sales?.paidOrders, toNumber(raw.paidOrders, 0)),
          cancelledOrders: toNumber(rawEod?.sales?.cancelledOrders, 0),
          refunds: toNumber(rawEod?.sales?.refunds, 0),
          avgTicketSize: toNumber(rawEod?.sales?.avgTicketSize, toNumber(raw.avgTicketSize, 0)),
          totalDiscount: toNumber(rawEod?.sales?.totalDiscount, 0),
          pointsDiscount: toNumber(rawEod?.sales?.pointsDiscount, 0),
          taxTotal: toNumber(rawEod?.sales?.taxTotal, 0),
        },
        cashflow: {
          totalIncome: toNumber(rawEod?.cashflow?.totalIncome, 0),
          totalExpense: toNumber(rawEod?.cashflow?.totalExpense, 0),
          netCashflow: toNumber(rawEod?.cashflow?.netCashflow, 0),
          byCategory: Array.isArray(rawEod?.cashflow?.byCategory)
            ? rawEod.cashflow.byCategory.map((item) => ({
                type: String(item.type ?? "INCOME"),
                category: String(item.category ?? "Khác"),
                count: toNumber(item.count, 0),
                amount: toNumber(item.amount, 0),
              }))
            : [],
        },
        products: {
          totalQtySold: toNumber(rawEod?.products?.totalQtySold, 0),
          totalRevenue: toNumber(rawEod?.products?.totalRevenue, 0),
          items: Array.isArray(rawEod?.products?.items)
            ? rawEod.products.items.map((item) => ({
                productId: String(item.productId ?? ""),
                name: String(item.name ?? ""),
                unit: String(item.unit ?? "phần"),
                qty: toNumber(item.qty, 0),
                revenue: toNumber(item.revenue, 0),
              }))
            : [],
        },
        channelsAndTables: {
          channels: Array.isArray(rawEod?.channelsAndTables?.channels)
            ? rawEod.channelsAndTables.channels.map((ch) => ({
                channel: String(ch.channel ?? "DINE_IN"),
                orders: toNumber(ch.orders, 0),
                revenue: toNumber(ch.revenue, 0),
              }))
            : channelMix,
          topTables: Array.isArray(rawEod?.channelsAndTables?.topTables)
            ? rawEod.channelsAndTables.topTables.map((tb) => ({
                tableName: String(tb.tableName ?? ""),
                orders: toNumber(tb.orders, 0),
                revenue: toNumber(tb.revenue, 0),
              }))
            : [],
        },
      };

      return {
        revenue: toNumber(raw.revenue, 0),
        orders: toNumber(raw.orders, 0),
        paidOrders: toNumber(raw.paidOrders, 0),
        unpaidOrders: toNumber(raw.unpaidOrders, 0),
        partialOrders: toNumber(raw.partialOrders, 0),
        avgTicketSize: toNumber(raw.avgTicketSize, 0),
        totalDebt: toNumber(raw.totalDebt, 0),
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
        revenueByDay,
        topItems,
        dishProfitability,
        pnl,
        endOfDay,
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

  const fetchDeepReport = useCallback(
    async (targetRange: DateRangeKey, signal?: AbortSignal) => {
      setDeepLoading(true);
      try {
        const url = withBranchParam(
          `/api/admin/reports/deep?range=${encodeURIComponent(targetRange)}`,
          { allowAggregate: false },
        );
        const res = await fetch(url, { signal, cache: "no-store" });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? `Lỗi tải phân tích chuyên sâu (HTTP ${res.status})`);
        }
        const data = (await res.json()) as DeepAnalyticsReport;
        setDeepReport(data);
        setDeepError(null);
      } catch (err) {
        if (signal?.aborted) return;
        setDeepError(
          err instanceof Error ? err.message : "Không thể tải dữ liệu phân tích chuyên sâu.",
        );
      } finally {
        if (!signal?.aborted) setDeepLoading(false);
      }
    },
    [withBranchParam],
  );

  useEffect(() => {
    if (activeTab !== "deep_analytics") return;
    const controller = new AbortController();
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void fetchDeepReport(range, controller.signal);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [activeTab, effectiveBranchId, fetchDeepReport, range]);

  async function handleRefresh() {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setRefreshing(true);
    try {
      const [loaded] = await Promise.all([
        fetchSummary(range, channel, controller.signal),
        activeTab === "deep_analytics"
          ? fetchDeepReport(range, controller.signal)
          : Promise.resolve(),
      ]);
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

  const filteredEodProducts = useMemo(() => {
    const q = eodProductSearch.trim().toLowerCase();
    const items = summary?.endOfDay.products.items ?? [];
    return items.filter(
      (item) =>
        !q ||
        item.name.toLowerCase().includes(q) ||
        item.unit.toLowerCase().includes(q),
    );
  }, [summary?.endOfDay.products.items, eodProductSearch]);

  const dishTotals = useMemo(() => {
    const list = summary?.dishProfitability ?? [];
    const totalRevenue = list.reduce((sum, item) => sum + item.revenue, 0);
    const totalCogs = list.reduce((sum, item) => sum + item.estimatedCogs, 0);
    const totalGrossProfit = list.reduce((sum, item) => sum + item.grossProfit, 0);
    const avgMarginPct =
      totalRevenue > 0 ? Number(((totalGrossProfit / totalRevenue) * 100).toFixed(2)) : 0;
    return { totalRevenue, totalCogs, totalGrossProfit, avgMarginPct, count: list.length };
  }, [summary?.dishProfitability]);

  const filteredAndSortedDishes = useMemo(() => {
    const q = dishSearch.trim().toLowerCase();
    const base = (summary?.dishProfitability ?? []).filter(
      (item) =>
        !q ||
        item.name.toLowerCase().includes(q) ||
        item.categoryName.toLowerCase().includes(q),
    );
    return [...base].sort((a, b) => {
      switch (dishSort) {
        case "gross_profit_desc":
          return b.grossProfit - a.grossProfit || b.revenue - a.revenue;
        case "revenue_desc":
          return b.revenue - a.revenue || b.grossProfit - a.grossProfit;
        case "margin_desc":
          return b.grossMarginPct - a.grossMarginPct || b.grossProfit - a.grossProfit;
        case "margin_asc":
          return a.grossMarginPct - b.grossMarginPct || a.grossProfit - b.grossProfit;
      }
    });
  }, [summary?.dishProfitability, dishSearch, dishSort]);

  const paymentTotal = useMemo(
    () => (summary?.paymentMethodMix ?? []).reduce((sum, item) => sum + item.amount, 0),
    [summary?.paymentMethodMix],
  );

  const eodChannelTotal = useMemo(
    () =>
      (summary?.endOfDay.channelsAndTables.channels ?? []).reduce(
        (sum, item) => sum + item.revenue,
        0,
      ),
    [summary?.endOfDay.channelsAndTables.channels],
  );

  const topTableTotal = useMemo(
    () =>
      (summary?.endOfDay.channelsAndTables.topTables ?? []).reduce(
        (sum, item) => sum + item.revenue,
        0,
      ),
    [summary?.endOfDay.channelsAndTables.topTables],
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
      ["Chi phí vận hành", "", summary.pnl.operatingExpenses],
      ["Xuất hủy kho (WASTE)", "", summary.pnl.wasteCost],
      ["Lợi nhuận ròng (Net Profit)", `${summary.pnl.netMarginPct}%`, summary.pnl.netProfit],
      [
        "Chênh lệch ca thu ngân",
        `${summary.varianceShiftCount}/${summary.closedShiftCount} ca lệch`,
        summary.shiftVariance,
      ],
      ["Tổng đơn hàng hợp lệ", summary.orders, ""],
      ["Đơn đã thanh toán đủ", summary.paidOrders, ""],
      ["Đơn trả một phần", summary.partialOrders, ""],
      ["Đơn đã hủy", summary.endOfDay.sales.cancelledOrders, ""],
      ["Giá trị trung bình/đơn", "", summary.avgTicketSize],
      ["--- Cơ cấu thanh toán ---", "Số lượt", "Số tiền (VND)"],
      ...summary.paymentMethodMix.map((p) => [PAYMENT_LABELS[p.method] ?? p.method, p.count, p.amount]),
      ["--- Top sản phẩm ---", "Số lượng bán", "Doanh thu (VND)"],
      ...filteredTopItems.map((item) => [item.name, formatQty(item.qty), item.amount]),
      ["--- Lợi nhuận từng món (Top 30) ---", "SL bán / Biên %", "Lãi gộp (VND)"],
      ...summary.dishProfitability.map((dish) => [
        `${dish.name} (${dish.categoryName})`,
        `${formatQty(dish.qtySold)} ${dish.unit} · ${dish.grossMarginPct}%`,
        dish.grossProfit,
      ]),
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

  const pnl = summary?.pnl;
  const pnlScaleMax = Math.max(
    pnl?.grossSales ?? 0,
    pnl?.netRevenue ?? 0,
    pnl?.cogs ?? 0,
    (pnl?.operatingExpenses ?? 0) + (pnl?.wasteCost ?? 0),
    Math.abs(pnl?.netProfit ?? 0),
    1,
  );

  function pctOfNetRevenue(val: number): string {
    const base = pnl?.netRevenue ?? 0;
    if (base <= 0) return "—";
    return `${((val / base) * 100).toFixed(1)}%`;
  }

  return (
    <AppShell
      title="Báo cáo"
      subtitle="Báo cáo kinh doanh chuẩn KiotViet: Tổng quan, Cuối ngày 4 phân hệ, Lợi nhuận từng món (BOM) và Tài chính P&L Lãi ròng."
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

        {/* Top 4-Tab Bar */}
        <div
          role="tablist"
          aria-label="Phân hệ báo cáo"
          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-200 bg-white p-1.5 shadow-sm"
        >
          {REPORT_TABS.map((tab) => {
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.key)}
                className={`inline-flex h-10 items-center gap-2 rounded-md px-4 text-xs font-black transition-colors ${
                  active
                    ? "bg-[#0066cc] text-white shadow-sm"
                    : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                {tab.key === "overview" && <BarChart3 size={15} />}
                {tab.key === "end_of_day" && <Receipt size={15} />}
                {tab.key === "dish_profit" && <UtensilsCrossed size={15} />}
                {tab.key === "pnl" && <Wallet size={15} />}
                {tab.key === "deep_analytics" && <BarChart3 size={15} />}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Shared Filter Bar */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex gap-1.5">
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
              <span className="hidden text-xs font-semibold text-slate-500 xl:inline">{notice}</span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeTab === "overview" && (
                <>
                  <div className="relative min-w-[200px] flex-1 lg:w-64">
                    <Search
                      size={15}
                      className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                    />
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
                </>
              )}
              <button
                type="button"
                onClick={() => void handleRefresh()}
                disabled={refreshing}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-black text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
              >
                <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />
                Làm mới
              </button>
            </div>
          </div>
        </div>

        {/* Loading skeleton when initial fetch is in flight */}
        {loading && !summary ? (
          <div className="flex h-72 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white text-sm font-semibold text-slate-600 shadow-sm">
            <Loader2 size={18} className="animate-spin text-[#0066cc]" />
            Đang tổng hợp dữ liệu báo cáo...
          </div>
        ) : activeTab === "overview" ? (
          /* ===================== TAB 1: TỔNG QUAN ===================== */
          <div className="space-y-4">
            {/* Primary Financial P&L Cards */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Doanh thu</div>
                <div className="mt-2 text-2xl font-black text-slate-900">
                  {formatVnd(summary?.revenue ?? 0)}
                </div>
                <div className="mt-1 text-xs font-semibold text-slate-600">
                  TB/đơn: {formatVnd(summary?.avgTicketSize ?? 0)} ·{" "}
                  {(summary?.paidOrders ?? 0).toLocaleString("vi-VN")}/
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
                  Biên lợi nhuận gộp: {(summary?.grossMarginPct ?? 0).toFixed(1)}% · Lãi ròng:{" "}
                  <span className={(pnl?.netProfit ?? 0) < 0 ? "text-rose-700" : "text-emerald-700"}>
                    {formatVnd(pnl?.netProfit ?? 0)}
                  </span>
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
                  {summary?.varianceShiftCount ?? 0} / {summary?.closedShiftCount ?? 0} ca đóng có lệch két
                </div>
              </div>
            </div>

            {/* Revenue by Day Chart */}
            <div className="min-w-0 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="inline-flex items-center gap-2 text-base font-black text-slate-900">
                  <BarChart3 size={16} className="text-[#0066cc]" />
                  Biểu đồ doanh thu theo ngày
                </h3>
                <span className="text-xs font-bold text-slate-600">
                  {RANGE_OPTIONS.find((r) => r.key === range)?.label} · Kênh: {channel}
                </span>
              </div>
              {(summary?.revenueByDay?.length ?? 0) === 0 ? (
                <div className="flex h-52 items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  Chưa có dữ liệu doanh thu theo ngày trong kỳ báo cáo.
                </div>
              ) : (
                <div className="h-[240px] w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={summary!.revenueByDay}
                      margin={{ top: 8, right: 12, left: 4, bottom: 4 }}
                    >
                      <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="#e2e8f0" />
                      <XAxis
                        dataKey="day"
                        axisLine={false}
                        tickLine={false}
                        tick={{ fill: "#475569", fontSize: 11, fontWeight: 600 }}
                      />
                      <YAxis
                        axisLine={false}
                        tickLine={false}
                        width={60}
                        tickFormatter={(val: number) => formatCompactVnd(val)}
                        tick={{ fill: "#475569", fontSize: 11, fontWeight: 600 }}
                      />
                      <Tooltip content={<RevenueByDayTooltip />} />
                      <Bar dataKey="revenue" fill="#0066cc" radius={[6, 6, 0, 0]} maxBarSize={42} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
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
                    {summary?.channelMix?.length ?? 0} kênh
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

              {filteredTopItems.length === 0 ? (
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
                            {formatQty(item.qty)}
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
        ) : activeTab === "end_of_day" ? (
          /* ===================== TAB 2: BÁO CÁO CUỐI NGÀY (4 SUB-TABS) ===================== */
          <div className="space-y-4">
            {/* 4 Sub-tabs Strip */}
            <div
              role="tablist"
              aria-label="Phân hệ báo cáo cuối ngày"
              className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white p-2 shadow-sm"
            >
              {EOD_SUBTABS.map((sub, idx) => {
                const active = eodSubTab === sub.key;
                return (
                  <button
                    key={sub.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setEodSubTab(sub.key)}
                    className={`inline-flex h-9 items-center gap-2 rounded-lg px-3.5 text-xs font-black transition-colors ${
                      active
                        ? "bg-slate-900 text-white"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    <span
                      className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-black ${
                        active ? "bg-white/20 text-white" : "bg-white text-slate-700"
                      }`}
                    >
                      {idx + 1}
                    </span>
                    <span>{sub.label}</span>
                  </button>
                );
              })}
            </div>

            {eodSubTab === "sales" && summary && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Doanh thu thực thu
                    </div>
                    <div className="mt-2 text-2xl font-black text-[#0066cc]">
                      {formatVnd(summary.endOfDay.sales.revenue)}
                    </div>
                    <div className="mt-1 text-xs font-semibold text-slate-600">
                      TB/đơn: {formatVnd(summary.endOfDay.sales.avgTicketSize)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Đơn hàng (Đã thu / Hủy)
                    </div>
                    <div className="mt-2 text-2xl font-black text-slate-900">
                      {summary.endOfDay.sales.paidOrders.toLocaleString("vi-VN")}{" "}
                      <span className="text-base font-bold text-slate-400">/</span>{" "}
                      <span className="text-rose-700">
                        {summary.endOfDay.sales.cancelledOrders.toLocaleString("vi-VN")}
                      </span>
                    </div>
                    <div className="mt-1 text-xs font-semibold text-slate-600">
                      Tổng đơn hợp lệ: {summary.endOfDay.sales.orders.toLocaleString("vi-VN")} đơn
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Giảm giá &amp; Đổi điểm
                    </div>
                    <div className="mt-2 text-2xl font-black text-amber-700">
                      {formatVnd(
                        summary.endOfDay.sales.totalDiscount + summary.endOfDay.sales.pointsDiscount,
                      )}
                    </div>
                    <div className="mt-1 text-xs font-semibold text-slate-600">
                      KM: {formatVnd(summary.endOfDay.sales.totalDiscount)} · Điểm:{" "}
                      {formatVnd(summary.endOfDay.sales.pointsDiscount)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Thuế VAT &amp; Hoàn trả
                    </div>
                    <div className="mt-2 text-2xl font-black text-slate-900">
                      {formatVnd(summary.endOfDay.sales.taxTotal)}
                    </div>
                    <div className="mt-1 text-xs font-semibold text-rose-700">
                      Hoàn tiền đơn hàng: {formatVnd(summary.endOfDay.sales.refunds)}
                    </div>
                  </div>
                </div>

                <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
                  <div className="border-b border-slate-200 bg-slate-50 px-4 py-3">
                    <h3 className="text-sm font-black text-slate-900">
                      Chi tiết chỉ tiêu bán hàng cuối ngày
                    </h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="min-w-full text-left text-sm">
                      <thead className="bg-slate-50/70 text-xs uppercase text-slate-600">
                        <tr>
                          <th className="px-4 py-2.5 font-black">Chỉ tiêu</th>
                          <th className="px-4 py-2.5 font-black">Diễn giải</th>
                          <th className="px-4 py-2.5 text-right font-black">Giá trị</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        <tr>
                          <td className="px-4 py-3 font-bold text-slate-900">Doanh thu thực thu</td>
                          <td className="px-4 py-3 text-xs text-slate-600">
                            Tổng tiền đã thu từ đơn PAID và phần đã thu của đơn PARTIAL
                          </td>
                          <td className="px-4 py-3 text-right font-black tabular-nums text-[#0066cc]">
                            {formatVnd(summary.endOfDay.sales.revenue)}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-4 py-3 font-bold text-slate-900">Tổng số đơn hợp lệ</td>
                          <td className="px-4 py-3 text-xs text-slate-600">
                            Không bao gồm đơn đã hủy (PAID: {summary.endOfDay.sales.paidOrders} · Trả một
                            phần: {summary.partialOrders} · Chưa thu: {summary.unpaidOrders})
                          </td>
                          <td className="px-4 py-3 text-right font-bold tabular-nums text-slate-900">
                            {summary.endOfDay.sales.orders.toLocaleString("vi-VN")} đơn
                          </td>
                        </tr>
                        <tr>
                          <td className="px-4 py-3 font-bold text-slate-900">Đơn đã thanh toán đủ</td>
                          <td className="px-4 py-3 text-xs text-slate-600">
                            Hóa đơn hoàn tất thanh toán 100%
                          </td>
                          <td className="px-4 py-3 text-right font-bold tabular-nums text-emerald-700">
                            {summary.endOfDay.sales.paidOrders.toLocaleString("vi-VN")} đơn
                          </td>
                        </tr>
                        <tr>
                          <td className="px-4 py-3 font-bold text-slate-900">Đơn đã hủy</td>
                          <td className="px-4 py-3 text-xs text-slate-600">
                            Đơn có trạng thái CANCELLED trong kỳ
                          </td>
                          <td className="px-4 py-3 text-right font-bold tabular-nums text-rose-700">
                            {summary.endOfDay.sales.cancelledOrders.toLocaleString("vi-VN")} đơn
                          </td>
                        </tr>
                        <tr>
                          <td className="px-4 py-3 font-bold text-slate-900">Giá trị bình quân / đơn</td>
                          <td className="px-4 py-3 text-xs text-slate-600">
                            Doanh thu thực thu chia số đơn đã phát sinh thanh toán
                          </td>
                          <td className="px-4 py-3 text-right font-bold tabular-nums text-slate-900">
                            {formatVnd(summary.endOfDay.sales.avgTicketSize)}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-4 py-3 font-bold text-slate-900">Tổng giảm giá / khuyến mại</td>
                          <td className="px-4 py-3 text-xs text-slate-600">
                            Chiết khấu hóa đơn, mã giảm giá, chương trình khuyến mại
                          </td>
                          <td className="px-4 py-3 text-right font-bold tabular-nums text-amber-700">
                            {formatVnd(summary.endOfDay.sales.totalDiscount)}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-4 py-3 font-bold text-slate-900">Giảm trừ đổi điểm tích lũy</td>
                          <td className="px-4 py-3 text-xs text-slate-600">
                            Tổng giá trị VNĐ khách đã quy đổi từ điểm thành viên
                          </td>
                          <td className="px-4 py-3 text-right font-bold tabular-nums text-purple-700">
                            {formatVnd(summary.endOfDay.sales.pointsDiscount)}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-4 py-3 font-bold text-slate-900">Tổng thuế VAT</td>
                          <td className="px-4 py-3 text-xs text-slate-600">
                            Thuế GTGT ghi nhận trên các hóa đơn đã thu
                          </td>
                          <td className="px-4 py-3 text-right font-bold tabular-nums text-slate-900">
                            {formatVnd(summary.endOfDay.sales.taxTotal)}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-4 py-3 font-bold text-slate-900">Hoàn tiền đơn hàng</td>
                          <td className="px-4 py-3 text-xs text-slate-600">
                            Phiếu chi hoàn tiền (loại trừ bút toán đã đảo)
                          </td>
                          <td className="px-4 py-3 text-right font-bold tabular-nums text-rose-700">
                            {formatVnd(summary.endOfDay.sales.refunds)}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {eodSubTab === "cashflow" && summary && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-4 shadow-sm">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold uppercase tracking-wider text-emerald-800">
                        Tổng thu sổ quỹ
                      </span>
                      <ArrowUpRight size={16} className="text-emerald-700" />
                    </div>
                    <div className="mt-2 text-2xl font-black text-emerald-800">
                      {formatVnd(summary.endOfDay.cashflow.totalIncome)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-rose-200 bg-rose-50/60 p-4 shadow-sm">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold uppercase tracking-wider text-rose-800">
                        Tổng chi sổ quỹ
                      </span>
                      <ArrowDownRight size={16} className="text-rose-700" />
                    </div>
                    <div className="mt-2 text-2xl font-black text-rose-800">
                      {formatVnd(summary.endOfDay.cashflow.totalExpense)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Dòng tiền ròng (Thu - Chi)
                    </div>
                    <div
                      className={`mt-2 text-2xl font-black ${
                        summary.endOfDay.cashflow.netCashflow < 0
                          ? "text-rose-700"
                          : "text-emerald-700"
                      }`}
                    >
                      {formatVnd(summary.endOfDay.cashflow.netCashflow)}
                    </div>
                  </div>
                </div>

                <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
                  <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
                    <h3 className="text-sm font-black text-slate-900">
                      Bảng kê Thu – Chi theo hạng mục sổ quỹ
                    </h3>
                    <span className="text-xs font-bold text-slate-600">
                      {summary.endOfDay.cashflow.byCategory.length} hạng mục
                    </span>
                  </div>
                  {summary.endOfDay.cashflow.byCategory.length === 0 ? (
                    <div className="p-8 text-center text-sm font-semibold text-slate-600">
                      Chưa phát sinh phiếu thu / phiếu chi sổ quỹ trong kỳ báo cáo này.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="min-w-full text-left text-sm">
                        <thead className="bg-slate-50/70 text-xs uppercase text-slate-600">
                          <tr>
                            <th className="px-4 py-2.5 font-black">Loại phiếu</th>
                            <th className="px-4 py-2.5 font-black">Hạng mục thu / chi</th>
                            <th className="px-4 py-2.5 text-right font-black">Số phiếu</th>
                            <th className="px-4 py-2.5 text-right font-black">Tổng tiền</th>
                            <th className="px-4 py-2.5 text-right font-black">Tỷ trọng cùng nhóm</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {summary.endOfDay.cashflow.byCategory.map((entry) => {
                            const isIncome = entry.type === "INCOME";
                            const groupTotal = isIncome
                              ? summary.endOfDay.cashflow.totalIncome
                              : summary.endOfDay.cashflow.totalExpense;
                            const sharePct =
                              groupTotal > 0 ? ((entry.amount / groupTotal) * 100).toFixed(1) : "0.0";
                            return (
                              <tr
                                key={`${entry.type}-${entry.category}`}
                                className="hover:bg-blue-50/40"
                              >
                                <td className="px-4 py-3">
                                  <span
                                    className={`inline-flex rounded-md px-2 py-0.5 text-xs font-black ${
                                      isIncome
                                        ? "bg-emerald-100 text-emerald-800"
                                        : "bg-rose-100 text-rose-800"
                                    }`}
                                  >
                                    {isIncome ? "Phiếu thu" : "Phiếu chi"}
                                  </span>
                                </td>
                                <td className="px-4 py-3 font-bold text-slate-900">
                                  {entry.category}
                                </td>
                                <td className="px-4 py-3 text-right font-semibold tabular-nums text-slate-700">
                                  {entry.count.toLocaleString("vi-VN")}
                                </td>
                                <td
                                  className={`px-4 py-3 text-right font-black tabular-nums ${
                                    isIncome ? "text-emerald-700" : "text-rose-700"
                                  }`}
                                >
                                  {isIncome ? "+" : "-"}
                                  {formatVnd(entry.amount)}
                                </td>
                                <td className="px-4 py-3 text-right text-xs font-bold tabular-nums text-slate-600">
                                  {sharePct}%
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {eodSubTab === "products" && summary && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Tổng số lượng hàng hóa bán ra
                    </div>
                    <div className="mt-2 text-2xl font-black text-slate-900">
                      {formatQty(summary.endOfDay.products.totalQtySold)}
                    </div>
                    <div className="mt-1 text-xs font-semibold text-slate-600">
                      Gồm {summary.endOfDay.products.items.length} mặt hàng phát sinh giao dịch
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Tổng doanh thu hàng hóa
                    </div>
                    <div className="mt-2 text-2xl font-black text-[#0066cc]">
                      {formatVnd(summary.endOfDay.products.totalRevenue)}
                    </div>
                    <div className="mt-1 text-xs font-semibold text-slate-600">
                      Tính trên các món hợp lệ của đơn đã thu / thu một phần
                    </div>
                  </div>
                </div>

                <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
                  <div className="flex flex-col gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <h3 className="text-sm font-black text-slate-900">
                      Bảng kê chi tiết hàng hóa bán ra
                    </h3>
                    <div className="relative sm:w-64">
                      <Search
                        size={14}
                        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                      />
                      <input
                        type="search"
                        value={eodProductSearch}
                        onChange={(e) => setEodProductSearch(e.target.value)}
                        placeholder="Lọc tên món, đơn vị..."
                        aria-label="Lọc hàng hóa bán ra"
                        className="h-8 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 text-xs font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
                      />
                    </div>
                  </div>
                  {filteredEodProducts.length === 0 ? (
                    <div className="p-8 text-center text-sm font-semibold text-slate-600">
                      Chưa có hàng hóa nào phù hợp trong kỳ báo cáo.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="min-w-full text-left text-sm">
                        <thead className="bg-slate-50/70 text-xs uppercase text-slate-600">
                          <tr>
                            <th className="px-4 py-2.5 font-black">#</th>
                            <th className="px-4 py-2.5 font-black">Mặt hàng</th>
                            <th className="px-4 py-2.5 font-black">Đơn vị</th>
                            <th className="px-4 py-2.5 text-right font-black">Số lượng bán</th>
                            <th className="px-4 py-2.5 text-right font-black">Doanh thu</th>
                            <th className="px-4 py-2.5 text-right font-black">Tỷ trọng</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {filteredEodProducts.map((item, idx) => {
                            const share =
                              summary.endOfDay.products.totalRevenue > 0
                                ? ((item.revenue / summary.endOfDay.products.totalRevenue) * 100).toFixed(1)
                                : "0.0";
                            return (
                              <tr key={item.productId || item.name} className="hover:bg-blue-50/40">
                                <td className="px-4 py-3 text-xs font-bold text-slate-500">
                                  {idx + 1}
                                </td>
                                <td className="px-4 py-3 font-bold text-slate-900">{item.name}</td>
                                <td className="px-4 py-3">
                                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700">
                                    {item.unit}
                                  </span>
                                </td>
                                <td className="px-4 py-3 text-right font-bold tabular-nums text-slate-800">
                                  {formatQty(item.qty)}{" "}
                                  <span className="text-xs font-semibold text-slate-500">
                                    {item.unit}
                                  </span>
                                </td>
                                <td className="px-4 py-3 text-right font-black tabular-nums text-[#0066cc]">
                                  {formatVnd(item.revenue)}
                                </td>
                                <td className="px-4 py-3 text-right text-xs font-bold tabular-nums text-slate-600">
                                  {share}%
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {eodSubTab === "channels_tables" && summary && (
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                {/* Channels Breakdown */}
                <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
                  <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
                    <h3 className="inline-flex items-center gap-2 text-sm font-black text-slate-900">
                      <Store size={15} className="text-[#0066cc]" />
                      Doanh thu theo kênh bán hàng
                    </h3>
                    <span className="text-xs font-bold text-slate-600">
                      {formatVnd(eodChannelTotal)}
                    </span>
                  </div>
                  {summary.endOfDay.channelsAndTables.channels.length === 0 ? (
                    <div className="p-8 text-center text-xs font-semibold text-slate-600">
                      Chưa có đơn hàng phát sinh theo kênh.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="min-w-full text-left text-sm">
                        <thead className="bg-slate-50/70 text-xs uppercase text-slate-600">
                          <tr>
                            <th className="px-4 py-2.5 font-black">Kênh bán</th>
                            <th className="px-4 py-2.5 text-right font-black">Số đơn</th>
                            <th className="px-4 py-2.5 text-right font-black">Doanh thu</th>
                            <th className="px-4 py-2.5 text-right font-black">Tỷ trọng</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {summary.endOfDay.channelsAndTables.channels.map((ch) => {
                            const pct =
                              eodChannelTotal > 0
                                ? Math.round((ch.revenue / eodChannelTotal) * 100)
                                : 0;
                            return (
                              <tr key={ch.channel} className="hover:bg-blue-50/40">
                                <td className="px-4 py-3 font-bold text-slate-900">
                                  {CHANNEL_LABELS[ch.channel] ?? ch.channel}
                                </td>
                                <td className="px-4 py-3 text-right font-semibold tabular-nums text-slate-700">
                                  {ch.orders.toLocaleString("vi-VN")}
                                </td>
                                <td className="px-4 py-3 text-right font-black tabular-nums text-[#0066cc]">
                                  {formatVnd(ch.revenue)}
                                </td>
                                <td className="px-4 py-3 text-right">
                                  <div className="inline-flex items-center gap-2">
                                    <div className="h-2 w-16 overflow-hidden rounded-full bg-slate-100">
                                      <div
                                        className="h-full rounded-full bg-[#0066cc]"
                                        style={{ width: `${Math.min(100, Math.max(2, pct))}%` }}
                                      />
                                    </div>
                                    <span className="w-9 text-right text-xs font-bold tabular-nums text-slate-700">
                                      {pct}%
                                    </span>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Top Tables Ranking */}
                <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
                  <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
                    <h3 className="inline-flex items-center gap-2 text-sm font-black text-slate-900">
                      <Layers size={15} className="text-emerald-600" />
                      Xếp hạng doanh thu theo Bàn (Top 20)
                    </h3>
                    <span className="text-xs font-bold text-slate-600">
                      {formatVnd(topTableTotal)}
                    </span>
                  </div>
                  {summary.endOfDay.channelsAndTables.topTables.length === 0 ? (
                    <div className="p-8 text-center text-xs font-semibold text-slate-600">
                      Chưa có dữ liệu đơn phục vụ tại bàn trong kỳ này.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="min-w-full text-left text-sm">
                        <thead className="bg-slate-50/70 text-xs uppercase text-slate-600">
                          <tr>
                            <th className="px-4 py-2.5 font-black">Hạng</th>
                            <th className="px-4 py-2.5 font-black">Tên bàn</th>
                            <th className="px-4 py-2.5 text-right font-black">Số lượt đơn</th>
                            <th className="px-4 py-2.5 text-right font-black">Doanh thu</th>
                            <th className="px-4 py-2.5 text-right font-black">TB / lượt</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {summary.endOfDay.channelsAndTables.topTables.map((tb, idx) => {
                            const avgPerOrder =
                              tb.orders > 0 ? Math.round(tb.revenue / tb.orders) : 0;
                            return (
                              <tr key={tb.tableName} className="hover:bg-blue-50/40">
                                <td className="px-4 py-3">
                                  <span
                                    className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-black ${
                                      idx === 0
                                        ? "bg-amber-100 text-amber-800"
                                        : idx === 1
                                          ? "bg-slate-200 text-slate-800"
                                          : idx === 2
                                            ? "bg-orange-100 text-orange-800"
                                            : "bg-slate-100 text-slate-600"
                                    }`}
                                  >
                                    {idx + 1}
                                  </span>
                                </td>
                                <td className="px-4 py-3 font-bold text-slate-900">
                                  {tb.tableName}
                                </td>
                                <td className="px-4 py-3 text-right font-semibold tabular-nums text-slate-700">
                                  {tb.orders.toLocaleString("vi-VN")}
                                </td>
                                <td className="px-4 py-3 text-right font-black tabular-nums text-[#0066cc]">
                                  {formatVnd(tb.revenue)}
                                </td>
                                <td className="px-4 py-3 text-right text-xs font-bold tabular-nums text-slate-600">
                                  {formatVnd(avgPerOrder)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : activeTab === "dish_profit" ? (
          /* ===================== TAB 3: LỢI NHUẬN TỪNG MÓN ===================== */
          <div className="space-y-4">
            {/* Summary Strip */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Tổng doanh thu món (Top 30)
                </div>
                <div className="mt-2 text-2xl font-black text-[#0066cc]">
                  {formatVnd(dishTotals.totalRevenue)}
                </div>
                <div className="mt-1 text-xs font-semibold text-slate-600">
                  {dishTotals.count} món ăn phát sinh doanh thu
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Tổng giá vốn BOM ước tính
                </div>
                <div className="mt-2 text-2xl font-black text-slate-900">
                  {formatVnd(dishTotals.totalCogs)}
                </div>
                <div className="mt-1 text-xs font-semibold text-slate-600">
                  Tính từ định lượng BOM đệ quy &amp; giá lô FIFO
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Tổng lãi gộp theo món
                </div>
                <div
                  className={`mt-2 text-2xl font-black ${
                    dishTotals.totalGrossProfit < 0 ? "text-rose-700" : "text-emerald-700"
                  }`}
                >
                  {formatVnd(dishTotals.totalGrossProfit)}
                </div>
                <div className="mt-1 text-xs font-semibold text-slate-600">
                  Doanh thu món trừ giá vốn BOM
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Biên lợi nhuận gộp TB
                </div>
                <div
                  className={`mt-2 text-2xl font-black ${getMarginStyle(dishTotals.avgMarginPct).text}`}
                >
                  {dishTotals.avgMarginPct.toFixed(1)}%
                </div>
                <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] font-bold">
                  <span className="text-emerald-700">≥50% Tốt</span>
                  <span className="text-slate-300">·</span>
                  <span className="text-[#0066cc]">30–49% Khá</span>
                  <span className="text-slate-300">·</span>
                  <span className="text-amber-700">&lt;30% Thấp</span>
                  <span className="text-slate-300">·</span>
                  <span className="text-rose-700">&lt;0% Lỗ</span>
                </div>
              </div>
            </div>

            {/* Sort + Search Controls */}
            <div className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs font-black uppercase text-slate-600">Sắp xếp:</span>
                {DISH_SORT_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setDishSort(opt.key)}
                    className={`h-8 rounded-lg px-3 text-xs font-bold transition-colors ${
                      dishSort === opt.key
                        ? "bg-[#0066cc] text-white"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="relative lg:w-72">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                />
                <input
                  type="search"
                  value={dishSearch}
                  onChange={(e) => setDishSearch(e.target.value)}
                  placeholder="Tìm món ăn hoặc danh mục..."
                  aria-label="Tìm món ăn trong bảng lợi nhuận"
                  className="h-9 w-full rounded-lg border border-slate-300 pl-8 pr-3 text-xs font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
                />
              </div>
            </div>

            {/* Dish Profitability Table */}
            <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
              {filteredAndSortedDishes.length === 0 ? (
                <div className="p-10 text-center text-sm font-semibold text-slate-600">
                  Chưa có dữ liệu lợi nhuận món ăn phù hợp với bộ lọc hiện tại.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-left text-sm">
                    <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                      <tr>
                        <th className="px-4 py-3 font-black">Món ăn</th>
                        <th className="px-4 py-3 font-black">Danh mục</th>
                        <th className="px-4 py-3 text-right font-black">SL bán</th>
                        <th className="px-4 py-3 text-right font-black">Doanh thu</th>
                        <th className="px-4 py-3 text-right font-black">Giá vốn BOM</th>
                        <th className="px-4 py-3 text-right font-black">Lãi gộp</th>
                        <th className="min-w-[170px] px-4 py-3 text-right font-black">
                          Biên lợi nhuận (%)
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredAndSortedDishes.map((dish, idx) => {
                        const style = getMarginStyle(dish.grossMarginPct);
                        const barWidth = Math.min(100, Math.max(4, Math.abs(dish.grossMarginPct)));
                        return (
                          <tr key={dish.productId || dish.name} className="hover:bg-blue-50/40">
                            <td className="px-4 py-3.5 font-bold text-slate-900">
                              <span className="mr-1.5 text-xs font-bold text-slate-400">
                                {idx + 1}.
                              </span>
                              {dish.name}
                            </td>
                            <td className="px-4 py-3.5">
                              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700">
                                {dish.categoryName}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-4 py-3.5 text-right font-semibold tabular-nums text-slate-800">
                              {formatQty(dish.qtySold)}{" "}
                              <span className="text-xs text-slate-500">{dish.unit}</span>
                            </td>
                            <td className="whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums text-[#0066cc]">
                              {formatVnd(dish.revenue)}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3.5 text-right font-semibold tabular-nums text-slate-700">
                              {formatVnd(dish.estimatedCogs)}
                            </td>
                            <td
                              className={`whitespace-nowrap px-4 py-3.5 text-right font-black tabular-nums ${
                                dish.grossProfit < 0 ? "text-rose-700" : "text-emerald-700"
                              }`}
                            >
                              {formatVnd(dish.grossProfit)}
                            </td>
                            <td className="px-4 py-3.5">
                              <div className="flex flex-col items-end gap-1">
                                <span
                                  className={`inline-flex rounded px-2 py-0.5 text-xs font-black tabular-nums ${style.badge}`}
                                >
                                  {dish.grossMarginPct.toFixed(1)}%
                                </span>
                                <div className="h-2 w-full max-w-[140px] overflow-hidden rounded-full bg-slate-100">
                                  <div
                                    className={`h-full rounded-full ${style.bar}`}
                                    style={{ width: `${barWidth}%` }}
                                  />
                                </div>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : activeTab === "pnl" ? (
          /* ===================== TAB 4: TÀI CHÍNH P&L (LÃI RÒNG) ===================== */
          <div className="space-y-4">
            {/* Visual Comparison Bars */}
            <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-black text-slate-900">
                    So sánh cơ cấu Doanh thu – Giá vốn – Chi phí – Lãi ròng
                  </h3>
                  <p className="text-xs font-semibold text-slate-500">
                    Trực quan hóa tỷ lệ đóng góp của từng nhóm chi phí vào lợi nhuận ròng kỳ báo cáo
                  </p>
                </div>
                <span
                  className={`inline-flex items-center rounded-lg px-3 py-1.5 text-xs font-black ${
                    (pnl?.netProfit ?? 0) < 0
                      ? "bg-rose-100 text-rose-800"
                      : "bg-emerald-100 text-emerald-800"
                  }`}
                >
                  Biên lãi ròng: {(pnl?.netMarginPct ?? 0).toFixed(2)}%
                </span>
              </div>

              <div className="space-y-3.5">
                {[
                  {
                    label: "Doanh thu thuần",
                    value: pnl?.netRevenue ?? 0,
                    barClass: "bg-[#0066cc]",
                    textClass: "text-[#0066cc]",
                  },
                  {
                    label: "Giá vốn hàng bán (COGS)",
                    value: pnl?.cogs ?? 0,
                    barClass: "bg-slate-600",
                    textClass: "text-slate-800",
                  },
                  {
                    label: "Chi phí vận hành & Xuất hủy kho",
                    value: (pnl?.operatingExpenses ?? 0) + (pnl?.wasteCost ?? 0),
                    barClass: "bg-amber-500",
                    textClass: "text-amber-800",
                  },
                  {
                    label: "Lợi nhuận ròng (Net Profit)",
                    value: pnl?.netProfit ?? 0,
                    barClass: (pnl?.netProfit ?? 0) < 0 ? "bg-rose-600" : "bg-emerald-600",
                    textClass: (pnl?.netProfit ?? 0) < 0 ? "text-rose-700" : "text-emerald-700",
                  },
                ].map((bar) => {
                  const widthPct = Math.min(
                    100,
                    Math.max(bar.value === 0 ? 0 : 2, (Math.abs(bar.value) / pnlScaleMax) * 100),
                  );
                  return (
                    <div key={bar.label} className="space-y-1">
                      <div className="flex items-center justify-between text-xs font-bold">
                        <span className="text-slate-800">{bar.label}</span>
                        <span className={`tabular-nums font-black ${bar.textClass}`}>
                          {formatVnd(bar.value)} ({pctOfNetRevenue(bar.value)})
                        </span>
                      </div>
                      <div className="h-3 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className={`h-full rounded-full transition-all ${bar.barClass}`}
                          style={{ width: `${widthPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Full KiotViet P&L Financial Statement Table */}
            <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
                <div>
                  <h3 className="text-base font-black text-slate-900">
                    Báo cáo Kết quả Hoạt động Kinh doanh (P&amp;L)
                  </h3>
                  <p className="text-xs font-semibold text-slate-600">
                    Công thức chuẩn KiotViet F&amp;B: Doanh thu thuần − COGS − Chi phí vận hành − Hủy
                    kho = Lợi nhuận ròng
                  </p>
                </div>
                <span className="rounded-md bg-white px-2.5 py-1 text-xs font-bold text-slate-700 ring-1 ring-slate-200">
                  {RANGE_OPTIONS.find((r) => r.key === range)?.label} · {channel}
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-sm">
                  <thead className="bg-slate-50/70 text-xs uppercase tracking-wider text-slate-600">
                    <tr>
                      <th className="px-5 py-3 font-black">STT</th>
                      <th className="px-5 py-3 font-black">Chỉ tiêu tài chính</th>
                      <th className="px-5 py-3 text-right font-black">Số tiền (VNĐ)</th>
                      <th className="px-5 py-3 text-right font-black">% / Doanh thu thuần</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {/* 1. Gross sales */}
                    <tr>
                      <td className="px-5 py-3 font-mono text-xs font-bold text-slate-500">1</td>
                      <td className="px-5 py-3 font-bold text-slate-900">
                        Doanh thu bán hàng gộp
                      </td>
                      <td className="px-5 py-3 text-right font-bold tabular-nums text-slate-900">
                        {formatVnd(pnl?.grossSales ?? 0)}
                      </td>
                      <td className="px-5 py-3 text-right text-xs font-semibold tabular-nums text-slate-600">
                        {pctOfNetRevenue(pnl?.grossSales ?? 0)}
                      </td>
                    </tr>

                    {/* 2. Discounts */}
                    <tr>
                      <td className="px-5 py-3 font-mono text-xs font-bold text-slate-500">2</td>
                      <td className="px-5 py-3 font-semibold text-slate-700">
                        (-) Giảm giá / Khuyến mại
                      </td>
                      <td className="px-5 py-3 text-right font-semibold tabular-nums text-amber-700">
                        {formatDeductionVnd(pnl?.discounts ?? 0)}
                      </td>
                      <td className="px-5 py-3 text-right text-xs font-semibold tabular-nums text-slate-500">
                        {pctOfNetRevenue(pnl?.discounts ?? 0)}
                      </td>
                    </tr>

                    {/* 3. Points discount */}
                    <tr>
                      <td className="px-5 py-3 font-mono text-xs font-bold text-slate-500">3</td>
                      <td className="px-5 py-3 font-semibold text-slate-700">
                        (-) Đổi điểm tích lũy
                      </td>
                      <td className="px-5 py-3 text-right font-semibold tabular-nums text-purple-700">
                        {formatDeductionVnd(pnl?.pointsDiscount ?? 0)}
                      </td>
                      <td className="px-5 py-3 text-right text-xs font-semibold tabular-nums text-slate-500">
                        {pctOfNetRevenue(pnl?.pointsDiscount ?? 0)}
                      </td>
                    </tr>

                    {/* 4. Refunds */}
                    <tr>
                      <td className="px-5 py-3 font-mono text-xs font-bold text-slate-500">4</td>
                      <td className="px-5 py-3 font-semibold text-slate-700">
                        (-) Hoàn trả đơn hàng
                      </td>
                      <td className="px-5 py-3 text-right font-semibold tabular-nums text-rose-700">
                        {formatDeductionVnd(pnl?.refunds ?? 0)}
                      </td>
                      <td className="px-5 py-3 text-right text-xs font-semibold tabular-nums text-slate-500">
                        {pctOfNetRevenue(pnl?.refunds ?? 0)}
                      </td>
                    </tr>

                    {/* 5. Net revenue */}
                    <tr className="bg-blue-50/70">
                      <td className="px-5 py-3.5 font-mono text-xs font-black text-[#0066cc]">5</td>
                      <td className="px-5 py-3.5 font-black text-slate-900">
                        (=) Doanh thu thuần
                      </td>
                      <td className="px-5 py-3.5 text-right font-black tabular-nums text-[#0066cc]">
                        {formatVnd(pnl?.netRevenue ?? 0)}
                      </td>
                      <td className="px-5 py-3.5 text-right text-xs font-black tabular-nums text-[#0066cc]">
                        {(pnl?.netRevenue ?? 0) > 0 ? "100.0%" : "—"}
                      </td>
                    </tr>

                    {/* 6. COGS */}
                    <tr>
                      <td className="px-5 py-3 font-mono text-xs font-bold text-slate-500">6</td>
                      <td className="px-5 py-3 font-semibold text-slate-700">
                        (-) Giá vốn hàng bán (COGS)
                      </td>
                      <td className="px-5 py-3 text-right font-semibold tabular-nums text-slate-800">
                        {formatDeductionVnd(pnl?.cogs ?? 0)}
                      </td>
                      <td className="px-5 py-3 text-right text-xs font-semibold tabular-nums text-slate-600">
                        {pctOfNetRevenue(pnl?.cogs ?? 0)}
                      </td>
                    </tr>

                    {/* 7. Gross profit */}
                    <tr className="bg-slate-50">
                      <td className="px-5 py-3.5 font-mono text-xs font-black text-slate-700">7</td>
                      <td className="px-5 py-3.5 font-black text-slate-900">
                        (=) Lợi nhuận gộp{" "}
                        <span className="ml-2 inline-flex rounded bg-emerald-100 px-2 py-0.5 text-xs font-black text-emerald-800">
                          {(pnl?.grossMarginPct ?? 0).toFixed(2)}%
                        </span>
                      </td>
                      <td
                        className={`px-5 py-3.5 text-right font-black tabular-nums ${
                          (pnl?.grossProfit ?? 0) < 0 ? "text-rose-700" : "text-emerald-700"
                        }`}
                      >
                        {formatVnd(pnl?.grossProfit ?? 0)}
                      </td>
                      <td className="px-5 py-3.5 text-right text-xs font-black tabular-nums text-slate-700">
                        {(pnl?.grossMarginPct ?? 0).toFixed(2)}%
                      </td>
                    </tr>

                    {/* 8. Operating expenses + expandable breakdown */}
                    <tr>
                      <td className="px-5 py-3 font-mono text-xs font-bold text-slate-500">8</td>
                      <td className="px-5 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-800">
                            (-) Chi phí vận hành
                          </span>
                          {(pnl?.expenseBreakdown?.length ?? 0) > 0 && (
                            <button
                              type="button"
                              onClick={() => setShowExpenseBreakdown((prev) => !prev)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                            >
                              {showExpenseBreakdown ? (
                                <>
                                  <ChevronUp size={12} />
                                  Ẩn chi tiết ({pnl!.expenseBreakdown.length})
                                </>
                              ) : (
                                <>
                                  <ChevronDown size={12} />
                                  Xem chi tiết ({pnl!.expenseBreakdown.length})
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="px-5 py-3 text-right font-semibold tabular-nums text-amber-800">
                        {formatDeductionVnd(pnl?.operatingExpenses ?? 0)}
                      </td>
                      <td className="px-5 py-3 text-right text-xs font-semibold tabular-nums text-slate-600">
                        {pctOfNetRevenue(pnl?.operatingExpenses ?? 0)}
                      </td>
                    </tr>

                    {showExpenseBreakdown &&
                      (pnl?.expenseBreakdown ?? []).map((exp) => (
                        <tr key={exp.category} className="bg-amber-50/35">
                          <td className="px-5 py-2 text-xs text-slate-400">↳</td>
                          <td className="px-5 py-2 pl-9 text-xs font-semibold text-slate-700">
                            {exp.category}
                          </td>
                          <td className="px-5 py-2 text-right text-xs font-bold tabular-nums text-amber-800">
                            {formatDeductionVnd(exp.amount)}
                          </td>
                          <td className="px-5 py-2 text-right text-xs tabular-nums text-slate-500">
                            {pctOfNetRevenue(exp.amount)}
                          </td>
                        </tr>
                      ))}

                    {/* 9. Waste cost */}
                    <tr>
                      <td className="px-5 py-3 font-mono text-xs font-bold text-slate-500">9</td>
                      <td className="px-5 py-3 font-semibold text-slate-700">
                        (-) Giá trị xuất hủy kho (WASTE)
                      </td>
                      <td className="px-5 py-3 text-right font-semibold tabular-nums text-rose-700">
                        {formatDeductionVnd(pnl?.wasteCost ?? 0)}
                      </td>
                      <td className="px-5 py-3 text-right text-xs font-semibold tabular-nums text-slate-600">
                        {pctOfNetRevenue(pnl?.wasteCost ?? 0)}
                      </td>
                    </tr>

                    {/* 10. Net profit */}
                    <tr
                      className={
                        (pnl?.netProfit ?? 0) < 0
                          ? "border-t-2 border-rose-200 bg-rose-50"
                          : "border-t-2 border-emerald-200 bg-emerald-50"
                      }
                    >
                      <td
                        className={`px-5 py-4 font-mono text-xs font-black ${
                          (pnl?.netProfit ?? 0) < 0 ? "text-rose-800" : "text-emerald-800"
                        }`}
                      >
                        10
                      </td>
                      <td
                        className={`px-5 py-4 text-base font-black ${
                          (pnl?.netProfit ?? 0) < 0 ? "text-rose-900" : "text-emerald-900"
                        }`}
                      >
                        (=) LỢI NHUẬN RÒNG (NET PROFIT)
                        <span
                          className={`ml-2 inline-flex rounded-md px-2 py-0.5 text-xs font-black ${
                            (pnl?.netProfit ?? 0) < 0
                              ? "bg-rose-200 text-rose-900"
                              : "bg-emerald-200 text-emerald-900"
                          }`}
                        >
                          {(pnl?.netMarginPct ?? 0).toFixed(2)}%
                        </span>
                      </td>
                      <td
                        className={`px-5 py-4 text-right text-lg font-black tabular-nums ${
                          (pnl?.netProfit ?? 0) < 0 ? "text-rose-700" : "text-emerald-700"
                        }`}
                      >
                        {formatVnd(pnl?.netProfit ?? 0)}
                      </td>
                      <td
                        className={`px-5 py-4 text-right text-sm font-black tabular-nums ${
                          (pnl?.netProfit ?? 0) < 0 ? "text-rose-700" : "text-emerald-700"
                        }`}
                      >
                        {(pnl?.netMarginPct ?? 0).toFixed(2)}%
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : (
          /* ===================== TAB 5: PHÂN TÍCH CHUYÊN SÂU (F22) ===================== */
          <div className="space-y-5">
            {isHqAggregate && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-semibold text-amber-800">
                Đang ở chế độ Toàn hệ thống — hệ thống tự hiển thị phân tích chuyên sâu theo chi nhánh mặc định. Chọn 1 chi nhánh cụ thể ở thanh trên để xem từng cơ sở.
              </div>
            )}

            {deepError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-800">
                {deepError}
              </div>
            )}

            {deepLoading && !deepReport ? (
              <div className="flex h-64 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white text-sm font-semibold text-slate-600 shadow-sm">
                <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                Đang chạy ma trận thực đơn, hiệu suất bàn và phân khúc RFM...
              </div>
            ) : deepReport ? (
              <>
                {/* 1. Menu Engineering Matrix */}
                <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-black text-slate-900">
                        Ma trận Menu Engineering (Hiệu quả thực đơn)
                      </h3>
                      <p className="text-xs font-semibold text-slate-500">
                        Phân loại theo mức độ phổ biến trung bình ({deepReport.menuEngineering.avgPopularityPct.toFixed(1)}%) và biên lãi/món trung bình ({formatVnd(deepReport.menuEngineering.avgUnitMargin)})
                      </p>
                    </div>
                  </div>

                  <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
                    {(
                      [
                        {
                          key: "STAR",
                          title: "Ngôi sao (STAR)",
                          desc: "Bán chạy · Lãi cao",
                          cls: "border-emerald-200 bg-emerald-50 text-emerald-900",
                        },
                        {
                          key: "PLOWHORSE",
                          title: "Món kéo khách (PLOWHORSE)",
                          desc: "Bán chạy · Lãi thấp",
                          cls: "border-blue-200 bg-blue-50 text-blue-900",
                        },
                        {
                          key: "PUZZLE",
                          title: "Tiềm năng (PUZZLE)",
                          desc: "Bán ít · Lãi cao",
                          cls: "border-amber-200 bg-amber-50 text-amber-900",
                        },
                        {
                          key: "DOG",
                          title: "Cần xem lại (DOG)",
                          desc: "Bán chậm · Lãi thấp",
                          cls: "border-rose-200 bg-rose-50 text-rose-900",
                        },
                      ] as const
                    ).map((q) => {
                      const count = deepReport.menuEngineering.items.filter(
                        (it) => it.quadrant === q.key,
                      ).length;
                      return (
                        <div key={q.key} className={`rounded-lg border p-3.5 ${q.cls}`}>
                          <div className="text-xs font-black">{q.title}</div>
                          <div className="mt-1 text-2xl font-black tabular-nums">{count}</div>
                          <div className="mt-0.5 text-[11px] font-semibold opacity-80">{q.desc}</div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-slate-200 text-xs">
                      <thead className="bg-slate-50 text-left font-black text-slate-600">
                        <tr>
                          <th className="px-3 py-2.5">Món / Danh mục</th>
                          <th className="px-3 py-2.5">Nhóm ma trận</th>
                          <th className="px-3 py-2.5 text-right">SL bán</th>
                          <th className="px-3 py-2.5 text-right">Phổ biến</th>
                          <th className="px-3 py-2.5 text-right">Lãi/món</th>
                          <th className="px-3 py-2.5 text-right">Doanh thu</th>
                          <th className="px-3 py-2.5 text-right">Lãi gộp</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {deepReport.menuEngineering.items.slice(0, 30).map((item) => {
                          const badgeCls =
                            item.quadrant === "STAR"
                              ? "bg-emerald-100 text-emerald-800"
                              : item.quadrant === "PLOWHORSE"
                                ? "bg-blue-100 text-blue-800"
                                : item.quadrant === "PUZZLE"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-rose-100 text-rose-800";
                          return (
                            <tr key={item.productId} className="hover:bg-slate-50">
                              <td className="px-3 py-2.5">
                                <div className="font-bold text-slate-900">{item.name}</div>
                                <div className="text-[11px] text-slate-500">{item.categoryName}</div>
                              </td>
                              <td className="px-3 py-2.5">
                                <span className={`inline-flex rounded px-2 py-0.5 font-black ${badgeCls}`}>
                                  {item.quadrant}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                                {formatQty(item.qtySold)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                                {item.popularityPct.toFixed(1)}%
                              </td>
                              <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                                {formatVnd(item.unitMargin)} ({item.marginPct.toFixed(1)}%)
                              </td>
                              <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                                {formatVnd(item.revenue)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-black tabular-nums text-emerald-700">
                                {formatVnd(item.grossProfit)}
                              </td>
                            </tr>
                          );
                        })}
                        {deepReport.menuEngineering.items.length === 0 && (
                          <tr>
                            <td colSpan={7} className="px-3 py-8 text-center font-semibold text-slate-500">
                              Chưa có dữ liệu bán hàng trong kỳ để lập ma trận Menu Engineering.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* 2. Table & Room Efficiency */}
                <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="mb-3">
                    <h3 className="text-base font-black text-slate-900">
                      Hiệu suất sử dụng phòng / bàn (Table Turnover & Efficiency)
                    </h3>
                    <p className="text-xs font-semibold text-slate-500">
                      Đo lường doanh thu, số lượt phục vụ và thời gian ngồi trung bình từng bàn/phòng
                    </p>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-slate-200 text-xs">
                      <thead className="bg-slate-50 text-left font-black text-slate-600">
                        <tr>
                          <th className="px-3 py-2.5">Phòng / Bàn</th>
                          <th className="px-3 py-2.5">Khu vực</th>
                          <th className="px-3 py-2.5 text-right">Sức chứa</th>
                          <th className="px-3 py-2.5 text-right">Số lượt</th>
                          <th className="px-3 py-2.5 text-right">TB phút/lượt</th>
                          <th className="px-3 py-2.5 text-right">TB đơn</th>
                          <th className="px-3 py-2.5 text-right">Tổng doanh thu</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {deepReport.tableEfficiency.map((tb) => (
                          <tr key={tb.tableId} className="hover:bg-slate-50">
                            <td className="px-3 py-2.5 font-bold text-slate-900">{tb.tableName}</td>
                            <td className="px-3 py-2.5 font-semibold text-slate-600">{tb.group}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums">{tb.capacity}</td>
                            <td className="px-3 py-2.5 text-right font-bold tabular-nums">{tb.orders}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums">
                              {tb.avgDurationMinutes} phút
                            </td>
                            <td className="px-3 py-2.5 text-right tabular-nums">
                              {formatVnd(tb.revenuePerOrder)}
                            </td>
                            <td className="px-3 py-2.5 text-right font-black tabular-nums text-[#0066cc]">
                              {formatVnd(tb.revenue)}
                            </td>
                          </tr>
                        ))}
                        {deepReport.tableEfficiency.length === 0 && (
                          <tr>
                            <td colSpan={7} className="px-3 py-8 text-center font-semibold text-slate-500">
                              Chưa có dữ liệu phòng/bàn.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* 3. Customer RFM / CLV Segmentation */}
                <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="mb-4">
                    <h3 className="text-base font-black text-slate-900">
                      Phân tích tần suất & Giá trị vòng đời khách hàng (RFM / CLV)
                    </h3>
                    <p className="text-xs font-semibold text-slate-500">
                      Phân hạng tự động theo Recency (gần đây), Frequency (tần suất), Monetary (chi tiêu)
                    </p>
                  </div>
                  <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
                    {(
                      [
                        { key: "CHAMPION", label: "VIP Champion", cls: "border-emerald-200 bg-emerald-50 text-emerald-900" },
                        { key: "LOYAL", label: "Trung thành (Loyal)", cls: "border-blue-200 bg-blue-50 text-blue-900" },
                        { key: "PROMISING", label: "Tiềm năng", cls: "border-cyan-200 bg-cyan-50 text-cyan-900" },
                        { key: "AT_RISK", label: "Sắp rời bỏ (At Risk)", cls: "border-rose-200 bg-rose-50 text-rose-900" },
                        { key: "NEW", label: "Khách mới", cls: "border-slate-200 bg-slate-50 text-slate-800" },
                      ] as const
                    ).map((seg) => (
                      <div key={seg.key} className={`rounded-lg border p-3 ${seg.cls}`}>
                        <div className="text-[11px] font-black">{seg.label}</div>
                        <div className="mt-1 text-xl font-black tabular-nums">
                          {deepReport.rfm.summary[seg.key]}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-slate-200 text-xs">
                      <thead className="bg-slate-50 text-left font-black text-slate-600">
                        <tr>
                          <th className="px-3 py-2.5">Khách hàng</th>
                          <th className="px-3 py-2.5">Phân khúc</th>
                          <th className="px-3 py-2.5 text-center">R · F · M</th>
                          <th className="px-3 py-2.5 text-right">Số lượt đến</th>
                          <th className="px-3 py-2.5 text-right">Lần cuối</th>
                          <th className="px-3 py-2.5 text-right">Tổng chi tiêu (CLV)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {deepReport.rfm.customers.slice(0, 40).map((c) => (
                          <tr key={c.customerId} className="hover:bg-slate-50">
                            <td className="px-3 py-2.5">
                              <div className="font-bold text-slate-900">{c.name}</div>
                              <div className="text-[11px] text-slate-500">
                                {c.phone} · {c.group}
                              </div>
                            </td>
                            <td className="px-3 py-2.5">
                              <span
                                className={`inline-flex rounded px-2 py-0.5 font-black ${
                                  c.segment === "CHAMPION"
                                    ? "bg-emerald-100 text-emerald-800"
                                    : c.segment === "LOYAL"
                                      ? "bg-blue-100 text-blue-800"
                                      : c.segment === "AT_RISK"
                                        ? "bg-rose-100 text-rose-800"
                                        : c.segment === "PROMISING"
                                          ? "bg-cyan-100 text-cyan-800"
                                          : "bg-slate-100 text-slate-700"
                                }`}
                              >
                                {c.segment}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-center font-mono font-bold text-slate-700">
                              {c.rScore} · {c.fScore} · {c.mScore}
                            </td>
                            <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                              {c.orderCount}
                            </td>
                            <td className="px-3 py-2.5 text-right tabular-nums text-slate-600">
                              {c.recencyDays !== null ? `${c.recencyDays} ngày trước` : "Chưa có đơn"}
                            </td>
                            <td className="px-3 py-2.5 text-right font-black tabular-nums text-slate-900">
                              {formatVnd(c.totalSpent)}
                            </td>
                          </tr>
                        ))}
                        {deepReport.rfm.customers.length === 0 && (
                          <tr>
                            <td colSpan={6} className="px-3 py-8 text-center font-semibold text-slate-500">
                              Chưa có khách hàng thành viên để phân tích RFM.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            ) : null}
          </div>
        )}
      </div>
    </AppShell>
  );
}
