"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  AlertCircle,
  AlertTriangle,
  Boxes,
  CalendarClock,
  CheckCircle2,
  Download,
  Loader2,
  PackagePlus,
  Pencil,
  RefreshCw,
  Save,
  Search,
  X,
} from "lucide-react";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type InventoryTab = "balances" | "fefo";
type FefoStatusFilter = "all" | "expired" | "near" | "safe";

type StockBatchItem = {
  id: string;
  initialQty: number;
  remainingQty: number;
  unitCost: number;
  expiryDate: string | null;
  receivedDate: string;
  isExpired: boolean;
  isNearExpiry: boolean;
};

type InventoryItem = {
  id: string;
  ingredient: string;
  stockQuantity: number;
  usableQuantity: number;
  expiredQuantity: number;
  unit: string;
  minThreshold: number;
  nearExpiryCount: number;
  expiredCount: number;
  stockBatches: StockBatchItem[];
};

type FlattenedFefoRow = {
  batchId: string;
  materialId: string;
  ingredient: string;
  unit: string;
  initialQty: number;
  remainingQty: number;
  unitCost: number;
  expiryDate: string | null;
  receivedDate: string;
  daysLeft: number | null;
  status: "expired" | "near" | "safe";
};

const NEAR_EXPIRY_DAYS = 14;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền quản lý kho nguyên liệu.";
  return `${fallback} (HTTP ${res.status})`;
}

function formatDateShort(iso: string | null): string {
  if (!iso) return "Không HSD";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(d);
}

function computeDaysLeft(expiryIso: string | null): number | null {
  if (!expiryIso) return null;
  const expiryMs = new Date(expiryIso).getTime();
  if (Number.isNaN(expiryMs)) return null;
  return Math.ceil((expiryMs - Date.now()) / MS_PER_DAY);
}

