"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  Save,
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
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type WasteDoc = {
  id: string;
  code: string;
  warehouse: string;
  reason: string;
  auditor: string;
  itemCount: number;
  totalAmount: number;
  createdDate: string;
  status: string;
  rawStatus: string;
  lines: Array<{
    id: string;
    materialId: string;
    material: { id: string; name: string; unit: string };
    quantity: number;
    unitCost: number;
  }>;
};

type MaterialStock = {
  id: string;
  name: string;
  unit: string;
  stockQty: number;
  unitCost: number;
};

export default function AdminDamageItemsPage() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();

  const [docs, setDocs] = useState<WasteDoc[]>([]);
  const [materials, setMaterials] = useState<MaterialStock[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [selectedDoc, setSelectedDoc] = useState<WasteDoc | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [code, setCode] = useState("");
  const [warehouse, setWarehouse] = useState("Kho trung tâm");
  const [reason, setReason] = useState("Hàng hết hạn / Hư hỏng");
  const [createdDate, setCreatedDate] = useState("");
  const [lines, setLines] = useState<
    Array<{ key: string; materialId: string; quantity: string; unitCost: string }>
  >([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      const [docRes, invRes] = await Promise.all([
        fetch(withBranchParam("/api/admin/documents?type=WASTE"), { signal, cache: "no-store" }),
        fetch(withBranchParam("/api/admin/inventory"), { signal, cache: "no-store" }),
      ]);
      if (!docRes.ok) throw new Error("Không thể tải danh sách phiếu xuất hủy");
      const docData = (await docRes.json()) as { rows?: WasteDoc[] };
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
          (invData.items ?? []).map((it) => ({
            id: it.id,
            name: it.ingredient,
            unit: it.unit,
            stockQty: toNumber(it.stockQuantity, 0),
            unitCost: toNumber(
              it.stockBatches?.find((b) => toNumber(b.remainingQty, 0) > 0)?.unitCost ??
                it.stockBatches?.[0]?.unitCost ??
                0,
              0,
            ),
          })),
        );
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
          setError(err instanceof Error ? err.message : "Lỗi tải phiếu xuất hủy");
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

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return docs.filter((d) => {
      if (statusFilter !== "ALL" && d.rawStatus !== statusFilter) return false;
      if (fromDate && d.createdDate < fromDate) return false;
      if (toDate && d.createdDate > toDate) return false;
      if (!q) return true;
      return `${d.code} ${d.reason} ${d.warehouse} ${d.auditor}`.toLowerCase().includes(q);
    });
