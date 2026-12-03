"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  CalendarClock,
  Clock3,
  Link2,
  RefreshCw,
  Table2,
  Users,
} from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";
import { calculateTimedServiceCharge, formatDurationHms } from "@/lib/pos/timed-service";
import {
  formatElapsedTimer,
  formatQty,
  isActiveUnpaidOrder,
  isUnapprovedQrOrder,
  orderHasTable,
  type DraftSale,
  type PosOrder,
  type PosReservation,
  type PosTable,
} from "./types";

type TableFloorPanelProps = {
  tables: PosTable[];
  orders: PosOrder[];
  reservations?: PosReservation[];
  drafts: DraftSale[];
  activeDraft: DraftSale | undefined;
  loadingData: boolean;
  visible: boolean;
  autoOpenMenu?: boolean;
  onToggleAutoOpenMenu?: (next: boolean) => void;
  onSelectTable: (tableId: string) => void;
  onRefresh: () => void;
  onOpenSplitMergeTransfer: () => void;
};

export function TableFloorPanel({
  tables,
  orders,
  reservations = [],
  drafts,
  activeDraft,
  loadingData,
  visible,
  autoOpenMenu = true,
  onToggleAutoOpenMenu,
  onSelectTable,
  onRefresh,
  onOpenSplitMergeTransfer,
}: TableFloorPanelProps) {
  const [statusFilter, setStatusFilter] = useState<"ALL" | "AVAILABLE" | "OCCUPIED">("ALL");
  const [zoneFilter, setZoneFilter] = useState<string>("ALL");
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Tick live elapsed turn timers cleanly every second
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const zones = useMemo(() => {
    const set = new Set<string>();
    for (const t of tables) {
      const grp = t.group?.trim();
      if (grp) set.add(grp);
    }
    return ["ALL", ...Array.from(set)];
  }, [tables]);

  const activeOrdersByTable = useMemo(() => {
    const map = new Map<string, PosOrder[]>();
    for (const order of orders) {
      if (!isActiveUnpaidOrder(order)) continue;
      for (const table of tables) {
        if (!orderHasTable(order, table.id)) continue;
        const list = map.get(table.id) ?? [];
        if (!list.some((o) => o.id === order.id)) {
          list.push(order);
          map.set(table.id, list);
        }
      }
    }
    return map;
  }, [orders, tables]);

  const upcomingReservationByTable = useMemo(() => {
    const map = new Map<string, PosReservation>();
    for (const r of reservations) {
      if (!r.tableId) continue;
      if (r.status !== "PENDING" && r.status !== "CONFIRMED") continue;
      if (!map.has(r.tableId)) {
        map.set(r.tableId, r);
      }
    }
    return map;
  }, [reservations]);

  const unsentDraftQtyByTable = useMemo(() => {
    const map = new Map<string, number>();
    for (const d of drafts) {
      if (d.mode !== "DINE_IN" || !d.tableId) continue;
      const qty = Object.values(d.lines).reduce((sum, l) => sum + l.quantity, 0);
      if (qty > 0) {
        map.set(d.tableId, (map.get(d.tableId) ?? 0) + qty);
      }
    }
    return map;
  }, [drafts]);

  const filteredTables = useMemo(() => {
    return tables.filter((table) => {
      const byStatus = statusFilter === "ALL" || table.status === statusFilter;
      const byZone = zoneFilter === "ALL" || (table.group?.trim() || "") === zoneFilter;
      return byStatus && byZone;
    });
  }, [statusFilter, tables, zoneFilter]);

  const occupiedCount = useMemo(
    () => tables.filter((t) => t.status === "OCCUPIED").length,
    [tables],
  );

  return (
    <aside
      className={`min-h-0 flex-col border-r border-slate-200 bg-white ${
        visible ? "flex" : "hidden xl:flex"
      }`}
    >
      {/* Header & Filters */}
      <div className="shrink-0 border-b border-slate-100 p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-black uppercase tracking-wider text-slate-700">
              Phòng / Bàn
            </div>
            <div className="text-[11px] font-semibold text-slate-500">
              {occupiedCount}/{tables.length} đang phục vụ
            </div>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loadingData}
            aria-label="Làm mới danh sách bàn và đơn hàng"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200 disabled:opacity-50 transition"
          >
            <RefreshCw size={14} className={loadingData ? "animate-spin" : ""} />
          </button>
        </div>

        {/* Zone filter pills from table.group */}
        {zones.length > 2 && (
          <div className="flex gap-1 overflow-x-auto no-scrollbar pb-0.5">
            {zones.map((zone) => (
              <button
                key={zone}
                type="button"
                onClick={() => setZoneFilter(zone)}
                className={`h-7 shrink-0 rounded-md px-2.5 text-[11px] font-bold transition whitespace-nowrap ${
                  zoneFilter === zone
                    ? "bg-slate-900 text-white"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                {zone === "ALL" ? "Tất cả khu" : zone}
              </button>
            ))}
          </div>
        )}

        {/* Status filter */}
        <div className="grid grid-cols-3 gap-1">
          {(["ALL", "AVAILABLE", "OCCUPIED"] as const).map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => setStatusFilter(status)}
              className={`h-7 rounded-md text-[11px] font-bold transition ${
                statusFilter === status
                  ? "bg-[#0066cc] text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              {status === "ALL" ? "Tất cả" : status === "AVAILABLE" ? "Trống" : "Có khách"}
            </button>
          ))}
        </div>

        {onToggleAutoOpenMenu && (
          <label className="flex cursor-pointer items-center justify-between rounded-md bg-slate-50 px-2 py-1 text-[10px] font-bold text-slate-600 hover:text-[#0066cc]">
            <span>Mở thực đơn khi chọn bàn</span>
            <input
              type="checkbox"
              checked={autoOpenMenu}
              onChange={(e) => onToggleAutoOpenMenu(e.target.checked)}
              className="h-3.5 w-3.5 accent-[#0066cc]"
            />
          </label>
        )}
      </div>

      {/* Table Grid */}
      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {loadingData && tables.length === 0 ? (
          <div className="grid grid-cols-2 gap-2 animate-pulse">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <div key={n} className="h-24 rounded-xl bg-slate-100" />
            ))}
          </div>
        ) : filteredTables.length === 0 ? (
          <div className="py-10 text-center text-xs font-semibold text-slate-500">
            Không có bàn phù hợp bộ lọc.
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-2 gap-2">
            {filteredTables.map((table) => {
              const isSelected =
                activeDraft?.tableId === table.id && activeDraft?.mode === "DINE_IN";
              const tableOrders = activeOrdersByTable.get(table.id) ?? [];
              const primaryOrder =
                tableOrders.find((o) => !o.splitParentOrderId) ?? tableOrders[0] ?? null;
              const liveTimedDelta = tableOrders.reduce((sum, ord) => {
                for (const it of ord.items ?? []) {
                  if (it.status === "CANCELLED") continue;
                  const isTimed = Boolean(
                    it.isTimedService || it.variant?.product?.productType === "TIMED_SERVICE",
                  );
                  if (!isTimed || !it.startedAt || it.endedAt) continue;
                  const hourlyRate =
                    it.variant?.product?.hourlyRate !== null &&
                    it.variant?.product?.hourlyRate !== undefined
                      ? Math.max(0, toNumber(it.variant.product.hourlyRate, 0))
                      : 0;
                  const ch = calculateTimedServiceCharge({
                    startedAt: it.startedAt,
                    endedAt: it.endedAt,
                    pausedAt: it.pausedAt,
                    pausedSeconds: it.pausedSeconds ?? 0,
                    hourlyRate,
                    billingUnitMinutes: it.variant?.product?.billingUnitMinutes,
                    minChargeMinutes: it.variant?.product?.minChargeMinutes,
                    roundingMinutes: it.variant?.product?.roundingMinutes,
                    now: nowMs,
                  });
                  const frozenUnit = Math.max(0, toNumber(it.unitPrice, 0));
                  const modExtra = Array.isArray(it.itemModifiers)
                    ? it.itemModifiers.reduce(
                        (mSum, m) => mSum + Math.max(0, toNumber(m.extraPriceSnapshot, 0)),
                        0,
                      )
                    : 0;
                  const expectedUnit = ch.totalAmount + modExtra;
                  const delta = Math.max(0, expectedUnit - frozenUnit) * toNumber(it.quantity, 1);
                  sum += Math.round(delta);
                }
                return sum;
              }, 0);
              const activeTimedDisplay = (() => {
                for (const ord of tableOrders) {
                  for (const it of ord.items ?? []) {
                    if (it.status === "CANCELLED") continue;
                    const isTimed = Boolean(
                      it.isTimedService || it.variant?.product?.productType === "TIMED_SERVICE",
                    );
                    if (!isTimed || !it.startedAt || it.endedAt) continue;
                    const ch = calculateTimedServiceCharge({
                      startedAt: it.startedAt,
                      endedAt: it.endedAt,
                      pausedAt: it.pausedAt,
                      pausedSeconds: it.pausedSeconds ?? 0,
                      hourlyRate: it.variant?.product?.hourlyRate ?? 0,
                      billingUnitMinutes: it.variant?.product?.billingUnitMinutes,
                      minChargeMinutes: it.variant?.product?.minChargeMinutes,
                      roundingMinutes: it.variant?.product?.roundingMinutes,
                      now: nowMs,
                    });
                    return ch;
                  }
                }
                return null;
              })();
              const totalSpend =
                tableOrders.reduce((s, o) => s + o.totalAmount, 0) + liveTimedDelta;
              const unsentCount = unsentDraftQtyByTable.get(table.id) ?? 0;
              const hasPendingQr = tableOrders.some(isUnapprovedQrOrder);
              const occupied = table.status === "OCCUPIED" || tableOrders.length > 0;
              const isLinkedGroup = Boolean(
                primaryOrder?.linkedTables && primaryOrder.linkedTables.length > 1,
              );
              const linkedLabel = isLinkedGroup ? primaryOrder?.displayTableName : null;
              const tableReservation = upcomingReservationByTable.get(table.id) ?? null;

              return (
                <button
                  key={table.id}
                  type="button"
                  onClick={() => onSelectTable(table.id)}
                  className={`relative flex min-h-24 flex-col rounded-xl border p-2.5 text-left transition ${
                    isSelected
                      ? "border-[#0066cc] bg-blue-50 ring-2 ring-blue-100"
                      : occupied
                        ? "border-amber-300 bg-amber-50/70 hover:border-amber-400"
                        : tableReservation
                          ? "border-indigo-300 bg-indigo-50/40 hover:border-indigo-400"
                          : "border-slate-200 bg-white hover:border-blue-300"
                  }`}
                >
                  {/* Top row: Icon + Capacity */}
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`inline-flex items-center gap-1 text-[10px] font-bold ${
                        occupied ? "text-amber-800" : "text-slate-500"
                      }`}
                    >
                      <Table2 size={13} />
                      {table.group ? (
                        <span className="max-w-[54px] truncate">{table.group}</span>
                      ) : null}
                    </span>
                    <span className="inline-flex items-center gap-0.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                      <Users size={10} />
                      {table.capacity ?? 4}
                    </span>
                  </div>

                  {/* Table name */}
                  <div className="mt-1.5 text-sm font-black text-slate-900 truncate">
                    {table.name}
                  </div>

                  {/* Multi-table physical link badge (G9: T01 + T02) */}
                  {linkedLabel && (
                    <span className="mt-0.5 inline-flex w-fit max-w-full items-center gap-1 rounded bg-indigo-100 px-1.5 py-0.5 text-[9px] font-black text-indigo-800 truncate">
                      <Link2 size={9} className="shrink-0" />
                      <span className="truncate">{linkedLabel}</span>
                    </span>
                  )}

                  {/* Upcoming Reservation Indicator (G1) */}
                  {!occupied && tableReservation && (
                    <span
                      className={`mt-0.5 inline-flex w-fit max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-[9px] font-black truncate ${
                        tableReservation.isOverdue
                          ? "bg-rose-100 text-rose-800"
                          : "bg-indigo-100 text-indigo-800"
                      }`}
                    >
                      <CalendarClock size={9} className="shrink-0" />
                      <span className="truncate">
                        Đặt{" "}
                        {new Date(tableReservation.reservedAt).toLocaleTimeString("vi-VN", {
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: false,
                        })}
                      </span>
                    </span>
                  )}

                  {/* Elapsed timer + spend */}
                  {primaryOrder ? (
                    <div className="mt-auto pt-1.5 space-y-0.5">
                      {activeTimedDisplay && (
                        <div
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-black tabular-nums ${
                            activeTimedDisplay.state === "PAUSED"
                              ? "bg-amber-100 text-amber-900"
                              : "bg-teal-100 text-teal-900"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              activeTimedDisplay.state === "PAUSED"
                                ? "bg-amber-500"
                                : "bg-emerald-500 animate-pulse"
                            }`}
                          />
                          <span>{formatDurationHms(activeTimedDisplay.elapsedSeconds)}</span>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-1 text-[10px] font-bold text-amber-800">
                        <span className="inline-flex items-center gap-0.5">
                          <Clock3 size={10} />
                          {formatElapsedTimer(primaryOrder.createdAt, nowMs)}
                        </span>
                        {tableOrders.length > 1 && (
                          <span className="rounded bg-blue-100 px-1 text-[9px] font-black text-[#0066cc]">
                            {tableOrders.length} đơn
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-black text-[#0066cc] truncate">
                        {formatVnd(totalSpend)}
                      </div>
                    </div>
                  ) : (
                    <div className="mt-auto pt-1.5 text-[10px] font-bold text-slate-400">
                      Trống
                    </div>
                  )}

                  {/* Pending QR approval indicator */}
                  {hasPendingQr && (
                    <span className="mt-1 inline-block w-fit rounded bg-rose-600 px-1.5 py-0.5 text-[9px] font-black text-white">
                      Chờ duyệt QR
                    </span>
                  )}

                  {/* Orange badge when unsent draft changes exist on this table */}
                  {unsentCount > 0 && (
                    <span
                      title={`Có ${formatQty(unsentCount)} món chưa báo bếp`}
                      className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-orange-500 px-1.5 text-[10px] font-black text-white shadow-sm ring-2 ring-white"
                    >
                      +{formatQty(unsentCount)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer Quick Action */}
      <div className="shrink-0 border-t border-slate-100 p-2.5">
        <button
          type="button"
          onClick={onOpenSplitMergeTransfer}
          className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-slate-100 text-xs font-bold text-slate-800 hover:bg-slate-200 transition"
        >
          <ArrowLeftRight size={14} />
          <span>Chuyển / Gộp / Tách bàn</span>
        </button>
      </div>
    </aside>
  );
}
