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

