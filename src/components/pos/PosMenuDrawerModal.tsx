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

