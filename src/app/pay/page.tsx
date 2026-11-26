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

function CustomerPaymentInner() {
  const search = useSearchParams();
  const router = useRouter();

  const paymentId = search?.get("paymentId")?.trim() ?? "";
  const viewToken = search?.get("token")?.trim() ?? "";
  const queryProvider = search?.get("provider")?.trim() || "VIETQR";

  const [payment, setPayment] = useState<PaymentDetail | null>(null);
  const [order, setOrder] = useState<PaymentOrderSummary | null>(null);
  const [vietQrImageUrl, setVietQrImageUrl] = useState<string | null>(null);
  const [simulatorEnabled, setSimulatorEnabled] = useState(false);

  const [fetching, setFetching] = useState(Boolean(paymentId));
  const [unauthorized, setUnauthorized] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [qrImageStatus, setQrImageStatus] = useState<"loading" | "loaded" | "error">("loading");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const playedSuccessChimeRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);
  const prevStatusRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const fetchPaymentSnapshot = useCallback(async () => {
    if (!paymentId) return null;
    const url = `/api/payments/${encodeURIComponent(paymentId)}${
      viewToken ? `?token=${encodeURIComponent(viewToken)}` : ""
    }`;

    const res = await fetch(url, {
      credentials: "include",
      cache: "no-store",
    });

    if (res.status === 401 || res.status === 403) {
      return { unauthorized: true as const };
    }

    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || `Không tìm thấy giao dịch (${res.status}).`);
    }

    const data = (await res.json()) as PaymentApiResponse;
    if (!data.payment) {
      throw new Error("Dữ liệu giao dịch không hợp lệ.");
    }

    const normalizedPayment: PaymentDetail = {
      ...data.payment,
      amount: Math.round(toNumber(data.payment.amount, 0)),
    };
    const resolvedQrUrl = data.vietQrImageUrl ?? data.payment.vietQrImageUrl ?? null;

    return {
      unauthorized: false as const,
      payment: normalizedPayment,
      order: data.order ?? null,
      vietQrImageUrl: resolvedQrUrl,
      simulatorEnabled: Boolean(data.simulatorEnabled),
    };
  }, [paymentId, viewToken]);

  const applySnapshot = useCallback(
    (
      snap: {
        unauthorized: false;
        payment: PaymentDetail;
        order: PaymentOrderSummary | null;
        vietQrImageUrl: string | null;
        simulatorEnabled: boolean;
      },
    ) => {
      setUnauthorized(false);
      setPayment(snap.payment);
      setOrder(snap.order);
      setVietQrImageUrl((prev) => {
        if (prev !== snap.vietQrImageUrl) {
          setQrImageStatus("loading");
        }
        return snap.vietQrImageUrl;
      });
      setSimulatorEnabled(snap.simulatorEnabled);

      const prevStatus = prevStatusRef.current;
      const orderSettledExternally =
        snap.order?.paymentStatus === "PAID" && (snap.order?.balanceDue ?? 0) <= 0;
      const effectivePaid = snap.payment.status === "SUCCEEDED" || orderSettledExternally;
      prevStatusRef.current = effectivePaid ? "SUCCEEDED" : snap.payment.status;
      if (effectivePaid && !playedSuccessChimeRef.current && prevStatus !== "SUCCEEDED") {
        playedSuccessChimeRef.current = true;
        playPaymentSuccessChime(audioCtxRef);
      }
    },
    [],
  );

  const loadPaymentDetail = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!paymentId) return;
      if (!opts?.silent) {
        setFetching(true);
        setError(null);
      }
      try {
        const res = await fetchPaymentSnapshot();
        if (!res) return;
        if (res.unauthorized) {
          setUnauthorized(true);
          setError(UNAUTHORIZED_MSG);
          return;
        }
        applySnapshot(res);
        setError(null);
      } catch (err) {
        if (!opts?.silent) {
          setError(err instanceof Error ? err.message : "Không thể tải chi tiết giao dịch.");
        }
      } finally {
        if (!opts?.silent) {
          setFetching(false);
        }
      }
    },
    [applySnapshot, fetchPaymentSnapshot, paymentId],
  );

  // Initial load
  useEffect(() => {
    if (!paymentId) return;
    let alive = true;
    async function init() {
      try {
        const res = await fetchPaymentSnapshot();
        if (!alive || !res) return;
        if (res.unauthorized) {
          setUnauthorized(true);
          setError(UNAUTHORIZED_MSG);
          return;
        }
        applySnapshot(res);
        setError(null);
      } catch (err) {
        if (alive) {
          setError(err instanceof Error ? err.message : "Không thể tải chi tiết giao dịch.");
        }
      } finally {
        if (alive) setFetching(false);
      }
    }
    void init();
    return () => {
      alive = false;
    };
  }, [applySnapshot, fetchPaymentSnapshot, paymentId]);

  // bfcache restore recovery
  useEffect(() => {
    return subscribeBfcacheResync(() => {
      setSubmitting(false);
      setFetching(false);
      if (paymentId) {
        void loadPaymentDetail({ silent: true });
      }
    });
  }, [loadPaymentDetail, paymentId]);

  const isOrderSettled = order?.paymentStatus === "PAID" && (order?.balanceDue ?? 0) <= 0;
  const isPending =
    (payment?.status === "PENDING" || payment?.status === "INITIATED") && !isOrderSettled;
  const orderId = order?.orderId ?? payment?.orderId ?? null;

  // Live Socket.IO listener via paymentToken + paymentId
  useEffect(() => {
    if (!paymentId || !orderId || unauthorized) return;
    let alive = true;
    let activeSocket: Socket | null = null;
    const socketOpts: SocketConnectOptions = {
      paymentToken: viewToken || undefined,
      paymentId,
    };

    const handleRealtimeUpdate = (payload: { id?: string; orderId?: string; status?: string }) => {
      if (!alive) return;
      if (payload?.id === paymentId && typeof payload.status === "string") {
        setPayment((prev) => (prev ? { ...prev, status: payload.status! } : prev));
        if (payload.status === "SUCCEEDED" && !playedSuccessChimeRef.current) {
          playedSuccessChimeRef.current = true;
          playPaymentSuccessChime(audioCtxRef);
        }
      }
      void loadPaymentDetail({ silent: true });
    };

    const handleReconnect = () => {
      if (!alive) return;
      void joinOrder(orderId, socketOpts).catch(() => undefined);
      void loadPaymentDetail({ silent: true });
    };

    async function connectSocket() {
      try {
        await getSocket(socketOpts);
        const socket = await joinOrder(orderId!, socketOpts);
        if (!alive) return;
        activeSocket = socket;
        socket.on("payment:updated", handleRealtimeUpdate);
        socket.on("order:updated", handleRealtimeUpdate);
        socket.io.on("reconnect", handleReconnect);
      } catch {
        // Polling remains active as resilient fallback
      }
    }

    void connectSocket();

    return () => {
      alive = false;
      if (activeSocket) {
        activeSocket.off("payment:updated", handleRealtimeUpdate);
        activeSocket.off("order:updated", handleRealtimeUpdate);
        activeSocket.io.off("reconnect", handleReconnect);
      }
    };
  }, [paymentId, orderId, viewToken, unauthorized, loadPaymentDetail]);

  // Clean 3-second polling strictly while PENDING or INITIATED
  useEffect(() => {
    if (!paymentId || unauthorized || !isPending) return;
    const interval = window.setInterval(() => {
      void loadPaymentDetail({ silent: true });
    }, 3_000);
    return () => window.clearInterval(interval);
  }, [paymentId, unauthorized, isPending, loadPaymentDetail]);

  const handleCopy = useCallback(async (key: string, value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey(null);
      }, 2000);
    } catch {
      setError("Không thể sao chép tự động. Vui lòng chọn và sao chép thủ công.");
    }
  }, []);

  const handleReturnToOrder = useCallback(() => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
    } else {
      router.push("/");
    }
  }, [router]);

  // ONLY invoked when simulatorEnabled === true (strictly gated by server + UI)
  async function handleDevSimulate(isSuccess: boolean) {
    if (!simulatorEnabled || !paymentId || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (viewToken) {
        headers["x-payment-token"] = viewToken;
      }

      const res = await fetch("/api/payments/simulate", {
        method: "POST",
        credentials: "include",
        headers,
        body: JSON.stringify({
          paymentId,
          success: isSuccess,
          token: viewToken || undefined,
        }),
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Không thể mô phỏng giao dịch.");
      }

      await loadPaymentDetail({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi mô phỏng thanh toán.");
    } finally {
      setSubmitting(false);
    }
  }

  const bankInfo = useMemo(
    () => parseVietQrBankInfo(vietQrImageUrl, order?.orderId ?? payment?.orderId),
    [vietQrImageUrl, order?.orderId, payment?.orderId],
  );

  const activeProvider = payment?.provider || queryProvider;
  const providerLabel = PROVIDER_LABELS[activeProvider] ?? activeProvider;
  const displayPaymentId = paymentId.length > 16 ? `${paymentId.slice(0, 16)}…` : paymentId;

  const isSucceeded = payment?.status === "SUCCEEDED" || isOrderSettled;
  const isFailed = !isSucceeded && payment?.status === "FAILED";
  const isRefunded = !isSucceeded && payment?.status === "REFUNDED";

  return (
    <div className="min-h-screen flex flex-col bg-[#f8fafc] text-slate-900">
      {/* Standalone Customer Payment Header */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-20">
        <div className="mx-auto max-w-xl px-4 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0066cc] text-white font-black text-sm">
              K
            </div>
            <div className="min-w-0">
              <div className="text-sm font-black text-slate-900 truncate">
                KrinnT POS Enterprise
              </div>
              <div className="text-xs font-medium text-slate-600 truncate">{providerLabel}</div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {paymentId && !unauthorized && (
              <button
                type="button"
                onClick={() => void loadPaymentDetail()}
                disabled={fetching}
                aria-label="Kiểm tra trạng thái thanh toán"
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                <RefreshCw size={13} className={fetching ? "animate-spin" : ""} />
                Cập nhật
              </button>
            )}
            <CreditCard size={20} className="text-[#0066cc]" />
          </div>
        </div>
      </header>

      <main className="flex-1 px-4 py-6">
        <div className="mx-auto w-full max-w-xl space-y-4">
          {!paymentId ? (
            <div
              role="alert"
              className="rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm space-y-3"
            >
              <AlertCircle size={36} className="mx-auto text-rose-600" />
              <h1 className="text-lg font-black text-slate-900">Thiếu thông tin giao dịch</h1>
              <p className="text-sm text-slate-600">
                Thiếu mã giao dịch (paymentId) trong đường dẫn. Vui lòng quét lại mã QR tại bàn.
              </p>
            </div>
          ) : unauthorized ? (
            <div
              role="alert"
              className="rounded-2xl border border-amber-300 bg-white p-6 text-center shadow-sm space-y-3"
            >
              <AlertCircle size={40} className="mx-auto text-amber-600" />
              <h1 className="text-lg font-black text-slate-900">Phiên thanh toán không hợp lệ</h1>
              <p className="text-sm font-medium text-slate-700">{UNAUTHORIZED_MSG}</p>
              <button
                type="button"
                onClick={handleReturnToOrder}
                className="mt-2 inline-flex items-center gap-2 rounded-xl bg-[#0066cc] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#0052a3] transition"
              >
                <ArrowLeft size={16} />
                Quay lại đơn hàng
              </button>
            </div>
          ) : fetching && !payment ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm space-y-3">
              <div className="mx-auto h-10 w-10 rounded-full border-4 border-blue-100 border-t-[#0066cc] animate-spin" />
              <div className="text-sm font-semibold text-slate-600">
                Đang tải thông tin thanh toán...
              </div>
            </div>
          ) : !payment && error ? (
            <div
              role="alert"
              className="rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm space-y-3"
            >
              <XCircle size={40} className="mx-auto text-rose-600" />
              <h1 className="text-lg font-black text-rose-700">Không tải được giao dịch</h1>
              <p className="text-sm text-slate-600">{error}</p>
              <div className="flex flex-wrap justify-center gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => void loadPaymentDetail()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#0066cc] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#0052a3]"
                >
                  <RefreshCw size={15} />
                  Thử lại
                </button>
                <button
                  type="button"
                  onClick={handleReturnToOrder}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 hover:bg-slate-50"
                >
                  <ArrowLeft size={15} />
                  Quay lại đơn hàng
                </button>
              </div>
            </div>
          ) : payment ? (
            <>
              {/* ===================== STATUS / QR CARD ===================== */}
              <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm">
                {isSucceeded ? (
                  <div className="text-center py-3 space-y-3">
                    <CheckCircle2 size={56} className="mx-auto text-emerald-600" />
                    <h1 className="text-xl font-black text-emerald-700">
                      Thanh toán thành công!
                    </h1>
                    <div className="text-2xl font-black text-slate-900">
                      {formatVnd(payment.amount)}
                    </div>
                    <p className="text-sm text-slate-600">
                      Giao dịch{" "}
                      <span className="font-mono font-bold text-slate-800">{displayPaymentId}</span>{" "}
                      đã được xác nhận. Cảm ơn quý khách!
                    </p>
                    <div className="pt-2 flex flex-wrap justify-center gap-2.5">
                      <button
                        type="button"
                        onClick={handleReturnToOrder}
                        className="inline-flex items-center gap-2 rounded-xl bg-[#0066cc] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#0052a3] transition"
                      >
                        <ArrowLeft size={16} />
                        Quay lại đơn hàng
                      </button>
                    </div>
                  </div>
                ) : isFailed || isRefunded ? (
                  <div className="text-center py-3 space-y-3">
                    <XCircle size={56} className="mx-auto text-rose-600" />
                    <h1 className="text-xl font-black text-rose-700">
                      {isRefunded ? "Giao dịch đã được hoàn tiền" : "Thanh toán thất bại hoặc đã hủy"}
                    </h1>
                    <p className="text-sm text-slate-600">
                      {isRefunded
                        ? "Khoản thanh toán này đã được hoàn lại theo yêu cầu."
                        : "Giao dịch chưa hoàn tất hoặc đã hết hiệu lực. Bạn có thể quay lại đơn hàng để tạo mã thanh toán mới."}
                    </p>
                    <div className="pt-2 flex flex-wrap justify-center gap-2.5">
                      <button
                        type="button"
                        onClick={handleReturnToOrder}
                        className="inline-flex items-center gap-2 rounded-xl bg-[#0066cc] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#0052a3] transition"
                      >
                        <RefreshCw size={15} />
                        Thử thanh toán lại
                      </button>
                      <button
                        type="button"
                        onClick={handleReturnToOrder}
                        className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-bold text-slate-800 hover:bg-slate-50 transition"
                      >
                        <ArrowLeft size={15} />
                        Quay lại đơn hàng
                      </button>
                    </div>
                  </div>
                ) : (
                  /* ===================== PENDING / INITIATED LIVE VIETQR VIEW ===================== */
                  <div className="space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white font-black text-base ${
                            activeProvider === "MOMO"
                              ? "bg-[#a50064]"
                              : activeProvider === "VIETQR"
                                ? "bg-emerald-600"
                                : "bg-[#0066cc]"
                          }`}
                        >
                          {activeProvider === "VIETQR" ? (
                            <QrCode size={22} />
                          ) : activeProvider === "MOMO" ? (
                            "M"
                          ) : (
                            "V"
                          )}
                        </div>
                        <div className="min-w-0">
                          <h1 className="font-black text-slate-900 text-base truncate">
                            {providerLabel}
                          </h1>
                          <div className="text-xs font-medium text-slate-600 truncate" title={paymentId}>
                            Mã GD: <span className="font-mono">{displayPaymentId}</span>
                          </div>
                        </div>
                      </div>

                      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-900">
                        <span className="h-2 w-2 rounded-full bg-amber-500 animate-ping" />
                        {PAYMENT_STATUS_LABELS[payment.status] ?? payment.status}
                      </span>
                    </div>

                    {/* Exact Payment Amount Highlight */}
                    <div className="rounded-xl bg-blue-50/70 border border-blue-200 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                          Số tiền cần chuyển
                        </div>
                        <div className="text-2xl font-black text-[#0066cc]">
                          {formatVnd(payment.amount)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopy("amount", String(Math.round(payment.amount)))}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-white border border-blue-200 px-3 py-2 text-xs font-bold text-[#0052a3] hover:bg-blue-50 transition"
                      >
                        {copiedKey === "amount" ? (
                          <>
                            <Check size={14} className="text-emerald-600" />
                            Đã sao chép
                          </>
                        ) : (
                          <>
                            <Copy size={14} />
                            Sao chép số tiền
                          </>
                        )}
                      </button>
                    </div>

                    {/* Dynamic VietQR Image with Loading Shimmer */}
                    {vietQrImageUrl ? (
                      <div className="flex flex-col items-center">
                        <div className="relative w-full max-w-[300px] min-h-[300px] rounded-2xl border border-slate-200 bg-white p-3 shadow-xs flex items-center justify-center overflow-hidden">
                          {qrImageStatus === "loading" && (
                            <div className="absolute inset-3 rounded-xl bg-slate-100 animate-pulse flex flex-col items-center justify-center gap-2 text-xs font-semibold text-slate-500">
                              <QrCode size={32} className="text-slate-400" />
                              <span>Đang tải mã VietQR...</span>
                            </div>
                          )}

                          {qrImageStatus === "error" ? (
                            <div className="p-4 text-center space-y-2">
                              <AlertCircle size={32} className="mx-auto text-amber-600" />
                              <div className="text-xs font-bold text-slate-700">
                                Không tải được ảnh mã QR. Vui lòng chuyển khoản theo thông tin tài
                                khoản bên dưới.
                              </div>
                            </div>
                          ) : (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img
                              src={vietQrImageUrl}
                              alt={`Mã VietQR thanh toán ${order?.orderCode ?? paymentId}`}
                              onLoad={() => setQrImageStatus("loaded")}
                              onError={() => setQrImageStatus("error")}
                              className={`w-full h-auto rounded-lg transition-opacity duration-300 ${
                                qrImageStatus === "loaded" ? "opacity-100" : "opacity-0"
                              }`}
                            />
                          )}
                        </div>
                        <p className="mt-2.5 text-center text-xs font-medium text-slate-600">
                          Mở ứng dụng ngân hàng bất kỳ hoặc ví điện tử hỗ trợ NAPAS 247 để quét mã
                          QR. Hệ thống tự động xác nhận ngay khi nhận được tiền.
                        </p>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs font-semibold text-slate-700">
                        Đang chờ xác nhận từ cổng thanh toán {providerLabel}. Trang sẽ tự động cập
                        nhật mỗi 3 giây ngay khi giao dịch hoàn tất.
                      </div>
                    )}

                    {/* Copyable Fallback Bank Transfer Details */}
                    {(bankInfo.accountNo || bankInfo.addInfo) && (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2.5 text-xs">
                        <div className="text-[11px] font-black uppercase tracking-wider text-slate-500">
                          Thông tin chuyển khoản thủ công
                        </div>

                        {bankInfo.bankLabel && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-600">Ngân hàng</span>
                            <span className="font-bold text-slate-900">{bankInfo.bankLabel}</span>
                          </div>
                        )}

                        {bankInfo.accountNo && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-600">Số tài khoản</span>
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-black text-slate-900 text-sm">
                                {bankInfo.accountNo}
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleCopy("accountNo", bankInfo.accountNo!)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                              >
                                {copiedKey === "accountNo" ? (
                                  <Check size={12} className="text-emerald-600" />
                                ) : (
                                  <Copy size={12} />
                                )}
                                {copiedKey === "accountNo" ? "Đã chép" : "Chép"}
                              </button>
                            </div>
                          </div>
                        )}

                        {bankInfo.accountName && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-600">Chủ tài khoản</span>
                            <span className="font-bold text-slate-900 uppercase">
                              {bankInfo.accountName}
                            </span>
                          </div>
                        )}

                        {bankInfo.addInfo && (
                          <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200">
                            <span className="text-slate-600">Nội dung CK</span>
                            <div className="flex items-center gap-2">
                              <span className="rounded bg-amber-100 px-2 py-0.5 font-mono font-black text-amber-950">
                                {bankInfo.addInfo}
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleCopy("addInfo", bankInfo.addInfo!)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                              >
                                {copiedKey === "addInfo" ? (
                                  <Check size={12} className="text-emerald-600" />
                                ) : (
                                  <Copy size={12} />
                                )}
                                {copiedKey === "addInfo" ? "Đã chép" : "Chép"}
                              </button>
                            </div>
                          </div>
                        )}

                        {payment.qrCode && (
                          <div className="pt-2 border-t border-slate-200">
                            <button
                              type="button"
                              onClick={() => void handleCopy("emvco", payment.qrCode!)}
                              className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-100 transition"
                            >
                              {copiedKey === "emvco" ? (
                                <>
                                  <Check size={14} className="text-emerald-600" />
                                  Đã sao chép chuỗi EMVCo VietQR
                                </>
                              ) : (
                                <>
                                  <Copy size={14} />
                                  Sao chép chuỗi EMVCo VietQR
                                </>
                              )}
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Security & Auto-Sync Footer */}
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="inline-flex items-center gap-1.5">
                        <ShieldCheck size={15} className="text-emerald-600" />
                        Tự động kiểm tra trạng thái mỗi 3 giây
                      </span>
                      <button
                        type="button"
                        onClick={handleReturnToOrder}
                        className="font-bold text-[#0066cc] hover:underline"
                      >
                        Quay lại đơn hàng
                      </button>
                    </div>

                    {error && (
                      <div
                        role="alert"
                        className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700"
                      >
                        {error}
                      </div>
                    )}

                    {/* Dev-ONLY Payment Simulator (STRICTLY hidden unless API returns simulatorEnabled === true) */}
                    {simulatorEnabled && (
                      <div className="rounded-xl border border-dashed border-amber-400 bg-amber-50/80 p-4 space-y-2.5">
                        <div className="text-xs font-black text-amber-900">
                          Chế độ thử nghiệm (Dev Simulator)
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => void handleDevSimulate(true)}
                            className="rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-black text-white hover:bg-emerald-700 disabled:opacity-50 transition"
                          >
                            {submitting
                              ? "Đang xử lý..."
                              : "Mô phỏng thanh toán thành công (Dev)"}
                          </button>
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => void handleDevSimulate(false)}
                            className="rounded-xl border border-rose-300 bg-white px-4 py-2.5 text-xs font-black text-rose-700 hover:bg-rose-50 disabled:opacity-50 transition"
                          >
                            {submitting ? "Đang xử lý..." : "Mô phỏng thất bại (Dev)"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* ===================== ITEMIZED ORDER SUMMARY CARD ===================== */}
              {order && (
                <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div className="flex items-center gap-2">
                      <Receipt size={17} className="text-[#0066cc]" />
                      <h2 className="text-sm font-black text-slate-900">
                        Chi tiết đơn hàng {order.orderCode}
                      </h2>
                    </div>
                    {order.tableName && (
                      <span className="rounded-lg bg-blue-50 px-2.5 py-1 text-xs font-bold text-[#0066cc]">
                        {order.tableName}
                      </span>
                    )}
                  </div>

                  {order.items.length > 0 && (
                    <div className="space-y-2">
                      {order.items.map((item, idx) => (
                        <div
                          key={`${order.orderId}-item-${idx}`}
                          className="flex items-start justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2.5 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900 break-words">
                              <span className="mr-1.5 inline-flex rounded bg-slate-800 px-1.5 py-0.5 text-[11px] font-black text-white">
                                x{item.quantity}
                              </span>
                              {item.name}
                              {item.variantName ? (
                                <span className="ml-1 font-semibold text-slate-600">
                                  ({item.variantName})
                                </span>
                              ) : null}
                            </div>
                            {item.modifiers && item.modifiers.length > 0 && (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {item.modifiers.map((mod, modIdx) => (
                                  <span
                                    key={`${idx}-mod-${modIdx}`}
                                    className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] font-semibold text-slate-700"
                                  >
                                    + {mod.name}
                                    {mod.extraPrice > 0 ? ` (${formatVnd(mod.extraPrice)})` : ""}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                          <div className="font-black text-slate-900 shrink-0">
                            {formatVnd(item.unitPrice * item.quantity)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="border-t border-slate-100 pt-3 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between text-slate-600">
                      <span>Tổng giá trị đơn hàng</span>
                      <span className="font-bold text-slate-900">
                        {formatVnd(order.totalAmount)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-slate-600">
                      <span>Số dư còn lại của đơn</span>
                      <span className="font-bold text-slate-900">
                        {formatVnd(order.balanceDue)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between pt-1.5 border-t border-slate-100 text-sm font-black text-slate-900">
                      <span>Số tiền giao dịch này</span>
                      <span className="text-[#0066cc]">{formatVnd(payment.amount)}</span>
                    </div>
                  </div>
                </section>
              )}
            </>
          ) : null}
        </div>
      </main>
    </div>
  );
}
