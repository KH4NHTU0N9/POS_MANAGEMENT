"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  AlertCircle,
  Archive,
  Building2,
  Download,
  Loader2,
  Lock,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  X,
} from "lucide-react";
import { buildCsv } from "@/lib/csv";
import { getVnDateKey, toNumber } from "@/lib/format";

type RegionOption = {
  id: string;
  name: string;
};

type Branch = {
  id: string;
  name: string;
  address: string | null;
  timezone: string;
  currency: string;
  taxRate: number;
  serviceChargeRate: number;
  regionId?: string;
  regionName?: string | null;
  isActive: boolean;
  archivedAt: string | null;
};

type BranchStatusFilter = "active" | "archived" | "all";

function formatPercent(rate: number): string {
  const pct = toNumber(rate, 0) * 100;
  return `${Number(pct.toFixed(2))}%`;
}

function formatDateTimeVn(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Chỉ Quản trị HQ (ADMIN) mới có quyền quản lý chi nhánh.";
  if (res.status === 409) return "Xung đột dữ liệu hoặc chi nhánh đang có giao dịch mở.";
  return `${fallback} (HTTP ${res.status})`;
}

export default function AdminBranchesPage() {
  const { user, effectiveBranchId } = useAdminBranch();
  const isHqAdmin = user?.role === "ADMIN";

  const [branches, setBranches] = useState<Branch[]>([]);
  const [regions, setRegions] = useState<RegionOption[]>([]);
  const [statusFilter, setStatusFilter] = useState<BranchStatusFilter>("active");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [regionId, setRegionId] = useState("");
  const [taxPercent, setTaxPercent] = useState("8");
  const [servicePercent, setServicePercent] = useState("0");
  const [currency, setCurrency] = useState("VND");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [editing, setEditing] = useState<Branch | null>(null);
  const [editName, setEditName] = useState("");
  const [editAddress, setEditAddress] = useState("");
  const [editRegionId, setEditRegionId] = useState("");
  const [editTaxPercent, setEditTaxPercent] = useState("8");
  const [editServicePercent, setEditServicePercent] = useState("0");
  const [editCurrency, setEditCurrency] = useState("VND");
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const [archivingBranch, setArchivingBranch] = useState<Branch | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const includeArchived = statusFilter !== "active";

  const fetchBranches = useCallback(
    async (withArchived: boolean, signal?: AbortSignal) => {
      const endpoint = withArchived
        ? "/api/admin/branches?includeArchived=true"
        : "/api/admin/branches";
      const res = await fetch(endpoint, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải danh sách chi nhánh"));
      }
      const data = (await res.json()) as {
        branches?: Array<Partial<Branch>>;
        regions?: RegionOption[];
      };

      const nextBranches: Branch[] = (Array.isArray(data.branches) ? data.branches : []).map(
        (b) => ({
          id: String(b.id ?? ""),
          name: String(b.name ?? ""),
          address: b.address ?? null,
          timezone: String(b.timezone ?? "Asia/Ho_Chi_Minh"),
          currency: String(b.currency ?? "VND"),
          taxRate: toNumber(b.taxRate, 0),
          serviceChargeRate: toNumber(b.serviceChargeRate, 0),
          regionId: b.regionId,
          regionName: b.regionName ?? null,
          isActive: b.isActive ?? true,
          archivedAt: b.archivedAt ?? null,
        }),
      );
      const nextRegions = Array.isArray(data.regions) ? data.regions : [];
      return { nextBranches, nextRegions };
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function init() {
      try {
        const { nextBranches, nextRegions } = await fetchBranches(
          includeArchived,
          controller.signal,
        );
        if (!alive) return;
        setBranches(nextBranches);
        setRegions(nextRegions);
        if (nextRegions.length > 0) {
          setRegionId((prev) => prev || nextRegions[0]!.id);
        }
        setError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Không thể tải danh sách chi nhánh.");
      } finally {
        if (alive) setLoading(false);
      }
    }

    void init();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [fetchBranches, includeArchived]);

  useEffect(() => {
    if (!editing && !archivingBranch) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (archivingBranch && !archiving) {
        setArchivingBranch(null);
        setArchiveError(null);
      } else if (editing && !savingEdit) {
        setEditing(null);
        setEditError(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, savingEdit, archivingBranch, archiving]);

  const visibleBranches = useMemo(() => {
    if (statusFilter === "active") return branches.filter((b) => b.isActive);
    if (statusFilter === "archived") return branches.filter((b) => !b.isActive);
    return branches;
  }, [branches, statusFilter]);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const { nextBranches, nextRegions } = await fetchBranches(includeArchived);
      setBranches(nextBranches);
      setRegions(nextRegions);
      setError(null);
      setNotice("Đã đồng bộ danh sách chi nhánh.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tải lại chi nhánh.");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating || !isHqAdmin) return;

    const trimmedName = name.trim();
    const taxPct = Number(taxPercent);
    const servicePct = Number(servicePercent);

    if (trimmedName.length < 2) {
      setCreateError("Tên chi nhánh phải có ít nhất 2 ký tự.");
      return;
    }
    if (!Number.isFinite(taxPct) || taxPct < 0 || taxPct > 100) {
      setCreateError("Thuế suất phải nằm trong khoảng 0% đến 100%.");
      return;
    }
    if (!Number.isFinite(servicePct) || servicePct < 0 || servicePct > 100) {
      setCreateError("Phí dịch vụ phải nằm trong khoảng 0% đến 100%.");
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch("/api/admin/branches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: trimmedName,
          address: address.trim() || undefined,
          currency: currency.trim() || "VND",
          timezone: "Asia/Ho_Chi_Minh",
          taxRate: Number((taxPct / 100).toFixed(4)),
          serviceChargeRate: Number((servicePct / 100).toFixed(4)),
          regionId: regionId || undefined,
        }),
      });
      if (!res.ok) {
        setCreateError(await extractError(res, "Không thể tạo chi nhánh mới"));
        return;
      }

      const { nextBranches, nextRegions } = await fetchBranches(includeArchived);
      setBranches(nextBranches);
      setRegions(nextRegions);
      setName("");
      setAddress("");
      setTaxPercent("8");
      setServicePercent("0");
      setNotice(`Đã tạo chi nhánh "${trimmedName}" thành công.`);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setCreating(false);
    }
  }

  function openEditModal(branch: Branch) {
    setEditing(branch);
    setEditName(branch.name);
    setEditAddress(branch.address ?? "");
    setEditRegionId(branch.regionId ?? regions[0]?.id ?? "");
    setEditTaxPercent(String(Number((branch.taxRate * 100).toFixed(2))));
    setEditServicePercent(String(Number((branch.serviceChargeRate * 100).toFixed(2))));
    setEditCurrency(branch.currency || "VND");
    setEditError(null);
  }

  async function handleUpdate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || savingEdit || !isHqAdmin) return;

    const trimmedName = editName.trim();
    const taxPct = Number(editTaxPercent);
    const servicePct = Number(editServicePercent);

    if (trimmedName.length < 2) {
      setEditError("Tên chi nhánh phải có ít nhất 2 ký tự.");
      return;
    }
    if (!Number.isFinite(taxPct) || taxPct < 0 || taxPct > 100) {
      setEditError("Thuế suất phải nằm trong khoảng 0% đến 100%.");
      return;
    }
    if (!Number.isFinite(servicePct) || servicePct < 0 || servicePct > 100) {
      setEditError("Phí dịch vụ phải nằm trong khoảng 0% đến 100%.");
      return;
    }

    setSavingEdit(true);
    setEditError(null);
    try {
      const res = await fetch("/api/admin/branches", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editing.id,
          name: trimmedName,
          address: editAddress.trim() || null,
          regionId: editRegionId || undefined,
          currency: editCurrency.trim() || "VND",
          taxRate: Number((taxPct / 100).toFixed(4)),
          serviceChargeRate: Number((servicePct / 100).toFixed(4)),
        }),
      });
      if (!res.ok) {
        setEditError(await extractError(res, "Không thể cập nhật chi nhánh"));
        return;
      }

      const { nextBranches, nextRegions } = await fetchBranches(includeArchived);
      setBranches(nextBranches);
      setRegions(nextRegions);
      setEditing(null);
      setNotice(`Đã cập nhật chi nhánh "${trimmedName}".`);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSavingEdit(false);
    }
  }

  async function confirmArchiveBranch() {
    if (!archivingBranch || archiving || !isHqAdmin) return;
    setArchiving(true);
    setArchiveError(null);
    try {
      const res = await fetch("/api/admin/branches", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: archivingBranch.id }),
      });
      if (!res.ok) {
        setArchiveError(await extractError(res, "Không thể lưu trữ chi nhánh"));
        return;
      }

      const archivedName = archivingBranch.name;
      const { nextBranches, nextRegions } = await fetchBranches(includeArchived);
      setBranches(nextBranches);
      setRegions(nextRegions);
      setArchivingBranch(null);
      setNotice(
        `Đã lưu trữ (ngừng hoạt động) chi nhánh "${archivedName}". Toàn bộ dữ liệu hóa đơn & nhật ký kiểm toán vẫn được bảo toàn.`,
      );
    } catch (err) {
      setArchiveError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setArchiving(false);
    }
  }

  async function handleRestoreBranch(branch: Branch) {
    if (!isHqAdmin || restoringId) return;
    setRestoringId(branch.id);
    setError(null);
    try {
      const res = await fetch("/api/admin/branches", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: branch.id, isActive: true }),
      });
      if (!res.ok) {
        setError(await extractError(res, "Không thể khôi phục chi nhánh"));
        return;
      }
      const { nextBranches, nextRegions } = await fetchBranches(includeArchived);
      setBranches(nextBranches);
      setRegions(nextRegions);
      setNotice(`Đã khôi phục chi nhánh "${branch.name}" trở lại trạng thái hoạt động.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setRestoringId(null);
    }
  }

  function exportCsv() {
    const headers = [
      "Tên chi nhánh",
      "Khu vực",
      "Địa chỉ",
      "Thuế GTGT (%)",
      "Phí dịch vụ (%)",
      "Tiền tệ",
      "Trạng thái",
      "Ngày lưu trữ",
    ];
    const rows = visibleBranches.map((b) => [
      b.name,
      b.regionName ?? "",
      b.address ?? "",
      Number((b.taxRate * 100).toFixed(2)),
      Number((b.serviceChargeRate * 100).toFixed(2)),
      b.currency,
      b.isActive ? "Đang hoạt động" : "Đã lưu trữ",
      b.archivedAt ? formatDateTimeVn(b.archivedAt) : "",
    ]);
    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `chi-nhanh-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${visibleBranches.length} chi nhánh ra tệp CSV.`);
  }

  return (
    <AppShell
      title="Quản lý Chi nhánh"
      subtitle="Thiết lập hệ thống chi nhánh, thuế GTGT, phí dịch vụ và quản lý lưu trữ an toàn giữ nguyên lịch sử kiểm toán."
      right={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            aria-label="Làm mới danh sách chi nhánh"
            title="Làm mới"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <RefreshCw size={17} className={refreshing ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={visibleBranches.length === 0}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <Download size={15} />
            Xuất CSV
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {!isHqAdmin && user && (
          <div className="flex items-center gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900">
            <Lock size={16} className="shrink-0 text-amber-700" />
            <span>
              Trang quản trị chi nhánh chỉ cho phép tài khoản Quản trị HQ (ADMIN) thêm mới, chỉnh
              sửa hoặc lưu trữ chi nhánh.
            </span>
          </div>
        )}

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

        {notice && !error && (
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

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[360px_1fr]">
          <form
            onSubmit={(event) => void handleCreate(event)}
            noValidate
            className="h-fit rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
          >
            <h2 className="text-base font-black text-slate-900">Tạo chi nhánh mới</h2>
            <div className="mt-4 space-y-3.5">
              {createError && (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                >
                  <AlertCircle size={15} className="shrink-0" />
                  <span>{createError}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="branch-name"
                  className="block text-xs font-bold uppercase tracking-wider text-slate-700"
                >
                  Tên chi nhánh <span className="text-rose-600">*</span>
                </label>
                <input
                  id="branch-name"
                  required
                  disabled={!isHqAdmin}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="VD: Chi nhánh Quận 1"
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc] disabled:bg-slate-100"
                />
              </div>

              <div>
                <label
                  htmlFor="branch-address"
                  className="block text-xs font-bold uppercase tracking-wider text-slate-700"
                >
                  Địa chỉ
                </label>
                <input
                  id="branch-address"
                  disabled={!isHqAdmin}
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                  placeholder="123 Nguyễn Huệ, TP.HCM"
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc] disabled:bg-slate-100"
                />
              </div>

              {regions.length > 0 && (
                <div>
                  <label
                    htmlFor="branch-region"
                    className="block text-xs font-bold uppercase tracking-wider text-slate-700"
                  >
                    Khu vực
                  </label>
                  <select
                    id="branch-region"
                    disabled={!isHqAdmin}
                    value={regionId}
                    onChange={(event) => setRegionId(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc] disabled:bg-slate-100"
                  >
                    {regions.map((region) => (
                      <option key={region.id} value={region.id}>
                        {region.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="branch-tax"
                    className="block text-xs font-bold uppercase tracking-wider text-slate-700"
                  >
                    Thuế GTGT (%)
                  </label>
                  <input
                    id="branch-tax"
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    disabled={!isHqAdmin}
                    value={taxPercent}
                    onChange={(event) => setTaxPercent(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc] disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label
                    htmlFor="branch-service"
                    className="block text-xs font-bold uppercase tracking-wider text-slate-700"
                  >
                    Phí dịch vụ (%)
                  </label>
                  <input
                    id="branch-service"
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    disabled={!isHqAdmin}
                    value={servicePercent}
                    onChange={(event) => setServicePercent(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc] disabled:bg-slate-100"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="branch-currency"
                  className="block text-xs font-bold uppercase tracking-wider text-slate-700"
                >
                  Tiền tệ
                </label>
                <select
                  id="branch-currency"
                  disabled={!isHqAdmin}
                  value={currency}
                  onChange={(event) => setCurrency(event.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc] disabled:bg-slate-100"
                >
                  <option value="VND">VND</option>
                  <option value="USD">USD</option>
                </select>
              </div>

              <button
                type="submit"
                disabled={creating || !isHqAdmin}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {creating ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <Building2 size={16} />
                )}
                {creating ? "Đang tạo..." : "Tạo chi nhánh"}
              </button>
            </div>
          </form>

          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-black text-slate-900">
                Danh sách chi nhánh ({visibleBranches.length})
              </h2>
              <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1 text-xs font-bold">
                {(
                  [
                    { id: "active", label: "Đang hoạt động" },
                    { id: "archived", label: "Đã lưu trữ" },
                    { id: "all", label: "Tất cả" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setStatusFilter(opt.id)}
                    className={`rounded-md px-3 py-1.5 transition ${
                      statusFilter === opt.id
                        ? "bg-[#0066cc] text-white shadow-xs"
                        : "text-slate-700 hover:bg-slate-200/70"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Chi nhánh</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Địa chỉ</th>
                    <th className="whitespace-nowrap px-4 py-3 text-right font-black">Thuế GTGT</th>
                    <th className="whitespace-nowrap px-4 py-3 text-right font-black">
                      Phí dịch vụ
                    </th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Trạng thái</th>
                    <th className="whitespace-nowrap px-4 py-3 text-right font-black">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-12 text-center text-slate-600">
                        <span className="inline-flex items-center gap-2 font-semibold">
                          <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                          Đang tải danh sách chi nhánh...
                        </span>
                      </td>
                    </tr>
                  ) : visibleBranches.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-4 py-12 text-center text-sm font-semibold text-slate-600"
                      >
                        {statusFilter === "archived"
                          ? "Không có chi nhánh nào đang lưu trữ."
                          : "Chưa có chi nhánh nào."}
                      </td>
                    </tr>
                  ) : (
                    visibleBranches.map((branch) => {
                      const isCurrentSelected = effectiveBranchId === branch.id;
                      return (
                        <tr
                          key={branch.id}
                          className={!branch.isActive ? "bg-slate-50/80" : "hover:bg-blue-50/40"}
                        >
                          <td className="whitespace-nowrap px-4 py-3.5">
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-slate-900">{branch.name}</span>
                              {isCurrentSelected && (
                                <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-[#0066cc]">
                                  Đang chọn
                                </span>
                              )}
                            </div>
                            <div className="text-xs font-medium text-slate-500">
                              {branch.regionName || "—"} · {branch.currency}
                            </div>
                          </td>
                          <td className="px-4 py-3.5 text-slate-700">{branch.address || "—"}</td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-right font-semibold tabular-nums text-[#0066cc]">
                            {formatPercent(branch.taxRate)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-right font-semibold tabular-nums text-slate-700">
                            {formatPercent(branch.serviceChargeRate)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5">
                            {branch.isActive ? (
                              <span className="inline-flex rounded-md bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-800">
                                Đang hoạt động
                              </span>
                            ) : (
                              <div>
                                <span className="inline-flex rounded-md bg-slate-200 px-2.5 py-1 text-xs font-bold text-slate-700">
                                  Đã lưu trữ
                                </span>
                                {branch.archivedAt && (
                                  <div className="mt-0.5 text-[11px] font-medium text-slate-500">
                                    {formatDateTimeVn(branch.archivedAt)}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-right">
                            {isHqAdmin ? (
                              <div className="flex justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openEditModal(branch)}
                                  title="Chỉnh sửa chi nhánh"
                                  aria-label={`Chỉnh sửa ${branch.name}`}
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                                >
                                  <Pencil size={14} />
                                </button>
                                {branch.isActive ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setArchiveError(null);
                                      setArchivingBranch(branch);
                                    }}
                                    title="Lưu trữ chi nhánh (soft-archive)"
                                    aria-label={`Lưu trữ ${branch.name}`}
                                    className="inline-flex h-8 items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2.5 text-xs font-bold text-amber-800 hover:bg-amber-100"
                                  >
                                    <Archive size={13} />
                                    Lưu trữ
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={restoringId === branch.id}
                                    onClick={() => void handleRestoreBranch(branch)}
                                    title="Khôi phục chi nhánh hoạt động"
                                    className="inline-flex h-8 items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                                  >
                                    {restoringId === branch.id ? (
                                      <Loader2 size={13} className="animate-spin" />
                                    ) : (
                                      <RotateCcw size={13} />
                                    )}
                                    Khôi phục
                                  </button>
                                )}
                              </div>
                            ) : (
                              <span className="text-xs font-semibold text-slate-400">Chỉ xem</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* ==================== MODAL: EDIT BRANCH ==================== */}
      {editing && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="branch-edit-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !savingEdit) {
              setEditing(null);
              setEditError(null);
            }
          }}
        >
          <div className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 id="branch-edit-title" className="text-lg font-black text-slate-900">
                Cập nhật chi nhánh
              </h2>
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => {
                  setEditing(null);
                  setEditError(null);
                }}
                aria-label="Đóng hộp thoại cập nhật chi nhánh"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <form
              onSubmit={(event) => void handleUpdate(event)}
              noValidate
              className="flex flex-col overflow-y-auto"
            >
              <div className="space-y-4 p-5">
                {editError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                  >
                    {editError}
                  </div>
                )}

                <div>
                  <label
                    htmlFor="branch-edit-name"
                    className="block text-xs font-bold uppercase text-slate-700"
                  >
                    Tên chi nhánh <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="branch-edit-name"
                    required
                    value={editName}
                    onChange={(event) => setEditName(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="branch-edit-address"
                    className="block text-xs font-bold uppercase text-slate-700"
                  >
                    Địa chỉ
                  </label>
                  <input
                    id="branch-edit-address"
                    value={editAddress}
                    onChange={(event) => setEditAddress(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>

                {regions.length > 0 && (
                  <div>
                    <label
                      htmlFor="branch-edit-region"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Khu vực
                    </label>
                    <select
                      id="branch-edit-region"
                      value={editRegionId}
                      onChange={(event) => setEditRegionId(event.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    >
                      {regions.map((region) => (
                        <option key={region.id} value={region.id}>
                          {region.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="branch-edit-tax"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Thuế GTGT (%)
                    </label>
                    <input
                      id="branch-edit-tax"
                      type="number"
                      min={0}
                      max={100}
                      step="0.5"
                      value={editTaxPercent}
                      onChange={(event) => setEditTaxPercent(event.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="branch-edit-service"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Phí dịch vụ (%)
                    </label>
                    <input
                      id="branch-edit-service"
                      type="number"
                      min={0}
                      max={100}
                      step="0.5"
                      value={editServicePercent}
                      onChange={(event) => setEditServicePercent(event.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="branch-edit-currency"
                    className="block text-xs font-bold uppercase text-slate-700"
                  >
                    Tiền tệ
                  </label>
                  <select
                    id="branch-edit-currency"
                    value={editCurrency}
                    onChange={(event) => setEditCurrency(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  >
                    <option value="VND">VND</option>
                    <option value="USD">USD</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => {
                    setEditing(null);
                    setEditError(null);
                  }}
                  className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                >
                  {savingEdit ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                  {savingEdit ? "Đang lưu..." : "Lưu thay đổi"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: SOFT-ARCHIVE CONFIRMATION ==================== */}
      {archivingBranch && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="branch-archive-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !archiving) {
              setArchivingBranch(null);
              setArchiveError(null);
            }
          }}
        >
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="flex items-center gap-2">
                <Archive size={18} className="text-amber-700" />
                <h2 id="branch-archive-title" className="text-lg font-black text-slate-900">
                  Xác nhận lưu trữ chi nhánh
                </h2>
              </div>
              <button
                type="button"
                disabled={archiving}
                onClick={() => {
                  setArchivingBranch(null);
                  setArchiveError(null);
                }}
                aria-label="Đóng hộp thoại lưu trữ chi nhánh"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>
            <div className="space-y-3 p-5 text-sm text-slate-700">
              <p>
                Bạn có chắc chắn muốn chuyển chi nhánh{" "}
                <strong className="font-black text-slate-900">{archivingBranch.name}</strong> sang
                trạng thái <strong>Đã lưu trữ (ngừng hoạt động)</strong>?
              </p>
              <div className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs font-semibold text-blue-900">
                <ShieldCheck size={16} className="mt-0.5 shrink-0 text-[#0066cc]" />
                <div>
                  <strong>Bảo toàn lịch sử kiểm toán:</strong> Hệ thống áp dụng cơ chế lưu trữ mềm
                  (soft-archive). Toàn bộ hóa đơn, sổ quỹ (CashEntry), bút toán kế toán
                  (AccountingEntry), lịch sử in bill và nhật ký kiểm toán (AuditLog) của chi nhánh
                  này sẽ được giữ nguyên vẹn và có thể tra cứu hoặc khôi phục lại bất cứ lúc nào.
                </div>
              </div>
              <p className="text-xs font-medium text-slate-500">
                Lưu ý: Không thể lưu trữ nếu chi nhánh vẫn còn đơn hàng hoặc ca làm việc đang mở.
              </p>
              {archiveError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                >
                  {archiveError}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                disabled={archiving}
                onClick={() => {
                  setArchivingBranch(null);
                  setArchiveError(null);
                }}
                className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={archiving}
                onClick={() => void confirmArchiveBranch()}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-amber-600 px-4 text-sm font-bold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {archiving ? <Loader2 size={15} className="animate-spin" /> : <Archive size={15} />}
                {archiving ? "Đang lưu trữ..." : "Xác nhận lưu trữ"}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
