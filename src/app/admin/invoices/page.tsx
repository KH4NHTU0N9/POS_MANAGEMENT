"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  Calculator,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileDigit,
  Loader2,
  PercentCircle,
  Printer,
  ReceiptText,
  RefreshCw,
  Search,
  Wallet,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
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
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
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

  return (
    <AppShell
      title="Giao dịch, Thuế và Kế toán"
      subtitle="Kiểm soát vòng đời hóa đơn: phát sinh - thu nợ một phần - hoàn tiền - in lại hóa đơn - hạch toán."
      right={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            aria-label="Làm mới danh sách hóa đơn"
            title="Làm mới"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <RefreshCw size={17} className={refreshing ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            onClick={exportInvoicesCsv}
            disabled={invoices.length === 0}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0066cc] px-4 text-xs font-black text-white hover:bg-[#0052a3] disabled:opacity-50"
          >
            <Download size={15} />
            Xuất CSV
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800"
          >
            <div className="flex items-center gap-2">
              <AlertCircle size={18} className="shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              className="rounded-md bg-rose-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-800"
            >
              Thử lại
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Tổng giao dịch</div>
            <div className="mt-2 text-2xl font-black text-slate-900">{total.toLocaleString("vi-VN")}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Thuế đầu ra</div>
            <div className="mt-2 text-2xl font-black text-[#0066cc]">{formatVnd(taxSummary)}</div>
            <div className="mt-0.5 text-xs font-medium text-slate-600">Loại trừ hóa đơn đã hủy (trang này)</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Công nợ phải thu</div>
            <div className="mt-2 text-2xl font-black text-amber-700">{formatVnd(receivable)}</div>
            <div className="mt-0.5 text-xs font-medium text-slate-600">Gồm đơn chưa thu &amp; trả một phần</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Trạng thái xử lý</div>
            <div className="mt-2 text-sm font-bold text-[#0066cc]">{notice}</div>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Phân mục hóa đơn">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "transactions"}
              onClick={() => setTab("transactions")}
              className={`h-9 rounded-lg px-3.5 text-xs font-black transition-colors ${
                tab === "transactions"
                  ? "bg-[#0066cc] text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <ReceiptText size={14} /> Giao dịch
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "tax"}
              onClick={() => setTab("tax")}
              className={`h-9 rounded-lg px-3.5 text-xs font-black transition-colors ${
                tab === "tax"
                  ? "bg-[#0066cc] text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <PercentCircle size={14} /> Thuế
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "ledger"}
              onClick={() => setTab("ledger")}
              className={`h-9 rounded-lg px-3.5 text-xs font-black transition-colors ${
                tab === "ledger"
                  ? "bg-[#0066cc] text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <FileDigit size={14} /> Kế toán ({ledger.length})
              </span>
            </button>
          </div>
        </div>

        {tab === "transactions" && (
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-200 p-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-[1.6fr_1fr_1fr_auto_auto]">
                <div className="relative">
                  <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                  <input
                    type="search"
                    value={search}
                    onChange={(event) => {
                      setSearch(event.target.value);
                      setPage(1);
                    }}
                    placeholder="Tìm mã HĐ (HD-...), bàn, tên hoặc SĐT khách..."
                    aria-label="Tìm kiếm hóa đơn"
                    className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
                  />
                </div>
                <select
                  value={statusFilter}
                  aria-label="Lọc trạng thái hóa đơn"
                  onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}
                  className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-slate-800 outline-none focus:border-[#0066cc]"
                >
                  {(["Tất cả", "Đã thanh toán", "Trả một phần", "Chưa thanh toán", "Đã hủy"] as const).map(
                    (item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ),
                  )}
                </select>
                <select
                  value={methodFilter}
                  aria-label="Lọc phương thức thanh toán"
                  onChange={(event) => setMethodFilter(event.target.value)}
                  className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-slate-800 outline-none focus:border-[#0066cc]"
                >
                  <option value="ALL">Mọi phương thức</option>
                  {Object.entries(PAYMENT_METHOD_LABELS).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
                <input
                  type="date"
                  aria-label="Từ ngày"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="h-10 rounded-lg border border-slate-300 px-3 text-xs font-bold text-slate-800 outline-none focus:border-[#0066cc]"
                />
                <input
                  type="date"
                  aria-label="Đến ngày"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="h-10 rounded-lg border border-slate-300 px-3 text-xs font-bold text-slate-800 outline-none focus:border-[#0066cc]"
                />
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

