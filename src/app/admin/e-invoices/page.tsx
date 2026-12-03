"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  FileCheck2,
  X,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  KiotWorkspaceLayout,
  type KiotColumnDef,
} from "@/components/admin/KiotWorkspaceLayout";
import { formatVnd } from "@/lib/format";

type EInvoiceRow = {
  id: string;
  orderId: string;
  orderCode: string;
  provider: string;
  status: string;
  invoiceNo: string | null;
  serial: string | null;
  lookupCode: string | null;
  lookupUrl: string | null;
  buyerName: string | null;
  buyerTaxCode: string | null;
  subtotalAmount: number;
  taxAmount: number;
  totalAmount: number;
  payloadXml?: string | null;
  issuedAt: string | null;
  createdAt: string;
};

type EligibleOrder = {
  id: string;
  orderCode: string;
  totalAmount: number;
  buyerName: string;
  buyerTaxCode: string | null;
  buyerAddress: string | null;
  buyerEmail: string | null;
};

export default function AdminEInvoicesPage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [records, setRecords] = useState<EInvoiceRow[]>([]);
  const [eligibleOrders, setEligibleOrders] = useState<EligibleOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [selectedRow, setSelectedRow] = useState<EInvoiceRow | null>(null);
  const [showXmlPreview, setShowXmlPreview] = useState(false);

  // Issue modal
  const [issueOpen, setIssueOpen] = useState(false);
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [provider, setProvider] = useState<
    "SANDBOX" | "MISA_MEINVOICE" | "VNPT_INVOICE" | "VIETTEL_SINVOICE"
  >("SANDBOX");
  const [buyerName, setBuyerName] = useState("Khách lẻ");
  const [buyerTaxCode, setBuyerTaxCode] = useState("");
  const [buyerAddress, setBuyerAddress] = useState("");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [issuing, setIssuing] = useState(false);

  const loadData = useCallback(async () => {
    const qs = statusFilter !== "ALL" ? `?status=${encodeURIComponent(statusFilter)}` : "";
    const res = await fetch(withBranchParam(`/api/admin/e-invoices${qs}`), {
      cache: "no-store",
    });
    if (!res.ok) throw new Error("Không thể tải danh sách hóa đơn điện tử");
    const data = (await res.json()) as {
      records: EInvoiceRow[];
      eligibleOrders: EligibleOrder[];
    };
    setRecords(data.records ?? []);
    setEligibleOrders(data.eligibleOrders ?? []);
  }, [statusFilter, withBranchParam]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setLoading(true);
      void loadData()
        .then(() => {
          if (active) setError(null);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : "Lỗi tải HĐĐT");
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    });
    return () => {
      active = false;
    };
  }, [effectiveBranchId, loadData]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return records;
    return records.filter(
      (r) =>
        r.orderCode.toLowerCase().includes(q) ||
        (r.invoiceNo ?? "").toLowerCase().includes(q) ||
        (r.lookupCode ?? "").toLowerCase().includes(q) ||
        (r.buyerName ?? "").toLowerCase().includes(q),
    );
  }, [records, search]);

  function toggleOrderSelection(orderId: string) {
    setSelectedOrderIds((prev) => {
      const next = prev.includes(orderId) ? prev.filter((id) => id !== orderId) : [...prev, orderId];
      if (next.length === 1) {
        const ord = eligibleOrders.find((o) => o.id === next[0]);
        if (ord) {
          setBuyerName(ord.buyerName);
          setBuyerTaxCode(ord.buyerTaxCode ?? "");
          setBuyerAddress(ord.buyerAddress ?? "");
          setBuyerEmail(ord.buyerEmail ?? "");
        }
      }
      return next;
    });
  }

  async function handleIssue(e: React.FormEvent) {
    e.preventDefault();
    if (selectedOrderIds.length === 0) {
      setError("Vui lòng chọn ít nhất 1 đơn hàng để phát hành HĐĐT.");
      return;
    }
    setIssuing(true);
    try {
      const res = await fetch(withBranchParam("/api/admin/e-invoices"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderIds: selectedOrderIds,
          provider,
          ...(selectedOrderIds.length === 1
            ? {
                buyerName: buyerName.trim() || "Khách lẻ",
                buyerTaxCode: buyerTaxCode.trim() || null,
                buyerAddress: buyerAddress.trim() || null,
                buyerEmail: buyerEmail.trim() || null,
              }
            : {}),
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Phát hành HĐĐT thất bại");
      }
      setIssueOpen(false);
      setSelectedOrderIds([]);
      setNotice(
        `Đã phát hành ${selectedOrderIds.length} hóa đơn điện tử thành công theo chuẩn NĐ 123 / TT 78.`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi phát hành HĐĐT");
    } finally {
      setIssuing(false);
    }
  }

  async function handleCancel(row: EInvoiceRow) {
    try {
      const res = await fetch(withBranchParam("/api/admin/e-invoices"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: row.id, reason: "Hủy / điều chỉnh theo yêu cầu khách hàng" }),
      });
      if (!res.ok) throw new Error("Không thể hủy HĐĐT");
      setNotice(`Đã hủy HĐĐT số ${row.invoiceNo ?? row.orderCode}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi hủy HĐĐT");
    }
  }

  const columns: KiotColumnDef<EInvoiceRow>[] = useMemo(
    () => [
      {
        key: "invoiceNo",
        label: "Số HĐĐT / Ký hiệu",
        hideable: false,
        render: (r) => (
          <div>
            <div className="font-mono font-bold text-[#0066cc]">
              {r.invoiceNo ? `${r.serial ?? ""} - ${r.invoiceNo}` : "Chờ cấp số"}
            </div>
            <div className="text-[11px] text-slate-500">HĐ gốc: {r.orderCode}</div>
          </div>
        ),
      },
      {
        key: "provider",
        label: "Nhà cung cấp",
        render: (r) => (
          <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
            {r.provider}
          </span>
        ),
      },
      {
        key: "buyerName",
        label: "Người mua / MST",
        render: (r) => (
          <div>
            <div className="font-semibold text-slate-900">{r.buyerName || "Khách lẻ"}</div>
            {r.buyerTaxCode && (
              <div className="text-[11px] text-slate-500">MST: {r.buyerTaxCode}</div>
            )}
          </div>
        ),
      },
      {
        key: "totalAmount",
        label: "Tổng thanh toán",
        align: "right",
        render: (r) => (
          <div>
            <div className="font-bold text-slate-900">{formatVnd(r.totalAmount)}</div>
            <div className="text-[10px] text-slate-500">VAT: {formatVnd(r.taxAmount)}</div>
          </div>
        ),
      },
      {
        key: "lookupCode",
        label: "Mã tra cứu",
        render: (r) => <span className="font-mono text-xs">{r.lookupCode ?? "—"}</span>,
      },
      {
        key: "status",
        label: "Trạng thái",
        render: (r) => (
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
              r.status === "ISSUED"
                ? "bg-emerald-100 text-emerald-800"
                : r.status === "CANCELLED"
                  ? "bg-rose-100 text-rose-700"
                  : "bg-amber-100 text-amber-800"
            }`}
          >
            {r.status === "ISSUED"
              ? "Đã phát hành"
              : r.status === "CANCELLED"
                ? "Đã hủy"
                : r.status}
          </span>
        ),
      },
    ],
    [],
  );

  return (
    <AppShell
      title="Hóa đơn điện tử (NĐ 123 / TT 78)"
      subtitle="Phát hành, tra cứu và quản lý hóa đơn điện tử kết nối MISA meInvoice, VNPT, Viettel sInvoice hoặc Sandbox."
    >
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          { step: "Bước 1", title: "Kết nối NCC & MST", hint: provider, active: true },
          {
            step: "Bước 2",
            title: "Chọn đơn phát hành",
            hint: `${eligibleOrders.length} đơn sẵn sàng`,
            active: eligibleOrders.length > 0,
          },
          {
            step: "Bước 3",
            title: "Phát hành ký số",
            hint: `${records.filter((r) => r.status === "ISSUED").length} đã cấp mã`,
            active: records.some((r) => r.status === "ISSUED"),
          },
          {
            step: "Bước 4",
            title: "Tra cứu XML / Hủy",
            hint: "Chuẩn NĐ 123 / TT 78",
            active: Boolean(selectedRow),
          },
        ].map((item) => (
          <div
            key={item.step}
            className={`rounded-xl border px-3 py-2 text-xs ${
              item.active ? "border-blue-200 bg-blue-50/70" : "border-slate-200 bg-white"
            }`}
          >
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#0066cc]">
              {item.step}
            </div>
            <div className="font-bold text-slate-900">{item.title}</div>
            <div className="text-[11px] text-slate-500">{item.hint}</div>
          </div>
        ))}
      </div>
      <KiotWorkspaceLayout<EInvoiceRow>
        storageKey="admin_einvoices"
        kpiStrip={
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs font-semibold text-slate-500">Tổng HĐĐT đã phát hành</div>
              <div className="mt-1 text-xl font-black text-emerald-700">
                {records.filter((r) => r.status === "ISSUED").length}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs font-semibold text-slate-500">Hóa đơn chưa xuất HĐĐT</div>
              <div className="mt-1 text-xl font-black text-amber-600">{eligibleOrders.length}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs font-semibold text-slate-500">Tổng giá trị đã xuất</div>
              <div className="mt-1 text-xl font-black text-[#0066cc]">
                {formatVnd(
                  records
                    .filter((r) => r.status === "ISSUED")
                    .reduce((s, r) => s + r.totalAmount, 0),
                )}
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
          <div className="space-y-3">
            <label className="block text-xs font-bold text-slate-700">Trạng thái phát hành</label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
            >
              <option value="ALL">Tất cả</option>
              <option value="ISSUED">Đã phát hành</option>
              <option value="CANCELLED">Đã hủy</option>
              <option value="ERROR">Lỗi</option>
            </select>
          </div>
        }
        activeFilterCount={statusFilter !== "ALL" ? 1 : 0}
        onResetFilters={() => {
          setStatusFilter("ALL");
          setSearch("");
        }}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Tìm số HĐĐT, mã tra cứu, MST, tên người mua..."
        onRefresh={() => {
          setRefreshing(true);
          void loadData().finally(() => setRefreshing(false));
        }}
        refreshing={refreshing}
        onCreate={() => {
          setSelectedOrderIds([]);
          setIssueOpen(true);
        }}
        createLabel="Phát hành HĐĐT"
        columns={columns}
        rows={filtered}
        rowKey={(r) => r.id}
        loading={loading}
        onRowClick={(r) => {
          setSelectedRow(r);
          setShowXmlPreview(false);
        }}
        renderActions={(r) =>
          r.status === "ISSUED" ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void handleCancel(r);
              }}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold text-rose-600 hover:bg-rose-50"
            >
              <Ban size={12} /> Hủy HĐ
            </button>
          ) : null
        }
        detailItem={selectedRow}
        onCloseDetail={() => setSelectedRow(null)}
        detailTitle={selectedRow ? `HĐĐT ${selectedRow.invoiceNo ?? selectedRow.orderCode}` : ""}
        detailSubtitle={selectedRow ? `${selectedRow.provider} · ${selectedRow.status}` : ""}
        renderDetail={(item) => (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5">
              <div>
                <span className="text-slate-500">Ký hiệu / Số:</span>{" "}
                <b>
                  {item.serial} / {item.invoiceNo}
                </b>
              </div>
              <div>
                <span className="text-slate-500">Mã tra cứu:</span>{" "}
                <b className="font-mono">{item.lookupCode}</b>
              </div>
              {item.lookupUrl && (
                <div className="break-all text-[#0066cc]">{item.lookupUrl}</div>
              )}
              <div>
                <span className="text-slate-500">Người mua:</span> <b>{item.buyerName}</b>
              </div>
              <div>
                <span className="text-slate-500">Tiền hàng / VAT / Tổng:</span>{" "}
                <b>
                  {formatVnd(item.subtotalAmount)} + {formatVnd(item.taxAmount)} ={" "}
                  {formatVnd(item.totalAmount)}
                </b>
              </div>
            </div>

            {item.payloadXml && (
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setShowXmlPreview((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 font-bold text-[#0066cc] hover:underline"
                  >
                    <FileCode2 size={14} />
                    {showXmlPreview ? "Ẩn XML NĐ 123" : "Xem XML chuẩn NĐ 123"}
                  </button>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(item.payloadXml ?? "");
                        setNotice("Đã sao chép XML hóa đơn điện tử.");
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Copy size={12} /> Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const blob = new Blob([item.payloadXml ?? ""], {
                          type: "application/xml;charset=utf-8",
                        });
                        const url = URL.createObjectURL(blob);
                        const link = document.createElement("a");
                        link.href = url;
                        link.download = `${item.invoiceNo ?? item.orderCode}.xml`;
                        link.click();
                        URL.revokeObjectURL(url);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Download size={12} /> Tải .xml
                    </button>
                  </div>
                </div>
                {showXmlPreview && (
                  <pre className="mt-2 max-h-60 overflow-auto rounded-lg bg-slate-900 p-2.5 font-mono text-[10px] leading-relaxed text-emerald-300">
                    {item.payloadXml}
                  </pre>
                )}
              </div>
            )}
          </div>
        )}
      />

      {issueOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-xl rounded-2xl bg-white p-5 shadow-2xl text-xs">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="flex items-center gap-2 text-sm font-black text-slate-900">
                <FileCheck2 size={17} className="text-[#0066cc]" /> Phát hành hóa đơn điện tử hàng loạt
              </h3>
              <button type="button" onClick={() => setIssueOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={(e) => void handleIssue(e)} className="mt-3 space-y-3">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="font-bold text-slate-700">
                    Chọn đơn đã thanh toán ({selectedOrderIds.length}/{eligibleOrders.length})
                  </label>
                  {eligibleOrders.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedOrderIds(
                          selectedOrderIds.length === eligibleOrders.length
                            ? []
                            : eligibleOrders.map((o) => o.id),
                        )
                      }
                      className="font-bold text-[#0066cc] hover:underline"
                    >
                      {selectedOrderIds.length === eligibleOrders.length
                        ? "Bỏ chọn tất cả"
                        : "Chọn tất cả"}
                    </button>
                  )}
                </div>
                <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-2">
                  {eligibleOrders.length === 0 ? (
                    <div className="py-4 text-center text-slate-400">
                      Không còn đơn đã thanh toán nào chờ phát hành HĐĐT.
                    </div>
                  ) : (
                    eligibleOrders.map((o) => {
                      const checked = selectedOrderIds.includes(o.id);
                      return (
                        <label
                          key={o.id}
                          className={`flex cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 transition ${
                            checked ? "bg-blue-50 text-[#0066cc]" : "bg-white text-slate-700 hover:bg-slate-100"
                          }`}
                        >
                          <span className="flex items-center gap-2 font-semibold">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleOrderSelection(o.id)}
                            />
                            <span className="font-mono">{o.orderCode}</span>
                            <span className="text-slate-500">· {o.buyerName}</span>
                          </span>
                          <span className="font-bold tabular-nums">{formatVnd(o.totalAmount)}</span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Nhà cung cấp HĐĐT</label>
                <select
                  value={provider}
                  onChange={(e) =>
                    setProvider(
                      e.target.value as
                        | "SANDBOX"
                        | "MISA_MEINVOICE"
                        | "VNPT_INVOICE"
                        | "VIETTEL_SINVOICE",
                    )
                  }
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm"
                >
                  <option value="SANDBOX">Sandbox Mô phỏng NĐ 123</option>
                  <option value="MISA_MEINVOICE">MISA meInvoice</option>
                  <option value="VNPT_INVOICE">VNPT Invoice</option>
                  <option value="VIETTEL_SINVOICE">Viettel sInvoice</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Tên người mua / Công ty</label>
                  <input
                    value={buyerName}
                    onChange={(e) => setBuyerName(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Mã số thuế (MST)</label>
                  <input
                    value={buyerTaxCode}
                    onChange={(e) => setBuyerTaxCode(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Địa chỉ người mua</label>
                <input
                  value={buyerAddress}
                  onChange={(e) => setBuyerAddress(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIssueOpen(false)}
                  className="h-9 rounded-xl border border-slate-200 px-4 font-bold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={issuing}
                  className="h-9 rounded-xl bg-[#0066cc] px-4 font-bold text-white"
                >
                  {issuing ? "Đang phát hành..." : "Phát hành HĐĐT"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
