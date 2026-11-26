"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  Filter,
  Globe,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Store,
  Trash2,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type DiscountType = "PERCENT" | "FIXED";
type StackingRule = "EXCLUSIVE" | "STACKABLE";

type PromotionRow = {
  id: string;
  branchId: string | null;
  isGlobal: boolean;
  code: string;
  name: string;
  scope: string;
  discountType: DiscountType;
  discountValue: number;
  autoApply: boolean;
  minCartValue: number;
  customerTier: string | null;
  startDate: string;
  endDate: string | null;
  status: string;
  stackingRule: StackingRule;
  priority: number;
};

const SCOPE_OPTIONS = ["Theo hóa đơn", "Toàn menu", "Theo nhóm hàng", "Theo khách hàng"] as const;
const STATUS_OPTIONS = ["Đang chạy", "Sắp chạy", "Tạm dừng", "Hết hạn"] as const;
const MAX_FIXED_VND = 100_000_000;
const PAGE_SIZE = 50;

function statusBadgeClass(status: string): string {
  if (status === "Đang chạy") return "bg-emerald-100 text-emerald-800";
  if (status === "Sắp chạy") return "bg-amber-100 text-amber-800";
  return "bg-rose-100 text-rose-800";
}

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // ignore non-json
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền thao tác chương trình khuyến mại này.";
  if (res.status === 409) return "Mã khuyến mại đã tồn tại.";
  return `${fallback} (HTTP ${res.status})`;
}

type PromoForm = {
  code: string;
  name: string;
  scope: string;
  discountType: DiscountType;
  discountValue: string;
  autoApply: boolean;
  minCartValue: string;
  customerTier: string;
  stackingRule: StackingRule;
  priority: string;
  startDate: string;
  endDate: string;
  status: string;
  isGlobal: boolean;
};

function createBlankForm(): PromoForm {
  return {
    code: "",
    name: "",
    scope: "Theo hóa đơn",
    discountType: "PERCENT",
    discountValue: "10",
    autoApply: false,
    minCartValue: "0",
    customerTier: "",
    stackingRule: "EXCLUSIVE",
    priority: "0",
    startDate: getVnDateKey(),
    endDate: "",
    status: "Đang chạy",
    isGlobal: false,
  };
}

