"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  Filter,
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

export type KiotModuleKey =
  | "customers"
  | "purchases"
  | "purchase-returns"
  | "stocktakes"
  | "promotions"
  | "settings";

type FieldType = "text" | "number" | "select" | "date";
type NumberFormat = "currency" | "percent" | "count";

type SelectOption = string | { value: string; label: string };

type Field = {
  key: string;
  label: string;
  type: FieldType;
  options?: SelectOption[];
  required?: boolean;
  placeholder?: string;
  format?: NumberFormat;
  integer?: boolean;
  min?: number;
  max?: number;
};

type ModuleConfig = {
  title: string;
  subtitle: string;
  endpoint: string;
  exportSlug: string;
  extraPayload?: Record<string, string>;
  primary: string;
  searchKeys: string[];
  statusKey?: string;
  statusOptions?: string[];
  excludeFromTotalStatuses?: string[];
  fields: Field[];
};

type RowRecord = Record<string, string | number | boolean | null | undefined> & {
  id: string;
};

type FetchResult = {
  rows: RowRecord[];
  page: number;
  pageSize: number;
  total: number | null;
};

const DEFAULT_PAGE_SIZE = 50;
const MAX_FIXED_DISCOUNT_VND = 100_000_000;

function optionValue(opt: SelectOption): string {
  return typeof opt === "string" ? opt : opt.value;
}

function optionLabel(opt: SelectOption): string {
  return typeof opt === "string" ? opt : opt.label;
}

const MODULES: Record<KiotModuleKey, ModuleConfig> = {
  customers: {
    title: "Khách hàng",
    subtitle: "Quản lý hồ sơ, nhóm khách, điểm tích lũy và công nợ",
    endpoint: "/api/admin/customers",
    exportSlug: "khach-hang",
    primary: "name",
    searchKeys: ["code", "name", "phone", "group"],
    statusKey: "status",
    statusOptions: ["Đang phục vụ", "Tạm ngừng"],
    fields: [
      { key: "code", label: "Mã khách", type: "text", required: true, placeholder: "KH001" },
      { key: "name", label: "Tên khách", type: "text", required: true, placeholder: "Nguyễn Minh Anh" },
      { key: "phone", label: "Số điện thoại", type: "text", placeholder: "0901000001" },
      { key: "group", label: "Nhóm khách", type: "select", options: ["Thường", "VIP", "Đối tác"] },
      { key: "points", label: "Điểm tích lũy", type: "number", format: "count", integer: true, min: 0 },
      { key: "debt", label: "Công nợ", type: "number", format: "currency", min: 0 },
      { key: "status", label: "Trạng thái", type: "select", options: ["Đang phục vụ", "Tạm ngừng"] },
    ],
  },
  purchases: {
    title: "Nhập hàng",
    subtitle: "Lập phiếu đặt/nhập, theo dõi nhà cung cấp và chi phí mua",
    endpoint: "/api/admin/documents?type=PO",
    exportSlug: "nhap-hang",
    extraPayload: { type: "PO" },
    primary: "code",
    searchKeys: ["code", "supplier", "warehouse"],
    statusKey: "status",
    statusOptions: ["Phiếu tạm", "Đang nhập", "Hoàn thành", "Đã hủy"],
    excludeFromTotalStatuses: ["Đã hủy", "Phiếu tạm"],
    fields: [
      { key: "code", label: "Mã phiếu", type: "text", required: true, placeholder: "PN00031" },
      { key: "supplier", label: "Nhà cung cấp", type: "text", required: true, placeholder: "Fresh Food VN" },
      { key: "warehouse", label: "Kho", type: "select", options: ["Kho trung tâm", "Bếp nóng", "Quầy bar"] },
      { key: "items", label: "Số mặt hàng", type: "number", format: "count", integer: true, min: 0 },
      { key: "total", label: "Tổng nhập", type: "number", format: "currency", min: 0 },
      { key: "createdDate", label: "Ngày nhập", type: "date" },
      { key: "status", label: "Trạng thái", type: "select", options: ["Phiếu tạm", "Đang nhập", "Hoàn thành", "Đã hủy"] },
    ],
  },
  "purchase-returns": {
    title: "Trả hàng nhập",
    subtitle: "Theo dõi phiếu trả nhà cung cấp, lý do trả và hoàn tiền",
    endpoint: "/api/admin/documents?type=PURCHASE_RETURN",
    exportSlug: "tra-hang-nhap",
    extraPayload: { type: "PURCHASE_RETURN" },
    primary: "code",
    searchKeys: ["code", "supplier", "reason"],
    statusKey: "status",
    statusOptions: ["Chờ xử lý", "Đã trả", "Đã hủy"],
    excludeFromTotalStatuses: ["Đã hủy", "Phiếu tạm"],
    fields: [
      { key: "code", label: "Mã phiếu", type: "text", required: true, placeholder: "THN00004" },
      { key: "supplier", label: "Nhà cung cấp", type: "text", required: true, placeholder: "Fresh Food VN" },
      { key: "reason", label: "Lý do", type: "select", options: ["Hàng lỗi", "Sai số lượng", "Sai giá", "Hết hạn"] },
      { key: "items", label: "Số mặt hàng", type: "number", format: "count", integer: true, min: 0 },
      { key: "refund", label: "Tiền hoàn", type: "number", format: "currency", min: 0 },
      { key: "createdDate", label: "Ngày trả", type: "date" },
      { key: "status", label: "Trạng thái", type: "select", options: ["Chờ xử lý", "Đã trả", "Đã hủy"] },
    ],
  },
  stocktakes: {
    title: "Kiểm kho",
    subtitle: "Tạo phiếu kiểm, so sánh tồn hệ thống và tồn thực tế",
    endpoint: "/api/admin/documents?type=STOCKTAKE",
    exportSlug: "kiem-kho",
    extraPayload: { type: "STOCKTAKE" },
    primary: "code",
    searchKeys: ["code", "warehouse", "auditor"],
    statusKey: "status",
    statusOptions: ["Đang kiểm", "Đã cân bằng", "Đã hủy"],
    excludeFromTotalStatuses: ["Đã hủy"],
    fields: [
      { key: "code", label: "Mã kiểm kho", type: "text", required: true, placeholder: "KK00012" },
      { key: "warehouse", label: "Kho", type: "select", options: ["Kho trung tâm", "Bếp nóng", "Quầy bar"] },
      { key: "auditor", label: "Người kiểm", type: "text", required: true, placeholder: "Quản lý kho" },
      { key: "variance", label: "Chênh lệch", type: "number", format: "currency" },
      { key: "createdDate", label: "Ngày kiểm", type: "date" },
      { key: "status", label: "Trạng thái", type: "select", options: ["Đang kiểm", "Đã cân bằng", "Đã hủy"] },
    ],
  },
  promotions: {
    title: "Khuyến mại",
    subtitle: "Thiết lập chương trình giảm giá, voucher và điều kiện áp dụng",
    endpoint: "/api/admin/promotions",
    exportSlug: "khuyen-mai",
    primary: "name",
    searchKeys: ["code", "name", "scope"],
    statusKey: "status",
    statusOptions: ["Đang chạy", "Sắp chạy", "Tạm dừng", "Hết hạn"],
    fields: [
      { key: "code", label: "Mã CT", type: "text", required: true, placeholder: "KM0429" },
      { key: "name", label: "Tên chương trình", type: "text", required: true, placeholder: "Happy Lunch" },
      {
        key: "scope",
        label: "Phạm vi",
        type: "select",
        options: ["Toàn menu", "Theo nhóm hàng", "Theo hóa đơn", "Theo khách hàng"],
      },
      {
        key: "discountType",
        label: "Loại giảm",
        type: "select",
        options: [
          { value: "PERCENT", label: "Phần trăm (%)" },
          { value: "FIXED", label: "Số tiền (VND)" },
        ],
      },
      { key: "discount", label: "Giá trị giảm", type: "number", format: "percent", min: 0 },
      { key: "startDate", label: "Ngày bắt đầu", type: "date" },
      { key: "status", label: "Trạng thái", type: "select", options: ["Đang chạy", "Sắp chạy", "Tạm dừng", "Hết hạn"] },
    ],
  },
  settings: {
    title: "Thiết lập",
    subtitle: "Cấu hình vận hành nhà hàng, thanh toán, hóa đơn và phân quyền",
    endpoint: "/api/admin/settings",
    exportSlug: "thiet-lap",
    primary: "name",
    searchKeys: ["name", "group", "value"],
    statusKey: "status",
    statusOptions: ["Bật", "Tắt"],
    fields: [
      {
        key: "group",
        label: "Nhóm",
        type: "select",
        options: ["Bán hàng", "Thanh toán", "Bếp", "Hóa đơn", "Bảo mật"],
      },
      { key: "name", label: "Thiết lập", type: "text", required: true, placeholder: "Tự động in bếp" },
      { key: "value", label: "Giá trị", type: "text", required: true, placeholder: "Máy in bếp 01" },
      { key: "status", label: "Trạng thái", type: "select", options: ["Bật", "Tắt"] },
    ],
  },
};

function appendPaginationParams(endpoint: string, page: number, pageSize: number): string {
  const separator = endpoint.includes("?") ? "&" : "?";
  return `${endpoint}${separator}page=${encodeURIComponent(String(page))}&pageSize=${encodeURIComponent(String(pageSize))}`;
}

function formatFieldValue(value: unknown, field: Field, row?: RowRecord): string {
  if (field.type === "select" && field.options) {
    const strVal = String(value ?? "");
    const match = field.options.find((opt) => optionValue(opt) === strVal);
    if (match) return optionLabel(match);
    return strVal;
  }
  if (field.type === "number") {
    const num = toNumber(value, 0);
    if (field.format === "currency") return formatVnd(num);
    if (field.format === "percent") {
      if (row && String(row.discountType ?? "").toUpperCase() === "FIXED") return formatVnd(num);
      return `${num}%`;
    }
    return num.toLocaleString("vi-VN");
  }
  return String(value ?? "");
}

function getStatusBadgeClass(statusValue: string): string {
  const s = statusValue.trim();
  if (["Đang phục vụ", "Hoàn thành", "Đang chạy", "Bật", "Đã trả", "Đã cân bằng"].includes(s)) {
    return "bg-emerald-100 text-emerald-800";
  }
  if (["Đang nhập", "Chờ xử lý", "Đang kiểm", "Sắp chạy", "Phiếu tạm"].includes(s)) {
    return "bg-amber-100 text-amber-800";
  }
  if (["Tạm ngừng", "Tạm dừng", "Đã hủy", "Hết hạn", "Tắt"].includes(s)) {
    return "bg-rose-100 text-rose-800";
  }
  return "bg-slate-100 text-slate-700";
}

function createBlankValues(fields: Field[]): Record<string, string> {
  const vnToday = getVnDateKey();
  return fields.reduce<Record<string, string>>((acc, field) => {
    if (field.type === "number") {
      acc[field.key] = "0";
    } else if (field.type === "date") {
      acc[field.key] = vnToday;
    } else if (field.type === "select") {
      acc[field.key] = field.options?.[0] ? optionValue(field.options[0]) : "";
    } else {
      acc[field.key] = "";
    }
    return acc;
  }, {});
}

function rowToFormValues(row: RowRecord, fields: Field[]): Record<string, string> {
  return fields.reduce<Record<string, string>>((acc, field) => {
    const raw = row[field.key];
    if (field.type === "date" && typeof raw === "string") {
      acc[field.key] = raw.slice(0, 10);
    } else if (field.type === "number") {
      acc[field.key] = String(toNumber(raw, 0));
    } else if (field.type === "select") {
      const fallback = field.options?.[0] ? optionValue(field.options[0]) : "";
      acc[field.key] = String(raw ?? fallback);
    } else {
      acc[field.key] = String(raw ?? "");
    }
    return acc;
  }, {});
}

async function extractErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    if (data && typeof data.error === "string" && data.error.trim()) {
      return data.error;
    }
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền thực hiện thao tác này.";
  return `${fallback} (HTTP ${res.status})`;
}

export function KiotModulePage({ moduleKey }: { moduleKey: KiotModuleKey | string }) {
  const config = MODULES[moduleKey as KiotModuleKey] as ModuleConfig | undefined;
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [rows, setRows] = useState<RowRecord[]>([]);
  const [pageState, setPageState] = useState<{ scope: string; page: number }>({
    scope: "",
    page: 1,
  });
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [total, setTotal] = useState<number | null>(null);

  const pageScope = `${moduleKey}|${effectiveBranchId ?? ""}`;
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

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("Tất cả");

  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [deletingRow, setDeletingRow] = useState<RowRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const fetchRows = useCallback(
    async (endpoint: string, targetPage: number, targetPageSize: number, signal?: AbortSignal): Promise<FetchResult> => {
      const scopedUrl = withBranchParam(appendPaginationParams(endpoint, targetPage, targetPageSize));
      const res = await fetch(scopedUrl, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractErrorMessage(res, "Không thể tải dữ liệu"));
      }
      const data = (await res.json()) as {
        rows?: RowRecord[];
        page?: number;
        pageSize?: number;
        total?: number;
      };
      return {
        rows: Array.isArray(data.rows) ? data.rows : [],
        page: typeof data.page === "number" && data.page >= 1 ? data.page : targetPage,
        pageSize: typeof data.pageSize === "number" && data.pageSize >= 1 ? data.pageSize : targetPageSize,
        total: typeof data.total === "number" && Number.isFinite(data.total) ? data.total : null,
      };
    },
    [withBranchParam],
  );

  useEffect(() => {
    if (!config) return;
    const controller = new AbortController();
    let alive = true;

    async function loadData() {
      try {
        const result = await fetchRows(config!.endpoint, page, pageSize, controller.signal);
        if (!alive) return;
        setRows(result.rows);
        setTotal(result.total);
        if (result.pageSize !== pageSize) {
          setPageSize(result.pageSize);
        }
        setLoadError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setLoadError(err instanceof Error ? err.message : "Không thể tải dữ liệu từ máy chủ.");
      } finally {
        if (alive) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }

    void loadData();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [config, effectiveBranchId, fetchRows, page, pageSize]);

  // Close open dialogs on Escape key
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

  const filteredRows = useMemo(() => {
    if (!config) return [];
    const q = query.trim().toLowerCase();
    return rows.filter((row) => {
      const matchesQuery =
        !q || config.searchKeys.some((key) => String(row[key] ?? "").toLowerCase().includes(q));
      const matchesStatus =
        status === "Tất cả" || !config.statusKey || String(row[config.statusKey] ?? "") === status;
      return matchesQuery && matchesStatus;
    });
  }, [config, query, rows, status]);

  const kpiCards = useMemo(() => {
    if (!config) return [];
    const cards: Array<{ label: string; value: string; hint?: string }> = [
      {
        label: "Tổng bản ghi",
        value: (total !== null && !query.trim() && status === "Tất cả" ? total : filteredRows.length).toLocaleString(
          "vi-VN",
        ),
        hint: status === "Tất cả" ? "Toàn bộ danh sách" : `Lọc: ${status}`,
      },
    ];

    if (moduleKey === "promotions") {
      const runningCount = filteredRows.filter((r) => String(r.status ?? "") === "Đang chạy").length;
      const upcomingCount = filteredRows.filter((r) => String(r.status ?? "") === "Sắp chạy").length;
      const maxPercent = filteredRows.reduce((max, r) => {
        const active = String(r.status ?? "") === "Đang chạy";
        const isFixed = String(r.discountType ?? "PERCENT").toUpperCase() === "FIXED";
        return active && !isFixed ? Math.max(max, toNumber(r.discount ?? r.discountValue, 0)) : max;
      }, 0);
      const maxFixed = filteredRows.reduce((max, r) => {
        const active = String(r.status ?? "") === "Đang chạy";
        const isFixed = String(r.discountType ?? "PERCENT").toUpperCase() === "FIXED";
        return active && isFixed ? Math.max(max, toNumber(r.discount ?? r.discountValue, 0)) : max;
      }, 0);
      cards.push(
        { label: "CT đang chạy", value: runningCount.toLocaleString("vi-VN"), hint: "Áp dụng hiện tại" },
        { label: "CT sắp chạy", value: upcomingCount.toLocaleString("vi-VN"), hint: "Đã lên lịch" },
        {
          label: "Mức giảm cao nhất",
          value: maxFixed > 0 && maxPercent === 0 ? formatVnd(maxFixed) : `${maxPercent}%`,
          hint: maxFixed > 0 && maxPercent > 0 ? `Hoặc ${formatVnd(maxFixed)}` : "Trong các CT đang chạy",
        },
      );
      return cards;
    }

    if (moduleKey === "settings") {
      const activeCount = filteredRows.filter((r) => String(r.status ?? "") === "Bật").length;
      const offCount = filteredRows.filter((r) => String(r.status ?? "") === "Tắt").length;
      cards.push(
        { label: "Đang bật", value: activeCount.toLocaleString("vi-VN"), hint: "Cấu hình kích hoạt" },
        { label: "Đang tắt", value: offCount.toLocaleString("vi-VN"), hint: "Cấu hình tạm ngưng" },
      );
      return cards;
    }

    const excluded = new Set(config.excludeFromTotalStatuses ?? []);
    const countableRows = config.statusKey
      ? filteredRows.filter((row) => !excluded.has(String(row[config.statusKey!] ?? "")))
      : filteredRows;

    const numberFields = config.fields.filter((f) => f.type === "number" && f.format !== "percent");
    for (const field of numberFields.slice(0, 3)) {
      const sum = countableRows.reduce((acc, row) => acc + toNumber(row[field.key], 0), 0);
      const formatted = field.format === "currency" ? formatVnd(sum) : sum.toLocaleString("vi-VN");
      cards.push({
        label: field.label,
        value: formatted,
        hint: excluded.size > 0 ? `Loại trừ ${[...excluded].join(", ")}` : undefined,
      });
    }
    return cards;
  }, [config, filteredRows, moduleKey, query, status, total]);

  const totalPages = total !== null ? Math.max(1, Math.ceil(total / pageSize)) : 1;

  if (!config) {
    return (
      <AppShell title="Không tìm thấy module">
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 p-6 text-sm font-semibold text-rose-800"
        >
          Module &ldquo;{moduleKey}&rdquo; chưa được cấu hình.
        </div>
      </AppShell>
    );
  }

  const hasDiscountTypeField = config.fields.some((f) => f.key === "discountType");
  const currentDiscountType = (formValues["discountType"] ?? "PERCENT").toUpperCase();

  async function handleRefresh() {
    setRefreshing(true);
    setLoadError(null);
    try {
      const result = await fetchRows(config!.endpoint, page, pageSize);
      setRows(result.rows);
      setTotal(result.total);
      setNotice("Đã đồng bộ dữ liệu mới nhất từ máy chủ.");
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Không thể tải lại dữ liệu.");
    } finally {
      setRefreshing(false);
    }
  }

  function openCreateModal() {
    setFormValues(createBlankValues(config!.fields));
    setEditingId(null);
    setEditingKey(null);
    setFormError(null);
    setModalMode("create");
  }

  function openEditModal(row: RowRecord) {
    setFormValues(rowToFormValues(row, config!.fields));
    setEditingId(row.id);
    setEditingKey(typeof row.key === "string" ? row.key : null);
    setFormError(null);
    setModalMode("edit");
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!config || !modalMode || saving) return;

    const payload: Record<string, string | number | boolean> = {
      ...(config.extraPayload ?? {}),
    };

    const formDiscountType = hasDiscountTypeField
      ? (formValues["discountType"] ?? "PERCENT").toUpperCase()
      : null;

    for (const field of config.fields) {
      const raw = (formValues[field.key] ?? "").trim();
      if (field.required && !raw) {
        setFormError(`Vui lòng nhập "${field.label}".`);
        return;
      }

      if (field.type === "number") {
        const parsed = raw === "" ? 0 : Number(raw);
        if (!Number.isFinite(parsed)) {
          setFormError(`"${field.label}" phải là một số hợp lệ.`);
          return;
        }

        const isDiscountValueField =
          hasDiscountTypeField && (field.key === "discount" || field.key === "discountValue");

        if (isDiscountValueField) {
          if (parsed < 0) {
            setFormError(`"${field.label}" không được nhỏ hơn 0.`);
            return;
          }
          if (formDiscountType === "FIXED") {
            if (!Number.isInteger(parsed)) {
              setFormError(`"${field.label}" theo VND phải là số nguyên.`);
              return;
            }
            if (parsed > MAX_FIXED_DISCOUNT_VND) {
              setFormError(`"${field.label}" không được vượt quá ${formatVnd(MAX_FIXED_DISCOUNT_VND)}.`);
              return;
            }
          } else {
            if (parsed > 100) {
              setFormError(`"${field.label}" theo phần trăm không được vượt quá 100%.`);
              return;
            }
          }
        } else {
          if (field.integer && !Number.isInteger(parsed)) {
            setFormError(`"${field.label}" phải là số nguyên.`);
            return;
          }
          if (field.min !== undefined && parsed < field.min) {
            setFormError(`"${field.label}" không được nhỏ hơn ${field.min}.`);
            return;
          }
          if (field.max !== undefined && parsed > field.max) {
            setFormError(`"${field.label}" không được lớn hơn ${field.max}.`);
            return;
          }
        }
        payload[field.key] = parsed;
      } else if (field.type === "date") {
        if (raw) {
          payload[field.key] = raw;
        }
      } else {
        payload[field.key] = raw;
      }
    }

    if (moduleKey === "promotions" && payload.discount !== undefined) {
      payload.discountValue = payload.discount;
    }

    if (moduleKey === "settings") {
      payload.enabled = payload.status === "Bật";
      if (editingKey) {
        payload.key = editingKey;
      }
    }

    if (modalMode === "edit" && editingId) {
      payload.id = editingId;
    }

    setSaving(true);
    setFormError(null);
    try {
      const targetUrl = withBranchParam(config.endpoint);
      const res = await fetch(targetUrl, {
        method: modalMode === "create" ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setFormError(await extractErrorMessage(res, "Không thể lưu dữ liệu"));
        return;
      }

      const result = await fetchRows(config.endpoint, page, pageSize);
      setRows(result.rows);
      setTotal(result.total);
      setModalMode(null);
      setEditingId(null);
      setNotice(modalMode === "create" ? "Đã thêm bản ghi mới thành công." : "Đã cập nhật bản ghi thành công.");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ khi lưu dữ liệu.");
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!config || !deletingRow || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const targetUrl = withBranchParam(config.endpoint);
      const res = await fetch(targetUrl, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: deletingRow.id,
          ...(config.extraPayload ?? {}),
        }),
      });
      if (!res.ok) {
        setDeleteError(await extractErrorMessage(res, "Không thể xóa bản ghi"));
        return;
      }

      const result = await fetchRows(config.endpoint, page, pageSize);
      setRows(result.rows);
      setTotal(result.total);
      setDeletingRow(null);
      setNotice("Đã xóa bản ghi thành công.");
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Lỗi kết nối khi xóa bản ghi.");
    } finally {
      setDeleting(false);
    }
  }

  function exportCsv() {
    const headers = config!.fields.map((field) => field.label);
    const dataRows = filteredRows.map((row) =>
      config!.fields.map((field) => (field.type === "number" ? toNumber(row[field.key], 0) : String(row[field.key] ?? ""))),
    );
    const csv = buildCsv(headers, dataRows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${config!.exportSlug}-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${filteredRows.length} bản ghi ra tệp CSV.`);
  }

  return (
    <AppShell
      title={config.title}
      subtitle={config.subtitle}
      right={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
            title="Tải lại dữ liệu"
            aria-label="Tải lại dữ liệu"
          >
            <RefreshCw size={18} className={refreshing ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={filteredRows.length === 0}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
            title="Xuất CSV"
            aria-label="Xuất CSV"
          >
            <Download size={16} />
            <span className="hidden sm:inline">Xuất CSV</span>
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3]"
          >
            <Plus size={18} />
            Thêm mới
          </button>
        </div>
      }
    >
      <div className="space-y-6">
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
          {kpiCards.map((card) => (
            <div key={card.label} className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
