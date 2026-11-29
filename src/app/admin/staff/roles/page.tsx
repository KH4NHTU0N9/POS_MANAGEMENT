"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import {
  DEFAULT_ROLE_PERMISSIONS,
  LOCKED_ADMIN_PERMISSIONS,
  PERMISSION_CATALOG,
  PERMISSION_GROUPS,
  ROLE_DISPLAY_NAMES,
  ROLE_NAMES,
  type Permission,
  type PermissionCatalogItem,
  type PermissionGroup,
  type RoleName,
} from "@/lib/auth/rbac-catalog";

type RoleMatrixPayload = Record<RoleName, Permission[]>;

const LOCKED_SET = new Set<string>(LOCKED_ADMIN_PERMISSIONS);

function cloneMatrix(source: Record<RoleName, readonly Permission[]>): RoleMatrixPayload {
  return {
    ADMIN: [...source.ADMIN],
    MANAGER: [...source.MANAGER],
    CASHIER: [...source.CASHIER],
    WAITER: [...source.WAITER],
    CHEF: [...source.CHEF],
  };
}

export default function AdminStaffRolesPage() {
  const { user } = useAdminBranch();
  const isAdmin = user?.role === "ADMIN";

  const [catalog, setCatalog] = useState<readonly PermissionCatalogItem[]>(PERMISSION_CATALOG);
  const [savedMatrix, setSavedMatrix] = useState<RoleMatrixPayload>(() =>
    cloneMatrix(DEFAULT_ROLE_PERMISSIONS),
  );
  const [draftMatrix, setDraftMatrix] = useState<RoleMatrixPayload>(() =>
    cloneMatrix(DEFAULT_ROLE_PERMISSIONS),
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [groupFilter, setGroupFilter] = useState<PermissionGroup | "ALL">("ALL");

  const fetchMatrixData = useCallback(async (signal?: AbortSignal) => {
    const res = await fetch("/api/admin/roles", { signal, cache: "no-store" });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || `Không thể tải ma trận phân quyền (HTTP ${res.status})`);
    }
    return (await res.json()) as {
      permissions?: PermissionCatalogItem[];
      matrix?: RoleMatrixPayload;
    };
  }, []);

  const loadMatrix = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchMatrixData();
      if (Array.isArray(data.permissions) && data.permissions.length > 0) {
        setCatalog(data.permissions);
      }
      if (data.matrix) {
        setSavedMatrix(cloneMatrix(data.matrix));
        setDraftMatrix(cloneMatrix(data.matrix));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tải ma trận phân quyền.");
    } finally {
      setLoading(false);
    }
  }, [fetchMatrixData]);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    async function init() {
      try {
        const data = await fetchMatrixData(controller.signal);
        if (!alive) return;
        if (Array.isArray(data.permissions) && data.permissions.length > 0) {
          setCatalog(data.permissions);
        }
        if (data.matrix) {
          setSavedMatrix(cloneMatrix(data.matrix));
          setDraftMatrix(cloneMatrix(data.matrix));
        }
        setError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Không thể tải ma trận phân quyền.");
      } finally {
        if (alive) setLoading(false);
      }
    }
    void init();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [fetchMatrixData]);

  const draftSets = useMemo(() => {
    return {
      ADMIN: new Set<Permission>(draftMatrix.ADMIN),
      MANAGER: new Set<Permission>(draftMatrix.MANAGER),
      CASHIER: new Set<Permission>(draftMatrix.CASHIER),
      WAITER: new Set<Permission>(draftMatrix.WAITER),
      CHEF: new Set<Permission>(draftMatrix.CHEF),
    };
  }, [draftMatrix]);

  const dirtyCount = useMemo(() => {
    let changes = 0;
    for (const role of ROLE_NAMES) {
      const a = new Set(savedMatrix[role]);
      const b = new Set(draftMatrix[role]);
      for (const perm of a) {
        if (!b.has(perm)) changes += 1;
      }
      for (const perm of b) {
        if (!a.has(perm)) changes += 1;
      }
    }
    return changes;
  }, [savedMatrix, draftMatrix]);

  const filteredCatalog = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalog.filter((item) => {
      if (groupFilter !== "ALL" && item.group !== groupFilter) return false;
      if (!q) return true;
      return `${item.code} ${item.label} ${item.description} ${item.group}`
        .toLowerCase()
        .includes(q);
    });
  }, [catalog, groupFilter, search]);

  const groupedPermissions = useMemo(() => {
    const map = new Map<PermissionGroup, PermissionCatalogItem[]>();
    for (const g of PERMISSION_GROUPS) {
      map.set(g, []);
    }
    for (const item of filteredCatalog) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return [...map.entries()].filter(([, items]) => items.length > 0);
  }, [filteredCatalog]);

  function togglePermission(role: RoleName, code: Permission) {
    if (role === "ADMIN" && LOCKED_SET.has(code)) {
      return;
    }
    setNotice(null);
    setDraftMatrix((prev) => {
      const current = new Set(prev[role]);
      if (current.has(code)) {
        current.delete(code);
      } else {
        current.add(code);
      }
      return {
        ...prev,
        [role]: [...current],
      };
    });
  }

  async function handleSave() {
    if (saving || dirtyCount === 0) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/roles", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ matrix: draftMatrix }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        matrix?: RoleMatrixPayload;
      };
      if (!res.ok) {
        throw new Error(body.error || `Không thể lưu ma trận phân quyền (HTTP ${res.status})`);
      }
      if (body.matrix) {
        setSavedMatrix(cloneMatrix(body.matrix));
        setDraftMatrix(cloneMatrix(body.matrix));
      } else {
        setSavedMatrix(cloneMatrix(draftMatrix));
      }
      setNotice("Đã lưu ma trận phân quyền và làm mới bộ nhớ đệm RBAC thành công.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể lưu thay đổi.");
    } finally {
      setSaving(false);
    }
  }

  async function handleResetDefault() {
    if (saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/roles", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resetToDefault: true }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        matrix?: RoleMatrixPayload;
      };
      if (!res.ok) {
        throw new Error(body.error || `Không thể khôi phục mặc định (HTTP ${res.status})`);
      }
      const next = body.matrix ? cloneMatrix(body.matrix) : cloneMatrix(DEFAULT_ROLE_PERMISSIONS);
      setSavedMatrix(next);
      setDraftMatrix(cloneMatrix(next));
      setNotice("Đã khôi phục toàn bộ ma trận phân quyền về cấu hình mặc định.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể khôi phục mặc định.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppShell
      title="Ma trận Phân quyền (RBAC)"
      subtitle="Tinh chỉnh trực tiếp 32 quyền thao tác theo từng vai trò nhân viên (UserRole × Permission)."
      right={
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/admin/staff"
            className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
          >
            <ArrowLeft size={15} />
            Danh sách nhân viên
          </Link>
          <button
            type="button"
            onClick={() => void loadMatrix()}
            disabled={loading || saving}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
            Làm mới
          </button>
          {isAdmin && (
            <>
              <button
                type="button"
                onClick={() => void handleResetDefault()}
                disabled={loading || saving}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-amber-300 hover:text-amber-800 disabled:opacity-50"
              >
                <RotateCcw size={15} />
                Khôi phục mặc định
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={loading || saving || dirtyCount === 0}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 text-xs font-black text-white hover:bg-[#0052a3] disabled:opacity-50 shadow-sm"
              >
                {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                Lưu thay đổi {dirtyCount > 0 ? `(${dirtyCount})` : ""}
              </button>
            </>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800"
          >
            <AlertCircle size={18} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800"
          >
            <ShieldCheck size={18} className="shrink-0" />
            <span>{notice}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm mã quyền hoặc mô tả (VD: order.checkout, hoàn tiền)..."
              className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-medium text-slate-900 focus:border-[#0066cc] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setGroupFilter("ALL")}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                groupFilter === "ALL"
                  ? "bg-[#0066cc] text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              Tất cả ({catalog.length})
            </button>
            {PERMISSION_GROUPS.map((group) => (
              <button
                key={group}
                type="button"
                onClick={() => setGroupFilter(group)}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                  groupFilter === group
                    ? "bg-[#0066cc] text-white"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                {group}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="flex h-64 items-center justify-center rounded-xl border border-slate-200 bg-white">
            <Loader2 size={30} className="animate-spin text-[#0066cc]" />
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50">
                    <th className="px-4 py-3 text-xs font-black uppercase tracking-wider text-slate-600">
                      Quyền thao tác
                    </th>
                    {ROLE_NAMES.map((role) => (
                      <th
                        key={role}
                        className="px-3 py-3 text-center text-xs font-black uppercase tracking-wider text-slate-700"
                      >
                        <div>{role}</div>
                        <div className="mt-0.5 text-[10px] font-semibold normal-case text-slate-500">
                          {draftSets[role].size}/{catalog.length} quyền
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {groupedPermissions.map(([groupName, items]) => (
                    <FragmentGroup
                      key={groupName}
                      groupName={groupName}
                      items={items}
                      draftSets={draftSets}
                      isAdmin={Boolean(isAdmin)}
                      onToggle={togglePermission}
                    />
                  ))}
                  {groupedPermissions.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-sm font-semibold text-slate-500">
                        Không tìm thấy quyền nào khớp bộ lọc hiện tại.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}

function FragmentGroup({
  groupName,
  items,
  draftSets,
  isAdmin,
  onToggle,
}: {
  groupName: PermissionGroup;
  items: PermissionCatalogItem[];
  draftSets: Record<RoleName, Set<Permission>>;
  isAdmin: boolean;
  onToggle: (role: RoleName, code: Permission) => void;
}) {
  return (
    <>
      <tr className="bg-blue-50/60">
        <td colSpan={6} className="px-4 py-2 text-xs font-black uppercase tracking-wider text-[#0066cc]">
          {groupName}
        </td>
      </tr>
      {items.map((item) => (
        <tr key={item.code} className="hover:bg-slate-50/80 transition-colors">
          <td className="px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold text-slate-900">{item.label}</span>
              <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600">
                {item.code}
              </code>
            </div>
            <div className="mt-0.5 text-xs text-slate-500">{item.description}</div>
          </td>
          {ROLE_NAMES.map((role) => {
            const checked = draftSets[role].has(item.code);
            const locked = role === "ADMIN" && LOCKED_SET.has(item.code);
            return (
              <td key={role} className="px-3 py-3 text-center">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  aria-label={`${ROLE_DISPLAY_NAMES[role]} — ${item.label}`}
                  disabled={!isAdmin || locked}
                  onClick={() => onToggle(role, item.code)}
                  title={
                    locked
                      ? "Quyền quản trị cốt lõi được khóa để chống tự khóa ADMIN"
                      : `${role}: ${item.code}`
                  }
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition ${
                    checked
                      ? locked
                        ? "border-slate-300 bg-slate-200 text-slate-700 cursor-not-allowed"
                        : "border-[#0066cc] bg-[#0066cc] text-white hover:bg-[#0052a3]"
                      : "border-slate-300 bg-white text-transparent hover:border-[#0066cc]"
                  } disabled:opacity-75`}
                >
                  {locked ? <Lock size={13} /> : <Check size={14} />}
                </button>
              </td>
            );
          })}
        </tr>
      ))}
    </>
  );
}
