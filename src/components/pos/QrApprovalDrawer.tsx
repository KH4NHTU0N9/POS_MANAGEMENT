"use client";

import { useState } from "react";
import { BellRing, Check, CreditCard, QrCode, Utensils, Wallet, X } from "lucide-react";
import { formatVnd } from "@/lib/format";
import {
  extractApiError,
  getOrderLocationLabel,
  type PosOrder,
  type QrServiceRequestAlert,
} from "./types";

type QrApprovalDrawerProps = {
  open: boolean;
  pendingQrOrders: PosOrder[];
  serviceRequests: QrServiceRequestAlert[];
  onClose: () => void;
  onApprovedOrRejected: (message: string) => Promise<void>;
  onJumpToTable: (tableId: string) => void;
  onDismissServiceRequest: (id: string) => void;
};

function getServiceRequestLabel(type: QrServiceRequestAlert["type"]): {
  label: string;
  icon: React.ReactNode;
  badgeClass: string;
} {
  switch (type) {
    case "CALL_WAITER":
      return {
        label: "Gọi nhân viên",
        icon: <BellRing size={13} />,
        badgeClass: "bg-amber-100 text-amber-900",
      };
    case "REQUEST_BILL_CASH":
      return {
        label: "Yêu cầu tính tiền (Tiền mặt)",
        icon: <Wallet size={13} />,
        badgeClass: "bg-emerald-100 text-emerald-900",
      };
    case "REQUEST_BILL_CARD":
      return {
        label: "Yêu cầu tính tiền (Thẻ)",
        icon: <CreditCard size={13} />,
        badgeClass: "bg-blue-100 text-blue-900",
      };
    case "REQUEST_BILL_VIETQR":
      return {
        label: "Yêu cầu tính tiền (VietQR)",
        icon: <QrCode size={13} />,
        badgeClass: "bg-indigo-100 text-indigo-900",
      };
  }
}

export function QrApprovalDrawer({
  open,
  pendingQrOrders,
  serviceRequests,
  onClose,
  onApprovedOrRejected,
  onJumpToTable,
  onDismissServiceRequest,
}: QrApprovalDrawerProps) {
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  async function handleDecision(orderId: string, action: "APPROVE" | "REJECT") {
    setError(null);
    setBusyOrderId(orderId);
    try {
      const reason = rejectReasons[orderId]?.trim();
      const res = await fetch(
        `/api/pos/orders/${encodeURIComponent(orderId)}/approve-qr`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            action,
            ...(action === "REJECT" && reason ? { reason } : {}),
          }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(extractApiError(body, `Xử lý đơn QR thất bại (${res.status}).`));
        return;
      }

      await onApprovedOrRejected(
        action === "APPROVE"
          ? `Đã duyệt và báo bếp đơn QR #${orderId.slice(0, 8).toUpperCase()}!`
          : `Đã từ chối đơn QR #${orderId.slice(0, 8).toUpperCase()}.`,
      );
    } catch {
      setError("Không thể kết nối máy chủ để xử lý đơn QR.");
    } finally {
      setBusyOrderId(null);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-drawer-title"
      className="fixed inset-0 z-[105] flex justify-end bg-slate-900/55 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div>
            <h2 id="qr-drawer-title" className="text-base font-black text-slate-900">
              Đơn QR chờ duyệt &amp; Gọi phục vụ
            </h2>
            <p className="text-xs font-semibold text-slate-600">
              {pendingQrOrders.length} đơn QR · {serviceRequests.length} yêu cầu từ bàn
            </p>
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
        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700"
            >
              {error}
            </div>
          )}

          {/* Live Service Requests (Waiter Call / Bill Request) */}
          <section className="space-y-2.5">
            <div className="text-xs font-black uppercase tracking-wider text-slate-600">
              Yêu cầu tại bàn ({serviceRequests.length})
            </div>

            {serviceRequests.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 py-5 text-center text-xs font-semibold text-slate-400">
                Chưa có yêu cầu gọi phục vụ hoặc tính tiền nào.
              </div>
            ) : (
              serviceRequests.map((req) => {
                const meta = getServiceRequestLabel(req.type);
                return (
                  <div
                    key={req.id}
                    className="rounded-xl border border-amber-300 bg-amber-50/60 p-3 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-black text-slate-900">
                          {req.tableName}
                          {req.group ? (
                            <span className="ml-1.5 text-xs font-semibold text-slate-500">
                              ({req.group})
                            </span>
                          ) : null}
                        </div>
                        <span
                          className={`mt-1 inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-bold ${meta.badgeClass}`}
                        >
                          {meta.icon}
                          {meta.label}
                        </span>
                      </div>
                      <span className="text-[11px] font-semibold text-slate-500">
                        {new Date(req.createdAt).toLocaleTimeString("vi-VN", {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>

                    {req.note && (
                      <div className="rounded-lg bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700">
                        Ghi chú khách: &ldquo;{req.note}&rdquo;
                      </div>
                    )}

                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          onJumpToTable(req.tableId);
                          onClose();
                        }}
                        className="flex-1 rounded-lg bg-[#0066cc] py-1.5 text-xs font-bold text-white hover:bg-[#0052a3]"
                      >
                        Mở bàn này
                      </button>
                      <button
                        type="button"
                        onClick={() => onDismissServiceRequest(req.id)}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                      >
                        Đã xử lý
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </section>

          {/* Pending QR Orders */}
          <section className="space-y-2.5">
            <div className="text-xs font-black uppercase tracking-wider text-slate-600">
              Đơn khách đặt qua QR chờ duyệt ({pendingQrOrders.length})
            </div>

            {pendingQrOrders.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 py-5 text-center text-xs font-semibold text-slate-400">
                Tất cả đơn QR đã được xác nhận.
              </div>
            ) : (
              pendingQrOrders.map((order) => {
                const busy = busyOrderId === order.id;
                return (
                  <div
                    key={order.id}
                    className="rounded-xl border border-blue-200 bg-white p-3.5 shadow-xs space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5 text-sm font-black text-slate-900">
                          <Utensils size={14} className="text-[#0066cc]" />
                          <span>{getOrderLocationLabel(order)}</span>
                          <span className="text-xs font-bold text-slate-500">
                            #{order.id.slice(0, 8).toUpperCase()}
                          </span>
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500">
                          Gửi lúc{" "}
                          {new Date(order.createdAt).toLocaleTimeString("vi-VN", {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </div>
                      </div>
                      <span className="text-sm font-black text-[#0066cc]">
                        {formatVnd(order.totalAmount)}
                      </span>
                    </div>

                    <div className="space-y-1 rounded-lg bg-slate-50 p-2.5 text-xs">
                      {(order.items ?? [])
                        .filter((i) => i.status !== "CANCELLED")
                        .map((item) => (
                          <div key={item.id} className="flex justify-between gap-2">
                            <span className="font-semibold text-slate-800">
                              {item.quantity} × {item.variant?.product?.name}
                              {item.variant?.name ? ` (${item.variant.name})` : ""}
                            </span>
                            {item.note && (
                              <span className="truncate text-[11px] text-amber-700">
                                {item.note}
                              </span>
                            )}
                          </div>
                        ))}
                    </div>

                    <input
                      value={rejectReasons[order.id] ?? ""}
                      onChange={(e) =>
                        setRejectReasons((prev) => ({ ...prev, [order.id]: e.target.value }))
                      }
                      placeholder="Lý do nếu từ chối (không bắt buộc)"
                      className="h-8 w-full rounded-lg border border-slate-200 px-2.5 text-xs"
                    />

                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDecision(order.id, "REJECT")}
                        className="rounded-xl border border-rose-200 bg-rose-50 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                      >
                        Từ chối
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDecision(order.id, "APPROVE")}
                        className="inline-flex items-center justify-center gap-1 rounded-xl bg-emerald-600 py-2 text-xs font-black text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <Check size={14} />
                        <span>{busy ? "Đang xử lý..." : "Duyệt & Báo bếp"}</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
