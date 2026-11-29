"use client";

import { useState } from "react";
import { BellRing, Check, CheckCircle2, ChevronDown, ChevronUp, Clock3, Utensils } from "lucide-react";
import { formatQty } from "@/components/pos/types";
import type { PosOrder, WaiterReadyItem } from "./types";

type WaiterReadyQueueTabProps = {
  readyItems: WaiterReadyItem[];
  pendingQrOrders: PosOrder[];
  servingItemId: string | null;
  approvingQrId: string | null;
  nowMs: number;
  onMarkServed: (itemId: string) => void;
  onApproveQrOrder: (orderId: string) => void;
};

export function WaiterReadyQueueTab({
  readyItems,
  pendingQrOrders,
  servingItemId,
  approvingQrId,
  nowMs,
  onMarkServed,
  onApproveQrOrder,
}: WaiterReadyQueueTabProps) {
  const [qrExpanded, setQrExpanded] = useState(true);

  return (
    <div className="space-y-3 p-3 pb-24">
      {/* Collapsible Pending QR Orders Banner */}
      {pendingQrOrders.length > 0 && (
        <div className="rounded-2xl border border-indigo-200 bg-indigo-50 overflow-hidden">
          <button
            type="button"
            onClick={() => setQrExpanded((prev) => !prev)}
            className="flex w-full items-center justify-between px-4 py-3 text-left"
          >
            <span className="inline-flex items-center gap-2 text-xs font-black text-indigo-900">
              <BellRing size={15} />
              Đơn QR chờ duyệt ({pendingQrOrders.length})
            </span>
            {qrExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>
          {qrExpanded && (
            <div className="space-y-2 border-t border-indigo-200 bg-white p-3">
              {pendingQrOrders.map((ord) => (
                <div
                  key={ord.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 p-2.5"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-black text-slate-900">
                      {ord.displayTableName ?? ord.table?.name ?? "Bàn QR"}
                    </div>
                    <div className="text-[11px] font-semibold text-slate-600 truncate">
                      {ord.items.map((i) => `${formatQty(i.quantity)}× ${i.variant?.product?.name}`).join(", ")}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={approvingQrId === ord.id}
                    onClick={() => onApproveQrOrder(ord.id)}
                    className="h-9 shrink-0 rounded-xl bg-indigo-600 px-3 text-xs font-black text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {approvingQrId === ord.id ? "Đang duyệt..." : "Duyệt & Báo bếp"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Ready-to-Serve Pickup Cards */}
      {readyItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white py-14 text-center space-y-2">
          <Utensils size={28} className="mx-auto text-slate-300" />
          <div className="text-sm font-bold text-slate-500">
            Chưa có món nào sẵn sàng (READY) cần bưng.
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          {readyItems.map(({ item, tableName }) => {
            const busy = servingItemId === item.id;
            const waitMins = item.firedAt
              ? Math.max(0, Math.floor((nowMs - new Date(item.firedAt).getTime()) / 60000))
              : 0;
            return (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 rounded-2xl border-2 border-emerald-400 bg-white p-3.5 shadow-xs"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-xs font-black text-emerald-900">
                      {tableName}
                    </span>
                    {item.seatLabel && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                        {item.seatLabel}
                      </span>
                    )}
                    {item.firedAt && (
                      <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-slate-500">
                        <Clock3 size={10} />
                        {waitMins}p
                      </span>
                    )}
                  </div>
                  <div className="text-sm font-black text-slate-900">
                    {formatQty(item.quantity)} × {item.variant?.product?.name ?? "Món"}
                    {item.variant?.name ? ` (${item.variant.name})` : ""}
                  </div>
                  {item.itemModifiers && item.itemModifiers.length > 0 && (
                    <div className="text-xs font-semibold text-emerald-700">
                      + {item.itemModifiers.map((m) => m.nameSnapshot).join(", ")}
                    </div>
                  )}
                  {item.note && (
                    <div className="text-xs font-semibold text-amber-700">
                      Ghi chú: {item.note}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onMarkServed(item.id)}
                  className="flex h-12 shrink-0 items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-xs font-black text-white shadow-xs hover:bg-emerald-700 disabled:opacity-50 active:scale-[0.98]"
                >
                  {busy ? <CheckCircle2 size={16} /> : <Check size={16} />}
                  <span>{busy ? "Đang lưu..." : "Đã bưng"}</span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
