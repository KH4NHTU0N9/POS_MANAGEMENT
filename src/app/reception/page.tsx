"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock3,
  LayoutDashboard,
  List,
  Loader2,
  Phone,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Store,
  Table2,
  UserPlus,
  Users,
  UtensilsCrossed,
  X,
  XCircle,
} from "lucide-react";
import { PosLoginModal } from "@/components/pos/PosLoginModal";
import type {
  PaymentMethod,
  PosAuthUser,
  PosBranch,
  PosCustomer,
  PosOrder,
  PosProduct,
  PosReservation,
  PosTable,
  ReservationStatus,
} from "@/components/pos/types";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type ViewMode = "TIMELINE" | "LIST";
type StatusFilter = "ALL" | ReservationStatus;

type PreOrderCartItem = {
  variantId: string;
  productName: string;
  variantName: string | null;
  price: number;
  qty: number;
};

const START_HOUR = 8;
const END_HOUR = 23;
const HOURS = Array.from({ length: END_HOUR - START_HOUR + 1 }, (_, i) => START_HOUR + i);
const HOUR_WIDTH_PX = 84;

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const base = new Date(`${dateKey}T12:00:00.000+07:00`);
  base.setDate(base.getDate() + deltaDays);
  return getVnDateKey(base);
}

function formatHm(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--:--";
  return d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function getStatusMeta(status: ReservationStatus): {
  label: string;
  pillClass: string;
  barClass: string;
} {
  switch (status) {
    case "PENDING":
      return {
        label: "Chờ xác nhận",
        pillClass: "bg-amber-100 text-amber-800 border-amber-200",
        barClass: "border-amber-400 bg-amber-100 text-amber-950 hover:bg-amber-200",
      };
    case "CONFIRMED":
      return {
        label: "Đã xác nhận",
        pillClass: "bg-blue-100 text-[#0066cc] border-blue-200",
        barClass: "border-blue-500 bg-blue-100 text-blue-950 hover:bg-blue-200",
      };
    case "SEATED":
      return {
        label: "Đã nhận bàn",
        pillClass: "bg-emerald-100 text-emerald-800 border-emerald-200",
        barClass: "border-emerald-500 bg-emerald-100 text-emerald-950 hover:bg-emerald-200",
      };
    case "NO_SHOW":
      return {
        label: "Không đến",
        pillClass: "bg-rose-100 text-rose-700 border-rose-200",
        barClass: "border-rose-400 bg-rose-100 text-rose-900",
      };
