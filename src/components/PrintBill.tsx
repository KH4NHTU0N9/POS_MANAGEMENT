"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Printer, X } from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";

export type BillPrintMode = "BILL" | "KITCHEN_DOCKET" | "KITCHEN_VOID";
export type BillPrintType = "PRE_BILL" | "RECEIPT" | "REPRINT" | "KITCHEN_VOID";

export type BillItem = {
  name: string;
  quantity: number;
  price: number;
  note?: string | null;
  course?: number;
  holdState?: "NONE" | "HELD" | "FIRED";
  seatLabel?: string | null;
  station?: string;
};

export type PrintAuditHookResult = {
  ok: boolean;
  printSeq?: number;
  overrideRequired?: boolean;
  error?: string;
};

export type PrintBillProps = {
  orderId: string;
  tableName: string;
  items: BillItem[];
  totalAmount: number;
  subtotal?: number;
  promotionDiscount?: number;
  discount?: number;
  serviceCharge?: number;
  surcharge?: number;
  tax?: number;
  taxInclusive?: boolean;
  paidAmount?: number;
  changeAmount?: number;
  paymentStatus?: string;
  createdAt?: string | Date;
  onClose: () => void;
  // Upgraded Wave 3 optional props (fully backward-compatible)
  mode?: BillPrintMode;
  printType?: BillPrintType;
  branchName?: string;
  cashierName?: string;
  customerName?: string;
  orderVersion?: number;
  hasUnsavedDraftChanges?: boolean;
  voidReasonLabel?: string;
  enableAuditLog?: boolean;
  initialPrintSeq?: number | null;
  beforePrint?: (overrideToken?: string) => Promise<PrintAuditHookResult>;
  onOverrideRequired?: (retryWithToken: (overrideToken: string) => Promise<void>) => void;
  onPrintLogged?: (info: { printSeq: number; printType: BillPrintType }) => void;
};

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function getVietQRConfig(
  amount: number,
  orderId: string,
): { url: string; bankId: string; accountNo: string } | null {
  const bankId = process.env.NEXT_PUBLIC_VIETQR_BANK_ID?.trim();
  const accountNo = process.env.NEXT_PUBLIC_VIETQR_ACCOUNT_NO?.trim();
  if (!bankId || !accountNo) return null;

  const safeAmount = Math.max(0, Math.round(toNumber(amount, 0)));
  if (safeAmount <= 0) return null;

  const accountName = encodeURIComponent(
    process.env.NEXT_PUBLIC_VIETQR_ACCOUNT_NAME?.trim() || "KRINNT POS ENTERPRISE",
  );
  const shortOrder = orderId.slice(0, 8).toUpperCase();
  const info = encodeURIComponent(`TT Don ${shortOrder}`);
  const url = `https://img.vietqr.io/image/${encodeURIComponent(bankId)}-${encodeURIComponent(accountNo)}-compact2.png?amount=${safeAmount}&addInfo=${info}&accountName=${accountName}`;

  return { url, bankId, accountNo };
}

function waitForWindowImages(win: Window, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve) => {
    const imgs = Array.from(win.document.images);
    if (imgs.length === 0) {
      resolve();
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve();
    };

    const timer = window.setTimeout(finish, timeoutMs);

    const pending = imgs.filter((img) => !img.complete);
    if (pending.length === 0) {
      finish();
      return;
    }

    let remaining = pending.length;
    const onDone = () => {
      remaining -= 1;
      if (remaining <= 0) {
        finish();
      }
    };

    for (const img of pending) {
      img.addEventListener("load", onDone, { once: true });
      img.addEventListener("error", onDone, { once: true });
    }
  });
}

