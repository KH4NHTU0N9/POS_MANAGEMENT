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

export default function StocktakesPage() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();

  const [docs, setDocs] = useState<StocktakeDocumentDto[]>([]);
  const [materials, setMaterials] = useState<BranchMaterialStock[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [completingId, setCompletingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Modal state
  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [editingDoc, setEditingDoc] = useState<StocktakeDocumentDto | null>(null);
  const [code, setCode] = useState("");
  const [warehouse, setWarehouse] = useState("Kho trung tâm");
  const [auditor, setAuditor] = useState("");
  const [reason, setReason] = useState("");
  const [createdDate, setCreatedDate] = useState(getVnDateKey());
  const [lines, setLines] = useState<DraftStocktakeLine[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      const [docRes, invRes] = await Promise.all([
        fetch(withBranchParam("/api/admin/documents?type=STOCKTAKE"), {
          signal,
          cache: "no-store",
        }),
        fetch(withBranchParam("/api/admin/inventory"), { signal, cache: "no-store" }),
      ]);

      if (!docRes.ok) {
        throw new Error(await extractError(docRes, "Không thể tải danh sách phiếu kiểm kho"));
      }

      const docData = (await docRes.json()) as { rows?: StocktakeDocumentDto[] };
      const rows = Array.isArray(docData.rows) ? docData.rows : [];

      const mats: BranchMaterialStock[] = [];
      if (invRes.ok) {
        const invData = (await invRes.json()) as {
          items?: Array<{
            id: string;
            ingredient: string;
            unit: string;
            stockQuantity: number;
            stockBatches?: Array<{ unitCost?: number }>;
          }>;
        };
        for (const item of Array.isArray(invData.items) ? invData.items : []) {
          const firstBatchCost = toNumber(item.stockBatches?.[0]?.unitCost, 0);
          mats.push({
            id: item.id,
            name: item.ingredient,
            unit: item.unit,
            systemQty: toNumber(item.stockQuantity, 0),
            latestUnitCost: firstBatchCost,
          });
        }
      }

      return { rows, mats };
    },
    [withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function init() {
      try {
        const { rows, mats } = await loadData(controller.signal);
        if (!alive) return;
        setDocs(rows);
        setMaterials(mats);
        setError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Không thể tải dữ liệu kiểm kho.");
      } finally {
        if (alive) setLoading(false);
      }
    }

    void init();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [loadData, effectiveBranchId]);

  const materialById = useMemo(() => {
    const map = new Map<string, BranchMaterialStock>();
    for (const m of materials) map.set(m.id, m);
    return map;
  }, [materials]);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const { rows, mats } = await loadData();
      setDocs(rows);
      setMaterials(mats);
      setError(null);
      setNotice("Đã đồng bộ phiếu kiểm kho & tồn hệ thống mới nhất.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi đồng bộ.");
    } finally {
      setRefreshing(false);
    }
  }

  function createEmptyLine(): DraftStocktakeLine {
    const first = materials[0];
    return {
      key: `stk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      materialId: first?.id ?? "",
      countedQty: first ? String(first.systemQty) : "0",
      unitCost: first ? String(first.latestUnitCost) : "0",
    };
  }

  function openCreateModal() {
    setEditingDoc(null);
    setCode(generateStocktakeCode());
    setWarehouse("Kho trung tâm");
    setAuditor(user?.name || user?.email || "Quản lý kho");
    setReason("");
    setCreatedDate(getVnDateKey());
    setLines(materials.length > 0 ? [createEmptyLine()] : []);
    setFormError(null);
    setModalMode("create");
  }

  function openEditModal(doc: StocktakeDocumentDto) {
    setEditingDoc(doc);
    setCode(doc.code);
    setWarehouse(doc.warehouse || "Kho trung tâm");
    setAuditor(doc.auditor || user?.name || user?.email || "");
    setReason(doc.reason || "");
    setCreatedDate(doc.createdDate || getVnDateKey());
    setLines(
      doc.lines.length > 0
        ? doc.lines.map((l) => {
            const sys = materialById.get(l.materialId)?.systemQty ?? 0;
            const counted = l.countedQty !== null ? l.countedQty : Math.max(0, sys + l.quantity);
            return {
              key: l.id,
              materialId: l.materialId,
              countedQty: String(counted),
              unitCost: String(l.unitCost),
            };
          })
        : materials.length > 0
          ? [createEmptyLine()]
          : [],
    );
    setFormError(null);
    setModalMode("edit");
  }

  function populateAllBranchMaterials() {
    if (materials.length === 0) return;
    setLines(
      materials.map((m) => ({
        key: `all-${m.id}`,
        materialId: m.id,
        countedQty: String(m.systemQty),
        unitCost: String(m.latestUnitCost),
      })),
    );
  }

  const draftSummary = useMemo(() => {
    let surplusCount = 0;
    let deficitCount = 0;
    let totalQtyVariance = 0;
    let totalMoneyVariance = 0;

    for (const line of lines) {
      const mat = materialById.get(line.materialId);
      const sysQty = mat?.systemQty ?? 0;
      const counted = Number(line.countedQty);
      const cost = Number(line.unitCost) || 0;
      if (!Number.isFinite(counted)) continue;
      const variance = Number((counted - sysQty).toFixed(4));
      if (variance > 0) surplusCount += 1;
      else if (variance < 0) deficitCount += 1;
      totalQtyVariance += variance;
      totalMoneyVariance += variance * Math.max(0, cost);
    }

    return {
      surplusCount,
      deficitCount,
      totalQtyVariance: Number(totalQtyVariance.toFixed(4)),
      totalMoneyVariance: Math.round(totalMoneyVariance),
    };
  }, [lines, materialById]);

  async function submitDocument(targetStatus: "PENDING" | "COMPLETED") {
    if (!modalMode || saving) return;

    const trimmedCode = code.trim();
    const trimmedAuditor = auditor.trim();
    if (!trimmedCode) {
      setFormError("Mã phiếu kiểm kho không được trống.");
      return;
    }
    if (!trimmedAuditor) {
      setFormError("Vui lòng nhập tên người kiểm kho.");
      return;
    }
    if (lines.length === 0) {
      setFormError("Vui lòng thêm ít nhất 1 dòng nguyên liệu kiểm kê.");
      return;
    }

    const preparedLines = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      const counted = Number(line.countedQty);
      const cost = Number(line.unitCost);
      if (!line.materialId) {
        setFormError(`Dòng #${i + 1}: vui lòng chọn nguyên liệu.`);
        return;
      }
      if (!Number.isFinite(counted) || counted < 0) {
        setFormError(`Dòng #${i + 1}: tồn thực tế (countedQty) phải >= 0.`);
        return;
      }
      if (!Number.isFinite(cost) || cost < 0) {
        setFormError(`Dòng #${i + 1}: đơn giá ước tính không được âm.`);
        return;
      }
      const sysQty = materialById.get(line.materialId)?.systemQty ?? 0;
      const varianceQty = Number((counted - sysQty).toFixed(4));

      preparedLines.push({
        materialId: line.materialId,
        quantity: varianceQty,
        countedQty: counted,
        unitCost: cost,
      });
    }

    setSaving(true);
    setFormError(null);
    try {
      const isCreate = modalMode === "create";
      const payload = {
        ...(isCreate ? {} : { id: editingDoc!.id }),
        ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
        type: "STOCKTAKE" as const,
        code: trimmedCode,
        warehouse: warehouse.trim() || null,
        auditor: trimmedAuditor,
        reason: reason.trim() || null,
        createdDate,
        status: targetStatus,
        lines: preparedLines,
      };

      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: isCreate ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setFormError(await extractError(res, "Không thể lưu phiếu kiểm kho"));
        return;
      }

      setModalMode(null);
      setEditingDoc(null);
      const { rows, mats } = await loadData();
      setDocs(rows);
      setMaterials(mats);
      setNotice(
        targetStatus === "COMPLETED"
          ? `Đã cân bằng kho thành công theo phiếu "${trimmedCode}" (đồng bộ InventoryBalance, StockBatch & sổ ADJUSTMENT).`
          : `Đã lưu phiếu kiểm kho "${trimmedCode}" ở trạng thái Đang kiểm.`,
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSaving(false);
    }
  }

  async function handleCompleteStocktake(doc: StocktakeDocumentDto) {
    if (completingId) return;
    if (doc.lines.length === 0) {
      setError(`Phiếu "${doc.code}" chưa có dòng kiểm kê. Vui lòng mở sửa và nhập số lượng thực tế.`);
      return;
    }
    setCompletingId(doc.id);
    setError(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: doc.id,
          ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
          type: "STOCKTAKE",
          status: "COMPLETED",
        }),
      });
      if (!res.ok) {
        setError(await extractError(res, "Không thể cân bằng kho"));
        return;
      }
      const { rows, mats } = await loadData();
      setDocs(rows);
      setMaterials(mats);
      setNotice(`Đã cân bằng kho thành công cho phiếu "${doc.code}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setCompletingId(null);
    }
  }

  async function handleDeleteDocument(doc: StocktakeDocumentDto) {
    if (deletingId) return;
    setDeletingId(doc.id);
    setError(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: doc.id, type: "STOCKTAKE" }),
      });
      if (!res.ok) {
        setError(await extractError(res, "Không thể xóa phiếu kiểm kho"));
        return;
      }
      const { rows, mats } = await loadData();
      setDocs(rows);
      setMaterials(mats);
      setNotice(`Đã xóa phiếu kiểm kho "${doc.code}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setDeletingId(null);
    }
  }

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return docs.filter((d) => {
      const byText =
        !q ||
        `${d.code} ${d.warehouse} ${d.auditor} ${d.lines.map((l) => l.material.name).join(" ")}`
          .toLowerCase()
          .includes(q);
      const byStatus = statusFilter === "ALL" || d.rawStatus === statusFilter;
      return byText && byStatus;
    });
  }, [docs, search, statusFilter]);

  const pendingCount = useMemo(
    () => filteredDocs.filter((d) => d.rawStatus === "DRAFT" || d.rawStatus === "PENDING").length,
    [filteredDocs],
  );
  const netVarianceTotal = useMemo(
    () =>
      filteredDocs
        .filter((d) => d.rawStatus === "COMPLETED")
        .reduce((sum, d) => sum + d.variance, 0),
    [filteredDocs],
  );

  function exportCsv() {
    const headers = [
      "Mã kiểm kho",
      "Kho",
      "Người kiểm",
      "Số dòng NVL",
      "Chênh lệch",
      "Ngày kiểm",
      "Trạng thái",
    ];
    const rows = filteredDocs.map((d) => [
      d.code,
      d.warehouse,
      d.auditor,
      d.lines.length || d.itemCount,
      d.variance,
      d.createdDate,
      d.status,
    ]);
    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `kiem-kho-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${filteredDocs.length} phiếu kiểm kho ra tệp CSV.`);
  }

  return (
    <AppShell
      title="Kiểm kho & Cân bằng tồn (Stocktake)"
      subtitle="Đối chiếu tồn hệ thống và số lượng kiểm đếm thực tế, tự động tính chênh lệch và cân bằng sổ kho."
      right={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            aria-label="Làm mới danh sách kiểm kho"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <RefreshCw size={17} className={refreshing ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={filteredDocs.length === 0}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <Download size={15} />
            Xuất CSV
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3]"
          >
            <Plus size={18} />
            Tạo phiếu kiểm kho
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800"
          >
            <div className="flex items-center gap-2">
              <AlertCircle size={18} className="shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              className="rounded p-1 text-rose-700 hover:bg-rose-100"
            >
              <X size={16} />
            </button>
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="flex items-center justify-between rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-semibold text-[#0066cc]"
          >
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="rounded p-1 text-[#0066cc] hover:bg-blue-100"
            >
              <X size={16} />
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Tổng phiếu kiểm kho
            </div>
            <div className="mt-2 text-2xl font-black text-slate-900">{filteredDocs.length}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Phiếu đang kiểm (chưa cân bằng)
            </div>
            <div className="mt-2 text-2xl font-black text-amber-700">{pendingCount}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Tổng chênh lệch đã cân bằng
            </div>
            <div
              className={`mt-2 text-2xl font-black tabular-nums ${
                netVarianceTotal < 0
                  ? "text-rose-700"
                  : netVarianceTotal > 0
                    ? "text-emerald-700"
                    : "text-slate-800"
              }`}
            >
              {netVarianceTotal > 0 ? "+" : ""}
              {netVarianceTotal.toLocaleString("vi-VN")}
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search
                size={16}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm mã phiếu, kho, người kiểm, nguyên liệu..."
                className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800"
            >
              <option value="ALL">Tất cả trạng thái</option>
              <option value="PENDING">Đang kiểm</option>
              <option value="DRAFT">Phiếu tạm</option>
              <option value="COMPLETED">Đã cân bằng</option>
              <option value="CANCELLED">Đã hủy</option>
            </select>
          </div>
        </div>

        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                <tr>
                  <th className="w-10 px-3 py-3" />
                  <th className="whitespace-nowrap px-4 py-3 font-black">Mã kiểm kho</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Kho / Người kiểm</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Dòng NVL</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Chênh lệch</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Ngày kiểm</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Trạng thái</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-12 text-center text-slate-600">
                      <span className="inline-flex items-center gap-2 font-semibold">
                        <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                        Đang tải phiếu kiểm kho...
                      </span>
                    </td>
                  </tr>
                ) : filteredDocs.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-12 text-center text-sm font-semibold text-slate-600">
                      Chưa có phiếu kiểm kho nào.
                    </td>
                  </tr>
                ) : (
                  filteredDocs.map((doc) => {
                    const expanded = Boolean(expandedIds[doc.id]);
                    const canComplete = doc.rawStatus === "DRAFT" || doc.rawStatus === "PENDING";
                    const canModify = doc.rawStatus !== "COMPLETED";

                    return (
                      <tr key={doc.id} className="align-top hover:bg-blue-50/30">
                        <td className="px-3 py-3.5">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedIds((prev) => ({ ...prev, [doc.id]: !prev[doc.id] }))
                            }
                            aria-label="Xem chi tiết kiểm đếm"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-[#0066cc]"
                          >
                            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                          </button>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 font-mono text-xs font-black text-slate-900">
                          {doc.code}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="font-bold text-slate-900">
                            {doc.warehouse || "Kho chi nhánh"}
                          </div>
                          <div className="text-xs font-medium text-slate-500">
                            Người kiểm: {doc.auditor || "—"}
                            {doc.reason ? ` · ${doc.reason}` : ""}
                          </div>
                          {expanded && (
                            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                              <div className="mb-2 text-[11px] font-black uppercase text-slate-600">
                                Chi tiết kiểm đếm ({doc.lines.length} nguyên liệu)
                              </div>
                              {doc.lines.length === 0 ? (
                                <div className="text-xs text-slate-500">Chưa có dòng kiểm kê.</div>
                              ) : (
                                <div className="space-y-1.5 text-xs">
                                  {doc.lines.map((line) => {
                                    const variance = line.varianceQty ?? line.quantity;
                                    return (
                                      <div
                                        key={line.id}
                                        className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-100 bg-white px-2.5 py-1.5"
                                      >
                                        <span className="font-bold text-slate-800">
                                          {line.material.name}
                                        </span>
                                        <span className="font-semibold tabular-nums text-slate-700">
                                          Thực tế:{" "}
                                          <strong>
                                            {line.countedQty !== null
                                              ? `${line.countedQty.toLocaleString("vi-VN")} ${line.material.unit}`
                                              : "—"}
                                          </strong>{" "}
                                          · Lệch:{" "}
                                          <strong
                                            className={
                                              variance > 0
                                                ? "text-emerald-700"
                                                : variance < 0
                                                  ? "text-rose-700"
                                                  : "text-slate-600"
                                            }
                                          >
                                            {variance > 0 ? "+" : ""}
                                            {variance.toLocaleString("vi-VN")} {line.material.unit}
                                          </strong>
                                        </span>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums text-slate-700">
                          {doc.lines.length || doc.itemCount}
                        </td>
                        <td
                          className={`whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums ${
                            doc.variance < 0
                              ? "text-rose-700"
                              : doc.variance > 0
                                ? "text-emerald-700"
                                : "text-slate-600"
                          }`}
                        >
                          {doc.variance > 0 ? "+" : ""}
                          {doc.variance.toLocaleString("vi-VN")}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-xs font-semibold text-slate-600">
                          {doc.createdDate}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
