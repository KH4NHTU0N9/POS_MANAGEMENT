"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Download,
  ListChecks,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type BranchMaterialStock = {
  id: string;
  name: string;
  unit: string;
  systemQty: number;
  latestUnitCost: number;
};

type StocktakeLineDto = {
  id: string;
  materialId: string;
  material: { id: string; name: string; unit: string };
  quantity: number;
  unitCost: number;
  countedQty: number | null;
  varianceQty: number | null;
};

type StocktakeDocumentDto = {
  id: string;
  branchId: string;
  type: "STOCKTAKE";
  code: string;
  warehouse: string;
  auditor: string;
  reason: string;
  itemCount: number;
  variance: number;
  createdDate: string;
  status: string;
  rawStatus: string;
  lines: StocktakeLineDto[];
};

type DraftStocktakeLine = {
  key: string;
  materialId: string;
  countedQty: string;
  unitCost: string;
};

const WAREHOUSE_OPTIONS = ["Kho trung tâm", "Bếp nóng", "Bếp lạnh", "Quầy bar"];

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền thao tác chứng từ kiểm kho.";
  return `${fallback} (HTTP ${res.status})`;
}

function generateStocktakeCode(): string {
  const datePart = getVnDateKey().replace(/-/g, "").slice(2);
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `KK${datePart}-${rand}`;
}

