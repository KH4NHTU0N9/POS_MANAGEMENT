"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { Socket } from "socket.io-client";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  QrCode,
  Receipt,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";
import {
  getSocket,
  joinOrder,
  subscribeBfcacheResync,
  type SocketConnectOptions,
} from "@/lib/socketClient";

type PaymentItemModifier = {
  name: string;
  extraPrice: number;
};

type PaymentOrderItem = {
  name: string;
  variantName: string | null;
  quantity: number;
  unitPrice: number;
  modifiers: PaymentItemModifier[];
};

type PaymentOrderSummary = {
  orderId: string;
  orderCode: string;
  tableName: string | null;
  orderStatus: string;
  paymentStatus: string;
  totalAmount: number;
  balanceDue: number;
  items: PaymentOrderItem[];
};

type PaymentDetail = {
  id: string;
  orderId: string;
  provider: "VIETQR" | "MOMO" | "VNPAY" | string;
  status: "INITIATED" | "PENDING" | "SUCCEEDED" | "FAILED" | "REFUNDED" | string;
  amount: number;
  currency?: string;
  qrCode?: string | null;
  vietQrImageUrl?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

type PaymentApiResponse = {
  payment?: PaymentDetail;
  order?: PaymentOrderSummary;
  vietQrImageUrl?: string | null;
  simulatorEnabled?: boolean;
};

type ParsedVietQrBankInfo = {
  bankBin: string | null;
  bankLabel: string | null;
  accountNo: string | null;
  accountName: string | null;
  addInfo: string | null;
};

const PAYMENT_STATUS_LABELS: Record<string, string> = {
  INITIATED: "Đang khởi tạo",
  PENDING: "Đang chờ thanh toán",
  SUCCEEDED: "Đã thanh toán thành công",
  FAILED: "Thanh toán thất bại / Đã hủy",
  REFUNDED: "Đã hoàn tiền",
};

const PROVIDER_LABELS: Record<string, string> = {
  VIETQR: "Chuyển khoản VietQR",
  MOMO: "Ví điện tử MoMo",
  VNPAY: "Cổng thanh toán VNPay",
};

const BANK_BIN_NAMES: Record<string, string> = {
  "970436": "Vietcombank (VCB)",
  "970407": "Techcombank (TCB)",
  "970422": "MB Bank (MB)",
  "970416": "ACB",
  "970418": "BIDV",
  "970415": "VietinBank (ICB)",
  "970432": "VPBank",
  "970423": "TPBank",
  "970403": "Sacombank",
  "970405": "Agribank",
  "970441": "VIB",
  "970437": "HDBank",
  "970448": "OCB",
  "970426": "MSB",
  "970443": "SHB",
  "970431": "Eximbank",
};

const UNAUTHORIZED_MSG =
  "Phiên thanh toán đã hết hạn hoặc không hợp lệ. Vui lòng quét lại mã QR tại bàn.";

function parseVietQrBankInfo(
  vietQrImageUrl: string | null | undefined,
  orderId: string | undefined,
): ParsedVietQrBankInfo {
  let bankBin: string | null = null;
  let accountNo: string | null = null;
  let accountName: string | null = null;
  let addInfo: string | null = null;

  if (vietQrImageUrl) {
    try {
      const parsed = new URL(vietQrImageUrl);
      // Path format: /image/<bankBin>-<accountNo>-<template>.png
      const match = parsed.pathname.match(/\/image\/([^-/]+)-([^-/.]+)-[^/]+\.png$/i);
      if (match) {
        bankBin = decodeURIComponent(match[1] ?? "").trim() || null;
        accountNo = decodeURIComponent(match[2] ?? "").trim() || null;
      }
      accountName = parsed.searchParams.get("accountName")?.trim() || null;
      addInfo = parsed.searchParams.get("addInfo")?.trim() || null;
    } catch {
      // Fall back to public env / order code below
    }
  }

  if (!bankBin) {
    const envBank = process.env.NEXT_PUBLIC_VIETQR_BANK_ID?.trim();
    bankBin = envBank || null;
  }
  if (!accountNo) {
    const envAcc = process.env.NEXT_PUBLIC_VIETQR_ACCOUNT_NO?.trim();
    accountNo = envAcc || null;
  }
  if (!accountName) {
    const envName = process.env.NEXT_PUBLIC_VIETQR_ACCOUNT_NAME?.trim();
    accountName = envName || null;
  }
  if (!addInfo && orderId) {
    addInfo = `POS${orderId.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  }

  const bankLabel = bankBin
    ? (BANK_BIN_NAMES[bankBin] ?? `Ngân hàng (${bankBin})`)
    : null;

  return { bankBin, bankLabel, accountNo, accountName, addInfo };
}

function playPaymentSuccessChime(audioCtxRef: { current: AudioContext | null }) {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
      audioCtxRef.current = new AudioCtx();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === "suspended") {
      void ctx.resume();
    }

    const now = ctx.currentTime;
    const notes = [
      { freq: 523.25, start: 0, dur: 0.14 }, // C5
      { freq: 659.25, start: 0.11, dur: 0.14 }, // E5
      { freq: 783.99, start: 0.22, dur: 0.16 }, // G5
      { freq: 1046.5, start: 0.34, dur: 0.35 }, // C6
    ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(note.freq, now + note.start);

      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(0.18, now + note.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.dur + 0.02);
    }
  } catch {
    // Ignore autoplay errors
  }
}

export default function CustomerPaymentPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center p-6 text-slate-600 text-sm font-semibold">
          Đang tải cổng thanh toán...
        </div>
      }
    >
      <CustomerPaymentInner />
    </Suspense>
  );
}

