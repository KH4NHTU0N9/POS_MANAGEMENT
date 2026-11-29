"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Banknote,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  FileCheck2,
  Gift,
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
import { EInvoiceModal } from "@/components/pos/EInvoiceModal";
import {
  computeMaxRedeemablePoints,
  DEFAULT_LOYALTY_CONFIG,
  type LoyaltyConfig,
} from "@/lib/pos/loyalty";
import {
  buildDraftDiscountInput,
  createClientUuid,
  extractApiCode,
  extractApiError,
  formatQty,
  getOrderLocationLabel,
  parseNonNegativeNumber,
  playPaymentChime,
  WALKIN_CUSTOMER,
  type DisplayStateClientPayload,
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
  branchName?: string;
  loyaltyConfig?: LoyaltyConfig;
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

export function MultiTenderCheckoutModal({
  order,
  draft,
  pricingPreview,
  customerList,
  selectedCustomerId,
  branchId,
  branchName,
  loyaltyConfig = DEFAULT_LOYALTY_CONFIG,
  onSelectCustomerId,
  onClose,
  onOpenPreBill,
  onRequestOverride,
  onCheckoutSuccess,
  onVietQrPaid,
}: MultiTenderCheckoutModalProps) {
  const grandTotal = pricingPreview.pricing.grandTotal;

  const alreadyPaid = useMemo(() => {
    return (order.payments ?? [])
      .filter((p) => p.status === "SUCCEEDED" && p.provider !== "DEBT")
      .reduce((sum, p) => sum + Math.round(toNumber(p.amount, 0)), 0);
  }, [order.payments]);

  const realCustomerId =
    selectedCustomerId && selectedCustomerId !== WALKIN_CUSTOMER.id ? selectedCustomerId : null;
  const activeCustomer =
    customerList.find((c) => c.id === selectedCustomerId) ?? WALKIN_CUSTOMER;

  const existingPointsRedeemed = Math.max(0, order.pointsRedeemed ?? 0);
  const existingPointsDiscount = Math.max(0, Math.round(toNumber(order.pointsDiscount, 0)));

  const canRedeemPoints =
    Boolean(realCustomerId) && activeCustomer.points > 0 && existingPointsRedeemed === 0;

  const { maxRedeemablePoints, maxRedeemableAmount } = useMemo(
    () =>
      computeMaxRedeemablePoints({
        orderTotal: grandTotal,
        customerPoints: canRedeemPoints ? activeCustomer.points : 0,
        config: loyaltyConfig,
      }),
    [activeCustomer.points, canRedeemPoints, grandTotal, loyaltyConfig],
  );

  const [pointsToRedeemRaw, setPointsToRedeemRaw] = useState<number>(0);
  const effectivePointsToRedeem = canRedeemPoints
    ? Math.min(Math.max(0, Math.floor(pointsToRedeemRaw)), maxRedeemablePoints)
    : 0;
  const previewPointsDiscount = Math.min(
    grandTotal,
    effectivePointsToRedeem * Math.round(loyaltyConfig.redeemVndPerPoint),
  );
  const appliedPointsDiscount =
    existingPointsDiscount > 0 ? existingPointsDiscount : previewPointsDiscount;

  const payableAfterPoints = Math.max(0, grandTotal - appliedPointsDiscount);
  const remainingDue = Math.max(0, payableAfterPoints - alreadyPaid);

  const [tenders, setTenders] = useState<TenderRow[]>(() => [
    {
      rowId: "t-1",
      method: "CASH",
      amount: Math.max(0, grandTotal - existingPointsDiscount - alreadyPaid),
      reference: "",
    },
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creditLimitExceeded, setCreditLimitExceeded] = useState(false);
  const [confirmOverCreditLimit, setConfirmOverCreditLimit] = useState(false);
  const [eInvoiceOpen, setEInvoiceOpen] = useState(false);
  const [creatingQr, setCreatingQr] = useState(false);
  const [vietQrState, setVietQrState] = useState<DynamicVietQrState | null>(null);
  const [copiedNotice, setCopiedNotice] = useState(false);

  const idempotencyRef = useRef<{ sig: string; key: string } | null>(null);
  const chimePlayedRef = useRef(false);

  function applyPointsChange(nextPoints: number) {
    const clamped = Math.min(Math.max(0, Math.floor(nextPoints)), maxRedeemablePoints);
    setPointsToRedeemRaw(clamped);
    setError(null);
    const nextPointsDisc = Math.min(
      grandTotal,
      clamped * Math.round(loyaltyConfig.redeemVndPerPoint),
    );
    const nextDue = Math.max(0, grandTotal - nextPointsDisc - alreadyPaid);
    setTenders((prev) => {
      if (prev.length === 1 && prev[0] && prev[0].method !== "DEBT") {
        return [{ ...prev[0], amount: nextDue }];
      }
      return prev;
    });
  }

  async function broadcastDisplayMode(
    mode: "PAYMENT" | "CART",
    paymentInfo?: {
      qrUrl: string | null;
      paymentRef: string | null;
      bankAccountLabel: string | null;
      amount: number;
    },
  ) {
    try {
      const items = (order.items ?? [])
        .filter((item) => item.status !== "CANCELLED")
        .map((item) => {
          const qty = Math.max(0, Number(toNumber(item.quantity, 0).toFixed(3)));
          const uPrice = Math.max(0, toNumber(item.unitPrice ?? item.variant?.price, 0));
          return {
            name: item.variant?.product?.name ?? "Sản phẩm",
            variantName: item.variant?.name ?? null,
            quantity: qty > 0 ? qty : 1,
            unit: item.variant?.product?.unit ?? "Phần",
            unitPrice: uPrice,
            lineTotal: Math.round(qty * uPrice),
            note: item.note ?? null,
          };
        });

      const payload: DisplayStateClientPayload = {
        mode,
        ...(branchName ? { branchName } : {}),
        tableName: getOrderLocationLabel(order, draft?.mode),
        orderCode: `#${order.id.slice(0, 8).toUpperCase()}`,
        customerName: realCustomerId ? activeCustomer.name : null,
        items,
        subtotal: pricingPreview.pricing.subtotal,
        discount: pricingPreview.pricing.totalDiscount,
        pointsDiscount: appliedPointsDiscount,
        serviceCharge: pricingPreview.pricing.serviceChargeAmount,
        tax: pricingPreview.pricing.taxTotal,
        totalAmount: paymentInfo ? paymentInfo.amount : payableAfterPoints,
        qrUrl: mode === "PAYMENT" ? (paymentInfo?.qrUrl ?? null) : null,
        bankAccountLabel: mode === "PAYMENT" ? (paymentInfo?.bankAccountLabel ?? null) : null,
        paymentRef: mode === "PAYMENT" ? (paymentInfo?.paymentRef ?? null) : null,
        updatedAt: new Date().toISOString(),
      };

      const url = branchId
        ? `/api/pos/display/state?branchId=${encodeURIComponent(branchId)}`
        : "/api/pos/display/state";
      await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(payload),
      });
    } catch {
      // Best-effort Customer Facing Display broadcast
    }
  }

  const isVietQrPaid =
    vietQrState !== null &&
    (vietQrState.status === "SUCCEEDED" || order.paymentStatus === "PAID");

  // Play Web Audio confirmation chime once when VietQR settles (via socket or polling)
  useEffect(() => {
    if (isVietQrPaid && !chimePlayedRef.current) {
      chimePlayedRef.current = true;
      playPaymentChime();
    }
  }, [isVietQrPaid]);

  // Poll dynamic VietQR status every 3s while PENDING/INITIATED
  useEffect(() => {
    if (
      !vietQrState ||
      isVietQrPaid ||
      (vietQrState.status !== "PENDING" && vietQrState.status !== "INITIATED")
    ) {
      return;
    }

    let active = true;
    const poll = async () => {
      try {
        const res = await fetch(
          `/api/payments/${encodeURIComponent(vietQrState.paymentId)}?token=${encodeURIComponent(vietQrState.viewToken)}`,
          { credentials: "include" },
        );
        if (!res.ok || !active) return;
        const json = (await res.json().catch(() => ({}))) as {
          payment?: { status?: string };
        };
        const nextStatus = json.payment?.status;
        if (nextStatus && nextStatus !== vietQrState.status) {
          setVietQrState((prev) => (prev ? { ...prev, status: nextStatus } : null));
          if (nextStatus === "SUCCEEDED") {
            await onVietQrPaid(order.id);
          }
        }
      } catch {
        // Ignore transient poll errors
      }
    };

    const interval = window.setInterval(() => {
      void poll();
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [isVietQrPaid, onVietQrPaid, order.id, vietQrState]);

  const nonDebtAllocated = useMemo(
    () =>
      tenders
        .filter((t) => t.method !== "DEBT")
        .reduce((sum, t) => sum + Math.max(0, Math.round(toNumber(t.amount, 0))), 0),
    [tenders],
  );
  const hasDebtMethod = tenders.some((t) => t.method === "DEBT");
  const shortfall = Math.max(0, remainingDue - nonDebtAllocated);
  const changeAmount = Math.max(0, nonDebtAllocated - remainingDue);
  const needsCustomerForDebt = hasDebtMethod || shortfall > 0;

  const canConfirm =
    !submitting &&
    (!needsCustomerForDebt || Boolean(realCustomerId)) &&
    (hasDebtMethod || nonDebtAllocated >= remainingDue);

  const quickDenominations = useMemo(() => buildQuickDenominations(remainingDue), [remainingDue]);

  function updateTender(rowId: string, patch: Partial<TenderRow>) {
    setError(null);
    setTenders((prev) =>
      prev.map((row) => (row.rowId === rowId ? { ...row, ...patch } : row)),
    );
  }

  function addTenderRow() {
    const nextAmount = Math.max(0, remainingDue - nonDebtAllocated);
    const usedMethods = new Set(tenders.map((t) => t.method));
    const nextMethod: PaymentMethod = !usedMethods.has("TRANSFER")
      ? "TRANSFER"
      : !usedMethods.has("CARD")
        ? "CARD"
        : "CASH";
    setTenders((prev) => [
      ...prev,
      { rowId: `t-${Date.now()}`, method: nextMethod, amount: nextAmount, reference: "" },
    ]);
  }

  function removeTenderRow(rowId: string) {
    setTenders((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.rowId !== rowId)));
  }

  async function handleCreateDynamicVietQr() {
    setError(null);
    const vietQrRow = tenders.find((t) => t.method === "VIETQR");
    const chargeAmount =
      vietQrRow && vietQrRow.amount > 0
        ? Math.min(remainingDue, Math.round(vietQrRow.amount))
        : remainingDue;

    if (chargeAmount <= 0) {
      setError("Đơn hàng không còn số dư để tạo mã VietQR.");
      return;
    }

    setCreatingQr(true);
    chimePlayedRef.current = false;
    try {
      const idempKey = `pos-vietqr-${order.id}-${chargeAmount}-${Date.now().toString(36)}`;
      const res = await fetch("/api/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          orderId: order.id,
          provider: "VIETQR",
          amount: chargeAmount,
          idempotencyKey: idempKey,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        payment?: { id: string; status: string; amount: number };
        qrCode?: string | null;
        vietQrImageUrl?: string | null;
        viewToken?: string;
        payUrl?: string | null;
        error?: string;
      };

      if (!res.ok || !body.payment) {
        setError(extractApiError(body, `Không thể tạo mã VietQR động (${res.status}).`));
        return;
      }

      const nextQrAmount = Math.round(toNumber(body.payment.amount, chargeAmount));
      setVietQrState({
        paymentId: body.payment.id,
        viewToken: body.viewToken ?? "",
        amount: nextQrAmount,
        qrCode: body.qrCode ?? null,
        vietQrImageUrl: body.vietQrImageUrl ?? null,
        payUrl: body.payUrl ?? null,
        status: body.payment.status,
      });

      const bankId = process.env.NEXT_PUBLIC_VIETQR_BANK_ID?.trim();
      const accountNo = process.env.NEXT_PUBLIC_VIETQR_ACCOUNT_NO?.trim();
      const accountName = process.env.NEXT_PUBLIC_VIETQR_ACCOUNT_NAME?.trim();
      const bankLabel = [bankId, accountNo, accountName].filter(Boolean).join(" · ") || "VietQR 24/7";
      const paymentRef = `POS${order.id.replace(/-/g, "").slice(0, 8).toUpperCase()}`;

      void broadcastDisplayMode("PAYMENT", {
        qrUrl: body.vietQrImageUrl ?? null,
        paymentRef,
        bankAccountLabel: bankLabel,
        amount: nextQrAmount,
      });
    } catch {
      setError("Không thể kết nối máy chủ để tạo mã VietQR.");
    } finally {
      setCreatingQr(false);
    }
  }

  async function executeCheckout(overrideToken?: string) {
    setError(null);

    if (needsCustomerForDebt && !realCustomerId) {
      setError("Thanh toán công nợ / trả thiếu bắt buộc chọn khách hàng (không dùng Khách lẻ).");
      return;
    }
    if (!hasDebtMethod && nonDebtAllocated < remainingDue) {
      setError(`Số tiền thu còn thiếu ${formatVnd(remainingDue - nonDebtAllocated)}.`);
      return;
    }

    const orderDiscount = buildDraftDiscountInput(draft);
    const surcharge = Math.max(0, Math.round(toNumber(draft?.surcharge, 0)));
    const promoCode = draft?.promoCode?.trim() || null;

    const paymentsPayload = tenders
      .map((t) => ({
        method: t.method,
        amount:
          t.method === "DEBT"
            ? Math.max(0, remainingDue - nonDebtAllocated)
            : Math.max(0, Math.round(toNumber(t.amount, 0))),
        ...(t.reference.trim() ? { reference: t.reference.trim() } : {}),
      }))
      .filter((t) => t.method === "DEBT" || t.amount > 0);

    const requestBody = {
      payments:
        paymentsPayload.length > 0
          ? paymentsPayload
          : [{ method: "CASH" as PaymentMethod, amount: 0 }],
      customerId: realCustomerId,
      orderDiscount,
      surcharge,
      ...(effectivePointsToRedeem > 0 ? { pointsToRedeem: effectivePointsToRedeem } : {}),
      ...(promoCode ? { promoCode } : { clearPromo: true }),
      ...(order.version !== undefined ? { expectedVersion: order.version } : {}),
      ...(overrideToken ? { overrideToken } : {}),
      ...(confirmOverCreditLimit ? { confirmOverCreditLimit: true } : {}),
      note: draft?.note?.trim() || undefined,
    };

    const sig = JSON.stringify({
      orderId: order.id,
      version: order.version,
      payments: requestBody.payments,
      customerId: realCustomerId,
      orderDiscount,
      surcharge,
      pointsToRedeem: effectivePointsToRedeem,
      promoCode,
      overrideToken: Boolean(overrideToken),
      confirmOverCreditLimit,
    });
    if (!idempotencyRef.current || idempotencyRef.current.sig !== sig) {
      idempotencyRef.current = { sig, key: createClientUuid() };
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/pos/orders/${encodeURIComponent(order.id)}/checkout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyRef.current.key,
        },
        credentials: "include",
        body: JSON.stringify(requestBody),
      });

      const body = (await res.json().catch(() => ({}))) as {
        data?: { order?: PosOrder; changeAmount?: number; collectedAmount?: number; debtAmount?: number };
        order?: PosOrder;
        changeAmount?: number;
        error?: unknown;
        code?: string;
      };

      if (!res.ok) {
        const code = extractApiCode(body);
        if (res.status === 409 && code === "CREDIT_LIMIT_EXCEEDED") {
          setCreditLimitExceeded(true);
          setError(extractApiError(body, "Khách hàng vượt hạn mức công nợ."));
          return;
        }
        if (res.status === 403 && code === "OVERRIDE_REQUIRED") {
          onRequestOverride({
            action: "DISCOUNT_OVERRIDE",
            resourceType: "Order",
            resourceId: order.id,
            title: "Phê duyệt giảm giá hóa đơn",
            description: "Áp dụng chiết khấu thủ công vượt quyền cần mã PIN hoặc mật khẩu Quản lý.",
            defaultReason: "Giảm giá hóa đơn tại quầy POS",
            branchId,
            onApproved: async (token) => {
              await executeCheckout(token);
            },
          });
          return;
        }
        setError(extractApiError(body, `Thanh toán thất bại (${res.status}).`));
        return;
      }

      const updatedOrder = body.data?.order ?? body.order ?? {
        ...order,
        paymentStatus: shortfall > 0 ? (nonDebtAllocated > 0 ? "PARTIAL" : "UNPAID") : "PAID",
        status: shortfall === 0 ? "COMPLETED" : order.status,
        totalAmount: payableAfterPoints,
        pointsRedeemed: existingPointsRedeemed + effectivePointsToRedeem,
        pointsDiscount: appliedPointsDiscount,
      };
      const serverChange = toNumber(body.data?.changeAmount ?? body.changeAmount, changeAmount);

      onCheckoutSuccess({
        order: updatedOrder,
        paidAmount: nonDebtAllocated,
        changeAmount: serverChange,
        isDebt: hasDebtMethod || shortfall > 0,
      });
    } catch {
      setError("Không thể kết nối máy chủ để hoàn tất thanh toán.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="checkout-modal-title"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/55 p-3 sm:p-5 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="grid max-h-[92vh] w-full max-w-5xl grid-cols-1 lg:grid-cols-[1fr_440px] overflow-y-auto lg:overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Left: Order Summary & Pricing Breakdown */}
        <div className="flex min-h-0 flex-col p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-[11px] font-black uppercase tracking-wider text-[#0066cc]">
                Thanh toán đa phương thức
              </div>
              <h2 id="checkout-modal-title" className="mt-0.5 text-xl font-black text-slate-900">
                #{order.id.slice(0, 8).toUpperCase()}
              </h2>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs font-bold text-slate-700">
                <span className="rounded-md bg-slate-100 px-2 py-0.5">
                  {getOrderLocationLabel(order, draft?.mode)}
                </span>
                <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[#0066cc]">
                  {activeCustomer.name}
                </span>
              </div>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-xl bg-slate-100 p-2 text-slate-600 hover:bg-slate-200"
              aria-label="Đóng thanh toán"
            >
              <X size={18} />
            </button>
          </div>

          {/* Itemized list */}
          <div className="mt-4 min-h-0 flex-1 overflow-y-auto border-y border-slate-100 py-2">
            <table className="w-full text-left text-xs">
              <thead className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="py-2">Món</th>
                  <th className="py-2 text-center">SL</th>
                  <th className="py-2 text-right">Đ.Giá</th>
                  <th className="py-2 text-right">T.Tiền</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(order.items ?? [])
                  .filter((item) => item.status !== "CANCELLED")
                  .map((item) => {
                    const unitPrice = toNumber(item.unitPrice ?? item.variant?.price, 0);
                    return (
                      <tr key={item.id}>
                        <td className="py-2.5 pr-2 font-bold text-slate-800">
                          {item.variant?.product?.name ?? "Sản phẩm"}
                          {item.variant?.name ? ` (${item.variant.name})` : ""}
                          {item.itemModifiers && item.itemModifiers.length > 0 && (
                            <div className="text-[10px] font-semibold text-emerald-700">
                              + {item.itemModifiers.map((m) => m.nameSnapshot).join(", ")}
                            </div>
                          )}
                          {item.note && (
                            <div className="text-[10px] font-medium text-amber-700">{item.note}</div>
                          )}
                        </td>
                        <td className="py-2.5 text-center font-bold">
                          {formatQty(item.quantity)}
                          {item.variant?.product?.allowDecimalQty
                            ? ` ${item.variant.product.unit || "kg"}`
                            : ""}
                        </td>
                        <td className="py-2.5 text-right text-slate-600">{formatVnd(unitPrice)}</td>
                        <td className="py-2.5 text-right font-black text-slate-900">
                          {formatVnd(Math.round(item.quantity * unitPrice))}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>

          {/* Canonical Pricing Breakdown */}
          <div className="mt-3 space-y-1 text-xs">
            <div className="flex justify-between text-slate-600">
              <span>Tạm tính</span>
              <span className="font-bold text-slate-800">
                {formatVnd(pricingPreview.pricing.subtotal)}
              </span>
            </div>
            {pricingPreview.pricing.promotionDiscount > 0 && (
              <div className="flex justify-between text-emerald-700 font-semibold">
                <span>Khuyến mại</span>
                <span>-{formatVnd(pricingPreview.pricing.promotionDiscount)}</span>
              </div>
            )}
            {pricingPreview.pricing.orderDiscountAmount > 0 && (
              <div className="flex justify-between text-rose-600 font-semibold">
                <span>Giảm giá HĐ</span>
                <span>-{formatVnd(pricingPreview.pricing.orderDiscountAmount)}</span>
              </div>
            )}
            {pricingPreview.pricing.serviceChargeAmount > 0 && (
              <div className="flex justify-between text-slate-600">
                <span>Phí phục vụ</span>
                <span className="font-bold text-slate-800">
                  {formatVnd(pricingPreview.pricing.serviceChargeAmount)}
                </span>
              </div>
            )}
            <div className="flex justify-between text-slate-600">
              <span>
                Thuế VAT {pricingPreview.pricing.taxInclusive ? "(đã gồm)" : "(chưa gồm)"}
              </span>
              <span className="font-bold text-slate-800">
                {formatVnd(pricingPreview.pricing.taxTotal)}
              </span>
            </div>
            {pricingPreview.pricing.surcharge > 0 && (
              <div className="flex justify-between text-slate-600">
                <span>Phụ thu</span>
                <span className="font-bold text-slate-800">
                  {formatVnd(pricingPreview.pricing.surcharge)}
                </span>
              </div>
            )}
            {appliedPointsDiscount > 0 && (
              <div className="flex justify-between text-indigo-700 font-bold">
                <span>
                  Đổi điểm tích lũy
                  {effectivePointsToRedeem > 0
                    ? ` (${effectivePointsToRedeem} điểm)`
                    : existingPointsRedeemed > 0
                      ? ` (${existingPointsRedeemed} điểm)`
                      : ""}
                </span>
                <span>-{formatVnd(appliedPointsDiscount)}</span>
              </div>
            )}
            {alreadyPaid > 0 && (
              <div className="flex justify-between text-emerald-700 font-bold">
                <span>Đã thanh toán trước</span>
                <span>-{formatVnd(alreadyPaid)}</span>
              </div>
            )}
            <div className="flex items-end justify-between border-t border-slate-200 pt-2.5">
              <span className="text-xs font-black uppercase tracking-wider text-slate-600">
                Còn phải thu
              </span>
              <span className="text-2xl font-black text-[#0066cc]">
                {formatVnd(remainingDue)}
              </span>
            </div>
          </div>
        </div>

        {/* Right: Multi-Tender Allocation + Dynamic VietQR */}
        <div className="flex min-h-0 flex-col border-t lg:border-t-0 lg:border-l border-slate-200 bg-slate-50 p-5">
          {/* Dynamic VietQR Live Panel */}
          {vietQrState ? (
            <div className="flex flex-1 flex-col items-center justify-center space-y-3 text-center">
              {isVietQrPaid ? (
                <div className="w-full rounded-2xl border border-emerald-200 bg-emerald-50 p-5 space-y-2">
                  <CheckCircle2 size={44} className="mx-auto text-emerald-600" />
                  <div className="text-base font-black text-emerald-900">
                    Đã nhận thanh toán VietQR!
                  </div>
                  <div className="text-sm font-bold text-emerald-800">
                    {formatVnd(vietQrState.amount)}
                  </div>
                  <div className="pt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenPreBill(order.id)}
                      className="flex-1 rounded-xl border border-emerald-300 bg-white py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                    >
                      In hóa đơn
                    </button>
                    <button
                      type="button"
                      onClick={onClose}
                      className="flex-1 rounded-xl bg-emerald-600 py-2 text-xs font-black text-white hover:bg-emerald-700"
                    >
                      Hoàn tất
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="text-xs font-black uppercase tracking-wider text-[#0066cc]">
                    Quét VietQR động · Tự động xác nhận
                  </div>
                  <div className="text-xl font-black text-slate-900">
                    {formatVnd(vietQrState.amount)}
                  </div>
                  {vietQrState.vietQrImageUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={vietQrState.vietQrImageUrl}
                      alt={`VietQR ${formatVnd(vietQrState.amount)}`}
                      className="w-56 max-w-full rounded-xl border border-slate-200 bg-white p-2 shadow-sm"
                    />
                  ) : (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs font-semibold text-amber-900">
                      Không tải được ảnh VietQR. Vui lòng dùng mã payload bên dưới.
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {vietQrState.qrCode && (
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(vietQrState.qrCode!);
                          setCopiedNotice(true);
                          window.setTimeout(() => setCopiedNotice(false), 2000);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                      >
                        <Copy size={13} />
                        <span>{copiedNotice ? "Đã sao chép!" : "Sao chép mã QR"}</span>
                      </button>
                    )}
                    {vietQrState.payUrl && (
                      <a
                        href={vietQrState.payUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-bold text-[#0066cc] hover:bg-blue-100"
                      >
                        <ExternalLink size={13} />
                        <span>Mở trang /pay</span>
                      </a>
                    )}
                  </div>

                  <div className="text-[11px] font-semibold text-slate-500">
                    Đang chờ ngân hàng báo có (tự động kiểm tra mỗi 3 giây)...
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setVietQrState(null);
                      void broadcastDisplayMode("CART");
                    }}
                    className="mt-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    Quay lại chọn phương thức khác
                  </button>
                </>
              )}
            </div>
          ) : (
            <>
              {/* Loyalty Points Redemption Card (G2) */}
              {canRedeemPoints && (
                <div className="mb-3 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-black text-indigo-900">
                      <Gift size={14} className="text-indigo-600" />
                      <span>Đổi điểm tích lũy</span>
                    </div>
                    <span className="rounded-md bg-white px-2 py-0.5 text-[11px] font-black text-indigo-700 border border-indigo-200">
                      Có {activeCustomer.points.toLocaleString("vi-VN")} điểm
                    </span>
                  </div>

                  <div className="text-[11px] font-semibold text-indigo-800">
                    1 điểm = {formatVnd(loyaltyConfig.redeemVndPerPoint)} · Tối đa{" "}
                    <span className="font-black">{maxRedeemablePoints.toLocaleString("vi-VN")} điểm</span>{" "}
                    ({formatVnd(maxRedeemableAmount)} — {loyaltyConfig.maxRedeemPct}% hóa đơn)
                  </div>

                  <div className="flex items-center gap-1.5">
                    <input
                      aria-label="Số điểm muốn đổi"
                      type="number"
                      min={0}
                      max={maxRedeemablePoints}
                      step={1}
                      value={effectivePointsToRedeem === 0 ? "" : effectivePointsToRedeem}
                      placeholder="Nhập điểm đổi..."
                      onChange={(e) =>
                        applyPointsChange(parseNonNegativeNumber(e.target.value))
                      }
                      className="h-8 min-w-0 flex-1 rounded-lg border border-indigo-300 bg-white px-2.5 text-xs font-black text-slate-900 focus:border-[#0066cc] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={maxRedeemablePoints <= 0}
                      onClick={() => applyPointsChange(maxRedeemablePoints)}
                      className="h-8 shrink-0 rounded-lg bg-indigo-600 px-2.5 text-[11px] font-black text-white hover:bg-indigo-700 disabled:opacity-45"
                    >
                      Dùng tối đa
                    </button>
                    {effectivePointsToRedeem > 0 && (
                      <button
                        type="button"
                        onClick={() => applyPointsChange(0)}
                        className="h-8 shrink-0 rounded-lg border border-indigo-300 bg-white px-2.5 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100"
                      >
                        Bỏ dùng
                      </button>
                    )}
                  </div>

                  {previewPointsDiscount > 0 && (
                    <div className="flex items-center justify-between text-xs font-black text-indigo-900">
                      <span>Giảm từ đổi điểm:</span>
                      <span>-{formatVnd(previewPointsDiscount)}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Quick Method Pills (updates single active row or adds method) */}
              <div className="flex items-center justify-between">
                <div className="text-xs font-black uppercase tracking-wider text-slate-600">
                  Phân bổ thanh toán
                </div>
                <button
                  type="button"
                  onClick={addTenderRow}
                  className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-[#0066cc] hover:bg-blue-100"
                >
                  <Plus size={13} />
                  <span>Thêm phương thức</span>
                </button>
              </div>

              {/* Tender Rows */}
              <div className="mt-2.5 space-y-2 max-h-56 overflow-y-auto pr-0.5">
                {tenders.map((row, idx) => (
                  <div
                    key={row.rowId}
                    className="rounded-xl border border-slate-200 bg-white p-2.5 space-y-2 shadow-2xs"
                  >
                    <div className="flex items-center gap-1.5">
                      <select
                        aria-label={`Phương thức thanh toán ${idx + 1}`}
                        value={row.method}
                        onChange={(e) => {
                          const nextMethod = e.target.value as PaymentMethod;
                          updateTender(row.rowId, {
                            method: nextMethod,
                            ...(nextMethod === "DEBT" ? { amount: 0 } : {}),
                          });
                        }}
                        className="h-9 flex-1 rounded-lg border border-slate-300 bg-slate-50 px-2 text-xs font-bold text-slate-900"
                      >
                        {TENDER_METHODS.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>

                      {row.method !== "DEBT" && (
                        <input
                          aria-label={`Số tiền ${idx + 1}`}
                          type="number"
                          min={0}
                          value={row.amount === 0 ? "" : row.amount}
                          placeholder="0"
                          onChange={(e) =>
                            updateTender(row.rowId, {
                              amount: parseNonNegativeNumber(e.target.value),
                            })
                          }
                          className="h-9 w-32 rounded-lg border border-slate-300 bg-white px-2.5 text-right text-sm font-black text-slate-900 focus:border-[#0066cc]"
                        />
                      )}

                      {tenders.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeTenderRow(row.rowId)}
                          aria-label="Xóa dòng thanh toán"
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>

                    {row.method !== "CASH" && row.method !== "DEBT" && (
                      <input
                        value={row.reference}
                        onChange={(e) =>
                          updateTender(row.rowId, { reference: e.target.value })
                        }
                        placeholder="Mã giao dịch / tham chiếu (không bắt buộc)"
                        className="h-8 w-full rounded-lg border border-slate-200 px-2.5 text-[11px] font-medium text-slate-700"
                      />
                    )}
                  </div>
                ))}
              </div>

              {/* Quick cash denominations for first non-debt row */}
              {tenders[0] && tenders[0].method !== "DEBT" && (
                <div className="mt-2.5 grid grid-cols-4 gap-1.5">
                  {quickDenominations.map((val) => (
                    <button
                      key={`denom-${val}`}
                      type="button"
                      onClick={() => updateTender(tenders[0]!.rowId, { amount: val })}
                      className="h-8 rounded-lg border border-slate-200 bg-white text-[11px] font-bold text-slate-700 hover:border-[#0066cc] hover:text-[#0066cc] transition"
                    >
                      {val === remainingDue ? "Đủ tiền" : formatVnd(val)}
                    </button>
                  ))}
                </div>
              )}

              {/* Customer enforcement when DEBT / partial */}
              {needsCustomerForDebt && (
                <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-2.5 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-black text-amber-900">
                    <UserRound size={13} />
                    <span>Bắt buộc chọn khách hàng khi ghi nợ / thu thiếu</span>
                  </div>
                  <select
                    aria-label="Chọn khách hàng ghi nợ"
                    value={selectedCustomerId}
                    onChange={(e) => {
                      setPointsToRedeemRaw(0);
                      onSelectCustomerId(e.target.value);
                    }}
                    className="h-9 w-full rounded-lg border border-amber-300 bg-white px-2.5 text-xs font-bold text-slate-900"
                  >
                    {customerList.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {c.phone ? ` · ${c.phone}` : ""}
                        {c.id === WALKIN_CUSTOMER.id ? " (Không thể ghi nợ)" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Live Paid / Remaining / Change Box */}
              <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3 space-y-1 text-xs">
                <div className="flex justify-between font-semibold text-slate-600">
                  <span>Còn phải thu</span>
                  <span className="font-bold text-slate-900">{formatVnd(remainingDue)}</span>
                </div>
                <div className="flex justify-between font-semibold text-slate-600">
                  <span>Đã thu</span>
                  <span className="font-bold text-slate-900">{formatVnd(nonDebtAllocated)}</span>
                </div>
                <div className="flex justify-between border-t border-slate-100 pt-1.5 text-sm font-black">
                  {shortfall > 0 ? (
                    <>
                      <span className={hasDebtMethod ? "text-amber-700" : "text-rose-600"}>
                        {hasDebtMethod ? "Ghi công nợ" : "Còn lại"}
                      </span>
                      <span className={hasDebtMethod ? "text-amber-700" : "text-rose-600"}>
                        {formatVnd(shortfall)}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="text-emerald-700">Tiền thừa</span>
                      <span className="text-emerald-700">{formatVnd(changeAmount)}</span>
                    </>
                  )}
                </div>
              </div>

              {creditLimitExceeded && (
                <label className="mt-2.5 flex cursor-pointer items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
                  <input
                    type="checkbox"
                    checked={confirmOverCreditLimit}
                    onChange={(e) => {
                      setConfirmOverCreditLimit(e.target.checked);
                      if (e.target.checked) setError(null);
                    }}
                  />
                  <span>Xác nhận cho phép ghi nợ vượt hạn mức của khách hàng</span>
                </label>
              )}

              {error && (
                <div
                  role="alert"
                  className="mt-2.5 flex items-start gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700"
                >
                  <AlertCircle size={14} className="mt-0.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {/* Dynamic VietQR trigger + Pre-bill + Confirm */}
              <div className="mt-auto pt-4 space-y-2">
                {remainingDue > 0 && (
                  <button
                    type="button"
                    disabled={creatingQr || submitting}
                    onClick={() => void handleCreateDynamicVietQr()}
                    className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-blue-300 bg-blue-50 text-xs font-black text-[#0066cc] hover:bg-blue-100 disabled:opacity-45 transition"
                  >
                    <QrCode size={15} />
                    <span>{creatingQr ? "Đang tạo mã QR..." : "Hiển thị VietQR động (tự báo có)"}</span>
                  </button>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => onOpenPreBill(order.id)}
                    className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800 hover:bg-slate-100 transition"
                  >
                    <Printer size={15} />
                    <span>In tạm tính</span>
                  </button>
                  <button
                    type="button"
                    disabled={!canConfirm}
                    onClick={() => void executeCheckout()}
                    className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-[#0066cc] text-sm font-black text-white hover:bg-[#0052a3] disabled:opacity-45 transition shadow-xs"
                  >
                    <span>{submitting ? "Đang xử lý..." : "Xác nhận thu"}</span>
                  </button>
                </div>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setEInvoiceOpen(true)}
                  className="flex h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700 hover:border-[#0066cc] hover:text-[#0066cc] transition"
                >
                  <FileCheck2 size={14} />
                  <span>Xuất Hóa đơn điện tử (HĐĐT)</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
      <EInvoiceModal
        open={eInvoiceOpen}
        orderId={order.id}
        defaultBuyerName={
          activeCustomer.id !== WALKIN_CUSTOMER.id ? activeCustomer.name : "Khách lẻ"
        }
        onClose={() => setEInvoiceOpen(false)}
      />
    </div>
  );
}
