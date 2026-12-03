"use client";

import { Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { Socket } from "socket.io-client";
import {
  AlertTriangle,
  Bell,
  Building2,
  CheckCheck,
  ChevronDown,
  ChefHat,
  KeyRound,
  LayoutGrid,
  LogOut,
  Menu,
  Monitor,
  ShieldCheck,
  Smartphone,
  Store,
  UserCheck,
  X,
} from "lucide-react";
import {
  isAggregateSupportedPath,
  useAdminBranch,
  type AdminShellUser,
} from "@/components/AdminBranchContext";
import { TwoFactorAccountModal } from "@/components/admin/TwoFactorAccountModal";
import { AccountProfileModal } from "@/components/admin/AccountProfileModal";
import { getVnDateKey } from "@/lib/format";
import { joinBranch } from "@/lib/socketClient";

const searchListeners = new Set<() => void>();
function emitSearchChange(): void {
  for (const listener of searchListeners) listener();
}
function subscribeSearchStore(callback: () => void): () => void {
  searchListeners.add(callback);
  if (typeof window === "undefined") {
    return () => searchListeners.delete(callback);
  }
  window.addEventListener("popstate", callback);
  return () => {
    searchListeners.delete(callback);
    window.removeEventListener("popstate", callback);
  };
}
function getSearchSnapshot(): string {
  return typeof window === "undefined" ? "" : window.location.search;
}
function getServerSearchSnapshot(): string {
  return "";
}
function SearchParamsObserver() {
  const searchParams = useSearchParams();
  useEffect(() => {
    emitSearchChange();
  }, [searchParams]);
  return null;
}

type NavSubItem = {
  href: string;
  label: string;
  roles?: readonly string[];
  permission?: string;
  matchExact?: boolean;
  matchQuery?: Record<string, string>;
};

type NavGroup = {
  id: string;
  label: string;
  href?: string;
  roles?: readonly string[];
  permission?: string;
  items?: readonly NavSubItem[];
};

const NAV_GROUPS: readonly NavGroup[] = [
  {
    id: "overview",
    label: "Tổng quan",
    href: "/admin",
    roles: ["ADMIN", "MANAGER"],
  },
  {
    id: "menu",
    label: "Thực đơn",
    roles: ["ADMIN", "MANAGER"],
    items: [
      { href: "/admin/menu", label: "Hàng hóa & Thực đơn", matchExact: true },
      {
        href: "/admin/menu?section=quick-notes",
        label: "Ghi chú món",
        matchQuery: { section: "quick-notes" },
      },
      {
        href: "/admin/menu?tab=pricing",
        label: "Bảng giá & Thuế",
        matchQuery: { tab: "pricing" },
      },
    ],
  },
  {
    id: "inventory",
    label: "Kho hàng",
    roles: ["ADMIN", "MANAGER"],
    items: [
      { href: "/admin/inventory", label: "Tồn kho FEFO" },
      { href: "/admin/stocktakes", label: "Kiểm kho" },
      { href: "/admin/manufacturing", label: "Sản xuất hàng hóa" },
      { href: "/admin/purchases", label: "Nhập hàng" },
      { href: "/admin/purchase-invoices", label: "Hóa đơn đầu vào" },
      { href: "/admin/purchase-returns", label: "Trả hàng nhập" },
      { href: "/admin/transfers", label: "Chuyển kho" },
      { href: "/admin/internal-use", label: "Xuất dùng nội bộ" },
      { href: "/admin/damage-items", label: "Xuất hủy hàng" },
      { href: "/admin/suppliers", label: "Nhà cung cấp" },
    ],
  },
  {
    id: "tables",
    label: "Phòng/Bàn",
    roles: ["ADMIN", "MANAGER"],
    items: [
      { href: "/admin/tables", label: "Danh sách phòng/bàn & QR" },
      { href: "/admin/reservations", label: "Quản trị Đặt bàn" },
      { href: "/reception", label: "Màn hình Lễ tân" },
      { href: "/admin/e-menu", label: "Gọi món qua mã QR" },
    ],
  },
  {
    id: "orders",
    label: "Đơn hàng",
    roles: ["ADMIN", "MANAGER"],
    items: [
      { href: "/admin/invoices", label: "Hóa đơn" },
      { href: "/admin/orders", label: "Phiếu đặt hàng" },
      { href: "/admin/returns", label: "Trả hàng" },
      { href: "/admin/e-invoices", label: "Hóa đơn điện tử" },
      { href: "/admin/delivery-partners", label: "Đối tác giao hàng" },
    ],
  },
  {
    id: "customers",
    label: "Khách hàng",
    roles: ["ADMIN", "MANAGER"],
    items: [
      { href: "/admin/customers", label: "Khách hàng & Công nợ" },
      { href: "/admin/promotions", label: "Khuyến mại & Voucher" },
      { href: "/admin/marketing", label: "Marketing, Zalo & Bán Online" },
    ],
  },
  {
    id: "staff",
    label: "Nhân viên",
    roles: ["ADMIN", "MANAGER"],
    items: [
      { href: "/admin/staff", label: "Danh sách & Phân quyền", matchExact: true },
      {
        href: "/admin/staff/roles",
        label: "Ma trận Phân quyền",
        roles: ["ADMIN"],
        permission: "admin.write",
      },
      { href: "/admin/staff/schedule", label: "Lịch làm việc" },
      { href: "/admin/staff/attendance", label: "Chấm công" },
      { href: "/admin/staff/commissions", label: "Hoa hồng" },
      { href: "/admin/staff/payroll", label: "Bảng lương" },
      { href: "/admin/staff/settings", label: "Thiết lập nhân viên" },
    ],
  },
  {
    id: "other",
    label: "Khác",
    roles: ["ADMIN", "MANAGER"],
    items: [
      { href: "/admin/cashflow", label: "Sổ quỹ" },
      { href: "/admin/reports", label: "Báo cáo & Phân tích", permission: "report.read" },
      { href: "/admin/forecasts", label: "Dự báo & Cảnh báo", permission: "report.read" },
      { href: "/store", label: "Website bán hàng" },
      { href: "/admin/tax-declaration", label: "Thuế & Kế toán HKD" },
      { href: "/admin/payment", label: "Thanh toán QR ngân hàng", permission: "settings.read" },
      { href: "/admin/audit", label: "Kiểm toán", permission: "audit.read" },
      {
        href: "/admin/branches",
        label: "Chi nhánh",
        roles: ["ADMIN"],
        permission: "admin.write",
      },
      { href: "/admin/settings", label: "Thiết lập cửa hàng", matchExact: true, permission: "settings.read" },
      { href: "/admin/settings/printers", label: "Máy in Bếp/Bar", permission: "settings.read" },
      { href: "/admin/settings/print-templates", label: "Mẫu in K80 / A4", permission: "settings.read" },
      { href: "/docs", label: "Hướng dẫn & Tài liệu" },
    ],
  },
];

const POS_LAUNCHERS = [
  {
    href: "/pos",
    label: "Thu ngân (/pos)",
    desc: "Bán hàng, sơ đồ bàn & thanh toán",
    icon: Store,
    prefetch: true,
  },
  {
    href: "/reception",
    label: "Lễ tân (/reception)",
    desc: "Lịch đặt bàn, tiếp đón & xếp bàn nhanh",
    icon: UserCheck,
    prefetch: false,
  },
  {
    href: "/waiter",
    label: "Phục vụ (/waiter)",
    desc: "Gọi món di động & bưng món",
    icon: Smartphone,
    prefetch: false,
  },
  {
    href: "/kds",
    label: "Nhà bếp (/kds)",
    desc: "Hiển thị chế biến HOT/COLD/BAR",
    icon: ChefHat,
    prefetch: true,
  },
  {
    href: "/display",
    label: "Màn hình phụ (/display)",
    desc: "Hiển thị giỏ hàng & VietQR cho khách",
    icon: Monitor,
    prefetch: true,
  },
] as const;

const ROLE_LABELS: Record<string, string> = {
  ADMIN: "Quản trị viên",
  MANAGER: "Quản lý",
  CASHIER: "Thu ngân",
  WAITER: "Phục vụ",
  CHEF: "Bếp trưởng",
};

type NotificationItem = {
  id: string;
  branchScope: string;
  title: string;
  body: string;
  href: string;
  severity: "info" | "warning" | "danger";
  createdAt: string;
  read: boolean;
};

function stripQuery(href: string): string {
  const idx = href.indexOf("?");
  return idx >= 0 ? href.slice(0, idx) : href;
}

function isSubItemActive(
  pathname: string | null,
  currentSearch: string,
  item: NavSubItem,
): boolean {
  if (!pathname) return false;
  const baseHref = stripQuery(item.href);

  if (item.matchQuery) {
    if (pathname !== baseHref) return false;
    const params = new URLSearchParams(currentSearch);
    return Object.entries(item.matchQuery).every(([k, v]) => params.get(k) === v);
  }

  if (baseHref === "/admin/menu") {
    if (pathname !== "/admin/menu") return false;
    const params = new URLSearchParams(currentSearch);
    return !params.get("section") && params.get("tab") !== "pricing";
  }

  if (item.matchExact) {
    return pathname === baseHref;
  }

  return pathname === baseHref || pathname.startsWith(`${baseHref}/`);
}

function isGroupActive(
  pathname: string | null,
  currentSearch: string,
  group: NavGroup,
): boolean {
  if (!pathname) return false;
  if (group.href) {
    return pathname === group.href;
  }
  return (group.items ?? []).some((item) => isSubItemActive(pathname, currentSearch, item));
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
  const navContainerRef = useRef<HTMLDivElement>(null);

  const {
    user: ctxUser,
    branches,
    effectiveBranchId,
    isHqAggregate,
    setActiveBranchId,
    withBranchParam,
  } = useAdminBranch();

  const [fallbackUser, setFallbackUser] = useState<AdminShellUser | null>(null);
  const [fallbackLoaded, setFallbackLoaded] = useState(false);
  const [twoFaOverride, setTwoFaOverride] = useState<boolean | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [mobileMenuPath, setMobileMenuPath] = useState<string | null>(null);
  const [openMenuState, setOpenMenuState] = useState<{ path: string; id: string } | null>(null);
  const [mobileGroupOverride, setMobileGroupOverride] = useState<{ path: string; id: string | null } | null>(null);
  const currentSearch = useSyncExternalStore(
    subscribeSearchStore,
    getSearchSnapshot,
    getServerSearchSnapshot,
  );
  const [twoFaModalOpen, setTwoFaModalOpen] = useState(false);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [profileOverride, setProfileOverride] = useState<{ name: string; email: string | null } | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  const user = ctxUser ?? fallbackUser;
  const authLoaded = ctxUser !== null || fallbackLoaded;
  const effectiveTwoFactorEnabled = twoFaOverride ?? Boolean(user?.twoFactorEnabled);

  const mobileMenuOpen = mobileMenuPath === (pathname ?? "");
  const setMobileMenuOpen = (open: boolean) => {
    setMobileMenuPath(open ? (pathname ?? "") : null);
  };

  const openMenu = openMenuState?.path === (pathname ?? "") ? openMenuState.id : null;
  const setOpenMenu = (next: string | null | ((prev: string | null) => string | null)) => {
    const pathKey = pathname ?? "";
    setOpenMenuState((prevState) => {
      const prevId = prevState?.path === pathKey ? prevState.id : null;
      const nextId = typeof next === "function" ? next(prevId) : next;
      return nextId ? { path: pathKey, id: nextId } : null;
    });
  };

  // Only fetch /api/auth/me when mounted outside AdminBranchProvider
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
        // Ignore transient auth check errors
      } finally {
        if (alive) setFallbackLoaded(true);
      }
    }
    void loadMe();
    return () => {
      alive = false;
    };
  }, [ctxUser]);

  // Close menus on outside click or Escape
  useEffect(() => {
    if (!openMenu && !mobileMenuOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpenMenuState(null);
        setMobileMenuPath(null);
      }
    }
    function onMouseDown(e: MouseEvent) {
      if (navContainerRef.current && !navContainerRef.current.contains(e.target as Node)) {
        setOpenMenuState(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [openMenu, mobileMenuOpen]);

  // Non-blocking alert synthesis + Socket.IO realtime subscription for Notification Inbox
  useEffect(() => {
    if (!user) return;
    let alive = true;
    const controller = new AbortController();
    const currentScope = effectiveBranchId ?? "ALL";

    function pushNotifications(incoming: NotificationItem[]) {
      if (incoming.length === 0) return;
      setNotifications((prev) => {
        const map = new Map<string, NotificationItem>();
        for (const item of prev) {
          if (item.branchScope === currentScope) {
            map.set(item.id, item);
          }
        }
        for (const item of incoming) {
          if (item.branchScope !== currentScope) continue;
          const existing = map.get(item.id);
          map.set(item.id, existing ? { ...item, read: existing.read } : item);
        }
        return [...map.values()].slice(0, 30);
      });
    }

    function reconcileOperationalAlerts(incoming: NotificationItem[], replaceAlerts: boolean) {
      setNotifications((prev) => {
        const prevSameScope = prev.filter((item) => item.branchScope === currentScope);
        if (!replaceAlerts) {
          return prevSameScope.slice(0, 30);
        }
        const prevById = new Map(prevSameScope.map((item) => [item.id, item]));
        const map = new Map<string, NotificationItem>();
        for (const item of incoming) {
          const existing = prevById.get(item.id);
          map.set(item.id, existing ? { ...item, read: existing.read } : item);
        }
        for (const item of prevSameScope) {
          if (!item.id.startsWith("alert-")) {
            map.set(item.id, item);
          }
        }
        return [...map.values()].slice(0, 30);
      });
    }

    async function loadOperationalAlerts() {
      const statsUrl = withBranchParam("/api/admin/stats?range=today", { allowAggregate: true });
      const forecastUrl = withBranchParam("/api/admin/forecasts?horizon=7", { allowAggregate: false });
      const resvUrl = effectiveBranchId
        ? `/api/pos/reservations?branchId=${encodeURIComponent(effectiveBranchId)}&dateKey=${encodeURIComponent(getVnDateKey())}`
        : null;

      const [statsRes, forecastRes, resvRes] = await Promise.allSettled([
        fetch(statsUrl, { signal: controller.signal, cache: "no-store" }),
        fetch(forecastUrl, { signal: controller.signal, cache: "no-store" }),
        resvUrl ? fetch(resvUrl, { signal: controller.signal, cache: "no-store" }) : Promise.resolve(null),
      ]);

      if (!alive) return;
      const synthesized: NotificationItem[] = [];
      const nowIso = new Date().toISOString();
      let fetchedAnyOk = false;

      if (statsRes.status === "fulfilled" && statsRes.value.ok) {
        fetchedAnyOk = true;
        const payload = (await statsRes.value.json().catch(() => ({}))) as {
          stats?: {
            lowStockCount?: number;
            nearExpiryCount?: number;
            fraudAlertCount?: number;
            overdueDebtCount?: number;
          };
        };
        const st = payload.stats;
        if (st && (st.lowStockCount ?? 0) > 0) {
          synthesized.push({
            id: "alert-low-stock",
            branchScope: currentScope,
            title: "Tồn kho dưới định mức",
            body: `Có ${st.lowStockCount} nguyên liệu sắp hết cần nhập bổ sung.`,
            href: "/admin/inventory",
            severity: "warning",
            createdAt: nowIso,
            read: false,
          });
        }
        if (st && (st.nearExpiryCount ?? 0) > 0) {
          synthesized.push({
            id: "alert-near-expiry",
            branchScope: currentScope,
            title: "Lô hàng cận hạn FEFO",
            body: `Có ${st.nearExpiryCount} lô nguyên liệu sắp hết hạn trong 14 ngày tới.`,
            href: "/admin/inventory",
            severity: "warning",
            createdAt: nowIso,
            read: false,
          });
        }
        if (st && (st.fraudAlertCount ?? 0) > 0) {
          synthesized.push({
            id: "alert-fraud",
            branchScope: currentScope,
            title: "Cảnh báo kiểm toán",
            body: `Ghi nhận ${st.fraudAlertCount} sự kiện bất thường (hủy món / in tạm tính / mở két).`,
            href: "/admin/audit",
            severity: "danger",
            createdAt: nowIso,
            read: false,
          });
        }
      }

      if (forecastRes.status === "fulfilled" && forecastRes.value.ok) {
        fetchedAnyOk = true;
        const fcPayload = (await forecastRes.value.json().catch(() => ({}))) as {
          alerts?: Array<{
            id: string;
            category: "STOCK_CRITICAL" | "STOCK_WARNING" | "EXPIRY" | "DEBT";
            severity: "CRITICAL" | "WARNING";
            title: string;
            detail: string;
          }>;
        };
        for (const alert of (fcPayload.alerts ?? []).slice(0, 8)) {
          synthesized.push({
            id: `alert-fc-${alert.id}`,
            branchScope: currentScope,
            title: alert.title,
            body: alert.detail,
            href: alert.category === "DEBT" ? "/admin/customers" : "/admin/forecasts",
            severity: alert.severity === "CRITICAL" ? "danger" : "warning",
            createdAt: nowIso,
            read: false,
          });
        }
      }

      if (resvRes.status === "fulfilled" && resvRes.value && resvRes.value.ok) {
        fetchedAnyOk = true;
        const payload = (await resvRes.value.json().catch(() => ({}))) as {
          reservations?: Array<{
            id: string;
            customerName?: string;
            guestCount?: number;
            reservedAt?: string;
            status?: string;
          }>;
        };
        const nowMs = Date.now();
        const upcoming = (payload.reservations ?? []).filter((r) => {
          if (r.status !== "CONFIRMED" && r.status !== "PENDING") return false;
          if (!r.reservedAt) return false;
          const ts = Date.parse(r.reservedAt);
          return Number.isFinite(ts) && ts >= nowMs - 15 * 60_000 && ts <= nowMs + 60 * 60_000;
        });
        if (upcoming.length > 0) {
          synthesized.push({
            id: `alert-resv-${upcoming[0]!.id}`,
            branchScope: currentScope,
            title: "Khách đặt bàn sắp đến",
            body: `${upcoming[0]!.customerName || "Khách đặt bàn"} (${upcoming[0]!.guestCount ?? 2} khách) sắp đến trong 60 phút.`,
            href: "/admin/reservations",
            severity: "info",
            createdAt: nowIso,
            read: false,
          });
        }
      }

      reconcileOperationalAlerts(synthesized, fetchedAnyOk);
    }

    void loadOperationalAlerts();

    let attachedSocket: Socket | null = null;
    const onQrOrder = (payload: { tableName?: string; orderId?: string }) => {
      pushNotifications([
        {
          id: `rt-qr-order-${payload?.orderId ?? Date.now()}`,
          branchScope: currentScope,
          title: "Đơn QR mới chờ duyệt",
          body: payload?.tableName
            ? `Bàn ${payload.tableName} vừa gửi đơn gọi món qua QR.`
            : "Có đơn hàng QR mới đang chờ nhân viên xác nhận.",
          href: "/pos",
          severity: "info",
          createdAt: new Date().toISOString(),
          read: false,
        },
      ]);
    };
    const onServiceReq = (payload: { tableName?: string; type?: string }) => {
      pushNotifications([
        {
          id: `rt-svc-${Date.now()}`,
          branchScope: currentScope,
          title: "Yêu cầu phục vụ / thanh toán",
          body: payload?.tableName
            ? `Bàn ${payload.tableName} vừa gửi yêu cầu (${payload.type ?? "hỗ trợ"}).`
            : "Có bàn vừa gửi yêu cầu thanh toán hoặc gọi phục vụ.",
          href: "/pos",
          severity: "warning",
          createdAt: new Date().toISOString(),
          read: false,
        },
      ]);
    };
    const onGenericNotify = (payload: { title?: string; body?: string; href?: string }) => {
      pushNotifications([
        {
          id: `rt-note-${Date.now()}`,
          branchScope: currentScope,
          title: payload?.title || "Thông báo hệ thống",
          body: payload?.body || "Có cập nhật vận hành mới.",
          href: payload?.href || "/admin",
          severity: "info",
          createdAt: new Date().toISOString(),
          read: false,
        },
      ]);
    };

    if (effectiveBranchId) {
      void (async () => {
        try {
          const s = await joinBranch(effectiveBranchId, "all");
          if (!alive) return;
          attachedSocket = s;
          s.on("qr:order_pending", onQrOrder);
          s.on("qr:service_request", onServiceReq);
          s.on("pos:service_request", onServiceReq);
          s.on("notification:new", onGenericNotify);
        } catch {
          // Graceful offline fallback when realtime socket server is not running
        }
      })();
    }

    return () => {
      alive = false;
      controller.abort();
      if (attachedSocket) {
        attachedSocket.off("qr:order_pending", onQrOrder);
        attachedSocket.off("qr:service_request", onServiceReq);
        attachedSocket.off("pos:service_request", onServiceReq);
        attachedSocket.off("notification:new", onGenericNotify);
      }
    };
  }, [user, effectiveBranchId, withBranchParam]);

  const visibleNavGroups = useMemo(() => {
    const permSet =
      user && Array.isArray(user.permissions)
        ? new Set(user.permissions)
        : null;
    const role = user?.role ?? "MANAGER";

    return NAV_GROUPS.map((group) => {
      if (group.roles && !group.roles.includes(role)) return null;
      if (group.permission && permSet && !permSet.has(group.permission)) return null;

      if (!group.items) {
        return group;
      }

      const filteredItems = group.items.filter((item) => {
        if (item.roles && !item.roles.includes(role)) return false;
        if (item.permission && permSet && !permSet.has(item.permission)) return false;
        return true;
      });

      if (filteredItems.length === 0) return null;
      return { ...group, items: filteredItems };
    }).filter((g): g is NavGroup => g !== null);
  }, [user]);

  const activeGroupId = useMemo(
    () => visibleNavGroups.find((g) => isGroupActive(pathname, currentSearch, g))?.id ?? null,
    [pathname, currentSearch, visibleNavGroups],
  );
  const expandedMobileGroup =
    mobileGroupOverride?.path === (pathname ?? "") ? mobileGroupOverride.id : activeGroupId;
  const setExpandedMobileGroup = (updater: (prev: string | null) => string | null) => {
    const pathKey = pathname ?? "";
    setMobileGroupOverride((prev) => {
      const current = prev?.path === pathKey ? prev.id : activeGroupId;
      return { path: pathKey, id: updater(current) };
    });
  };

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
      setOpenMenu(null);
      setMobileMenuOpen(false);
      router.push("/auth/admin");
      router.refresh();
    }
  }

  const activeBranchScope = effectiveBranchId ?? "ALL";
  const visibleNotifications = useMemo(
    () => notifications.filter((n) => n.branchScope === activeBranchScope),
    [notifications, activeBranchScope],
  );

  function markAllNotificationsRead() {
    setNotifications((prev) =>
      prev.map((n) => (n.branchScope === activeBranchScope ? { ...n, read: true } : n)),
    );
  }

  const unreadCount = visibleNotifications.filter((n) => !n.read).length;

  const isHqAdmin = Boolean(user && user.role === "ADMIN" && !user.branchId);
  const showAggregateOption = isAggregateSupportedPath(pathname);
  const switcherValue = showAggregateOption && isHqAggregate ? "" : (effectiveBranchId ?? "");

  const userBranchId = user?.branchId ?? null;
  const assignedBranchName = useMemo(() => {
    if (!userBranchId) return null;
    return branches.find((b) => b.id === userBranchId)?.name ?? "Chi nhánh phụ trách";
  }, [branches, userBranchId]);

  const displayName =
    profileOverride?.name?.trim() ||
    user?.name?.trim() ||
    user?.email ||
    user?.phone ||
    (authLoaded ? "Chưa đăng nhập" : "Đang tải...");
  const displayRole = user ? ROLE_LABELS[user.role] ?? user.role : "Khách";

  return (
    <div className="min-h-screen flex flex-col bg-[#f8fafc] font-sans text-slate-900">
      <Suspense fallback={null}>
        <SearchParamsObserver />
      </Suspense>
      {/* Top Navigation Bar */}
      <nav
        ref={navContainerRef}
        aria-label="Điều hướng chính"
        className="no-print h-16 bg-[#0066cc] sticky top-0 z-50 shadow-[0_4px_24px_rgba(0,102,204,0.18)] border-b border-white/15"
      >
        <div className="h-full px-3 xl:px-5 flex items-center gap-2">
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
          <Link href="/admin" className="flex items-center gap-2 shrink-0 group">
            <div className="w-8 h-8 xl:w-9 xl:h-9 rounded-xl bg-white flex items-center justify-center font-black text-[#0066cc] text-sm xl:text-base shadow-md">
              P
            </div>
            <div className="flex flex-col">
              <span className="font-black text-white leading-none tracking-tight text-sm xl:text-base whitespace-nowrap">
                POSmangement
              </span>
              <span className="hidden 2xl:block text-[10px] font-bold text-white/90 uppercase tracking-[0.16em] mt-0.5 whitespace-nowrap">
                F&amp;B Enterprise
              </span>
            </div>
          </Link>

          {/* Desktop 8-Group Dropdown Navigation */}
          <div className="hidden lg:flex flex-1 min-w-0 items-center gap-0.5 xl:gap-1 mx-1">
            {visibleNavGroups.map((group) => {
              const active = isGroupActive(pathname, currentSearch, group);
              const isOpen = openMenu === group.id;

              if (group.href && !group.items) {
                return (
                  <Link
                    key={group.id}
                    href={group.href}
                    aria-current={active ? "page" : undefined}
                    onClick={() => setOpenMenu(null)}
                    className={`shrink-0 whitespace-nowrap px-2 xl:px-2.5 py-1.5 text-[11px] xl:text-xs font-bold rounded-xl transition-colors ${
                      active
                        ? "bg-white text-[#0066cc] shadow-sm"
                        : "text-white/95 hover:text-white hover:bg-white/15"
                    }`}
                  >
                    {group.label}
                  </Link>
                );
              }

              return (
                <div key={group.id} className="relative shrink-0">
                  <button
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={isOpen}
                    onClick={() => setOpenMenu((prev) => (prev === group.id ? null : group.id))}
                    className={`inline-flex items-center gap-0.5 xl:gap-1 whitespace-nowrap px-2 xl:px-2.5 py-1.5 text-[11px] xl:text-xs font-bold rounded-xl transition-colors ${
                      active || isOpen
                        ? "bg-white text-[#0066cc] shadow-sm"
                        : "text-white/95 hover:text-white hover:bg-white/15"
                    }`}
                  >
                    <span>{group.label}</span>
                    <ChevronDown
                      size={12}
                      className={`transition-transform ${isOpen ? "rotate-180" : ""}`}
                    />
                  </button>

                  {isOpen && group.items && (
                    <div
                      role="menu"
                      aria-label={group.label}
                      className="absolute left-0 top-full mt-2 w-60 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl z-50"
                    >
                      {group.items.map((sub) => {
                        const subActive = isSubItemActive(pathname, currentSearch, sub);
                        return (
                          <Link
                            key={sub.href}
                            href={sub.href}
                            prefetch={false}
                            role="menuitem"
                            onClick={() => setOpenMenu(null)}
                            className={`flex items-center justify-between rounded-lg px-3 py-2 text-xs font-bold transition ${
                              subActive
                                ? "bg-blue-50 text-[#0066cc]"
                                : "text-slate-700 hover:bg-slate-50 hover:text-slate-900"
                            }`}
                          >
                            <span>{sub.label}</span>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Right Utility Bar: Branch Switcher + POS Launcher + Notification Inbox + Account Menu */}
          <div className="ml-auto flex items-center gap-1.5 shrink-0">
            {/* Persistent Branch Scope Indicator / HQ Switcher */}
            {isHqAdmin && branches.length > 0 ? (
              <div className="hidden sm:flex items-center gap-1 rounded-xl bg-white/15 border border-white/20 px-2 py-1.5 text-white">
                <Building2 size={13} className="shrink-0 text-white/90" aria-hidden="true" />
                <select
                  aria-label="Chọn chi nhánh làm việc"
                  value={switcherValue}
                  onChange={(e) => setActiveBranchId(e.target.value || null)}
                  className="max-w-[125px] 2xl:max-w-[165px] bg-transparent text-[11px] xl:text-xs font-bold text-white focus:outline-none cursor-pointer truncate"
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
                className="hidden sm:inline-flex items-center gap-1 rounded-xl bg-white/15 border border-white/20 px-2 py-1.5 text-[11px] xl:text-xs font-bold text-white max-w-[125px] 2xl:max-w-[165px]"
              >
                <Building2 size={13} className="shrink-0 text-white/90" aria-hidden="true" />
                <span className="truncate">{assignedBranchName}</span>
              </div>
            ) : null}

            {/* POS Launcher Dropdown */}
            <div className="relative hidden md:block">
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={openMenu === "__pos_launcher"}
                onClick={() =>
                  setOpenMenu((prev) => (prev === "__pos_launcher" ? null : "__pos_launcher"))
                }
                className="inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-1.5 text-[11px] xl:text-xs font-black text-[#0066cc] hover:bg-blue-50 transition shadow-sm whitespace-nowrap"
              >
                <LayoutGrid size={13} />
                <span>Màn hình POS</span>
                <ChevronDown size={12} />
              </button>

              {openMenu === "__pos_launcher" && (
                <div
                  role="menu"
                  aria-label="POS Launcher"
                  className="absolute right-0 top-full mt-2 w-72 rounded-xl border border-slate-200 bg-white p-2 shadow-xl z-50 space-y-1"
                >
                  <div className="px-2.5 py-1 text-[10px] font-black uppercase tracking-wider text-slate-400">
                    Chuyển nhanh màn hình vận hành
                  </div>
                  {POS_LAUNCHERS.map((entry) => {
                    const Icon = entry.icon;
                    return (
                      <Link
                        key={entry.href}
                        href={entry.href}
                        prefetch={entry.prefetch}
                        role="menuitem"
                        onClick={() => setOpenMenu(null)}
                        className="flex items-start gap-2.5 rounded-lg px-2.5 py-2 hover:bg-blue-50/80 transition"
                      >
                        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-[#0066cc]">
                          <Icon size={16} />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-black text-slate-900">{entry.label}</div>
                          <div className="text-[11px] text-slate-500">{entry.desc}</div>
                        </div>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Realtime Notification Inbox */}
            {user && (
              <div className="relative">
                <button
                  type="button"
                  aria-label="Hộp thư thông báo"
                  aria-expanded={openMenu === "__notifications"}
                  aria-controls="appshell-notification-inbox"
                  onClick={() =>
                    setOpenMenu((prev) => (prev === "__notifications" ? null : "__notifications"))
                  }
                  className="relative flex h-9 w-9 items-center justify-center rounded-xl bg-white/15 text-white hover:bg-white/25 transition"
                >
                  <Bell size={17} />
                  {unreadCount > 0 && (
                    <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-black text-white shadow">
                      {unreadCount > 9 ? "9+" : unreadCount}
                    </span>
                  )}
                </button>

                {openMenu === "__notifications" && (
                  <div
                    id="appshell-notification-inbox"
                    role="region"
                    aria-label="Hộp thư thông báo vận hành"
                    className="absolute right-0 top-full mt-2 w-80 sm:w-96 rounded-xl border border-slate-200 bg-white shadow-2xl z-50 overflow-hidden"
                  >
                    <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
                      <span className="text-xs font-black text-slate-900">
                        Thông báo vận hành ({visibleNotifications.length})
                      </span>
                      {unreadCount > 0 && (
                        <button
                          type="button"
                          onClick={markAllNotificationsRead}
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0066cc] hover:underline"
                        >
                          <CheckCheck size={13} />
                          Đọc tất cả
                        </button>
                      )}
                    </div>
                    <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                      {visibleNotifications.length === 0 ? (
                        <div className="px-4 py-8 text-center text-xs font-semibold text-slate-500">
                          Hiện chưa có cảnh báo hay thông báo mới.
                        </div>
                      ) : (
                        visibleNotifications.map((item) => (
                          <Link
                            key={item.id}
                            href={item.href}
                            prefetch={false}
                            onClick={() => {
                              setNotifications((prev) =>
                                prev.map((n) => (n.id === item.id ? { ...n, read: true } : n)),
                              );
                              setOpenMenu(null);
                            }}
                            className={`flex items-start gap-2.5 px-4 py-3 hover:bg-slate-50 transition ${
                              item.read ? "opacity-75" : "bg-blue-50/30"
                            }`}
                          >
                            <AlertTriangle
                              size={15}
                              className={`mt-0.5 shrink-0 ${
                                item.severity === "danger"
                                  ? "text-rose-600"
                                  : item.severity === "warning"
                                    ? "text-amber-600"
                                    : "text-[#0066cc]"
                              }`}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-black text-slate-900">{item.title}</div>
                              <div className="mt-0.5 text-[11px] text-slate-600 leading-snug">
                                {item.body}
                              </div>
                            </div>
                          </Link>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Account Menu Dropdown */}
            {user ? (
              <div className="relative">
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={openMenu === "__account"}
                  onClick={() =>
                    setOpenMenu((prev) => (prev === "__account" ? null : "__account"))
                  }
                  className="flex items-center gap-1.5 rounded-xl bg-white/15 border border-white/20 px-2 py-1.5 text-white hover:bg-white/25 transition"
                >
                  <div className="hidden 2xl:flex flex-col items-end max-w-[120px]">
                    <span className="text-[10px] font-bold text-white/90 uppercase tracking-wider truncate">
                      {displayRole}
                    </span>
                    <span className="text-xs font-semibold text-white truncate max-w-full">
                      {displayName}
                    </span>
                  </div>
                  <div className="w-7 h-7 rounded-lg bg-white/20 flex items-center justify-center text-[11px] font-black text-white shrink-0">
                    {getInitials(user)}
                  </div>
                  <ChevronDown size={13} className="text-white/90" />
                </button>

                {openMenu === "__account" && (
                  <div
                    role="menu"
                    aria-label="Menu tài khoản"
                    className="absolute right-0 top-full mt-2 w-64 rounded-xl border border-slate-200 bg-white p-2 shadow-xl z-50 space-y-1"
                  >
                    <div className="rounded-lg bg-slate-50 px-3 py-2.5 border border-slate-100">
                      <div className="text-xs font-black text-slate-900 truncate">{displayName}</div>
                      <div className="mt-0.5 text-[11px] font-semibold text-slate-500">
                        {displayRole} · {assignedBranchName ?? "Toàn chuỗi HQ"}
                      </div>
                      <div className="mt-1.5 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold bg-white border border-slate-200 text-slate-700">
                        <ShieldCheck
                          size={12}
                          className={effectiveTwoFactorEnabled ? "text-emerald-600" : "text-slate-400"}
                        />
                        {effectiveTwoFactorEnabled ? "2FA: Đang bật" : "2FA: Chưa bật"}
                      </div>
                    </div>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenu(null);
                        setAccountModalOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold text-slate-700 hover:bg-blue-50 hover:text-[#0066cc]"
                    >
                      <UserCheck size={15} />
                      <span>Hồ sơ tài khoản & Thiết bị</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenu(null);
                        setTwoFaModalOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold text-slate-700 hover:bg-blue-50 hover:text-[#0066cc]"
                    >
                      <ShieldCheck size={15} />
                      <span>Bảo mật 2 lớp (2FA TOTP)</span>
                    </button>

                    <Link
                      href="/admin/staff"
                      prefetch={false}
                      role="menuitem"
                      onClick={() => setOpenMenu(null)}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold text-slate-700 hover:bg-blue-50 hover:text-[#0066cc]"
                    >
                      <KeyRound size={15} />
                      <span>Đổi mật khẩu / PIN</span>
                    </Link>

                    {user.role === "ADMIN" && (
                      <Link
                        href="/admin/staff/roles"
                        prefetch={false}
                        role="menuitem"
                        onClick={() => setOpenMenu(null)}
                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold text-slate-700 hover:bg-blue-50 hover:text-[#0066cc]"
                      >
                        <UserCheck size={15} />
                        <span>Ma trận phân quyền</span>
                      </Link>
                    )}

                    <div className="border-t border-slate-100 pt-1">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => void handleLogout()}
                        disabled={loggingOut}
                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-60"
                      >
                        <LogOut size={15} />
                        <span>{loggingOut ? "Đang đăng xuất..." : "Đăng xuất"}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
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
          <div className="relative z-10 flex w-80 max-w-[85vw] flex-col bg-white shadow-2xl h-full">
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
              <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="min-w-0">
                    <div className="text-xs font-bold uppercase tracking-wider text-[#0066cc]">
                      {displayRole}
                    </div>
                    <div className="mt-0.5 text-sm font-semibold text-slate-900 truncate">
                      {displayName}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setTwoFaModalOpen(true);
                    }}
                    className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-[11px] font-bold text-[#0066cc]"
                  >
                    {effectiveTwoFactorEnabled ? "2FA Bật" : "Bật 2FA"}
                  </button>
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

                {/* 2x2 POS Launcher Quick Buttons */}
                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  {POS_LAUNCHERS.map((entry) => {
                    const Icon = entry.icon;
                    return (
                      <Link
                        key={entry.href}
                        href={entry.href}
                        prefetch={entry.prefetch}
                        onClick={() => setMobileMenuOpen(false)}
                        className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-bold text-slate-800 hover:border-blue-300 hover:text-[#0066cc]"
                      >
                        <Icon size={14} className="text-[#0066cc] shrink-0" />
                        <span className="truncate">{entry.label.split(" ")[0]}</span>
                      </Link>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-3 space-y-1">
              {visibleNavGroups.map((group) => {
                const active = isGroupActive(pathname, currentSearch, group);
                if (group.href && !group.items) {
                  return (
                    <Link
                      key={group.id}
                      href={group.href}
                      onClick={() => setMobileMenuOpen(false)}
                      className={`flex items-center rounded-xl px-3.5 py-2.5 text-sm font-bold transition ${
                        active
                          ? "bg-[#0066cc] text-white shadow-sm"
                          : "text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      {group.label}
                    </Link>
                  );
                }

                const isExpanded = expandedMobileGroup === group.id;
                return (
                  <div key={group.id} className="rounded-xl border border-slate-100 overflow-hidden">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedMobileGroup((prev) => (prev === group.id ? null : group.id))
                      }
                      className={`flex w-full items-center justify-between px-3.5 py-2.5 text-sm font-bold transition ${
                        active ? "bg-blue-50 text-[#0066cc]" : "text-slate-800 hover:bg-slate-50"
                      }`}
                    >
                      <span>{group.label}</span>
                      <ChevronDown
                        size={15}
                        className={`transition-transform ${isExpanded ? "rotate-180" : ""}`}
                      />
                    </button>
                    {isExpanded && group.items && (
                      <div className="bg-slate-50/70 px-2 pb-2 pt-1 space-y-0.5">
                        {group.items.map((sub) => {
                          const subActive = isSubItemActive(pathname, currentSearch, sub);
                          return (
                            <Link
                              key={sub.href}
                              href={sub.href}
                              prefetch={false}
                              onClick={() => setMobileMenuOpen(false)}
                              className={`block rounded-lg px-3 py-2 text-xs font-bold transition ${
                                subActive
                                  ? "bg-[#0066cc] text-white"
                                  : "text-slate-600 hover:bg-white hover:text-slate-900"
                              }`}
                            >
                              {sub.label}
                            </Link>
                          );
                        })}
                      </div>
                    )}
                  </div>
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

      {/* 2FA Account Modal & Profile Modal */}
      <TwoFactorAccountModal
        open={twoFaModalOpen}
        onClose={() => setTwoFaModalOpen(false)}
        onStatusChanged={(enabled) => setTwoFaOverride(enabled)}
      />
      <AccountProfileModal
        open={accountModalOpen}
        onClose={() => setAccountModalOpen(false)}
        initialName={profileOverride?.name ?? user?.name ?? ""}
        initialEmail={profileOverride?.email ?? user?.email ?? ""}
        initialPhone={user?.phone ?? ""}
        onOpenTwoFa={() => setTwoFaModalOpen(true)}
        onProfileUpdated={(next) => setProfileOverride(next)}
      />

      {/* Compact Hero Header Section */}
      <header className="bg-white border-b border-slate-200/80">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-3 sm:py-3.5 flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 md:gap-4">
          <div className="min-w-0 flex-1">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight truncate">
              {title}
            </h1>
            {subtitle && (
              <p className="mt-0.5 text-slate-500 font-medium text-xs sm:text-sm truncate">
                {subtitle}
              </p>
            )}
          </div>
          {right && <div className="flex flex-wrap items-center gap-2 shrink-0">{right}</div>}
        </div>
      </header>

      {/* Main Content Area */}
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 sm:px-6 lg:px-8 py-4 sm:py-5">
        {children}
      </main>

      {/* Footer */}
      <footer className="no-print mt-8 border-t border-slate-200 bg-white py-5 px-4 flex flex-col items-center gap-1.5 text-center">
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
