"use client";

import { BellRing, Check, CreditCard, Table2, Volume2 } from "lucide-react";
import type { QrServiceRequestAlert, QrServiceRequestType } from "./types";

type ServiceRequestPopupProps = {
  requests: QrServiceRequestAlert[];
  onAcknowledge: (id: string) => void;
  onAcknowledgeAll: () => void;
  onOpenTable: (request: QrServiceRequestAlert) => void;
  onOpenTableAndCheckout: (request: QrServiceRequestAlert) => void;
};

function getRequestTypeMeta(type: QrServiceRequestType): {
  title: string;
  isBill: boolean;
  badgeClass: string;
} {
  switch (type) {
    case "REQUEST_BILL_CASH":
      return {
        title: "Yêu cầu tính tiền (Tiền mặt)",
        isBill: true,
        badgeClass: "bg-rose-100 text-rose-800",
      };
    case "REQUEST_BILL_CARD":
      return {
        title: "Yêu cầu tính tiền (Thẻ / POS)",
        isBill: true,
        badgeClass: "bg-rose-100 text-rose-800",
      };
    case "REQUEST_BILL_VIETQR":
      return {
        title: "Yêu cầu tính tiền (VietQR)",
        isBill: true,
        badgeClass: "bg-rose-100 text-rose-800",
      };
    case "CALL_WAITER":
    default:
      return {
        title: "Gọi nhân viên phục vụ",
        isBill: false,
        badgeClass: "bg-amber-100 text-amber-900",
      };
  }
}

export function ServiceRequestPopup({
  requests,
  onAcknowledge,
  onAcknowledgeAll,
  onOpenTable,
  onOpenTableAndCheckout,
}: ServiceRequestPopupProps) {
  if (requests.length === 0) return null;

  const latest = requests[0]!;
  const meta = getRequestTypeMeta(latest.type);
  const timeLabel = (() => {
    const dt = new Date(latest.createdAt);
    return Number.isFinite(dt.getTime())
      ? dt.toLocaleTimeString("vi-VN", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        })
      : "";
  })();

  return (
    <div
      role="alertdialog"
      aria-live="assertive"
      aria-labelledby="service-request-popup-title"
      className="fixed bottom-4 right-4 z-[110] w-[min(400px,calc(100vw-2rem))] rounded-2xl border-2 border-amber-400 bg-white shadow-2xl overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 bg-amber-400 px-4 py-2.5 text-slate-950">
        <div className="flex items-center gap-2 min-w-0">
          <BellRing size={17} className="shrink-0 animate-bounce" />
          <span id="service-request-popup-title" className="text-xs font-black uppercase truncate">
            {meta.isBill ? "Chuông yêu cầu thanh toán" : "Thông báo phục vụ bàn"}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="inline-flex items-center gap-1 rounded-full bg-slate-950/15 px-2 py-0.5 text-[10px] font-black">
            <Volume2 size={11} />
            Đang reo
          </span>
          {requests.length > 1 && (
            <span className="rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-black text-white">
              +{requests.length - 1} yêu cầu
            </span>
          )}
        </div>
      </div>

      <div className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-base font-black text-slate-900">{latest.tableName}</span>
              {latest.group && (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                  {latest.group}
                </span>
              )}
              <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-black text-[#0066cc]">
                {latest.source === "WAITER"
                  ? `Phục vụ${latest.requestedByName ? ` · ${latest.requestedByName}` : ""}`
                  : "Khách QR"}
              </span>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <span className={`rounded px-2 py-0.5 text-[11px] font-black ${meta.badgeClass}`}>
                {meta.title}
              </span>
              {timeLabel && (
                <span className="text-[11px] font-semibold text-slate-500">{timeLabel}</span>
              )}
            </div>
          </div>
        </div>

        {latest.note && (
          <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs font-semibold text-amber-950">
            Ghi chú: {latest.note}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {meta.isBill && (
            <button
              type="button"
              onClick={() => onOpenTableAndCheckout(latest)}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#0066cc] px-3 py-2 text-xs font-black text-white hover:bg-[#0052a3] transition whitespace-nowrap"
            >
              <CreditCard size={14} />
              <span>Mở bàn & Thanh toán</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenTable(latest)}
            className="flex items-center justify-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-100 transition whitespace-nowrap"
          >
            <Table2 size={14} />
            <span>Mở bàn</span>
          </button>
          <button
            type="button"
            onClick={() => onAcknowledge(latest.id)}
            className="flex items-center justify-center gap-1 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-black text-white hover:bg-emerald-700 transition whitespace-nowrap"
          >
            <Check size={14} />
            <span>Đã tiếp nhận</span>
          </button>
        </div>

        {requests.length > 1 && (
          <button
            type="button"
            onClick={onAcknowledgeAll}
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-100 transition"
          >
            Xác nhận tất cả ({requests.length}) & tắt chuông
          </button>
        )}
      </div>
    </div>
  );
}
