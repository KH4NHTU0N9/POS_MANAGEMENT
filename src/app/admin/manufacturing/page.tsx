"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Factory,
  Layers,
  Loader2,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  KiotWorkspaceLayout,
  type KiotColumnDef,
} from "@/components/admin/KiotWorkspaceLayout";
import { buildCsv } from "@/lib/csv";
import {
  downloadWorkbookBuffer,
  exportWorkbookBuffer,
  type ExcelColumnDef,
} from "@/lib/excel";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type MaterialOption = {
  id: string;
  name: string;
  unit: string;
  systemQty: number;
  unitCost: number;
};

type BomItemDto = {
  id: string;
  variantId: string;
  materialId: string | null;
  quantity: number;
  material: { id: string; name: string; unit: string } | null;
  variant?: {
    id: string;
    sku: string;
    name: string | null;
    product: { id: string; name: string };
  };
};

type ProductionDoc = {
  id: string;
  code: string;
  type: "PRODUCTION";
  warehouse: string;
  reason: string;
  auditor: string;
  itemCount: number;
  totalAmount: number;
  createdDate: string;
  status: string;
  rawStatus: string;
  metadata?: {
    targetVariantId?: string;
    targetProductName?: string;
    targetQuantity?: number;
  } | null;
  lines: Array<{
    id: string;
    materialId: string;
    material: { id: string; name: string; unit: string };
    quantity: number;
    unitCost: number;
  }>;
};

type DraftLine = {
  key: string;
  materialId: string;
  quantity: string;
  unitCost: string;
};

function generateProdCode(): string {
  const d = getVnDateKey().replace(/-/g, "").slice(2);
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `SX${d}-${rand}`;
}

export default function AdminManufacturingPage() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();

  const [docs, setDocs] = useState<ProductionDoc[]>([]);
  const [materials, setMaterials] = useState<MaterialOption[]>([]);
  const [bomItems, setBomItems] = useState<BomItemDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

