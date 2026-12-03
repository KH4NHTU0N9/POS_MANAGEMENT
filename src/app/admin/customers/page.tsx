"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Award,
  BellRing,
  Crown,
  HandCoins,
  Loader2,
  Medal,
  Pencil,
  Save,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { ImportExcelModal } from "@/components/admin/ImportExcelModal";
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
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";
import {
  DEFAULT_LOYALTY_CONFIG,
  resolveLoyaltyConfigFromSettings,
  type LoyaltyConfig,
} from "@/lib/pos/loyalty";

type CustomerRow = {
  id: string;
  branchId: string;
  code: string;
  name: string;
  phone: string;
  email?: string | null;
  birthday?: string | null;
  address?: string | null;
  taxCode?: string | null;
  customerType?: "INDIVIDUAL" | "COMPANY";
  group: string;
  points: number;
  debt: number;
  creditLimit?: number | null;
  debtDueDate?: string | null;
  isOverCreditLimit?: boolean;
  isDebtOverdue?: boolean;
  isDebtDueSoon?: boolean;
  status: string;
};

type CustomerExcelRow = {
  code: string;
  name: string;
  phone?: string;
  email?: string;
  birthday?: string;
  address?: string;
  taxCode?: string;
  customerType?: string;
  group?: string;
  creditLimit?: number;
  debtDueDate?: string;
};

const CUSTOMER_EXCEL_COLUMNS: readonly ExcelColumnDef<CustomerExcelRow>[] = [
  { key: "code", header: "Mã khách hàng", required: true, width: 16 },
  { key: "name", header: "Tên khách hàng", required: true, width: 24 },
  { key: "phone", header: "Số điện thoại", width: 16 },
  { key: "email", header: "Email", width: 22 },
  { key: "birthday", header: "Ngày sinh (YYYY-MM-DD)", width: 20 },
  { key: "address", header: "Địa chỉ", width: 28 },
  { key: "taxCode", header: "Mã số thuế", width: 16 },
  {
    key: "customerType",
    header: "Loại khách (INDIVIDUAL/COMPANY)",
    type: "enum",
    enumValues: ["INDIVIDUAL", "COMPANY"],
    defaultValue: "INDIVIDUAL",
    width: 22,
  },
  { key: "group", header: "Hạng khách", defaultValue: "Thường", width: 14 },
  { key: "creditLimit", header: "Hạn mức nợ (VNĐ)", type: "integer", width: 18 },
  { key: "debtDueDate", header: "Hạn trả nợ (YYYY-MM-DD)", width: 20 },
];

type CustomerSummary = {
  totalCount: number;
  totalPoints: number;
  totalDebt: number;
};

type TierFilter = "Tất cả" | "Thường" | "Bạc" | "Vàng" | "VIP";

const TIER_FILTERS: readonly TierFilter[] = ["Tất cả", "Thường", "Bạc", "Vàng", "VIP"];
const GROUPS = ["Thường", "Bạc", "Vàng", "VIP", "Đối tác"] as const;
const STATUSES = ["Đang phục vụ", "Tạm ngừng"] as const;
const PAGE_SIZE = 50;
const TIER_FETCH_LIMIT = 200;

function normalizeGroup(group: string): string {
  return group.trim().toLowerCase();
}

function getTierBadgeMeta(group: string): {
  className: string;
  icon: "crown" | "award" | "medal" | null;
} {
  const norm = normalizeGroup(group);
  if (norm === "vip") {
    return {
      className:
        "border border-purple-200 bg-gradient-to-r from-purple-100 to-amber-100 text-purple-900",
      icon: "crown",
    };
  }
  if (norm === "vàng" || norm === "vang") {
    return {
      className: "border border-amber-300 bg-amber-100 text-amber-900",
      icon: "award",
    };
  }
  if (norm === "bạc" || norm === "bac") {
    return {
      className: "border border-slate-300 bg-slate-200 text-slate-800",
      icon: "medal",
    };
  }
  if (norm === "thường" || norm === "thuong") {
    return {
      className: "border border-sky-200 bg-sky-50 text-sky-800",
      icon: null,
    };
  }
  if (norm === "đối tác" || norm === "doi tac") {
    return {
      className: "border border-indigo-200 bg-indigo-50 text-indigo-800",
      icon: null,
    };
  }
  return {
    className: "border border-slate-200 bg-slate-100 text-slate-700",
    icon: null,
  };
}

function getTierPillActiveClass(tier: TierFilter): string {
  switch (tier) {
    case "VIP":
      return "bg-purple-700 text-white shadow-sm";
    case "Vàng":
      return "bg-amber-600 text-white shadow-sm";
    case "Bạc":
      return "bg-slate-700 text-white shadow-sm";
    case "Thường":
      return "bg-sky-600 text-white shadow-sm";
    default:
      return "bg-[#0066cc] text-white shadow-sm";
  }
}

function formatShortThreshold(vnd: number): string {
  if (vnd >= 1_000_000) {
    return `${(vnd / 1_000_000).toFixed(1).replace(/\.0$/, "")}tr`;
  }
  if (vnd >= 1_000) {
    return `${Math.round(vnd / 1_000)}k`;
  }
  return `${vnd}đ`;
}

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
  const [loyaltyConfig, setLoyaltyConfig] = useState<LoyaltyConfig>(DEFAULT_LOYALTY_CONFIG);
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
  const [tierFilter, setTierFilter] = useState<TierFilter>("Tất cả");
  const [statusFilter, setStatusFilter] = useState("Tất cả");
  const [onlyDebt, setOnlyDebt] = useState(false);
  const [typeFilter, setTypeFilter] = useState<"ALL" | "INDIVIDUAL" | "COMPANY">("ALL");
  const [advAddress, setAdvAddress] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerRow | null>(null);

  const pageScope = `${effectiveBranchId ?? ""}|${tierFilter}|${statusFilter}|${onlyDebt ? "1" : "0"}|${query.trim()}`;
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
  const [formEmail, setFormEmail] = useState("");
  const [formBirthday, setFormBirthday] = useState("");
  const [formAddress, setFormAddress] = useState("");
  const [formTaxCode, setFormTaxCode] = useState("");
  const [formCustomerType, setFormCustomerType] = useState<"INDIVIDUAL" | "COMPANY">("INDIVIDUAL");
  const [formGroup, setFormGroup] = useState("Thường");
  const [formPoints, setFormPoints] = useState("0");
  const [formDebt, setFormDebt] = useState("0");
  const [formCreditLimit, setFormCreditLimit] = useState("");
  const [formDebtDueDate, setFormDebtDueDate] = useState("");
  const [formStatus, setFormStatus] = useState("Đang phục vụ");
  const [formReason, setFormReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Excel import + debt alerts reminder
  const [importOpen, setImportOpen] = useState(false);
  const [debtAlertSummary, setDebtAlertSummary] = useState<{
    overLimitCount: number;
    overdueCount: number;
    dueSoonCount: number;
  }>({ overLimitCount: 0, overdueCount: 0, dueSoonCount: 0 });
  const [remindingRow, setRemindingRow] = useState<CustomerRow | null>(null);
  const [remindChannel, setRemindChannel] = useState<"ZALO_ZNS" | "SMS" | "EMAIL">("ZALO_ZNS");
  const [reminding, setReminding] = useState(false);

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

  // Fetch branch loyalty config from /api/admin/settings (falls back cleanly to DEFAULT_LOYALTY_CONFIG)
  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function loadLoyaltySettings() {
      try {
        const url = withBranchParam(
          `/api/admin/settings?group=${encodeURIComponent("Tích điểm")}&pageSize=50`,
        );
        const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
        if (!res.ok) {
          if (alive) setLoyaltyConfig(DEFAULT_LOYALTY_CONFIG);
          return;
        }
        const data = (await res.json()) as {
          rows?: Array<{ key?: string; value?: string; enabled?: boolean }>;
        };
        if (!alive) return;
        const normalized = (Array.isArray(data.rows) ? data.rows : []).map((row) => ({
          key: String(row.key ?? ""),
          value: String(row.value ?? ""),
          enabled: Boolean(row.enabled),
        }));
        setLoyaltyConfig(resolveLoyaltyConfigFromSettings(normalized));
      } catch {
        if (alive && !controller.signal.aborted) {
          setLoyaltyConfig(DEFAULT_LOYALTY_CONFIG);
        }
      }
    }

    void loadLoyaltySettings();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [effectiveBranchId, withBranchParam]);

  const fetchCustomers = useCallback(
    async (targetPage: number, signal?: AbortSignal) => {
      const isTierFiltered = tierFilter !== "Tất cả";
      const params = new URLSearchParams({
        page: isTierFiltered ? "1" : String(targetPage),
        pageSize: isTierFiltered ? String(TIER_FETCH_LIMIT) : String(PAGE_SIZE),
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
        email: c.email ?? null,
        birthday: c.birthday ?? null,
        address: c.address ?? null,
        taxCode: c.taxCode ?? null,
        customerType: c.customerType ?? "INDIVIDUAL",
        group: String(c.group ?? "Thường"),
        points: Math.round(toNumber(c.points, 0)),
        debt: Math.round(toNumber(c.debt, 0)),
        creditLimit: c.creditLimit ?? null,
        debtDueDate: c.debtDueDate ?? null,
        isOverCreditLimit: Boolean(c.isOverCreditLimit),
        isDebtOverdue: Boolean(c.isDebtOverdue),
        isDebtDueSoon: Boolean(c.isDebtDueSoon),
        status: String(c.status ?? "Đang phục vụ"),
      }));

      void fetch(withBranchParam("/api/admin/customers/debt-alerts"), { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { summary?: { overLimitCount?: number; overdueCount?: number; dueSoonCount?: number } } | null) => {
          if (d?.summary) {
            setDebtAlertSummary({
              overLimitCount: d.summary.overLimitCount ?? 0,
              overdueCount: d.summary.overdueCount ?? 0,
              dueSoonCount: d.summary.dueSoonCount ?? 0,
            });
          }
        })
        .catch(() => {});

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
    [onlyDebt, query, statusFilter, tierFilter, withBranchParam],
  );

  const isTierFiltered = tierFilter !== "Tất cả";
  const apiPage = isTierFiltered ? 1 : page;

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function load() {
      try {
        const result = await fetchCustomers(apiPage, controller.signal);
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
  }, [apiPage, effectiveBranchId, fetchCustomers]);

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

  const tierFilteredRows = useMemo(() => {
    if (!isTierFiltered) return rows;
    const target = normalizeGroup(tierFilter);
    return rows.filter((row) => normalizeGroup(row.group) === target);
  }, [isTierFiltered, rows, tierFilter]);

  const visibleRows = useMemo(() => {
    if (!isTierFiltered) return rows;
    const start = (page - 1) * PAGE_SIZE;
    return tierFilteredRows.slice(start, start + PAGE_SIZE);
  }, [isTierFiltered, page, rows, tierFilteredRows]);

  const effectiveTotal = isTierFiltered ? tierFilteredRows.length : total;
  const totalPages = Math.max(1, Math.ceil(effectiveTotal / PAGE_SIZE));

  const displaySummary = useMemo(() => {
    if (!isTierFiltered) {
      return summary;
    }
    return {
      totalCount: tierFilteredRows.length,
      totalPoints: tierFilteredRows.reduce((sum, r) => sum + r.points, 0),
      totalDebt: tierFilteredRows.reduce((sum, r) => sum + r.debt, 0),
    };
  }, [isTierFiltered, summary, tierFilteredRows]);

  const vipGoldStats = useMemo(() => {
    const source = isTierFiltered ? tierFilteredRows : rows;
    let vipCount = 0;
    let goldCount = 0;
    for (const row of source) {
      const norm = normalizeGroup(row.group);
      if (norm === "vip") vipCount += 1;
      else if (norm === "vàng" || norm === "vang") goldCount += 1;
    }
    return {
      vipCount,
      goldCount,
      vipGoldCount: vipCount + goldCount,
      isPartialPage: !isTierFiltered && total > rows.length,
    };
  }, [isTierFiltered, rows, tierFilteredRows, total]);

  const redeemRate = loyaltyConfig.redeemVndPerPoint;

  const modalGroupOptions = useMemo(() => {
    const base: string[] = [...GROUPS];
    if (formGroup && !base.includes(formGroup)) {
      base.push(formGroup);
    }
    return base;
  }, [formGroup]);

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
    setFormEmail("");
    setFormBirthday("");
    setFormAddress("");
    setFormTaxCode("");
    setFormCustomerType("INDIVIDUAL");
    setFormGroup("Thường");
    setFormPoints("0");
    setFormDebt("0");
    setFormCreditLimit("");
    setFormDebtDueDate("");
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
    setFormEmail(row.email ?? "");
    setFormBirthday(row.birthday ?? "");
    setFormAddress(row.address ?? "");
    setFormTaxCode(row.taxCode ?? "");
    setFormCustomerType(row.customerType ?? "INDIVIDUAL");
    setFormGroup(row.group);
    setFormPoints(String(row.points));
    setFormDebt(String(row.debt));
    setFormCreditLimit(row.creditLimit !== null && row.creditLimit !== undefined ? String(row.creditLimit) : "");
    setFormDebtDueDate(row.debtDueDate ?? "");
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
        email: formEmail.trim() || null,
        birthday: formBirthday.trim() || null,
        address: formAddress.trim() || null,
        taxCode: formTaxCode.trim() || null,
        customerType: formCustomerType,
        group: formGroup,
        creditLimit:
          formCreditLimit.trim() === ""
            ? null
            : Math.max(0, Math.round(Number(formCreditLimit) || 0)),
        debtDueDate: formDebtDueDate.trim() || null,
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
      setSettleError(
        `Số tiền thu không được vượt quá dư nợ hiện tại (${formatVnd(settlingRow.debt)}).`,
      );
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
    const exportList = isTierFiltered ? tierFilteredRows : rows;
    const headers = [
      "Mã khách",
      "Tên khách",
      "Số điện thoại",
      "Hạng / Nhóm khách",
      "Điểm tích lũy",
      "Giá trị điểm ước tính (VND)",
      "Công nợ (VND)",
      "Trạng thái",
    ];
    const dataRows = exportList.map((r) => [
      r.code,
      r.name,
      r.phone,
      r.group,
      r.points,
      r.points * redeemRate,
      r.debt,
      r.status,
    ]);
    const csv = buildCsv(headers, dataRows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `khach-hang-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${exportList.length} khách hàng ra CSV.`);
  }

  async function exportExcel() {
    const exportList = isTierFiltered ? tierFilteredRows : rows;
    const cols: ExcelColumnDef<CustomerRow>[] = [
      { key: "code", header: "Mã khách hàng", width: 16 },
      { key: "name", header: "Tên khách hàng", width: 24 },
      { key: "phone", header: "Số điện thoại", width: 16 },
      { key: "email", header: "Email", width: 22, transform: (r) => r.email ?? "" },
      { key: "birthday", header: "Ngày sinh", width: 14, transform: (r) => r.birthday ?? "" },
      { key: "address", header: "Địa chỉ", width: 28, transform: (r) => r.address ?? "" },
      { key: "taxCode", header: "Mã số thuế", width: 16, transform: (r) => r.taxCode ?? "" },
      { key: "group", header: "Hạng khách", width: 14 },
      { key: "points", header: "Điểm tích lũy", type: "integer", width: 14 },
      { key: "debt", header: "Công nợ (VNĐ)", type: "number", width: 18 },
      { key: "creditLimit", header: "Hạn mức nợ (VNĐ)", type: "number", width: 18, transform: (r) => r.creditLimit ?? "" },
      { key: "debtDueDate", header: "Hạn trả nợ", width: 14, transform: (r) => r.debtDueDate ?? "" },
      { key: "status", header: "Trạng thái", width: 16 },
    ];
    const bytes = await exportWorkbookBuffer({
      sheetName: "Khách hàng",
      columns: cols,
      rows: exportList,
    });
    downloadWorkbookBuffer(`khach-hang-${getVnDateKey()}.xlsx`, bytes);
    setNotice(`Đã xuất ${exportList.length} khách hàng ra Excel.`);
  }

  async function handleImportCustomers(validRows: CustomerExcelRow[]) {
    const res = await fetch(withBranchParam("/api/admin/customers"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ importRows: validRows }),
    });
    if (!res.ok) {
      throw new Error(await extractError(res, "Không thể nhập danh sách khách hàng"));
    }
    const body = (await res.json()) as { createdCount?: number; updatedCount?: number };
    const result = await fetchCustomers(page);
    setRows(result.rows);
    setTotal(result.total);
    setSummary(result.summary);
    const msg = `Đã nhập Excel: ${body.createdCount ?? 0} thêm mới, ${body.updatedCount ?? 0} cập nhật.`;
    setNotice(msg);
    return { message: msg };
  }

  async function handleSendDebtReminder(e: React.FormEvent) {
    e.preventDefault();
    if (!remindingRow || reminding) return;
    setReminding(true);
    try {
      const res = await fetch(withBranchParam("/api/admin/customers/debt-alerts"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerId: remindingRow.id,
          channel: remindChannel,
        }),
      });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể gửi nhắc nợ"));
      }
      const data = (await res.json()) as { messagePreview?: string };
      setNotice(`Đã gửi nhắc nợ qua ${remindChannel} cho ${remindingRow.name}: "${data.messagePreview ?? ""}"`);
      setRemindingRow(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Lỗi gửi nhắc nợ");
    } finally {
      setReminding(false);
    }
  }

  const parsedFormPoints = Math.max(0, Math.floor(Number(formPoints) || 0));

  const displayedCustomerRows = useMemo(() => {
    const addrQ = advAddress.trim().toLowerCase();
    return visibleRows.filter((row) => {
      if (typeFilter !== "ALL" && (row.customerType ?? "INDIVIDUAL") !== typeFilter) return false;
      if (addrQ) {
        const hay = `${row.email ?? ""} ${row.taxCode ?? ""} ${row.address ?? ""}`.toLowerCase();
        if (!hay.includes(addrQ)) return false;
      }
      return true;
    });
  }, [advAddress, typeFilter, visibleRows]);

  const activeFilterCount =
    (tierFilter !== "Tất cả" ? 1 : 0) +
    (statusFilter !== "Tất cả" ? 1 : 0) +
    (onlyDebt ? 1 : 0) +
    (typeFilter !== "ALL" ? 1 : 0) +
    (advAddress.trim() ? 1 : 0);

  const customerColumns: KiotColumnDef<CustomerRow>[] = useMemo(
    () => [
      {
        key: "code",
        label: "Mã KH",
        hideable: false,
        render: (row) => <span className="font-mono text-xs font-bold text-slate-800">{row.code}</span>,
      },
      {
        key: "name",
        label: "Khách hàng",
        hideable: false,
        render: (row) => (
          <div>
            <div className="font-bold text-slate-900">{row.name}</div>
            {row.customerType === "COMPANY" && (
              <div className="text-[10px] font-bold text-[#0066cc]">
                Công ty{row.taxCode ? ` · MST: ${row.taxCode}` : ""}
              </div>
            )}
          </div>
        ),
      },
      {
        key: "phone",
        label: "Điện thoại",
        render: (row) => <span className="tabular-nums text-slate-700">{row.phone || "—"}</span>,
      },
      {
        key: "group",
        label: "Hạng thành viên",
        render: (row) => {
          const badge = getTierBadgeMeta(row.group);
          return (
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-black ${badge.className}`}
            >
              {badge.icon === "crown" && <Crown size={11} />}
              {badge.icon === "award" && <Award size={11} />}
              {badge.icon === "medal" && <Medal size={11} />}
              <span>{row.group}</span>
            </span>
          );
        },
      },
      {
        key: "points",
        label: "Điểm tích lũy",
        align: "right",
        render: (row) => (
          <div className="tabular-nums">
            <div className="font-black text-slate-900">{row.points.toLocaleString("vi-VN")}</div>
            <div className="text-[10px] font-bold text-emerald-700">
              &approx; {formatVnd(row.points * redeemRate)}
            </div>
          </div>
        ),
      },
      {
        key: "debt",
        label: "Nợ cần thu",
        align: "right",
        render: (row) => (
          <div className="tabular-nums">
            <div className={row.debt > 0 ? "font-black text-amber-700" : "font-semibold text-slate-500"}>
              {formatVnd(row.debt)}
            </div>
            {(row.isOverCreditLimit || row.isDebtOverdue) && (
              <span className="rounded bg-rose-100 px-1 py-0.5 text-[10px] font-bold text-rose-700">
                {row.isDebtOverdue ? "Quá hạn" : "Vượt HM"}
              </span>
            )}
          </div>
        ),
      },
      {
        key: "status",
        label: "Trạng thái",
        render: (row) => (
          <span
            className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-bold ${
              row.status === "Đang phục vụ"
                ? "bg-emerald-100 text-emerald-800"
                : "bg-rose-100 text-rose-800"
            }`}
          >
            {row.status}
          </span>
        ),
      },
    ],
    [redeemRate],
  );

  return (
    <AppShell
      title="Khách hàng"
      subtitle="Quản lý hồ sơ khách hàng, phân hạng Loyalty, giá trị quy đổi điểm và thu hồi công nợ có hạch toán sổ quỹ."
    >
      <div className="space-y-3">
        {(debtAlertSummary.overLimitCount > 0 ||
          debtAlertSummary.overdueCount > 0 ||
          debtAlertSummary.dueSoonCount > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-900">
            <div className="flex flex-wrap items-center gap-2">
              <AlertTriangle size={15} className="shrink-0 text-amber-600" />
              <span className="font-black">Cảnh báo công nợ:</span>
              {debtAlertSummary.overLimitCount > 0 && (
                <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-800">
                  {debtAlertSummary.overLimitCount} vượt hạn mức
                </span>
              )}
              {debtAlertSummary.overdueCount > 0 && (
                <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-800">
                  {debtAlertSummary.overdueCount} quá hạn trả
                </span>
              )}
              {debtAlertSummary.dueSoonCount > 0 && (
                <span className="rounded-full bg-amber-200/70 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                  {debtAlertSummary.dueSoonCount} sắp đến hạn (&le; 7 ngày)
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setOnlyDebt(true)}
              className="rounded-md bg-amber-700 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-amber-800"
            >
              Lọc khách còn nợ
            </button>
          </div>
        )}

        <KiotWorkspaceLayout<CustomerRow>
          storageKey="admin_customers"
          defaultDensity="compact"
          summaryStrip={
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                <span>
                  <span className="text-slate-500">Tổng khách:</span>{" "}
                  <strong className="text-slate-900">
                    {displaySummary.totalCount.toLocaleString("vi-VN")}
                  </strong>
                </span>
                <span>
                  <span className="text-slate-500">VIP / Vàng:</span>{" "}
                  <strong className="text-purple-700">
                    {vipGoldStats.vipCount} VIP · {vipGoldStats.goldCount} Vàng
                  </strong>
                </span>
                <span>
                  <span className="text-slate-500">Điểm lưu hành:</span>{" "}
                  <strong className="text-[#0066cc]">
                    {displaySummary.totalPoints.toLocaleString("vi-VN")} (~
                    {formatVnd(displaySummary.totalPoints * redeemRate)})
                  </strong>
                </span>
                <span>
                  <span className="text-slate-500">Nợ phải thu (TK 131):</span>{" "}
                  <strong className="text-amber-700">{formatVnd(displaySummary.totalDebt)}</strong>
                </span>
              </div>
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-purple-800">
                <Sparkles size={12} /> 1đ/{formatShortThreshold(loyaltyConfig.earnVndPerPoint)} · Đổi{" "}
                {formatVnd(redeemRate)}/đ
              </span>
            </div>
          }
          alerts={
            <>
              {loadError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800"
                >
                  <div className="flex items-center gap-2">
                    <AlertCircle size={16} className="shrink-0" />
                    <span>{loadError}</span>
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
              {notice && !loadError && (
                <div
                  role="status"
                  className="flex items-center justify-between rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-xs font-semibold text-[#0066cc]"
                >
                  <span>{notice}</span>
                  <button
                    type="button"
                    onClick={() => setNotice(null)}
                    aria-label="Đóng thông báo"
                    className="rounded p-1 text-[#0066cc] hover:bg-blue-100"
                  >
                    <X size={14} />
                  </button>
                </div>
              )}
            </>
          }
          filters={
            <div className="space-y-3">
              <div>
                <label className="mb-1.5 block text-xs font-bold text-slate-700">
                  Hạng thành viên
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {TIER_FILTERS.map((tier) => {
                    const active = tierFilter === tier;
                    return (
                      <button
                        key={tier}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setTierFilter(tier);
                          setPage(1);
                        }}
                        className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-bold transition ${
                          active
                            ? getTierPillActiveClass(tier)
                            : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                        }`}
                      >
                        {tier === "VIP" && <Crown size={11} />}
                        {tier === "Vàng" && <Award size={11} />}
                        {tier === "Bạc" && <Medal size={11} />}
                        <span>{tier}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Trạng thái</label>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800"
                >
                  <option value="Tất cả">Tất cả trạng thái</option>
                  {STATUSES.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Loại khách hàng</label>
                <select
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value as "ALL" | "INDIVIDUAL" | "COMPANY")}
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800"
                >
                  <option value="ALL">Cá nhân &amp; Doanh nghiệp</option>
                  <option value="INDIVIDUAL">Khách cá nhân</option>
                  <option value="COMPANY">Công ty (Xuất VAT)</option>
                </select>
              </div>

              <label className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-2 text-xs font-bold text-amber-900">
                <input
                  type="checkbox"
                  checked={onlyDebt}
                  onChange={(e) => setOnlyDebt(e.target.checked)}
                />
                Chỉ lọc khách còn công nợ
              </label>
            </div>
          }
          showAllTimeButton
          onAllTimeFilter={() => {
            setOnlyDebt(false);
            setTierFilter("Tất cả");
            setStatusFilter("Tất cả");
            setTypeFilter("ALL");
          }}
          activeFilterCount={activeFilterCount}
          onResetFilters={() => {
            setQuery("");
            setTierFilter("Tất cả");
            setStatusFilter("Tất cả");
            setOnlyDebt(false);
            setTypeFilter("ALL");
            setAdvAddress("");
            setPage(1);
          }}
          searchValue={query}
          onSearchChange={(val) => {
            setQuery(val);
            setPage(1);
          }}
          searchPlaceholder="Tìm mã khách, họ tên, số điện thoại, nhóm..."
          advancedSearch={
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-600">
                Lọc nâng cao theo Email / Mã số thuế / Địa chỉ
              </label>
              <input
                value={advAddress}
                onChange={(e) => setAdvAddress(e.target.value)}
                placeholder="VD: @gmail.com, MST 031..., Quận 1..."
                className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
              />
            </div>
          }
          onRefresh={() => void handleRefresh()}
          refreshing={refreshing}
          onCreate={openCreate}
          createLabel="Thêm khách hàng"
          onImportExcel={() => setImportOpen(true)}
          onExportExcel={() => void exportExcel()}
          onExportCsv={exportCsv}
          columns={customerColumns}
          rows={displayedCustomerRows}
          rowKey={(row) => row.id}
          loading={loading}
          emptyMessage="Chưa có khách hàng nào phù hợp."
          onRowClick={(row) => setSelectedCustomer(row)}
          renderActions={(row) => (
            <div
              className="flex items-center justify-end gap-1"
              onClick={(e) => e.stopPropagation()}
            >
              {row.debt > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => openSettle(row)}
                    className="inline-flex h-7 items-center gap-1 rounded bg-emerald-100 px-2 text-[11px] font-bold text-emerald-800 hover:bg-emerald-200"
                  >
                    <HandCoins size={12} /> Thu nợ
                  </button>
                  <button
                    type="button"
                    onClick={() => setRemindingRow(row)}
                    title="Nhắc nợ khách hàng"
                    className="inline-flex h-7 items-center gap-1 rounded bg-amber-100 px-2 text-[11px] font-bold text-amber-900 hover:bg-amber-200"
                  >
                    <BellRing size={12} />
                  </button>
                </>
              )}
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

          {/* Tier Filter Pills */}
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
            <span className="text-xs font-black uppercase tracking-wider text-slate-500">
              Hạng thành viên:
            </span>
            {TIER_FILTERS.map((tier) => {
              const active = tierFilter === tier;
              return (
                <button
                  key={tier}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setTierFilter(tier);
                    setPage(1);
                  }}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-black transition-colors ${
                    active
                      ? getTierPillActiveClass(tier)
                      : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {tier === "VIP" && <Crown size={12} />}
                  {tier === "Vàng" && <Award size={12} />}
                  {tier === "Bạc" && <Medal size={12} />}
                  <span>{tier}</span>
                </button>
              );
            })}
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
                  <th className="whitespace-nowrap px-4 py-3 font-black">Hạng thành viên</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">
                    Điểm &amp; Quy đổi VNĐ
                  </th>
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
                ) : visibleRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-12 text-center text-sm font-semibold text-slate-600">
                      Chưa có khách hàng nào phù hợp.
                    </td>
                  </tr>
                ) : (
                  visibleRows.map((row) => {
                    const badge = getTierBadgeMeta(row.group);
                    const pointsVnd = row.points * redeemRate;
                    return (
                      <tr key={row.id} className="hover:bg-blue-50/40">
                        <td className="whitespace-nowrap px-4 py-3.5 font-mono text-xs font-bold text-slate-800">
                          {row.code}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 font-bold text-slate-900">
                          {row.name}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-slate-700">
                          {row.phone || "—"}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-black ${badge.className}`}
                          >
                            {badge.icon === "crown" && <Crown size={12} />}
                            {badge.icon === "award" && <Award size={12} />}
                            {badge.icon === "medal" && <Medal size={12} />}
                            <span>{row.group}</span>
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-right tabular-nums">
                          <div className="font-black text-slate-900">
                            {row.points.toLocaleString("vi-VN")}{" "}
                            <span className="text-xs font-semibold text-slate-500">điểm</span>
                          </div>
                          <div className="text-xs font-bold text-emerald-700">
                            ≈ {formatVnd(pointsVnd)}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-right font-black tabular-nums text-amber-700">
                          <div>{formatVnd(row.debt)}</div>
                          {(row.isOverCreditLimit || row.isDebtOverdue || row.isDebtDueSoon) && (
                            <div className="mt-0.5 flex flex-wrap justify-end gap-1">
                              {row.isOverCreditLimit && (
                                <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                                  Vượt HM
                                </span>
                              )}
                              {row.isDebtOverdue && (
                                <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                                  Quá hạn
                                </span>
                              )}
                              {!row.isDebtOverdue && row.isDebtDueSoon && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                                  Sắp hạn
                                </span>
                              )}
                            </div>
                          )}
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
                              <>
                                <button
                                  type="button"
                                  onClick={() => openSettle(row)}
                                  className="inline-flex h-8 items-center gap-1 rounded-md bg-emerald-100 px-2.5 text-xs font-bold text-emerald-800 hover:bg-emerald-200"
                                >
                                  <HandCoins size={13} />
                                  Thu nợ
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRemindingRow(row)}
                                  title="Nhắc nợ khách hàng"
                                  className="inline-flex h-8 items-center gap-1 rounded-md bg-amber-100 px-2.5 text-xs font-bold text-amber-900 hover:bg-amber-200"
                                >
                                  <BellRing size={13} />
                                  Nhắc nợ
                                </button>
                              </>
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
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs font-bold text-slate-700">
            <span>
              Trang {page} / {totalPages} · Tổng {effectiveTotal.toLocaleString("vi-VN")} khách hàng
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1 || loading || refreshing}
                onClick={() => {
                  if (!isTierFiltered) setRefreshing(true);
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
                  if (!isTierFiltered) setRefreshing(true);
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
        >
          <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <div className="text-xs font-black uppercase tracking-wider text-[#0066cc]">
                  Khách hàng
                </div>
                <h2 id="customer-modal-title" className="text-xl font-black text-slate-900">
                  {modalMode === "create"
                    ? "Thêm khách hàng mới"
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

                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <label
                      htmlFor="cust-code"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Mã khách <span className="text-rose-600">*</span>
                    </label>
                    <input
                      id="cust-code"
                      required
                      value={formCode}
                      onChange={(e) => setFormCode(e.target.value)}
                      placeholder="KH001"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="cust-name"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Tên khách hàng <span className="text-rose-600">*</span>
                    </label>
                    <input
                      id="cust-name"
                      required
                      value={formName}
                      onChange={(e) => setFormName(e.target.value)}
                      placeholder="Nguyễn Minh Anh"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="cust-phone"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Số điện thoại
                    </label>
                    <input
                      id="cust-phone"
                      value={formPhone}
                      onChange={(e) => setFormPhone(e.target.value)}
                      placeholder="0901000001"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="cust-group"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Hạng / Nhóm khách
                    </label>
                    <select
                      id="cust-group"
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
                      htmlFor="cust-points"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Điểm tích lũy
                    </label>
                    <input
                      id="cust-points"
                      type="number"
                      min={0}
                      step={1}
                      value={formPoints}
                      onChange={(e) => setFormPoints(e.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                    <p className="mt-1 text-[11px] font-bold text-emerald-700">
                      Giá trị quy đổi ước tính: ≈ {formatVnd(parsedFormPoints * redeemRate)}
                    </p>
                  </div>
                  <div>
                    <label
                      htmlFor="cust-debt"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Công nợ (VND)
                    </label>
                    <input
                      id="cust-debt"
                      type="number"
                      min={0}
                      step={1000}
                      value={formDebt}
                      onChange={(e) => setFormDebt(e.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="cust-email"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Email
                    </label>
                    <input
                      id="cust-email"
                      type="email"
                      value={formEmail}
                      onChange={(e) => setFormEmail(e.target.value)}
                      placeholder="khachhang@email.com"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="cust-birthday"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Ngày sinh
                    </label>
                    <input
                      id="cust-birthday"
                      type="date"
                      value={formBirthday}
                      onChange={(e) => setFormBirthday(e.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="cust-type"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Loại khách
                    </label>
                    <select
                      id="cust-type"
                      value={formCustomerType}
                      onChange={(e) =>
                        setFormCustomerType(e.target.value as "INDIVIDUAL" | "COMPANY")
                      }
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    >
                      <option value="INDIVIDUAL">Cá nhân</option>
                      <option value="COMPANY">Công ty / Doanh nghiệp</option>
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="cust-tax-code"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Mã số thuế
                    </label>
                    <input
                      id="cust-tax-code"
                      value={formTaxCode}
                      onChange={(e) => setFormTaxCode(e.target.value)}
                      placeholder="031xxxxxxx"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label
                      htmlFor="cust-address"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Địa chỉ
                    </label>
                    <input
                      id="cust-address"
                      value={formAddress}
                      onChange={(e) => setFormAddress(e.target.value)}
                      placeholder="Số nhà, đường, quận/huyện, tỉnh/thành..."
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="cust-credit-limit"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Hạn mức công nợ (VND)
                    </label>
                    <input
                      id="cust-credit-limit"
                      type="number"
                      min={0}
                      step={50000}
                      value={formCreditLimit}
                      onChange={(e) => setFormCreditLimit(e.target.value)}
                      placeholder="Không giới hạn"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="cust-debt-due"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Ngày hạn trả nợ
                    </label>
                    <input
                      id="cust-debt-due"
                      type="date"
                      value={formDebtDueDate}
                      onChange={(e) => setFormDebtDueDate(e.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label
                      htmlFor="cust-status"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Trạng thái
                    </label>
                    <select
                      id="cust-status"
                      value={formStatus}
                      onChange={(e) => setFormStatus(e.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    >
                      {STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {editFinancialChanged && (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 p-3.5">
                    <label
                      htmlFor="cust-reason"
                      className="block text-xs font-black uppercase text-amber-900"
                    >
                      Lý do điều chỉnh điểm / công nợ{" "}
                      <span className="text-rose-600">* (Bắt buộc)</span>
                    </label>
                    <p className="mt-0.5 text-xs font-medium text-amber-800">
                      Hệ thống ghi nhận nhật ký kiểm toán. Nếu giảm công nợ, phiếu thu &amp; bút
                      toán TK 1111/131 sẽ được tạo tự động.
                    </p>
                    <input
                      id="cust-reason"
                      required
                      value={formReason}
                      onChange={(e) => setFormReason(e.target.value)}
                      placeholder="VD: Đối soát công nợ cuối tháng / Cộng điểm bù lỗi POS"
                      className="mt-2 h-10 w-full rounded-lg border border-amber-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                )}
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
                  {saving ? "Đang lưu..." : "Lưu khách hàng"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {settlingRow && (
        <div
          className="fixed inset-0 z-[105] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settle-debt-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !settling) {
              setSettlingRow(null);
              setSettleError(null);
            }
          }}
        >
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <div className="text-xs font-bold uppercase text-emerald-700">Thu hồi công nợ</div>
                <h2 id="settle-debt-title" className="text-lg font-black text-slate-900">
                  {settlingRow.name} ({settlingRow.code})
                </h2>
              </div>
              <button
                type="button"
                disabled={settling}
                onClick={() => {
                  setSettlingRow(null);
                  setSettleError(null);
                }}
                aria-label="Đóng hộp thoại thu công nợ"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>
            <form onSubmit={(event) => void handleSettleDebt(event)} noValidate>
              <div className="space-y-3.5 p-5">
                <div className="rounded-lg bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-900">
                  Dư nợ hiện tại:{" "}
                  <strong className="text-sm font-black">{formatVnd(settlingRow.debt)}</strong>
                </div>

                {settleError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                  >
                    {settleError}
                  </div>
                )}

                <div>
                  <label
                    htmlFor="settle-amount"
                    className="block text-xs font-bold uppercase text-slate-700"
                  >
                    Số tiền thu (VND) <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="settle-amount"
                    type="number"
                    min={1}
                    max={settlingRow.debt}
                    step={1000}
                    required
                    value={settleAmount}
                    onChange={(e) => setSettleAmount(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="settle-method"
                    className="block text-xs font-bold uppercase text-slate-700"
                  >
                    Hình thức thu
                  </label>
                  <select
                    id="settle-method"
                    value={settleMethod}
                    onChange={(e) => setSettleMethod(e.target.value as typeof settleMethod)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  >
                    <option value="CASH">Tiền mặt (TK 1111)</option>
                    <option value="TRANSFER">Chuyển khoản (TK 1121)</option>
                    <option value="VIETQR">VietQR (TK 1121)</option>
                    <option value="CARD">Thẻ (TK 1121)</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="settle-reason"
                    className="block text-xs font-bold uppercase text-slate-700"
                  >
                    Diễn giải / Lý do <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="settle-reason"
                    required
                    value={settleReason}
                    onChange={(e) => setSettleReason(e.target.value)}
                    placeholder="VD: Khách chuyển khoản tất toán công nợ"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
                <button
                  type="button"
                  disabled={settling}
                  onClick={() => {
                    setSettlingRow(null);
                    setSettleError(null);
                  }}
                  className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={settling}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-emerald-600 px-4 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {settling ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : (
                    <HandCoins size={16} />
                  )}
                  {settling ? "Đang ghi sổ..." : "Xác nhận thu nợ"}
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
          aria-labelledby="customer-delete-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !deleting) {
              setDeletingRow(null);
              setDeleteError(null);
            }
          }}
        >
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 id="customer-delete-title" className="text-lg font-black text-slate-900">
                Xác nhận xóa khách hàng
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
                Bạn có chắc chắn muốn xóa khách hàng{" "}
                <strong className="font-black text-slate-900">
                  {deletingRow.name} ({deletingRow.code})
                </strong>
                ?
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

      {remindingRow && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-md rounded-xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="flex items-center gap-2">
                <BellRing size={18} className="text-amber-600" />
                <h3 className="text-base font-black text-slate-900">
                  Gửi nhắc nợ: {remindingRow.name}
                </h3>
              </div>
              <button type="button" onClick={() => setRemindingRow(null)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={(e) => void handleSendDebtReminder(e)} className="space-y-4 p-5 text-xs">
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                <div>
                  Dư nợ hiện tại: <b className="text-amber-900">{formatVnd(remindingRow.debt)}</b>
                </div>
                {remindingRow.debtDueDate && (
                  <div className="mt-0.5 text-amber-800">Hạn trả: {remindingRow.debtDueDate}</div>
                )}
              </div>
              <div>
                <label className="mb-1.5 block font-bold text-slate-700">Kênh gửi nhắc nợ</label>
                <select
                  value={remindChannel}
                  onChange={(e) =>
                    setRemindChannel(e.target.value as "ZALO_ZNS" | "SMS" | "EMAIL")
                  }
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold"
                >
                  <option value="ZALO_ZNS">Zalo OA / ZNS</option>
                  <option value="SMS">Tin nhắn SMS</option>
                  <option value="EMAIL">Email</option>
                </select>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRemindingRow(null)}
                  className="h-9 rounded-lg border border-slate-200 px-4 font-bold text-slate-700"
                >
                  Đóng
                </button>
                <button
                  type="submit"
                  disabled={reminding}
                  className="h-9 rounded-lg bg-amber-600 px-4 font-bold text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  {reminding ? "Đang gửi..." : "Gửi nhắc nợ"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ImportExcelModal<CustomerExcelRow>
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="Nhập danh sách khách hàng từ Excel"
        subtitle="Tải file mẫu .xlsx, điền thông tin khách hàng và tải lên để kiểm tra hợp lệ từng dòng trước khi lưu."
        templateFilename="mau-khach-hang.xlsx"
        sheetName="Khách hàng"
        columns={CUSTOMER_EXCEL_COLUMNS}
        exampleRows={[
          {
            code: "KH1001",
            name: "Nguyễn Văn A",
            phone: "0901234567",
            email: "vana@example.com",
            group: "Vàng",
            customerType: "INDIVIDUAL",
            creditLimit: 5000000,
          },
        ]}
        onCommit={handleImportCustomers}
      />
    </AppShell>
  );
}
