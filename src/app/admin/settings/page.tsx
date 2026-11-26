"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  Filter,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { buildCsv } from "@/lib/csv";
import { getVnDateKey } from "@/lib/format";

type SettingRow = {
  id: string;
  branchId: string;
  key: string;
  group: string;
  name: string;
  value: string;
  status: "Bật" | "Tắt";
  enabled: boolean;
  adminOnly: boolean;
};

const GROUPS = ["Bán hàng", "Thanh toán", "Bếp", "Hóa đơn", "Bảo mật", "Kho", "Thuế"] as const;
const PAGE_SIZE = 50;

const ADMIN_ONLY_EXACT = new Set([
  "inventory.allow_negative",
  "allow_negative_stock",
  "bill.max_pre_bill_prints",
  "discount.override_threshold_pct",
  "qr.require_staff_approval",
  "vat_mode",
]);

function isSensitiveKeyClient(key: string): boolean {
  const k = key.trim().toLowerCase();
  return ADMIN_ONLY_EXACT.has(k) || k.startsWith("tax.");
}

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // ignore non-json
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Chỉ Quản trị viên HQ (ADMIN) mới có quyền thay đổi thiết lập nhạy cảm này.";
  if (res.status === 409) return "Khóa thiết lập (key) đã tồn tại trong chi nhánh này.";
  return `${fallback} (HTTP ${res.status})`;
}

