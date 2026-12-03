"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  Save,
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

type PurchaseInvoiceDoc = {
  id: string;
  code: string;
  type: "PO" | "GRN";
  supplier: string;
  warehouse: string;
  totalAmount: number;
  paidAmount: number;
  debtAmount: number;
  createdDate: string;
  status: string;
  rawStatus: string;
  metadata?: {
    invoiceSerial?: string;
    invoiceNo?: string;
    vatRate?: number;
    vatFiled?: boolean;
  } | null;
};

export default function AdminPurchaseInvoicesPage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [docs, setDocs] = useState<PurchaseInvoiceDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [vatFilter, setVatFilter] = useState<"ALL" | "FILED" | "PENDING">("ALL");
  const [selectedDoc, setSelectedDoc] = useState<PurchaseInvoiceDoc | null>(null);

  // Edit VAT metadata modal
  const [editing, setEditing] = useState<PurchaseInvoiceDoc | null>(null);
  const [invoiceSerial, setInvoiceSerial] = useState("");
  const [invoiceNo, setInvoiceNo] = useState("");
  const [vatRate, setVatRate] = useState("8");
  const [vatFiled, setVatFiled] = useState(false);
  const [savingVat, setSavingVat] = useState(false);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      const [poRes, grnRes] = await Promise.all([
        fetch(withBranchParam("/api/admin/documents?type=PO"), { signal, cache: "no-store" }),
        fetch(withBranchParam("/api/admin/documents?type=GRN"), { signal, cache: "no-store" }),
      ]);
      if (!poRes.ok || !grnRes.ok) {
        throw new Error("Không thể tải danh sách chứng từ nhập hàng đầu vào");
      }
      const poData = (await poRes.json()) as { rows?: PurchaseInvoiceDoc[] };
      const grnData = (await grnRes.json()) as { rows?: PurchaseInvoiceDoc[] };
      const merged = [...(grnData.rows ?? []), ...(poData.rows ?? [])].sort((a, b) =>
        b.createdDate.localeCompare(a.createdDate),
      );
      setDocs(merged);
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
          setError(err instanceof Error ? err.message : "Lỗi tải hóa đơn đầu vào");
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
      const isFiled = Boolean(d.metadata?.vatFiled || d.metadata?.invoiceNo);
      if (vatFilter === "FILED" && !isFiled) return false;
      if (vatFilter === "PENDING" && isFiled) return false;
      if (!q) return true;
      return `${d.code} ${d.supplier} ${d.metadata?.invoiceNo ?? ""} ${d.metadata?.invoiceSerial ?? ""}`
        .toLowerCase()
        .includes(q);
    });
  }, [docs, search, vatFilter]);

  function openVatEditor(doc: PurchaseInvoiceDoc) {
    setEditing(doc);
    setInvoiceSerial(doc.metadata?.invoiceSerial ?? "1C26TYY");
    setInvoiceNo(doc.metadata?.invoiceNo ?? "");
    setVatRate(String(doc.metadata?.vatRate ?? 8));
    setVatFiled(Boolean(doc.metadata?.vatFiled));
  }

  async function handleSaveVatMeta(e: React.FormEvent) {
    e.preventDefault();
    if (!editing || savingVat) return;
    setSavingVat(true);
    try {
      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editing.id,
          type: editing.type,
          metadata: {
            invoiceSerial: invoiceSerial.trim(),
            invoiceNo: invoiceNo.trim(),
            vatRate: Math.max(0, Math.min(20, toNumber(vatRate, 8))),
            vatFiled,
          },
        }),
      });
      if (!res.ok) throw new Error("Không thể lưu thông tin hóa đơn VAT đầu vào");
      setEditing(null);
      setNotice(`Đã cập nhật hóa đơn VAT đầu vào cho chứng từ ${editing.code}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi lưu VAT đầu vào");
    } finally {
      setSavingVat(false);
    }
  }

  const columns: KiotColumnDef<PurchaseInvoiceDoc>[] = useMemo(
    () => [
      {
        key: "code",
        label: "Mã chứng từ",
        hideable: false,
        render: (d) => (
          <div>
            <div className="font-mono font-bold text-[#0066cc]">{d.code}</div>
            <div className="text-[10px] font-bold text-slate-500">{d.type}</div>
          </div>
        ),
      },
      {
        key: "createdDate",
        label: "Ngày chứng từ",
        render: (d) => <span>{d.createdDate}</span>,
      },
      {
        key: "supplier",
        label: "Nhà cung cấp",
        render: (d) => <span className="font-bold text-slate-900">{d.supplier || "NCC lẻ"}</span>,
      },
      {
        key: "invoiceNo",
        label: "Ký hiệu / Số HĐ VAT",
        render: (d) =>
          d.metadata?.invoiceNo ? (
            <span className="font-mono text-xs font-bold text-emerald-700">
              {d.metadata.invoiceSerial ? `${d.metadata.invoiceSerial} - ` : ""}
              {d.metadata.invoiceNo}
            </span>
          ) : (
            <span className="text-xs italic text-slate-400">Chưa nhập số HĐĐT</span>
          ),
      },
      {
        key: "totalAmount",
        label: "Tổng tiền hàng",
        align: "right",
        render: (d) => <span className="font-bold tabular-nums">{formatVnd(d.totalAmount)}</span>,
      },
      {
        key: "vatAmount",
        label: "Thuế GTGT đầu vào",
        align: "right",
        render: (d) => {
          const rate = toNumber(d.metadata?.vatRate, 8);
          const vatAmt = Math.round((d.totalAmount * rate) / (100 + rate));
          return (
            <div className="tabular-nums">
              <div className="font-bold text-[#0066cc]">{formatVnd(vatAmt)}</div>
              <div className="text-[10px] text-slate-500">Thuế suất {rate}%</div>
            </div>
          );
        },
      },
      {
        key: "vatStatus",
        label: "Đối chiếu thuế",
        render: (d) => (
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
              d.metadata?.vatFiled
                ? "bg-emerald-100 text-emerald-800"
                : "bg-amber-100 text-amber-800"
            }`}
          >
            {d.metadata?.vatFiled ? "Đã kê khai GTGT" : "Chờ kê khai"}
          </span>
        ),
      },
    ],
    [],
  );

  const totalInputValue = filtered.reduce((s, d) => s + d.totalAmount, 0);

  return (
    <AppShell
      title="Hóa đơn đầu vào (VAT NCC)"
      subtitle="Quản lý hóa đơn đỏ / HĐĐT đầu vào từ nhà cung cấp gắn liền với phiếu nhập kho (GRN/PO) để khấu trừ thuế GTGT."
    >
      <KiotWorkspaceLayout<PurchaseInvoiceDoc>
        storageKey="admin_purchase_invoices"
        defaultDensity="compact"
        summaryStrip={
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
            <span>
              <span className="text-slate-500">Tổng chứng từ đầu vào:</span>{" "}
              <strong className="text-slate-900">{filtered.length}</strong>
            </span>
            <span>
              <span className="text-slate-500">Tổng giá trị mua vào:</span>{" "}
              <strong className="text-[#0066cc]">{formatVnd(totalInputValue)}</strong>
            </span>
            <span>
              <span className="text-slate-500">Đã kê khai GTGT:</span>{" "}
              <strong className="text-emerald-700">
                {filtered.filter((d) => d.metadata?.vatFiled).length}
              </strong>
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
              <label className="mb-1 block text-xs font-bold text-slate-700">Kê khai VAT đầu vào</label>
              <select
                value={vatFilter}
                onChange={(e) => setVatFilter(e.target.value as "ALL" | "FILED" | "PENDING")}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
              >
                <option value="ALL">Tất cả hóa đơn</option>
                <option value="FILED">Đã nhập số HĐĐT / Đã kê khai</option>
                <option value="PENDING">Chờ cập nhật / Chờ kê khai</option>
              </select>
            </div>
          </div>
        }
        activeFilterCount={vatFilter !== "ALL" ? 1 : 0}
        onResetFilters={() => {
          setVatFilter("ALL");
          setSearch("");
        }}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Tìm mã phiếu nhập, nhà cung cấp, số hóa đơn VAT..."
        onRefresh={() => {
          setRefreshing(true);
          void loadData().finally(() => setRefreshing(false));
        }}
        refreshing={refreshing}
        onExportCsv={() => {
          const csv = buildCsv(
            ["Mã chứng từ", "Loại", "Ngày", "Nhà cung cấp", "Ký hiệu", "Số HĐ VAT", "Giá trị", "Đã kê khai"],
            filtered.map((d) => [
              d.code,
              d.type,
              d.createdDate,
              d.supplier,
              d.metadata?.invoiceSerial ?? "",
              d.metadata?.invoiceNo ?? "",
              d.totalAmount,
              d.metadata?.vatFiled ? "Có" : "Chưa",
            ]),
          );
          const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `hoa-don-dau-vao-${getVnDateKey()}.csv`;
          a.click();
          URL.revokeObjectURL(url);
        }}
        columns={columns}
        rows={filtered}
        rowKey={(d) => d.id}
        loading={loading}
        emptyMessage="Chưa có chứng từ nhập hàng (PO/GRN) nào."
        onRowClick={(d) => setSelectedDoc(d)}
        renderActions={(d) => (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openVatEditor(d);
            }}
            className="rounded-lg bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-[#0066cc] hover:bg-blue-100"
          >
            Nhập số HĐĐT
          </button>
        )}
        detailItem={selectedDoc}
        onCloseDetail={() => setSelectedDoc(null)}
        detailTitle={selectedDoc ? `Chứng từ ${selectedDoc.code}` : ""}
        detailSubtitle={selectedDoc ? `${selectedDoc.supplier} · ${selectedDoc.createdDate}` : ""}
        renderDetail={(doc) => (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5">
              <div>
                <span className="text-slate-500">Ký hiệu / Số HĐĐT NCC:</span>{" "}
                <b>
                  {doc.metadata?.invoiceSerial || "—"} / {doc.metadata?.invoiceNo || "Chưa nhập"}
                </b>
              </div>
              <div>
                <span className="text-slate-500">Tổng giá trị / Đã thanh toán:</span>{" "}
                <b>
                  {formatVnd(doc.totalAmount)} / {formatVnd(doc.paidAmount)}
                </b>
              </div>
            </div>
          </div>
        )}
        detailActions={(doc) => (
          <button
            type="button"
            onClick={() => openVatEditor(doc)}
            className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#0066cc] px-3 text-xs font-bold text-white"
          >
            <FileSpreadsheet size={13} /> Cập nhật số HĐĐT VAT
          </button>
        )}
      />

      {editing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={(e) => void handleSaveVatMeta(e)}
            className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl text-xs space-y-3"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-black text-slate-900">
                Thông tin Hóa đơn VAT đầu vào ({editing.code})
              </h3>
              <button type="button" onClick={() => setEditing(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-bold text-slate-700">Ký hiệu hóa đơn</label>
                <input
                  value={invoiceSerial}
                  onChange={(e) => setInvoiceSerial(e.target.value)}
                  placeholder="VD: 1C26TYY"
                  className="h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Số hóa đơn</label>
                <input
                  value={invoiceNo}
                  onChange={(e) => setInvoiceNo(e.target.value)}
                  placeholder="VD: 0001289"
                  className="h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-700">Thuế suất GTGT (%)</label>
              <input
                type="number"
                min={0}
                max={20}
                value={vatRate}
                onChange={(e) => setVatRate(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-2.5"
              />
            </div>
            <label className="flex items-center gap-2 font-bold text-slate-700">
              <input
                type="checkbox"
                checked={vatFiled}
                onChange={(e) => setVatFiled(e.target.checked)}
              />
              Đánh dấu đã đối chiếu &amp; kê khai khấu trừ thuế GTGT
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="h-9 rounded-lg border border-slate-200 px-4 font-bold"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={savingVat}
                className="inline-flex h-9 items-center gap-1 rounded-lg bg-[#0066cc] px-4 font-bold text-white"
              >
                <Save size={13} /> Lưu thông tin VAT
              </button>
            </div>
          </form>
        </div>
      )}
    </AppShell>
  );
}
