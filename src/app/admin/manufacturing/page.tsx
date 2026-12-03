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
    setSaving(true);
    try {
      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "PRODUCTION",
          code: code.trim(),
          warehouse: warehouse.trim() || "Bếp chế biến",
          auditor: auditor.trim() || null,
          reason:
            reason.trim() ||
            (targetProductName.trim()
              ? `Sản xuất ${targetQuantity} × ${targetProductName.trim()}`
              : "Phiếu chế biến / sơ chế nội bộ"),
          createdDate,
          status,
          metadata: {
            targetVariantId: selectedVariantId || undefined,
            targetProductName: targetProductName.trim() || undefined,
            targetQuantity: Math.max(1, Number(targetQuantity) || 1),
          },
          lines: preparedLines,
        }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || "Không thể lưu phiếu sản xuất");
      }
      setCreateOpen(false);
      setNotice(
        status === "COMPLETED"
          ? `Đã hoàn thành phiếu sản xuất ${code.trim()} và trừ kho nguyên liệu theo FEFO.`
          : `Đã lưu phiếu tạm sản xuất ${code.trim()}.`,
      );
      await loadData();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Lỗi lưu phiếu.");
    } finally {
      setSaving(false);
    }
  }

  async function handleCompleteDoc(doc: ProductionDoc) {
    setBusyId(doc.id);
    try {
      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: doc.id, type: "PRODUCTION", status: "COMPLETED" }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || "Không thể duyệt hoàn thành");
      }
      setNotice(`Đã duyệt xuất nguyên liệu cho phiếu sản xuất ${doc.code}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi cập nhật.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteDoc(doc: ProductionDoc) {
    setBusyId(doc.id);
    try {
      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: doc.id, type: "PRODUCTION" }),
      });
      if (!res.ok) throw new Error("Không thể xóa phiếu sản xuất");
      setNotice(`Đã xóa phiếu sản xuất ${doc.code}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi xóa phiếu.");
    } finally {
      setBusyId(null);
    }
  }

  function handleExportCsv() {
    const headers = ["Mã phiếu", "Ngày tạo", "Thành phẩm", "SL thành phẩm", "Kho", "Giá trị NVL", "Trạng thái"];
    const rows = filteredDocs.map((d) => [
      d.code,
      d.createdDate,
      d.metadata?.targetProductName ?? d.reason,
      d.metadata?.targetQuantity ?? d.itemCount,
      d.warehouse,
      d.totalAmount,
      d.status,
    ]);
    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `san-xuat-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function handleExportExcel() {
    const cols: readonly ExcelColumnDef<ProductionDoc>[] = [
      { key: "code", header: "Mã phiếu", width: 16 },
      { key: "createdDate", header: "Ngày tạo", width: 14 },
      { key: "warehouse", header: "Khu chế biến", width: 18 },
      { key: "reason", header: "Thành phẩm / Diễn giải", width: 28 },
      { key: "totalAmount", header: "Giá trị NVL (VNĐ)", type: "number", width: 18 },
      { key: "status", header: "Trạng thái", width: 16 },
    ];
    const bytes = await exportWorkbookBuffer({
      sheetName: "Sản xuất",
      columns: cols,
      rows: filteredDocs,
    });
    downloadWorkbookBuffer(`san-xuat-${getVnDateKey()}.xlsx`, bytes);
  }

  const columns: KiotColumnDef<ProductionDoc>[] = useMemo(
    () => [
      {
        key: "code",
        label: "Mã sản xuất",
        hideable: false,
        render: (d) => <span className="font-mono font-bold text-[#0066cc]">{d.code}</span>,
      },
      {
        key: "createdDate",
        label: "Thời gian",
        render: (d) => <span>{d.createdDate}</span>,
      },
      {
        key: "target",
        label: "Thành phẩm / Mẻ chế biến",
        render: (d) => (
          <div>
            <div className="font-bold text-slate-900">
              {d.metadata?.targetProductName || d.reason || "Mẻ chế biến nội bộ"}
            </div>
            <div className="text-[11px] text-slate-500">
              {d.metadata?.targetQuantity ? `SL dự kiến: ${d.metadata.targetQuantity} · ` : ""}
              {d.lines.length} thành phần NVL
            </div>
          </div>
        ),
      },
      {
        key: "warehouse",
        label: "Kho / Bếp",
        render: (d) => <span className="text-slate-700">{d.warehouse || "Bếp chế biến"}</span>,
      },
      {
        key: "totalAmount",
        label: "Tổng vốn NVL",
        align: "right",
        render: (d) => (
          <span className="font-black tabular-nums text-slate-900">{formatVnd(d.totalAmount)}</span>
        ),
      },
      {
        key: "status",
        label: "Trạng thái",
        render: (d) => (
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
              d.rawStatus === "COMPLETED"
                ? "bg-emerald-100 text-emerald-800"
                : d.rawStatus === "CANCELLED"
                  ? "bg-rose-100 text-rose-700"
                  : "bg-amber-100 text-amber-800"
            }`}
          >
            {d.status}
          </span>
        ),
      },
    ],
    [],
  );

  const totalCost = useMemo(
    () =>
      filteredDocs
        .filter((d) => d.rawStatus === "COMPLETED")
        .reduce((s, d) => s + d.totalAmount, 0),
    [filteredDocs],
  );

  return (
    <AppShell
      title="Sản xuất / Chế biến mẻ lớn"
      subtitle="Lập lệnh sơ chế, nấu nước dùng hoặc đóng gói sẵn theo công thức BOM và trừ tồn kho nguyên liệu FEFO."
    >
      <KiotWorkspaceLayout<ProductionDoc>
        storageKey="admin_manufacturing"
        defaultDensity="compact"
        summaryStrip={
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
            <span>
              <span className="text-slate-500">Tổng lệnh sản xuất:</span>{" "}
              <strong className="text-slate-900">{filteredDocs.length}</strong>
            </span>
            <span>
              <span className="text-slate-500">Đã hoàn thành:</span>{" "}
              <strong className="text-emerald-700">
                {filteredDocs.filter((d) => d.rawStatus === "COMPLETED").length}
              </strong>
            </span>
            <span>
              <span className="text-slate-500">Tổng giá vốn NVL tiêu hao:</span>{" "}
              <strong className="text-[#0066cc]">{formatVnd(totalCost)}</strong>
            </span>
          </div>
        }
        alerts={
          <>
            {error && (
              <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800">
                <span className="flex items-center gap-2">
                  <AlertCircle size={16} /> {error}
                </span>
                <button type="button" onClick={() => setError(null)}>
                  <X size={14} />
                </button>
              </div>
            )}
            {notice && (
              <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-800">
                <span className="flex items-center gap-2">
                  <CheckCircle2 size={16} /> {notice}
                </span>
                <button type="button" onClick={() => setNotice(null)}>
                  <X size={14} />
                </button>
              </div>
            )}
          </>
        }
        filters={
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Trạng thái</label>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
              >
                <option value="ALL">Tất cả trạng thái</option>
                <option value="DRAFT">Phiếu tạm</option>
                <option value="COMPLETED">Hoàn thành</option>
                <option value="CANCELLED">Đã hủy</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Khoảng ngày</label>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="h-8 w-full rounded-lg border border-slate-200 px-1.5 text-[11px]"
                />
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="h-8 w-full rounded-lg border border-slate-200 px-1.5 text-[11px]"
                />
              </div>
            </div>
          </div>
        }
        showAllTimeButton
        onAllTimeFilter={() => {
          setFromDate("");
          setToDate("");
        }}
        activeFilterCount={(statusFilter !== "ALL" ? 1 : 0) + (fromDate ? 1 : 0) + (toDate ? 1 : 0)}
        onResetFilters={() => {
          setStatusFilter("ALL");
          setFromDate("");
          setToDate("");
          setSearch("");
        }}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Tìm mã sản xuất, tên món, kho chế biến..."
        onRefresh={() => {
          setRefreshing(true);
          void loadData().finally(() => setRefreshing(false));
        }}
        refreshing={refreshing}
        onCreate={openCreateModal}
        createLabel="Lập phiếu sản xuất"
        onExportExcel={() => void handleExportExcel()}
        onExportCsv={handleExportCsv}
        columns={columns}
        rows={filteredDocs}
        rowKey={(d) => d.id}
        loading={loading}
        emptyMessage="Chưa có phiếu sản xuất nào. Nhấn Lập phiếu sản xuất để trừ kho theo BOM."
        onRowClick={(d) => setSelectedDoc(d)}
        renderActions={(d) => (
          <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
            {d.rawStatus !== "COMPLETED" && d.rawStatus !== "CANCELLED" && (
              <>
                <button
                  type="button"
                  disabled={busyId === d.id}
                  onClick={() => void handleCompleteDoc(d)}
                  className="rounded bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
                >
                  Hoàn thành
                </button>
                <button
                  type="button"
                  disabled={busyId === d.id}
                  onClick={() => void handleDeleteDoc(d)}
                  className="rounded p-1.5 text-rose-500 hover:bg-rose-50"
                >
                  <Trash2 size={13} />
                </button>
              </>
            )}
          </div>
        )}
        detailItem={selectedDoc}
        onCloseDetail={() => setSelectedDoc(null)}
        detailTitle={selectedDoc ? `Phiếu sản xuất ${selectedDoc.code}` : ""}
        detailSubtitle={selectedDoc ? `${selectedDoc.warehouse} · ${selectedDoc.createdDate}` : ""}
        renderDetail={(doc) => (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div>
                <div className="text-slate-500">Thành phẩm / Mục tiêu</div>
                <div className="font-bold text-slate-900">
                  {doc.metadata?.targetProductName || doc.reason}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Tổng giá vốn NVL</div>
                <div className="font-black text-[#0066cc]">{formatVnd(doc.totalAmount)}</div>
              </div>
            </div>
            <div>
              <h4 className="mb-2 font-bold text-slate-800">
                Nguyên liệu tiêu hao ({doc.lines.length})
              </h4>
              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {doc.lines.map((l) => (
                  <div key={l.id} className="flex items-center justify-between px-3 py-2">
                    <div>
                      <div className="font-semibold text-slate-900">{l.material.name}</div>
                      <div className="text-[11px] text-slate-500">
                        SL: {l.quantity} {l.material.unit}
                      </div>
                    </div>
                    <div className="font-bold text-slate-800">
                      {formatVnd(l.quantity * l.unitCost)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      />

      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl text-xs">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
              <h3 className="flex items-center gap-2 text-sm font-black text-slate-900">
                <Factory size={16} className="text-[#0066cc]" /> Lập phiếu sản xuất / Sơ chế mẻ lớn
              </h3>
              <button type="button" onClick={() => setCreateOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {formError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-semibold text-rose-700">
                  {formError}
                </div>
              )}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Mã phiếu SX</label>
                  <input
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Kho / Bếp</label>
                  <input
                    value={warehouse}
                    onChange={(e) => setWarehouse(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Ngày lập</label>
                  <input
                    type="date"
                    value={createdDate}
                    onChange={(e) => setCreatedDate(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-xs"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3 space-y-2">
                <div className="flex items-center gap-1.5 font-bold text-[#0066cc]">
                  <Layers size={13} /> Nạp định lượng tự động từ BOM món ăn
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1.6fr_0.7fr]">
                  <select
                    value={selectedVariantId}
                    onChange={(e) => applyVariantBom(e.target.value, targetQuantity)}
                    className="h-9 rounded-lg border border-blue-200 bg-white px-2.5 text-xs font-semibold"
                  >
                    <option value="">-- Chọn món có BOM để tự điền NVL --</option>
                    {variantChoices.map((v) => (
                      <option key={v.variantId} value={v.variantId}>
                        {v.label} ({v.lines.length} NVL)
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={1}
                    value={targetQuantity}
                    onChange={(e) => {
                      setTargetQuantity(e.target.value);
                      if (selectedVariantId) applyVariantBom(selectedVariantId, e.target.value);
                    }}
                    placeholder="Số phần SX"
                    className="h-9 rounded-lg border border-blue-200 bg-white px-2.5 text-xs font-bold"
                  />
                </div>
                <input
                  value={targetProductName}
                  onChange={(e) => setTargetProductName(e.target.value)}
                  placeholder="Tên thành phẩm / mẻ chế biến (VD: Nồi nước lèo 50 phần)"
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800">Danh sách nguyên liệu tiêu hao</span>
                  <button
                    type="button"
                    onClick={() => {
                      const m = materials[0];
                      if (!m) return;
                      setLines((prev) => [
                        ...prev,
                        {
                          key: `l-${Date.now()}-${prev.length}`,
                          materialId: m.id,
                          quantity: "1",
                          unitCost: String(m.unitCost),
                        },
                      ]);
                    }}
                    className="inline-flex items-center gap-1 font-bold text-[#0066cc] hover:underline"
                  >
                    <Plus size={13} /> Thêm nguyên liệu
                  </button>
                </div>
                {lines.map((line, idx) => (
                  <div key={line.key} className="grid grid-cols-12 items-center gap-2">
                    <select
                      value={line.materialId}
                      onChange={(e) => {
                        const mat = materials.find((m) => m.id === e.target.value);
                        setLines((prev) =>
                          prev.map((row, rIdx) =>
                            rIdx === idx
                              ? {
                                  ...row,
                                  materialId: e.target.value,
                                  unitCost: String(mat?.unitCost ?? 0),
                                }
                              : row,
                          ),
                        );
                      }}
                      className="col-span-6 h-8 rounded border border-slate-200 bg-white px-2 text-xs"
                    >
                      {materials.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} ({m.unit}) · Tồn {m.systemQty}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      step="any"
                      min={0}
                      value={line.quantity}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((row, rIdx) =>
                            rIdx === idx ? { ...row, quantity: e.target.value } : row,
                          ),
                        )
                      }
                      className="col-span-2 h-8 rounded border border-slate-200 px-2 text-right text-xs"
                    />
                    <input
                      type="number"
                      min={0}
                      value={line.unitCost}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((row, rIdx) =>
                            rIdx === idx ? { ...row, unitCost: e.target.value } : row,
                          ),
                        )
                      }
                      className="col-span-3 h-8 rounded border border-slate-200 px-2 text-right text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setLines((prev) => prev.filter((_, rIdx) => rIdx !== idx))}
                      className="col-span-1 flex justify-center text-rose-500"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="h-9 rounded-lg border border-slate-200 bg-white px-4 font-bold text-slate-700"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveProductionDoc("DRAFT")}
                className="h-9 rounded-lg border border-blue-200 bg-blue-50 px-4 font-bold text-[#0066cc]"
              >
                Lưu nháp
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveProductionDoc("COMPLETED")}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 font-bold text-white"
              >
                {saving && <Loader2 size={13} className="animate-spin" />} Hoàn thành &amp; Trừ kho
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
