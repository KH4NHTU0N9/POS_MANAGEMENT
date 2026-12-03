"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  KeyRound,
  Loader2,
  ReceiptText,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Tag,
  UtensilsCrossed,
  Wallet,
  X,
} from "lucide-react";
import { formatVnd } from "@/lib/format";
import type { PosOrder, PosProduct, PosShift } from "./types";

export type PosDrawerModalKind =
  | null
  | "receipt_voucher"
  | "return_invoice"
  | "price_book"
  | "available_dishes"
  | "general_settings"
  | "change_password";

export type PosGeneralPrefs = {
  autoOpenMenuOnTable: boolean;
  menuViewMode: "grid" | "list";
  menuFontSize: "sm" | "md" | "lg";
  hideMenuSearch: boolean;
  compactCartRows: boolean;
};

export const DEFAULT_POS_PREFS: PosGeneralPrefs = {
  autoOpenMenuOnTable: true,
  menuViewMode: "grid",
  menuFontSize: "md",
  hideMenuSearch: false,
  compactCartRows: false,
};

type PosMenuDrawerModalProps = {
  modal: PosDrawerModalKind;
  branchId: string;
  activeShift: PosShift | null;
  orders: PosOrder[];
  products: PosProduct[];
  prefs: PosGeneralPrefs;
  onUpdatePrefs: (next: PosGeneralPrefs) => void;
  onClose: () => void;
  onSuccessToast: (msg: string) => void;
  onErrorToast: (msg: string) => void;
  onRefreshPos: () => Promise<void>;
};

export function PosMenuDrawerModal({
  modal,
  branchId,
  activeShift,
  orders,
  products,
  prefs,
  onUpdatePrefs,
  onClose,
  onSuccessToast,
  onErrorToast,
  onRefreshPos,
}: PosMenuDrawerModalProps) {
  const [receiptAmount, setReceiptAmount] = useState("100000");
  const [receiptType, setReceiptType] = useState<"PAY_IN" | "PAY_OUT">("PAY_IN");
  const [receiptReason, setReceiptReason] = useState("");
  const [submittingReceipt, setSubmittingReceipt] = useState(false);

  const [paidOrders, setPaidOrders] = useState<PosOrder[]>([]);
  const [loadingPaid, setLoadingPaid] = useState(false);
  const [returnSearch, setReturnSearch] = useState("");

  const [dishSearch, setDishSearch] = useState("");

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPwd, setChangingPwd] = useState(false);

  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (modal !== "return_invoice") return;
    let alive = true;
    const timer = window.setTimeout(async () => {
      setLoadingPaid(true);
      try {
        const res = await fetch(
          `/api/orders?branchId=${encodeURIComponent(branchId)}&limit=50`,
          { credentials: "include", cache: "no-store" },
        );
        if (!alive || !res.ok) return;
        const data = (await res.json()) as { orders?: PosOrder[] };
        const paid = (data.orders ?? []).filter(
          (o) => o.paymentStatus === "PAID" || o.status === "COMPLETED",
        );
        setPaidOrders(paid);
      } finally {
        if (alive) setLoadingPaid(false);
      }
    }, 0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [branchId, modal]);

  if (!modal) return null;

  async function handleSubmitReceipt(e: React.FormEvent) {
    e.preventDefault();
    setLocalError(null);
    const amount = Number(receiptAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setLocalError("Số tiền thu/chi phải lớn hơn 0.");
      return;
    }
    if (!activeShift) {
      setLocalError("Vui lòng mở ca thu ngân (F7) trước khi lập phiếu thu/chi két tiền.");
      return;
    }
    setSubmittingReceipt(true);
    try {
      const res = await fetch("/api/pos/shifts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "DRAWER_EVENT",
          type: receiptType,
          shiftId: activeShift.id,
          amount: Math.round(amount),
          reason: receiptReason.trim() || (receiptType === "PAY_IN" ? "Thu tiền két POS" : "Chi tiền mặt quầy"),
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Không thể lập phiếu (${res.status})`);
      }
      onSuccessToast(
        `Đã lập phiếu ${receiptType === "PAY_IN" ? "thu" : "chi"} ${formatVnd(amount)} vào két ca.`,
      );
      await onRefreshPos();
      onClose();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Lỗi lập phiếu thu/chi.");
    } finally {
      setSubmittingReceipt(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setLocalError(null);
    if (newPassword.length < 6) {
      setLocalError("Mật khẩu mới cần tối thiểu 6 ký tự.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setLocalError("Xác nhận mật khẩu không khớp.");
      return;
    }
    setChangingPwd(true);
    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "change_password",
          currentPassword,
          newPassword,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Không thể đổi mật khẩu.");
      }
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      onSuccessToast("Đã đổi mật khẩu tài khoản thành công.");
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Lỗi đổi mật khẩu.";
      setLocalError(msg);
      onErrorToast(msg);
    } finally {
      setChangingPwd(false);
    }
  }

  const activeOrderItems = orders
    .filter((o) => o.status !== "CANCELLED" && o.status !== "COMPLETED")
    .flatMap((o) =>
      (o.items ?? [])
        .filter((it) => it.status !== "CANCELLED")
        .map((it) => ({
          id: it.id,
          tableName: o.table?.name || (o.channel === "DELIVERY" ? "Giao hàng" : "Mang đi"),
          name: it.variant?.product?.name || "Món",
          variantName: it.variant?.name,
          qty: it.quantity,
          status: it.status,
        })),
    );

  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 bg-[#0066cc] px-5 py-3.5 text-white">
          <div className="flex items-center gap-2 text-sm font-black">
            {modal === "receipt_voucher" && (
              <>
                <Wallet size={17} /> <span>Lập phiếu thu / chi tại quầy</span>
              </>
            )}
            {modal === "return_invoice" && (
              <>
                <RotateCcw size={17} /> <span>Chọn hóa đơn trả hàng</span>
              </>
            )}
            {modal === "price_book" && (
              <>
                <Tag size={17} /> <span>Thiết lập bảng giá áp dụng</span>
              </>
            )}
            {modal === "available_dishes" && (
              <>
                <UtensilsCrossed size={17} /> <span>Món có sẵn & đang phục vụ</span>
              </>
            )}
            {modal === "general_settings" && (
              <>
                <Settings size={17} /> <span>Cài đặt hiển thị & thao tác POS</span>
              </>
            )}
            {modal === "change_password" && (
              <>
                <KeyRound size={17} /> <span>Đổi mật khẩu tài khoản thu ngân</span>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-white/85 hover:bg-white/15"
            aria-label="Đóng"
          >
            <X size={17} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 text-xs">
          {localError && (
            <div className="mb-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-semibold text-rose-800">
              <AlertCircle size={15} />
              <span>{localError}</span>
            </div>
          )}

          {modal === "receipt_voucher" && (
            <form onSubmit={(e) => void handleSubmitReceipt(e)} className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                {(["PAY_IN", "PAY_OUT"] as const).map((tp) => (
                  <button
                    key={tp}
                    type="button"
                    onClick={() => setReceiptType(tp)}
                    className={`h-9 rounded-lg border font-bold ${
                      receiptType === tp
                        ? tp === "PAY_IN"
                          ? "border-emerald-500 bg-emerald-50 text-emerald-800"
                          : "border-rose-500 bg-rose-50 text-rose-800"
                        : "border-slate-200 bg-white text-slate-700"
                    }`}
                  >
                    {tp === "PAY_IN" ? "Phiếu thu tiền (+)" : "Phiếu chi két (-)"}
                  </button>
                ))}
              </div>
              <div>
                <label className="block font-bold text-slate-700">Số tiền (VNĐ)</label>
                <input
                  type="number"
                  min={1000}
                  step={1000}
                  value={receiptAmount}
                  onChange={(e) => setReceiptAmount(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 font-black text-[#0066cc]"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700">Lý do / Diễn giải</label>
                <input
                  value={receiptReason}
                  onChange={(e) => setReceiptReason(e.target.value)}
                  placeholder="VD: Thu tiền đặt cọc tiệc, Chi mua đá/hành..."
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 font-semibold"
                />
              </div>
              <button
                type="submit"
                disabled={submittingReceipt}
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-[#0066cc] font-bold text-white hover:bg-[#0052a3]"
              >
                {submittingReceipt && <Loader2 size={14} className="animate-spin" />}
                <span>Ghi sổ quỹ ca hiện tại</span>
              </button>
            </form>
          )}

          {modal === "return_invoice" && (
            <div className="space-y-3">
              <input
                type="search"
                value={returnSearch}
                onChange={(e) => setReturnSearch(e.target.value)}
                placeholder="Tìm mã hóa đơn, khách hàng, bàn..."
                className="h-9 w-full rounded-lg border border-slate-300 px-3 font-semibold"
              />
              {loadingPaid ? (
                <div className="py-8 text-center text-slate-500">Đang tải hóa đơn đã thanh toán...</div>
              ) : (
                <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
                  {paidOrders
                    .filter((o) => {
                      const q = returnSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        o.id.toLowerCase().includes(q) ||
                        (o.customer?.name || "").toLowerCase().includes(q) ||
                        (o.table?.name || "").toLowerCase().includes(q)
                      );
                    })
                    .slice(0, 25)
                    .map((ord) => (
                      <div key={ord.id} className="flex items-center justify-between px-3 py-2.5">
                        <div>
                          <div className="flex items-center gap-1.5 font-bold text-slate-900">
                            <ReceiptText size={13} className="text-[#0066cc]" />
                            <span>#{ord.id.slice(0, 8).toUpperCase()}</span>
                            <span className="text-slate-500">· {ord.table?.name || "Mang đi"}</span>
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {ord.customer?.name || "Khách lẻ"} · {formatVnd(ord.totalAmount)}
                          </div>
                        </div>
                        <Link
                          href={`/admin/returns?invoiceCode=${encodeURIComponent(ord.id)}`}
                          className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-[#0066cc] hover:bg-blue-100"
                        >
                          Xử lý trả hàng →
                        </Link>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}

          {modal === "price_book" && (
            <div className="space-y-3">
              <p className="text-slate-600">
                Bảng giá hiện tại đang áp dụng tự động theo chi nhánh, khung giờ Happy Hour và hạng thành viên khách hàng.
              </p>
              <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 font-semibold text-[#0066cc]">
                Bảng giá mặc định chi nhánh (Đang kích hoạt tự động)
              </div>
              <Link
                href="/admin/menu?tab=pricing"
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-[#0066cc] font-bold text-white"
              >
                <SlidersHorizontal size={14} /> Mở cấu hình Bảng giá chi tiết (/admin/menu)
              </Link>
            </div>
          )}

          {modal === "available_dishes" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-700">
                  Tổng {products.length} món thực đơn · {activeOrderItems.length} món đang mở tại bàn
                </span>
              </div>
              <input
                type="search"
                value={dishSearch}
                onChange={(e) => setDishSearch(e.target.value)}
                placeholder="Lọc nhanh tên món kiểm tra tồn / sẵn sàng..."
                className="h-9 w-full rounded-lg border border-slate-300 px-3 font-semibold"
              />
              <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
                {products
                  .filter((p) => !dishSearch.trim() || p.name.toLowerCase().includes(dishSearch.trim().toLowerCase()))
                  .map((p) => {
                    const availCount = (p.variants ?? []).filter((v) => v.isAvailable !== false).length;
                    const totalVar = (p.variants ?? []).length;
                    return (
                      <div key={p.id} className="flex items-center justify-between px-3 py-2">
                        <div>
                          <div className="font-bold text-slate-900">{p.name}</div>
                          <div className="text-[11px] text-slate-500">{p.category}</div>
                        </div>
                        {availCount === 0 ? (
                          <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-700">
                            <Ban size={11} /> Hết món (86)
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                            <CheckCircle2 size={11} /> Sẵn sàng ({availCount}/{totalVar})
                          </span>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          {modal === "general_settings" && (
            <div className="space-y-3">
              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 p-3 font-bold text-slate-800">
                <span>Tự động mở Thực đơn sau khi chạm chọn bàn (Mobile/Tablet)</span>
                <input
                  type="checkbox"
                  checked={prefs.autoOpenMenuOnTable}
                  onChange={(e) =>
                    onUpdatePrefs({ ...prefs, autoOpenMenuOnTable: e.target.checked })
                  }
                  className="h-4 w-4 accent-[#0066cc]"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 p-3 font-bold text-slate-800">
                <span>Thu gọn thanh tìm kiếm thực đơn</span>
                <input
                  type="checkbox"
                  checked={prefs.hideMenuSearch}
                  onChange={(e) => onUpdatePrefs({ ...prefs, hideMenuSearch: e.target.checked })}
                  className="h-4 w-4 accent-[#0066cc]"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 p-3 font-bold text-slate-800">
                <span>Hiển thị dòng món giỏ hàng dạng rút gọn 2 dòng</span>
                <input
                  type="checkbox"
                  checked={prefs.compactCartRows}
                  onChange={(e) => onUpdatePrefs({ ...prefs, compactCartRows: e.target.checked })}
                  className="h-4 w-4 accent-[#0066cc]"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-600">Kiểu hiển thị Thực đơn</label>
                  <select
                    value={prefs.menuViewMode}
                    onChange={(e) =>
                      onUpdatePrefs({ ...prefs, menuViewMode: e.target.value as "grid" | "list" })
                    }
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2 font-bold"
                  >
                    <option value="grid">Lưới thẻ (Grid)</option>
                    <option value="list">Danh sách gọn (List)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-600">Cỡ chữ thực đơn</label>
                  <select
                    value={prefs.menuFontSize}
                    onChange={(e) =>
                      onUpdatePrefs({
                        ...prefs,
                        menuFontSize: e.target.value as "sm" | "md" | "lg",
                      })
                    }
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2 font-bold"
                  >
                    <option value="sm">Nhỏ gọn</option>
                    <option value="md">Tiêu chuẩn</option>
                    <option value="lg">Lớn dễ đọc</option>
                  </select>
                </div>
              </div>
            </div>
          )}

          {modal === "change_password" && (
            <form onSubmit={(e) => void handleChangePassword(e)} className="space-y-3">
              <div>
                <label className="block font-bold text-slate-700">Mật khẩu hiện tại</label>
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700">Mật khẩu mới (≥ 6 ký tự)</label>
                <input
                  type="password"
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700">Nhập lại mật khẩu mới</label>
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3"
                />
              </div>
              <button
                type="submit"
                disabled={changingPwd}
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-[#0066cc] font-bold text-white hover:bg-[#0052a3]"
              >
                {changingPwd && <Loader2 size={14} className="animate-spin" />}
                <span>Cập nhật mật khẩu</span>
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
