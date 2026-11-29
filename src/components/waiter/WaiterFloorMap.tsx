"use client";

import { useMemo, useState } from "react";
import { BellRing, CheckCircle2, Clock3, RefreshCw, Table2, Users } from "lucide-react";
import { formatVnd } from "@/lib/format";
import { formatElapsedTimer } from "@/components/pos/types";
import type { WaiterTableState, WaiterTableVisualStatus } from "./types";

type WaiterFloorMapProps = {
  tableStates: WaiterTableState[];
  selectedTableId: string | null;
  draftCountByTable: Map<string, number>;
  loadingData: boolean;
  nowMs: number;
  onSelectTable: (tableId: string) => void;
  onRefresh: () => void;
};

type StatusFilter = "ALL" | WaiterTableVisualStatus;

export function WaiterFloorMap({
  tableStates,
  selectedTableId,
  draftCountByTable,
  loadingData,
  nowMs,
  onSelectTable,
  onRefresh,
}: WaiterFloorMapProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [areaFilter, setAreaFilter] = useState<string>("ALL");

  const areas = useMemo(() => {
    const set = new Set<string>();
    for (const ts of tableStates) {
      const grp = ts.table.group?.trim();
      if (grp) set.add(grp);
    }
    return ["ALL", ...Array.from(set)];
  }, [tableStates]);

  const counts = useMemo(() => {
    let available = 0;
    let occupied = 0;
    let ready = 0;
    let bill = 0;
    for (const ts of tableStates) {
      if (ts.visualStatus === "AVAILABLE") available += 1;
      else if (ts.visualStatus === "READY_TO_SERVE") ready += 1;
      else if (ts.visualStatus === "BILL_REQUESTED") bill += 1;
      else occupied += 1;
    }
    return { available, occupied, ready, bill };
  }, [tableStates]);

  const filtered = useMemo(() => {
    return tableStates.filter((ts) => {
      const matchArea = areaFilter === "ALL" || (ts.table.group?.trim() || "") === areaFilter;
      const matchStatus = statusFilter === "ALL" || ts.visualStatus === statusFilter;
      return matchArea && matchStatus;
    });
  }, [areaFilter, statusFilter, tableStates]);

  return (
    <div className="space-y-3 p-3">
      {/* Status Pills */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-1 gap-1.5 overflow-x-auto no-scrollbar">
          {(
            [
              { id: "ALL", label: `Tất cả (${tableStates.length})` },
              { id: "AVAILABLE", label: `Trống (${counts.available})` },
              { id: "OCCUPIED", label: `Có khách (${counts.occupied})` },
              { id: "READY_TO_SERVE", label: `Sẵn sàng (${counts.ready})` },
              { id: "BILL_REQUESTED", label: `Tính tiền (${counts.bill})` },
            ] as const
          ).map((pill) => (
            <button
              key={pill.id}
              type="button"
              onClick={() => setStatusFilter(pill.id)}
              className={`min-h-10 shrink-0 rounded-xl px-3 text-xs font-bold transition whitespace-nowrap ${
                statusFilter === pill.id
                  ? "bg-[#0066cc] text-white shadow-xs"
                  : "border border-slate-200 bg-white text-slate-700"
              }`}
            >
              {pill.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loadingData}
          aria-label="Làm mới sơ đồ bàn"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
        >
          <RefreshCw size={16} className={loadingData ? "animate-spin" : ""} />
        </button>
      </div>

      {/* Area Pills */}
      {areas.length > 2 && (
        <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
          {areas.map((area) => (
            <button
              key={area}
              type="button"
              onClick={() => setAreaFilter(area)}
              className={`h-8 shrink-0 rounded-lg px-3 text-xs font-bold transition whitespace-nowrap ${
                areaFilter === area
                  ? "bg-slate-900 text-white"
                  : "bg-slate-200/70 text-slate-700"
              }`}
            >
              {area === "ALL" ? "Tất cả khu vực" : area}
            </button>
          ))}
        </div>
      )}

      {/* 2-3 Column Mobile Touch Grid */}
      {loadingData && tableStates.length === 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 animate-pulse">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <div key={n} className="h-28 rounded-2xl bg-slate-200" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white py-12 text-center text-sm font-semibold text-slate-500">
          Không có bàn phù hợp bộ lọc.
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
          {filtered.map((ts) => {
            const { table, visualStatus, primaryOrder, readyCount, pendingCount, totalSpend, hasPendingQr } = ts;
            const isSelected = selectedTableId === table.id;
            const unsentDraftCount = draftCountByTable.get(table.id) ?? 0;

            const cardClass =
              visualStatus === "BILL_REQUESTED"
                ? "border-rose-500 bg-rose-50"
                : visualStatus === "READY_TO_SERVE"
                  ? "border-emerald-500 bg-emerald-50"
                  : visualStatus === "OCCUPIED"
                    ? "border-amber-300 bg-amber-50/80"
                    : "border-slate-200 bg-white";

            return (
              <button
                key={table.id}
                type="button"
                onClick={() => onSelectTable(table.id)}
                className={`relative flex min-h-28 flex-col rounded-2xl border-2 p-3 text-left shadow-xs transition active:scale-[0.98] ${cardClass} ${
                  isSelected ? "ring-2 ring-[#0066cc] ring-offset-1" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 truncate">
                    <Table2 size={13} />
                    <span className="truncate">{table.group || "Bàn"}</span>
                  </span>
                  <span className="inline-flex items-center gap-0.5 rounded-md bg-white/80 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                    <Users size={10} />
                    {table.capacity ?? 4}
                  </span>
                </div>

                <div className="mt-1.5 text-base font-black text-slate-900 truncate">
                  {table.name}
                </div>

                <div className="mt-auto pt-2 space-y-1">
                  {visualStatus === "BILL_REQUESTED" && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2 py-0.5 text-[10px] font-black text-white">
                      <BellRing size={10} />
                      Chờ tính tiền
                    </span>
                  )}
                  {visualStatus === "READY_TO_SERVE" && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-0.5 text-[10px] font-black text-white">
                      <CheckCircle2 size={10} />
                      {readyCount} món sẵn sàng
                    </span>
                  )}
                  {hasPendingQr && (
                    <span className="inline-block rounded-md bg-indigo-600 px-2 py-0.5 text-[10px] font-black text-white">
                      Đơn QR mới
                    </span>
                  )}
                  {primaryOrder ? (
                    <div className="flex items-center justify-between gap-1 text-[11px] font-bold">
                      <span className="inline-flex items-center gap-0.5 text-amber-800">
                        <Clock3 size={11} />
                        {formatElapsedTimer(primaryOrder.createdAt, nowMs)}
                      </span>
                      <span className="font-black text-[#0066cc]">
                        {formatVnd(totalSpend)}
                      </span>
                    </div>
                  ) : (
                    <div className="text-xs font-bold text-slate-400">Trống</div>
                  )}
                  {pendingCount > 0 && visualStatus === "OCCUPIED" && (
                    <div className="text-[10px] font-semibold text-amber-800">
                      {pendingCount} món đang làm
                    </div>
                  )}
                </div>

                {unsentDraftCount > 0 && (
                  <span className="absolute -right-1.5 -top-1.5 flex h-6 min-w-6 items-center justify-center rounded-full bg-orange-500 px-1.5 text-xs font-black text-white shadow-sm ring-2 ring-white">
                    +{unsentDraftCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
