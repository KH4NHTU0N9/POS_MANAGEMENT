"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  PackageCheck,
  ReceiptText,
  RotateCcw,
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
import { formatVnd, getVnDateKey } from "@/lib/format";

type ReturnItemLine = {
  id: string;
  name: string;
  variantName: string | null;
  sku: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  status: string;
};

type ReturnRow = {
  id: string;
  returnCode: string;
  invoiceCode: string;
  branchId: string;
  createdAt: string;
  returnedAt: string;
  channel: string;
  channelLabel: string;
  tableName: string;
  customerName: string;
  customerPhone: string;
  staffName: string;
  orderTotal: number;
  refundedAmount: number;
  status: string;
  rawStatus: "REFUNDED" | "CANCELLED_ONLY";
  reason: string;
  restoredInventory: boolean;
  paymentMethod: string | null;
  version: number;
  items: ReturnItemLine[];
  cashEntries: Array<{ id: string; code: string; type: string; amount: number; note: string }>;
};

type EligibleInvoice = {
  id: string;
  invoiceCode: string;
  tableName: string;
  customerName: string;
  totalAmount: number;
  paymentMethod: string | null;
  version: number;
  createdAt: string;
};

type ReturnSummary = {
  totalCount: number;
  refundedCount: number;
  totalRefundedAmount: number;
  restoredStockCount: number;
};

export default function AdminReturnsPage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [rows, setRows] = useState<ReturnRow[]>([]);
  const [eligibleInvoices, setEligibleInvoices] = useState<EligibleInvoice[]>([]);
  const [summary, setSummary] = useState<ReturnSummary>({
    totalCount: 0,
    refundedCount: 0,
    totalRefundedAmount: 0,
    restoredStockCount: 0,
  });

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [channelFilter, setChannelFilter] = useState("ALL");
  const [tableFilter, setTableFilter] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [selectedRow, setSelectedRow] = useState<ReturnRow | null>(null);

  // Create Return Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedOrderId, setSelectedOrderId] = useState("");
  const [refundReason, setRefundReason] = useState("");
  const [restoreInventory, setRestoreInventory] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const loadReturns = useCallback(
    async (signal?: AbortSignal) => {
      const qs = new URLSearchParams();
      qs.set("page", String(page));
      qs.set("pageSize", "50");
      qs.set("includeEligible", "1");
      if (search.trim()) qs.set("q", search.trim());
      if (statusFilter !== "ALL") qs.set("status", statusFilter);
      if (channelFilter !== "ALL") qs.set("channel", channelFilter);
      if (fromDate) qs.set("from", fromDate);
      if (toDate) qs.set("to", toDate);

      const res = await fetch(withBranchParam(`/api/admin/returns?${qs.toString()}`), {
        signal,
        cache: "no-store",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Không thể tải danh sách trả hàng (HTTP ${res.status})`);
      }
      const data = (await res.json()) as {
        rows: ReturnRow[];
        total: number;
        totalPages: number;
        summary: ReturnSummary;
        eligibleInvoices?: EligibleInvoice[];
      };
      setRows(data.rows ?? []);
      setTotal(data.total ?? 0);
      setTotalPages(data.totalPages ?? 1);
      setSummary(
        data.summary ?? {
          totalCount: 0,
          refundedCount: 0,
          totalRefundedAmount: 0,
          restoredStockCount: 0,
        },
      );
      if (Array.isArray(data.eligibleInvoices)) {
        setEligibleInvoices(data.eligibleInvoices);
      }
    },
    [channelFilter, fromDate, page, search, statusFilter, toDate, withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    async function run() {
      try {
        setLoading(true);
        await loadReturns(controller.signal);
        if (alive) setError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Lỗi tải danh sách trả hàng.");
      } finally {
        if (alive) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }
    void run();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [effectiveBranchId, loadReturns]);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await loadReturns();
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể làm mới dữ liệu.");
    } finally {
      setRefreshing(false);
    }
  }

  function handleResetFilters() {
    setSearch("");
    setStatusFilter("ALL");
    setChannelFilter("ALL");
    setTableFilter("");
    setFromDate("");
    setToDate("");
    setPage(1);
  }

  const activeFilterCount =
    (statusFilter !== "ALL" ? 1 : 0) +
    (channelFilter !== "ALL" ? 1 : 0) +
    (tableFilter.trim() ? 1 : 0) +
    (fromDate ? 1 : 0) +
    (toDate ? 1 : 0);

  const visibleRows = useMemo(() => {
    const tf = tableFilter.trim().toLowerCase();
    if (!tf) return rows;
    return rows.filter((r) => (r.tableName || "").toLowerCase().includes(tf));
  }, [rows, tableFilter]);

  async function handleCreateReturn(e: React.FormEvent) {
    e.preventDefault();
    setModalError(null);
    const targetOrder = eligibleInvoices.find((inv) => inv.id === selectedOrderId);
    if (!targetOrder) {
      setModalError("Vui lòng chọn hóa đơn đã thanh toán cần hoàn trả.");
      return;
    }
    if (refundReason.trim().length < 3) {
      setModalError("Vui lòng nhập lý do trả hàng tối thiểu 3 ký tự.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/orders/${targetOrder.id}/refund`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason: refundReason.trim(),
          restoreInventory,
          expectedVersion: targetOrder.version,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Không thể lập phiếu trả hàng (HTTP ${res.status})`);
      }
      setCreateOpen(false);
      setSelectedOrderId("");
      setRefundReason("");
      setRestoreInventory(true);
      setNotice(`Đã lập phiếu trả hàng cho hóa đơn ${targetOrder.invoiceCode}.`);
      await loadReturns();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "Lỗi lập phiếu trả hàng.");
    } finally {
      setSubmitting(false);
    }
  }

  function handleExportCsv() {
    const csv = buildCsv(
      ["Mã trả hàng", "Hóa đơn gốc", "Thời gian trả", "Khách hàng", "Kênh / Bàn", "Cần trả / Đã hoàn", "Hoàn kho", "Lý do", "Trạng thái"],
      rows.map((r) => [
        r.returnCode,
        r.invoiceCode,
        new Date(r.returnedAt).toLocaleString("vi-VN"),
        r.customerName,
        r.tableName,
        r.refundedAmount,
        r.restoredInventory ? "Có" : "Không",
        r.reason,
        r.status,
      ]),
    );
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `tra-hang-${getVnDateKey()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${rows.length} phiếu trả hàng ra CSV.`);
  }

  async function handleExportExcel() {
    const columns: ExcelColumnDef<ReturnRow>[] = [
      { key: "returnCode", header: "Mã trả hàng", width: 16 },
      { key: "invoiceCode", header: "Hóa đơn gốc", width: 16 },
      {
        key: "returnedAt",
        header: "Thời gian trả",
        width: 22,
        transform: (r) => new Date(r.returnedAt).toLocaleString("vi-VN"),
      },
      { key: "customerName", header: "Khách hàng", width: 22 },
      { key: "tableName", header: "Kênh / Bàn", width: 18 },
      { key: "refundedAmount", header: "Tiền đã hoàn (VNĐ)", type: "number", width: 18 },
      {
        key: "restoredInventory",
        header: "Hoàn kho BOM",
        width: 14,
        transform: (r) => (r.restoredInventory ? "Có" : "Không"),
      },
      { key: "reason", header: "Lý do trả hàng", width: 32 },
      { key: "status", header: "Trạng thái", width: 16 },
    ];
    const bytes = await exportWorkbookBuffer({
      sheetName: "Trả hàng",
      columns,
      rows,
    });
    downloadWorkbookBuffer(`tra-hang-${getVnDateKey()}.xlsx`, bytes);
    setNotice(`Đã xuất ${rows.length} phiếu trả hàng ra Excel.`);
  }

  const columns: KiotColumnDef<ReturnRow>[] = useMemo(
    () => [
      {
        key: "returnCode",
        label: "Mã trả hàng",
        hideable: false,
        render: (r) => (
          <div>
            <div className="font-bold text-[#0066cc]">{r.returnCode}</div>
            <div className="text-[11px] text-slate-500">HĐ: {r.invoiceCode}</div>
          </div>
        ),
      },
      {
        key: "returnedAt",
        label: "Thời gian",
        render: (r) => (
          <span className="text-xs text-slate-700">
            {new Date(r.returnedAt).toLocaleString("vi-VN")}
          </span>
        ),
      },
      {
        key: "customerName",
        label: "Khách hàng",
        render: (r) => (
          <div>
            <div className="font-semibold text-slate-800">{r.customerName}</div>
            {r.customerPhone && (
              <div className="text-[11px] text-slate-500">{r.customerPhone}</div>
            )}
          </div>
        ),
      },
      {
        key: "tableName",
        label: "Kênh / Phòng bàn",
        render: (r) => (
          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
            {r.tableName}
          </span>
        ),
      },
      {
        key: "refundedAmount",
        label: "Đã trả khách",
        align: "right",
        render: (r) => (
          <span className="font-bold text-rose-600">{formatVnd(r.refundedAmount)}</span>
        ),
      },
      {
        key: "restoredInventory",
        label: "Hoàn kho",
        align: "center",
        render: (r) =>
          r.restoredInventory ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
              <PackageCheck size={12} /> Có
            </span>
          ) : (
            <span className="text-xs text-slate-400">Không</span>
          ),
      },
      {
        key: "reason",
        label: "Lý do",
        render: (r) => <span className="line-clamp-1 text-xs text-slate-600">{r.reason}</span>,
      },
      {
        key: "status",
        label: "Trạng thái",
        render: (r) => (
          <span
            className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold ${
              r.rawStatus === "REFUNDED"
                ? "bg-emerald-100 text-emerald-800"
                : "bg-slate-100 text-slate-700"
            }`}
          >
            {r.status}
          </span>
        ),
      },
    ],
    [],
  );

  return (
    <AppShell
      title="Trả hàng bán"
      subtitle="Quản lý các phiếu trả hàng hoàn tiền từ hóa đơn bán hàng, đối soát Sổ quỹ và hoàn nhập kho BOM."
    >
      <KiotWorkspaceLayout<ReturnRow>
        storageKey="admin_returns"
        kpiStrip={
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs font-semibold text-slate-500">Tổng phiếu trả / hủy</div>
              <div className="mt-1 text-xl font-black text-slate-900">{summary.totalCount}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs font-semibold text-slate-500">Số phiếu đã hoàn tiền</div>
              <div className="mt-1 text-xl font-black text-[#0066cc]">{summary.refundedCount}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs font-semibold text-slate-500">Tổng tiền đã trả khách</div>
              <div className="mt-1 text-xl font-black text-rose-600">
                {formatVnd(summary.totalRefundedAmount)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs font-semibold text-slate-500">Phiếu có hoàn nhập kho</div>
              <div className="mt-1 text-xl font-black text-emerald-700">
                {summary.restoredStockCount}
              </div>
            </div>
          </div>
        }
        alerts={
          <>
            {error && (
              <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800">
                <span className="flex items-center gap-2 font-medium">
                  <AlertCircle size={16} /> {error}
                </span>
                <button type="button" onClick={() => setError(null)}>
                  <X size={15} />
                </button>
              </div>
            )}
            {notice && (
              <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
                <span className="flex items-center gap-2 font-medium">
                  <CheckCircle2 size={16} /> {notice}
                </span>
                <button type="button" onClick={() => setNotice(null)}>
                  <X size={15} />
                </button>
              </div>
            )}
          </>
        }
        filters={
          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-700">Trạng thái</label>
              <div className="space-y-1.5">
                {[
                  { value: "ALL", label: "Tất cả phiếu" },
                  { value: "REFUNDED", label: "Đã trả hàng / hoàn tiền" },
                  { value: "CANCELLED_ONLY", label: "Đã hủy trước thu tiền" },
                ].map((opt) => (
                  <label
                    key={opt.value}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-xs text-slate-700 hover:bg-slate-50"
                  >
                    <input
                      type="radio"
                      name="return-status"
                      checked={statusFilter === opt.value}
                      onChange={() => {
                        setStatusFilter(opt.value);
                        setPage(1);
                      }}
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-700">Kênh bán</label>
              <select
                value={channelFilter}
                onChange={(e) => {
                  setChannelFilter(e.target.value);
                  setPage(1);
                }}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
              >
                <option value="ALL">Tất cả kênh</option>
                <option value="DINE_IN">Tại quán</option>
                <option value="TAKE_AWAY">Mang đi</option>
                <option value="DELIVERY">Giao hàng</option>
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-700">Phòng / Bàn</label>
              <input
                type="text"
                value={tableFilter}
                onChange={(e) => setTableFilter(e.target.value)}
                placeholder="VD: Bàn A01, VIP..."
                className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-xs"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-700">Từ ngày</label>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => {
                  setFromDate(e.target.value);
                  setPage(1);
                }}
                className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-xs"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-700">Đến ngày</label>
              <input
                type="date"
                value={toDate}
                onChange={(e) => {
                  setToDate(e.target.value);
                  setPage(1);
                }}
                className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-xs"
              />
            </div>
          </div>
        }
        activeFilterCount={activeFilterCount}
        onResetFilters={handleResetFilters}
        showAllTimeButton
        onAllTimeFilter={() => {
          setFromDate("");
          setToDate("");
          setPage(1);
        }}
        searchValue={search}
        onSearchChange={(val) => {
          setSearch(val);
          setPage(1);
        }}
        searchPlaceholder="Tìm theo mã HĐ, tên/SĐT khách, bàn, lý do..."
        onRefresh={() => void handleRefresh()}
        refreshing={refreshing}
        onCreate={() => {
          setModalError(null);
          setCreateOpen(true);
        }}
        createLabel="Trả hàng"
        onExportExcel={() => void handleExportExcel()}
        onExportCsv={handleExportCsv}
        columns={columns}
        rows={visibleRows}
        rowKey={(r) => r.id}
        loading={loading}
        emptyMessage="Chưa có phiếu trả hàng nào khớp bộ lọc."
        onRowClick={(row) => setSelectedRow(row)}
        pagination={{
          page,
          totalPages,
          total,
          onPageChange: setPage,
        }}
        detailItem={selectedRow}
        onCloseDetail={() => setSelectedRow(null)}
        detailTitle={selectedRow ? `Phiếu trả hàng ${selectedRow.returnCode}` : ""}
        detailSubtitle={selectedRow ? `Hóa đơn gốc ${selectedRow.invoiceCode}` : ""}
        renderDetail={(item) => (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div>
                <div className="text-slate-500">Khách hàng</div>
                <div className="font-bold text-slate-900">{item.customerName}</div>
              </div>
              <div>
                <div className="text-slate-500">Kênh / Bàn</div>
                <div className="font-bold text-slate-900">{item.tableName}</div>
              </div>
              <div>
                <div className="text-slate-500">Nhân viên</div>
                <div className="font-semibold text-slate-800">{item.staffName}</div>
              </div>
              <div>
                <div className="text-slate-500">Tiền đã hoàn</div>
                <div className="font-black text-rose-600">{formatVnd(item.refundedAmount)}</div>
              </div>
              <div className="col-span-2">
                <div className="text-slate-500">Lý do trả hàng</div>
                <div className="font-medium text-slate-800">{item.reason}</div>
              </div>
            </div>

            <div>
              <h4 className="mb-2 font-bold text-slate-800">Món trong hóa đơn hoàn trả</h4>
              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {item.items.map((line) => (
                  <div key={line.id} className="flex items-center justify-between px-3 py-2">
                    <div>
                      <div className="font-semibold text-slate-800">
                        {line.name}
                        {line.variantName ? ` (${line.variantName})` : ""}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {line.sku} · {line.quantity} {line.unit} × {formatVnd(line.unitPrice)}
                      </div>
                    </div>
                    <div className="font-bold text-slate-900">
                      {formatVnd(Math.round(line.quantity * line.unitPrice))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {item.cashEntries.length > 0 && (
              <div>
                <h4 className="mb-2 font-bold text-slate-800">Chứng từ Sổ quỹ liên quan</h4>
                <div className="space-y-1.5">
                  {item.cashEntries.map((ce) => (
                    <div
                      key={ce.id}
                      className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2"
                    >
                      <div>
                        <span className="font-bold text-slate-800">{ce.code}</span>
                        <span className="ml-2 text-slate-500">{ce.note}</span>
                      </div>
                      <span className="font-bold text-rose-600">{formatVnd(ce.amount)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      />

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="flex items-center gap-2">
                <RotateCcw size={18} className="text-[#0066cc]" />
                <h3 className="text-base font-black text-slate-900">Lập phiếu trả hàng bán</h3>
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={(e) => void handleCreateReturn(e)} className="space-y-4 p-5">
              {modalError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                  {modalError}
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-xs font-bold text-slate-700">
                  Chọn hóa đơn cần hoàn trả
                </label>
                <select
                  value={selectedOrderId}
                  onChange={(e) => setSelectedOrderId(e.target.value)}
                  required
                  className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                >
                  <option value="">-- Chọn hóa đơn đã thanh toán --</option>
                  {eligibleInvoices.map((inv) => (
                    <option key={inv.id} value={inv.id}>
                      {inv.invoiceCode} · {inv.tableName} · {inv.customerName} ·{" "}
                      {formatVnd(inv.totalAmount)}
                    </option>
                  ))}
                </select>
                {eligibleInvoices.length === 0 && (
                  <p className="mt-1 text-xs text-slate-500">
                    Không có hóa đơn đã thanh toán nào khả dụng để hoàn trả.
                  </p>
                )}
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-bold text-slate-700">
                  Lý do trả hàng / hoàn tiền
                </label>
                <textarea
                  value={refundReason}
                  onChange={(e) => setRefundReason(e.target.value)}
                  rows={3}
                  required
                  placeholder="Ví dụ: Khách đổi ý trước khi dùng, nhầm món, chất lượng chưa đạt..."
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>

              <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={restoreInventory}
                  onChange={(e) => setRestoreInventory(e.target.checked)}
                />
                <span>Hoàn nhập tồn kho nguyên liệu theo BOM cho các món chưa hủy</span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="h-10 rounded-xl border border-slate-200 px-4 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#0066cc] px-4 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-60"
                >
                  <ReceiptText size={15} />
                  {submitting ? "Đang xử lý..." : "Xác nhận trả hàng & hoàn tiền"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
