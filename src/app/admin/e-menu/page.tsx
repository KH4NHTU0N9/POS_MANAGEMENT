"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  BellRing,
  CheckCircle2,
  ExternalLink,
  Loader2,
  QrCode,
  RefreshCw,
  Save,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Wifi,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";

type EMenuConfig = {
  bannerTitle: string;
  welcomeText: string;
  themeColor: string;
  layoutMode: "AUTO_COMPACT" | "GRID" | "LIST";
  allowCallWaiter: boolean;
  allowCallBill: boolean;
  allowOrderNote: boolean;
  showWifiInfo: boolean;
  wifiName: string;
  wifiPassword: string;
  autoConfirmCustomerOrderMinutes: number;
};

type BranchOption = {
  id: string;
  name: string;
  slug?: string | null;
};

const DEFAULT_CONFIG: EMenuConfig = {
  bannerTitle: "Thực đơn điện tử tại bàn",
  welcomeText: "Chào mừng quý khách! Chọn món trực tiếp trên điện thoại, món sẽ được gửi ngay tới quầy Bếp/Bar.",
  themeColor: "#0066cc",
  layoutMode: "AUTO_COMPACT",
  allowCallWaiter: true,
  allowCallBill: true,
  allowOrderNote: true,
  showWifiInfo: true,
  wifiName: "QUAN_GUEST_WIFI",
  wifiPassword: "",
  autoConfirmCustomerOrderMinutes: 0,
};

function parseBoolString(raw: string | undefined, enabled: boolean | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const v = raw.trim().toLowerCase();
  if (enabled === false) return false;
  if (v === "false" || v === "0" || v === "off" || v === "tắt") return false;
  if (v === "true" || v === "1" || v === "on" || v === "bật") return true;
  return fallback;
}

export default function AdminEMenuPage() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();
  const isAdmin = user?.role === "ADMIN";

