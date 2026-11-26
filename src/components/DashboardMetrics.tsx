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

