"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  Calculator,
  CheckCircle2,
  ExternalLink,
  FileDigit,
  Loader2,
  PercentCircle,
  Printer,
  ReceiptText,
  Wallet,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import {
  KiotWorkspaceLayout,
  type KiotColumnDef,
} from "@/components/admin/KiotWorkspaceLayout";
import { PrintBill, type BillItem } from "@/components/PrintBill";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type InvoiceStatus = "Đã thanh toán" | "Trả một phần" | "Chưa thanh toán" | "Đã hủy";

type InvoicePayment = {
  id: string;
  provider: string;
  status: string;
  amount: number;
  createdAt: string;
};

type InvoiceItem = {
  id: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  status: string;
  note: string | null;
};

type Invoice = {
  id: string;
  code: string;
  customer: string;
  customerPhone?: string | null;
  tableName?: string | null;
  branchName?: string;
  channel: string;
  total: number;
  net: number;
  tax: number;
  debtAmount: number;
  paidAmount: number;
  status: InvoiceStatus;
  orderStatus?: string;
  paymentStatus?: string;
  paymentMethod?: string | null;
  version?: number;
  pricing?: Record<string, unknown> | null;
  createdDate: string;
  createdAt?: string;
  isPosted?: boolean;
  payments: InvoicePayment[];
  items: InvoiceItem[];
};

type TaxProfile = {
  code: string;
  name: string;
  rate: number;
  applied: number;
  revenue: number;
};

type LedgerEntry = {
  id: string;
  doc: string;
  debit: string;
  credit: string;
  amount: number;
  note: string;
  orderId?: string | null;
};

const PAGE_SIZE = 50;

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: "Tiền mặt",
  TRANSFER: "Chuyển khoản",
  VIETQR: "VietQR",
  CARD: "Thẻ",
  MOMO: "MoMo",
  VNPAY: "VNPay",
  APPLE_PAY: "Apple Pay",
  DEBT: "Ghi nợ",
  OTHER: "Khác",
};

function normalizeStatus(status?: string, paymentStatus?: string): InvoiceStatus {
  if (status === "Đã hủy" || status === "CANCELLED") return "Đã hủy";
  if (status === "Đã thanh toán" || paymentStatus === "PAID") return "Đã thanh toán";
  if (status === "Trả một phần" || paymentStatus === "PARTIAL") return "Trả một phần";
  return "Chưa thanh toán";
}

function normalizeChannel(channel?: string): string {
  if (channel === "DINE_IN") return "Tại quán";
  if (channel === "TAKE_AWAY") return "Mang đi";
  if (channel === "DELIVERY") return "Giao hàng";
  return channel || "Tại quán";
}

function formatPaymentMethod(method?: string | null): string {
  if (!method) return "—";
  return PAYMENT_METHOD_LABELS[method] ?? method;
}

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền truy cập hoặc thao tác hóa đơn.";
  return `${fallback} (HTTP ${res.status})`;
}

export default function InvoicesPage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [tab, setTab] = useState<"transactions" | "tax" | "ledger">("transactions");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"Tất cả" | InvoiceStatus>("Tất cả");
  const [methodFilter, setMethodFilter] = useState("ALL");
  const [channelFilter, setChannelFilter] = useState("ALL");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [pageState, setPageState] = useState<{ scope: string; page: number }>({
    scope: "",
    page: 1,
  });
  const [total, setTotal] = useState(0);

  const pageScope = `${effectiveBranchId ?? ""}|${statusFilter}|${methodFilter}|${fromDate}|${toDate}|${search.trim()}`;
  const page = pageState.scope === pageScope ? pageState.page : 1;
  const setPage = useCallback(
    (updater: number | ((prev: number) => number)) => {
      setPageState((prev) => {
        const current = prev.scope === pageScope ? prev.page : 1;
        const next = typeof updater === "function" ? updater(current) : updater;
        return { scope: pageScope, page: next };
      });
    },
    [pageScope],
  );

  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [taxProfiles, setTaxProfiles] = useState<TaxProfile[]>([]);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("Sẵn sàng đối soát giao dịch");
  const [busyId, setBusyId] = useState<string | null>(null);

  const [printingInvoice, setPrintingInvoice] = useState<Invoice | null>(null);
  const [cancellingInvoice, setCancellingInvoice] = useState<Invoice | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [restoreStockOnCancel, setRestoreStockOnCancel] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const fetchData = useCallback(
    async (targetPage: number, signal?: AbortSignal) => {
      const params = new URLSearchParams({
        page: String(targetPage),
        pageSize: String(PAGE_SIZE),
      });
      if (statusFilter !== "Tất cả") params.set("paymentStatus", statusFilter);
      if (methodFilter !== "ALL") params.set("paymentMethod", methodFilter);
      if (fromDate) params.set("from", fromDate);
      if (toDate) params.set("to", toDate);
      if (search.trim()) params.set("q", search.trim());

      const url = withBranchParam(`/api/admin/invoices?${params.toString()}`);
      const res = await fetch(url, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải danh sách hóa đơn"));
      }
      const data = (await res.json()) as {
        invoices?: Array<Partial<Invoice>>;
        total?: number;
        taxProfiles?: Array<Partial<TaxProfile>>;
        ledger?: Array<Partial<LedgerEntry>>;
      };

      const nextInvoices: Invoice[] = (Array.isArray(data.invoices) ? data.invoices : []).map((inv) => ({
        id: String(inv.id ?? ""),
        code: String(inv.code ?? ""),
        customer: String(inv.customer ?? "Khách lẻ"),
        customerPhone: inv.customerPhone ?? null,
        tableName: inv.tableName ?? null,
        branchName: inv.branchName,
        channel: normalizeChannel(inv.channel),
        total: toNumber(inv.total, 0),
        net: toNumber(inv.net, 0),
        tax: toNumber(inv.tax, 0),
        debtAmount: toNumber(inv.debtAmount, 0),
        paidAmount: toNumber(inv.paidAmount, 0),
        status: normalizeStatus(inv.status, inv.paymentStatus),
        orderStatus: inv.orderStatus,
        paymentStatus: inv.paymentStatus,
        paymentMethod: inv.paymentMethod ?? null,
        version: typeof inv.version === "number" ? inv.version : undefined,
        pricing:
          inv.pricing && typeof inv.pricing === "object" && !Array.isArray(inv.pricing)
            ? (inv.pricing as Record<string, unknown>)
            : null,
        createdDate: String(inv.createdDate ?? "").slice(0, 10),
        createdAt: inv.createdAt,
        isPosted: Boolean(inv.isPosted),
        payments: Array.isArray(inv.payments) ? inv.payments : [],
        items: Array.isArray(inv.items) ? inv.items : [],
      }));

      const nextTaxProfiles: TaxProfile[] = (Array.isArray(data.taxProfiles) ? data.taxProfiles : []).map((tp) => ({
        code: String(tp.code ?? ""),
        name: String(tp.name ?? ""),
        rate: toNumber(tp.rate, 0),
        applied: toNumber(tp.applied, 0),
        revenue: toNumber(tp.revenue, 0),
      }));

      const nextLedger: LedgerEntry[] = (Array.isArray(data.ledger) ? data.ledger : []).map((entry) => ({
        id: String(entry.id ?? ""),
        doc: String(entry.doc ?? ""),
        debit: String(entry.debit ?? ""),
        credit: String(entry.credit ?? ""),
        amount: toNumber(entry.amount, 0),
        note: String(entry.note ?? ""),
        orderId: entry.orderId ?? null,
      }));

      const nextTotal = typeof data.total === "number" ? data.total : nextInvoices.length;
      return { nextInvoices, nextTaxProfiles, nextLedger, nextTotal };
    },
    [fromDate, methodFilter, search, statusFilter, toDate, withBranchParam],
  );

  const reload = useCallback(async () => {
    const { nextInvoices, nextTaxProfiles, nextLedger, nextTotal } = await fetchData(page);
    setInvoices(nextInvoices);
    setTaxProfiles(nextTaxProfiles);
    setLedger(nextLedger);
    setTotal(nextTotal);
    setError(null);
  }, [fetchData, page]);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function init() {
      try {
        const { nextInvoices, nextTaxProfiles, nextLedger, nextTotal } = await fetchData(
          page,
          controller.signal,
        );
        if (!alive) return;
        setInvoices(nextInvoices);
        setTaxProfiles(nextTaxProfiles);
        setLedger(nextLedger);
        setTotal(nextTotal);
        setError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Không thể tải dữ liệu hóa đơn.");
      } finally {
        if (alive) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }

    void init();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [effectiveBranchId, fetchData, page]);

  useEffect(() => {
    if (!cancellingInvoice) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !cancelling) {
        setCancellingInvoice(null);
        setCancelError(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cancellingInvoice, cancelling]);

  const postedOrderIds = useMemo(() => {
    const set = new Set<string>();
    for (const entry of ledger) {
      if (entry.orderId) set.add(entry.orderId);
      if (entry.doc) set.add(entry.doc);
    }
    return set;
  }, [ledger]);

  const taxSummary = useMemo(
    () =>
      invoices
        .filter((item) => item.status !== "Đã hủy")
        .reduce((sum, item) => sum + item.tax, 0),
    [invoices],
  );

  const receivable = useMemo(
    () =>
      invoices
        .filter((item) => item.status === "Chưa thanh toán" || item.status === "Trả một phần")
        .reduce(
          (sum, item) =>
            sum + (item.debtAmount > 0 ? item.debtAmount : Math.max(0, item.total - item.paidAmount)),
          0,
        ),
    [invoices],
  );

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  function isLedgerPosted(invoice: Invoice): boolean {
    return Boolean(
      invoice.isPosted || postedOrderIds.has(invoice.id) || postedOrderIds.has(invoice.code),
    );
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await reload();
      setNotice("Đã đồng bộ hóa đơn, thuế và sổ kế toán");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể làm mới dữ liệu.");
    } finally {
      setRefreshing(false);
    }
  }

  async function runInvoiceAction(invoice: Invoice, action: "mark_paid" | "post_ledger") {
    if (busyId) return;
    setBusyId(invoice.id);
    setError(null);
    try {
      const url = withBranchParam("/api/admin/invoices");
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: invoice.id, action }),
      });
      if (!res.ok) {
        setError(await extractError(res, "Thao tác hóa đơn thất bại"));
        return;
      }
      await reload();
      setNotice(
        action === "mark_paid"
          ? `Đã xác nhận thu đủ tiền cho hóa đơn ${invoice.code}`
          : `Đã ghi nhận bút toán kế toán cho hóa đơn ${invoice.code}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setBusyId(null);
    }
  }

  function openCancelDialog(invoice: Invoice) {
    setCancellingInvoice(invoice);
    setCancelReason("");
    setRestoreStockOnCancel(invoice.status === "Chưa thanh toán");
    setCancelError(null);
  }

  async function confirmCancelInvoice() {
    if (!cancellingInvoice || cancelling) return;
    const isPaidOrPartial =
      cancellingInvoice.status === "Đã thanh toán" || cancellingInvoice.status === "Trả một phần";
    const trimmedReason = cancelReason.trim();
    if (isPaidOrPartial && trimmedReason.length < 3) {
      setCancelError("Vui lòng nhập lý do hoàn tiền/hủy hóa đơn (tối thiểu 3 ký tự).");
      return;
    }

    setCancelling(true);
    setCancelError(null);
    try {
      const url = withBranchParam("/api/admin/invoices");
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: cancellingInvoice.id,
          action: "cancel",
          reason: trimmedReason || "Hủy hóa đơn từ trang Quản trị",
          restoreInventory: restoreStockOnCancel,
        }),
      });
      if (!res.ok) {
        setCancelError(await extractError(res, "Không thể hủy hóa đơn"));
        return;
      }
      const code = cancellingInvoice.code;
      await reload();
      setCancellingInvoice(null);
      setNotice(
        isPaidOrPartial
          ? `Đã hủy & hoàn tiền hóa đơn ${code} (đã ghi phiếu đảo sổ quỹ & bút toán kế toán)`
          : `Đã hủy hóa đơn ${code}`,
      );
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setCancelling(false);
    }
  }

  function exportInvoicesCsv() {
    const headers = [
      "Mã hóa đơn",
      "Ngày bán",
      "Khách hàng",
      "Kênh bán",
      "Phương thức",
      "Doanh thu thuần",
      "Thuế",
      "Tổng tiền",
      "Đã thu",
      "Còn nợ",
      "Trạng thái",
    ];
    const rows = invoices.map((inv) => [
      inv.code,
      inv.createdDate,
      inv.customer,
      inv.channel,
      formatPaymentMethod(inv.paymentMethod),
      inv.net,
      inv.tax,
      inv.total,
      inv.paidAmount,
      inv.debtAmount,
      inv.status,
    ]);
    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `hoa-don-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${invoices.length} hóa đơn ra tệp CSV`);
  }

  const printBillProps = useMemo(() => {
    if (!printingInvoice) return null;
    const activeItems: BillItem[] = printingInvoice.items
      .filter((i) => i.status !== "CANCELLED")
      .map((i) => ({
        name: i.name,
        quantity: i.quantity,
        price: i.unitPrice,
        note: i.note,
      }));
    const pr = printingInvoice.pricing ?? {};
    return {
      orderId: printingInvoice.id,
      tableName: printingInvoice.tableName || printingInvoice.channel,
      items: activeItems,
      totalAmount: printingInvoice.total,
      subtotal: pr["subtotal"] !== undefined ? toNumber(pr["subtotal"], undefined as unknown as number) : undefined,
      promotionDiscount: toNumber(pr["promotionDiscount"], 0),
      discount: toNumber(pr["orderDiscountAmount"], 0),
      serviceCharge: toNumber(pr["serviceChargeAmount"], 0),
      surcharge: toNumber(pr["surcharge"], 0),
      tax: printingInvoice.tax,
      taxInclusive: Boolean(pr["taxInclusive"]),
      paidAmount: printingInvoice.paidAmount > 0 ? printingInvoice.paidAmount : undefined,
      paymentStatus: printingInvoice.paymentStatus,
      createdAt: printingInvoice.createdAt ?? printingInvoice.createdDate,
      branchName: printingInvoice.branchName,
      customerName: printingInvoice.customer,
      orderVersion: printingInvoice.version,
      printType: "REPRINT" as const,
      enableAuditLog: true,
    };
  }, [printingInvoice]);

  const displayedInvoices = useMemo(() => {
    if (channelFilter === "ALL") return invoices;
    return invoices.filter((inv) => inv.channel === channelFilter);
  }, [channelFilter, invoices]);

  const activeFilterCount =
    (statusFilter !== "Tất cả" ? 1 : 0) +
    (methodFilter !== "ALL" ? 1 : 0) +
    (channelFilter !== "ALL" ? 1 : 0) +
    (fromDate ? 1 : 0) +
    (toDate ? 1 : 0);

  const columns: KiotColumnDef<Invoice>[] = useMemo(
    () => [
      {
        key: "code",
        label: "Mã HĐ",
        hideable: false,
        render: (item) => (
          <div>
            <div className="font-mono text-xs font-bold text-[#0066cc]">{item.code}</div>
            {item.tableName && (
              <div className="text-[11px] font-medium text-slate-500">{item.tableName}</div>
            )}
          </div>
        ),
      },
      {
        key: "createdDate",
        label: "Thời gian",
        render: (item) => <span className="text-slate-700">{item.createdDate || "—"}</span>,
      },
      {
        key: "customer",
        label: "Khách hàng",
        render: (item) => (
          <div>
            <div className="font-bold text-slate-900">{item.customer}</div>
            {item.customerPhone && (
              <div className="text-[11px] font-medium text-slate-500">{item.customerPhone}</div>
            )}
          </div>
        ),
      },
      {
        key: "channel",
        label: "Kênh & TT",
        render: (item) => (
          <div>
            <div className="font-semibold text-slate-800">{item.channel}</div>
            <div className="text-[11px] text-slate-500">
              {formatPaymentMethod(item.paymentMethod)}
            </div>
          </div>
        ),
      },
      {
        key: "total",
        label: "Tổng cộng",
        align: "right",
        render: (item) => (
          <div>
            <div className="font-bold tabular-nums text-slate-900">{formatVnd(item.total)}</div>
            {item.status === "Trả một phần" && item.debtAmount > 0 && (
              <div className="text-[11px] font-bold text-amber-700">
                Nợ {formatVnd(item.debtAmount)}
              </div>
            )}
          </div>
        ),
      },
      {
        key: "tax",
        label: "Thuế VAT",
        align: "right",
        render: (item) => (
          <span className="font-semibold tabular-nums text-[#0066cc]">{formatVnd(item.tax)}</span>
        ),
      },
      {
        key: "status",
        label: "Trạng thái",
        render: (item) => {
          const paid = item.status === "Đã thanh toán";
          const partial = item.status === "Trả một phần";
          return (
            <span
              className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-bold ${
                paid
                  ? "bg-emerald-100 text-emerald-800"
                  : partial
                    ? "bg-orange-100 text-orange-800"
                    : item.status === "Chưa thanh toán"
                      ? "bg-amber-100 text-amber-800"
                      : "bg-rose-100 text-rose-800"
              }`}
            >
              {item.status}
            </span>
          );
        },
      },
    ],
    [],
  );

  return (
    <AppShell
      title="Hóa đơn & Thuế kế toán"
      subtitle="Kiểm soát vòng đời hóa đơn: phát sinh - thu nợ một phần - hoàn tiền - in lại - hạch toán."
    >
      <div className="space-y-3">
        {error && tab !== "transactions" && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800"
          >
            <div className="flex items-center gap-2">
              <AlertCircle size={16} className="shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              className="rounded-md bg-rose-700 px-3 py-1 text-xs font-bold text-white hover:bg-rose-800"
            >
              Thử lại
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xs">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Phân mục hóa đơn">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "transactions"}
              onClick={() => setTab("transactions")}
              className={`h-8 rounded-lg px-3 text-xs font-bold transition-colors ${
                tab === "transactions"
                  ? "bg-[#0066cc] text-white"
                  : "text-slate-700 hover:bg-slate-100"
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                <ReceiptText size={14} /> Giao dịch hóa đơn
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "tax"}
              onClick={() => setTab("tax")}
              className={`h-8 rounded-lg px-3 text-xs font-bold transition-colors ${
                tab === "tax" ? "bg-[#0066cc] text-white" : "text-slate-700 hover:bg-slate-100"
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                <PercentCircle size={14} /> Biểu thuế ({taxProfiles.length})
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "ledger"}
              onClick={() => setTab("ledger")}
              className={`h-8 rounded-lg px-3 text-xs font-bold transition-colors ${
                tab === "ledger" ? "bg-[#0066cc] text-white" : "text-slate-700 hover:bg-slate-100"
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                <FileDigit size={14} /> Sổ kế toán ({ledger.length})
              </span>
            </button>
          </div>
        </div>

        {tab === "transactions" && (
          <KiotWorkspaceLayout<Invoice>
            storageKey="admin_invoices"
            defaultDensity="compact"
            summaryStrip={
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                  <span>
                    <span className="text-slate-500">Tổng giao dịch:</span>{" "}
                    <strong className="text-slate-900">{total.toLocaleString("vi-VN")}</strong>
                  </span>
                  <span>
                    <span className="text-slate-500">Thuế đầu ra:</span>{" "}
                    <strong className="text-[#0066cc]">{formatVnd(taxSummary)}</strong>
                  </span>
                  <span>
                    <span className="text-slate-500">Công nợ phải thu:</span>{" "}
                    <strong className="text-amber-700">{formatVnd(receivable)}</strong>
                  </span>
                </div>
                <span className="text-[11px] font-semibold text-[#0066cc]">{notice}</span>
              </div>
            }
            alerts={
              error ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800"
                >
                  <div className="flex items-center gap-2">
                    <AlertCircle size={16} className="shrink-0" />
                    <span>{error}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRefresh()}
                    className="rounded-md bg-rose-700 px-3 py-1 text-xs font-bold text-white hover:bg-rose-800"
                  >
                    Thử lại
                  </button>
                </div>
              ) : null
            }
            filters={
              <div className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Trạng thái</label>
                  <select
                    value={statusFilter}
                    aria-label="Lọc trạng thái hóa đơn"
                    onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800"
                  >
                    {(["Tất cả", "Đã thanh toán", "Trả một phần", "Chưa thanh toán", "Đã hủy"] as const).map(
                      (item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ),
                    )}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Phương thức TT</label>
                  <select
                    value={methodFilter}
                    aria-label="Lọc phương thức thanh toán"
                    onChange={(event) => setMethodFilter(event.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800"
                  >
                    <option value="ALL">Mọi phương thức</option>
                    {Object.entries(PAYMENT_METHOD_LABELS).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Kênh bán</label>
                  <select
                    value={channelFilter}
                    onChange={(e) => setChannelFilter(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800"
                  >
                    <option value="ALL">Tất cả kênh</option>
                    <option value="Tại quán">Tại quán</option>
                    <option value="Mang đi">Mang đi</option>
                    <option value="Giao hàng">Giao hàng</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Khoảng ngày</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="date"
                      aria-label="Từ ngày"
                      value={fromDate}
                      onChange={(e) => setFromDate(e.target.value)}
                      className="h-8 w-full rounded-lg border border-slate-200 px-1.5 text-[11px]"
                    />
                    <input
                      type="date"
                      aria-label="Đến ngày"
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
              setPage(1);
            }}
            activeFilterCount={activeFilterCount}
            onResetFilters={() => {
              setStatusFilter("Tất cả");
              setMethodFilter("ALL");
              setChannelFilter("ALL");
              setFromDate("");
              setToDate("");
              setSearch("");
              setPage(1);
            }}
            searchValue={search}
            onSearchChange={(val) => {
              setSearch(val);
              setPage(1);
            }}
            searchPlaceholder="Tìm mã HĐ (HD-...), bàn, tên hoặc SĐT khách..."
            advancedSearch={
              <div className="text-xs text-slate-500">
                Nhập mã hóa đơn <code>HD-...</code>, số điện thoại khách hoặc lọc kết hợp theo kênh bán &amp; phương thức ở thanh bên trái.
              </div>
            }
            onRefresh={() => void handleRefresh()}
            refreshing={refreshing}
            onExportCsv={exportInvoicesCsv}
            columns={columns}
            rows={displayedInvoices}
            rowKey={(inv) => inv.id}
            loading={loading}
            emptyMessage="Chưa có hóa đơn phù hợp bộ lọc."
            onRowClick={(inv) => setSelectedInvoice(inv)}
            renderActions={(item) => {
              const cancelled = item.status === "Đã hủy";
              const paid = item.status === "Đã thanh toán";
              const partial = item.status === "Trả một phần";
              const posted = isLedgerPosted(item);
              const rowBusy = busyId === item.id;
              return (
                <div
                  className="flex items-center justify-end gap-1"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => setPrintingInvoice(item)}
                    title="In lại hóa đơn"
                    className="inline-flex h-7 items-center gap-1 rounded border border-slate-200 bg-white px-2 text-[11px] font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                  >
                    <Printer size={12} /> In
                  </button>
                  {!cancelled && !paid && (
                    <button
                      type="button"
                      disabled={rowBusy}
                      onClick={() => void runInvoiceAction(item, "mark_paid")}
                      className="inline-flex h-7 items-center gap-1 rounded bg-emerald-100 px-2 text-[11px] font-bold text-emerald-800 hover:bg-emerald-200 disabled:opacity-50"
                    >
                      <Wallet size={12} /> {partial ? "Thu nợ" : "Thu"}
                    </button>
                  )}
                  {!cancelled && !posted && (
                    <button
                      type="button"
                      disabled={rowBusy}
                      onClick={() => void runInvoiceAction(item, "post_ledger")}
                      title="Ghi nhận bút toán kế toán"
                      className="inline-flex h-7 items-center gap-1 rounded bg-blue-100 px-2 text-[11px] font-bold text-[#0066cc] hover:bg-blue-200 disabled:opacity-50"
                    >
                      <Calculator size={12} />
                    </button>
                  )}
                  {!cancelled && (
                    <button
                      type="button"
                      disabled={rowBusy}
                      onClick={() => openCancelDialog(item)}
                      className="inline-flex h-7 items-center rounded bg-rose-100 px-2 text-[11px] font-bold text-rose-800 hover:bg-rose-200 disabled:opacity-50"
                    >
                      {paid || partial ? "Hoàn" : "Hủy"}
                    </button>
                  )}
                </div>
              );
            }}
            pagination={{
              page,
              totalPages,
              total,
              onPageChange: (next) => {
                setRefreshing(true);
                setPage(next);
              },
            }}
            detailItem={selectedInvoice}
            onCloseDetail={() => setSelectedInvoice(null)}
            detailTitle={selectedInvoice ? `Hóa đơn ${selectedInvoice.code}` : ""}
            detailSubtitle={
              selectedInvoice
                ? `${selectedInvoice.channel} · ${selectedInvoice.tableName || "Khách lẻ"} · ${selectedInvoice.createdDate}`
                : ""
            }
            renderDetail={(inv) => (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div>
                    <div className="text-slate-500">Khách hàng</div>
                    <div className="font-bold text-slate-900">
                      {inv.customer}
                      {inv.customerPhone ? ` · ${inv.customerPhone}` : ""}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Thanh toán</div>
                    <div className="font-bold text-slate-900">
                      {formatPaymentMethod(inv.paymentMethod)} ({inv.status})
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Đã thu / Còn nợ</div>
                    <div className="font-bold text-emerald-700">
                      {formatVnd(inv.paidAmount)} /{" "}
                      <span className={inv.debtAmount > 0 ? "text-amber-700" : "text-slate-500"}>
                        {formatVnd(inv.debtAmount)}
                      </span>
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Thuế VAT / Tổng HĐ</div>
                    <div className="font-black text-[#0066cc]">
                      {formatVnd(inv.tax)} · {formatVnd(inv.total)}
                    </div>
                  </div>
                </div>

                <div>
                  <h4 className="mb-2 font-bold text-slate-800">
                    Chi tiết món ({inv.items.length})
                  </h4>
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {inv.items.map((it) => (
                      <div key={it.id} className="flex items-center justify-between px-3 py-2">
                        <div>
                          <div className="font-semibold text-slate-900">
                            {it.quantity} × {it.name}
                          </div>
                          {it.note && <div className="text-[11px] text-amber-700">{it.note}</div>}
                        </div>
                        <div className="font-bold tabular-nums text-slate-800">
                          {formatVnd(it.lineTotal)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {inv.payments.length > 0 && (
                  <div>
                    <h4 className="mb-1.5 font-bold text-slate-800">Lịch sử thanh toán</h4>
                    <div className="space-y-1">
                      {inv.payments.map((p) => (
                        <div
                          key={p.id}
                          className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-1.5"
                        >
                          <span className="font-semibold text-slate-700">
                            {formatPaymentMethod(p.provider)} ({p.status})
                          </span>
                          <span className="font-bold text-emerald-700">{formatVnd(p.amount)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Mã HĐ</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Ngày bán</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Khách hàng</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Kênh &amp; TT</th>
                    <th className="whitespace-nowrap px-4 py-3 text-right font-black">Giá trị</th>
                    <th className="whitespace-nowrap px-4 py-3 text-right font-black">Thuế</th>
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
                          Đang tải danh sách hóa đơn...
                        </span>
                      </td>
                    </tr>
                  ) : invoices.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-12 text-center text-sm font-semibold text-slate-600">
                        Chưa có hóa đơn phù hợp bộ lọc.
                      </td>
                    </tr>
                  ) : (
                    invoices.map((item) => {
                      const cancelled = item.status === "Đã hủy";
                      const paid = item.status === "Đã thanh toán";
                      const partial = item.status === "Trả một phần";
                      const posted = isLedgerPosted(item);
                      const rowBusy = busyId === item.id;

                      return (
                        <tr key={item.id} className="hover:bg-blue-50/40">
                          <td className="whitespace-nowrap px-4 py-3.5 font-mono text-xs font-bold text-slate-800">
                            {item.code}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-slate-700">
                            {item.createdDate || "—"}
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="font-bold text-slate-900">{item.customer}</div>
                            {item.customerPhone && (
                              <div className="text-xs font-medium text-slate-500">{item.customerPhone}</div>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-slate-700">
                            <div className="font-semibold">{item.channel}</div>
                            <div className="text-xs font-medium text-slate-500">
                              {formatPaymentMethod(item.paymentMethod)}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums text-slate-900">
                            {formatVnd(item.total)}
                            {partial && item.debtAmount > 0 && (
                              <div className="text-xs font-bold text-amber-700">
                                Còn nợ {formatVnd(item.debtAmount)}
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-right font-semibold tabular-nums text-[#0066cc]">
                            {formatVnd(item.tax)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5">
                            <span
                              className={`inline-flex rounded-md px-2.5 py-1 text-xs font-bold ${
                                paid
                                  ? "bg-emerald-100 text-emerald-800"
                                  : partial
                                    ? "bg-orange-100 text-orange-800"
                                    : item.status === "Chưa thanh toán"
                                      ? "bg-amber-100 text-amber-800"
                                      : "bg-rose-100 text-rose-800"
                              }`}
                            >
                              {item.status}
                            </span>
                            {partial && item.debtAmount > 0 && (
                              <div className="mt-0.5 text-[11px] font-bold text-orange-700">
                                Đã thu {formatVnd(item.paidAmount)}
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5">
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setPrintingInvoice(item)}
                                title="In lại hóa đơn"
                                className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                              >
                                <Printer size={13} />
                                In lại
                              </button>

                              {!cancelled && !paid && (
                                <button
                                  type="button"
                                  disabled={rowBusy}
                                  onClick={() => void runInvoiceAction(item, "mark_paid")}
                                  className="inline-flex h-8 items-center gap-1 rounded-md bg-emerald-100 px-2.5 text-xs font-bold text-emerald-800 hover:bg-emerald-200 disabled:opacity-50"
                                >
                                  <Wallet size={13} />
                                  {partial ? "Thu đủ nợ" : "Thu tiền"}
                                </button>
                              )}

                              {!cancelled &&
                                (posted ? (
                                  <span className="inline-flex h-8 items-center gap-1 rounded-md bg-slate-100 px-2.5 text-xs font-bold text-slate-600">
                                    <CheckCircle2 size={13} className="text-emerald-700" />
                                    Đã hạch toán
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={rowBusy}
                                    onClick={() => void runInvoiceAction(item, "post_ledger")}
                                    className="inline-flex h-8 items-center gap-1 rounded-md bg-blue-100 px-2.5 text-xs font-bold text-[#0066cc] hover:bg-blue-200 disabled:opacity-50"
                                  >
                                    <Calculator size={13} />
                                    Hạch toán
                                  </button>
                                ))}

                              {!cancelled && (
                                <button
                                  type="button"
                                  disabled={rowBusy}
                                  onClick={() => openCancelDialog(item)}
                                  className="inline-flex h-8 items-center gap-1 rounded-md bg-rose-100 px-2.5 text-xs font-bold text-rose-800 hover:bg-rose-200 disabled:opacity-50"
                                >
                                  {paid || partial ? "Hoàn / Hủy" : "Hủy"}
                                </button>
                              )}

                              {cancelled && (
                                <span className="inline-flex h-8 items-center text-xs font-semibold text-slate-500">
                                  Đã đóng
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs font-bold text-slate-700">
              <span>
                Trang {page} / {totalPages} · Tổng {total.toLocaleString("vi-VN")} hóa đơn
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1 || loading || refreshing}
                  onClick={() => {
                    setRefreshing(true);
                    setPage((p) => Math.max(1, p - 1));
                  }}
                  className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
                >
                  <ChevronLeft size={14} />
                  Trước
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages || loading || refreshing}
                  onClick={() => {
                    setRefreshing(true);
                    setPage((p) => Math.min(totalPages, p + 1));
                  }}
                  className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
                >
                  Sau
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>
          </div>
        )}

        {tab === "tax" && (
          <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-black text-slate-900">Cấu hình &amp; đối soát thuế</h3>
              <div className="flex items-center gap-2">
                <Link
                  href="/admin/menu"
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-[#0066cc] hover:border-blue-300 hover:bg-blue-50"
                >
                  Bảng giá &amp; Biểu thuế
                  <ExternalLink size={13} />
                </Link>
                <Link
                  href="/admin/branches"
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                >
                  Thuế chi nhánh
                  <ExternalLink size={13} />
                </Link>
              </div>
            </div>
            {taxProfiles.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-8 text-center text-sm font-semibold text-slate-600">
                Chưa có biểu thuế nào được cấu hình cho khu vực của chi nhánh.
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-3">
                {taxProfiles.map((item) => (
                  <div key={item.code || item.name} className="rounded-lg border border-slate-200 p-4">
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-600">{item.code}</div>
                    <div className="mt-1 text-sm font-black text-slate-900">{item.name}</div>
                    <div className="mt-2 text-2xl font-black text-[#0066cc]">{item.rate}%</div>
                    <div className="mt-2 text-xs font-semibold text-slate-600">
                      {item.applied.toLocaleString("vi-VN")} hóa đơn · {formatVnd(item.revenue)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === "ledger" && (
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-200 px-5 py-4">
              <h3 className="text-base font-black text-slate-900">Bút toán kế toán phát sinh từ giao dịch</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-black">Chứng từ</th>
                    <th className="px-4 py-3 font-black">TK Nợ</th>
                    <th className="px-4 py-3 font-black">TK Có</th>
                    <th className="px-4 py-3 text-right font-black">Số tiền</th>
                    <th className="px-4 py-3 font-black">Diễn giải</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ledger.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-10 text-center text-sm font-semibold text-slate-600">
                        Chưa có bút toán kế toán nào. Nhấn &ldquo;Hạch toán&rdquo; trên hóa đơn để ghi sổ.
                      </td>
                    </tr>
                  ) : (
                    ledger.map((item) => (
                      <tr key={item.id} className="hover:bg-blue-50/40">
                        <td className="whitespace-nowrap px-4 py-3.5 font-mono text-xs font-bold text-slate-800">
                          {item.doc}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 font-bold text-slate-900">{item.debit}</td>
                        <td className="whitespace-nowrap px-4 py-3.5 font-bold text-slate-900">{item.credit}</td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-right font-black tabular-nums text-[#0066cc]">
                          {formatVnd(item.amount)}
                        </td>
                        <td className="px-4 py-3.5 text-slate-700">{item.note}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {printBillProps && (
        <PrintBill
          {...printBillProps}
          onClose={() => setPrintingInvoice(null)}
          onPrintLogged={({ printSeq }) => {
            setNotice(`Đã ghi nhận nhật ký in lại hóa đơn ${printingInvoice?.code ?? ""} (Lần #${printSeq})`);
          }}
        />
      )}

      {cancellingInvoice && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="invoice-cancel-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !cancelling) {
              setCancellingInvoice(null);
              setCancelError(null);
            }
          }}
        >
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 id="invoice-cancel-title" className="text-lg font-black text-slate-900">
                {cancellingInvoice.status === "Đã thanh toán" || cancellingInvoice.status === "Trả một phần"
                  ? "Xác nhận hoàn tiền & hủy hóa đơn"
                  : "Xác nhận hủy hóa đơn"}
              </h2>
              <button
                type="button"
                disabled={cancelling}
                onClick={() => {
                  setCancellingInvoice(null);
                  setCancelError(null);
                }}
                aria-label="Đóng hộp thoại xác nhận hủy"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>
            <div className="space-y-3.5 p-5 text-sm text-slate-700">
              <p>
                Bạn đang hủy hóa đơn{" "}
                <strong className="font-black text-slate-900">{cancellingInvoice.code}</strong> (tổng{" "}
                <strong className="font-black text-slate-900">{formatVnd(cancellingInvoice.total)}</strong>).
              </p>

              {(cancellingInvoice.status === "Đã thanh toán" ||
                cancellingInvoice.status === "Trả một phần") && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600" />
                  <span>
                    Hóa đơn đã thu{" "}
                    <strong>{formatVnd(cancellingInvoice.paidAmount)}</strong>. Hệ thống sẽ tạo{" "}
                    <strong>phiếu chi hoàn tiền đảo bút toán (append-only)</strong>, ghi bút toán đảo doanh
                    thu/thuế (TK 5212/33311), chuyển giao dịch thanh toán sang <strong>REFUNDED</strong> và
                    thu hồi điểm tích lũy tương ứng.
                  </span>
                </div>
              )}

              <div>
                <label htmlFor="invoice-cancel-reason" className="block text-xs font-bold uppercase text-slate-700">
                  Lý do hủy / hoàn tiền{" "}
                  {(cancellingInvoice.status === "Đã thanh toán" ||
                    cancellingInvoice.status === "Trả một phần") && (
                    <span className="text-rose-600">*</span>
                  )}
                </label>
                <textarea
                  id="invoice-cancel-reason"
                  rows={2}
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="VD: Khách đổi ý / Nhầm phương thức thanh toán..."
                  className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-sm font-medium text-slate-900 outline-none focus:border-[#0066cc]"
                />
              </div>

              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-800">
                <input
                  type="checkbox"
                  checked={restoreStockOnCancel}
                  onChange={(e) => setRestoreStockOnCancel(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-[#0066cc]"
                />
                <span>Hoàn trả tồn kho nguyên liệu (chỉ chọn khi món chưa chế biến)</span>
              </label>

              {cancelError && (
                <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
                  {cancelError}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                disabled={cancelling}
                onClick={() => {
                  setCancellingInvoice(null);
                  setCancelError(null);
                }}
                className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
              >
                Đóng
              </button>
              <button
                type="button"
                disabled={cancelling}
                onClick={() => void confirmCancelInvoice()}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-rose-600 px-4 text-sm font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {cancelling && <Loader2 size={16} className="animate-spin" />}
                {cancelling ? "Đang xử lý..." : "Xác nhận hủy"}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
