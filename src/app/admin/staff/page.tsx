"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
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

export default function AdminStaffPage() {
  const {
    user: currentUser,
    branches,
    activeBranchId,
    effectiveBranchId,
    isHqAggregate,
    withBranchParam,
  } = useAdminBranch();

  const isAdmin = currentUser?.role === "ADMIN";
  const isHqAdmin = Boolean(isAdmin && !currentUser?.branchId);
  const assignableRoles = isAdmin ? ALL_ROLE_OPTIONS : MANAGER_ROLE_OPTIONS;

  const branchNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of branches) {
      map.set(b.id, b.name);
    }
    return map;
  }, [branches]);

  const [users, setUsers] = useState<Staff[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("Tất cả");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "INACTIVE" | "LOCKED">("ALL");

  // Create form state
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [roleSelection, setRole] = useState<StaffRole>("WAITER");
  const [branchIdSelection, setBranchId] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [pin, setPin] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const role: StaffRole = !isAdmin && PRIVILEGED_ROLES.has(roleSelection) ? "WAITER" : roleSelection;
  const branchId = branchIdSelection !== null ? branchIdSelection : effectiveBranchId ?? "";

  // Edit modal state
  const [editing, setEditing] = useState<Staff | null>(null);
  const [editName, setEditName] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editRole, setEditRole] = useState<StaffRole>("WAITER");
  const [editBranchId, setEditBranchId] = useState<string>("");
  const [editPassword, setEditPassword] = useState("");
  const [showEditPassword, setShowEditPassword] = useState(false);
  const [editPin, setEditPin] = useState("");
  const [showEditPin, setShowEditPin] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Quick action / delete state
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [deletingUser, setDeletingUser] = useState<Staff | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const fetchStaff = useCallback(
    async (signal?: AbortSignal): Promise<Staff[]> => {
      const endpoint = isHqAggregate
        ? "/api/admin/staff"
        : withBranchParam("/api/admin/staff");
      const res = await fetch(endpoint, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải danh sách nhân viên"));
      }
      const data = (await res.json()) as { users?: RawStaff[] };
      const list = Array.isArray(data.users) ? data.users : [];
      return list.map((u) => {
        const rawRole = typeof u.role === "string" ? u.role : u.role?.name ?? "WAITER";
        return {
          id: String(u.id ?? ""),
          name: String(u.name ?? ""),
          phone: String(u.phone ?? ""),
          email: u.email ?? null,
          role: isValidStaffRole(rawRole) ? rawRole : "WAITER",
          branchId: u.branchId ?? null,
          isActive: u.isActive !== false,
          lockedUntil: u.lockedUntil ?? null,
          hasPassword: Boolean(u.hasPassword),
          hasPin: Boolean(u.hasPin),
        };
      });
    },
    [isHqAggregate, withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function init() {
      try {
        const loaded = await fetchStaff(controller.signal);
        if (!alive) return;
        setUsers(loaded);
        setError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Không thể tải danh sách nhân viên.");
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
  }, [activeBranchId, effectiveBranchId, fetchStaff]);

  useEffect(() => {
    if (!editing && !deletingUser) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (deletingUser && !deleting) {
        setDeletingUser(null);
        setDeleteError(null);
      } else if (editing && !savingEdit) {
        setEditing(null);
        setEditError(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, deletingUser, deleting, savingEdit]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      const branchLabel = u.branchId ? branchNameById.get(u.branchId) ?? "" : "HQ";
      const byText =
        !q ||
        `${u.name} ${u.phone} ${u.email ?? ""} ${u.role} ${branchLabel}`
          .toLowerCase()
          .includes(q);
      const byRole = roleFilter === "Tất cả" || u.role === roleFilter;
      const locked = isUserCurrentlyLocked(u.lockedUntil);
      const byStatus =
        statusFilter === "ALL" ||
        (statusFilter === "ACTIVE" && u.isActive && !locked) ||
        (statusFilter === "INACTIVE" && !u.isActive) ||
        (statusFilter === "LOCKED" && locked);
      return byText && byRole && byStatus;
    });
  }, [users, search, roleFilter, statusFilter, branchNameById]);

  const summary = useMemo(() => {
    let active = 0;
    let inactive = 0;
    let locked = 0;
    for (const u of users) {
      if (u.isActive) active += 1;
      else inactive += 1;
      if (isUserCurrentlyLocked(u.lockedUntil)) locked += 1;
    }
    return { total: users.length, active, inactive, locked };
  }, [users]);

  function canManageTarget(target: Staff): boolean {
    if (isAdmin) return true;
    return !PRIVILEGED_ROLES.has(target.role);
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const loaded = await fetchStaff();
      setUsers(loaded);
      setError(null);
      setNotice("Đã đồng bộ danh sách nhân viên mới nhất.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tải lại nhân viên.");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;

    const trimmedName = name.trim();
    const trimmedPhone = phone.trim();
    const trimmedEmail = email.trim();
    const trimmedPassword = password;
    const trimmedPin = pin.trim();
    const isPrivilegedTarget = PRIVILEGED_ROLES.has(role);

    if (trimmedName.length < 2) {
      setCreateError("Vui lòng nhập họ và tên nhân viên (tối thiểu 2 ký tự).");
      return;
    }
    if (trimmedPhone.length < 6) {
      setCreateError("Số điện thoại phải có ít nhất 6 ký tự.");
      return;
    }
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setCreateError("Địa chỉ email không hợp lệ.");
      return;
    }

    const resolvedBranchId = isAdmin
      ? branchId.trim() || (role === "ADMIN" && isHqAdmin ? null : effectiveBranchId)
      : effectiveBranchId;

    if (!resolvedBranchId && role !== "ADMIN") {
      setCreateError("Nhân viên không phải ADMIN bắt buộc thuộc một chi nhánh.");
      return;
    }

    if (isPrivilegedTarget) {
      if (!trimmedPassword) {
        setCreateError("Tài khoản ADMIN/MANAGER bắt buộc có mật khẩu đăng nhập Quản trị (>= 12 ký tự).");
        return;
      }
      const pwCheck = validatePasswordPolicy(trimmedPassword, role);
      if (!pwCheck.ok) {
        setCreateError(pwCheck.error);
        return;
      }
    } else if (trimmedPassword) {
      const pwCheck = validatePasswordPolicy(trimmedPassword, role);
      if (!pwCheck.ok) {
        setCreateError(pwCheck.error);
        return;
      }
    }

    if (!isPrivilegedTarget && !trimmedPin && !trimmedPassword) {
      setCreateError("Nhân viên POS bắt buộc có mã PIN POS (tối thiểu 6 chữ số không dễ đoán).");
      return;
    }

    if (trimmedPin) {
      const pinCheck = validatePinPolicy(trimmedPin);
      if (!pinCheck.ok) {
        setCreateError(pinCheck.error);
        return;
      }
    }

    setCreating(true);
    setCreateError(null);
    try {
      const payload: Record<string, unknown> = {
        name: trimmedName,
        phone: trimmedPhone,
        email: trimmedEmail || null,
        roleName: role,
        branchId: resolvedBranchId,
      };
      if (trimmedPassword) payload.password = trimmedPassword;
      if (trimmedPin) payload.pin = trimmedPin;

      const res = await fetch("/api/admin/staff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setCreateError(await extractError(res, "Không thể tạo nhân viên"));
        return;
      }

      const loaded = await fetchStaff();
      setUsers(loaded);
      setName("");
      setPhone("");
      setEmail("");
      setPassword("");
      setPin("");
      setShowPassword(false);
      setShowPin(false);
      setNotice(`Đã thêm nhân viên ${trimmedName} (${trimmedPhone} · ${role}) thành công.`);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setCreating(false);
    }
  }

  function openEditModal(target: Staff) {
    setEditing(target);
    setEditName(target.name);
    setEditEmail(target.email ?? "");
    setEditRole(target.role);
    setEditBranchId(target.branchId ?? "");
    setEditPassword("");
    setShowEditPassword(false);
    setEditPin("");
    setShowEditPin(false);
    setEditError(null);
  }

  async function handleUpdate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || savingEdit) return;

    const trimmedName = editName.trim();
    const trimmedEmail = editEmail.trim();
    const trimmedPassword = editPassword;
    const trimmedPin = editPin.trim();
    const isPrivilegedTarget = PRIVILEGED_ROLES.has(editRole);

    if (trimmedName.length < 2) {
      setEditError("Họ và tên phải có ít nhất 2 ký tự.");
      return;
    }
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setEditError("Địa chỉ email không hợp lệ.");
      return;
    }
    if (isPrivilegedTarget && !editing.hasPassword && !trimmedPassword) {
      setEditError("Tài khoản ADMIN/MANAGER bắt buộc phải có mật khẩu đăng nhập (>= 12 ký tự).");
      return;
    }
    if (trimmedPassword) {
      const pwCheck = validatePasswordPolicy(trimmedPassword, editRole);
      if (!pwCheck.ok) {
        setEditError(pwCheck.error);
        return;
      }
    }
    if (trimmedPin) {
      const pinCheck = validatePinPolicy(trimmedPin);
      if (!pinCheck.ok) {
        setEditError(pinCheck.error);
        return;
      }
    }

    setSavingEdit(true);
    setEditError(null);
    try {
      const payload: Record<string, unknown> = {
        id: editing.id,
        name: trimmedName,
        email: trimmedEmail || null,
        roleName: editRole,
      };
      if (isAdmin) {
        payload.branchId = editBranchId.trim() || null;
      }
      if (trimmedPassword) payload.password = trimmedPassword;
      if (trimmedPin) payload.pin = trimmedPin;

      const res = await fetch("/api/admin/staff", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setEditError(await extractError(res, "Không thể cập nhật nhân viên"));
        return;
      }

      const loaded = await fetchStaff();
      setUsers(loaded);
      setNotice(`Đã cập nhật thông tin nhân viên ${trimmedName} (${editing.phone}).`);
      setEditing(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleQuickPatch(
    target: Staff,
    body: { unlock?: boolean; isActive?: boolean },
    successMessage: string,
  ) {
    if (busyActionId) return;
    setBusyActionId(target.id);
    setError(null);
    try {
      const res = await fetch("/api/admin/staff", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: target.id, ...body }),
      });
      if (!res.ok) {
        setError(await extractError(res, "Không thể cập nhật trạng thái nhân viên"));
        return;
      }
      const loaded = await fetchStaff();
      setUsers(loaded);
      setNotice(successMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setBusyActionId(null);
    }
  }

  async function confirmDelete() {
    if (!deletingUser || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch("/api/admin/staff", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: deletingUser.id }),
      });
      if (!res.ok) {
        setDeleteError(await extractError(res, "Không thể xóa nhân viên"));
        return;
      }

      const deletedLabel = deletingUser.name || deletingUser.phone;
      const loaded = await fetchStaff();
      setUsers(loaded);
      setDeletingUser(null);
      setNotice(`Đã xóa nhân viên ${deletedLabel}.`);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setDeleting(false);
    }
  }

  function exportCsv() {
    const headers = ["Họ và tên", "Số điện thoại", "Email", "Vai trò", "Chi nhánh", "Trạng thái", "Có MK", "Có PIN"];
    const rows = filtered.map((u) => [
      u.name || "—",
      u.phone,
      u.email ?? "",
      u.role,
      u.branchId ? branchNameById.get(u.branchId) ?? u.branchId : "HQ (Toàn hệ thống)",
      u.isActive ? "Đang hoạt động" : "Tạm khóa",
      u.hasPassword ? "Có" : "Không",
      u.hasPin ? "Có" : "Không",
    ]);
    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `nhan-vien-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${filtered.length} nhân viên ra tệp CSV.`);
  }

  const createRequiresPassword = PRIVILEGED_ROLES.has(role);

  return (
    <AppShell
      title="Nhân viên & Phân quyền"
      subtitle="Quản lý tài khoản, phân quyền theo chi nhánh, mật khẩu quản trị, mã PIN POS và mở khóa tài khoản."
      right={
        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && (
            <Link
              href="/admin/staff/roles"
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3.5 text-xs font-bold text-[#0066cc] hover:bg-blue-100"
            >
              <ShieldCheck size={15} />
              Ma trận phân quyền
            </Link>
          )}
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            aria-label="Làm mới danh sách nhân viên"
            title="Làm mới"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <RefreshCw size={17} className={refreshing ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={filtered.length === 0}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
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

        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Tổng tài khoản</div>
            <div className="mt-1.5 text-2xl font-black text-slate-900">{summary.total}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Đang hoạt động</div>
            <div className="mt-1.5 text-2xl font-black text-emerald-700">{summary.active}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Tạm khóa</div>
            <div className="mt-1.5 text-2xl font-black text-slate-700">{summary.inactive}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Bị khóa đăng nhập</div>
            <div className="mt-1.5 text-2xl font-black text-rose-700">{summary.locked}</div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[380px_1fr]">
          <form
            onSubmit={(event) => void handleCreate(event)}
            noValidate
            className="h-fit rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
          >
            <h2 className="text-base font-black text-slate-900">Thêm nhân viên mới</h2>
            <p className="mt-1 text-xs font-medium text-slate-600">
              ADMIN/MANAGER bắt buộc mật khẩu &ge; 12 ký tự. Nhân viên POS dùng mã PIN &ge; 6 chữ số không dễ đoán.
            </p>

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
                <label htmlFor="staff-name" className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                  Họ và tên <span className="text-rose-600">*</span>
                </label>
                <input
                  id="staff-name"
                  type="text"
                  required
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="VD: Nguyễn Văn An"
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="staff-phone" className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                    Số điện thoại <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="staff-phone"
                    type="tel"
                    required
                    value={phone}
                    onChange={(event) => setPhone(event.target.value)}
                    placeholder="0901234567"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>
                <div>
                  <label htmlFor="staff-email" className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                    Email
                  </label>
                  <input
                    id="staff-email"
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="nhanvien@congty.vn"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="staff-role" className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                  Vai trò <span className="text-rose-600">*</span>
                </label>
                <select
                  id="staff-role"
                  value={role}
                  onChange={(event) => setRole(event.target.value as StaffRole)}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                >
                  {assignableRoles.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {isAdmin && (
                <div>
                  <label htmlFor="staff-branch" className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                    Chi nhánh {role !== "ADMIN" && <span className="text-rose-600">*</span>}
                  </label>
                  <select
                    id="staff-branch"
                    value={branchId}
                    onChange={(event) => setBranchId(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  >
                    {role === "ADMIN" && isHqAdmin && (
                      <option value="">Toàn hệ thống (HQ Admin)</option>
                    )}
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label htmlFor="staff-password" className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                  Mật khẩu đăng nhập Quản trị{" "}
                  {createRequiresPassword ? (
                    <span className="text-rose-600">* (&ge; 12 ký tự)</span>
                  ) : (
                    <span className="font-medium normal-case text-slate-500">(tùy chọn)</span>
                  )}
                </label>
                <div className="relative mt-1">
                  <input
                    id="staff-password"
                    type={showPassword ? "text" : "password"}
                    required={createRequiresPassword}
                    autoComplete="new-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder={createRequiresPassword ? "Tối thiểu 12 ký tự" : "Để trống nếu chỉ dùng POS"}
                    className="h-10 w-full rounded-lg border border-slate-300 pl-3 pr-10 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-600 hover:bg-slate-100"
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="staff-pin" className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                  Mã PIN POS{" "}
                  {!createRequiresPassword ? (
                    <span className="text-rose-600">* (&ge; 6 số)</span>
                  ) : (
                    <span className="font-medium normal-case text-slate-500">(tùy chọn phê duyệt)</span>
                  )}
                </label>
                <div className="relative mt-1">
                  <input
                    id="staff-pin"
                    type={showPin ? "text" : "password"}
                    inputMode="numeric"
                    autoComplete="new-password"
                    value={pin}
                    onChange={(event) => setPin(event.target.value)}
                    placeholder="6–16 chữ số không dễ đoán (VD: 482915)"
                    className="h-10 w-full rounded-lg border border-slate-300 pl-3 pr-10 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPin((prev) => !prev)}
                    aria-label={showPin ? "Ẩn mã PIN" : "Hiện mã PIN"}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-600 hover:bg-slate-100"
                  >
                    {showPin ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={creating}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
              >
                {creating ? <Loader2 size={16} className="animate-spin" /> : <UserPlus size={16} />}
                {creating ? "Đang tạo..." : "Tạo nhân viên"}
              </button>
            </div>
          </form>

          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-200 p-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="relative flex-1">
                  <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                  <input
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Tìm họ tên, số điện thoại, email, vai trò..."
                    aria-label="Tìm kiếm nhân viên"
                    className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
                  />
                </div>
                <select
                  value={roleFilter}
                  aria-label="Lọc theo vai trò"
                  onChange={(event) => setRoleFilter(event.target.value)}
                  className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-slate-800 outline-none focus:border-[#0066cc]"
                >
                  <option value="Tất cả">Tất cả vai trò</option>
                  {ALL_ROLE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.value}
                    </option>
                  ))}
                </select>
                <select
                  value={statusFilter}
                  aria-label="Lọc theo trạng thái tài khoản"
                  onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}
                  className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-slate-800 outline-none focus:border-[#0066cc]"
                >
                  <option value="ALL">Mọi trạng thái</option>
                  <option value="ACTIVE">Đang hoạt động</option>
                  <option value="INACTIVE">Tạm khóa</option>
                  <option value="LOCKED">Đang bị khóa</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Nhân viên</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Chi nhánh</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Vai trò</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Trạng thái &amp; Xác thực</th>
                    <th className="whitespace-nowrap px-4 py-3 text-right font-black">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-12 text-center text-slate-600">
                        <span className="inline-flex items-center gap-2 font-semibold">
                          <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                          Đang tải danh sách nhân viên...
                        </span>
                      </td>
                    </tr>
                  ) : filtered.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-12 text-center text-sm font-semibold text-slate-600">
                        Chưa có nhân viên nào phù hợp.
                      </td>
                    </tr>
                  ) : (
                    filtered.map((target) => {
                      const locked = isUserCurrentlyLocked(target.lockedUntil);
                      const isSelf = currentUser?.id === target.id;
                      const manageable = canManageTarget(target);
                      const rowBusy = busyActionId === target.id;
                      const branchLabel = target.branchId
                        ? branchNameById.get(target.branchId) ?? target.branchId.slice(0, 8)
                        : "Toàn hệ thống (HQ)";

                      return (
                        <tr
                          key={target.id}
                          className={!target.isActive ? "bg-slate-50/70 opacity-75" : "hover:bg-blue-50/40"}
                        >
                          <td className="px-4 py-3.5">
                            <div className="font-bold text-slate-900">
                              {target.name || "Chưa đặt tên"}
                              {isSelf && (
                                <span className="ml-1.5 rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-black text-[#0066cc]">
                                  Bạn
                                </span>
                              )}
                            </div>
                            <div className="text-xs font-semibold text-slate-600">
                              {target.phone}
                              {target.email ? ` · ${target.email}` : ""}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-xs font-semibold text-slate-700">
                            {branchLabel}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5">
                            <span className={`rounded-md px-2.5 py-1 text-xs font-bold ${roleBadgeClass(target.role)}`}>
                              {target.role}
                            </span>
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-bold ${
                                  target.isActive
                                    ? "bg-emerald-100 text-emerald-800"
                                    : "bg-slate-200 text-slate-700"
                                }`}
                              >
                                {target.isActive ? "Hoạt động" : "Tạm khóa"}
                              </span>
                              {target.hasPassword && (
                                <span
                                  title="Đã thiết lập mật khẩu đăng nhập Quản trị"
                                  className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-0.5 text-xs font-bold text-[#0066cc]"
                                >
                                  <ShieldCheck size={12} />
                                  Mật khẩu
                                </span>
                              )}
                              {target.hasPin && (
                                <span
                                  title="Đã thiết lập mã PIN POS"
                                  className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-800"
                                >
                                  <KeyRound size={12} />
                                  PIN
                                </span>
                              )}
                              {locked && target.lockedUntil && (
                                <span
                                  title={`Bị khóa tạm thời do nhập sai nhiều lần đến ${formatLockTime(target.lockedUntil)}`}
                                  className="inline-flex items-center gap-1 rounded-md bg-rose-100 px-2 py-0.5 text-xs font-bold text-rose-800"
                                >
                                  <Lock size={12} />
                                  Bị khóa ({formatLockTime(target.lockedUntil)})
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5">
                            <div className="flex justify-end gap-1.5">
                              {locked && manageable && (
                                <button
                                  type="button"
                                  disabled={rowBusy}
                                  onClick={() =>
                                    void handleQuickPatch(
                                      target,
                                      { unlock: true },
                                      `Đã mở khóa đăng nhập cho ${target.name || target.phone}.`,
                                    )
                                  }
                                  className="inline-flex h-8 items-center gap-1 rounded-md bg-amber-100 px-2.5 text-xs font-bold text-amber-900 hover:bg-amber-200 disabled:opacity-50"
                                >
                                  <LockOpen size={13} />
                                  Mở khóa
                                </button>
                              )}
                              {manageable && !isSelf && (
                                <button
                                  type="button"
                                  disabled={rowBusy}
                                  onClick={() =>
                                    void handleQuickPatch(
                                      target,
                                      { isActive: !target.isActive },
                                      target.isActive
                                        ? `Đã tạm khóa và thu hồi phiên đăng nhập của ${target.name || target.phone}.`
                                        : `Đã kích hoạt lại tài khoản ${target.name || target.phone}.`,
                                    )
                                  }
                                  className={`inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-xs font-bold disabled:opacity-50 ${
                                    target.isActive
                                      ? "bg-slate-100 text-slate-700 hover:bg-slate-200"
                                      : "bg-emerald-100 text-emerald-800 hover:bg-emerald-200"
                                  }`}
                                >
                                  <Power size={13} />
                                  {target.isActive ? "Tạm khóa" : "Kích hoạt"}
                                </button>
                              )}
                              {manageable && (
                                <button
                                  type="button"
                                  onClick={() => openEditModal(target)}
                                  title="Chỉnh sửa thông tin / Cấp lại mật khẩu & PIN"
                                  aria-label={`Chỉnh sửa nhân viên ${target.phone}`}
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                                >
                                  <Pencil size={14} />
                                </button>
                              )}
                              {manageable && !isSelf && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDeleteError(null);
                                    setDeletingUser(target);
                                  }}
                                  title="Xóa nhân viên"
                                  aria-label={`Xóa nhân viên ${target.phone}`}
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-rose-700 hover:border-rose-300 hover:bg-rose-50"
                                >
                                  <Trash2 size={14} />
                                </button>
                              )}
                            </div>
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

      {editing && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="staff-edit-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !savingEdit) {
              setEditing(null);
              setEditError(null);
            }
          }}
        >
          <div className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <div className="text-xs font-bold uppercase text-[#0066cc]">Cập nhật nhân viên</div>
                <h2 id="staff-edit-title" className="text-lg font-black text-slate-900">
                  {editing.name || editing.phone} ({editing.phone})
                </h2>
              </div>
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => {
                  setEditing(null);
                  setEditError(null);
                }}
                aria-label="Đóng hộp thoại chỉnh sửa"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={(event) => void handleUpdate(event)} noValidate className="flex flex-col overflow-y-auto">
              <div className="space-y-4 p-5">
                {editError && (
                  <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
                    {editError}
                  </div>
                )}

                <div>
                  <label htmlFor="staff-edit-name" className="block text-xs font-bold uppercase text-slate-700">
                    Họ và tên <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="staff-edit-name"
                    type="text"
                    required
                    value={editName}
                    onChange={(event) => setEditName(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>

                <div>
                  <label htmlFor="staff-edit-email" className="block text-xs font-bold uppercase text-slate-700">
                    Email
                  </label>
                  <input
                    id="staff-edit-email"
                    type="email"
                    value={editEmail}
                    onChange={(event) => setEditEmail(event.target.value)}
                    placeholder="nhanvien@congty.vn"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="staff-edit-role" className="block text-xs font-bold uppercase text-slate-700">
                      Vai trò <span className="text-rose-600">*</span>
                    </label>
                    <select
                      id="staff-edit-role"
                      value={editRole}
                      disabled={currentUser?.id === editing.id}
                      onChange={(event) => setEditRole(event.target.value as StaffRole)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc] disabled:bg-slate-100"
                    >
                      {assignableRoles.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {isAdmin && (
                    <div>
                      <label htmlFor="staff-edit-branch" className="block text-xs font-bold uppercase text-slate-700">
                        Chi nhánh
                      </label>
                      <select
                        id="staff-edit-branch"
                        value={editBranchId}
                        onChange={(event) => setEditBranchId(event.target.value)}
                        className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                      >
                        {editRole === "ADMIN" && isHqAdmin && (
                          <option value="">Toàn hệ thống (HQ Admin)</option>
                        )}
                        {branches.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                <div>
                  <label htmlFor="staff-edit-password" className="block text-xs font-bold uppercase text-slate-700">
                    Đổi mật khẩu Quản trị (để trống nếu giữ nguyên)
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="staff-edit-password"
                      type={showEditPassword ? "text" : "password"}
                      autoComplete="new-password"
                      value={editPassword}
                      onChange={(event) => setEditPassword(event.target.value)}
                      placeholder={
                        PRIVILEGED_ROLES.has(editRole)
                          ? "Mật khẩu mới (>= 12 ký tự)"
                          : "Mật khẩu mới (>= 8 ký tự)"
                      }
                      className="h-10 w-full rounded-lg border border-slate-300 pl-3 pr-10 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowEditPassword((prev) => !prev)}
                      aria-label={showEditPassword ? "Ẩn mật khẩu mới" : "Hiện mật khẩu mới"}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-600 hover:bg-slate-100"
                    >
                      {showEditPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="staff-edit-pin" className="block text-xs font-bold uppercase text-slate-700">
                    Cấp lại mã PIN POS (để trống nếu giữ nguyên)
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="staff-edit-pin"
                      type={showEditPin ? "text" : "password"}
                      inputMode="numeric"
                      autoComplete="new-password"
                      value={editPin}
                      onChange={(event) => setEditPin(event.target.value)}
                      placeholder="Nhập mã PIN mới (6–16 chữ số không dễ đoán)"
                      className="h-10 w-full rounded-lg border border-slate-300 pl-3 pr-10 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowEditPin((prev) => !prev)}
                      aria-label={showEditPin ? "Ẩn mã PIN mới" : "Hiện mã PIN mới"}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-600 hover:bg-slate-100"
                    >
                      {showEditPin ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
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

      {deletingUser && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="staff-delete-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !deleting) {
              setDeletingUser(null);
              setDeleteError(null);
            }
          }}
        >
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 id="staff-delete-title" className="text-lg font-black text-slate-900">
                Xác nhận xóa nhân viên
              </h2>
              <button
                type="button"
                disabled={deleting}
                onClick={() => {
                  setDeletingUser(null);
                  setDeleteError(null);
                }}
                aria-label="Đóng hộp thoại xác nhận xóa"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>
            <div className="space-y-3 p-5 text-sm text-slate-700">
              <p>
                Bạn có chắc chắn muốn xóa tài khoản nhân viên{" "}
                <strong className="font-black text-slate-900">
                  {deletingUser.name || deletingUser.phone}
                </strong>{" "}
                ({deletingUser.phone} · {deletingUser.role})? Nếu nhân viên đã có lịch sử đơn hàng, hãy dùng nút{" "}
                <strong>Tạm khóa</strong> thay vì xóa.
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
                  setDeletingUser(null);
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
