"use client";

import React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Clock3,
  Package,
  Scale,
  ShieldAlert,
  ShoppingBag,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";

export type DashboardMetricsProps = {
  revenue?: number;
  ordersCount?: number;
  grossProfit?: number;
  cogs?: number;
  shiftVariance?: number;
  lowStockCount?: number;
  nearExpiryCount?: number;
  fraudAlertCount?: number;
  loading?: boolean;
};

type Tone = "neutral" | "brand" | "positive" | "warning" | "danger";

const TONE_STYLES: Record<
  Tone,
  { card: string; iconBg: string; value: string; badge: string }
> = {
  neutral: {
    card: "border-slate-200 bg-white",
    iconBg: "bg-slate-100 text-slate-700",
    value: "text-slate-900",
    badge: "text-slate-600",
  },
  brand: {
    card: "border-blue-100 bg-white",
    iconBg: "bg-blue-50 text-[#0066cc]",
    value: "text-slate-900",
    badge: "text-[#0066cc]",
  },
  positive: {
    card: "border-emerald-200/80 bg-white",
    iconBg: "bg-emerald-50 text-emerald-700",
    value: "text-emerald-700",
    badge: "text-emerald-700",
  },
  warning: {
    card: "border-amber-200 bg-amber-50/30",
    iconBg: "bg-amber-100 text-amber-800",
    value: "text-amber-800",
    badge: "text-amber-800",
  },
  danger: {
    card: "border-rose-200 bg-rose-50/40",
    iconBg: "bg-rose-100 text-rose-700",
    value: "text-rose-700",
    badge: "text-rose-700",
  },
};

function KpiCard({
  label,
  value,
  hint,
  icon,
  tone = "neutral",
  href,
}: {
  label: string;
  value: string;
  hint: string;
  icon: React.ReactNode;
  tone?: Tone;
  href?: string;
}) {
  const styles = TONE_STYLES[tone];
  const inner = (
    <div
      className={`h-full rounded-2xl border p-4 shadow-xs transition ${styles.card} ${
        href ? "hover:border-[#0066cc] hover:shadow-sm" : ""
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-bold uppercase tracking-wider text-slate-500 truncate">
            {label}
          </div>
          <div className={`mt-1.5 text-xl sm:text-2xl font-black tracking-tight truncate ${styles.value}`}>
            {value}
          </div>
        </div>
        <div
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${styles.iconBg}`}
        >
          {icon}
        </div>
      </div>
      <div className={`mt-2 text-xs font-semibold truncate ${styles.badge}`}>{hint}</div>
    </div>
  );

  if (href) {
    return (
      <Link href={href} className="block focus:outline-none focus:ring-2 focus:ring-[#0066cc] rounded-2xl">
        {inner}
      </Link>
    );
  }

  return inner;
}

function SkeletonCard() {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs animate-pulse">
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 space-y-2">
          <div className="h-3 w-24 rounded bg-slate-200" />
          <div className="h-7 w-32 rounded bg-slate-200" />
        </div>
        <div className="h-10 w-10 rounded-xl bg-slate-100" />
      </div>
      <div className="mt-3 h-3 w-28 rounded bg-slate-100" />
    </div>
  );
}

export function DashboardMetrics({
  revenue = 0,
  ordersCount = 0,
  grossProfit = 0,
  cogs = 0,
  shiftVariance = 0,
  lowStockCount = 0,
  nearExpiryCount = 0,
  fraudAlertCount = 0,
  loading = false,
}: DashboardMetricsProps): React.ReactElement {
  if (loading) {
    return (
      <section aria-label="Chỉ số vận hành và sức khỏe hệ thống" className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, idx) => (
            <SkeletonCard key={idx} />
          ))}
        </div>
      </section>
    );
  }

  const safeRevenue = toNumber(revenue, 0);
  const safeOrders = Math.max(0, Math.round(toNumber(ordersCount, 0)));
  const safeGrossProfit = toNumber(grossProfit, 0);
  const safeCogs = toNumber(cogs, 0);
  const safeShiftVariance = toNumber(shiftVariance, 0);
  const safeLowStock = Math.max(0, Math.round(toNumber(lowStockCount, 0)));
  const safeNearExpiry = Math.max(0, Math.round(toNumber(nearExpiryCount, 0)));
  const safeFraudAlerts = Math.max(0, Math.round(toNumber(fraudAlertCount, 0)));

  const avgTicket = safeOrders > 0 ? Math.round(safeRevenue / safeOrders) : 0;
  const grossMarginPct = safeRevenue > 0 ? (safeGrossProfit / safeRevenue) * 100 : null;
  const cogsPct = safeRevenue > 0 ? (safeCogs / safeRevenue) * 100 : null;

  const shiftTone: Tone =
    Math.round(safeShiftVariance) === 0
      ? "positive"
      : safeShiftVariance < 0
        ? "danger"
        : "warning";

  const shiftHint =
    Math.round(safeShiftVariance) === 0
      ? "Két tiền khớp 100%"
      : safeShiftVariance < 0
        ? "Thiếu tiền mặt so với lý thuyết"
        : "Dư tiền mặt so với lý thuyết";

  return (
    <section aria-label="Chỉ số vận hành và sức khỏe hệ thống" className="space-y-4">
      {/* Row 1: Financial KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          label="Doanh thu thuần"
          value={formatVnd(safeRevenue)}
          hint={safeOrders > 0 ? `Giá trị TB/đơn: ${formatVnd(avgTicket)}` : "Theo kỳ báo cáo đã chọn"}
          icon={<Wallet size={20} />}
          tone="brand"
        />
        <KpiCard
          label="Tổng số đơn hàng"
          value={safeOrders.toLocaleString("vi-VN")}
          hint="Đơn phát sinh trong kỳ"
          icon={<ShoppingBag size={20} />}
          tone="neutral"
          href="/admin/invoices"
        />
        <KpiCard
          label="Lợi nhuận gộp"
          value={formatVnd(safeGrossProfit)}
          hint={
            grossMarginPct !== null
              ? `Biên LN gộp: ${grossMarginPct.toFixed(1)}%`
              : "Chưa phát sinh doanh thu"
          }
          icon={<TrendingUp size={20} />}
          tone={safeGrossProfit < 0 ? "danger" : "positive"}
          href="/admin/reports"
        />
        <KpiCard
          label="Giá vốn hàng bán (COGS)"
          value={formatVnd(safeCogs)}
          hint={
            cogsPct !== null
              ? `Chiếm ${cogsPct.toFixed(1)}% doanh thu`
              : "Tính từ định lượng BOM"
          }
          icon={<Package size={20} />}
          tone="neutral"
          href="/admin/reports"
        />
      </div>

      {/* Row 2: Operational & Anti-Fraud Health Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          label="Chênh lệch ca thu ngân"
          value={formatVnd(safeShiftVariance)}
          hint={shiftHint}
          icon={<Scale size={20} />}
          tone={shiftTone}
          href="/admin/audit?tab=shifts"
        />
        <KpiCard
          label="Nguyên liệu sắp hết"
          value={`${safeLowStock.toLocaleString("vi-VN")} mặt hàng`}
          hint={safeLowStock > 0 ? "Dưới định mức tồn tối thiểu" : "Tồn kho ở mức an toàn"}
          icon={<AlertTriangle size={20} />}
          tone={safeLowStock > 0 ? "warning" : "positive"}
          href="/admin/inventory"
        />
        <KpiCard
          label="Lô sắp hết hạn (FEFO)"
          value={`${safeNearExpiry.toLocaleString("vi-VN")} lô`}
          hint={safeNearExpiry > 0 ? "Ưu tiên xuất hoặc kiểm hủy" : "Không có lô cận hạn"}
          icon={<Clock3 size={20} />}
          tone={safeNearExpiry > 0 ? "warning" : "positive"}
          href="/admin/inventory"
        />
        <KpiCard
          label="Cảnh báo kiểm toán"
          value={`${safeFraudAlerts.toLocaleString("vi-VN")} cảnh báo`}
          hint={safeFraudAlerts > 0 ? "Nhấn để rà soát bất thường" : "Không ghi nhận bất thường"}
          icon={<ShieldAlert size={20} />}
          tone={safeFraudAlerts > 0 ? "danger" : "positive"}
          href="/admin/audit"
        />
      </div>
    </section>
  );
}

export default DashboardMetrics;
