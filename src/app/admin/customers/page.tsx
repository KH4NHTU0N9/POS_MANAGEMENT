"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  Filter,
  HandCoins,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type CustomerRow = {
  id: string;
  branchId: string;
  code: string;
  name: string;
  phone: string;
  group: string;
  points: number;
  debt: number;
  status: string;
};

type CustomerSummary = {
  totalCount: number;
  totalPoints: number;
  totalDebt: number;
};

const GROUPS = ["Thường", "VIP", "Đối tác"] as const;
const STATUSES = ["Đang phục vụ", "Tạm ngừng"] as const;
const PAGE_SIZE = 50;

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // ignore non-json
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền thực hiện thao tác này.";
  if (res.status === 409) return "Mã khách hàng đã tồn tại hoặc khách hàng đã có lịch sử giao dịch.";
  return `${fallback} (HTTP ${res.status})`;
}

export default function CustomersPage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [rows, setRows] = useState<CustomerRow[]>([]);
  const [summary, setSummary] = useState<CustomerSummary>({
    totalCount: 0,
    totalPoints: 0,
    totalDebt: 0,
  });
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
  const [onlyDebt, setOnlyDebt] = useState(false);

  const pageScope = `${effectiveBranchId ?? ""}|${statusFilter}|${onlyDebt ? "1" : "0"}|${query.trim()}`;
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

  // Create / Edit modal state
  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [editingRow, setEditingRow] = useState<CustomerRow | null>(null);
  const [formCode, setFormCode] = useState("");
  const [formName, setFormName] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [formGroup, setFormGroup] = useState("Thường");
  const [formPoints, setFormPoints] = useState("0");
  const [formDebt, setFormDebt] = useState("0");
  const [formStatus, setFormStatus] = useState("Đang phục vụ");
  const [formReason, setFormReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Settle debt modal state
  const [settlingRow, setSettlingRow] = useState<CustomerRow | null>(null);
  const [settleAmount, setSettleAmount] = useState("");
  const [settleMethod, setSettleMethod] = useState<"CASH" | "TRANSFER" | "CARD" | "VIETQR">("CASH");
  const [settleReason, setSettleReason] = useState("");
  const [settleError, setSettleError] = useState<string | null>(null);
  const [settling, setSettling] = useState(false);

  // Delete modal state
  const [deletingRow, setDeletingRow] = useState<CustomerRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const fetchCustomers = useCallback(
    async (targetPage: number, signal?: AbortSignal) => {
      const params = new URLSearchParams({
        page: String(targetPage),
        pageSize: String(PAGE_SIZE),
      });
      if (statusFilter !== "Tất cả") params.set("status", statusFilter);
      if (onlyDebt) params.set("hasDebt", "true");
      if (query.trim()) params.set("q", query.trim());

      const url = withBranchParam(`/api/admin/customers?${params.toString()}`);
      const res = await fetch(url, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải danh sách khách hàng"));
      }
      const data = (await res.json()) as {
        rows?: Array<Partial<CustomerRow>>;
        total?: number;
        summary?: Partial<CustomerSummary>;
      };
      const list = (Array.isArray(data.rows) ? data.rows : []).map((c) => ({
        id: String(c.id ?? ""),
        branchId: String(c.branchId ?? ""),
        code: String(c.code ?? ""),
        name: String(c.name ?? ""),
        phone: String(c.phone ?? ""),
        group: String(c.group ?? "Thường"),
        points: Math.round(toNumber(c.points, 0)),
        debt: Math.round(toNumber(c.debt, 0)),
        status: String(c.status ?? "Đang phục vụ"),
      }));

      const nextTotal = typeof data.total === "number" ? data.total : list.length;
      const fallbackPoints = list.reduce((s, r) => s + r.points, 0);
      const fallbackDebt = list.reduce((s, r) => s + r.debt, 0);

      return {
        rows: list,
        total: nextTotal,
        summary: {
          totalCount: toNumber(data.summary?.totalCount, nextTotal),
          totalPoints: toNumber(data.summary?.totalPoints, fallbackPoints),
          totalDebt: toNumber(data.summary?.totalDebt, fallbackDebt),
        },
      };
    },
    [onlyDebt, query, statusFilter, withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function load() {
      try {
        const result = await fetchCustomers(page, controller.signal);
        if (!alive) return;
        setRows(result.rows);
        setTotal(result.total);
        setSummary(result.summary);
        setLoadError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setLoadError(err instanceof Error ? err.message : "Không thể tải danh sách khách hàng.");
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
  }, [effectiveBranchId, fetchCustomers, page]);

  useEffect(() => {
    if (!modalMode && !settlingRow && !deletingRow) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (deletingRow && !deleting) {
        setDeletingRow(null);
        setDeleteError(null);
      } else if (settlingRow && !settling) {
        setSettlingRow(null);
        setSettleError(null);
      } else if (modalMode && !saving) {
        setModalMode(null);
        setFormError(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modalMode, settlingRow, deletingRow, saving, settling, deleting]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const editFinancialChanged =
    modalMode === "edit" &&
    editingRow !== null &&
    (Number(formPoints) !== editingRow.points || Math.round(Number(formDebt)) !== editingRow.debt);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const result = await fetchCustomers(page);
      setRows(result.rows);
      setTotal(result.total);
      setSummary(result.summary);
      setLoadError(null);
      setNotice("Đã đồng bộ danh sách khách hàng mới nhất.");
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Không thể tải lại khách hàng.");
    } finally {
      setRefreshing(false);
    }
  }

  function openCreate() {
    setEditingRow(null);
    setFormCode("");
    setFormName("");
    setFormPhone("");
    setFormGroup("Thường");
    setFormPoints("0");
    setFormDebt("0");
    setFormStatus("Đang phục vụ");
    setFormReason("");
    setFormError(null);
    setModalMode("create");
  }

  function openEdit(row: CustomerRow) {
    setEditingRow(row);
    setFormCode(row.code);
    setFormName(row.name);
    setFormPhone(row.phone);
    setFormGroup(row.group);
    setFormPoints(String(row.points));
    setFormDebt(String(row.debt));
    setFormStatus(row.status);
    setFormReason("");
    setFormError(null);
    setModalMode("edit");
  }

  function openSettle(row: CustomerRow) {
    setSettlingRow(row);
    setSettleAmount(String(row.debt));
    setSettleMethod("CASH");
    setSettleReason("Khách thanh toán công nợ");
    setSettleError(null);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!modalMode || saving) return;

    const code = formCode.trim();
    const name = formName.trim();
    const points = formPoints.trim() === "" ? 0 : Number(formPoints);
    const debt = formDebt.trim() === "" ? 0 : Number(formDebt);

    if (!code) {
      setFormError("Vui lòng nhập mã khách hàng.");
      return;
    }
    if (!name) {
      setFormError("Vui lòng nhập tên khách hàng.");
      return;
    }
    if (!Number.isInteger(points) || points < 0) {
      setFormError("Điểm tích lũy phải là số nguyên không âm.");
      return;
    }
    if (!Number.isFinite(debt) || debt < 0) {
      setFormError("Công nợ không được âm.");
      return;
    }
    if (editFinancialChanged && formReason.trim().length < 3) {
      setFormError("Điều chỉnh điểm hoặc công nợ bắt buộc nhập lý do (tối thiểu 3 ký tự).");
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const payload: Record<string, unknown> = {
        code,
        name,
        phone: formPhone.trim(),
        group: formGroup,
        status: formStatus,
      };
      if (modalMode === "create") {
        payload.points = points;
        payload.debt = Math.round(debt);
      } else if (editingRow) {
        payload.id = editingRow.id;
        if (points !== editingRow.points) payload.points = points;
        if (Math.round(debt) !== editingRow.debt) payload.debt = Math.round(debt);
        if (editFinancialChanged) payload.adjustmentReason = formReason.trim();
      }

      const url = withBranchParam("/api/admin/customers");
      const res = await fetch(url, {
        method: modalMode === "create" ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setFormError(await extractError(res, "Không thể lưu thông tin khách hàng"));
        return;
      }

      const result = await fetchCustomers(page);
      setRows(result.rows);
      setTotal(result.total);
      setSummary(result.summary);
      setModalMode(null);
      setEditingRow(null);
      setNotice(
        modalMode === "create"
          ? `Đã thêm khách hàng ${name} (${code}).`
          : `Đã cập nhật khách hàng ${name} (${code}).`,
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSaving(false);
    }
  }

  async function handleSettleDebt(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settlingRow || settling) return;

    const amount = Math.round(Number(settleAmount));
    const reason = settleReason.trim();
    if (!Number.isFinite(amount) || amount <= 0) {
      setSettleError("Số tiền thu công nợ phải lớn hơn 0.");
      return;
    }
    if (amount > settlingRow.debt) {
      setSettleError(`Số tiền thu không được vượt quá dư nợ hiện tại (${formatVnd(settlingRow.debt)}).`);
      return;
    }
    if (reason.length < 3) {
      setSettleError("Vui lòng nhập lý do/diễn giải thu công nợ (tối thiểu 3 ký tự).");
      return;
    }

    setSettling(true);
    setSettleError(null);
    try {
      const url = withBranchParam("/api/admin/customers");
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: settlingRow.id,
          settleDebtAmount: amount,
          paymentMethod: settleMethod,
          adjustmentReason: reason,
        }),
      });
      if (!res.ok) {
        setSettleError(await extractError(res, "Không thể thu công nợ"));
        return;
      }
      const body = (await res.json()) as { cashEntryCode?: string | null };
      const customerName = settlingRow.name;
      const result = await fetchCustomers(page);
      setRows(result.rows);
      setTotal(result.total);
      setSummary(result.summary);
      setSettlingRow(null);
      setNotice(
        body.cashEntryCode
          ? `Đã thu ${formatVnd(amount)} công nợ từ ${customerName} (Phiếu thu ${body.cashEntryCode} & bút toán TK 131).`
          : `Đã thu ${formatVnd(amount)} công nợ từ ${customerName}.`,
      );
    } catch (err) {
      setSettleError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSettling(false);
    }
  }

  async function confirmDelete() {
    if (!deletingRow || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const url = withBranchParam("/api/admin/customers");
      const res = await fetch(url, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: deletingRow.id }),
      });
      if (!res.ok) {
        setDeleteError(await extractError(res, "Không thể xóa khách hàng"));
        return;
      }
      const deletedName = deletingRow.name;
      const result = await fetchCustomers(page);
      setRows(result.rows);
      setTotal(result.total);
      setSummary(result.summary);
      setDeletingRow(null);
      setNotice(`Đã xóa khách hàng ${deletedName}.`);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setDeleting(false);
    }
  }

  function exportCsv() {
    const headers = ["Mã khách", "Tên khách", "Số điện thoại", "Nhóm khách", "Điểm tích lũy", "Công nợ (VND)", "Trạng thái"];
    const dataRows = rows.map((r) => [r.code, r.name, r.phone, r.group, r.points, r.debt, r.status]);
    const csv = buildCsv(headers, dataRows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `khach-hang-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${rows.length} khách hàng ra CSV.`);
  }

  return (
    <AppShell
      title="Khách hàng"
      subtitle="Quản lý hồ sơ khách hàng, hạng thành viên, điểm tích lũy và thu hồi công nợ có hạch toán sổ quỹ."
      right={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
            title="Tải lại"
            aria-label="Tải lại danh sách khách hàng"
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
            Thêm khách hàng
          </button>
        </div>
      }
    >
      <div className="space-y-5">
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

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Tổng khách hàng</div>
            <div className="mt-2 text-2xl font-black text-slate-900">
              {summary.totalCount.toLocaleString("vi-VN")}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Tổng điểm tích lũy</div>
            <div className="mt-2 text-2xl font-black text-[#0066cc]">
              {summary.totalPoints.toLocaleString("vi-VN")} điểm
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Tổng công nợ phải thu</div>
            <div className="mt-2 text-2xl font-black text-amber-700">{formatVnd(summary.totalDebt)}</div>
          </div>
        </div>

        <div className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" size={17} />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Tìm mã khách, họ tên, số điện thoại, nhóm..."
              aria-label="Tìm kiếm khách hàng"
              className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Filter size={16} className="text-slate-600" aria-hidden="true" />
            {["Tất cả", ...STATUSES].map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setStatusFilter(opt)}
                className={`h-9 rounded-lg px-3 text-xs font-bold transition-colors ${
                  statusFilter === opt
                    ? "bg-[#0066cc] text-white"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                {opt}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setOnlyDebt((v) => !v)}
              aria-pressed={onlyDebt}
              className={`h-9 rounded-lg px-3 text-xs font-bold transition-colors ${
                onlyDebt
                  ? "bg-amber-600 text-white"
                  : "border border-slate-200 bg-white text-slate-700 hover:bg-amber-50"
              }`}
            >
              Chỉ khách còn nợ
            </button>
          </div>
        </div>

        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                <tr>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Mã khách</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Tên khách hàng</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">SĐT</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Nhóm</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Điểm</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Công nợ</th>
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
                        Đang tải danh sách khách hàng...
                      </span>
                    </td>
                  </tr>
                ) : rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-12 text-center text-sm font-semibold text-slate-600">
                      Chưa có khách hàng nào phù hợp.
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => (
                    <tr key={row.id} className="hover:bg-blue-50/40">
                      <td className="whitespace-nowrap px-4 py-3.5 font-mono text-xs font-bold text-slate-800">
                        {row.code}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 font-bold text-slate-900">{row.name}</td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-slate-700">{row.phone || "—"}</td>
                      <td className="whitespace-nowrap px-4 py-3.5">
                        <span
                          className={`rounded-md px-2 py-0.5 text-xs font-bold ${
                            row.group === "VIP"
                              ? "bg-purple-100 text-purple-800"
                              : row.group === "Đối tác"
                                ? "bg-blue-100 text-[#0066cc]"
                                : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {row.group}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums text-slate-800">
                        {row.points.toLocaleString("vi-VN")}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-right font-black tabular-nums text-amber-700">
                        {formatVnd(row.debt)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5">
                        <span
                          className={`inline-flex rounded-md px-2.5 py-1 text-xs font-bold ${
                            row.status === "Đang phục vụ"
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-rose-100 text-rose-800"
                          }`}
                        >
                          {row.status}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5">
                        <div className="flex justify-end gap-1.5">
                          {row.debt > 0 && (
                            <button
                              type="button"
                              onClick={() => openSettle(row)}
                              className="inline-flex h-8 items-center gap-1 rounded-md bg-emerald-100 px-2.5 text-xs font-bold text-emerald-800 hover:bg-emerald-200"
                            >
                              <HandCoins size={13} />
                              Thu nợ
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEdit(row)}
                            title="Chỉnh sửa"
                            aria-label={`Chỉnh sửa ${row.name}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteError(null);
                              setDeletingRow(row);
                            }}
                            title="Xóa"
                            aria-label={`Xóa ${row.name}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-rose-700 hover:border-rose-300 hover:bg-rose-50"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs font-bold text-slate-700">
            <span>
              Trang {page} / {totalPages} · Tổng {total.toLocaleString("vi-VN")} khách hàng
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
      </div>

      {modalMode && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="customer-modal-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !saving) {
              setModalMode(null);
              setFormError(null);
            }
          }}
