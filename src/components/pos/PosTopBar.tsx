"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  BarChart3,
  BellRing,
  Bike,
  Building2,
  CalendarClock,
  ChefHat,
  Clock3,
  CloudOff,
  ConciergeBell,
  FilePlus2,
  HelpCircle,
  KeyRound,
  LogOut,
  Menu,
  Monitor,
  ReceiptText,
  RotateCcw,
  Settings,
  Table2,
  Tag,
  Truck,
  UtensilsCrossed,
  Wallet,
  Wifi,
  X,
} from "lucide-react";
import type { PosDrawerModalKind } from "./PosMenuDrawerModal";
import {
  formatQty,
  type DraftSale,
  type PosAuthUser,
  type PosBranch,
  type PosShift,
  type SaleMode,
} from "./types";

type PosTopBarProps = {
  authUser: PosAuthUser | null;
  branches: PosBranch[];
  activeBranchId: string;
  onSelectBranch: (branchId: string) => void;
  drafts: DraftSale[];
  activeDraftId: string;
  activeMode: SaleMode;
  onSelectMode: (mode: SaleMode) => void;
  onSelectDraft: (draftId: string) => void;
  onCloseDraft: (draftId: string) => void;
  onAddDraft: () => void;
  activeShift: PosShift | null;
  onOpenShiftDrawer: () => void;
  reservationCount?: number;
  reservationAlertCount?: number;
  onOpenReservations?: () => void;
  canViewEndOfDay?: boolean;
  onOpenEndOfDay?: () => void;
  onOpenCustomerDisplay?: () => void;
  openingDisplay?: boolean;
  pendingQrCount: number;
  serviceRequestCount: number;
  onOpenQrDrawer: () => void;
  syncMode: "online" | "offline";
  offlineQueueCount: number;
  onOpenOfflineDrawer: () => void;
  onOpenShortcutHelp?: () => void;
  onOpenDrawerModal?: (kind: PosDrawerModalKind) => void;
  onOpenStaffSwitch: () => void;
  onLogout: () => void;
  loggingOut?: boolean;
};

const SALE_MODES: Array<{
  value: SaleMode;
  label: string;
  shortLabel: string;
  icon: React.ReactNode;
}> = [
  { value: "DINE_IN", label: "Tại bàn", shortLabel: "Bàn", icon: <Table2 size={14} /> },
  { value: "TAKE_AWAY", label: "Bán nhanh · Mang đi", shortLabel: "Mang đi", icon: <Bike size={14} /> },
  { value: "DELIVERY", label: "Giao hàng", shortLabel: "Giao", icon: <Truck size={14} /> },
];

export function PosTopBar({
  authUser,
  branches,
  activeBranchId,
  onSelectBranch,
  drafts,
  activeDraftId,
  activeMode,
  onSelectMode,
  onSelectDraft,
  onCloseDraft,
  onAddDraft,
  activeShift,
  onOpenShiftDrawer,
  reservationCount = 0,
  reservationAlertCount = 0,
  onOpenReservations,
  canViewEndOfDay = false,
  onOpenEndOfDay,
  onOpenCustomerDisplay,
  openingDisplay = false,
  pendingQrCount,
  serviceRequestCount,
  onOpenQrDrawer,
  syncMode,
  offlineQueueCount,
  onOpenOfflineDrawer,
  onOpenShortcutHelp,
  onOpenDrawerModal,
  onOpenStaffSwitch,
  onLogout,
  loggingOut = false,
}: PosTopBarProps) {
  const [drawerMenuOpen, setDrawerMenuOpen] = useState(false);

  useEffect(() => {
    if (!drawerMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawerMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerMenuOpen]);
  const isAdmin = authUser?.role === "ADMIN";
  const hasAdminLink =
    authUser?.role === "ADMIN" ||
    authUser?.role === "MANAGER" ||
    Boolean(authUser?.permissions?.includes("admin.read"));
  const totalQrAlerts = pendingQrCount + serviceRequestCount;

  return (
    <header className="shrink-0 z-40">
      {/* Row 1: Primary Brand, Sale Mode, Branch, Shift, QR Alerts, Offline, Staff & Logout */}
      <nav className="flex h-13 items-center justify-between gap-1.5 sm:gap-2 bg-[#0066cc] px-2.5 sm:px-3.5 text-white shadow-md overflow-hidden">
        {/* Brand + HQ Branch selector */}
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-2 shrink-0">
          <Link
            href={hasAdminLink ? "/admin" : "/pos"}
            className="flex items-center gap-1.5 font-black shrink-0"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white text-[#0066cc] text-sm font-black shadow-xs">
              P
            </span>
            <span className="hidden md:inline whitespace-nowrap text-sm tracking-tight">
              POSmangement
            </span>
          </Link>

          {isAdmin && branches.length > 0 && (
            <div className="hidden sm:flex items-center gap-1 rounded-lg bg-white/15 px-2 h-8 max-w-[160px] lg:max-w-[200px]">
              <Building2 size={13} className="shrink-0 text-white/85" />
              <select
                aria-label="Chọn chi nhánh làm việc"
                value={activeBranchId}
                onChange={(e) => onSelectBranch(e.target.value)}
                className="min-w-0 w-full bg-transparent text-xs font-bold text-white focus:outline-none truncate"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id} className="text-slate-900">
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Sale Mode Toggle */}
        <div
          role="group"
          aria-label="Chế độ bán hàng"
          className="flex items-center rounded-lg bg-white/15 p-0.5 shrink-0"
        >
          {SALE_MODES.map((m) => {
            const active = activeMode === m.value;
            return (
              <button
                key={m.value}
                type="button"
                onClick={() => onSelectMode(m.value)}
                className={`flex h-7 items-center gap-1 rounded-md px-2 sm:px-2.5 text-[11px] font-bold transition whitespace-nowrap ${
                  active
                    ? "bg-white text-[#0066cc] shadow-xs"
                    : "text-white/90 hover:bg-white/15 hover:text-white"
                }`}
              >
                {m.icon}
                <span className="hidden lg:inline">{m.label}</span>
                <span className="hidden sm:inline lg:hidden">{m.shortLabel}</span>
              </button>
            );
          })}
        </div>

        {/* Right Operational Controls */}
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          {/* Shift Pill */}
          <button
            type="button"
            onClick={onOpenShiftDrawer}
            title="Quản lý ca & két tiền (F7)"
            className={`flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 sm:px-2.5 text-[11px] font-bold transition whitespace-nowrap ${
              activeShift
                ? "bg-emerald-500 hover:bg-emerald-600 text-white"
                : "bg-amber-400 hover:bg-amber-500 text-slate-950"
            }`}
          >
            <Clock3 size={14} />
            <span className="hidden md:inline">
              {activeShift ? "Ca đang mở" : "Mở ca"}
            </span>
          </button>

          {/* Reservations Drawer Button (G1) */}
          {onOpenReservations && (
            <button
              type="button"
              onClick={onOpenReservations}
              aria-label={`Đặt bàn hôm nay (${reservationCount})`}
              title="Lịch đặt bàn & Nhận bàn"
              className={`relative flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-[11px] font-bold transition whitespace-nowrap ${
                reservationAlertCount > 0
                  ? "bg-amber-400 text-slate-950 hover:bg-amber-300"
                  : "bg-white/15 text-white hover:bg-white/25"
              }`}
            >
              <CalendarClock size={14} />
              <span className="hidden 2xl:inline">Đặt bàn</span>
              {reservationCount > 0 && (
                <span
                  className={`flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-black text-white ${
                    reservationAlertCount > 0 ? "bg-rose-600" : "bg-slate-900/70"
                  }`}
                >
                  {reservationCount}
                </span>
              )}
            </button>
          )}

          {/* POS Quick End-of-Day Report Button (G10) */}
          {canViewEndOfDay && onOpenEndOfDay && (
            <button
              type="button"
              onClick={onOpenEndOfDay}
              aria-label="Báo cáo cuối ngày"
              title="Báo cáo cuối ngày (4 tab)"
              className="flex h-8 shrink-0 items-center gap-1 rounded-lg bg-white/15 px-2 text-[11px] font-bold text-white hover:bg-white/25 transition whitespace-nowrap"
            >
              <BarChart3 size={14} />
              <span className="hidden 2xl:inline">Cuối ngày</span>
            </button>
          )}

          {/* Customer Facing Display Pairing Button (G3) */}
          {onOpenCustomerDisplay && (
            <button
              type="button"
              disabled={openingDisplay}
              onClick={onOpenCustomerDisplay}
              aria-label="Mở màn hình hiển thị khách hàng"
              title="Mở màn hình hiển thị khách hàng (/display)"
              className="hidden sm:flex h-8 shrink-0 items-center gap-1 rounded-lg bg-white/15 px-2 text-[11px] font-bold text-white hover:bg-white/25 disabled:opacity-50 transition whitespace-nowrap"
            >
              <Monitor size={14} />
              <span className="hidden 2xl:inline">Màn hình khách</span>
            </button>
          )}

          {/* QR Pending Approvals + Waiter Call Badge */}
          <button
            type="button"
            onClick={onOpenQrDrawer}
            aria-label={`Thông báo QR và gọi phục vụ (${totalQrAlerts})`}
            title="Đơn QR chờ duyệt & Gọi nhân viên"
            className={`relative flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 sm:px-2.5 text-[11px] font-bold transition whitespace-nowrap ${
              totalQrAlerts > 0
                ? "bg-amber-400 text-slate-950 hover:bg-amber-300"
                : "bg-white/15 text-white hover:bg-white/25"
            }`}
          >
            <BellRing size={14} className={totalQrAlerts > 0 ? "animate-bounce" : ""} />
            <span className="hidden xl:inline">QR / Gọi món</span>
            {totalQrAlerts > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-black text-white">
                {totalQrAlerts}
              </span>
            )}
          </button>

          {/* Offline Queue Badge */}
          <button
            type="button"
            onClick={onOpenOfflineDrawer}
            aria-label={`Trạng thái kết nối và hàng đợi Offline (${offlineQueueCount})`}
            title="Hàng đợi đơn Offline & Kết nối"
            className={`flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-[11px] font-bold transition whitespace-nowrap ${
              syncMode === "offline" || offlineQueueCount > 0
                ? "bg-amber-400 text-slate-950 hover:bg-amber-300"
                : "bg-white/15 text-white hover:bg-white/25"
            }`}
          >
            {syncMode === "online" ? <Wifi size={14} /> : <CloudOff size={14} />}
            <span className="hidden xl:inline">
              {syncMode === "online" ? "Online" : "Offline"}
            </span>
            {offlineQueueCount > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-slate-900 px-1 text-[10px] font-black text-white">
                {offlineQueueCount}
              </span>
            )}
          </button>

          {/* Quick Navigation Links: Lễ tân (/reception), Phục vụ (/waiter), KDS (/kds) */}
          <Link
            href="/reception"
            prefetch={false}
            title="Màn hình Lễ tân Đặt bàn (/reception)"
            className="hidden 2xl:flex h-8 shrink-0 items-center gap-1 rounded-lg bg-white/15 px-2 text-[11px] font-bold text-white hover:bg-white/25 whitespace-nowrap"
          >
            <CalendarClock size={14} />
            <span>Lễ tân</span>
          </Link>
          <Link
            href="/waiter"
            prefetch={false}
            title="Màn hình Phục vụ (/waiter)"
            className="hidden lg:flex h-8 shrink-0 items-center gap-1 rounded-lg bg-white/15 px-2 text-[11px] font-bold text-white hover:bg-white/25 whitespace-nowrap"
          >
            <ConciergeBell size={14} />
            <span className="hidden xl:inline">Phục vụ</span>
          </Link>
          <Link
            href="/kds"
            title="Màn hình bếp KDS"
            className="hidden lg:flex h-8 shrink-0 items-center gap-1 rounded-lg bg-white/15 px-2.5 text-[11px] font-bold text-white hover:bg-white/25 whitespace-nowrap"
          >
            <ChefHat size={14} />
            <span>KDS</span>
          </Link>

          {/* Menu Drawer Trigger (6 KiotViet POS Tools + Quick Links) */}
          {onOpenDrawerModal && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setDrawerMenuOpen((v) => !v)}
                aria-label="Mở rộng nghiệp vụ thu ngân"
                title="Mở rộng nghiệp vụ & Cài đặt POS"
                className="flex h-8 shrink-0 items-center gap-1 rounded-lg bg-white/15 px-2 text-[11px] font-bold text-white hover:bg-white/25 transition whitespace-nowrap"
              >
                <Menu size={14} />
                <span className="hidden md:inline">Mở rộng</span>
              </button>
              {drawerMenuOpen && (
                <div
                  className="fixed inset-0 z-50"
                  onClick={() => setDrawerMenuOpen(false)}
                >
                  <div
                    className="absolute right-3 top-12 w-64 rounded-xl border border-slate-200 bg-white p-1.5 text-xs font-bold text-slate-800 shadow-2xl"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setDrawerMenuOpen(false);
                        onOpenDrawerModal("receipt_voucher");
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-blue-50 hover:text-[#0066cc]"
                    >
                      <Wallet size={14} /> Lập phiếu thu / chi két
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDrawerMenuOpen(false);
                        onOpenDrawerModal("return_invoice");
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-blue-50 hover:text-[#0066cc]"
                    >
                      <RotateCcw size={14} /> Chọn hóa đơn trả hàng
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDrawerMenuOpen(false);
                        onOpenDrawerModal("price_book");
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-blue-50 hover:text-[#0066cc]"
                    >
                      <Tag size={14} /> Thiết lập bảng giá
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDrawerMenuOpen(false);
                        onOpenDrawerModal("available_dishes");
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-blue-50 hover:text-[#0066cc]"
                    >
                      <UtensilsCrossed size={14} /> Món có sẵn & Đang làm
                    </button>
                    <div className="my-1 border-t border-slate-100" />
                    <Link
                      href="/reception"
                      onClick={() => setDrawerMenuOpen(false)}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-blue-50 hover:text-[#0066cc]"
                    >
                      <CalendarClock size={14} /> Màn hình Lễ tân
                    </Link>
                    {onOpenReservations && (
                      <button
                        type="button"
                        onClick={() => {
                          setDrawerMenuOpen(false);
                          onOpenReservations();
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-blue-50 hover:text-[#0066cc]"
                      >
                        <CalendarClock size={14} /> Ngăn kéo Đặt bàn hôm nay
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setDrawerMenuOpen(false);
                        onOpenDrawerModal("general_settings");
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-blue-50 hover:text-[#0066cc]"
                    >
                      <Settings size={14} /> Cài đặt hiển thị POS
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDrawerMenuOpen(false);
                        onOpenDrawerModal("change_password");
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-blue-50 hover:text-[#0066cc]"
                    >
                      <KeyRound size={14} /> Đổi mật khẩu
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Shortcut Help (?) */}
          {onOpenShortcutHelp && (
            <button
              type="button"
              onClick={onOpenShortcutHelp}
              aria-label="Bảng phím tắt (?)"
              title="Phím tắt POS (?)"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-white hover:bg-white/25 transition"
            >
              <HelpCircle size={15} />
            </button>
          )}

          {/* Staff Quick-Switch */}
          <button
            type="button"
            onClick={onOpenStaffSwitch}
            title="Đổi nhân viên bằng PIN"
            className="flex h-8 shrink-0 items-center gap-1 rounded-lg bg-white/15 px-2 text-[11px] font-bold text-white hover:bg-white/25 transition whitespace-nowrap"
          >
            <KeyRound size={14} />
            <span className="hidden xl:inline max-w-[96px] truncate">
              {authUser?.name || authUser?.phone || authUser?.email || "Đổi ca"}
            </span>
          </button>

          {/* Logout Button */}
          <button
            type="button"
            disabled={loggingOut}
            onClick={onLogout}
            aria-label="Đăng xuất POS"
            title="Đăng xuất"
            className="flex h-8 shrink-0 items-center gap-1 rounded-lg bg-rose-600/90 px-2 text-[11px] font-bold text-white hover:bg-rose-700 disabled:opacity-50 transition whitespace-nowrap"
          >
            <LogOut size={14} />
            <span className="hidden md:inline">Thoát</span>
          </button>
        </div>
      </nav>

      {/* Row 2: Open Order Tabs (Phiếu mới strictly OUTSIDE scrollable role="tablist" so it never clips at 768px!) */}
      <div className="flex h-10 items-center gap-2 border-b border-slate-200 bg-white px-2.5 sm:px-3 overflow-hidden">
        <div
          role="tablist"
          aria-label="Danh sách phiếu bán hàng"
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto no-scrollbar py-1"
        >
          {drafts.map((draft) => {
            const isSelected = draft.id === activeDraftId;
            const unsentQty = Object.values(draft.lines).reduce((s, l) => s + l.quantity, 0);
            return (
              <div
                key={draft.id}
                role="tab"
                aria-selected={isSelected}
                className={`flex h-7 shrink-0 items-center rounded-lg border text-xs font-bold transition whitespace-nowrap ${
                  isSelected
                    ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectDraft(draft.id)}
                  className="flex h-full items-center gap-1.5 px-2.5 whitespace-nowrap"
                >
                  <ReceiptText size={13} />
                  <span>{draft.name}</span>
                  {unsentQty > 0 && (
                    <span className="rounded bg-orange-500 px-1.5 py-0.5 text-[10px] font-black text-white">
                      +{formatQty(unsentQty)}
                    </span>
                  )}
                </button>
                {drafts.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onCloseDraft(draft.id)}
                    aria-label={`Đóng ${draft.name}`}
                    className="flex h-full items-center px-1.5 text-slate-400 hover:text-rose-600 transition"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* Outside role="tablist" -> never clips at 768px or 390px */}
        <button
          type="button"
          onClick={onAddDraft}
          className="flex h-7 shrink-0 items-center gap-1 rounded-lg bg-slate-100 px-2.5 text-xs font-bold text-slate-800 hover:bg-slate-200 transition whitespace-nowrap"
        >
          <FilePlus2 size={13} />
          <span>Phiếu mới</span>
        </button>

        {authUser && (
          <div className="hidden lg:flex shrink-0 items-center gap-1.5 rounded-md bg-slate-100 px-2 py-1 text-[11px] font-bold text-slate-700 whitespace-nowrap">
            <span className="max-w-[110px] truncate">
              {authUser.name || authUser.phone || authUser.email}
            </span>
            <span className="rounded bg-[#0066cc]/10 px-1.5 py-0.5 text-[10px] font-black text-[#0066cc]">
              {authUser.role}
            </span>
          </div>
        )}
      </div>
    </header>
  );
}
