"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  LockOpen,
  Pencil,
  Power,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { validatePasswordPolicy, validatePinPolicy } from "@/lib/auth/policy";
import { buildCsv } from "@/lib/csv";
import { getVnDateKey } from "@/lib/format";

type StaffRole = "ADMIN" | "MANAGER" | "CASHIER" | "WAITER" | "CHEF";

type RawStaff = {
  id?: string;
  name?: string;
  phone?: string;
  email?: string | null;
  role?: string | { name?: string };
  branchId?: string | null;
  isActive?: boolean;
  lockedUntil?: string | null;
  hasPassword?: boolean;
  hasPin?: boolean;
};

type Staff = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  role: StaffRole;
  branchId: string | null;
  isActive: boolean;
  lockedUntil: string | null;
  hasPassword: boolean;
  hasPin: boolean;
};

const ALL_ROLE_OPTIONS: ReadonlyArray<{ value: StaffRole; label: string }> = [
  { value: "ADMIN", label: "Quản trị viên (ADMIN)" },
  { value: "MANAGER", label: "Quản lý chi nhánh (MANAGER)" },
  { value: "CASHIER", label: "Thu ngân (CASHIER)" },
  { value: "WAITER", label: "Phục vụ (WAITER)" },
  { value: "CHEF", label: "Bếp trưởng / Bếp (CHEF)" },
];

const MANAGER_ROLE_OPTIONS: ReadonlyArray<{ value: StaffRole; label: string }> = [
  { value: "CASHIER", label: "Thu ngân (CASHIER)" },
  { value: "WAITER", label: "Phục vụ (WAITER)" },
  { value: "CHEF", label: "Bếp trưởng / Bếp (CHEF)" },
];

const PRIVILEGED_ROLES = new Set<StaffRole>(["ADMIN", "MANAGER"]);

function isValidStaffRole(value: string): value is StaffRole {
  return ALL_ROLE_OPTIONS.some((opt) => opt.value === value);
}

function roleBadgeClass(role: string): string {
  switch (role) {
    case "ADMIN":
      return "bg-purple-100 text-purple-800";
    case "MANAGER":
      return "bg-blue-100 text-[#0066cc]";
    case "CASHIER":
      return "bg-emerald-100 text-emerald-800";
    case "CHEF":
      return "bg-amber-100 text-amber-800";
    default:
      return "bg-slate-100 text-slate-700";
  }
}

function isUserCurrentlyLocked(lockedUntil: string | null): boolean {
  if (!lockedUntil) return false;
  const ts = Date.parse(lockedUntil);
  return Number.isFinite(ts) && ts > Date.now();
}

function formatLockTime(lockedUntil: string): string {
  const date = new Date(lockedUntil);
  if (Number.isNaN(date.getTime())) return lockedUntil;
  return date.toLocaleString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "2-digit",
  });
}

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền gán hoặc chỉnh sửa vai trò nhân viên này.";
  if (res.status === 409) return "Số điện thoại hoặc email đã tồn tại trong hệ thống.";
  return `${fallback} (HTTP ${res.status})`;
}

