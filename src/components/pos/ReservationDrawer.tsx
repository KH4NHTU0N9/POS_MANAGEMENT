"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock3,
  Phone,
  Plus,
  RefreshCw,
  Table2,
  Users,
  X,
  XCircle,
} from "lucide-react";
import { formatVnd, getVnDateKey } from "@/lib/format";
import {
  extractApiError,
  isActiveUnpaidOrder,
  orderHasTable,
  parseNonNegativeNumber,
  type PaymentMethod,
  type PosOrder,
  type PosReservation,
  type PosTable,
} from "./types";

type ReservationFilterTab = "ALL" | "UPCOMING" | "UNASSIGNED" | "CONFIRMED" | "SEATED";

type ReservationDrawerProps = {
  open: boolean;
  branchId: string;
  tables: PosTable[];
  orders: PosOrder[];
  onClose: () => void;
  onReservationsChanged: () => void;
  onSeated: (info: {
    order: PosOrder;
    tableId: string;
    reservation: PosReservation;
  }) => Promise<void>;
};

function getDefaultReservationTime(): string {
  const now = new Date();
  now.setMinutes(now.getMinutes() + 30);
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = now.getMinutes() >= 30 ? "30" : "00";
  return `${hh}:${mm}`;
}

function formatTimeRange(startIso: string, endIso: string): string {
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (Number.isNaN(start.getTime())) return "--:--";
  const fmt = (d: Date) =>
    d.toLocaleTimeString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  return Number.isNaN(end.getTime()) ? fmt(start) : `${fmt(start)} – ${fmt(end)}`;
}

function getStatusBadge(status: PosReservation["status"]): { label: string; className: string } {
  switch (status) {
    case "PENDING":
      return { label: "Chờ xác nhận", className: "bg-amber-100 text-amber-800" };
    case "CONFIRMED":
      return { label: "Đã xác nhận", className: "bg-blue-100 text-[#0066cc]" };
    case "SEATED":
      return { label: "Đã nhận bàn", className: "bg-emerald-100 text-emerald-800" };
    case "CANCELLED":
      return { label: "Đã hủy", className: "bg-slate-200 text-slate-600" };
    case "NO_SHOW":
      return { label: "Không đến", className: "bg-rose-100 text-rose-700" };
    default:
      return { label: status, className: "bg-slate-100 text-slate-700" };
  }
}

export function ReservationDrawer({
  open,
  branchId,
  tables,
  orders,
  onClose,
  onReservationsChanged,
  onSeated,
}: ReservationDrawerProps) {
  const [selectedDate, setSelectedDate] = useState<string>(() => getVnDateKey());
  const [activeTab, setActiveTab] = useState<ReservationFilterTab>("ALL");
  const [reservations, setReservations] = useState<PosReservation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Quick inline creation form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [creating, setCreating] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [guestCount, setGuestCount] = useState(2);
  const [reservedTime, setReservedTime] = useState<string>(() => getDefaultReservationTime());
  const [durationMinutes, setDurationMinutes] = useState(120);
  const [formTableId, setFormTableId] = useState("");
  const [depositAmount, setDepositAmount] = useState(0);
  const [depositMethod, setDepositMethod] = useState<PaymentMethod>("CASH");
  const [note, setNote] = useState("");

  // Per-row seat table selection & cancel confirmation state
  const [seatTableByResId, setSeatTableByResId] = useState<Record<string, string>>({});
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [refundDepositChecked, setRefundDepositChecked] = useState(true);

  const occupiedTableIds = useMemo(() => {
    const set = new Set<string>();
    for (const table of tables) {
      if (table.status === "OCCUPIED") set.add(table.id);
    }
    for (const o of orders) {
      if (!isActiveUnpaidOrder(o)) continue;
      for (const table of tables) {
        if (orderHasTable(o, table.id)) set.add(table.id);
      }
    }
    return set;
  }, [orders, tables]);

  const availableTables = useMemo(
    () => tables.filter((t) => !occupiedTableIds.has(t.id)),
    [occupiedTableIds, tables],
  );

  const fetchReservations = useCallback(
    async (dateStr: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ date: dateStr });
        if (branchId) params.set("branchId", branchId);
        const res = await fetch(`/api/pos/reservations?${params.toString()}`, {
          credentials: "include",
        });
        const body = (await res.json().catch(() => ({}))) as {
          reservations?: PosReservation[];
          error?: string;
        };
        if (!res.ok) {
          setError(extractApiError(body, `Không thể tải danh sách đặt bàn (${res.status}).`));
          return;
        }
        setReservations(Array.isArray(body.reservations) ? body.reservations : []);
      } catch {
        setError("Không thể kết nối máy chủ khi tải danh sách đặt bàn.");
      } finally {
        setLoading(false);
      }
    },
    [branchId],
  );

  useEffect(() => {
    if (!open) return;
    let alive = true;
    async function run() {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ date: selectedDate });
        if (branchId) params.set("branchId", branchId);
        const res = await fetch(`/api/pos/reservations?${params.toString()}`, {
          credentials: "include",
        });
        const body = (await res.json().catch(() => ({}))) as {
          reservations?: PosReservation[];
          error?: string;
        };
        if (!alive) return;
        if (!res.ok) {
          setError(extractApiError(body, `Không thể tải danh sách đặt bàn (${res.status}).`));
          return;
        }
        setReservations(Array.isArray(body.reservations) ? body.reservations : []);
      } catch {
        if (alive) setError("Không thể kết nối máy chủ khi tải danh sách đặt bàn.");
      } finally {
        if (alive) setLoading(false);
      }
    }
    void run();
    return () => {
      alive = false;
    };
  }, [branchId, open, selectedDate]);

  const tabCounts = useMemo(() => {
    const active = reservations.filter(
      (r) => r.status === "PENDING" || r.status === "CONFIRMED",
    );
    return {
      ALL: reservations.length,
      UPCOMING: active.length,
      UNASSIGNED: active.filter((r) => !r.tableId).length,
      CONFIRMED: reservations.filter((r) => r.status === "CONFIRMED").length,
      SEATED: reservations.filter((r) => r.status === "SEATED").length,
    };
  }, [reservations]);

  const filteredReservations = useMemo(() => {
    switch (activeTab) {
      case "UPCOMING":
        return reservations.filter(
          (r) => r.status === "PENDING" || r.status === "CONFIRMED",
        );
      case "UNASSIGNED":
        return reservations.filter(
          (r) => (r.status === "PENDING" || r.status === "CONFIRMED") && !r.tableId,
        );
      case "CONFIRMED":
        return reservations.filter((r) => r.status === "CONFIRMED");
      case "SEATED":
        return reservations.filter((r) => r.status === "SEATED");
      default:
        return reservations;
    }
  }, [activeTab, reservations]);

  if (!open) return null;

  async function handleCreateReservation(e: React.FormEvent) {
    e.preventDefault();
    if (!customerName.trim() || !customerPhone.trim()) {
      setError("Vui lòng nhập đầy đủ tên và số điện thoại khách đặt bàn.");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const reservedAtIso = new Date(`${selectedDate}T${reservedTime}:00+07:00`).toISOString();
      const res = await fetch("/api/pos/reservations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          ...(branchId ? { branchId } : {}),
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          guestCount: Math.max(1, Math.round(guestCount)),
          reservedAt: reservedAtIso,
          durationMinutes: Math.max(15, Math.round(durationMinutes)),
          tableId: formTableId || null,
          depositAmount: Math.max(0, Math.round(depositAmount)),
          depositMethod: depositAmount > 0 ? depositMethod : null,
          note: note.trim() || null,
          status: "CONFIRMED",
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        reservation?: PosReservation;
        error?: string;
      };
      if (!res.ok) {
        setError(extractApiError(body, `Tạo đặt bàn thất bại (${res.status}).`));
        return;
      }

      setCustomerName("");
      setCustomerPhone("");
      setGuestCount(2);
      setDurationMinutes(120);
      setFormTableId("");
      setDepositAmount(0);
      setDepositMethod("CASH");
      setNote("");
      setShowCreateForm(false);

      await fetchReservations(selectedDate);
      onReservationsChanged();
    } catch {
      setError("Không thể kết nối máy chủ khi tạo đặt bàn.");
    } finally {
      setCreating(false);
    }
  }

  async function handleConfirmReservation(reservation: PosReservation) {
    setBusyId(reservation.id);
    setError(null);
    try {
      const res = await fetch("/api/pos/reservations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          id: reservation.id,
          status: "CONFIRMED",
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(extractApiError(body, "Không thể xác nhận đặt bàn."));
        return;
      }
      await fetchReservations(selectedDate);
      onReservationsChanged();
    } catch {
      setError("Lỗi kết nối khi xác nhận đặt bàn.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleCancelReservation(reservation: PosReservation) {
    setBusyId(reservation.id);
    setError(null);
    try {
      const res = await fetch("/api/pos/reservations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          id: reservation.id,
          status: "CANCELLED",
          refundDeposit: reservation.depositAmount > 0 ? refundDepositChecked : false,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(extractApiError(body, "Không thể hủy đặt bàn."));
        return;
      }
      setCancellingId(null);
      await fetchReservations(selectedDate);
      onReservationsChanged();
    } catch {
      setError("Lỗi kết nối khi hủy đặt bàn.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleSeatReservation(reservation: PosReservation) {
    const assignedAvailable =
      reservation.tableId && !occupiedTableIds.has(reservation.tableId)
        ? reservation.tableId
        : "";
    const chosenTableId =
      seatTableByResId[reservation.id] || assignedAvailable || availableTables[0]?.id || "";

    if (!chosenTableId) {
      setError("Hiện không còn bàn trống để xếp khách. Vui lòng chọn bàn trống hoặc giải phóng bàn.");
      return;
    }

    setBusyId(reservation.id);
    setError(null);
    try {
      const res = await fetch(
        `/api/pos/reservations/${encodeURIComponent(reservation.id)}/seat`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ tableId: chosenTableId }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as {
        reservation?: PosReservation;
        order?: PosOrder;
        table?: { id: string; name: string };
        error?: string;
      };
      if (!res.ok || !body.order) {
        setError(extractApiError(body, `Nhận bàn thất bại (${res.status}).`));
        return;
      }

      await onSeated({
        order: body.order,
        tableId: body.table?.id ?? chosenTableId,
        reservation: body.reservation ?? reservation,
      });
      onClose();
    } catch {
      setError("Không thể kết nối máy chủ khi nhận bàn.");
    } finally {
      setBusyId(null);
    }
  }

  const filterTabs: Array<{ key: ReservationFilterTab; label: string; count: number }> = [
    { key: "ALL", label: "Tất cả", count: tabCounts.ALL },
    { key: "UPCOMING", label: "Sắp đến", count: tabCounts.UPCOMING },
    { key: "UNASSIGNED", label: "Chờ xếp bàn", count: tabCounts.UNASSIGNED },
    { key: "CONFIRMED", label: "Đã xác nhận", count: tabCounts.CONFIRMED },
    { key: "SEATED", label: "Đã nhận bàn", count: tabCounts.SEATED },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="reservation-drawer-title"
      className="fixed inset-0 z-[105] flex justify-end bg-slate-900/50 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-xl flex-col bg-white shadow-2xl">
        {/* Drawer Header */}
        <div className="shrink-0 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0066cc] text-white">
                <CalendarClock size={18} />
              </span>
              <div className="min-w-0">
                <h2
                  id="reservation-drawer-title"
                  className="text-base font-black text-slate-900 truncate"
                >
                  Quản lý Đặt bàn
                </h2>
                <p className="text-[11px] font-semibold text-slate-500">
                  {tabCounts.UPCOMING} lịch đang chờ · {tabCounts.SEATED} đã nhận bàn
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setShowCreateForm((prev) => !prev)}
                className={`inline-flex h-8 items-center gap-1 rounded-lg px-3 text-xs font-black transition ${
                  showCreateForm
                    ? "bg-slate-200 text-slate-800"
                    : "bg-[#0066cc] text-white hover:bg-[#0052a3]"
                }`}
              >
                <Plus size={14} />
                <span>Tạo đặt bàn</span>
              </button>
              <button
                type="button"
                onClick={() => void fetchReservations(selectedDate)}
                disabled={loading}
                aria-label="Làm mới lịch đặt bàn"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
              >
                <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Đóng quản lý đặt bàn"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          {/* Date Picker + Filter Tabs */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              type="date"
              aria-label="Chọn ngày xem đặt bàn"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value || getVnDateKey())}
              className="h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-900"
            />
            <div className="flex flex-1 gap-1 overflow-x-auto no-scrollbar">
              {filterTabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setActiveTab(t.key)}
                  className={`h-8 shrink-0 rounded-lg px-2.5 text-[11px] font-bold transition whitespace-nowrap ${
                    activeTab === t.key
                      ? "bg-[#0066cc] text-white"
                      : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {t.label} ({t.count})
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-3">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-bold text-rose-700"
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Quick Inline "Tạo đặt bàn" Form */}
          {showCreateForm && (
            <form
              onSubmit={(e) => void handleCreateReservation(e)}
              className="rounded-2xl border border-blue-200 bg-blue-50/50 p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-black uppercase tracking-wider text-[#0066cc]">
                  Tạo đặt bàn nhanh ({selectedDate})
                </span>
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="text-slate-400 hover:text-slate-700"
                >
                  <X size={15} />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Tên khách hàng *
                  </label>
                  <input
                    required
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="VD: Anh Minh"
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Số điện thoại *
                  </label>
                  <input
                    required
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="090xxxxxxx"
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Giờ hẹn
                  </label>
                  <input
                    type="time"
                    required
                    value={reservedTime}
                    onChange={(e) => setReservedTime(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Số khách
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={guestCount}
                    onChange={(e) =>
                      setGuestCount(Math.max(1, Math.round(parseNonNegativeNumber(e.target.value) || 1)))
                    }
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Thời lượng (phút)
                  </label>
                  <input
                    type="number"
                    min={15}
                    max={720}
                    step={15}
                    value={durationMinutes}
                    onChange={(e) =>
                      setDurationMinutes(
                        Math.max(15, Math.round(parseNonNegativeNumber(e.target.value) || 120)),
                      )
                    }
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Bàn dự kiến
                  </label>
                  <select
                    value={formTableId}
                    onChange={(e) => setFormTableId(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-bold"
                  >
                    <option value="">Chưa xếp bàn</option>
                    {tables.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.capacity ?? 4} chỗ)
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Tiền đặt cọc (đ)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={10000}
                    value={depositAmount === 0 ? "" : depositAmount}
                    placeholder="0"
                    onChange={(e) => setDepositAmount(parseNonNegativeNumber(e.target.value))}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    HT thu cọc
                  </label>
                  <select
                    value={depositMethod}
                    disabled={depositAmount <= 0}
                    onChange={(e) => setDepositMethod(e.target.value as PaymentMethod)}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-bold disabled:bg-slate-100 disabled:text-slate-400"
                  >
                    <option value="CASH">Tiền mặt</option>
                    <option value="TRANSFER">Chuyển khoản</option>
                    <option value="VIETQR">VietQR</option>
                    <option value="CARD">Thẻ</option>
                    <option value="MOMO">MoMo</option>
                    <option value="VNPAY">VNPay</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Ghi chú</label>
                <input
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="VD: Bàn gần cửa sổ, có ghế trẻ em, sinh nhật..."
                  className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium"
                />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="rounded-lg bg-[#0066cc] px-4 py-2 text-xs font-black text-white hover:bg-[#0052a3] disabled:opacity-50"
                >
                  {creating ? "Đang lưu..." : "Lưu đặt bàn"}
                </button>
              </div>
            </form>
          )}

          {/* Reservation Cards */}
          {loading && reservations.length === 0 ? (
            <div className="space-y-2.5 animate-pulse">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-28 rounded-2xl bg-slate-100" />
              ))}
            </div>
          ) : filteredReservations.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 py-14 text-center text-xs font-semibold text-slate-500">
              Không có lịch đặt bàn nào phù hợp bộ lọc trong ngày {selectedDate}.
            </div>
          ) : (
            filteredReservations.map((r) => {
              const statusMeta = getStatusBadge(r.status);
              const isActionable = r.status === "PENDING" || r.status === "CONFIRMED";
              const isBusy = busyId === r.id;
              const assignedOccupied = Boolean(r.tableId && occupiedTableIds.has(r.tableId));
              const needsTablePicker = !r.tableId || assignedOccupied;
              const selectedSeatTableId =
                seatTableByResId[r.id] ??
                (r.tableId && !assignedOccupied ? r.tableId : availableTables[0]?.id ?? "");

              return (
                <div
                  key={r.id}
                  className={`rounded-2xl border p-3.5 space-y-2.5 transition ${
                    r.isOverdue
                      ? "border-rose-300 bg-rose-50/40"
                      : r.isAlerting
                        ? "border-amber-300 bg-amber-50/40"
                        : "border-slate-200 bg-white"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[11px] font-black text-slate-500">
                          {r.code}
                        </span>
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-black ${statusMeta.className}`}
                        >
                          {statusMeta.label}
                        </span>
                        {r.isOverdue && (
                          <span className="inline-flex items-center gap-0.5 rounded-md bg-rose-600 px-1.5 py-0.5 text-[10px] font-black text-white">
                            <AlertTriangle size={10} />
                            Quá giờ hẹn
                          </span>
                        )}
                        {!r.isOverdue && r.isAlerting && (
                          <span className="inline-flex items-center gap-0.5 rounded-md bg-amber-500 px-1.5 py-0.5 text-[10px] font-black text-slate-950">
                            <Clock3 size={10} />
                            Sắp đến giờ
                          </span>
                        )}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm font-black text-slate-900">
                        <span>{r.customerName}</span>
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600">
                          <Phone size={11} />
                          {r.customerPhone}
                        </span>
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <div className="text-xs font-black text-[#0066cc]">
                        {formatTimeRange(r.reservedAt, r.endsAt)}
                      </div>
                      <div className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-bold text-slate-600">
                        <Users size={11} />
                        {r.guestCount} khách
                      </div>
                    </div>
                  </div>

                  {/* Table, Deposit, Note Info Strip */}
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 ${
                        r.table
                          ? assignedOccupied && isActionable
                            ? "bg-rose-100 text-rose-800"
                            : "bg-slate-100 text-slate-800"
                          : "bg-amber-100 text-amber-900"
                      }`}
                    >
                      <Table2 size={11} />
                      {r.table
                        ? `${r.table.name}${assignedOccupied && isActionable ? " (Đang bận)" : ""}`
                        : "Chưa xếp bàn"}
                    </span>

                    {r.depositAmount > 0 && (
                      <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-emerald-800">
                        Đã cọc: {formatVnd(r.depositAmount)}
                        {r.depositMethod ? ` (${r.depositMethod})` : ""}
                      </span>
                    )}

                    {r.preOrderItems.length > 0 && (
                      <span className="rounded-md bg-indigo-100 px-2 py-0.5 text-indigo-800">
                        {r.preOrderItems.length} món đặt trước
                      </span>
                    )}
                  </div>

                  {r.note && (
                    <div className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] font-medium text-slate-700">
                      Ghi chú: {r.note}
                    </div>
                  )}

                  {/* Action Row for PENDING / CONFIRMED */}
                  {isActionable && (
                    <div className="border-t border-slate-100 pt-2.5 space-y-2">
                      {cancellingId === r.id ? (
                        <div className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 space-y-2">
                          <div className="text-xs font-bold text-rose-900">
                            Xác nhận hủy đặt bàn {r.code} của {r.customerName}?
                          </div>
                          {r.depositAmount > 0 && (
                            <label className="flex items-center gap-2 text-xs font-bold text-rose-800 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={refundDepositChecked}
                                onChange={(e) => setRefundDepositChecked(e.target.checked)}
                                className="h-4 w-4 accent-rose-600"
                              />
                              <span>
                                Hoàn cọc {formatVnd(r.depositAmount)} (tự động lập phiếu chi hoàn cọc)
                              </span>
                            </label>
                          )}
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setCancellingId(null)}
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700"
                            >
                              Quay lại
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleCancelReservation(r)}
                              className="rounded-lg bg-rose-600 px-3 py-1 text-[11px] font-black text-white hover:bg-rose-700 disabled:opacity-50"
                            >
                              {isBusy ? "Đang hủy..." : "Xác nhận hủy"}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {needsTablePicker && (
                            <select
                              aria-label={`Chọn bàn cho ${r.customerName}`}
                              value={selectedSeatTableId}
                              onChange={(e) =>
                                setSeatTableByResId((prev) => ({
                                  ...prev,
                                  [r.id]: e.target.value,
                                }))
                              }
                              className="h-8 min-w-[130px] flex-1 rounded-lg border border-slate-300 bg-white px-2 text-xs font-bold text-slate-900"
                            >
                              {availableTables.length === 0 ? (
                                <option value="">Hết bàn trống</option>
                              ) : (
                                availableTables.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    Xếp {t.name} ({t.capacity ?? 4} chỗ)
                                  </option>
                                ))
                              )}
                            </select>
                          )}

                          <button
                            type="button"
                            disabled={isBusy || !selectedSeatTableId}
                            onClick={() => void handleSeatReservation(r)}
                            className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-black text-white hover:bg-emerald-700 disabled:opacity-45 transition"
                          >
                            <CheckCircle2 size={13} />
                            <span>
                              {isBusy
                                ? "Đang xếp..."
                                : r.table && !assignedOccupied
                                  ? `Nhận bàn (${r.table.name})`
                                  : "Nhận bàn"}
                            </span>
                          </button>

                          {r.status === "PENDING" && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleConfirmReservation(r)}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 text-xs font-bold text-[#0066cc] hover:bg-blue-100 disabled:opacity-45 transition"
                            >
                              <Check size={13} />
                              <span>Xác nhận</span>
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setCancellingId(r.id);
                              setRefundDepositChecked(r.depositAmount > 0);
                            }}
                            className="ml-auto inline-flex h-8 items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 text-xs font-bold text-rose-600 hover:bg-rose-50 disabled:opacity-45 transition"
                          >
                            <XCircle size={13} />
                            <span>Hủy</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
