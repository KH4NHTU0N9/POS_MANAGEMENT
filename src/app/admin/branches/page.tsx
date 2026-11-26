"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  AlertCircle,
  Archive,
  Building2,
  Download,
  Loader2,
  Lock,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  X,
} from "lucide-react";
import { buildCsv } from "@/lib/csv";
import { getVnDateKey, toNumber } from "@/lib/format";

type RegionOption = {
  id: string;
  name: string;
};

type Branch = {
  id: string;
  name: string;
  address: string | null;
  timezone: string;
  currency: string;
  taxRate: number;
  serviceChargeRate: number;
  regionId?: string;
  regionName?: string | null;
  isActive: boolean;
  archivedAt: string | null;
};

type BranchStatusFilter = "active" | "archived" | "all";

function formatPercent(rate: number): string {
  const pct = toNumber(rate, 0) * 100;
  return `${Number(pct.toFixed(2))}%`;
}

function formatDateTimeVn(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Chỉ Quản trị HQ (ADMIN) mới có quyền quản lý chi nhánh.";
  if (res.status === 409) return "Xung đột dữ liệu hoặc chi nhánh đang có giao dịch mở.";
  return `${fallback} (HTTP ${res.status})`;
}

