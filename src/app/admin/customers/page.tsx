"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  Filter,
  HandCoins,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type CustomerRow = {
  id: string;
  branchId: string;
  code: string;
  name: string;
  phone: string;
  group: string;
  points: number;
  debt: number;
  status: string;
};

type CustomerSummary = {
  totalCount: number;
  totalPoints: number;
  totalDebt: number;
};

const GROUPS = ["Thường", "VIP", "Đối tác"] as const;
const STATUSES = ["Đang phục vụ", "Tạm ngừng"] as const;
const PAGE_SIZE = 50;

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // ignore non-json
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền thực hiện thao tác này.";
  if (res.status === 409) return "Mã khách hàng đã tồn tại hoặc khách hàng đã có lịch sử giao dịch.";
  return `${fallback} (HTTP ${res.status})`;
}

