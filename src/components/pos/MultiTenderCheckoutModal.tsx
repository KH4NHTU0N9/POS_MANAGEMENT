"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Banknote,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  MonitorSmartphone,
  NotebookPen,
  Plus,
  Printer,
  QrCode,
  ReceiptText,
  Trash2,
  UserRound,
  WalletCards,
  X,
} from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";
import {
  buildDraftDiscountInput,
  createClientUuid,
  extractApiCode,
  extractApiError,
  getOrderLocationLabel,
  parseNonNegativeNumber,
  playPaymentChime,
  WALKIN_CUSTOMER,
  type DraftSale,
  type OrderPricingPreviewResult,
  type OverridePromptRequest,
  type PaymentMethod,
  type PosCustomer,
  type PosOrder,
} from "./types";

type TenderRow = {
  rowId: string;
  method: PaymentMethod;
  amount: number;
  reference: string;
};

type DynamicVietQrState = {
  paymentId: string;
  viewToken: string;
  amount: number;
  qrCode: string | null;
  vietQrImageUrl: string | null;
  payUrl: string | null;
  status: string;
};

type MultiTenderCheckoutModalProps = {
  order: PosOrder;
  draft: DraftSale | undefined;
  pricingPreview: OrderPricingPreviewResult;
  customerList: PosCustomer[];
  selectedCustomerId: string;
  branchId: string;
  onSelectCustomerId: (customerId: string) => void;
  onClose: () => void;
  onOpenPreBill: (orderId: string) => void;
  onRequestOverride: (req: OverridePromptRequest) => void;
  onCheckoutSuccess: (result: {
    order: PosOrder;
    paidAmount: number;
    changeAmount: number;
    isDebt: boolean;
  }) => void;
  onVietQrPaid: (orderId: string) => Promise<void>;
};

const TENDER_METHODS: Array<{ value: PaymentMethod; label: string; icon: React.ReactNode }> = [
  { value: "CASH", label: "Tiền mặt", icon: <Banknote size={15} /> },
  { value: "VIETQR", label: "VietQR động", icon: <QrCode size={15} /> },
  { value: "TRANSFER", label: "Chuyển khoản", icon: <WalletCards size={15} /> },
  { value: "CARD", label: "Thẻ", icon: <CreditCard size={15} /> },
  { value: "MOMO", label: "MoMo", icon: <MonitorSmartphone size={15} /> },
  { value: "VNPAY", label: "VNPay", icon: <ReceiptText size={15} /> },
  { value: "DEBT", label: "Ghi nợ", icon: <NotebookPen size={15} /> },
];

function buildQuickDenominations(due: number): number[] {
  const safe = Math.max(0, Math.round(due));
  const bills = [50_000, 100_000, 200_000, 500_000, 1_000_000];
  const round50 = safe > 0 ? Math.ceil(safe / 50_000) * 50_000 : 0;
  const round100 = safe > 0 ? Math.ceil(safe / 100_000) * 100_000 : 0;
  return Array.from(new Set([safe, round50, round100, ...bills].filter((v) => v >= safe))).slice(0, 4);
}

