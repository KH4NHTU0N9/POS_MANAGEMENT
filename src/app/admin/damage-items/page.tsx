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
  }, [docs, fromDate, search, statusFilter, toDate]);

  function openCreate() {
    const first = materials[0];
    setCode(`XH${getVnDateKey().replace(/-/g, "").slice(2)}-${Math.floor(1000 + Math.random() * 9000)}`);
    setWarehouse("Kho trung tâm");
    setReason("Hàng hư hỏng / Quá hạn FEFO");
    setCreatedDate(getVnDateKey());
    setLines(
      first
        ? [{ key: `w-${Date.now()}`, materialId: first.id, quantity: "1", unitCost: String(first.unitCost) }]
        : [],
    );
    setFormError(null);
    setCreateOpen(true);
  }

  async function submitDoc(status: "DRAFT" | "COMPLETED") {
    setFormError(null);
    const prepared = lines
      .filter((l) => l.materialId && Number(l.quantity) > 0)
      .map((l) => ({
        materialId: l.materialId,
        quantity: Number(l.quantity),
        unitCost: Math.max(0, Number(l.unitCost) || 0),
      }));
    if (!code.trim() || prepared.length === 0) {
      setFormError("Vui lòng nhập mã phiếu và chọn ít nhất 1 nguyên liệu hư hỏng.");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "WASTE",
          code: code.trim(),
          warehouse,
          reason: reason.trim() || "Xuất hủy hàng hóa",
          auditor: user?.name ?? null,
          createdDate,
          status,
          lines: prepared,
        }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || "Không thể tạo phiếu xuất hủy");
      }
      setCreateOpen(false);
      setNotice(
        status === "COMPLETED"
          ? `Đã hoàn thành phiếu xuất hủy ${code.trim()} (hạch toán TK 811 / Có TK 152).`
          : `Đã lưu phiếu tạm ${code.trim()}.`,
      );
      await loadData();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Lỗi lưu phiếu xuất hủy");
    } finally {
      setSaving(false);
    }
  }

  async function completeDoc(doc: WasteDoc) {
    setBusyId(doc.id);
    try {
      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: doc.id, type: "WASTE", status: "COMPLETED" }),
      });
      if (!res.ok) throw new Error("Không thể duyệt xuất hủy");
      setNotice(`Đã duyệt xuất hủy ${doc.code}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi duyệt");
    } finally {
      setBusyId(null);
    }
  }

  async function deleteDoc(doc: WasteDoc) {
    setBusyId(doc.id);
    try {
      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: doc.id, type: "WASTE" }),
      });
      if (!res.ok) throw new Error("Không thể xóa phiếu tạm");
      setNotice(`Đã xóa phiếu xuất hủy ${doc.code}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi xóa");
    } finally {
      setBusyId(null);
    }
  }

  const columns: KiotColumnDef<WasteDoc>[] = useMemo(
    () => [
      {
        key: "code",
        label: "Mã xuất hủy",
        hideable: false,
        render: (d) => <span className="font-mono font-bold text-rose-700">{d.code}</span>,
      },
      {
        key: "createdDate",
        label: "Thời gian",
        render: (d) => <span>{d.createdDate}</span>,
      },
      {
        key: "reason",
        label: "Lý do hủy / Mặt hàng",
        render: (d) => (
          <div>
            <div className="font-semibold text-slate-900">{d.reason || "Hư hỏng / Hết hạn"}</div>
            <div className="text-[11px] text-slate-500">{d.lines.length} nguyên liệu</div>
          </div>
        ),
      },
      {
        key: "warehouse",
        label: "Kho hủy",
        render: (d) => <span className="text-slate-700">{d.warehouse || "Kho trung tâm"}</span>,
      },
      {
        key: "totalAmount",
        label: "Giá trị thiệt hại",
        align: "right",
        render: (d) => <span className="font-black text-rose-700">{formatVnd(d.totalAmount)}</span>,
      },
      {
        key: "status",
        label: "Trạng thái",
        render: (d) => (
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
              d.rawStatus === "COMPLETED"
                ? "bg-emerald-100 text-emerald-800"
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

  const totalWasteValue = filtered
    .filter((d) => d.rawStatus === "COMPLETED")
    .reduce((s, d) => s + d.totalAmount, 0);

  return (
    <AppShell
      title="Phiếu Xuất hủy"
      subtitle="Quản lý xuất hủy hàng hư hỏng, quá hạn sử dụng FEFO và hạch toán chi phí khác (TK 811 / Có TK 152)."
    >
      <KiotWorkspaceLayout<WasteDoc>
        storageKey="admin_damage_items"
        defaultDensity="compact"
        summaryStrip={
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
            <span>
              <span className="text-slate-500">Tổng số phiếu:</span>{" "}
              <strong className="text-slate-900">{filtered.length}</strong>
            </span>
            <span>
              <span className="text-slate-500">Đã xuất hủy (TK 811):</span>{" "}
              <strong className="text-rose-700">{formatVnd(totalWasteValue)}</strong>
            </span>
          </div>
        }
        alerts={
          <>
            {error && (
              <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-800">
                <span className="flex items-center gap-1.5">
                  <AlertCircle size={15} /> {error}
                </span>
                <button type="button" onClick={() => setError(null)}>
                  <X size={14} />
                </button>
              </div>
            )}
            {notice && (
              <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-800">
                <span className="flex items-center gap-1.5">
                  <CheckCircle2 size={15} /> {notice}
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
        searchPlaceholder="Tìm mã phiếu hủy, lý do, kho..."
        onRefresh={() => {
          setRefreshing(true);
          void loadData().finally(() => setRefreshing(false));
        }}
        refreshing={refreshing}
        onCreate={openCreate}
        createLabel="Xuất hủy"
        onExportCsv={() => {
          const csv = buildCsv(
            ["Mã phiếu", "Ngày", "Lý do", "Kho", "Giá trị", "Trạng thái"],
            filtered.map((d) => [d.code, d.createdDate, d.reason, d.warehouse, d.totalAmount, d.status]),
          );
          const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `xuat-huy-${getVnDateKey()}.csv`;
          a.click();
          URL.revokeObjectURL(url);
        }}
        columns={columns}
        rows={filtered}
        rowKey={(d) => d.id}
        loading={loading}
        emptyMessage="Chưa có phiếu xuất hủy nào."
        onRowClick={(d) => setSelectedDoc(d)}
        renderActions={(d) => (
          <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
            {d.rawStatus !== "COMPLETED" && (
              <>
                <button
                  type="button"
                  disabled={busyId === d.id}
                  onClick={() => void completeDoc(d)}
                  className="rounded bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
                >
                  Duyệt hủy
                </button>
                <button
                  type="button"
                  disabled={busyId === d.id}
                  onClick={() => void deleteDoc(d)}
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
        detailTitle={selectedDoc ? `Phiếu xuất hủy ${selectedDoc.code}` : ""}
        detailSubtitle={selectedDoc ? `${selectedDoc.warehouse} · Hạch toán TK 811` : ""}
        renderDetail={(doc) => (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-3 space-y-1">
              <div>
                <span className="text-slate-500">Lý do:</span> <b>{doc.reason}</b>
              </div>
              <div>
                <span className="text-slate-500">Tổng giá trị thiệt hại:</span>{" "}
                <b className="text-rose-700">{formatVnd(doc.totalAmount)}</b>
              </div>
            </div>
            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {doc.lines.map((l) => (
                <div key={l.id} className="flex items-center justify-between px-3 py-2">
                  <span>
                    {l.material.name} ({l.quantity} {l.material.unit})
                  </span>
                  <span className="font-bold">{formatVnd(l.quantity * l.unitCost)}</span>
                </div>
              ))}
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
          <div className="w-full max-w-xl rounded-2xl bg-white p-5 shadow-2xl text-xs space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="flex items-center gap-2 text-sm font-black text-slate-900">
                <FileSpreadsheet size={16} className="text-rose-600" /> Tạo phiếu xuất hủy (TK 811)
              </h3>
              <button type="button" onClick={() => setCreateOpen(false)}>
                <X size={16} />
              </button>
            </div>
            {formError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-semibold text-rose-700">
                {formError}
              </div>
            )}
            <div className="grid grid-cols-3 gap-2">
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="Mã phiếu"
                className="h-9 rounded-lg border border-slate-200 px-2.5 font-mono"
              />
              <input
                value={warehouse}
                onChange={(e) => setWarehouse(e.target.value)}
                placeholder="Kho hủy"
                className="h-9 rounded-lg border border-slate-200 px-2.5"
              />
              <input
                type="date"
                value={createdDate}
                onChange={(e) => setCreatedDate(e.target.value)}
                className="h-9 rounded-lg border border-slate-200 px-2"
              />
            </div>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Lý do xuất hủy..."
              className="h-9 w-full rounded-lg border border-slate-200 px-3"
            />
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {lines.map((line, idx) => (
                <div key={line.key} className="grid grid-cols-12 gap-2 items-center">
                  <select
                    value={line.materialId}
                    onChange={(e) => {
                      const m = materials.find((it) => it.id === e.target.value);
                      setLines((prev) =>
                        prev.map((r, rIdx) =>
                          rIdx === idx
                            ? { ...r, materialId: e.target.value, unitCost: String(m?.unitCost ?? 0) }
                            : r,
                        ),
                      );
                    }}
                    className="col-span-6 h-8 rounded border border-slate-200 bg-white px-2"
                  >
                    {materials.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} (Tồn {m.stockQty} {m.unit})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={line.quantity}
                    onChange={(e) =>
                      setLines((prev) =>
                        prev.map((r, rIdx) => (rIdx === idx ? { ...r, quantity: e.target.value } : r)),
                      )
                    }
                    className="col-span-2 h-8 rounded border border-slate-200 px-2 text-right"
                  />
                  <input
                    type="number"
                    min={0}
                    value={line.unitCost}
                    onChange={(e) =>
                      setLines((prev) =>
                        prev.map((r, rIdx) => (rIdx === idx ? { ...r, unitCost: e.target.value } : r)),
                      )
                    }
                    className="col-span-3 h-8 rounded border border-slate-200 px-2 text-right"
                  />
                  <button
                    type="button"
                    onClick={() => setLines((prev) => prev.filter((_, rIdx) => rIdx !== idx))}
                    className="col-span-1 text-rose-500"
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => {
                  const m = materials[0];
                  if (!m) return;
                  setLines((prev) => [
                    ...prev,
                    { key: `w-${Date.now()}-${prev.length}`, materialId: m.id, quantity: "1", unitCost: String(m.unitCost) },
                  ]);
                }}
                className="font-bold text-[#0066cc] hover:underline"
              >
                + Thêm dòng nguyên liệu
              </button>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="h-9 rounded-lg border border-slate-200 px-4 font-bold"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void submitDoc("DRAFT")}
                className="h-9 rounded-lg border border-blue-200 bg-blue-50 px-4 font-bold text-[#0066cc]"
              >
                Lưu tạm
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void submitDoc("COMPLETED")}
                className="inline-flex h-9 items-center gap-1 rounded-lg bg-rose-600 px-4 font-bold text-white"
              >
                <Save size={13} /> Hoàn thành xuất hủy
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
