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

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [selectedDoc, setSelectedDoc] = useState<ProductionDoc | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [code, setCode] = useState("");
  const [selectedVariantId, setSelectedVariantId] = useState("");
  const [targetProductName, setTargetProductName] = useState("");
  const [targetQuantity, setTargetQuantity] = useState("10");
  const [warehouse, setWarehouse] = useState("Bếp chế biến");
  const [auditor, setAuditor] = useState("");
  const [reason, setReason] = useState("");
  const [createdDate, setCreatedDate] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      const [docRes, invRes, bomRes] = await Promise.all([
        fetch(withBranchParam("/api/admin/documents?type=PRODUCTION"), {
          signal,
          cache: "no-store",
        }),
        fetch(withBranchParam("/api/admin/inventory"), { signal, cache: "no-store" }),
        fetch("/api/admin/bom", { signal, cache: "no-store" }),
      ]);
      if (!docRes.ok) {
        const b = (await docRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || `Không thể tải phiếu sản xuất (HTTP ${docRes.status})`);
      }
      const docData = (await docRes.json()) as { rows?: ProductionDoc[] };
      setDocs(docData.rows ?? []);

      if (invRes.ok) {
        const invData = (await invRes.json()) as {
          items?: Array<{
            id: string;
            ingredient: string;
            unit: string;
            stockQuantity?: number;
            stockBatches?: Array<{ unitCost?: number; remainingQty?: number }>;
          }>;
        };
        setMaterials(
          (invData.items ?? []).map((it) => {
            const unitCost =
              it.stockBatches?.find((b) => toNumber(b.remainingQty, 0) > 0)?.unitCost ??
              it.stockBatches?.[0]?.unitCost ??
              0;
            return {
              id: it.id,
              name: it.ingredient,
              unit: it.unit,
              systemQty: toNumber(it.stockQuantity, 0),
              unitCost: toNumber(unitCost, 0),
            };
          }),
        );
      }

      if (bomRes.ok) {
        const bomData = (await bomRes.json()) as { items?: BomItemDto[] };
        setBomItems(bomData.items ?? []);
      }
    },
    [withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    void Promise.resolve().then(async () => {
      if (!alive) return;
      setLoading(true);
      try {
        await loadData(controller.signal);
        if (alive) setError(null);
      } catch (err) {
        if (alive && !controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "Lỗi tải dữ liệu sản xuất.");
        }
      } finally {
        if (alive) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [effectiveBranchId, loadData]);

  const variantChoices = useMemo(() => {
    const map = new Map<string, { variantId: string; label: string; lines: BomItemDto[] }>();
    for (const item of bomItems) {
      if (!item.variantId || !item.variant || !item.materialId) continue;
      const existing = map.get(item.variantId);
      const label = item.variant.name
        ? `${item.variant.product.name} (${item.variant.name})`
        : item.variant.product.name;
      if (existing) {
        existing.lines.push(item);
      } else {
        map.set(item.variantId, { variantId: item.variantId, label, lines: [item] });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label, "vi"));
  }, [bomItems]);

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return docs.filter((d) => {
      if (statusFilter !== "ALL" && d.rawStatus !== statusFilter) return false;
      if (fromDate && d.createdDate < fromDate) return false;
      if (toDate && d.createdDate > toDate) return false;
      if (!q) return true;
      return `${d.code} ${d.metadata?.targetProductName ?? ""} ${d.reason} ${d.warehouse} ${d.auditor}`
        .toLowerCase()
        .includes(q);
    });
  }, [docs, fromDate, search, statusFilter, toDate]);

  function openCreateModal() {
    setCode(generateProdCode());
    setSelectedVariantId("");
    setTargetProductName("");
    setTargetQuantity("10");
    setWarehouse("Bếp chế biến");
    setAuditor(user?.name ?? "");
    setReason("");
    setCreatedDate(getVnDateKey());
    const first = materials[0];
    setLines(
      first
        ? [
            {
              key: `l-${Date.now()}`,
              materialId: first.id,
              quantity: "1",
              unitCost: String(first.unitCost),
            },
          ]
        : [],
    );
    setFormError(null);
    setCreateOpen(true);
  }

  function applyVariantBom(variantId: string, batchQtyStr: string) {
    setSelectedVariantId(variantId);
    const found = variantChoices.find((v) => v.variantId === variantId);
    if (!found) return;
    setTargetProductName(found.label);
    const mult = Math.max(1, Number(batchQtyStr) || 1);
    const nextLines: DraftLine[] = [];
    for (let i = 0; i < found.lines.length; i += 1) {
      const b = found.lines[i]!;
      if (!b.materialId) continue;
      const mat = materials.find((m) => m.id === b.materialId);
      nextLines.push({
        key: `bom-${i}-${Date.now()}`,
        materialId: b.materialId,
        quantity: String(Number((toNumber(b.quantity, 0) * mult).toFixed(4))),
        unitCost: String(mat?.unitCost ?? 0),
      });
    }
    if (nextLines.length > 0) setLines(nextLines);
  }

  async function saveProductionDoc(status: "DRAFT" | "COMPLETED") {
    setFormError(null);
    if (!code.trim()) {
      setFormError("Vui lòng nhập mã phiếu sản xuất.");
      return;
    }
    const preparedLines = lines
      .filter((l) => l.materialId && Number(l.quantity) > 0)
      .map((l) => ({
        materialId: l.materialId,
        quantity: Number(l.quantity),
        unitCost: Math.max(0, Number(l.unitCost) || 0),
      }));
    if (preparedLines.length === 0) {
      setFormError("Vui lòng chọn ít nhất 1 nguyên liệu định lượng > 0.");
      return;
    }
