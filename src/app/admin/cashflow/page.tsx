"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  Download,
  HandCoins,
  Loader2,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Search,
  Wallet,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type CashType = "Thu" | "Chi";
type CashStatusLabel = "Hiệu lực" | "Đã hủy";

type CashEntry = {
  id: string;
  code: string;
  type: CashType;
  category: string;
  partner: string;
  amount: number;
  createdDate: string;
  note: string;
  status: CashStatusLabel;
  isReversed: boolean;
  isReversal: boolean;
  reversesEntryId: string | null;
  reversedById: string | null;
  reversedByCode: string | null;
  orderId: string | null;
  userId: string | null;
  createdAt?: string | null;
};

type CashSummary = {
  totalIncome: number;
  totalExpense: number;
  balance: number;
};

const CATEGORIES = [
  "Bán hàng",
  "Thu hồi công nợ",
  "Nhập hàng",
  "Lương",
  "Chi phí vận hành",
  "Khác",
] as const;

function normalizeType(raw?: string): CashType {
  if (raw === "EXPENSE" || raw === "Chi") return "Chi";
  return "Thu";
}

function normalizeStatus(raw?: string): CashStatusLabel {
  if (raw === "CANCELLED" || raw === "Đã hủy") return "Đã hủy";
  return "Hiệu lực";
}

function isOrderLinkedEntry(entry: CashEntry): boolean {
  return Boolean(entry.orderId) || entry.code.toUpperCase().startsWith("PT-");
}

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền truy cập sổ quỹ.";
  if (res.status === 409) return "Mã phiếu đã tồn tại hoặc phiếu đã được hoàn đảo trước đó.";
  return `${fallback} (HTTP ${res.status})`;
}

