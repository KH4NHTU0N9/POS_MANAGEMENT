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
