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
