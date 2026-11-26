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

