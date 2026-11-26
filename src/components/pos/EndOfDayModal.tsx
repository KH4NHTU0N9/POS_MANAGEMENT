"use client";

import { useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  BarChart3,
  Package,
  ReceiptText,
  RefreshCw,
  Table2,
  Wallet,
  X,
} from "lucide-react";
import { formatVnd, getVnDateKey } from "@/lib/format";
import { extractApiError, formatQty } from "./types";

type EndOfDayTab = "SALES" | "CASHFLOW" | "PRODUCTS" | "CHANNELS";

type EndOfDayReport = {
  date: string;
  branchId: string;
  branchName: string;
  sales: {
    revenue: number;
    orders: number;
    paidOrders: number;
    cancelledOrders: number;
    refunds: number;
    avgTicketSize: number;
    totalDiscount: number;
    pointsDiscount: number;
    taxTotal: number;
  };
  cashflow: {
    totalIncome: number;
    totalExpense: number;
    netCashflow: number;
    byCategory: Array<{
      type: string;
      category: string;
      count: number;
      amount: number;
    }>;
  };
  products: {
    totalQtySold: number;
    totalRevenue: number;
    items: Array<{
      productId: string;
      name: string;
      unit: string;
      qty: number;
      revenue: number;
    }>;
  };
  channelsAndTables: {
    channels: Array<{
      channel: string;
      orders: number;
      revenue: number;
    }>;
    topTables: Array<{
      tableName: string;
      orders: number;
      revenue: number;
    }>;
  };
  paymentMethodMix: Array<{
    method: string;
    count: number;
    amount: number;
  }>;
};

type EndOfDayModalProps = {
  open: boolean;
  branchId: string;
  onClose: () => void;
};

function formatPaymentMethodLabel(method: string): string {
  switch (method.toUpperCase()) {
    case "CASH":
      return "Tiền mặt";
    case "VIETQR":
      return "VietQR";
    case "TRANSFER":
      return "Chuyển khoản";
    case "CARD":
    case "APPLE_PAY":
      return "Thẻ / Apple Pay";
    case "MOMO":
      return "Ví MoMo";
    case "VNPAY":
      return "VNPay";
    case "DEBT":
      return "Công nợ";
    default:
      return method || "Khác";
  }
}

function formatChannelLabel(channel: string): string {
  switch (channel.toUpperCase()) {
    case "DINE_IN":
      return "Tại bàn (Dine-in)";
    case "TAKE_AWAY":
      return "Mang đi (Take-away)";
    case "DELIVERY":
      return "Giao hàng (Delivery)";
    default:
      return channel;
  }
}

export function EndOfDayModal({ open, branchId, onClose }: EndOfDayModalProps) {
  const [date, setDate] = useState<string>(() => getVnDateKey());
  const [tab, setTab] = useState<EndOfDayTab>("SALES");
  const [report, setReport] = useState<EndOfDayReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ date });
        if (branchId) params.set("branchId", branchId);
        const res = await fetch(`/api/pos/reports/end-of-day?${params.toString()}`, {
          credentials: "include",
        });
        const body = (await res.json().catch(() => ({}))) as Partial<EndOfDayReport> & {
          error?: string;
        };
        if (!alive) return;
        if (!res.ok || !body.sales) {
          setError(extractApiError(body, `Không thể tải báo cáo cuối ngày (${res.status}).`));
          setReport(null);
          return;
        }
        setReport(body as EndOfDayReport);
      } catch {
        if (alive) {
          setError("Không thể kết nối máy chủ khi tải báo cáo cuối ngày.");
          setReport(null);
        }
      } finally {
        if (alive) setLoading(false);
      }
    }
    void load();
    return () => {
      alive = false;
    };
  }, [branchId, date, open, refreshTick]);

  if (!open) return null;

  const tabs: Array<{ key: EndOfDayTab; label: string; icon: React.ReactNode }> = [
    { key: "SALES", label: "Bán hàng", icon: <ReceiptText size={14} /> },
    { key: "CASHFLOW", label: "Thu chi", icon: <Wallet size={14} /> },
    { key: "PRODUCTS", label: "Hàng hóa", icon: <Package size={14} /> },
    { key: "CHANNELS", label: "Kênh & Bàn", icon: <Table2 size={14} /> },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="eod-modal-title"
      className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/55 p-3 sm:p-5 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0066cc] text-white">
              <BarChart3 size={18} />
            </span>
            <div className="min-w-0">
              <h2 id="eod-modal-title" className="text-base font-black text-slate-900 truncate">
                Báo cáo Cuối ngày (POS)
              </h2>
              <p className="text-[11px] font-semibold text-slate-500 truncate">
                {report?.branchName ? `${report.branchName} · ` : ""}Ngày {date}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <input
              type="date"
              aria-label="Chọn ngày báo cáo"
              value={date}
              onChange={(e) => setDate(e.target.value || getVnDateKey())}
              className="h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-900"
            />
            <button
              type="button"
              onClick={() => setRefreshTick((n) => n + 1)}
              disabled={loading}
              aria-label="Tải lại báo cáo"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
            >
              <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng báo cáo cuối ngày"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* 4 KiotViet-Style Tabs */}
        <div className="shrink-0 grid grid-cols-4 gap-1 border-b border-slate-200 bg-slate-100 p-1.5">
          {tabs.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-bold transition ${
                tab === item.key
                  ? "bg-[#0066cc] text-white shadow-xs"
                  : "bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {loading && !report ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 animate-pulse">
              {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
                <div key={i} className="h-20 rounded-xl bg-slate-100" />
              ))}
            </div>
          ) : error ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs font-bold text-rose-700"
            >
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          ) : !report ? null : tab === "SALES" ? (
            <div className="space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3.5">
                  <div className="text-[11px] font-bold text-slate-600">Doanh thu thuần</div>
                  <div className="mt-1 text-lg font-black text-[#0066cc] tabular-nums">
                    {formatVnd(report.sales.revenue)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-bold text-slate-600">Đơn đã thanh toán</div>
                  <div className="mt-1 text-lg font-black text-emerald-700 tabular-nums">
                    {report.sales.paidOrders}
                    <span className="ml-1 text-xs font-bold text-slate-400">
                      / {report.sales.orders}
                    </span>
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-bold text-slate-600">Trung bình / đơn</div>
                  <div className="mt-1 text-lg font-black text-slate-900 tabular-nums">
                    {formatVnd(report.sales.avgTicketSize)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-bold text-slate-600">Đơn hủy</div>
                  <div className="mt-1 text-lg font-black text-rose-600 tabular-nums">
                    {report.sales.cancelledOrders}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-bold text-slate-500">Giảm giá & KM</div>
                  <div className="mt-0.5 text-sm font-black text-slate-900 tabular-nums">
                    {formatVnd(report.sales.totalDiscount)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-bold text-slate-500">Đổi điểm tích lũy</div>
                  <div className="mt-0.5 text-sm font-black text-indigo-700 tabular-nums">
                    {formatVnd(report.sales.pointsDiscount)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-bold text-slate-500">Thuế VAT</div>
                  <div className="mt-0.5 text-sm font-black text-slate-900 tabular-nums">
                    {formatVnd(report.sales.taxTotal)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-bold text-slate-500">Hoàn trả đơn hàng</div>
                  <div className="mt-0.5 text-sm font-black text-rose-700 tabular-nums">
                    {formatVnd(report.sales.refunds)}
                  </div>
                </div>
              </div>

              {/* Payment Method Breakdown */}
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="border-b border-slate-100 bg-slate-50 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-slate-700">
                  Cơ cấu phương thức thanh toán
                </div>
                {report.paymentMethodMix.length === 0 ? (
                  <div className="py-8 text-center text-xs font-semibold text-slate-500">
                    Chưa phát sinh giao dịch thanh toán trong ngày {report.date}.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-100 text-[11px] font-bold text-slate-500">
                      <tr>
                        <th className="px-4 py-2.5">Phương thức</th>
                        <th className="px-4 py-2.5 text-right">Số giao dịch</th>
                        <th className="px-4 py-2.5 text-right">Tổng tiền</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {report.paymentMethodMix.map((row) => (
                        <tr key={row.method} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5 font-bold text-slate-900">
                            {formatPaymentMethodLabel(row.method)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-600">
                            {row.count}
                          </td>
                          <td className="px-4 py-2.5 text-right font-black tabular-nums text-[#0066cc]">
                            {formatVnd(row.amount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          ) : tab === "CASHFLOW" ? (
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-800">
                    <ArrowDownLeft size={15} />
                    <span>Tổng thu</span>
                  </div>
                  <div className="mt-1 text-xl font-black text-emerald-700 tabular-nums">
                    {formatVnd(report.cashflow.totalIncome)}
                  </div>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-4">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-rose-800">
                    <ArrowUpRight size={15} />
                    <span>Tổng chi</span>
                  </div>
                  <div className="mt-1 text-xl font-black text-rose-700 tabular-nums">
                    {formatVnd(report.cashflow.totalExpense)}
                  </div>
                </div>
                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4">
                  <div className="text-xs font-bold text-slate-700">Dòng tiền ròng (Thu - Chi)</div>
                  <div
                    className={`mt-1 text-xl font-black tabular-nums ${
                      report.cashflow.netCashflow >= 0 ? "text-[#0066cc]" : "text-rose-700"
                    }`}
                  >
                    {formatVnd(report.cashflow.netCashflow)}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="border-b border-slate-100 bg-slate-50 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-slate-700">
                  Chi tiết sổ quỹ theo hạng mục
                </div>
                {report.cashflow.byCategory.length === 0 ? (
                  <div className="py-8 text-center text-xs font-semibold text-slate-500">
                    Chưa có phiếu thu / chi trong ngày {report.date}.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-100 text-[11px] font-bold text-slate-500">
                      <tr>
                        <th className="px-4 py-2.5">Loại</th>
                        <th className="px-4 py-2.5">Hạng mục</th>
                        <th className="px-4 py-2.5 text-right">Số phiếu</th>
                        <th className="px-4 py-2.5 text-right">Số tiền</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {report.cashflow.byCategory.map((entry, idx) => {
                        const isIncome = entry.type === "INCOME";
                        return (
                          <tr key={`${entry.type}-${entry.category}-${idx}`} className="hover:bg-slate-50">
                            <td className="px-4 py-2.5">
                              <span
                                className={`rounded-md px-2 py-0.5 text-[10px] font-black ${
                                  isIncome
                                    ? "bg-emerald-100 text-emerald-800"
                                    : "bg-rose-100 text-rose-700"
                                }`}
                              >
                                {isIncome ? "THU" : "CHI"}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 font-bold text-slate-900">
                              {entry.category}
                            </td>
                            <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-600">
                              {entry.count}
                            </td>
                            <td
                              className={`px-4 py-2.5 text-right font-black tabular-nums ${
                                isIncome ? "text-emerald-700" : "text-rose-700"
                              }`}
                            >
                              {isIncome ? "+" : "-"}
                              {formatVnd(entry.amount)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          ) : tab === "PRODUCTS" ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="text-[11px] font-bold text-slate-600">Tổng số lượng bán</div>
                  <div className="mt-1 text-xl font-black text-slate-900 tabular-nums">
                    {formatQty(report.products.totalQtySold)}
                  </div>
                </div>
                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3.5">
                  <div className="text-[11px] font-bold text-slate-600">Tổng doanh thu hàng hóa</div>
                  <div className="mt-1 text-xl font-black text-[#0066cc] tabular-nums">
                    {formatVnd(report.products.totalRevenue)}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="border-b border-slate-100 bg-slate-50 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-slate-700">
                  Top món bán chạy trong ngày
                </div>
                {report.products.items.length === 0 ? (
                  <div className="py-8 text-center text-xs font-semibold text-slate-500">
                    Chưa có món ăn nào được bán trong ngày {report.date}.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-100 text-[11px] font-bold text-slate-500">
                      <tr>
                        <th className="px-4 py-2.5">#</th>
                        <th className="px-4 py-2.5">Món ăn / Hàng hóa</th>
                        <th className="px-4 py-2.5 text-center">ĐVT</th>
                        <th className="px-4 py-2.5 text-right">SL bán</th>
                        <th className="px-4 py-2.5 text-right">Doanh thu</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {report.products.items.map((item, idx) => (
                        <tr key={item.productId} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5 font-bold text-slate-400">{idx + 1}</td>
                          <td className="px-4 py-2.5 font-bold text-slate-900">{item.name}</td>
                          <td className="px-4 py-2.5 text-center font-semibold text-slate-600">
                            {item.unit}
                          </td>
                          <td className="px-4 py-2.5 text-right font-black tabular-nums text-slate-900">
                            {formatQty(item.qty)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-black tabular-nums text-[#0066cc]">
                            {formatVnd(item.revenue)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Sales Channels */}
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="border-b border-slate-100 bg-slate-50 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-slate-700">
                  Doanh thu theo kênh bán hàng
                </div>
                {report.channelsAndTables.channels.length === 0 ? (
                  <div className="py-8 text-center text-xs font-semibold text-slate-500">
                    Chưa có dữ liệu kênh bán hàng.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {report.channelsAndTables.channels.map((ch) => (
                      <div
                        key={ch.channel}
                        className="flex items-center justify-between px-4 py-3 text-xs"
                      >
                        <div>
                          <div className="font-bold text-slate-900">
                            {formatChannelLabel(ch.channel)}
                          </div>
                          <div className="text-[11px] font-semibold text-slate-500">
                            {ch.orders} đơn hàng
                          </div>
                        </div>
                        <div className="text-sm font-black tabular-nums text-[#0066cc]">
                          {formatVnd(ch.revenue)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Top Tables */}
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="border-b border-slate-100 bg-slate-50 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-slate-700">
                  Top bàn doanh thu cao nhất
                </div>
                {report.channelsAndTables.topTables.length === 0 ? (
                  <div className="py-8 text-center text-xs font-semibold text-slate-500">
                    Chưa có đơn tại bàn trong ngày {report.date}.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-100 text-[11px] font-bold text-slate-500">
                      <tr>
                        <th className="px-4 py-2.5">Bàn</th>
                        <th className="px-4 py-2.5 text-right">Số đơn</th>
                        <th className="px-4 py-2.5 text-right">Doanh thu</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {report.channelsAndTables.topTables.map((tb) => (
                        <tr key={tb.tableName} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5 font-bold text-slate-900">{tb.tableName}</td>
                          <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-600">
                            {tb.orders}
                          </td>
                          <td className="px-4 py-2.5 text-right font-black tabular-nums text-[#0066cc]">
                            {formatVnd(tb.revenue)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="shrink-0 flex justify-end border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-300 bg-white px-5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
          >
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
}
