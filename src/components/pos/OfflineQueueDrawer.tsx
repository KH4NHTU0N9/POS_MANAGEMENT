"use client";

import { CloudOff, RefreshCw, Trash2, Wifi, X } from "lucide-react";
import { formatVnd } from "@/lib/format";
import type { OfflineQueuedOrder } from "./types";

type OfflineQueueDrawerProps = {
  open: boolean;
  syncMode: "online" | "offline";
  queue: OfflineQueuedOrder[];
  syncing: boolean;
  onClose: () => void;
  onToggleSyncMode: () => void;
  onRetrySingle: (queuedId: string) => void;
  onRetryAll: () => void;
  onDeleteItem: (queuedId: string) => void;
};

export function OfflineQueueDrawer({
  open,
  syncMode,
  queue,
  syncing,
  onClose,
  onToggleSyncMode,
  onRetrySingle,
  onRetryAll,
  onDeleteItem,
}: OfflineQueueDrawerProps) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="offline-drawer-title"
      className="fixed inset-0 z-[105] flex justify-end bg-slate-900/55 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div
              className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                syncMode === "online"
                  ? "bg-emerald-100 text-emerald-700"
                  : "bg-amber-400 text-slate-950"
              }`}
            >
              {syncMode === "online" ? <Wifi size={18} /> : <CloudOff size={18} />}
            </div>
            <div>
              <h2 id="offline-drawer-title" className="text-base font-black text-slate-900">
                Hàng đợi Offline ({queue.length})
              </h2>
              <p className="text-xs font-semibold text-slate-600">
                Trạng thái: {syncMode === "online" ? "Đang trực tuyến (Online)" : "Ngoại tuyến (Offline)"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Mode switch */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800">Chế độ kết nối POS</span>
              <button
                type="button"
                onClick={onToggleSyncMode}
                className={`rounded-lg px-3 py-1.5 text-xs font-black transition ${
                  syncMode === "online"
                    ? "bg-amber-400 text-slate-950 hover:bg-amber-500"
                    : "bg-emerald-600 text-white hover:bg-emerald-700"
                }`}
              >
                {syncMode === "online" ? "Chuyển sang Offline" : "Kết nối lại Online"}
              </button>
            </div>
            <p className="text-[11px] font-medium text-slate-600">
              Hệ thống chỉ lưu hàng đợi khi mất mạng hoặc lỗi máy chủ 5xx (kèm đầy đủ mã khuyến
              mại, chiết khấu &amp; phụ thu). Các lỗi 4xx (hết món, sai dữ liệu, chưa đăng nhập) sẽ
              báo trực tiếp và không lưu hàng đợi.
            </p>
          </div>

          {queue.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-xs font-semibold text-slate-400">
              Hàng đợi Offline đang trống. Mọi đơn hàng đều đã đồng bộ.
            </div>
          ) : (
            <div className="space-y-2.5">
              {queue.map((entry) => {
                const itemCount = entry.payload.items.reduce((s, i) => s + i.quantity, 0);
                return (
                  <div
                    key={entry.queuedId}
                    className="rounded-xl border border-amber-200 bg-white p-3.5 shadow-2xs space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-black text-slate-900">
                          {entry.label} · {itemCount} món
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500">
                          Lưu lúc{" "}
                          {new Date(entry.queuedAt).toLocaleTimeString("vi-VN", {
                            hour: "2-digit",
                            minute: "2-digit",
                            second: "2-digit",
                          })}
                        </div>
                      </div>
                      <span className="rounded bg-amber-100 px-2 py-0.5 text-[10px] font-black text-amber-900">
                        {entry.targetOrderId ? "Thêm món" : "Đơn mới"}
                      </span>
                    </div>

                    {/* Preserved discount / surcharge / promoCode badges */}
                    <div className="flex flex-wrap gap-1 text-[10px] font-bold">
                      {entry.payload.promoCode && (
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-emerald-800">
                          Voucher: {entry.payload.promoCode}
                        </span>
                      )}
                      {entry.payload.orderDiscount &&
                        entry.payload.orderDiscount.type !== "NONE" &&
                        entry.payload.orderDiscount.value > 0 && (
                          <span className="rounded bg-rose-100 px-1.5 py-0.5 text-rose-800">
                            Giảm:{" "}
                            {entry.payload.orderDiscount.type === "PERCENT"
                              ? `${entry.payload.orderDiscount.value}%`
                              : formatVnd(entry.payload.orderDiscount.value)}
                          </span>
                        )}
                      {entry.payload.surcharge && entry.payload.surcharge > 0 ? (
                        <span className="rounded bg-blue-100 px-1.5 py-0.5 text-blue-800">
                          Phụ thu: {formatVnd(entry.payload.surcharge)}
                        </span>
                      ) : null}
                    </div>

                    {entry.lastError && (
                      <div className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700">
                        Lỗi gần nhất: {entry.lastError}
                      </div>
                    )}

                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        disabled={syncing || syncMode === "offline"}
                        onClick={() => onRetrySingle(entry.queuedId)}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-[#0066cc] py-1.5 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-45"
                      >
                        <RefreshCw size={12} className={syncing ? "animate-spin" : ""} />
                        <span>Thử đồng bộ lại</span>
                      </button>
                      <button
                        type="button"
                        disabled={syncing}
                        onClick={() => onDeleteItem(entry.queuedId)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100"
                      >
                        <Trash2 size={12} />
                        <span>Xóa</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        {queue.length > 0 && (
          <div className="border-t border-slate-200 bg-slate-50 p-4">
            <button
              type="button"
              disabled={syncing || syncMode === "offline"}
              onClick={onRetryAll}
              className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 text-xs font-black text-white hover:bg-emerald-700 disabled:opacity-45 transition"
            >
              <RefreshCw size={14} className={syncing ? "animate-spin" : ""} />
              <span>{syncing ? "Đang đồng bộ..." : `Đồng bộ tất cả (${queue.length} đơn)`}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
