"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Filter,
  Info,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { PosParameterStudio } from "@/components/admin/PosParameterStudio";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";
import { DEFAULT_LOYALTY_TIER_RULES, parseLoyaltyTierThresholds } from "@/lib/pos/loyalty";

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

type SettingHintMeta = {
  shortHint: string;
  detailHint: string;
  placeholder: string;
  isJson?: boolean;
};

const GROUPS = [
  "Tích điểm",
  "Đặt bàn",
  "Cửa hàng",
  "Bán hàng",
  "Thanh toán",
  "Khuyến mại",
  "In ấn",
  "Bếp",
  "QR Order",
  "Hóa đơn",
  "Kho",
  "Thuế & Phí",
  "Thuế",
  "Bảo mật",
] as const;

const GROUP_FILTER_PILLS = [
  "Tất cả",
  "Tích điểm",
  "Đặt bàn",
  "Cửa hàng",
  "Thuế & Phí",
  "In ấn",
  "Kho",
  "QR Order",
  "Khuyến mại",
] as const;

const DEFAULT_TIER_THRESHOLDS_JSON = JSON.stringify(
  Object.fromEntries(DEFAULT_LOYALTY_TIER_RULES.map((r) => [r.name, r.minSpent])),
);

const SETTING_HINTS: Record<string, SettingHintMeta> = {
  "loyalty.earn_vnd_per_point": {
    shortHint: "Số VNĐ chi tiêu để tích 1 điểm thưởng (làm tròn xuống, tối thiểu 1.000 đ).",
    detailHint:
      "Số tiền khách chi tiêu (VNĐ) cần thiết để tích lũy được 1 điểm thưởng khi thanh toán hóa đơn. Ví dụ: nhập 10000 nghĩa là mỗi 10.000 đ thanh toán sẽ tích 1 điểm (tối thiểu 1.000 đ).",
    placeholder: "10000",
  },
  "loyalty.redeem_vnd_per_point": {
    shortHint: "Giá trị quy đổi thành tiền (VNĐ) của 1 điểm khi thanh toán (tối thiểu 100 đ).",
    detailHint:
      "Số tiền giảm giá (VNĐ) tương ứng cho mỗi 1 điểm thưởng khi khách dùng điểm để thanh toán tại POS. Ví dụ: nhập 1000 nghĩa là 1 điểm = 1.000 đ (tối thiểu 100 đ).",
    placeholder: "1000",
  },
  "loyalty.max_redeem_pct": {
    shortHint: "Phần trăm (%) tối đa giá trị hóa đơn được trừ bằng điểm tích lũy (1–100%).",
    detailHint:
      "Giới hạn tỷ lệ phần trăm (%) tối đa của tổng hóa đơn mà khách hàng được phép thanh toán bằng điểm tích lũy (nhập số từ 1 đến 100). Ví dụ: nhập 50 nghĩa là điểm chỉ được trừ tối đa 50% hóa đơn.",
    placeholder: "50",
  },
  "loyalty.tier_thresholds": {
    shortHint: 'JSON ánh xạ Tên hạng -> Tổng chi tiêu tối thiểu (VNĐ). VD: {"Thường":0,"Bạc":2000000,...}',
    detailHint:
      'Định dạng JSON đối tượng ánh xạ Tên hạng thành viên -> Mức tổng chi tiêu tích lũy tối thiểu (VNĐ) để tự động nâng hạng. Ví dụ: {"Thường":0,"Bạc":2000000,"Vàng":10000000,"VIP":30000000}. Hệ thống chỉ tự động nâng hạng và luôn giữ nguyên hạng cao hơn được gán thủ công.',
    placeholder: DEFAULT_TIER_THRESHOLDS_JSON,
    isJson: true,
  },
  "reservation.alert_minutes": {
    shortHint: "Số phút cảnh báo trước giờ khách đặt bàn dự kiến đến (1–1440 phút).",
    detailHint:
      "Thời gian (tính bằng phút) hệ thống hiển thị cảnh báo sắp đến giờ nhận bàn cho lễ tân / thu ngân trước giờ hẹn của khách đặt bàn. Ví dụ: nhập 60 để cảnh báo trước 60 phút.",
    placeholder: "60",
  },
};

const PAGE_SIZE = 200;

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

function validateTierThresholdsJson(
  raw: string,
): { ok: true; entries: Array<{ name: string; minSpent: number }> } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Vui lòng nhập JSON cấu hình ngưỡng hạng thành viên." };
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        error: 'Giá trị phải là đối tượng JSON hợp lệ, VD: {"Thường":0,"Bạc":2000000,"Vàng":10000000,"VIP":30000000}.',
      };
    }
    const entries: Array<{ name: string; minSpent: number }> = [];
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const name = k.trim();
      const num = typeof v === "number" ? v : Number(v);
      if (!name) {
        return { ok: false, error: "Tên hạng thành viên trong JSON không được để trống." };
      }
      if (!Number.isFinite(num) || num < 0) {
        return {
          ok: false,
          error: `Ngưỡng chi tiêu của hạng "${name}" phải là số không âm hợp lệ.`,
        };
      }
      entries.push({ name, minSpent: Math.round(num) });
    }
    if (entries.length === 0) {
      return { ok: false, error: "JSON ngưỡng hạng phải có ít nhất 1 hạng thành viên." };
    }
    entries.sort((a, b) => a.minSpent - b.minSpent);
    return { ok: true, entries };
  } catch {
    return {
      ok: false,
      error: 'Cú pháp JSON không hợp lệ. Ví dụ đúng: {"Thường":0,"Bạc":2000000,"Vàng":10000000,"VIP":30000000}',
    };
  }
}

function getGroupBadgeClass(group: string): string {
  if (group === "Tích điểm") {
    return "border border-purple-200 bg-purple-50 text-purple-800";
  }
  if (group === "Đặt bàn") {
    return "border border-blue-200 bg-blue-50 text-[#0066cc]";
  }
  if (group === "Thuế & Phí" || group === "Thuế") {
    return "border border-amber-200 bg-amber-50 text-amber-800";
  }
  if (group === "Kho") {
    return "border border-emerald-200 bg-emerald-50 text-emerald-800";
  }
  return "border border-slate-200 bg-slate-100 text-slate-700";
}

function renderFormattedSettingValue(row: SettingRow) {
  const key = row.key.trim().toLowerCase();
  if (key === "loyalty.tier_thresholds") {
    const tiers = parseLoyaltyTierThresholds(row.value);
    return (
      <div className="space-y-1.5">
        <div className="flex flex-wrap gap-1">
          {tiers.map((t) => (
            <span
              key={t.name}
              className="inline-flex rounded bg-purple-50 px-2 py-0.5 text-[11px] font-bold text-purple-900 ring-1 ring-purple-200"
            >
              {t.name}: ≥ {formatVnd(t.minSpent)}
            </span>
          ))}
        </div>
        <div className="max-w-xs break-all font-mono text-[11px] text-slate-500">{row.value}</div>
      </div>
    );
  }
  if (key === "loyalty.earn_vnd_per_point") {
    const v = Math.round(toNumber(row.value, 0));
    return (
      <div>
        <span className="font-bold text-purple-800">{formatVnd(v)}</span>
        <span className="ml-1 text-xs font-semibold text-slate-500">/ 1 điểm</span>
      </div>
    );
  }
  if (key === "loyalty.redeem_vnd_per_point") {
    const v = Math.round(toNumber(row.value, 0));
    return (
      <div>
        <span className="text-xs font-semibold text-slate-500">1 điểm = </span>
        <span className="font-bold text-emerald-700">{formatVnd(v)}</span>
      </div>
    );
  }
  if (key === "loyalty.max_redeem_pct") {
    const v = toNumber(row.value, 0);
    return (
      <div>
        <span className="font-bold text-[#0066cc]">{v}%</span>
        <span className="ml-1 text-xs font-semibold text-slate-500">hóa đơn</span>
      </div>
    );
  }
  if (key === "reservation.alert_minutes") {
    const v = Math.round(toNumber(row.value, 0));
    return (
      <div>
        <span className="font-bold text-[#0066cc]">{v} phút</span>
        <span className="ml-1 text-xs font-semibold text-slate-500">trước giờ hẹn</span>
      </div>
    );
  }
  return <span className="break-words font-semibold text-slate-800">{row.value || "—"}</span>;
}

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // ignore non-json
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403)
    return "Chỉ Quản trị viên HQ (ADMIN) mới có quyền thay đổi thiết lập nhạy cảm này.";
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
  const [viewMode, setViewMode] = useState<"grouped" | "raw">("grouped");
  const [groupFilter, setGroupFilter] = useState<string>("Tất cả");
  const [statusFilter, setStatusFilter] = useState<"Tất cả" | "Bật" | "Tắt">("Tất cả");

  const pageScope = `${effectiveBranchId ?? ""}|${groupFilter}|${statusFilter}|${query.trim()}`;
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
      if (groupFilter !== "Tất cả") params.set("group", groupFilter);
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
    [groupFilter, query, statusFilter, withBranchParam],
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

  const modalGroupOptions = useMemo(() => {
    const list: string[] = [...GROUPS];
    if (formGroup && !list.includes(formGroup)) {
      list.push(formGroup);
    }
    return list;
  }, [formGroup]);

  const activeFormHint = useMemo(() => {
    const normalized = formKey.trim().toLowerCase();
    return SETTING_HINTS[normalized] ?? null;
  }, [formKey]);

  const isTierJsonField = formKey.trim().toLowerCase() === "loyalty.tier_thresholds";
  const tierJsonPreview = useMemo(() => {
    if (!isTierJsonField) return null;
    return validateTierThresholdsJson(formValue);
  }, [formValue, isTierJsonField]);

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
    setFormGroup(groupFilter !== "Tất cả" ? groupFilter : "Tích điểm");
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
    const normalizedKey = cleanKey.toLowerCase();

    if (!cleanName) {
      setFormError("Vui lòng nhập tên thiết lập.");
      return;
    }
    if (!cleanValue) {
      setFormError("Vui lòng nhập giá trị cấu hình.");
      return;
    }
    if (cleanKey && isSensitiveKeyClient(cleanKey) && !isAdmin) {
      setFormError(
        "Chỉ Quản trị viên HQ (ADMIN) mới được phép cấu hình khóa thiết lập nhạy cảm này.",
      );
      return;
    }

    // Domain-specific client validation for Loyalty & Reservation settings
    if (normalizedKey === "loyalty.earn_vnd_per_point") {
      const num = Number(cleanValue);
      if (!Number.isFinite(num) || num < 1000) {
        setFormError("Số tiền tích 1 điểm (loyalty.earn_vnd_per_point) phải là số ≥ 1.000 VNĐ.");
        return;
      }
    } else if (normalizedKey === "loyalty.redeem_vnd_per_point") {
      const num = Number(cleanValue);
      if (!Number.isFinite(num) || num < 100) {
        setFormError("Giá trị quy đổi 1 điểm (loyalty.redeem_vnd_per_point) phải là số ≥ 100 VNĐ.");
        return;
      }
    } else if (normalizedKey === "loyalty.max_redeem_pct") {
      const num = Number(cleanValue);
      if (!Number.isFinite(num) || num <= 0 || num > 100) {
        setFormError("Tỷ lệ tối đa trừ điểm (loyalty.max_redeem_pct) phải nằm trong khoảng 1 – 100 (%).");
        return;
      }
    } else if (normalizedKey === "loyalty.tier_thresholds") {
      const check = validateTierThresholdsJson(cleanValue);
      if (!check.ok) {
        setFormError(check.error);
        return;
      }
    } else if (normalizedKey === "reservation.alert_minutes") {
      const num = Number(cleanValue);
      if (!Number.isInteger(num) || num < 1 || num > 1440) {
        setFormError("Thời gian cảnh báo đặt bàn (reservation.alert_minutes) phải là số nguyên từ 1 đến 1440 phút.");
        return;
      }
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
      subtitle="Cấu hình vận hành chi nhánh, Tích điểm thành viên (Loyalty), Đặt bàn, thanh toán, hóa đơn, chống gian lận và chính sách kho/thuế."
      right={
        <div className="flex items-center gap-2">
          <Link
            href="/admin/settings/printers"
            className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
          >
            <Printer size={15} />
            <span className="hidden sm:inline">Máy in Bếp/Bar</span>
          </Link>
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
              <code>inventory.allow_negative</code>), giới hạn in tạm tính, ngưỡng chiết khấu và
              duyệt QR chỉ được phép thay đổi bởi <strong>Quản trị viên HQ (ADMIN)</strong>.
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

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-1.5 shadow-sm">
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setViewMode("grouped")}
              className={`h-9 rounded-lg px-3.5 text-xs font-bold transition ${
                viewMode === "grouped"
                  ? "bg-[#0066cc] text-white shadow-sm"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              Thiết lập cửa hàng (6 nhóm)
            </button>
            <button
              type="button"
              onClick={() => setViewMode("raw")}
              className={`h-9 rounded-lg px-3.5 text-xs font-bold transition ${
                viewMode === "raw"
                  ? "bg-[#0066cc] text-white shadow-sm"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              Bảng tham số kỹ thuật (Key/Value · {total})
            </button>
          </div>
          <Link
            href="/admin/settings/print-templates"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
          >
            <Printer size={14} /> Mẫu in K80 / A4
          </Link>
        </div>

        {viewMode === "grouped" ? (
          <PosParameterStudio
            settingsRows={rows}
            isAdmin={isAdmin}
            withBranchParam={withBranchParam}
            onSaved={async (msg) => {
              const result = await fetchSettings(page);
              setRows(result.rows);
              setTotal(result.total);
              setNotice(msg);
            }}
          />
        ) : (
        <>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Tổng thiết lập
            </div>
            <div className="mt-2 text-2xl font-black text-slate-900">
              {total.toLocaleString("vi-VN")}
            </div>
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
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Bảo vệ chỉ ADMIN
            </div>
            <div className="mt-2 text-2xl font-black text-amber-700">
              {counts.adminLockedCount}
            </div>
          </div>
        </div>

        {/* Search + Status + Group Filter Bar */}
        <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                size={17}
              />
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

          {/* Group Filter Pills (highlighting Tích điểm & Đặt bàn) */}
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
            <span className="text-xs font-black uppercase tracking-wider text-slate-500">
              Nhóm cấu hình:
            </span>
            {GROUP_FILTER_PILLS.map((grp) => {
              const active = groupFilter === grp;
              const isLoyalty = grp === "Tích điểm";
              const isReservation = grp === "Đặt bàn";
              return (
                <button
                  key={grp}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setGroupFilter(grp);
                    setPage(1);
                  }}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-bold transition-colors ${
                    active
                      ? isLoyalty
                        ? "bg-purple-700 text-white shadow-sm"
                        : "bg-[#0066cc] text-white shadow-sm"
                      : isLoyalty
                        ? "border border-purple-200 bg-purple-50 text-purple-800 hover:bg-purple-100"
                        : isReservation
                          ? "border border-blue-200 bg-blue-50 text-[#0066cc] hover:bg-blue-100"
                          : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {isLoyalty && <Sparkles size={12} />}
                  {isReservation && <CalendarClock size={12} />}
                  <span>{grp}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Contextual Quick Guide for Loyalty & Reservation */}
        {(groupFilter === "Tích điểm" || groupFilter === "Đặt bàn") && (
          <div
            className={`flex items-start gap-2.5 rounded-lg border px-4 py-3 text-xs font-semibold ${
              groupFilter === "Tích điểm"
                ? "border-purple-200 bg-purple-50/70 text-purple-950"
                : "border-blue-200 bg-blue-50/70 text-slate-800"
            }`}
          >
            <Info
              size={16}
              className={`mt-0.5 shrink-0 ${
                groupFilter === "Tích điểm" ? "text-purple-700" : "text-[#0066cc]"
              }`}
            />
            {groupFilter === "Tích điểm" ? (
              <div className="space-y-1">
                <div className="font-black text-purple-900">
                  Hướng dẫn cấu hình Chính sách Tích điểm &amp; Nâng hạng (Loyalty)
                </div>
                <p>
                  <code>loyalty.earn_vnd_per_point</code>: số VNĐ chi tiêu để tích 1 điểm ·{" "}
                  <code>loyalty.redeem_vnd_per_point</code>: giá trị VNĐ của 1 điểm khi đổi giảm giá
                  · <code>loyalty.max_redeem_pct</code>: % tối đa hóa đơn được trừ bằng điểm ·{" "}
                  <code>loyalty.tier_thresholds</code>: JSON ngưỡng tổng chi tiêu tự động nâng hạng
                  (VD: <code>{DEFAULT_TIER_THRESHOLDS_JSON}</code>).
                </p>
              </div>
            ) : (
              <div className="space-y-1">
                <div className="font-black text-[#0066cc]">
                  Hướng dẫn cấu hình Cảnh báo Đặt bàn
                </div>
                <p>
                  <code>reservation.alert_minutes</code> quy định số phút hệ thống nhắc lễ tân / thu
                  ngân trước giờ khách đặt bàn dự kiến đến để chuẩn bị bàn và tránh xếp trùng khách
                  vãng lai.
                </p>
              </div>
            )}
          </div>
        )}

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
                    const hint = SETTING_HINTS[row.key.trim().toLowerCase()];
                    return (
                      <tr key={row.id} className="hover:bg-blue-50/40">
                        <td className="whitespace-nowrap px-4 py-3.5 align-top">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${getGroupBadgeClass(row.group)}`}
                          >
                            {row.group === "Tích điểm" && <Sparkles size={11} />}
                            {row.group === "Đặt bàn" && <CalendarClock size={11} />}
                            <span>{row.group}</span>
                          </span>
                        </td>
                        <td className="px-4 py-3.5 align-top">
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
                          {hint && (
                            <div className="mt-1 text-xs font-medium text-slate-600">
                              {hint.shortHint}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3.5 align-top">
                          {renderFormattedSettingValue(row)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 align-top">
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
                        <td className="whitespace-nowrap px-4 py-3.5 align-top">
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
        </>
        )}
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
                <div className="text-xs font-black uppercase tracking-wider text-[#0066cc]">
                  Thiết lập
                </div>
                <h2 id="setting-modal-title" className="text-xl font-black text-slate-900">
                  {modalMode === "create"
                    ? "Thêm thiết lập mới"
                    : `Cập nhật: ${editingRow?.name ?? ""}`}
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

            <form
              onSubmit={(event) => void handleSubmit(event)}
              noValidate
              className="flex flex-col overflow-y-auto"
            >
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
                    <label
                      htmlFor="setting-group"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Nhóm
                    </label>
                    <select
                      id="setting-group"
                      value={formGroup}
                      onChange={(e) => setFormGroup(e.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    >
                      {modalGroupOptions.map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="setting-status"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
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
                  <label
                    htmlFor="setting-name"
                    className="block text-xs font-bold uppercase text-slate-700"
                  >
                    Tên thiết lập <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="setting-name"
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="VD: Giá trị quy đổi 1 điểm (VNĐ)"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="setting-key"
                    className="block text-xs font-bold uppercase text-slate-700"
                  >
                    Khóa kỹ thuật (Key — để trống để tự tạo)
                  </label>
                  <input
                    id="setting-key"
                    value={formKey}
                    disabled={modalMode === "edit" && Boolean(editingRow?.adminOnly)}
                    onChange={(e) => setFormKey(e.target.value)}
                    placeholder="VD: loyalty.redeem_vnd_per_point / reservation.alert_minutes"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 font-mono text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc] disabled:bg-slate-100"
                  />
                </div>

                {activeFormHint && (
                  <div className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2.5 text-xs font-semibold text-slate-800">
                    <Info size={15} className="mt-0.5 shrink-0 text-[#0066cc]" />
                    <span>{activeFormHint.detailHint}</span>
                  </div>
                )}

                <div>
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="setting-value"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Giá trị <span className="text-rose-600">*</span>
                    </label>
                    {isTierJsonField && (
                      <button
                        type="button"
                        onClick={() => setFormValue(DEFAULT_TIER_THRESHOLDS_JSON)}
                        className="text-xs font-bold text-[#0066cc] hover:underline"
                      >
                        Điền JSON mẫu mặc định
                      </button>
                    )}
                  </div>

                  {isTierJsonField ? (
                    <div className="mt-1 space-y-2">
                      <textarea
                        id="setting-value"
                        required
                        rows={3}
                        value={formValue}
                        onChange={(e) => setFormValue(e.target.value)}
                        placeholder={DEFAULT_TIER_THRESHOLDS_JSON}
                        className="w-full rounded-lg border border-slate-300 p-3 font-mono text-xs font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                      />
                      {tierJsonPreview &&
                        (tierJsonPreview.ok ? (
                          <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5">
                            <div className="flex items-center gap-1.5 text-[11px] font-black text-emerald-800">
                              <CheckCircle2 size={13} />
                              <span>JSON hợp lệ — Xem trước ngưỡng nâng hạng:</span>
                            </div>
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {tierJsonPreview.entries.map((entry) => (
                                <span
                                  key={entry.name}
                                  className="rounded bg-white px-2 py-0.5 text-[11px] font-bold text-slate-800 ring-1 ring-emerald-200"
                                >
                                  {entry.name}: ≥ {formatVnd(entry.minSpent)}
                                </span>
                              ))}
                            </div>
                          </div>
                        ) : (
                          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
                            {tierJsonPreview.error}
                          </div>
                        ))}
                    </div>
                  ) : (
                    <input
                      id="setting-value"
                      required
                      value={formValue}
                      onChange={(e) => setFormValue(e.target.value)}
                      placeholder={
                        activeFormHint?.placeholder ?? "VD: true / 2 / Máy in bếp 01"
                      }
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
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
                <div
                  role="alert"
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                >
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
