"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  Filter,
  Globe,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Store,
  Trash2,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { VoucherBatchSection } from "@/components/admin/VoucherBatchSection";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type DiscountType = "PERCENT" | "FIXED";
type StackingRule = "EXCLUSIVE" | "STACKABLE";

type PromotionRow = {
  id: string;
  branchId: string | null;
  isGlobal: boolean;
  code: string;
  name: string;
  scope: string;
  discountType: DiscountType;
  discountValue: number;
  autoApply: boolean;
  minCartValue: number;
  customerTier: string | null;
  startDate: string;
  endDate: string | null;
  status: string;
  stackingRule: StackingRule;
  priority: number;
};

const SCOPE_OPTIONS = ["Theo hóa đơn", "Toàn menu", "Theo nhóm hàng", "Theo khách hàng"] as const;
const STATUS_OPTIONS = ["Đang chạy", "Sắp chạy", "Tạm dừng", "Hết hạn"] as const;
const MAX_FIXED_VND = 100_000_000;
const PAGE_SIZE = 50;

function statusBadgeClass(status: string): string {
  if (status === "Đang chạy") return "bg-emerald-100 text-emerald-800";
  if (status === "Sắp chạy") return "bg-amber-100 text-amber-800";
  return "bg-rose-100 text-rose-800";
}

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // ignore non-json
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền thao tác chương trình khuyến mại này.";
  if (res.status === 409) return "Mã khuyến mại đã tồn tại.";
  return `${fallback} (HTTP ${res.status})`;
}

type PromoForm = {
  code: string;
  name: string;
  scope: string;
  discountType: DiscountType;
  discountValue: string;
  autoApply: boolean;
  minCartValue: string;
  customerTier: string;
  stackingRule: StackingRule;
  priority: string;
  startDate: string;
  endDate: string;
  status: string;
  isGlobal: boolean;
};

function createBlankForm(): PromoForm {
  return {
    code: "",
    name: "",
    scope: "Theo hóa đơn",
    discountType: "PERCENT",
    discountValue: "10",
    autoApply: false,
    minCartValue: "0",
    customerTier: "",
    stackingRule: "EXCLUSIVE",
    priority: "0",
    startDate: getVnDateKey(),
    endDate: "",
    status: "Đang chạy",
    isGlobal: false,
  };
}

export default function PromotionsPage() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();
  const isAdmin = user?.role === "ADMIN";
  const [activeTab, setActiveTab] = useState<"programs" | "vouchers">("programs");

  const [rows, setRows] = useState<PromotionRow[]>([]);
  const [pageState, setPageState] = useState<{ scope: string; page: number }>({
    scope: "",
    page: 1,
  });
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("Tất cả");

  const pageScope = `${effectiveBranchId ?? ""}|${statusFilter}|${query.trim()}`;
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

  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<PromoForm>(createBlankForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [deletingRow, setDeletingRow] = useState<PromotionRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const fetchPromotions = useCallback(
    async (targetPage: number, signal?: AbortSignal) => {
      const params = new URLSearchParams({
        page: String(targetPage),
        pageSize: String(PAGE_SIZE),
      });
      if (statusFilter !== "Tất cả") params.set("status", statusFilter);
      if (query.trim()) params.set("q", query.trim());

      const url = withBranchParam(`/api/admin/promotions?${params.toString()}`);
      const res = await fetch(url, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải danh sách khuyến mại"));
      }
      const data = (await res.json()) as {
        rows?: Array<Partial<PromotionRow>>;
        total?: number;
      };
      const list = (Array.isArray(data.rows) ? data.rows : []).map((r) => ({
        id: String(r.id ?? ""),
        branchId: r.branchId ?? null,
        isGlobal: Boolean(r.isGlobal),
        code: String(r.code ?? ""),
        name: String(r.name ?? ""),
        scope: String(r.scope ?? "Theo hóa đơn"),
        discountType: (r.discountType === "FIXED" ? "FIXED" : "PERCENT") as DiscountType,
        discountValue: toNumber(r.discountValue, 0),
        autoApply: Boolean(r.autoApply),
        minCartValue: toNumber(r.minCartValue, 0),
        customerTier: r.customerTier ?? null,
        startDate: String(r.startDate ?? "").slice(0, 10),
        endDate: r.endDate ? String(r.endDate).slice(0, 10) : null,
        status: String(r.status ?? "Đang chạy"),
        stackingRule: (r.stackingRule === "STACKABLE" ? "STACKABLE" : "EXCLUSIVE") as StackingRule,
        priority: Math.round(toNumber(r.priority, 0)),
      }));
      return {
        rows: list,
        total: typeof data.total === "number" ? data.total : list.length,
      };
    },
    [query, statusFilter, withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function load() {
      try {
        const result = await fetchPromotions(page, controller.signal);
        if (!alive) return;
        setRows(result.rows);
        setTotal(result.total);
        setLoadError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setLoadError(err instanceof Error ? err.message : "Không thể tải danh sách khuyến mại.");
      } finally {
        if (alive) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }

    void load();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [effectiveBranchId, fetchPromotions, page]);

  useEffect(() => {
    if (!modalMode && !deletingRow) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (deletingRow && !deleting) {
        setDeletingRow(null);
        setDeleteError(null);
      } else if (modalMode && !saving) {
        setModalMode(null);
        setFormError(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modalMode, deletingRow, saving, deleting]);

  const kpis = useMemo(() => {
    const running = rows.filter((r) => r.status === "Đang chạy").length;
    const autoCount = rows.filter((r) => r.autoApply).length;
    const globalCount = rows.filter((r) => r.isGlobal).length;
    return { running, autoCount, globalCount };
  }, [rows]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const result = await fetchPromotions(page);
      setRows(result.rows);
      setTotal(result.total);
      setLoadError(null);
      setNotice("Đã đồng bộ danh sách khuyến mại.");
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Không thể tải lại khuyến mại.");
    } finally {
      setRefreshing(false);
    }
  }

  function openCreate() {
    setForm(createBlankForm());
    setEditingId(null);
    setFormError(null);
    setModalMode("create");
  }

  function openEdit(row: PromotionRow) {
    setForm({
      code: row.code,
      name: row.name,
      scope: row.scope,
      discountType: row.discountType,
      discountValue: String(row.discountValue),
      autoApply: row.autoApply,
      minCartValue: String(row.minCartValue),
      customerTier: row.customerTier ?? "",
      stackingRule: row.stackingRule,
      priority: String(row.priority),
      startDate: row.startDate || getVnDateKey(),
      endDate: row.endDate ?? "",
      status: row.status,
      isGlobal: row.isGlobal,
    });
    setEditingId(row.id);
    setFormError(null);
    setModalMode("edit");
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!modalMode || saving) return;

    const code = form.code.trim().toUpperCase();
    const name = form.name.trim();
    const discountValue = Number(form.discountValue);
    const minCartValue = form.minCartValue.trim() === "" ? 0 : Number(form.minCartValue);
    const priority = form.priority.trim() === "" ? 0 : Number(form.priority);

    if (!code) {
      setFormError("Vui lòng nhập mã khuyến mại.");
      return;
    }
    if (!name) {
      setFormError("Vui lòng nhập tên chương trình khuyến mại.");
      return;
    }
    if (!Number.isFinite(discountValue) || discountValue < 0) {
      setFormError("Giá trị giảm không được âm.");
      return;
    }
    if (form.discountType === "PERCENT") {
      if (discountValue > 100) {
        setFormError("Giảm theo phần trăm phải nằm trong khoảng 0% đến 100%.");
        return;
      }
    } else {
      if (!Number.isInteger(discountValue)) {
        setFormError("Giảm tiền cố định (VND) phải là số nguyên.");
        return;
      }
      if (discountValue > MAX_FIXED_VND) {
        setFormError(`Giảm tiền cố định không được vượt quá ${formatVnd(MAX_FIXED_VND)}.`);
        return;
      }
    }
    if (!Number.isFinite(minCartValue) || minCartValue < 0) {
      setFormError("Giá trị đơn tối thiểu không được âm.");
      return;
    }
    if (!Number.isInteger(priority) || priority < 0 || priority > 1000) {
      setFormError("Độ ưu tiên phải là số nguyên từ 0 đến 1000.");
      return;
    }
    if (form.endDate && form.startDate && form.endDate < form.startDate) {
      setFormError("Ngày kết thúc phải lớn hơn hoặc bằng ngày bắt đầu.");
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const payload: Record<string, unknown> = {
        code,
        name,
        scope: form.scope,
        discountType: form.discountType,
        discountValue,
        discount: discountValue,
        autoApply: form.autoApply,
        minCartValue: Math.round(minCartValue),
        customerTier: form.customerTier.trim() || null,
        stackingRule: form.stackingRule,
        priority,
        startDate: form.startDate,
        endDate: form.endDate.trim() || null,
        status: form.status,
        isGlobal: isAdmin ? form.isGlobal : false,
        branchId: isAdmin && form.isGlobal ? null : effectiveBranchId,
      };
      if (modalMode === "edit" && editingId) {
        payload.id = editingId;
      }

      const url = withBranchParam("/api/admin/promotions");
      const res = await fetch(url, {
        method: modalMode === "create" ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setFormError(await extractError(res, "Không thể lưu chương trình khuyến mại"));
        return;
      }

      const result = await fetchPromotions(page);
      setRows(result.rows);
      setTotal(result.total);
      setModalMode(null);
      setEditingId(null);
      setNotice(
        modalMode === "create"
          ? `Đã tạo chương trình khuyến mại ${code}.`
          : `Đã cập nhật chương trình khuyến mại ${code}.`,
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deletingRow || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const url = withBranchParam("/api/admin/promotions");
      const res = await fetch(url, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: deletingRow.id }),
      });
      if (!res.ok) {
        setDeleteError(await extractError(res, "Không thể xóa chương trình khuyến mại"));
        return;
      }
      const deletedCode = deletingRow.code;
      const result = await fetchPromotions(page);
      setRows(result.rows);
      setTotal(result.total);
      setDeletingRow(null);
      setNotice(`Đã xóa chương trình khuyến mại ${deletedCode}.`);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setDeleting(false);
    }
  }

  function exportCsv() {
    const headers = [
      "Mã CT",
      "Tên chương trình",
      "Phạm vi áp dụng",
      "Cấp độ",
      "Loại giảm",
      "Giá trị giảm",
      "Tự động áp dụng",
      "Đơn tối thiểu",
      "Ngày bắt đầu",
      "Ngày kết thúc",
      "Trạng thái",
    ];
    const dataRows = rows.map((r) => [
      r.code,
      r.name,
      r.scope,
      r.isGlobal ? "Toàn HQ" : "Chi nhánh",
      r.discountType,
      r.discountValue,
      r.autoApply ? "Có" : "Không",
      r.minCartValue,
      r.startDate,
      r.endDate ?? "",
      r.status,
    ]);
    const csv = buildCsv(headers, dataRows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `khuyen-mai-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${rows.length} chương trình khuyến mại ra CSV.`);
  }

  return (
    <AppShell
      title="Khuyến mại"
      subtitle="Thiết lập giảm giá theo % hoặc VND cố định, quy tắc tự động áp dụng (autoApply) và phạm vi chi nhánh / toàn HQ."
      right={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
            title="Tải lại"
            aria-label="Tải lại danh sách khuyến mại"
          >
            <RefreshCw size={17} className={refreshing ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={rows.length === 0}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <Download size={15} />
            <span className="hidden sm:inline">Xuất CSV</span>
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3]"
          >
            <Plus size={17} />
            Thêm khuyến mại
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xs w-fit">
          <button
            type="button"
            onClick={() => setActiveTab("programs")}
            className={`rounded-lg px-4 py-2 text-xs font-bold transition ${
              activeTab === "programs"
                ? "bg-[#0066cc] text-white shadow-xs"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            Chương trình khuyến mại
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("vouchers")}
            className={`rounded-lg px-4 py-2 text-xs font-bold transition ${
              activeTab === "vouchers"
                ? "bg-[#0066cc] text-white shadow-xs"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            Đợt phát hành Voucher / Coupon
          </button>
        </div>

        {activeTab === "vouchers" ? (
          <VoucherBatchSection />
        ) : (
          <>
        {loadError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800"
          >
            <div className="flex items-center gap-2">
              <AlertCircle size={18} className="shrink-0" />
              <span>{loadError}</span>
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

        {notice && !loadError && (
          <div
            role="status"
            className="flex items-center justify-between rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-semibold text-[#0066cc]"
          >
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Đóng thông báo"
              className="rounded p-1 text-[#0066cc] hover:bg-blue-100"
            >
              <X size={16} />
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Tổng chương trình</div>
            <div className="mt-2 text-2xl font-black text-slate-900">{total.toLocaleString("vi-VN")}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Đang chạy (trang này)</div>
            <div className="mt-2 text-2xl font-black text-emerald-700">{kpis.running}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Tự động áp dụng</div>
            <div className="mt-2 text-2xl font-black text-[#0066cc]">{kpis.autoCount}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Khuyến mại toàn HQ</div>
            <div className="mt-2 text-2xl font-black text-purple-700">{kpis.globalCount}</div>
          </div>
        </div>

        <div className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" size={17} />
            <input
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(1);
              }}
              placeholder="Tìm mã khuyến mại, tên chương trình..."
              aria-label="Tìm kiếm khuyến mại"
              className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
            />
          </div>
          <div className="flex items-center gap-2 overflow-x-auto pb-1 lg:pb-0">
            <Filter size={16} className="shrink-0 text-slate-600" aria-hidden="true" />
            {["Tất cả", ...STATUS_OPTIONS].map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setStatusFilter(option)}
                className={`h-9 shrink-0 whitespace-nowrap rounded-lg px-3 text-xs font-bold transition-colors ${
                  statusFilter === option
                    ? "bg-[#0066cc] text-white"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                {option}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                <tr>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Mã &amp; Tên CT</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Phạm vi</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Mức giảm</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Quy tắc POS</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Hiệu lực</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Trạng thái</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-12 text-center text-slate-600">
                      <span className="inline-flex items-center gap-2 font-semibold">
                        <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                        Đang tải chương trình khuyến mại...
                      </span>
                    </td>
                  </tr>
                ) : rows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-12 text-center text-sm font-semibold text-slate-600">
                      Chưa có chương trình khuyến mại nào phù hợp.
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => {
                    const canMutate = !row.isGlobal || isAdmin;
                    return (
                      <tr key={row.id} className="hover:bg-blue-50/40">
                        <td className="px-4 py-3.5">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-black text-[#0066cc]">{row.code}</span>
                            {row.isGlobal ? (
                              <span className="inline-flex items-center gap-1 rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-black text-purple-800">
                                <Globe size={11} />
                                Toàn HQ
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                                <Store size={11} />
                                Chi nhánh
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 font-bold text-slate-900">{row.name}</div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-slate-700">{row.scope}</td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-right font-black tabular-nums text-slate-900">
                          {row.discountType === "FIXED"
                            ? formatVnd(row.discountValue)
                            : `${row.discountValue}%`}
                          <div className="text-[11px] font-semibold text-slate-500">
                            {row.discountType === "FIXED" ? "Giảm cố định" : "Giảm phần trăm"}
                          </div>
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {row.autoApply && (
                              <span className="inline-flex items-center gap-1 rounded bg-blue-100 px-2 py-0.5 text-xs font-bold text-[#0066cc]">
                                <Sparkles size={11} />
                                Tự động
                              </span>
                            )}
                            <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                              {row.stackingRule === "STACKABLE" ? "Cộng dồn" : "Độc quyền"}
                            </span>
                            {row.minCartValue > 0 && (
                              <span className="text-xs font-semibold text-slate-600">
                                Tối thiểu {formatVnd(row.minCartValue)}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-xs font-semibold text-slate-700">
                          <div>Từ: {row.startDate || "—"}</div>
                          {row.endDate && <div>Đến: {row.endDate}</div>}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <span className={`inline-flex rounded-md px-2.5 py-1 text-xs font-bold ${statusBadgeClass(row.status)}`}>
                            {row.status}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={!canMutate}
                              onClick={() => openEdit(row)}
                              title={
                                canMutate
                                  ? "Chỉnh sửa"
                                  : "Chỉ Quản trị viên HQ (ADMIN) mới được chỉnh sửa khuyến mại toàn hệ thống"
                              }
                              aria-label={`Chỉnh sửa ${row.name}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Pencil size={14} />
                            </button>
                            <button
                              type="button"
                              disabled={!canMutate}
                              onClick={() => {
                                setDeleteError(null);
                                setDeletingRow(row);
                              }}
                              title={
                                canMutate
                                  ? "Xóa"
                                  : "Chỉ Quản trị viên HQ (ADMIN) mới được xóa khuyến mại toàn hệ thống"
                              }
                              aria-label={`Xóa ${row.name}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-rose-700 hover:border-rose-300 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Trash2 size={14} />
                            </button>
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
              Trang {page} / {totalPages} · Tổng {total.toLocaleString("vi-VN")} chương trình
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
          </>
        )}
      </div>

      {modalMode && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="promo-modal-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !saving) {
              setModalMode(null);
              setFormError(null);
            }
          }}
        >
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <div className="text-xs font-black uppercase tracking-wider text-[#0066cc]">Khuyến mại</div>
                <h2 id="promo-modal-title" className="text-xl font-black text-slate-900">
                  {modalMode === "create" ? "Thêm chương trình khuyến mại" : `Cập nhật ${form.code}`}
                </h2>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setModalMode(null);
                  setFormError(null);
                }}
                aria-label="Đóng hộp thoại"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={(event) => void handleSubmit(event)} noValidate className="flex flex-col overflow-y-auto">
              <div className="space-y-4 p-6">
                {formError && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                  >
                    <AlertCircle size={15} className="shrink-0" />
                    <span>{formError}</span>
                  </div>
                )}

                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <label htmlFor="promo-code" className="block text-xs font-bold uppercase text-slate-700">
                      Mã chương trình <span className="text-rose-600">*</span>
                    </label>
                    <input
                      id="promo-code"
                      required
                      value={form.code}
                      onChange={(e) => setForm((prev) => ({ ...prev, code: e.target.value }))}
                      placeholder="VD: HAPPY50K"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold uppercase text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div>
                    <label htmlFor="promo-name" className="block text-xs font-bold uppercase text-slate-700">
                      Tên chương trình <span className="text-rose-600">*</span>
                    </label>
                    <input
                      id="promo-name"
                      required
                      value={form.name}
                      onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                      placeholder="VD: Giảm 50.000đ đơn từ 200K"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div>
                    <label htmlFor="promo-discount-type" className="block text-xs font-bold uppercase text-slate-700">
                      Loại giảm giá
                    </label>
                    <select
                      id="promo-discount-type"
                      value={form.discountType}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, discountType: e.target.value as DiscountType }))
                      }
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    >
                      <option value="PERCENT">Phần trăm (%)</option>
                      <option value="FIXED">Số tiền cố định (VND)</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="promo-discount-val" className="block text-xs font-bold uppercase text-slate-700">
                      {form.discountType === "FIXED" ? "Số tiền giảm (VND)" : "Phần trăm giảm (%)"}{" "}
                      <span className="text-rose-600">*</span>
                    </label>
                    <input
                      id="promo-discount-val"
                      type="number"
                      min={0}
                      max={form.discountType === "FIXED" ? MAX_FIXED_VND : 100}
                      step={form.discountType === "FIXED" ? 1000 : "any"}
                      required
                      value={form.discountValue}
                      onChange={(e) => setForm((prev) => ({ ...prev, discountValue: e.target.value }))}
                      placeholder={form.discountType === "FIXED" ? "VD: 50000" : "VD: 15"}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div>
                    <label htmlFor="promo-scope" className="block text-xs font-bold uppercase text-slate-700">
                      Phạm vi
                    </label>
                    <select
                      id="promo-scope"
                      value={form.scope}
                      onChange={(e) => setForm((prev) => ({ ...prev, scope: e.target.value }))}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    >
                      {SCOPE_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="promo-min-cart" className="block text-xs font-bold uppercase text-slate-700">
                      Đơn tối thiểu (VND)
                    </label>
                    <input
                      id="promo-min-cart"
                      type="number"
                      min={0}
                      step={1000}
                      value={form.minCartValue}
                      onChange={(e) => setForm((prev) => ({ ...prev, minCartValue: e.target.value }))}
                      placeholder="0"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div>
                    <label htmlFor="promo-stacking" className="block text-xs font-bold uppercase text-slate-700">
                      Quy tắc cộng dồn
                    </label>
                    <select
                      id="promo-stacking"
                      value={form.stackingRule}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, stackingRule: e.target.value as StackingRule }))
                      }
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    >
                      <option value="EXCLUSIVE">Độc quyền (không cộng dồn)</option>
                      <option value="STACKABLE">Cho phép cộng dồn</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="promo-priority" className="block text-xs font-bold uppercase text-slate-700">
                      Độ ưu tiên (0–1000)
                    </label>
                    <input
                      id="promo-priority"
                      type="number"
                      min={0}
                      max={1000}
                      step={1}
                      value={form.priority}
                      onChange={(e) => setForm((prev) => ({ ...prev, priority: e.target.value }))}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div>
                    <label htmlFor="promo-start" className="block text-xs font-bold uppercase text-slate-700">
                      Ngày bắt đầu
                    </label>
                    <input
                      id="promo-start"
                      type="date"
                      value={form.startDate}
                      onChange={(e) => setForm((prev) => ({ ...prev, startDate: e.target.value }))}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div>
                    <label htmlFor="promo-end" className="block text-xs font-bold uppercase text-slate-700">
                      Ngày kết thúc (tùy chọn)
                    </label>
                    <input
                      id="promo-end"
                      type="date"
                      value={form.endDate}
                      onChange={(e) => setForm((prev) => ({ ...prev, endDate: e.target.value }))}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div>
                    <label htmlFor="promo-tier" className="block text-xs font-bold uppercase text-slate-700">
                      Hạng khách hàng (tùy chọn)
                    </label>
                    <select
                      id="promo-tier"
                      value={form.customerTier}
                      onChange={(e) => setForm((prev) => ({ ...prev, customerTier: e.target.value }))}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    >
                      <option value="">Mọi khách hàng</option>
                      <option value="Thường">Thường</option>
                      <option value="VIP">VIP</option>
                      <option value="Đối tác">Đối tác</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="promo-status" className="block text-xs font-bold uppercase text-slate-700">
                      Trạng thái
                    </label>
                    <select
                      id="promo-status"
                      value={form.status}
                      onChange={(e) => setForm((prev) => ({ ...prev, status: e.target.value }))}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    >
                      {STATUS_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                  <label className="flex cursor-pointer items-start gap-2.5 text-sm font-semibold text-slate-800">
                    <input
                      type="checkbox"
                      checked={form.autoApply}
                      onChange={(e) => setForm((prev) => ({ ...prev, autoApply: e.target.checked }))}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#0066cc]"
                    />
                    <span>
                      <strong>Tự động áp dụng trên POS (autoApply)</strong>
                      <span className="block text-xs font-medium text-slate-600">
                        Tự động khấu trừ khi đơn hàng đạt điều kiện mà không cần thu ngân nhập mã thủ công.
                      </span>
                    </span>
                  </label>

                  {isAdmin && (
                    <label className="flex cursor-pointer items-start gap-2.5 text-sm font-semibold text-slate-800">
                      <input
                        type="checkbox"
                        checked={form.isGlobal}
                        onChange={(e) => setForm((prev) => ({ ...prev, isGlobal: e.target.checked }))}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#0066cc]"
                      />
                      <span>
                        <strong>Áp dụng toàn hệ thống (HQ Global)</strong>
                        <span className="block text-xs font-medium text-slate-600">
                          Hiệu lực đồng thời trên tất cả các chi nhánh đang hoạt động.
                        </span>
                      </span>
                    </label>
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-6 py-4">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    setModalMode(null);
                    setFormError(null);
                  }}
                  className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0066cc] px-5 text-sm font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                >
                  {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                  {saving ? "Đang lưu..." : "Lưu chương trình"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {deletingRow && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="promo-delete-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !deleting) {
              setDeletingRow(null);
              setDeleteError(null);
            }
          }}
        >
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 id="promo-delete-title" className="text-lg font-black text-slate-900">
                Xác nhận xóa khuyến mại
              </h2>
              <button
                type="button"
                disabled={deleting}
                onClick={() => {
                  setDeletingRow(null);
                  setDeleteError(null);
                }}
                aria-label="Đóng hộp thoại"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>
            <div className="space-y-3 p-5 text-sm text-slate-700">
              <p>
                Bạn có chắc chắn muốn xóa chương trình{" "}
                <strong className="font-black text-slate-900">
                  {deletingRow.code} — {deletingRow.name}
                </strong>
                ? Thao tác này không thể hoàn tác.
              </p>
              {deleteError && (
                <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
                  {deleteError}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                disabled={deleting}
                onClick={() => {
                  setDeletingRow(null);
                  setDeleteError(null);
                }}
                className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void confirmDelete()}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-rose-600 px-4 text-sm font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {deleting && <Loader2 size={16} className="animate-spin" />}
                {deleting ? "Đang xóa..." : "Xác nhận xóa"}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
