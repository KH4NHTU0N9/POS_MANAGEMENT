"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  Calculator,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileDigit,
  Loader2,
  PercentCircle,
  Printer,
  ReceiptText,
  RefreshCw,
  Search,
  Wallet,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { PrintBill, type BillItem } from "@/components/PrintBill";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type InvoiceStatus = "Đã thanh toán" | "Trả một phần" | "Chưa thanh toán" | "Đã hủy";

type InvoicePayment = {
  id: string;
  provider: string;
  status: string;
  amount: number;
  createdAt: string;
};

type InvoiceItem = {
  id: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  status: string;
  note: string | null;
};

type Invoice = {
  id: string;
  code: string;
  customer: string;
  customerPhone?: string | null;
  tableName?: string | null;
  branchName?: string;
  channel: string;
  total: number;
  net: number;
  tax: number;
  debtAmount: number;
  paidAmount: number;
  status: InvoiceStatus;
  orderStatus?: string;
  paymentStatus?: string;
  paymentMethod?: string | null;
  version?: number;
  pricing?: Record<string, unknown> | null;
  createdDate: string;
  createdAt?: string;
  isPosted?: boolean;
  payments: InvoicePayment[];
  items: InvoiceItem[];
};

type TaxProfile = {
  code: string;
  name: string;
  rate: number;
  applied: number;
  revenue: number;
};

type LedgerEntry = {
  id: string;
  doc: string;
  debit: string;
  credit: string;
  amount: number;
  note: string;
  orderId?: string | null;
};

const PAGE_SIZE = 50;

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: "Tiền mặt",
  TRANSFER: "Chuyển khoản",
  VIETQR: "VietQR",
  CARD: "Thẻ",
  MOMO: "MoMo",
  VNPAY: "VNPay",
  APPLE_PAY: "Apple Pay",
  DEBT: "Ghi nợ",
  OTHER: "Khác",
};

function normalizeStatus(status?: string, paymentStatus?: string): InvoiceStatus {
  if (status === "Đã hủy" || status === "CANCELLED") return "Đã hủy";
  if (status === "Đã thanh toán" || paymentStatus === "PAID") return "Đã thanh toán";
  if (status === "Trả một phần" || paymentStatus === "PARTIAL") return "Trả một phần";
  return "Chưa thanh toán";
}

function normalizeChannel(channel?: string): string {
  if (channel === "DINE_IN") return "Tại quán";
  if (channel === "TAKE_AWAY") return "Mang đi";
  if (channel === "DELIVERY") return "Giao hàng";
  return channel || "Tại quán";
}

function formatPaymentMethod(method?: string | null): string {
  if (!method) return "—";
  return PAYMENT_METHOD_LABELS[method] ?? method;
}

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền truy cập hoặc thao tác hóa đơn.";
  return `${fallback} (HTTP ${res.status})`;
}

