"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock3,
  LayoutDashboard,
  List,
  Loader2,
  Phone,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Store,
  Table2,
  UserPlus,
  Users,
  UtensilsCrossed,
  X,
  XCircle,
} from "lucide-react";
import { PosLoginModal } from "@/components/pos/PosLoginModal";
import type {
  PaymentMethod,
  PosAuthUser,
  PosBranch,
  PosCustomer,
  PosOrder,
  PosProduct,
  PosReservation,
  PosTable,
  ReservationStatus,
} from "@/components/pos/types";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type ViewMode = "TIMELINE" | "LIST";
type StatusFilter = "ALL" | ReservationStatus;

type PreOrderCartItem = {
  variantId: string;
  productName: string;
  variantName: string | null;
  price: number;
  qty: number;
};

const START_HOUR = 8;
const END_HOUR = 23;
const HOURS = Array.from({ length: END_HOUR - START_HOUR + 1 }, (_, i) => START_HOUR + i);
const HOUR_WIDTH_PX = 84;

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const base = new Date(`${dateKey}T12:00:00.000+07:00`);
  base.setDate(base.getDate() + deltaDays);
  return getVnDateKey(base);
}

function formatHm(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--:--";
  return d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function getStatusMeta(status: ReservationStatus): {
  label: string;
  pillClass: string;
  barClass: string;
} {
  switch (status) {
    case "PENDING":
      return {
        label: "Chờ xác nhận",
        pillClass: "bg-amber-100 text-amber-800 border-amber-200",
        barClass: "border-amber-400 bg-amber-100 text-amber-950 hover:bg-amber-200",
      };
    case "CONFIRMED":
      return {
        label: "Đã xác nhận",
        pillClass: "bg-blue-100 text-[#0066cc] border-blue-200",
        barClass: "border-blue-500 bg-blue-100 text-blue-950 hover:bg-blue-200",
      };
    case "SEATED":
      return {
        label: "Đã nhận bàn",
        pillClass: "bg-emerald-100 text-emerald-800 border-emerald-200",
        barClass: "border-emerald-500 bg-emerald-100 text-emerald-950 hover:bg-emerald-200",
      };
    case "NO_SHOW":
      return {
        label: "Không đến",
        pillClass: "bg-rose-100 text-rose-700 border-rose-200",
        barClass: "border-rose-400 bg-rose-100 text-rose-900",
      };
    case "CANCELLED":
    default:
      return {
        label: "Đã hủy",
        pillClass: "bg-slate-200 text-slate-600 border-slate-300",
        barClass: "border-slate-300 bg-slate-100 text-slate-500 line-through",
      };
  }
}

export default function ReceptionPage() {
  const router = useRouter();
  const [authUser, setAuthUser] = useState<PosAuthUser | null>(null);
  const [authRequired, setAuthRequired] = useState(false);

  const [branches, setBranches] = useState<PosBranch[]>([]);
  const [activeBranchId, setActiveBranchId] = useState("");
  const [tables, setTables] = useState<PosTable[]>([]);
  const [products, setProducts] = useState<PosProduct[]>([]);
  const [customers, setCustomers] = useState<PosCustomer[]>([]);
  const [reservations, setReservations] = useState<PosReservation[]>([]);

  const [selectedDate, setSelectedDate] = useState<string>(() => getVnDateKey());
  const [viewMode, setViewMode] = useState<ViewMode>("TIMELINE");
  const [zoneFilter, setZoneFilter] = useState<string>("ALL");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [detailRes, setDetailRes] = useState<PosReservation | null>(null);
  const [lastSeatedTarget, setLastSeatedTarget] = useState<{
    tableId: string;
    tableName: string;
    orderId: string;
  } | null>(null);

  // Create Booking Modal State (F1)
  const [createOpen, setCreateOpen] = useState(false);
  const [custSearch, setCustSearch] = useState("");
  const [selectedCustId, setSelectedCustId] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [showQuickCust, setShowQuickCust] = useState(false);
  const [quickCustType, setQuickCustType] = useState<"INDIVIDUAL" | "BUSINESS">("INDIVIDUAL");
  const [quickCustTaxCode, setQuickCustTaxCode] = useState("");
  const [creatingCustomer, setCreatingCustomer] = useState(false);

  const [bookingDate, setBookingDate] = useState(() => getVnDateKey());
  const [bookingTime, setBookingTime] = useState("19:00");
  const [durationMinutes, setDurationMinutes] = useState(120);
  const [adultsCount, setAdultsCount] = useState(2);
  const [childrenCount, setChildrenCount] = useState(0);
  const [selectedTableId, setSelectedTableId] = useState<string>("");
  const [checkAvailabilityMode, setCheckAvailabilityMode] = useState(false);
  const [depositAmount, setDepositAmount] = useState("0");
  const [depositMethod, setDepositMethod] = useState<PaymentMethod>("CASH");
  const [bookingNote, setBookingNote] = useState("");
  const [preOrderSearch, setPreOrderSearch] = useState("");
  const [preOrderCart, setPreOrderCart] = useState<PreOrderCartItem[]>([]);
  const [submittingCreate, setSubmittingCreate] = useState(false);
  const [printTicket, setPrintTicket] = useState<PosReservation | null>(null);

  const effectiveBranchId = activeBranchId || authUser?.branchId || branches[0]?.id || "";
  const branchParam = effectiveBranchId ? `branchId=${encodeURIComponent(effectiveBranchId)}` : "";

  const loadWorkspace = useCallback(async () => {
    setError(null);
    try {
      const meRes = await fetch("/api/auth/me", { credentials: "include", cache: "no-store" });
      if (!meRes.ok) {
        setAuthRequired(true);
        setLoading(false);
        return;
      }
      const meData = (await meRes.json()) as { user?: PosAuthUser };
      const me = meData.user ?? null;
      if (!me) {
        setAuthRequired(true);
        setLoading(false);
        return;
      }
      setAuthUser(me);
      setAuthRequired(false);

      const bRes = await fetch("/api/branches", { credentials: "include" }).catch(() => null);
      const bData = bRes && bRes.ok ? ((await bRes.json()) as { branches?: PosBranch[] }) : {};
      const bList = bData.branches ?? [];
      setBranches(bList);

      const resolvedBranch = activeBranchId || me.branchId || bList[0]?.id || "";
      if (!activeBranchId && resolvedBranch) setActiveBranchId(resolvedBranch);
      const bq = resolvedBranch ? `?branchId=${encodeURIComponent(resolvedBranch)}` : "";
      const resvQ = resolvedBranch
        ? `?branchId=${encodeURIComponent(resolvedBranch)}&date=${encodeURIComponent(selectedDate)}`
        : `?date=${encodeURIComponent(selectedDate)}`;

      const [tRes, mRes, rRes, cRes] = await Promise.all([
        fetch(`/api/tables${bq}`, { credentials: "include", cache: "no-store" }),
        fetch(`/api/menu${bq}`, { credentials: "include", cache: "no-store" }),
        fetch(`/api/pos/reservations${resvQ}`, { credentials: "include", cache: "no-store" }),
        fetch(`/api/pos/customers${bq}`, { credentials: "include", cache: "no-store" }).catch(
          () => null,
        ),
      ]);

      if (tRes.ok) {
        const td = (await tRes.json()) as { tables?: PosTable[] };
        setTables(td.tables ?? []);
      }
      if (mRes.ok) {
        const md = (await mRes.json()) as { products?: PosProduct[] };
        setProducts(md.products ?? []);
      }
      if (rRes.ok) {
        const rd = (await rRes.json()) as { reservations?: PosReservation[] };
        setReservations(rd.reservations ?? []);
      }
      if (cRes && cRes.ok) {
        const cd = (await cRes.json()) as { customers?: PosCustomer[] };
        setCustomers(cd.customers ?? []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tải dữ liệu Lễ tân.");
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, selectedDate]);

  useEffect(() => {
    const id = window.setTimeout(() => {
      void loadWorkspace();
    }, 0);
    return () => window.clearTimeout(id);
  }, [loadWorkspace]);

  const openCreateModal = useCallback(() => {
    setBookingDate(selectedDate);
    setSelectedCustId(null);
    setCustomerName("");
    setCustomerPhone("");
    setCustSearch("");
    setShowQuickCust(false);
    setAdultsCount(2);
    setChildrenCount(0);
    setDurationMinutes(120);
    setSelectedTableId("");
    setDepositAmount("0");
    setBookingNote("");
    setPreOrderCart([]);
    setCheckAvailabilityMode(true);
    setCreateOpen(true);
  }, [selectedDate]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "F1") {
        e.preventDefault();
        openCreateModal();
      } else if (e.key === "Escape") {
        if (printTicket) setPrintTicket(null);
        else if (createOpen && !submittingCreate) setCreateOpen(false);
        else if (detailRes) setDetailRes(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [createOpen, detailRes, openCreateModal, printTicket, submittingCreate]);

  const zones = useMemo(() => {
    const s = new Set<string>();
    for (const t of tables) if (t.group) s.add(t.group);
    return ["ALL", ...Array.from(s)];
  }, [tables]);

  const unassignedReservations = useMemo(
    () =>
      reservations.filter(
        (r) =>
          !r.tableId &&
          (r.status === "PENDING" || r.status === "CONFIRMED"),
      ),
    [reservations],
  );

  const filteredReservations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return reservations.filter((r) => {
      if (statusFilter !== "ALL" && r.status !== statusFilter) return false;
      if (q) {
        const hay = `${r.code} ${r.customerName} ${r.customerPhone} ${r.table?.name ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [reservations, searchQuery, statusFilter]);

  const visibleTables = useMemo(
    () => tables.filter((t) => zoneFilter === "ALL" || (t.group || "Tầng 1") === zoneFilter),
    [tables, zoneFilter],
  );

  const matchingCustomers = useMemo(() => {
    const q = custSearch.trim().toLowerCase();
    if (!q) return customers.slice(0, 6);
    return customers
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.phone.toLowerCase().includes(q) ||
          (c.code || "").toLowerCase().includes(q),
      )
      .slice(0, 8);
  }, [custSearch, customers]);

  const productSearchMatches = useMemo(() => {
    const q = preOrderSearch.trim().toLowerCase();
    const list = q
      ? products.filter((p) => p.name.toLowerCase().includes(q))
      : products;
    return list.slice(0, 8);
  }, [preOrderSearch, products]);

  // Conflict calculation for "Xem bàn trống" inside Create Modal
  const tableAvailabilityMap = useMemo(() => {
    const map = new Map<string, { free: boolean; conflictLabel?: string }>();
    const startMs = new Date(`${bookingDate}T${bookingTime}:00+07:00`).getTime();
    const endMs = startMs + durationMinutes * 60_000;
    for (const t of tables) {
      const conflict = reservations.find((r) => {
        if (r.tableId !== t.id) return false;
        if (r.status === "CANCELLED" || r.status === "NO_SHOW") return false;
        const rStart = new Date(r.reservedAt).getTime();
        const rEnd = new Date(r.endsAt).getTime();
        return rStart < endMs && rEnd > startMs;
      });
      if (conflict) {
        map.set(t.id, {
          free: false,
          conflictLabel: `Trùng ${formatHm(conflict.reservedAt)} (${conflict.customerName})`,
        });
      } else {
        map.set(t.id, { free: true });
      }
    }
    return map;
  }, [bookingDate, bookingTime, durationMinutes, reservations, tables]);

  async function handleQuickCreateCustomer() {
    if (!customerName.trim()) {
      setError("Vui lòng nhập tên khách hàng mới.");
      return;
    }
    setCreatingCustomer(true);
    setError(null);
    try {
      const res = await fetch(`/api/pos/customers${branchParam ? `?${branchParam}` : ""}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          name: customerName.trim(),
          phone: customerPhone.trim(),
          customerType: quickCustType,
          taxCode: quickCustType === "BUSINESS" ? quickCustTaxCode.trim() || null : null,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        customer?: PosCustomer;
        error?: string;
      };
      if (!res.ok || !data.customer) {
        throw new Error(data.error || `Không thể tạo khách hàng (${res.status})`);
      }
      setCustomers((prev) => [data.customer!, ...prev]);
      setSelectedCustId(data.customer.id);
      setShowQuickCust(false);
      setNotice(`Đã lưu hồ sơ khách hàng "${data.customer.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi khi tạo khách hàng.");
    } finally {
      setCreatingCustomer(false);
    }
  }

  async function handleCreateBooking(andPrint: boolean) {
    if (!customerName.trim() || !customerPhone.trim()) {
      setError("Vui lòng nhập Tên khách hàng và Số điện thoại đặt bàn.");
      return;
    }
    setSubmittingCreate(true);
    setError(null);
    try {
      const reservedAt = new Date(`${bookingDate}T${bookingTime}:00+07:00`).toISOString();
      const dep = Math.max(0, Number(depositAmount) || 0);
      const totalGuests = Math.max(1, adultsCount + childrenCount);
      const res = await fetch("/api/pos/reservations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
          customerId: selectedCustId,
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          adultsCount,
          childrenCount,
          guestCount: totalGuests,
          reservedAt,
          durationMinutes,
          tableId: selectedTableId || null,
          depositAmount: dep,
          depositMethod: dep > 0 ? depositMethod : null,
          preOrderItems: preOrderCart.map((item) => ({
            variantId: item.variantId,
            qty: item.qty,
          })),
          note: bookingNote.trim() || null,
          status: selectedTableId ? "CONFIRMED" : "PENDING",
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        reservation?: PosReservation;
        error?: string;
      };
      if (!res.ok || !data.reservation) {
        throw new Error(data.error || `Không thể tạo đặt bàn (${res.status})`);
      }
      setCreateOpen(false);
      setNotice(`Đã tạo lịch đặt bàn ${data.reservation.code} cho ${data.reservation.customerName}.`);
      if (andPrint) {
        setPrintTicket(data.reservation);
        window.setTimeout(() => window.print(), 200);
      }
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi khi lưu đặt bàn.");
    } finally {
      setSubmittingCreate(false);
    }
  }

  async function handleAssignTable(reservationId: string, tableId: string | null) {
    setBusyId(reservationId);
    setError(null);
    try {
      const res = await fetch("/api/pos/reservations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          id: reservationId,
          tableId,
          ...(tableId ? { status: "CONFIRMED" } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; reservation?: PosReservation };
      if (!res.ok) throw new Error(data.error || "Không thể gán bàn.");
      setNotice("Đã xếp bàn thành công.");
      if (data.reservation && detailRes?.id === reservationId) setDetailRes(data.reservation);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi khi xếp bàn.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleUpdateStatus(
    reservationId: string,
    status: ReservationStatus,
    refundDeposit = false,
  ) {
    setBusyId(reservationId);
    setError(null);
    try {
      const res = await fetch("/api/pos/reservations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ id: reservationId, status, refundDeposit }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; reservation?: PosReservation };
      if (!res.ok) throw new Error(data.error || "Không thể cập nhật trạng thái đặt bàn.");
      setNotice(`Đã cập nhật trạng thái đặt bàn.`);
      if (data.reservation && detailRes?.id === reservationId) setDetailRes(data.reservation);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi khi cập nhật trạng thái.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleSeatReservation(resv: PosReservation, fallbackTableId?: string) {
    const targetTableId = fallbackTableId || resv.tableId || tables.find((t) => t.status === "AVAILABLE")?.id;
    if (!targetTableId) {
      setError("Không có bàn trống khả dụng để nhận bàn. Vui lòng chọn bàn.");
      return;
    }
    setBusyId(resv.id);
    setError(null);
    try {
      const res = await fetch(`/api/pos/reservations/${encodeURIComponent(resv.id)}/seat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ tableId: targetTableId }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        order?: PosOrder;
        table?: { id: string; name: string };
      };
      if (!res.ok || !data.order) {
        throw new Error(data.error || `Không thể nhận bàn (${res.status})`);
      }
      const seatedTableName = data.table?.name ?? resv.table?.name ?? "Bàn";
      setLastSeatedTarget({
        tableId: data.table?.id ?? targetTableId,
        tableName: seatedTableName,
        orderId: data.order.id,
      });
      setDetailRes(null);
      setNotice(`Khách ${resv.customerName} đã nhận ${seatedTableName}!`);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi khi check-in nhận bàn.");
    } finally {
      setBusyId(null);
    }
  }

  const todayKey = getVnDateKey();
  const canAccessAdmin = authUser?.role === "ADMIN" || authUser?.role === "MANAGER";

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-[#f4f6f9] text-slate-900">
      {/* Top Bar (56px+ Brand Blue, wraps cleanly on small viewports) */}
      <header className="flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-2 bg-[#0066cc] px-3 py-1.5 text-white shadow-md lg:flex-nowrap lg:py-0">
        <div className="flex items-center gap-2 min-w-0">
          <Link
            href="/pos"
            aria-label="Thu ngân POS"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-white/15 px-2.5 text-xs font-black text-white hover:bg-white/25"
          >
            <Store size={14} />
            <span className="hidden sm:inline">Thu ngân POS</span>
          </Link>
          <div className="flex items-center gap-1.5 font-black text-sm min-w-0">
            <CalendarClock size={17} className="shrink-0" />
            <span className="truncate">
              Lễ tân<span className="hidden sm:inline"> — Đặt bàn</span>
            </span>
          </div>
          {canAccessAdmin && (
            <Link
              href="/admin/reservations"
              className="hidden md:inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-white/15 px-2.5 text-xs font-bold text-white hover:bg-white/25"
            >
              <LayoutDashboard size={13} />
              <span>Quản trị</span>
            </Link>
          )}
        </div>

        {/* Center Date Navigation */}
        <div className="flex items-center gap-1.5">
          <div className="hidden md:flex items-center rounded-lg bg-white/15 p-0.5 text-[11px] font-bold">
            {[
              { label: "Hôm qua", key: shiftDateKey(todayKey, -1) },
              { label: "Hôm nay", key: todayKey },
              { label: "Ngày mai", key: shiftDateKey(todayKey, 1) },
            ].map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => setSelectedDate(item.key)}
                className={`rounded-md px-2.5 py-1 transition ${
                  selectedDate === item.key ? "bg-white text-[#0066cc]" : "text-white/90 hover:bg-white/10"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <input
            type="date"
            aria-label="Chọn ngày đặt bàn"
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
            className="h-8 rounded-lg bg-white px-2 text-xs font-bold text-slate-900"
          />
          {authUser?.role === "ADMIN" && branches.length > 0 && (
            <div className="hidden xl:flex h-8 items-center gap-1 rounded-lg bg-white/15 px-2 text-xs font-bold">
              <Building2 size={13} />
              <select
                aria-label="Chọn chi nhánh"
                value={effectiveBranchId}
                onChange={(e) => setActiveBranchId(e.target.value)}
                className="bg-transparent text-white focus:outline-none"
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

        {/* Right: View Switch + Create CTA */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="flex rounded-lg bg-white/15 p-0.5 text-[11px] font-bold">
            <button
              type="button"
              aria-label="Theo lịch"
              title="Theo lịch"
              onClick={() => setViewMode("TIMELINE")}
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 ${
                viewMode === "TIMELINE" ? "bg-white text-[#0066cc]" : "text-white/90"
              }`}
            >
              <CalendarDays size={13} />
              <span className="hidden sm:inline">Theo lịch</span>
            </button>
            <button
              type="button"
              aria-label="Theo danh sách"
              title="Theo danh sách"
              onClick={() => setViewMode("LIST")}
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 ${
                viewMode === "LIST" ? "bg-white text-[#0066cc]" : "text-white/90"
              }`}
            >
              <List size={13} />
              <span className="hidden sm:inline">Theo danh sách</span>
            </button>
          </div>
          <button
            type="button"
            onClick={() => void loadWorkspace()}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-white/15 text-white hover:bg-white/25"
            aria-label="Làm mới"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            aria-label="Thêm mới đặt bàn (F1)"
            onClick={openCreateModal}
            className="inline-flex h-8 items-center gap-1 rounded-lg bg-amber-400 px-2.5 sm:px-3 text-xs font-black text-slate-950 hover:bg-amber-300 shadow-xs"
          >
            <Plus size={14} />
            <span className="hidden sm:inline">Thêm mới đặt bàn (F1)</span>
            <span className="sm:hidden">Đặt bàn</span>
          </button>
        </div>
      </header>

      {/* Banners */}
      {(error || notice || lastSeatedTarget) && (
        <div className="shrink-0 space-y-1.5 border-b border-slate-200 bg-white px-3 py-2">
          {error && (
            <div className="flex items-center justify-between rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-800">
              <span className="flex items-center gap-1.5">
                <AlertTriangle size={14} /> {error}
              </span>
              <button type="button" onClick={() => setError(null)}>
                <X size={14} />
              </button>
            </div>
          )}
          {notice && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 size={14} /> {notice}
              </span>
              <div className="flex items-center gap-2">
                {lastSeatedTarget && (
                  <button
                    type="button"
                    onClick={() => router.push(`/pos?tableId=${encodeURIComponent(lastSeatedTarget.tableId)}`)}
                    className="rounded-md bg-[#0066cc] px-2.5 py-1 text-[11px] font-black text-white hover:bg-[#0052a3]"
                  >
                    Mở {lastSeatedTarget.tableName} tại Thu ngân →
                  </button>
                )}
                <button type="button" onClick={() => setNotice(null)}>
                  <X size={14} />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Main Split Content */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Sidebar: Waiting Assignment Queue & Filters */}
        <aside className="hidden w-72 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
          <div className="border-b border-slate-100 p-3 space-y-2">
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-2.5 text-slate-400" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm khách, SĐT, mã ĐB..."
                className="h-8 w-full rounded-lg border border-slate-300 pl-8 pr-2 text-xs font-semibold outline-none focus:border-[#0066cc]"
              />
            </div>

            <div className="flex flex-wrap gap-1">
              {(
                [
                  { k: "ALL", label: "Tất cả" },
                  { k: "PENDING", label: "Chờ XN" },
                  { k: "CONFIRMED", label: "Đã XN" },
                  { k: "SEATED", label: "Đã nhận" },
                ] as const
              ).map((s) => (
                <button
                  key={s.k}
                  type="button"
                  onClick={() => setStatusFilter(s.k)}
                  className={`rounded-md px-2 py-1 text-[11px] font-bold ${
                    statusFilter === s.k
                      ? "bg-[#0066cc] text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          <div className="border-b border-slate-100 px-3 py-2 flex items-center justify-between">
            <span className="text-[11px] font-black uppercase tracking-wider text-slate-600">
              Chờ xếp bàn ({unassignedReservations.length})
            </span>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2.5 space-y-2">
            {unassignedReservations.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-[11px] font-semibold text-slate-500">
                Tất cả khách đặt trong ngày đã được xếp bàn.
              </div>
            ) : (
              unassignedReservations.map((r) => (
                <div
                  key={r.id}
                  className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => setDetailRes(r)}
                      className="font-black text-slate-900 hover:text-[#0066cc]"
                    >
                      {r.customerName}
                    </button>
                    <span className="font-mono text-[11px] font-bold text-amber-800">
                      {formatHm(r.reservedAt)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-600">
                    <span>{r.customerPhone}</span>
                    <span className="font-bold">
                      {r.guestCount} khách
                      {r.adultsCount !== undefined ? ` (${r.adultsCount}L/${r.childrenCount ?? 0}E)` : ""}
                    </span>
                  </div>
                  <select
                    aria-label={`Xếp bàn nhanh cho ${r.customerName}`}
                    value=""
                    disabled={busyId === r.id}
                    onChange={(e) => {
                      if (e.target.value) void handleAssignTable(r.id, e.target.value);
                    }}
                    className="h-7 w-full rounded border border-amber-300 bg-white px-2 text-[11px] font-bold text-slate-800"
                  >
                    <option value="">+ Xếp bàn ngay...</option>
                    {tables.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.group} · {t.capacity} chỗ)
                      </option>
                    ))}
                  </select>
                </div>
              ))
            )}
          </div>
        </aside>

        {/* Main Panel: TIMELINE or LIST */}
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-white">
          {/* Zone pills strip */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {zones.map((z) => (
                <button
                  key={z}
                  type="button"
                  onClick={() => setZoneFilter(z)}
                  className={`h-7 rounded-md px-2.5 text-[11px] font-bold ${
                    zoneFilter === z
                      ? "bg-[#0066cc] text-white"
                      : "border border-slate-200 bg-white text-slate-700 hover:border-blue-300"
                  }`}
                >
                  {z === "ALL" ? `Tất cả phòng/bàn (${tables.length})` : z}
                </button>
              ))}
            </div>
            <div className="hidden sm:flex items-center gap-3 text-[11px] font-bold text-slate-600">
              <span className="flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-full bg-amber-400" /> Chờ XN
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-full bg-blue-500" /> Đã XN
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" /> Đã nhận bàn
              </span>
            </div>
          </div>

          {viewMode === "TIMELINE" ? (
            <div className="min-h-0 flex-1 overflow-auto">
              <div style={{ minWidth: `${176 + HOURS.length * HOUR_WIDTH_PX}px` }}>
                {/* Timeline Hour Header */}
                <div className="sticky top-0 z-20 flex border-b border-slate-200 bg-slate-100">
                  <div className="sticky left-0 z-30 w-44 shrink-0 border-r border-slate-200 bg-slate-100 px-3 py-2 text-[11px] font-black uppercase text-slate-600">
                    Phòng / Bàn
                  </div>
                  <div className="flex">
                    {HOURS.map((h) => (
                      <div
                        key={h}
                        style={{ width: `${HOUR_WIDTH_PX}px` }}
                        className="shrink-0 border-r border-slate-200 px-2 py-2 text-center font-mono text-[11px] font-bold text-slate-700"
                      >
                        {String(h).padStart(2, "0")}:00
                      </div>
                    ))}
                  </div>
                </div>

                {/* Table Rows */}
                {visibleTables.map((t) => {
                  const rowResvs = filteredReservations.filter((r) => r.tableId === t.id);
                  return (
                    <div key={t.id} className="flex border-b border-slate-100 hover:bg-blue-50/20">
                      <div className="sticky left-0 z-10 flex w-44 shrink-0 items-center justify-between border-r border-slate-200 bg-white px-3 py-2.5">
                        <div>
                          <div className="text-xs font-black text-slate-900">{t.name}</div>
                          <div className="text-[10px] font-semibold text-slate-500">
                            {t.group || "Tầng 1"} · {t.capacity ?? 4} ghế
                          </div>
                        </div>
                        <span
                          className={`h-2 w-2 rounded-full ${
                            t.status === "OCCUPIED" ? "bg-emerald-500" : "bg-slate-300"
                          }`}
                        />
                      </div>

                      <div className="relative flex h-12">
                        {HOURS.map((h) => (
                          <div
                            key={h}
                            style={{ width: `${HOUR_WIDTH_PX}px` }}
                            className="h-full shrink-0 border-r border-slate-100"
                          />
                        ))}

                        {rowResvs.map((r) => {
                          const start = new Date(r.reservedAt);
                          const end = new Date(r.endsAt);
                          const startHours = start.getHours() + start.getMinutes() / 60;
                          const durationHrs = Math.max(
                            0.5,
                            (end.getTime() - start.getTime()) / 3_600_000,
                          );
                          const leftPx = Math.max(0, (startHours - START_HOUR) * HOUR_WIDTH_PX);
                          const widthPx = Math.max(54, durationHrs * HOUR_WIDTH_PX);
                          const meta = getStatusMeta(r.status);
                          return (
                            <button
                              key={r.id}
                              type="button"
                              onClick={() => setDetailRes(r)}
                              style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                              className={`absolute top-1.5 bottom-1.5 flex items-center gap-1 overflow-hidden rounded-md border px-2 text-left text-[11px] font-bold shadow-2xs transition ${meta.barClass}`}
                              title={`${r.customerName} (${r.guestCount} khách) · ${formatHm(r.reservedAt)} - ${formatHm(r.endsAt)}`}
                            >
                              <span className="truncate">
                                {r.customerName} ({r.guestCount})
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            /* Theo danh sách — 8 Columns */
            <div className="min-h-0 flex-1 overflow-auto p-3">
              <table className="min-w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-black uppercase text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5">Mã ĐB</th>
                    <th className="px-3 py-2.5">Khách hàng &amp; SĐT</th>
                    <th className="px-3 py-2.5">Giờ hẹn – Trả bàn</th>
                    <th className="px-3 py-2.5">Số khách (NL/TE)</th>
                    <th className="px-3 py-2.5">Phòng/Bàn</th>
                    <th className="px-3 py-2.5">Đặt món &amp; Đặt cọc</th>
                    <th className="px-3 py-2.5">Trạng thái</th>
                    <th className="px-3 py-2.5 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredReservations.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-12 text-center font-semibold text-slate-500">
                        Chưa có lịch đặt bàn nào trong ngày {selectedDate}.
                      </td>
                    </tr>
                  ) : (
                    filteredReservations.map((r) => {
                      const meta = getStatusMeta(r.status);
                      return (
                        <tr key={r.id} className="hover:bg-blue-50/40">
                          <td className="px-3 py-2.5 font-mono font-bold text-[#0066cc]">
                            <button type="button" onClick={() => setDetailRes(r)} className="hover:underline">
                              {r.code}
                            </button>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-bold text-slate-900">{r.customerName}</div>
                            <div className="text-[11px] text-slate-500">{r.customerPhone}</div>
                          </td>
                          <td className="px-3 py-2.5 font-mono font-semibold text-slate-700">
                            {formatHm(r.reservedAt)} – {formatHm(r.endsAt)}
                          </td>
                          <td className="px-3 py-2.5 font-bold text-slate-800">
                            {r.guestCount} khách{" "}
                            <span className="text-[11px] font-medium text-slate-500">
                              ({r.adultsCount ?? r.guestCount}L · {r.childrenCount ?? 0}E)
                            </span>
                          </td>
                          <td className="px-3 py-2.5 font-bold text-slate-800">
                            {r.table ? `${r.table.name} (${r.table.group})` : "Chờ xếp bàn"}
                          </td>
                          <td className="px-3 py-2.5">
                            <div>Cọc: {formatVnd(r.depositAmount)}</div>
                            {r.preOrderItems.length > 0 && (
                              <div className="text-[11px] text-[#0066cc]">
                                {r.preOrderItems.length} món đặt trước
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-bold ${meta.pillClass}`}>
                              {meta.label}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <div className="flex justify-end gap-1.5">
                              {(r.status === "PENDING" || r.status === "CONFIRMED") && (
                                <button
                                  type="button"
                                  disabled={busyId === r.id}
                                  onClick={() => void handleSeatReservation(r)}
                                  className="inline-flex h-7 items-center gap-1 rounded bg-emerald-600 px-2.5 text-[11px] font-bold text-white hover:bg-emerald-700"
                                >
                                  <Check size={12} /> Nhận bàn
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setDetailRes(r)}
                                className="inline-flex h-7 items-center rounded border border-slate-200 px-2 text-[11px] font-bold text-slate-700 hover:border-blue-300"
                              >
                                Chi tiết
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
          )}
        </main>
      </div>

      {/* Reservation Detail Drawer */}
      {detailRes && (
        <div
          className="fixed inset-0 z-[105] flex justify-end bg-slate-900/45"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDetailRes(null);
          }}
        >
          <div className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div>
                <div className="font-mono text-xs font-black text-[#0066cc]">{detailRes.code}</div>
                <h2 className="text-base font-black text-slate-900">{detailRes.customerName}</h2>
              </div>
              <button
                type="button"
                onClick={() => setDetailRes(null)}
                className="rounded-lg bg-slate-100 p-1.5 text-slate-700"
              >
                <X size={16} />
              </button>
            </div>
            <div className="flex-1 space-y-3 overflow-y-auto p-5 text-xs">
              <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-center gap-1.5 font-bold text-slate-800">
                  <Phone size={13} className="text-[#0066cc]" /> {detailRes.customerPhone}
                </div>
                <div className="flex items-center gap-1.5 font-bold text-slate-800">
                  <Clock3 size={13} className="text-[#0066cc]" /> {formatHm(detailRes.reservedAt)} – {formatHm(detailRes.endsAt)}
                </div>
                <div className="flex items-center gap-1.5 font-bold text-slate-800">
                  <Users size={13} className="text-[#0066cc]" />
                  {detailRes.adultsCount ?? detailRes.guestCount} Người lớn · {detailRes.childrenCount ?? 0} Trẻ em
                </div>
                <div className="font-bold text-emerald-700">
                  Đặt cọc: {formatVnd(detailRes.depositAmount)}
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-600">
                  Phân bổ Phòng / Bàn
                </label>
                <select
                  value={detailRes.tableId ?? ""}
                  disabled={detailRes.status === "SEATED" || detailRes.status === "CANCELLED" || busyId === detailRes.id}
                  onChange={(e) => void handleAssignTable(detailRes.id, e.target.value || null)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold"
                >
                  <option value="">— Chờ xếp bàn —</option>
                  {tables.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.group} · {t.capacity} chỗ)
                    </option>
                  ))}
                </select>
              </div>

              {detailRes.note && (
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <div className="text-[11px] font-bold uppercase text-slate-500">Ghi chú</div>
                  <p className="mt-0.5 font-semibold text-slate-800">{detailRes.note}</p>
                </div>
              )}

              {detailRes.orderId && detailRes.tableId && (
                <Link
                  href={`/pos?tableId=${encodeURIComponent(detailRes.tableId)}`}
                  className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-[#0066cc] font-black text-white hover:bg-[#0052a3]"
                >
                  <Store size={15} /> Mở bàn tại màn hình Thu ngân POS
                </Link>
              )}
            </div>

            <div className="flex flex-wrap gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5 text-xs">
              {detailRes.status === "PENDING" && (
                <button
                  type="button"
                  disabled={busyId === detailRes.id}
                  onClick={() => void handleUpdateStatus(detailRes.id, "CONFIRMED")}
                  className="h-9 flex-1 rounded-lg bg-[#0066cc] font-bold text-white hover:bg-[#0052a3]"
                >
                  Xác nhận lịch
                </button>
              )}
              {(detailRes.status === "PENDING" || detailRes.status === "CONFIRMED") && (
                <>
                  <button
                    type="button"
                    disabled={busyId === detailRes.id}
                    onClick={() => void handleSeatReservation(detailRes)}
                    className="h-9 flex-1 rounded-lg bg-emerald-600 font-bold text-white hover:bg-emerald-700"
                  >
                    Nhận bàn (Check-in)
                  </button>
                  <button
                    type="button"
                    disabled={busyId === detailRes.id}
                    onClick={() => void handleUpdateStatus(detailRes.id, "NO_SHOW")}
                    className="h-9 rounded-lg border border-amber-300 bg-amber-50 px-3 font-bold text-amber-800"
                  >
                    Không đến
                  </button>
                  <button
                    type="button"
                    disabled={busyId === detailRes.id}
                    onClick={() =>
                      void handleUpdateStatus(detailRes.id, "CANCELLED", detailRes.depositAmount > 0)
                    }
                    className="inline-flex h-9 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 font-bold text-rose-700"
                  >
                    <XCircle size={14} /> Hủy{detailRes.depositAmount > 0 ? " & Hoàn cọc" : ""}
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setPrintTicket(detailRes);
                  window.setTimeout(() => window.print(), 200);
                }}
                className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 font-bold text-slate-700"
              >
                <Printer size={14} /> In phiếu
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Thêm mới đặt bàn (F1) */}
      {createOpen && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !submittingCreate) setCreateOpen(false);
          }}
        >
          <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 bg-[#0066cc] px-5 py-3 text-white">
              <div className="flex items-center gap-2 font-black text-sm">
                <CalendarClock size={17} />
                <span>Thêm mới đặt bàn (F1)</span>
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-lg p-1 text-white/80 hover:bg-white/15 hover:text-white"
              >
                <X size={17} />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 overflow-y-auto p-5 text-xs lg:grid-cols-2">
              {/* Left Column: Customer + Time + Adults/Children */}
              <div className="space-y-3">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-black text-slate-800">1. Thông tin khách đặt</span>
                    <button
                      type="button"
                      onClick={() => setShowQuickCust((s) => !s)}
                      className="inline-flex items-center gap-1 font-bold text-[#0066cc] hover:underline"
                    >
                      <UserPlus size={13} /> {showQuickCust ? "Đóng form tạo KH" : "+ Tạo KH mới"}
                    </button>
                  </div>

                  <input
                    value={custSearch}
                    onChange={(e) => setCustSearch(e.target.value)}
                    placeholder="Tìm khách hàng có sẵn theo tên / SĐT..."
                    className="h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 font-semibold"
                  />

                  {custSearch.trim() && matchingCustomers.length > 0 && (
                    <div className="max-h-28 overflow-y-auto rounded border border-slate-200 bg-white divide-y divide-slate-100">
                      {matchingCustomers.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setSelectedCustId(c.id);
                            setCustomerName(c.name);
                            setCustomerPhone(c.phone);
                            setCustSearch("");
                          }}
                          className="flex w-full items-center justify-between px-2.5 py-1.5 text-left hover:bg-blue-50"
                        >
                          <span className="font-bold text-slate-900">{c.name}</span>
                          <span className="font-mono text-[11px] text-slate-500">{c.phone}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <input
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Tên khách hàng *"
                      className="h-8 rounded-md border border-slate-300 bg-white px-2.5 font-bold"
                    />
                    <input
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="Số điện thoại *"
                      className="h-8 rounded-md border border-slate-300 bg-white px-2.5 font-mono font-bold"
                    />
                  </div>

                  {showQuickCust && (
                    <div className="space-y-2 rounded border border-blue-200 bg-blue-50/70 p-2.5">
                      <div className="flex items-center gap-2">
                        {(["INDIVIDUAL", "BUSINESS"] as const).map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => setQuickCustType(t)}
                            className={`rounded px-2 py-1 text-[11px] font-bold ${
                              quickCustType === t ? "bg-[#0066cc] text-white" : "bg-white text-slate-700"
                            }`}
                          >
                            {t === "INDIVIDUAL" ? "Cá nhân" : "Công ty"}
                          </button>
                        ))}
                        {quickCustType === "BUSINESS" && (
                          <input
                            value={quickCustTaxCode}
                            onChange={(e) => setQuickCustTaxCode(e.target.value)}
                            placeholder="Mã số thuế..."
                            className="h-7 flex-1 rounded border border-slate-300 bg-white px-2 font-mono text-[11px]"
                          />
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={creatingCustomer}
                        onClick={() => void handleQuickCreateCustomer()}
                        className="h-7 w-full rounded bg-[#0066cc] text-[11px] font-bold text-white"
                      >
                        {creatingCustomer ? "Đang lưu KH..." : "Lưu vào danh bạ Khách hàng"}
                      </button>
                    </div>
                  )}
                </div>

                {/* Time & Party Size */}
                <div className="rounded-lg border border-slate-200 p-3 space-y-2.5">
                  <div className="font-black text-slate-800">2. Thời gian &amp; Số lượng khách</div>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500">Ngày nhận</label>
                      <input
                        type="date"
                        value={bookingDate}
                        onChange={(e) => setBookingDate(e.target.value)}
                        className="mt-1 h-8 w-full rounded border border-slate-300 px-2 font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500">Giờ đến</label>
                      <input
                        type="time"
                        value={bookingTime}
                        onChange={(e) => setBookingTime(e.target.value)}
                        className="mt-1 h-8 w-full rounded border border-slate-300 px-2 font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500">Thời lượng</label>
                      <select
                        value={durationMinutes}
                        onChange={(e) => setDurationMinutes(Number(e.target.value))}
                        className="mt-1 h-8 w-full rounded border border-slate-300 bg-white px-2 font-bold"
                      >
                        <option value={60}>60 phút</option>
                        <option value={90}>90 phút</option>
                        <option value={120}>120 phút (2h)</option>
                        <option value={180}>180 phút (3h)</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500">Người lớn</label>
                      <input
                        type="number"
                        min={1}
                        value={adultsCount}
                        onChange={(e) => setAdultsCount(Math.max(1, Number(e.target.value)))}
                        className="mt-1 h-8 w-full rounded border border-slate-300 px-2.5 font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500">Trẻ em</label>
                      <input
                        type="number"
                        min={0}
                        value={childrenCount}
                        onChange={(e) => setChildrenCount(Math.max(0, Number(e.target.value)))}
                        className="mt-1 h-8 w-full rounded border border-slate-300 px-2.5 font-bold"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500">Tiền đặt cọc (VNĐ)</label>
                      <input
                        type="number"
                        min={0}
                        step={50000}
                        value={depositAmount}
                        onChange={(e) => setDepositAmount(e.target.value)}
                        className="mt-1 h-8 w-full rounded border border-slate-300 px-2.5 font-bold text-emerald-700"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500">Hình thức cọc</label>
                      <select
                        value={depositMethod}
                        onChange={(e) => setDepositMethod(e.target.value as PaymentMethod)}
                        className="mt-1 h-8 w-full rounded border border-slate-300 bg-white px-2 font-bold"
                      >
                        <option value="CASH">Tiền mặt</option>
                        <option value="VIETQR">Chuyển khoản VietQR</option>
                        <option value="CARD">Thẻ</option>
                      </select>
                    </div>
                  </div>
                  <input
                    value={bookingNote}
                    onChange={(e) => setBookingNote(e.target.value)}
                    placeholder="Ghi chú bàn (VD: Ghế trẻ em, trang trí sinh nhật...)"
                    className="h-8 w-full rounded border border-slate-300 px-2.5 font-semibold"
                  />
                </div>
              </div>

              {/* Right Column: Xem bàn trống & Đặt món trước */}
              <div className="space-y-3">
                <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 font-black text-slate-800">
                      <Table2 size={14} className="text-[#0066cc]" />
                      3. Xem bàn trống &amp; Chọn bàn
                    </span>
                    <button
                      type="button"
                      onClick={() => setCheckAvailabilityMode((v) => !v)}
                      className="rounded bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-[#0066cc]"
                    >
                      {checkAvailabilityMode ? "Đang lọc trống theo giờ" : "Xem bàn trống"}
                    </button>
                  </div>
                  <div className="max-h-40 grid grid-cols-3 gap-1.5 overflow-y-auto">
                    <button
                      type="button"
                      onClick={() => setSelectedTableId("")}
                      className={`rounded-lg border px-2 py-1.5 text-left text-[11px] font-bold ${
                        selectedTableId === ""
                          ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                          : "border-slate-200 text-slate-600"
                      }`}
                    >
                      Chưa xếp bàn
                    </button>
                    {tables.map((t) => {
                      const avail = tableAvailabilityMap.get(t.id);
                      const isFree = avail?.free ?? true;
                      const picked = selectedTableId === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          disabled={checkAvailabilityMode && !isFree}
                          onClick={() => setSelectedTableId(t.id)}
                          title={avail?.conflictLabel || `${t.name} (${t.capacity} ghế)`}
                          className={`rounded-lg border px-2 py-1.5 text-left transition ${
                            picked
                              ? "border-[#0066cc] bg-blue-50 text-[#0066cc] ring-1 ring-[#0066cc]"
                              : isFree
                                ? "border-emerald-200 bg-emerald-50/50 text-slate-800 hover:border-emerald-400"
                                : "cursor-not-allowed border-rose-200 bg-rose-50 text-rose-400 line-through"
                          }`}
                        >
                          <div className="truncate text-[11px] font-black">{t.name}</div>
                          <div className="truncate text-[10px]">
                            {isFree ? `${t.capacity ?? 4} ghế · Trống` : "Trùng giờ"}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Đặt món trước */}
                <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                  <div className="flex items-center gap-1.5 font-black text-slate-800">
                    <UtensilsCrossed size={14} className="text-[#0066cc]" />
                    <span>4. Đặt món trước ({preOrderCart.length})</span>
                  </div>
                  <input
                    value={preOrderSearch}
                    onChange={(e) => setPreOrderSearch(e.target.value)}
                    placeholder="Tìm món cần chuẩn bị trước..."
                    className="h-8 w-full rounded border border-slate-300 px-2.5 font-semibold"
                  />
                  <div className="flex flex-wrap gap-1">
                    {productSearchMatches.map((p) => {
                      const v = p.variants?.[0];
                      if (!v) return null;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() =>
                            setPreOrderCart((cart) => {
                              const idx = cart.findIndex((c) => c.variantId === v.id);
                              if (idx >= 0) {
                                return cart.map((c, i) => (i === idx ? { ...c, qty: c.qty + 1 } : c));
                              }
                              return [
                                ...cart,
                                {
                                  variantId: v.id,
                                  productName: p.name,
                                  variantName: v.name,
                                  price: toNumber(v.price, 0),
                                  qty: 1,
                                },
                              ];
                            })
                          }
                          className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-800 hover:border-[#0066cc] hover:text-[#0066cc]"
                        >
                          + {p.name}
                        </button>
                      );
                    })}
                  </div>
                  {preOrderCart.length > 0 && (
                    <div className="max-h-28 overflow-y-auto divide-y divide-slate-100 rounded border border-slate-200">
                      {preOrderCart.map((item) => (
                        <div key={item.variantId} className="flex items-center justify-between px-2.5 py-1.5">
                          <span className="font-bold text-slate-800">
                            {item.qty} × {item.productName}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setPreOrderCart((cart) =>
                                cart.filter((c) => c.variantId !== item.variantId),
                              )
                            }
                            className="text-rose-600 font-bold"
                          >
                            Xóa
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
              <button
                type="button"
                disabled={submittingCreate}
                onClick={() => setCreateOpen(false)}
                className="h-9 rounded-lg border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700"
              >
                Bỏ qua
              </button>
              <button
                type="button"
                disabled={submittingCreate}
                onClick={() => void handleCreateBooking(false)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-60"
              >
                {submittingCreate ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                <span>Lưu đặt bàn</span>
              </button>
              <button
                type="button"
                disabled={submittingCreate}
                onClick={() => void handleCreateBooking(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                <Printer size={14} />
                <span>Lưu &amp; In phiếu xác nhận</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Print Confirmation Ticket Modal */}
      {printTicket && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/60 p-4 print:bg-white print:p-0">
          <div className="w-full max-w-sm rounded-xl bg-white p-5 shadow-2xl print:shadow-none">
            <div className="text-center border-b border-dashed border-slate-300 pb-3">
              <div className="text-xs font-black uppercase text-[#0066cc]">PHIẾU XÁC NHẬN ĐẶT BÀN</div>
              <div className="mt-1 font-mono text-base font-black">{printTicket.code}</div>
            </div>
            <div className="space-y-1.5 py-3 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Khách hàng:</span>
                <span className="font-bold">{printTicket.customerName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">SĐT:</span>
                <span className="font-mono font-bold">{printTicket.customerPhone}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Giờ đến:</span>
                <span className="font-bold">
                  {formatHm(printTicket.reservedAt)} ({selectedDate})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Số khách:</span>
                <span className="font-bold">
                  {printTicket.adultsCount ?? printTicket.guestCount} Lớn · {printTicket.childrenCount ?? 0} Trẻ em
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Bàn xếp:</span>
                <span className="font-bold">{printTicket.table?.name ?? "Chờ xếp"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Đặt cọc:</span>
                <span className="font-black text-emerald-700">{formatVnd(printTicket.depositAmount)}</span>
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3 print:hidden">
              <button
                type="button"
                onClick={() => setPrintTicket(null)}
                className="h-8 rounded border border-slate-300 px-3 text-xs font-bold"
              >
                Đóng
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="h-8 rounded bg-[#0066cc] px-3 text-xs font-bold text-white"
              >
                In ngay
              </button>
            </div>
          </div>
        </div>
      )}

      <PosLoginModal
        open={authRequired}
        canDismiss={false}
        branches={branches}
        defaultBranchId={activeBranchId}
        onClose={() => {}}
        onLoginSuccess={async () => {
          setAuthRequired(false);
          await loadWorkspace();
        }}
      />
    </div>
  );
}
