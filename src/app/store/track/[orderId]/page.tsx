"use client";

import { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, Clock3, RefreshCw, Store, UtensilsCrossed } from "lucide-react";
import { formatVnd } from "@/lib/format";

type TrackOrderDto = {
  id: string;
  orderCode: string;
  branchName: string;
  branchSlug: string;
  branchAddress: string;
  channel: string;
  status: string;
  paymentStatus: string;
  paymentMethod: string | null;
  totalAmount: number;
  deliveryFee: number;
  customerName: string;
  maskedPhone: string;
  qrApprovedAt: string | null;
  createdAt: string;
  updatedAt: string;
  items: Array<{
    id: string;
    name: string;
    variantName: string | null;
    quantity: number;
    unitPrice: number;
    status: string;
    modifiers: string[];
  }>;
};

const STEPS = [
  { key: "PENDING", label: "Đã tiếp nhận" },
  { key: "PREPARING", label: "Đang chế biến" },
  { key: "SERVED", label: "Sẵn sàng lấy / giao" },
  { key: "COMPLETED", label: "Hoàn thành" },
] as const;

export default function StoreTrackOrderPage({
  params,
}: {
  params: Promise<{ orderId: string }>;
}) {
  const { orderId } = use(params);
  const [order, setOrder] = useState<TrackOrderDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadOrder = useCallback(async () => {
    try {
      const res = await fetch(`/api/store/track/${encodeURIComponent(orderId)}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Không tìm thấy đơn hàng");
      }
      const data = (await res.json()) as { order: TrackOrderDto };
      setOrder(data.order);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi tải trạng thái đơn");
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadOrder();
    });
    const timer = setInterval(() => void loadOrder(), 8000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [loadOrder]);

  const currentIdx = order
    ? Math.max(
        0,
        STEPS.findIndex((s) => s.key === order.status),
      )
    : 0;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-[#0066cc] text-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
          <Link href="/store" className="inline-flex items-center gap-2 text-xs font-bold">
            <ArrowLeft size={16} /> Quay lại cửa hàng
          </Link>
          <button
            type="button"
            onClick={() => void loadOrder()}
            className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-3 py-1.5 text-xs font-bold"
          >
            <RefreshCw size={13} /> Cập nhật
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-8">
        {loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            Đang tải trạng thái đơn hàng...
          </div>
        ) : error || !order ? (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center text-sm font-semibold text-rose-700">
            {error || "Không tìm thấy đơn hàng"}
          </div>
        ) : (
          <div className="space-y-5">
            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="text-xs font-bold text-[#0066cc]">{order.branchName}</div>
                  <h1 className="mt-1 text-2xl font-black text-slate-900">
                    Đơn hàng {order.orderCode}
                  </h1>
                  <p className="mt-1 text-xs text-slate-500">
                    {order.customerName} · {order.maskedPhone} ·{" "}
                    {order.channel === "DELIVERY" ? "Giao tận nơi" : "Tự đến lấy"}
                  </p>
                </div>
                <div className="text-right">
                  <span
                    className={`inline-flex rounded-full px-3 py-1 text-xs font-bold ${
                      order.status === "CANCELLED"
                        ? "bg-rose-100 text-rose-700"
                        : order.paymentStatus === "PAID"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {order.paymentStatus === "PAID" ? "Đã thanh toán" : "Chưa thanh toán"}
                  </span>
                  <div className="mt-1.5 text-lg font-black text-slate-900">
                    {formatVnd(order.totalAmount)}
                  </div>
                </div>
              </div>

              {order.status !== "CANCELLED" ? (
                <div className="mt-6 grid grid-cols-4 gap-2">
                  {STEPS.map((step, idx) => {
                    const active = idx <= currentIdx;
                    return (
                      <div key={step.key} className="text-center">
                        <div
                          className={`mx-auto flex h-8 w-8 items-center justify-center rounded-full ${
                            active
                              ? "bg-[#0066cc] text-white"
                              : "bg-slate-100 text-slate-400"
                          }`}
                        >
                          {idx < currentIdx ? (
                            <CheckCircle2 size={16} />
                          ) : idx === currentIdx ? (
                            <Clock3 size={16} />
                          ) : (
                            <UtensilsCrossed size={14} />
                          )}
                        </div>
                        <div
                          className={`mt-1.5 text-[11px] font-bold ${
                            active ? "text-slate-900" : "text-slate-400"
                          }`}
                        >
                          {step.label}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="mt-4 rounded-xl bg-rose-50 p-3 text-xs font-bold text-rose-700">
                  Đơn hàng này đã bị hủy.
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-black text-slate-900">
                <Store size={16} className="text-[#0066cc]" /> Chi tiết món đã đặt
              </h2>
              <div className="divide-y divide-slate-100 text-xs">
                {order.items.map((item) => (
                  <div key={item.id} className="flex items-center justify-between py-2.5">
                    <div>
                      <div className="font-bold text-slate-900">
                        {item.quantity}× {item.name}
                        {item.variantName ? ` (${item.variantName})` : ""}
                      </div>
                      {item.modifiers.length > 0 && (
                        <div className="text-[11px] text-slate-500">
                          + {item.modifiers.join(", ")}
                        </div>
                      )}
                    </div>
                    <div className="font-bold text-slate-800">
                      {formatVnd(item.unitPrice * item.quantity)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
