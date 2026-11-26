"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  PackageCheck,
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

type InboundDocType = "PO" | "GRN";

type MaterialCatalogItem = {
  id: string;
  name: string;
  unit: string;
  stockQuantity: number;
};

type DocumentLineDto = {
  id: string;
  materialId: string;
  material: { id: string; name: string; unit: string };
  quantity: number;
  unitCost: number;
  batchCode: string | null;
  expiryDate: string | null;
};

type InboundDocumentDto = {
  id: string;
  branchId: string;
  type: InboundDocType;
  code: string;
  supplier: string;
  warehouse: string;
  itemCount: number;
  totalAmount: number;
  createdDate: string;
  status: string;
  rawStatus: string;
  lines: DocumentLineDto[];
};

type DraftPurchaseLine = {
  key: string;
  materialId: string;
  quantity: string;
  unitCost: string;
  batchCode: string;
  expiryDate: string;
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
  if (res.status === 403) return "Bạn không có quyền thao tác chứng từ nhập hàng.";
  return `${fallback} (HTTP ${res.status})`;
}

function generateDocCode(type: InboundDocType): string {
  const datePart = getVnDateKey().replace(/-/g, "").slice(2);
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `${type === "GRN" ? "GRN" : "PN"}${datePart}-${rand}`;
}

function formatDateShort(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(d);
}

