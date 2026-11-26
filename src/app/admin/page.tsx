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

