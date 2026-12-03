"use client";

import React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Armchair,
  Package,
  ReceiptText,
  Scale,
  ShieldAlert,
  ShoppingBag,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";

export type DashboardMetricsProps = {
  revenue?: number;
  taxTotal?: number;
  discountTotal?: number;
  returnsAmount?: number;
  returnsCount?: number;
  ordersCount?: number;
  occupancyRate?: number;
  occupiedTables?: number;
  totalTables?: number;
  activeGuests?: number;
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
  compact = false,
  href,
}: {
  label: string;
  value: string;
  hint: string;
  icon: React.ReactNode;
  tone?: Tone;
  compact?: boolean;
  href?: string;
}) {
  const styles = TONE_STYLES[tone];
  const inner = (
    <div
      className={`h-full rounded-2xl border p-4 shadow-xs transition ${styles.card} ${
        href ? "hover:border-[#0066cc] hover:shadow-sm" : ""
      }`}
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
            {label}
          </div>
          <div
            className={`mt-1.5 font-black tracking-tight ${
              compact ? "text-base sm:text-lg leading-snug" : "text-xl sm:text-2xl truncate"
            } ${styles.value}`}
          >
            {value}
          </div>
        </div>
        <div
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${styles.iconBg}`}
        >
          {icon}
        </div>
      </div>
      <div className={`mt-2 text-xs font-semibold ${compact ? "leading-snug" : "truncate"} ${styles.badge}`}>
        {hint}
      </div>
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
  taxTotal = 0,
  discountTotal = 0,
  returnsAmount = 0,
  returnsCount = 0,
  ordersCount = 0,
  occupancyRate = 0,
  occupiedTables = 0,
  totalTables = 0,
  activeGuests = 0,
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
  const safeTaxTotal = toNumber(taxTotal, 0);
  const safeDiscountTotal = toNumber(discountTotal, 0);
  const safeReturnsAmount = toNumber(returnsAmount, 0);
  const safeReturnsCount = Math.max(0, Math.round(toNumber(returnsCount, 0)));
  const safeOrders = Math.max(0, Math.round(toNumber(ordersCount, 0)));
  const safeOccRate = Math.max(0, Math.min(1, toNumber(occupancyRate, 0)));
  const safeOccupied = Math.max(0, Math.round(toNumber(occupiedTables, 0)));
  const safeTotalTables = Math.max(0, Math.round(toNumber(totalTables, 0)));
  const safeActiveGuests = Math.max(0, Math.round(toNumber(activeGuests, 0)));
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
      {/* Row 1 Primary: KPI Vận hành hôm nay (4 thẻ chuẩn KiotViet FnB) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          label="Doanh thu thuần & VAT"
          value={formatVnd(safeRevenue)}
          hint={`Thuế VAT đã thu: ${formatVnd(safeTaxTotal)}`}
          icon={<Wallet size={20} />}
          tone="brand"
          href="/admin/reports"
        />
        <KpiCard
          label="Giảm giá & Trả hàng"
          value={formatVnd(safeDiscountTotal + safeReturnsAmount)}
          hint={`Chiết khấu: ${formatVnd(safeDiscountTotal)} · Hoàn trả (${safeReturnsCount}): ${formatVnd(safeReturnsAmount)}`}
          icon={<ReceiptText size={20} />}
          tone={safeReturnsAmount > 0 ? "warning" : "neutral"}
          href="/admin/invoices"
        />
        <KpiCard
          label="Số đơn & Trung bình đơn"
          value={`${safeOrders.toLocaleString("vi-VN")} đơn`}
          hint={safeOrders > 0 ? `TB/đơn: ${formatVnd(avgTicket)}` : "Chưa có đơn phát sinh"}
          icon={<ShoppingBag size={20} />}
          tone="neutral"
          href="/admin/invoices"
        />
        <KpiCard
          label="Phủ bàn & Khách đang phục vụ"
          value={`${Math.round(safeOccRate * 100)}% (${safeOccupied}/${safeTotalTables})`}
          hint={`${safeActiveGuests.toLocaleString("vi-VN")} khách đang ngồi tại quán`}
          icon={<Armchair size={20} />}
          tone={safeOccupied > 0 ? "positive" : "neutral"}
          href="/admin/tables"
        />
      </div>

      {/* Compact Health Strip (replaces 5 heavy secondary cards — KiotViet FnB compact visual density) */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs shadow-2xs">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Link
            href="/admin/reports"
            className="inline-flex items-center gap-1.5 font-semibold text-slate-700 hover:text-[#0066cc]"
          >
            <TrendingUp
              size={14}
              className={safeGrossProfit < 0 ? "text-rose-600" : "text-emerald-600"}
            />
            <span className="text-slate-500">LN gộp:</span>
            <strong className={safeGrossProfit < 0 ? "text-rose-700" : "text-emerald-700"}>
              {formatVnd(safeGrossProfit)}
            </strong>
            {grossMarginPct !== null && (
              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                {grossMarginPct.toFixed(1)}%
              </span>
            )}
          </Link>

          <Link
            href="/admin/reports"
            className="inline-flex items-center gap-1.5 font-semibold text-slate-700 hover:text-[#0066cc]"
          >
            <Package size={14} className="text-slate-500" />
            <span className="text-slate-500">Giá vốn:</span>
            <strong className="text-slate-900">{formatVnd(safeCogs)}</strong>
            {cogsPct !== null && (
              <span className="text-[11px] text-slate-500">({cogsPct.toFixed(1)}%)</span>
            )}
          </Link>

          <Link
            href="/admin/audit?tab=shifts"
            className="inline-flex items-center gap-1.5 font-semibold text-slate-700 hover:text-[#0066cc]"
            title={shiftHint}
          >
            <Scale
              size={14}
              className={shiftTone === "warning" ? "text-amber-600" : "text-emerald-600"}
            />
            <span className="text-slate-500">Chênh lệch ca:</span>
            <strong className={shiftTone === "warning" ? "text-amber-800" : "text-emerald-700"}>
              {formatVnd(safeShiftVariance)}
            </strong>
          </Link>

          <Link
            href="/admin/inventory"
            className="inline-flex items-center gap-1.5 font-semibold text-slate-700 hover:text-[#0066cc]"
          >
            <AlertTriangle
              size={14}
              className={safeLowStock + safeNearExpiry > 0 ? "text-amber-600" : "text-emerald-600"}
            />
            <span className="text-slate-500">Kho FEFO:</span>
            <strong
              className={
                safeLowStock + safeNearExpiry > 0 ? "text-amber-800" : "text-emerald-700"
              }
            >
              {safeLowStock} thiếu · {safeNearExpiry} cận hạn
            </strong>
          </Link>

          <Link
            href="/admin/audit"
            className="inline-flex items-center gap-1.5 font-semibold text-slate-700 hover:text-[#0066cc]"
          >
            <ShieldAlert
              size={14}
              className={safeFraudAlerts > 0 ? "text-rose-600" : "text-emerald-600"}
            />
            <span className="text-slate-500">Kiểm toán:</span>
            <strong className={safeFraudAlerts > 0 ? "text-rose-700" : "text-emerald-700"}>
              {safeFraudAlerts.toLocaleString("vi-VN")} cảnh báo
            </strong>
          </Link>
        </div>
        <span className="text-[11px] font-medium text-slate-400">
          Bấm chỉ số để mở chi tiết
        </span>
      </div>
    </section>
  );
}

export default DashboardMetrics;
