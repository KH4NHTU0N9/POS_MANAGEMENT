"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Building2, ChevronLeft, ChevronRight, LogOut, Menu, X } from "lucide-react";
import {
  isAggregateSupportedPath,
  useAdminBranch,
  type AdminShellUser,
} from "@/components/AdminBranchContext";

type NavLinkItem = {
  href: string;
  label: string;
  roles?: readonly string[];
  permission?: string;
};

const NAV_ITEMS: readonly NavLinkItem[] = [
  { href: "/admin", label: "Tổng quan", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/menu", label: "Hàng hóa", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/inventory", label: "Tồn kho", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/customers", label: "Khách hàng", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/invoices", label: "Hóa đơn", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/purchases", label: "Nhập hàng", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/purchase-returns", label: "Trả nhập", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/suppliers", label: "Nhà cung cấp", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/stocktakes", label: "Kiểm kho", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/transfers", label: "Chuyển kho", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/tables", label: "Phòng/Bàn", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/reservations", label: "Đặt bàn", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/staff", label: "Nhân viên", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/promotions", label: "Khuyến mại", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/cashflow", label: "Sổ quỹ", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/branches", label: "Chi nhánh", roles: ["ADMIN"], permission: "admin.write" },
  { href: "/pos", label: "Bán hàng", roles: ["ADMIN", "MANAGER"] },
  { href: "/kds", label: "Bếp KDS", roles: ["ADMIN", "MANAGER"] },
  { href: "/display", label: "Màn hình phụ", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/reports", label: "Báo cáo", roles: ["ADMIN", "MANAGER"], permission: "report.read" },
  { href: "/admin/audit", label: "Kiểm toán", roles: ["ADMIN", "MANAGER"], permission: "audit.read" },
  { href: "/admin/settings", label: "Thiết lập", roles: ["ADMIN", "MANAGER"], permission: "settings.read" },
];

const ROLE_LABELS: Record<string, string> = {
  ADMIN: "Quản trị viên",
  MANAGER: "Quản lý",
  CASHIER: "Thu ngân",
  WAITER: "Phục vụ",
  CHEF: "Bếp trưởng",
};

function isNavActive(pathname: string | null, href: string): boolean {
  if (!pathname) return false;
  if (href === "/admin") return pathname === "/admin";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function getInitials(user: AdminShellUser | null): string {
  if (!user) return "--";
  const nameTrimmed = user.name?.trim();
  if (nameTrimmed) {
    const words = nameTrimmed.split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      return `${words[0]?.[0] ?? ""}${words[words.length - 1]?.[0] ?? ""}`.toUpperCase();
    }
    return nameTrimmed.slice(0, 2).toUpperCase();
  }
  const source = (user.email || user.phone || user.role || "NV").trim();
  const clean = source.split("@")[0]?.replace(/[^a-zA-Z0-9]/g, "") || "NV";
  return clean.slice(0, 2).toUpperCase();
}

export function AppShell({
  title,
  subtitle,
  right,
  children,
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const navScrollRef = useRef<HTMLDivElement>(null);

  const {
    user: ctxUser,
    branches,
    effectiveBranchId,
    isHqAggregate,
    setActiveBranchId,
  } = useAdminBranch();

  const [fallbackUser, setFallbackUser] = useState<AdminShellUser | null>(null);
  const [fallbackLoaded, setFallbackLoaded] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [mobileMenuPath, setMobileMenuPath] = useState<string | null>(null);

  const user = ctxUser ?? fallbackUser;
  const authLoaded = ctxUser !== null || fallbackLoaded;

  const mobileMenuOpen = mobileMenuPath === (pathname ?? "");
  const setMobileMenuOpen = (open: boolean) => {
    setMobileMenuPath(open ? (pathname ?? "") : null);
  };

  // Only fetch /api/auth/me when mounted outside AdminBranchProvider (e.g., standalone pages).
  useEffect(() => {
    if (ctxUser !== null) {
      return;
    }

    let alive = true;
    async function loadMe() {
      try {
        const res = await fetch("/api/auth/me", { credentials: "include" });
        if (!res.ok) return;
        const data = (await res.json()) as { user?: AdminShellUser | null };
        if (alive) {
          setFallbackUser(data.user ?? null);
        }
      } catch {
        // Ignore transient auth check errors; server DAL/proxy enforces auth
      } finally {
        if (alive) setFallbackLoaded(true);
      }
    }
    void loadMe();
    return () => {
      alive = false;
    };
  }, [ctxUser]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setMobileMenuPath(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileMenuOpen]);

  const visibleNavItems = useMemo(() => {
    if (!user) {
      return NAV_ITEMS.filter((item) => !item.roles || item.roles.includes("MANAGER"));
    }
    const permSet =
      Array.isArray(user.permissions) && user.permissions.length > 0
        ? new Set(user.permissions)
        : null;
    return NAV_ITEMS.filter((item) => {
      if (item.roles && !item.roles.includes(user.role)) return false;
      if (item.permission && permSet && !permSet.has(item.permission)) return false;
      return true;
    });
  }, [user]);

  function scrollNav(direction: "left" | "right") {
    const el = navScrollRef.current;
    if (!el) return;
    el.scrollBy({ left: direction === "left" ? -280 : 280, behavior: "smooth" });
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "include",
      });
    } finally {
      setFallbackUser(null);
      setLoggingOut(false);
      setMobileMenuOpen(false);
      router.push("/auth/admin");
      router.refresh();
    }
  }

  const isHqAdmin = Boolean(user && user.role === "ADMIN" && !user.branchId);
  const showAggregateOption = isAggregateSupportedPath(pathname);
  const switcherValue = showAggregateOption && isHqAggregate ? "" : (effectiveBranchId ?? "");

  const userBranchId = user?.branchId ?? null;
  const assignedBranchName = useMemo(() => {
    if (!userBranchId) return null;
    return branches.find((b) => b.id === userBranchId)?.name ?? "Chi nhánh phụ trách";
  }, [branches, userBranchId]);

  const displayName =
    user?.name?.trim() ||
    user?.email ||
    user?.phone ||
    (authLoaded ? "Chưa đăng nhập" : "Đang tải...");
  const displayRole = user ? ROLE_LABELS[user.role] ?? user.role : "Khách";

  return (
    <div className="min-h-screen flex flex-col bg-[#f8fafc] font-sans text-slate-900">
      {/* Top Navigation Bar */}
      <nav
        aria-label="Điều hướng chính"
        className="no-print h-16 bg-[#0066cc] sticky top-0 z-50 shadow-[0_4px_24px_rgba(0,102,204,0.18)] border-b border-white/15"
      >
        <div className="h-full px-4 sm:px-6 flex items-center gap-3">
          {/* Mobile Hamburger Trigger */}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Mở menu điều hướng"
            aria-expanded={mobileMenuOpen}
            className="lg:hidden flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white hover:bg-white/25 transition"
          >
            <Menu size={20} />
          </button>

          {/* Brand */}
          <Link href="/admin" className="flex items-center gap-2.5 shrink-0 group">
            <div className="w-9 h-9 rounded-xl bg-white flex items-center justify-center font-black text-[#0066cc] text-base shadow-md">
              P
            </div>
            <div className="flex flex-col">
              <span className="font-black text-white leading-none tracking-tight text-base whitespace-nowrap">
                POSmangement
              </span>
              <span className="text-[10px] font-bold text-white/90 uppercase tracking-[0.16em] mt-0.5 whitespace-nowrap">
                F&amp;B Enterprise
              </span>
            </div>
          </Link>

          {/* Desktop Scrollable Nav Links */}
          <div className="hidden lg:flex flex-1 min-w-0 items-center gap-1 mx-2">
            <button
              type="button"
              onClick={() => scrollNav("left")}
              aria-label="Cuộn thanh điều hướng sang trái"
              className="flex h-8 w-7 shrink-0 items-center justify-center rounded-lg bg-white/10 text-white hover:bg-white/20 transition"
            >
              <ChevronLeft size={16} />
            </button>

            <div
              ref={navScrollRef}
              className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar py-1"
            >
              {visibleNavItems.map((item) => {
                const active = isNavActive(pathname, item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={`shrink-0 whitespace-nowrap px-3.5 py-2 text-xs font-bold rounded-xl transition-colors ${
                      active
                        ? "bg-white text-[#0066cc] shadow-sm"
                        : "text-white/90 hover:text-white hover:bg-white/15"
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => scrollNav("right")}
              aria-label="Cuộn thanh điều hướng sang phải"
              className="flex h-8 w-7 shrink-0 items-center justify-center rounded-lg bg-white/10 text-white hover:bg-white/20 transition"
            >
              <ChevronRight size={16} />
            </button>
          </div>

          {/* Right Branch Switcher + User Account & Logout */}
          <div className="ml-auto flex items-center gap-2.5 shrink-0">
            {/* Persistent Branch Scope Indicator / HQ Switcher */}
            {isHqAdmin && branches.length > 0 ? (
              <div className="hidden sm:flex items-center gap-1.5 rounded-xl bg-white/15 border border-white/20 px-2.5 py-1.5 text-white">
                <Building2 size={14} className="shrink-0 text-white/90" aria-hidden="true" />
                <select
                  aria-label="Chọn chi nhánh làm việc"
                  value={switcherValue}
                  onChange={(e) => setActiveBranchId(e.target.value || null)}
                  className="max-w-[190px] bg-transparent text-xs font-bold text-white focus:outline-none cursor-pointer truncate"
                >
                  {showAggregateOption && (
                    <option value="" className="bg-white text-slate-900">
                      Tất cả chi nhánh (HQ)
                    </option>
                  )}
                  {branches.map((branch) => (
                    <option
                      key={branch.id}
                      value={branch.id}
                      className="bg-white text-slate-900"
                    >
                      {branch.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : assignedBranchName ? (
              <div
                title={`Chi nhánh phụ trách: ${assignedBranchName}`}
                className="hidden sm:inline-flex items-center gap-1.5 rounded-xl bg-white/15 border border-white/20 px-3 py-1.5 text-xs font-bold text-white max-w-[190px]"
              >
                <Building2 size={14} className="shrink-0 text-white/90" aria-hidden="true" />
                <span className="truncate">{assignedBranchName}</span>
              </div>
            ) : null}

            {user ? (
              <>
                <div className="hidden xl:flex flex-col items-end max-w-[160px]">
                  <span className="text-[11px] font-bold text-white/90 uppercase tracking-wider truncate">
                    {displayRole}
                  </span>
                  <span
                    className="text-xs font-semibold text-white truncate max-w-full"
                    title={displayName}
                  >
                    {displayName}
                  </span>
                </div>
                <div
                  aria-hidden="true"
                  title={`${displayRole} — ${displayName}`}
                  className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center text-xs font-black text-white border border-white/20 shrink-0"
                >
                  {getInitials(user)}
                </div>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  disabled={loggingOut}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 px-3 py-2 text-xs font-bold text-white hover:bg-white/25 disabled:opacity-60 transition whitespace-nowrap shrink-0"
                  title="Đăng xuất khỏi hệ thống"
                >
                  <LogOut size={15} />
                  <span className="hidden sm:inline">
                    {loggingOut ? "Đang thoát..." : "Đăng xuất"}
                  </span>
                </button>
              </>
            ) : authLoaded ? (
              <Link
                href="/auth/admin"
                className="inline-flex items-center rounded-xl bg-white px-3.5 py-2 text-xs font-bold text-[#0066cc] hover:bg-blue-50 transition whitespace-nowrap"
              >
                Đăng nhập
              </Link>
            ) : (
              <div className="h-9 w-24 rounded-xl bg-white/15 animate-pulse" />
            )}
          </div>
        </div>
      </nav>

      {/* Mobile / Tablet Navigation Drawer */}
      {mobileMenuOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Menu điều hướng"
          className="no-print fixed inset-0 z-[70] lg:hidden flex"
        >
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-10 flex w-72 max-w-[85vw] flex-col bg-white shadow-2xl h-full">
            <div className="flex h-16 items-center justify-between bg-[#0066cc] px-4 text-white">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-white flex items-center justify-center font-black text-[#0066cc]">
                  P
                </div>
                <div className="flex flex-col">
                  <span className="font-black leading-none text-sm">POSmangement</span>
                  <span className="text-[10px] font-bold text-white/90 uppercase tracking-widest mt-0.5">
                    F&amp;B Enterprise
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Đóng menu"
                className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/15 text-white hover:bg-white/25"
              >
                <X size={18} />
              </button>
            </div>

            {user && (
              <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 space-y-2">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-[#0066cc]">
                    {displayRole}
                  </div>
                  <div className="mt-0.5 text-sm font-semibold text-slate-900 truncate">
                    {displayName}
                  </div>
                </div>

                {isHqAdmin && branches.length > 0 ? (
                  <label className="block">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Chi nhánh làm việc
                    </span>
                    <div className="mt-1 flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-2.5 py-2">
                      <Building2 size={14} className="shrink-0 text-[#0066cc]" aria-hidden="true" />
                      <select
                        aria-label="Chọn chi nhánh làm việc (di động)"
                        value={switcherValue}
                        onChange={(e) => setActiveBranchId(e.target.value || null)}
                        className="w-full bg-transparent text-xs font-bold text-slate-900 focus:outline-none"
                      >
                        {showAggregateOption && (
                          <option value="">Tất cả chi nhánh (HQ)</option>
                        )}
                        {branches.map((branch) => (
                          <option key={branch.id} value={branch.id}>
                            {branch.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </label>
                ) : assignedBranchName ? (
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-bold text-[#0066cc]">
                    <Building2 size={13} className="shrink-0" aria-hidden="true" />
                    <span className="truncate">{assignedBranchName}</span>
                  </div>
                ) : null}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-3 space-y-1">
              {visibleNavItems.map((item) => {
                const active = isNavActive(pathname, item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`flex items-center rounded-xl px-3.5 py-2.5 text-sm font-bold transition ${
                      active
                        ? "bg-[#0066cc] text-white shadow-sm"
                        : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </div>

            <div className="border-t border-slate-200 p-3">
              {user ? (
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  disabled={loggingOut}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-60"
                >
                  <LogOut size={16} />
                  {loggingOut ? "Đang đăng xuất..." : "Đăng xuất"}
                </button>
              ) : (
                <Link
                  href="/auth/admin"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex w-full items-center justify-center rounded-xl bg-[#0066cc] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#0052a3]"
                >
                  Đăng nhập quản trị
                </Link>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Hero Header Section */}
      <header className="bg-white border-b border-slate-200/80 shadow-xs">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-6 sm:py-8 flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
              {title}
            </h1>
            {subtitle && (
              <div className="mt-2 flex items-center gap-2.5">
                <div className="w-1 h-4 bg-[#0066cc] rounded-full shrink-0" />
                <p className="text-slate-600 font-medium text-sm">{subtitle}</p>
              </div>
            )}
          </div>
          {right && <div className="flex flex-wrap items-center gap-2">{right}</div>}
        </div>
      </header>

      {/* Main Content Area */}
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        {children}
      </main>

      {/* Footer */}
      <footer className="no-print mt-16 border-t border-slate-200 bg-white py-8 px-4 flex flex-col items-center gap-2 text-center">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-[#0066cc] flex items-center justify-center font-black text-white text-xs">
            P
          </div>
          <span className="text-xs text-slate-700 font-extrabold uppercase tracking-[0.2em]">
            POSmangement
          </span>
        </div>
        <div className="text-xs text-slate-600 font-medium">
          © 2026 POSmangement. Toàn bộ quyền được bảo lưu.
        </div>
      </footer>
    </div>
  );
}
