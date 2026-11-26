"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  Filter,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { buildCsv } from "@/lib/csv";
import { getVnDateKey } from "@/lib/format";

type SettingRow = {
  id: string;
  branchId: string;
  key: string;
  group: string;
  name: string;
  value: string;
  status: "Bật" | "Tắt";
  enabled: boolean;
  adminOnly: boolean;
};

const GROUPS = ["Bán hàng", "Thanh toán", "Bếp", "Hóa đơn", "Bảo mật", "Kho", "Thuế"] as const;
const PAGE_SIZE = 50;

const ADMIN_ONLY_EXACT = new Set([
  "inventory.allow_negative",
  "allow_negative_stock",
  "bill.max_pre_bill_prints",
  "discount.override_threshold_pct",
  "qr.require_staff_approval",
  "vat_mode",
]);

function isSensitiveKeyClient(key: string): boolean {
  const k = key.trim().toLowerCase();
  return ADMIN_ONLY_EXACT.has(k) || k.startsWith("tax.");
}

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // ignore non-json
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Chỉ Quản trị viên HQ (ADMIN) mới có quyền thay đổi thiết lập nhạy cảm này.";
  if (res.status === 409) return "Khóa thiết lập (key) đã tồn tại trong chi nhánh này.";
  return `${fallback} (HTTP ${res.status})`;
}

export default function AdminSettingsPage() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();
  const isAdmin = user?.role === "ADMIN";

  const [rows, setRows] = useState<SettingRow[]>([]);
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
  const [statusFilter, setStatusFilter] = useState<"Tất cả" | "Bật" | "Tắt">("Tất cả");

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
  const [editingRow, setEditingRow] = useState<SettingRow | null>(null);
  const [formKey, setFormKey] = useState("");
  const [formGroup, setFormGroup] = useState("Bán hàng");
  const [formName, setFormName] = useState("");
  const [formValue, setFormValue] = useState("");
  const [formStatus, setFormStatus] = useState<"Bật" | "Tắt">("Bật");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [deletingRow, setDeletingRow] = useState<SettingRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const fetchSettings = useCallback(
    async (targetPage: number, signal?: AbortSignal) => {
      const params = new URLSearchParams({
        page: String(targetPage),
        pageSize: String(PAGE_SIZE),
      });
      if (statusFilter !== "Tất cả") params.set("status", statusFilter);
      if (query.trim()) params.set("q", query.trim());

      const url = withBranchParam(`/api/admin/settings?${params.toString()}`);
      const res = await fetch(url, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải thiết lập chi nhánh"));
      }
      const data = (await res.json()) as {
        rows?: Array<Partial<SettingRow>>;
        total?: number;
      };
      const list = (Array.isArray(data.rows) ? data.rows : []).map((s) => {
        const key = String(s.key ?? "");
        const enabled = s.enabled !== undefined ? Boolean(s.enabled) : s.status !== "Tắt";
        return {
          id: String(s.id ?? ""),
          branchId: String(s.branchId ?? ""),
          key,
          group: String(s.group ?? "Bán hàng"),
          name: String(s.name ?? ""),
          value: String(s.value ?? ""),
          status: (enabled ? "Bật" : "Tắt") as "Bật" | "Tắt",
          enabled,
          adminOnly: s.adminOnly !== undefined ? Boolean(s.adminOnly) : isSensitiveKeyClient(key),
        };
      });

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
        const result = await fetchSettings(page, controller.signal);
        if (!alive) return;
        setRows(result.rows);
        setTotal(result.total);
        setLoadError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setLoadError(err instanceof Error ? err.message : "Không thể tải thiết lập.");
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
  }, [effectiveBranchId, fetchSettings, page]);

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

  const counts = useMemo(() => {
    const enabledCount = rows.filter((r) => r.enabled).length;
    const disabledCount = rows.length - enabledCount;
    const adminLockedCount = rows.filter((r) => r.adminOnly).length;
    return { enabledCount, disabledCount, adminLockedCount };
  }, [rows]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const result = await fetchSettings(page);
      setRows(result.rows);
      setTotal(result.total);
      setLoadError(null);
      setNotice("Đã đồng bộ cấu hình chi nhánh mới nhất.");
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Không thể tải lại cấu hình.");
    } finally {
      setRefreshing(false);
    }
  }

  function openCreate() {
    setEditingRow(null);
    setFormKey("");
    setFormGroup("Bán hàng");
    setFormName("");
    setFormValue("");
    setFormStatus("Bật");
    setFormError(null);
    setModalMode("create");
  }

  function openEdit(row: SettingRow) {
    if (row.adminOnly && !isAdmin) return;
    setEditingRow(row);
    setFormKey(row.key);
    setFormGroup(row.group);
    setFormName(row.name);
    setFormValue(row.value);
    setFormStatus(row.status);
    setFormError(null);
    setModalMode("edit");
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!modalMode || saving) return;

    const cleanName = formName.trim();
    const cleanValue = formValue.trim();
    const cleanKey = formKey.trim();

    if (!cleanName) {
      setFormError("Vui lòng nhập tên thiết lập.");
      return;
    }
    if (!cleanValue) {
      setFormError("Vui lòng nhập giá trị cấu hình.");
      return;
    }
    if (cleanKey && isSensitiveKeyClient(cleanKey) && !isAdmin) {
      setFormError("Chỉ Quản trị viên HQ (ADMIN) mới được phép cấu hình khóa thiết lập nhạy cảm này.");
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const payload: Record<string, unknown> = {
        group: formGroup,
        name: cleanName,
        value: cleanValue,
        status: formStatus,
        enabled: formStatus === "Bật",
      };
      if (cleanKey) payload.key = cleanKey;
      if (modalMode === "edit" && editingRow) {
        payload.id = editingRow.id;
      }

      const url = withBranchParam("/api/admin/settings");
      const res = await fetch(url, {
        method: modalMode === "create" ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setFormError(await extractError(res, "Không thể lưu thiết lập"));
        return;
      }

      const result = await fetchSettings(page);
      setRows(result.rows);
      setTotal(result.total);
      setModalMode(null);
      setEditingRow(null);
      setNotice(
        modalMode === "create"
          ? `Đã thêm thiết lập "${cleanName}".`
          : `Đã cập nhật thiết lập "${cleanName}".`,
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
      const url = withBranchParam("/api/admin/settings");
      const res = await fetch(url, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: deletingRow.id }),
      });
      if (!res.ok) {
        setDeleteError(await extractError(res, "Không thể xóa thiết lập"));
        return;
      }
      const deletedName = deletingRow.name;
      const result = await fetchSettings(page);
      setRows(result.rows);
      setTotal(result.total);
      setDeletingRow(null);
      setNotice(`Đã xóa thiết lập "${deletedName}".`);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setDeleting(false);
    }
  }

  function exportCsv() {
    const headers = ["Nhóm", "Khóa (Key)", "Thiết lập", "Giá trị", "Trạng thái", "Quyền sửa"];
    const dataRows = rows.map((r) => [
      r.group,
      r.key,
      r.name,
      r.value,
      r.status,
      r.adminOnly ? "Chỉ ADMIN" : "ADMIN / MANAGER",
    ]);
    const csv = buildCsv(headers, dataRows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `thiet-lap-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${rows.length} thiết lập ra CSV.`);
  }

  return (
    <AppShell
      title="Thiết lập"
      subtitle="Cấu hình vận hành chi nhánh, thanh toán, hóa đơn, chống gian lận và chính sách kho/thuế."
      right={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
            title="Tải lại"
            aria-label="Tải lại thiết lập"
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
            Thêm thiết lập
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        {!isAdmin && (
          <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900">
            <ShieldAlert size={16} className="mt-0.5 shrink-0 text-amber-600" />
            <span>
              Các thiết lập nhạy cảm về thuế (<code>tax.*</code>), xuất âm kho (
              <code>inventory.allow_negative</code>), giới hạn in tạm tính, ngưỡng chiết khấu và duyệt QR chỉ
              được phép thay đổi bởi <strong>Quản trị viên HQ (ADMIN)</strong>.
            </span>
          </div>
        )}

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
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Tổng thiết lập</div>
            <div className="mt-2 text-2xl font-black text-slate-900">{total.toLocaleString("vi-VN")}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Đang bật</div>
            <div className="mt-2 text-2xl font-black text-emerald-700">{counts.enabledCount}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Đang tắt</div>
            <div className="mt-2 text-2xl font-black text-slate-700">{counts.disabledCount}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Bảo vệ chỉ ADMIN</div>
            <div className="mt-2 text-2xl font-black text-amber-700">{counts.adminLockedCount}</div>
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
              placeholder="Tìm tên thiết lập, khóa (key), nhóm, giá trị..."
              aria-label="Tìm kiếm thiết lập"
              className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
            />
          </div>
          <div className="flex items-center gap-2">
            <Filter size={16} className="text-slate-600" aria-hidden="true" />
            {(["Tất cả", "Bật", "Tắt"] as const).map((opt) => (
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
          </div>
        </div>

        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                <tr>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Nhóm</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Thiết lập &amp; Khóa</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Giá trị</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Trạng thái</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-12 text-center text-slate-600">
                      <span className="inline-flex items-center gap-2 font-semibold">
                        <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                        Đang tải cấu hình...
                      </span>
                    </td>
                  </tr>
                ) : rows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-12 text-center text-sm font-semibold text-slate-600">
                      Chưa có thiết lập nào phù hợp.
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => {
                    const lockedForActor = row.adminOnly && !isAdmin;
                    return (
                      <tr key={row.id} className="hover:bg-blue-50/40">
                        <td className="whitespace-nowrap px-4 py-3.5 font-bold text-slate-700">
                          {row.group}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex flex-wrap items-center gap-1.5 font-bold text-slate-900">
                            <span>{row.name}</span>
                            {row.adminOnly && (
                              <span
                                title="Thiết lập bảo mật/thuế/kho nhạy cảm — chỉ Quản trị HQ (ADMIN) được phép thay đổi"
                                className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-black text-amber-900"
                              >
                                <Lock size={10} />
                                Chỉ ADMIN
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 font-mono text-xs text-slate-500">{row.key}</div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 font-semibold text-slate-800">
                          {row.value || "—"}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <span
                            className={`inline-flex rounded-md px-2.5 py-1 text-xs font-bold ${
                              row.enabled
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-rose-100 text-rose-800"
                            }`}
                          >
                            {row.status}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={lockedForActor}
                              onClick={() => openEdit(row)}
                              title={
                                lockedForActor
                                  ? "Chỉ Quản trị viên HQ (ADMIN) mới được chỉnh sửa thiết lập này"
                                  : "Chỉnh sửa thiết lập"
                              }
                              aria-label={`Chỉnh sửa ${row.name}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              {lockedForActor ? <Lock size={14} /> : <Pencil size={14} />}
                            </button>
                            <button
                              type="button"
                              disabled={lockedForActor}
                              onClick={() => {
                                setDeleteError(null);
                                setDeletingRow(row);
                              }}
                              title={
                                lockedForActor
                                  ? "Chỉ Quản trị viên HQ (ADMIN) mới được xóa thiết lập này"
                                  : "Xóa thiết lập"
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
              Trang {page} / {totalPages} · Tổng {total.toLocaleString("vi-VN")} thiết lập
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
          aria-labelledby="setting-modal-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !saving) {
              setModalMode(null);
              setFormError(null);
            }
          }}
        >
          <div className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <div className="text-xs font-black uppercase tracking-wider text-[#0066cc]">Thiết lập</div>
                <h2 id="setting-modal-title" className="text-xl font-black text-slate-900">
                  {modalMode === "create" ? "Thêm thiết lập mới" : `Cập nhật: ${editingRow?.name ?? ""}`}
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

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="setting-group" className="block text-xs font-bold uppercase text-slate-700">
                      Nhóm
                    </label>
                    <select
                      id="setting-group"
                      value={formGroup}
                      onChange={(e) => setFormGroup(e.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    >
                      {GROUPS.map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="setting-status" className="block text-xs font-bold uppercase text-slate-700">
                      Trạng thái
                    </label>
                    <select
                      id="setting-status"
                      value={formStatus}
                      onChange={(e) => setFormStatus(e.target.value as "Bật" | "Tắt")}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    >
                      <option value="Bật">Bật</option>
                      <option value="Tắt">Tắt</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="setting-name" className="block text-xs font-bold uppercase text-slate-700">
                    Tên thiết lập <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="setting-name"
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="VD: Tự động in phiếu bếp"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>

                <div>
                  <label htmlFor="setting-key" className="block text-xs font-bold uppercase text-slate-700">
                    Khóa kỹ thuật (Key — để trống để tự tạo)
                  </label>
                  <input
                    id="setting-key"
                    value={formKey}
                    disabled={modalMode === "edit" && Boolean(editingRow?.adminOnly)}
                    onChange={(e) => setFormKey(e.target.value)}
                    placeholder="VD: kitchen.auto_print"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 font-mono text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc] disabled:bg-slate-100"
                  />
                </div>

                <div>
                  <label htmlFor="setting-value" className="block text-xs font-bold uppercase text-slate-700">
                    Giá trị <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="setting-value"
                    required
                    value={formValue}
                    onChange={(e) => setFormValue(e.target.value)}
                    placeholder="VD: true / 2 / Máy in bếp 01"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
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
                  {saving ? "Đang lưu..." : "Lưu thiết lập"}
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
          aria-labelledby="setting-delete-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !deleting) {
              setDeletingRow(null);
              setDeleteError(null);
            }
          }}
        >
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 id="setting-delete-title" className="text-lg font-black text-slate-900">
                Xác nhận xóa thiết lập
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
                Bạn có chắc chắn muốn xóa thiết lập{" "}
                <strong className="font-black text-slate-900">{deletingRow.name}</strong> (
                <code>{deletingRow.key}</code>)?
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
