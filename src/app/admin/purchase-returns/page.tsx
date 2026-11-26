"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  PackageMinus,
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

type OutboundDocType = "PURCHASE_RETURN" | "WASTE";

type MaterialStockItem = {
  id: string;
  name: string;
  unit: string;
  stockQuantity: number;
  usableQuantity: number;
};

type DocumentLineDto = {
  id: string;
  materialId: string;
  material: { id: string; name: string; unit: string };
  quantity: number;
  unitCost: number;
};

type OutboundDocumentDto = {
  id: string;
  branchId: string;
  type: OutboundDocType;
  code: string;
  supplier: string;
  warehouse: string;
  reason: string;
  itemCount: number;
  totalAmount: number;
  createdDate: string;
  status: string;
  rawStatus: string;
  lines: DocumentLineDto[];
};

type DraftOutboundLine = {
  key: string;
  materialId: string;
  quantity: string;
  unitCost: string;
};

const REASON_PRESETS = [
  "Hàng lỗi / không đạt chuẩn",
  "Hết hạn sử dụng",
  "Hư hỏng trong bảo quản",
  "Sai số lượng giao",
  "Hao hụt chế biến",
];

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền thao tác chứng từ trả hàng / xuất hủy.";
  return `${fallback} (HTTP ${res.status})`;
}

function generateOutboundCode(type: OutboundDocType): string {
  const datePart = getVnDateKey().replace(/-/g, "").slice(2);
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `${type === "WASTE" ? "XH" : "THN"}${datePart}-${rand}`;
}

