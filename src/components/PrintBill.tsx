"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, FlaskConical, Printer, Wifi, X } from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";
import {
  DEFAULT_PRINT_TEMPLATES,
  type PrintTemplateConfig,
} from "@/lib/print/templates";

export type BillPrintMode = "BILL" | "KITCHEN_DOCKET" | "KITCHEN_VOID" | "TABLE_TRANSFER";
export type BillPrintType = "PRE_BILL" | "RECEIPT" | "REPRINT" | "KITCHEN_VOID";
type StationKey = "HOT" | "COLD" | "BAR";
type StationFilter = "ALL" | StationKey;

const STATION_META: Record<StationKey, { title: string; pillLabel: string }> = {
  HOT: { title: "BẾP NÓNG", pillLabel: "Bếp nóng (HOT)" },
  COLD: { title: "BẾP LẠNH", pillLabel: "Bếp lạnh (COLD)" },
  BAR: { title: "QUẦY BAR", pillLabel: "Quầy bar (BAR)" },
};

const STATION_ORDER: readonly StationKey[] = ["HOT", "COLD", "BAR"];

function normalizeStationKey(raw: string | null | undefined): StationKey {
  const upper = (raw ?? "").trim().toUpperCase();
  if (upper === "COLD") return "COLD";
  if (upper === "BAR") return "BAR";
  return "HOT";
}

function formatBillQty(q: number): string {
  const safe = Math.max(0, toNumber(q, 0));
  if (!Number.isFinite(safe)) return "0";
  return Number.isInteger(safe) ? String(safe) : Number(safe.toFixed(3)).toString();
}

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
  pointsDiscount?: number;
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
  fromTableName?: string;
  toTableName?: string;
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
    process.env.NEXT_PUBLIC_VIETQR_ACCOUNT_NAME?.trim() || "POSMANGEMENT",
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

type ConfiguredPrinterInfo = {
  id: string;
  name: string;
  station: "HOT" | "COLD" | "BAR" | "CASHIER";
  mode: "BROWSER" | "ESCPOS_BRIDGE";
  bridgeUrl?: string | null;
  paperWidth: number;
};

type BridgeDispatchJob = {
  ok: boolean;
  simulated: boolean;
  driver: string;
  station: string;
  printerName: string;
  jobId: string;
  byteLength: number;
  previewText: string;
  error?: string;
};

export function PrintBill({
  orderId,
  tableName,
  items,
  totalAmount,
  subtotal,
  promotionDiscount,
  pointsDiscount,
  discount,
  serviceCharge,
  surcharge,
  tax,
  taxInclusive,
  paidAmount,
  changeAmount,
  paymentStatus,
  createdAt,
  onClose,
  mode = "BILL",
  printType,
  branchName,
  cashierName,
  customerName,
  fromTableName,
  toTableName,
  orderVersion,
  hasUnsavedDraftChanges = false,
  voidReasonLabel,
  enableAuditLog = true,
  initialPrintSeq = null,
  beforePrint,
  onOverrideRequired,
  onPrintLogged,
}: PrintBillProps) {
  const billRef = useRef<HTMLDivElement>(null);
  const [printError, setPrintError] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const [printSeq, setPrintSeq] = useState<number | null>(initialPrintSeq);
  const [readyAfterPopupBlock, setReadyAfterPopupBlock] = useState(false);
  const [stationFilter, setStationFilter] = useState<StationFilter>("ALL");
  const [fallbackTimestamp] = useState<string>(() => new Date().toISOString());
  const [configuredPrinters, setConfiguredPrinters] = useState<ConfiguredPrinterInfo[]>([]);
  const [bridgeDispatching, setBridgeDispatching] = useState(false);
  const [bridgeSandbox, setBridgeSandbox] = useState(true);
  const [bridgeJobs, setBridgeJobs] = useState<BridgeDispatchJob[]>([]);
  const [bridgePreviewOpen, setBridgePreviewOpen] = useState(false);
  const [templates, setTemplates] = useState<PrintTemplateConfig[]>([...DEFAULT_PRINT_TEMPLATES]);

  useEffect(() => {
    let alive = true;
    fetch("/api/pos/printers", { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { printers?: ConfiguredPrinterInfo[]; templates?: PrintTemplateConfig[] } | null) => {
        if (!alive || !body) return;
        if (Array.isArray(body.templates) && body.templates.length > 0) {
          setTemplates(body.templates);
        }
        if (!Array.isArray(body.printers)) return;
        setConfiguredPrinters(body.printers);
        const hasLiveHttpBridge = body.printers.some(
          (p) =>
            p.mode === "ESCPOS_BRIDGE" &&
            p.bridgeUrl &&
            !p.bridgeUrl.trim().toLowerCase().startsWith("sandbox://"),
        );
        if (hasLiveHttpBridge) {
          setBridgeSandbox(false);
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const safeOrderId = String(orderId || "DONHANG");
  const shortOrderCode = safeOrderId.slice(0, 8).toUpperCase();
  const isPaid = paymentStatus === "PAID";
  const effectivePrintType: BillPrintType =
    printType ??
    (mode === "KITCHEN_VOID" ? "KITCHEN_VOID" : isPaid ? "RECEIPT" : "PRE_BILL");

  const normalizedItems = (items ?? []).map((item) => {
    const qty = Math.max(0, Number(toNumber(item.quantity, 0).toFixed(3)));
    const price = Math.max(0, toNumber(item.price, 0));
    return {
      name: item.name || "Sản phẩm",
      quantity: qty,
      price,
      lineTotal: Math.round(qty * price),
      note: item.note ?? null,
      course: item.course ?? 1,
      holdState: item.holdState ?? "NONE",
      seatLabel: item.seatLabel ?? null,
      station: item.station ?? null,
      stationKey: normalizeStationKey(item.station),
    };
  });

  const stationCounts: Record<StationKey, number> = {
    HOT: normalizedItems.filter((i) => i.stationKey === "HOT").length,
    COLD: normalizedItems.filter((i) => i.stationKey === "COLD").length,
    BAR: normalizedItems.filter((i) => i.stationKey === "BAR").length,
  };

  const stationTicketGroups = STATION_ORDER.filter((key) =>
    stationFilter === "ALL" ? true : stationFilter === key,
  )
    .map((key) => ({
      stationKey: key,
      stationTitle: STATION_META[key].title,
      items: normalizedItems.filter((i) => i.stationKey === key),
    }))
    .filter((group) => group.items.length > 0);

  const computedItemsSubtotal = normalizedItems.reduce((sum, item) => sum + item.lineTotal, 0);
  const displaySubtotal =
    subtotal !== undefined
      ? Math.max(0, toNumber(subtotal, computedItemsSubtotal))
      : computedItemsSubtotal;
  const displayPromoDiscount = Math.max(0, toNumber(promotionDiscount, 0));
  const displayPointsDiscount = Math.max(0, toNumber(pointsDiscount, 0));
  const displayDiscount = Math.max(0, toNumber(discount, 0));
  const displayServiceCharge = Math.max(0, toNumber(serviceCharge, 0));
  const displaySurcharge = Math.max(0, toNumber(surcharge, 0));
  const displayTax = Math.max(0, toNumber(tax, 0));
  const displayTotal = Math.max(
    0,
    toNumber(
      totalAmount,
      Math.max(
        0,
        displaySubtotal -
          displayPromoDiscount -
          displayDiscount -
          displayPointsDiscount +
          displayServiceCharge +
          displaySurcharge +
          (taxInclusive ? 0 : displayTax),
      ),
    ),
  );

  const hasPaidAmount = paidAmount !== undefined && Number.isFinite(toNumber(paidAmount, NaN));
  const displayPaidAmount = hasPaidAmount ? Math.max(0, toNumber(paidAmount, 0)) : 0;
  const displayChangeAmount =
    changeAmount !== undefined
      ? Math.max(0, toNumber(changeAmount, 0))
      : hasPaidAmount
        ? Math.max(0, displayPaidAmount - displayTotal)
        : 0;

  const activeTemplate =
    templates.find((t) =>
      mode === "KITCHEN_DOCKET" || mode === "KITCHEN_VOID"
        ? t.code === "KITCHEN_K80"
        : isPaid
          ? t.code === "INVOICE_K80"
          : t.code === "PRE_BILL_K80",
    ) ?? templates[0];

  const showQrOnBill = activeTemplate ? activeTemplate.showQrPayment : true;
  const vietQr =
    mode === "BILL" && !isPaid && showQrOnBill
      ? getVietQRConfig(displayTotal, safeOrderId)
      : null;

  const parsedDate = createdAt ? new Date(createdAt) : new Date(fallbackTimestamp);
  const validDate = Number.isNaN(parsedDate.getTime()) ? new Date(fallbackTimestamp) : parsedDate;
  const dateStr = validDate.toLocaleDateString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const timeStr = validDate.toLocaleTimeString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
  });

  const modalTitle =
    mode === "KITCHEN_DOCKET"
      ? `Phiếu bếp / bar #${shortOrderCode}`
      : mode === "KITCHEN_VOID"
        ? `Phiếu hủy món #${shortOrderCode}`
        : mode === "TABLE_TRANSFER"
          ? `Phiếu chuyển bàn #${shortOrderCode}`
          : isPaid
            ? `Hóa đơn thanh toán #${shortOrderCode}`
            : `Phiếu tạm tính #${shortOrderCode}`;

  const docHeading =
    mode === "KITCHEN_DOCKET"
      ? "PHIẾU CHẾ BIẾN BẾP / BAR"
      : mode === "KITCHEN_VOID"
        ? "PHIẾU HỦY MÓN BẾP"
        : mode === "TABLE_TRANSFER"
          ? "PHIẾU BÁO CHUYỂN BÀN"
          : isPaid
            ? "HÓA ĐƠN THANH TOÁN"
            : "PHIẾU TẠM TÍNH";

  function openPrintPopup(seqForTicket: number | null) {
    const printContent = billRef.current;
    if (!printContent) return;

    const w = window.open("", "_blank", "width=420,height=720");
    if (!w) {
      setReadyAfterPopupBlock(true);
      setPrintError(
        "Trình duyệt đang chặn cửa sổ in (popup). Vui lòng cho phép popup cho trang này rồi bấm Mở cửa sổ in.",
      );
      return;
    }
    setReadyAfterPopupBlock(false);

    // Ensure the latest server-assigned printSeq appears on the printed paper even before React finishes next paint
    let htmlBody = printContent.innerHTML;
    if (seqForTicket !== null && !htmlBody.includes(`Lần in #${seqForTicket}`)) {
      const seqBanner = `<div class="receipt-center" style="text-align:center;font-size:11px;font-weight:bold;margin-bottom:4px;">Lần in #${escapeHtml(String(seqForTicket))}</div>`;
      htmlBody = htmlBody.replace(
        `<div class="receipt-meta"`,
        `${seqBanner}<div class="receipt-meta"`,
      );
    }

    const safeTitle = escapeHtml(modalTitle);
    let hasPrinted = false;
    const triggerPrint = async () => {
      if (hasPrinted || w.closed) return;
      hasPrinted = true;
      try {
        await waitForWindowImages(w, 3000);
        if (w.closed) return;
        w.focus();
        w.print();
        w.onafterprint = () => {
          if (!w.closed) w.close();
        };
      } catch {
        // Ignore print dialog cancellation
      }
    };

    w.document.open();
    w.document.write(`<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle}</title>
  <style>
    @page { size: 80mm auto; margin: 0; }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: 'Courier New', Courier, monospace;
      width: 80mm;
      max-width: 80mm;
      margin: 0 auto;
      padding: 4mm;
      font-size: 12px;
      line-height: 1.4;
      color: #000;
      background: #fff;
    }
    .receipt-center { text-align: center; }
    .receipt-bold { font-weight: bold; }
    .receipt-divider { border-top: 1px dashed #000; margin: 8px 0; }
    .receipt-header h1 { font-size: 16px; margin-bottom: 2px; letter-spacing: 0.5px; }
    .receipt-header p { font-size: 11px; color: #222; }
    .receipt-meta { font-size: 11px; margin-bottom: 6px; }
    .receipt-row { display: flex; justify-content: space-between; gap: 8px; padding: 2px 0; }
    .receipt-table { width: 100%; border-collapse: collapse; font-size: 11px; table-layout: fixed; }
    .receipt-table th { text-align: left; padding: 4px 0; border-bottom: 1px solid #000; }
    .receipt-table td { padding: 4px 0; vertical-align: top; word-break: break-word; overflow-wrap: anywhere; }
    .col-name { width: 46%; }
    .col-qty { width: 12%; text-align: right !important; }
    .col-price { width: 20%; text-align: right !important; }
    .col-total { width: 22%; text-align: right !important; }
    .item-note { font-size: 10px; color: #333; margin-top: 2px; }
    .receipt-total-big { font-size: 14px; font-weight: bold; padding-top: 4px; }
    .receipt-badge { display: inline-block; border: 1px solid #000; padding: 2px 8px; font-size: 11px; font-weight: bold; margin-top: 6px; }
    .receipt-qr { margin-top: 10px; text-align: center; }
    .receipt-qr img { width: 52mm; max-width: 100%; height: auto; display: block; margin: 6px auto; }
    .receipt-qr p { font-size: 10px; color: #222; }
    .receipt-footer { margin-top: 10px; text-align: center; font-size: 10px; color: #333; }
    .kds-qty { font-size: 15px; font-weight: bold; }
    .kds-table { font-size: 15px; font-weight: bold; border: 1px solid #000; padding: 4px 8px; margin: 6px 0; text-align: center; }
    .void-box { border: 2px solid #000; padding: 6px; margin: 6px 0; font-weight: bold; text-align: center; }
    .transfer-box { border: 2px solid #000; padding: 8px; margin: 8px 0; font-size: 13px; font-weight: bold; text-align: center; }
    .station-ticket + .station-ticket { page-break-before: always; break-before: page; border-top: 2px dashed #000; padding-top: 8px; margin-top: 10px; }
    @media print {
      body { width: 80mm; margin: 0; padding: 2mm; }
    }
  </style>
</head>
<body>
  ${htmlBody}
</body>
</html>`);

    w.onload = () => {
      void triggerPrint();
    };
    w.document.close();

    // Safety fallback if onload already fired synchronously on document.close()
    window.setTimeout(() => {
      void triggerPrint();
    }, 250);
  }

  async function ensurePrintAuditLogged(
    overrideToken: string | undefined,
    onRetry: (token: string) => Promise<void>,
  ): Promise<{ ok: true; loggedSeq: number | null } | { ok: false }> {
    const shouldLogToServer =
      enableAuditLog && mode !== "KITCHEN_DOCKET" && mode !== "TABLE_TRANSFER";
    if (!shouldLogToServer) {
      return { ok: true, loggedSeq: printSeq };
    }

    let loggedSeq: number | null = printSeq;

    if (beforePrint) {
      const hookRes = await beforePrint(overrideToken);
      if (!hookRes.ok) {
        if (hookRes.overrideRequired && onOverrideRequired) {
          onOverrideRequired(onRetry);
          return { ok: false };
        }
        setPrintError(hookRes.error || "Không thể ghi nhận lượt in.");
        return { ok: false };
      }
      if (hookRes.printSeq !== undefined) {
        loggedSeq = hookRes.printSeq;
        setPrintSeq(hookRes.printSeq);
        onPrintLogged?.({ printSeq: hookRes.printSeq, printType: effectivePrintType });
      }
      return { ok: true, loggedSeq };
    }

    const res = await fetch(`/api/pos/orders/${encodeURIComponent(safeOrderId)}/print-bill`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        printType: effectivePrintType,
        ...(orderVersion !== undefined ? { expectedVersion: orderVersion } : {}),
        hasUnsavedDraftChanges,
        ...(overrideToken ? { overrideToken } : {}),
        ...(voidReasonLabel ? { reason: voidReasonLabel } : {}),
      }),
    });

    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
      printSeq?: number;
    };

    if (!res.ok) {
      if (res.status === 403 && body.code === "OVERRIDE_REQUIRED" && onOverrideRequired) {
        onOverrideRequired(onRetry);
        return { ok: false };
      }
      setPrintError(body.error || `Không thể in phiếu (${res.status}).`);
      return { ok: false };
    }

    if (typeof body.printSeq === "number") {
      loggedSeq = body.printSeq;
      setPrintSeq(body.printSeq);
      onPrintLogged?.({ printSeq: body.printSeq, printType: effectivePrintType });
    }
    return { ok: true, loggedSeq };
  }

  async function runPrintFlow(overrideToken?: string) {
    setPrintError(null);

    if (effectivePrintType === "PRE_BILL" && hasUnsavedDraftChanges) {
      setPrintError("Vui lòng gửi bếp / lưu các món nháp trước khi in phiếu tạm tính.");
      return;
    }

    if (readyAfterPopupBlock && !overrideToken) {
      openPrintPopup(printSeq);
      return;
    }

    setPrinting(true);
    try {
      const auditRes = await ensurePrintAuditLogged(overrideToken, async (token) => {
        await runPrintFlow(token);
      });
      if (!auditRes.ok) return;
      openPrintPopup(auditRes.loggedSeq);
    } catch {
      setPrintError("Không thể kết nối máy chủ để ghi nhận nhật ký in.");
    } finally {
      setPrinting(false);
    }
  }

  async function runBridgeDispatchFlow(overrideToken?: string) {
    setPrintError(null);

    if (effectivePrintType === "PRE_BILL" && hasUnsavedDraftChanges) {
      setPrintError("Vui lòng gửi bếp / lưu các món nháp trước khi in phiếu tạm tính.");
      return;
    }

    setBridgeDispatching(true);
    try {
      const auditRes = await ensurePrintAuditLogged(overrideToken, async (token) => {
        await runBridgeDispatchFlow(token);
      });
      if (!auditRes.ok) return;

      const res = await fetch("/api/pos/printers/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          orderId: safeOrderId,
          mode,
          printType: effectivePrintType,
          stationFilter,
          tableName,
          fromTableName,
          toTableName,
          voidReasonLabel,
          printSeq: auditRes.loggedSeq,
          items: normalizedItems.map((it) => ({
            name: it.name,
            quantity: it.quantity,
            price: it.price,
            note: it.note,
            course: it.course,
            holdState: it.holdState,
            seatLabel: it.seatLabel,
            station: it.station,
          })),
          subtotal: displaySubtotal,
          discount: displayDiscount,
          serviceCharge: displayServiceCharge,
          surcharge: displaySurcharge,
          tax: displayTax,
          taxInclusive: Boolean(taxInclusive),
          ...(hasPaidAmount ? { paidAmount: displayPaidAmount, changeAmount: displayChangeAmount } : {}),
          sandbox: bridgeSandbox,
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        hasBridgeFailure?: boolean;
        results?: BridgeDispatchJob[];
        error?: string;
      };
      if (!res.ok || !Array.isArray(body.results)) {
        setPrintError(body.error || "Không thể gửi lệnh in tới Print Bridge.");
        return;
      }

      setBridgeJobs(body.results);
      setBridgePreviewOpen(true);
      if (body.hasBridgeFailure) {
        const failed = body.results.find((j) => !j.ok);
        setPrintError(
          failed?.error ||
            "Không kết nối được LAN Print Bridge. Bạn có thể bấm 'In hóa đơn / phiếu' qua trình duyệt hoặc bật Sandbox.",
        );
      }
    } catch {
      setPrintError("Lỗi kết nối máy chủ khi gửi Print Bridge.");
    } finally {
      setBridgeDispatching(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="print-bill-title"
      className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full max-h-[90vh] flex flex-col overflow-hidden border border-slate-200">
        {/* Top bar */}
        <div className="no-print flex items-center justify-between border-b border-slate-200 px-5 py-3.5 bg-slate-50">
          <div className="min-w-0">
            <h2 id="print-bill-title" className="text-sm font-bold text-slate-900 truncate">
              {modalTitle}
            </h2>
            {printSeq !== null && (
              <span className="inline-block mt-0.5 rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-black text-[#0066cc]">
                Lần in #{printSeq}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng cửa sổ in hóa đơn"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200 hover:text-slate-900 transition"
          >
            <X size={18} />
          </button>
        </div>

        {/* Station Filter Pill Bar for Kitchen Docket (G4) */}
        {mode === "KITCHEN_DOCKET" && (
          <div className="no-print flex flex-wrap gap-1.5 border-b border-slate-200 bg-white px-4 py-2.5">
            <button
              type="button"
              onClick={() => setStationFilter("ALL")}
              className={`h-7 rounded-lg px-2.5 text-[11px] font-bold transition ${
                stationFilter === "ALL"
                  ? "bg-[#0066cc] text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              Tất cả trạm (tách phiếu) ({normalizedItems.length})
            </button>
            {STATION_ORDER.map((stKey) => {
              const count = stationCounts[stKey];
              return (
                <button
                  key={stKey}
                  type="button"
                  onClick={() => setStationFilter(stKey)}
                  className={`h-7 rounded-lg px-2.5 text-[11px] font-bold transition ${
                    stationFilter === stKey
                      ? "bg-[#0066cc] text-white"
                      : count === 0
                        ? "bg-slate-50 text-slate-400"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {STATION_META[stKey].pillLabel} ({count})
                </button>
              );
            })}
          </div>
        )}

        {/* Unsaved draft warning */}
        {effectivePrintType === "PRE_BILL" && hasUnsavedDraftChanges && (
          <div className="no-print mx-4 mt-3 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-bold text-amber-900">
            <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-600" />
            <span>
              Đơn hàng còn món nháp chưa báo bếp. Vui lòng bấm &ldquo;Báo bếp&rdquo; trước khi in
              phiếu tạm tính.
            </span>
          </div>
        )}

        {/* Receipt / Kitchen Docket (Per-Station Split) / Void Slip / Transfer Slip Preview */}
        <div className="flex-1 overflow-y-auto bg-white">
          <div
            ref={billRef}
            className="p-6 text-slate-950"
            style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: 12, lineHeight: 1.4 }}
          >
            {mode === "KITCHEN_DOCKET" ? (
              stationTicketGroups.length === 0 ? (
                <div className="py-10 text-center text-xs font-bold text-slate-500">
                  Không có món nào thuộc trạm đã chọn.
                </div>
              ) : (
                stationTicketGroups.map((group, groupIdx) => (
                  <div
                    key={group.stationKey}
                    className={`station-ticket ${
                      groupIdx > 0 ? "border-t-2 border-dashed border-slate-900 pt-3 mt-4" : ""
                    }`}
                  >
                    <div
                      className="receipt-center receipt-header"
                      style={{ textAlign: "center", marginBottom: 6 }}
                    >
                      <h1
                        className="receipt-bold"
                        style={{ fontSize: 15, fontWeight: "bold", marginBottom: 2 }}
                      >
                        {branchName || "POSmangement"}
                      </h1>
                    </div>

                    <div
                      className="receipt-divider"
                      style={{ borderTop: "1px dashed #000", margin: "6px 0" }}
                    />

                    <div
                      className="receipt-center receipt-bold"
                      style={{ textAlign: "center", fontWeight: "bold", fontSize: 14, marginBottom: 4 }}
                    >
                      PHIẾU CHẾ BIẾN — {group.stationTitle}
                    </div>

                    <div
                      className="kds-table"
                      style={{
                        fontSize: 15,
                        fontWeight: "bold",
                        border: "1px solid #000",
                        padding: "4px 8px",
                        margin: "6px 0",
                        textAlign: "center",
                      }}
                    >
                      {tableName || "Mang đi"}
                    </div>

                    <div className="receipt-meta" style={{ fontSize: 11, marginBottom: 6 }}>
                      <div
                        className="receipt-row"
                        style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}
                      >
                        <span>Số HĐ: #{shortOrderCode}</span>
                        <span>{timeStr}</span>
                      </div>
                      <div
                        className="receipt-row"
                        style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}
                      >
                        <span>Trạm: {group.stationTitle} ({group.stationKey})</span>
                        <span>Ngày: {dateStr}</span>
                      </div>
                      {cashierName && (
                        <div
                          className="receipt-row"
                          style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}
                        >
                          <span>Nhân viên: {cashierName}</span>
                          <span />
                        </div>
                      )}
                    </div>

                    <div
                      className="receipt-divider"
                      style={{ borderTop: "1px dashed #000", margin: "6px 0" }}
                    />

                    <div>
                      {group.items.map((item, idx) => (
                        <div
                          key={`${group.stationKey}-${item.name}-${idx}`}
                          style={{
                            padding: "6px 0",
                            borderBottom: idx < group.items.length - 1 ? "1px dotted #666" : "none",
                          }}
                        >
                          <div
                            className="receipt-row"
                            style={{ display: "flex", justifyContent: "space-between", gap: 8 }}
                          >
                            <span className="kds-qty" style={{ fontSize: 14, fontWeight: "bold" }}>
                              {formatBillQty(item.quantity)}x {item.name}
                            </span>
                            <span style={{ fontSize: 10, fontWeight: "bold" }}>
                              [{group.stationKey}]
                            </span>
                          </div>
                          {(item.course > 1 || item.holdState !== "NONE" || item.seatLabel) && (
                            <div style={{ fontSize: 10, marginTop: 2 }}>
                              {item.course > 1 ? `Món ${item.course} ` : ""}
                              {item.holdState === "HELD"
                                ? "[GIỮ MÓN] "
                                : item.holdState === "FIRED"
                                  ? "[RA MÓN] "
                                  : ""}
                              {item.seatLabel ? `Ghế: ${item.seatLabel}` : ""}
                            </div>
                          )}
                          {item.note && (
                            <div
                              className="item-note"
                              style={{ fontSize: 11, fontWeight: "bold", color: "#000", marginTop: 2 }}
                            >
                              * Ghi chú: {item.note}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>

                    <div
                      className="receipt-divider"
                      style={{ borderTop: "1px dashed #000", margin: "8px 0" }}
                    />
                    <div
                      className="receipt-footer"
                      style={{ textAlign: "center", fontSize: 10, color: "#333" }}
                    >
                      <p>Phiếu nội bộ {group.stationTitle} · POSmangement</p>
                    </div>
                  </div>
                ))
              )
            ) : (
              <>
                <div className="receipt-center receipt-header" style={{ textAlign: "center", marginBottom: 8 }}>
                  <h1 className="receipt-bold" style={{ fontSize: 16, fontWeight: "bold", marginBottom: 2 }}>
                    {branchName || activeTemplate?.storeTitle || "POSmangement"}
                  </h1>
                  <p style={{ fontSize: 11, color: "#333" }}>
                    {activeTemplate?.headerNote || "Hệ thống Quản lý Bán hàng F&B"}
                  </p>
                </div>

                <div className="receipt-divider" style={{ borderTop: "1px dashed #000", margin: "8px 0" }} />

                <div
                  className={`receipt-center receipt-bold ${
                    mode === "KITCHEN_VOID" || mode === "TABLE_TRANSFER" ? "void-box" : ""
                  }`}
                  style={{
                    textAlign: "center",
                    fontWeight: "bold",
                    fontSize: 14,
                    marginBottom: 6,
                    ...(mode === "KITCHEN_VOID" || mode === "TABLE_TRANSFER"
                      ? { border: "2px solid #000", padding: "6px 8px" }
                      : {}),
                  }}
                >
                  {docHeading}
                </div>

                {printSeq !== null && (
                  <div
                    className="receipt-center receipt-bold"
                    style={{ textAlign: "center", fontSize: 11, fontWeight: "bold", marginBottom: 4 }}
                  >
                    Lần in #{printSeq}
                  </div>
                )}

                {mode === "KITCHEN_VOID" && (
                  <div
                    className="kds-table"
                    style={{
                      fontSize: 15,
                      fontWeight: "bold",
                      border: "1px solid #000",
                      padding: "4px 8px",
                      margin: "6px 0",
                      textAlign: "center",
                    }}
                  >
                    {tableName || "Mang đi"}
                  </div>
                )}

                {mode === "TABLE_TRANSFER" && (
                  <div
                    className="transfer-box"
                    style={{
                      border: "2px solid #000",
                      padding: "8px",
                      margin: "8px 0",
                      fontSize: 13,
                      fontWeight: "bold",
                      textAlign: "center",
                    }}
                  >
                    TỪ BÀN: {fromTableName || "—"} {"  -->  "} ĐẾN BÀN:{" "}
                    {toTableName || tableName || "—"}
                  </div>
                )}

                <div className="receipt-meta" style={{ fontSize: 11, marginBottom: 6 }}>
                  <div className="receipt-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}>
                    <span>Số HĐ: #{shortOrderCode}</span>
                    <span>{timeStr}</span>
                  </div>
                  <div className="receipt-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}>
                    <span>
                      Khu vực: {mode === "TABLE_TRANSFER" ? toTableName || tableName || "—" : tableName || "Mang đi"}
                    </span>
                    <span>Ngày: {dateStr}</span>
                  </div>
                  {customerName && mode === "BILL" && (
                    <div className="receipt-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}>
                      <span>Khách: {customerName}</span>
                      {cashierName ? <span>TN: {cashierName}</span> : <span />}
                    </div>
                  )}
                  {(!customerName || mode !== "BILL") && cashierName && (
                    <div className="receipt-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}>
                      <span>Nhân viên: {cashierName}</span>
                      <span />
                    </div>
                  )}
                </div>

                <div className="receipt-divider" style={{ borderTop: "1px dashed #000", margin: "8px 0" }} />

                {/* Kitchen Void / Table Transfer Itemized List */}
                {mode === "KITCHEN_VOID" || mode === "TABLE_TRANSFER" ? (
                  <div>
                    {normalizedItems.map((item, idx) => (
                      <div
                        key={`${item.name}-${idx}`}
                        style={{
                          padding: "6px 0",
                          borderBottom: idx < normalizedItems.length - 1 ? "1px dotted #666" : "none",
                        }}
                      >
                        <div
                          className="receipt-row"
                          style={{ display: "flex", justifyContent: "space-between", gap: 8 }}
                        >
                          <span className="kds-qty" style={{ fontSize: 14, fontWeight: "bold" }}>
                            {mode === "KITCHEN_VOID"
                              ? `-${formatBillQty(item.quantity)}x`
                              : `${formatBillQty(item.quantity)}x`}{" "}
                            {item.name}
                          </span>
                          {item.station && (
                            <span style={{ fontSize: 10, fontWeight: "bold" }}>[{item.station}]</span>
                          )}
                        </div>
                        {(item.course > 1 || item.holdState !== "NONE" || item.seatLabel) && (
                          <div style={{ fontSize: 10, marginTop: 2 }}>
                            {item.course > 1 ? `Món ${item.course} ` : ""}
                            {item.holdState === "HELD"
                              ? "[GIỮ MÓN] "
                              : item.holdState === "FIRED"
                                ? "[RA MÓN] "
                                : ""}
                            {item.seatLabel ? `Ghế: ${item.seatLabel}` : ""}
                          </div>
                        )}
                        {item.note && (
                          <div
                            className="item-note"
                            style={{ fontSize: 11, fontWeight: "bold", color: "#000", marginTop: 2 }}
                          >
                            * Ghi chú: {item.note}
                          </div>
                        )}
                      </div>
                    ))}

                    {mode === "KITCHEN_VOID" && voidReasonLabel && (
                      <div
                        style={{
                          marginTop: 8,
                          padding: "6px",
                          border: "1px dashed #000",
                          fontSize: 11,
                          fontWeight: "bold",
                        }}
                      >
                        Lý do hủy: {voidReasonLabel}
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    <table
                      className="receipt-table"
                      style={{ width: "100%", borderCollapse: "collapse", fontSize: 11, tableLayout: "fixed" }}
                    >
                      <thead>
                        <tr>
                          <th
                            className="col-name"
                            style={{ textAlign: "left", padding: "4px 0", borderBottom: "1px solid #000", width: "46%" }}
                          >
                            Sản phẩm
                          </th>
                          <th
                            className="col-qty"
                            style={{ textAlign: "right", padding: "4px 0", borderBottom: "1px solid #000", width: "12%" }}
                          >
                            SL
                          </th>
                          <th
                            className="col-price"
                            style={{ textAlign: "right", padding: "4px 0", borderBottom: "1px solid #000", width: "20%" }}
                          >
                            Đ.Giá
                          </th>
                          <th
                            className="col-total"
                            style={{ textAlign: "right", padding: "4px 0", borderBottom: "1px solid #000", width: "22%" }}
                          >
                            T.Tiền
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {normalizedItems.map((item, idx) => (
                          <tr key={`${item.name}-${idx}`}>
                            <td
                              className="col-name"
                              style={{
                                padding: "4px 4px 4px 0",
                                verticalAlign: "top",
                                wordBreak: "break-word",
                                overflowWrap: "anywhere",
                              }}
                            >
                              <div>{item.name}</div>
                              {item.note && (
                                <div className="item-note" style={{ fontSize: 10, color: "#444", marginTop: 2 }}>
                                  ({item.note})
                                </div>
                              )}
                            </td>
                            <td className="col-qty" style={{ textAlign: "right", padding: "4px 0", verticalAlign: "top" }}>
                              {formatBillQty(item.quantity)}
                            </td>
                            <td className="col-price" style={{ textAlign: "right", padding: "4px 0", verticalAlign: "top" }}>
                              {Math.round(item.price).toLocaleString("vi-VN")}
                            </td>
                            <td className="col-total" style={{ textAlign: "right", padding: "4px 0", verticalAlign: "top" }}>
                              {Math.round(item.lineTotal).toLocaleString("vi-VN")}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>

                    <div className="receipt-divider" style={{ borderTop: "1px dashed #000", margin: "8px 0" }} />

                    <div style={{ fontSize: 12 }}>
                      <div className="receipt-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}>
                        <span>Tạm tính:</span>
                        <span>{formatVnd(displaySubtotal)}</span>
                      </div>
                      {displayPromoDiscount > 0 && (
                        <div className="receipt-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}>
                          <span>Khuyến mại:</span>
                          <span>-{formatVnd(displayPromoDiscount)}</span>
                        </div>
                      )}
                      {displayDiscount > 0 && (
                        <div className="receipt-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}>
                          <span>Chiết khấu:</span>
                          <span>-{formatVnd(displayDiscount)}</span>
                        </div>
                      )}
                      {displayPointsDiscount > 0 && (
                        <div className="receipt-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}>
                          <span>Đổi điểm tích lũy:</span>
                          <span>-{formatVnd(displayPointsDiscount)}</span>
                        </div>
                      )}
                      {displayServiceCharge > 0 && (
                        <div className="receipt-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}>
                          <span>Phí phục vụ:</span>
                          <span>{formatVnd(displayServiceCharge)}</span>
                        </div>
                      )}
                      {displaySurcharge > 0 && (
                        <div className="receipt-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}>
                          <span>Phụ thu:</span>
                          <span>{formatVnd(displaySurcharge)}</span>
                        </div>
                      )}
                      {displayTax > 0 && (
                        <div className="receipt-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}>
                          <span>{taxInclusive ? "Thuế VAT (đã gồm):" : "Thuế VAT:"}</span>
                          <span>{formatVnd(displayTax)}</span>
                        </div>
                      )}
                      <div
                        className="receipt-row receipt-total-big"
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          padding: "4px 0",
                          fontWeight: "bold",
                          fontSize: 14,
                        }}
                      >
                        <span>TỔNG THANH TOÁN:</span>
                        <span>{formatVnd(displayTotal)}</span>
                      </div>

                      {hasPaidAmount && (
                        <>
                          <div className="receipt-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}>
                            <span>Khách thanh toán:</span>
                            <span>{formatVnd(displayPaidAmount)}</span>
                          </div>
                          <div className="receipt-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}>
                            <span>Tiền thừa trả khách:</span>
                            <span>{formatVnd(displayChangeAmount)}</span>
                          </div>
                        </>
                      )}
                    </div>

                    {isPaid ? (
                      <div className="receipt-center" style={{ textAlign: "center", marginTop: 8 }}>
                        <span
                          className="receipt-badge"
                          style={{
                            display: "inline-block",
                            border: "1px solid #000",
                            padding: "2px 10px",
                            fontSize: 11,
                            fontWeight: "bold",
                          }}
                        >
                          ĐÃ THANH TOÁN
                        </span>
                      </div>
                    ) : vietQr ? (
                      <>
                        <div className="receipt-divider" style={{ borderTop: "1px dashed #000", margin: "8px 0" }} />
                        <div className="receipt-qr" style={{ textAlign: "center", marginTop: 8 }}>
                          <p style={{ fontSize: 11, fontWeight: "bold", marginBottom: 4 }}>
                            Quét mã VietQR để chuyển khoản
                          </p>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={vietQr.url}
                            alt={`Mã VietQR chuyển khoản ${formatVnd(displayTotal)}`}
                            style={{
                              width: "100%",
                              maxWidth: 200,
                              height: "auto",
                              margin: "6px auto",
                              display: "block",
                            }}
                          />
                          <p style={{ fontSize: 10, color: "#333" }}>
                            Số tiền: {formatVnd(displayTotal)} · Nội dung: TT Don {shortOrderCode}
                          </p>
                        </div>
                      </>
                    ) : null}
                  </>
                )}

                <div className="receipt-divider" style={{ borderTop: "1px dashed #000", margin: "10px 0" }} />

                <div className="receipt-footer" style={{ textAlign: "center", fontSize: 10, color: "#333" }}>
                  {mode === "BILL" ? (
                    <>
                      <p>{activeTemplate?.footerNote || "Cảm ơn quý khách đã sử dụng dịch vụ!"}</p>
                      <p>Hẹn gặp lại quý khách.</p>
                    </>
                  ) : mode === "TABLE_TRANSFER" ? (
                    <p>Phiếu báo chuyển bàn bếp/phục vụ · POSmangement</p>
                  ) : (
                    <p>{activeTemplate?.footerNote || "Phiếu nội bộ bếp/bar · POSmangement"}</p>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {bridgeJobs.length > 0 && (
          <div className="no-print mx-4 mb-2 rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5 space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-black text-emerald-900">
                <CheckCircle2 size={14} />
                Print Bridge: {bridgeJobs.filter((j) => j.ok).length}/{bridgeJobs.length} phiếu
                {bridgeJobs.some((j) => j.simulated) ? " (Sandbox)" : ""}
              </span>
              <button
                type="button"
                onClick={() => setBridgePreviewOpen((prev) => !prev)}
                className="font-bold text-[#0066cc] hover:underline"
              >
                {bridgePreviewOpen ? "Ẩn ESC/POS" : "Xem ESC/POS"}
              </button>
            </div>
            {bridgePreviewOpen && (
              <div className="max-h-36 overflow-y-auto space-y-1.5">
                {bridgeJobs.map((job) => (
                  <pre
                    key={job.jobId}
                    className="rounded-lg bg-slate-950 p-2 text-[10px] text-emerald-300 font-mono whitespace-pre-wrap"
                  >
                    {`[${job.station} · ${job.driver} · ${job.byteLength}B]\n${job.previewText}`}
                  </pre>
                ))}
              </div>
            )}
          </div>
        )}

        {printError && (
          <div
            role="alert"
            className="no-print mx-4 mb-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700"
          >
            {printError}
          </div>
        )}

        {/* Action buttons */}
        <div className="no-print border-t border-slate-200 bg-slate-50 p-4 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-600">
            <span className="inline-flex items-center gap-1">
              <Wifi size={12} className="text-[#0066cc]" />
              {configuredPrinters.length > 0
                ? `${configuredPrinters.length} máy in đang bật`
                : "In trình duyệt / Print Bridge ESC/POS"}
            </span>
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-purple-800">
              <input
                type="checkbox"
                checked={bridgeSandbox}
                onChange={(e) => setBridgeSandbox(e.target.checked)}
                className="h-3.5 w-3.5 accent-purple-700"
              />
              <FlaskConical size={12} />
              <span>Sandbox mô phỏng</span>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={
                printing ||
                bridgeDispatching ||
                (effectivePrintType === "PRE_BILL" && hasUnsavedDraftChanges) ||
                (mode === "KITCHEN_DOCKET" && stationTicketGroups.length === 0)
              }
              onClick={() => void runPrintFlow()}
              className="flex-1 min-w-[140px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#0066cc] px-4 py-2.5 font-bold text-white text-sm hover:bg-[#0052a3] disabled:opacity-45 transition"
            >
              <Printer size={17} />
              {printing
                ? "Đang ghi nhận..."
                : readyAfterPopupBlock
                  ? "Mở cửa sổ in ngay"
                  : mode === "KITCHEN_DOCKET"
                    ? "In phiếu bếp"
                    : mode === "KITCHEN_VOID"
                      ? "In phiếu hủy món"
                      : mode === "TABLE_TRANSFER"
                        ? "In phiếu chuyển bàn"
                        : "In hóa đơn"}
            </button>
            <button
              type="button"
              disabled={
                printing ||
                bridgeDispatching ||
                (effectivePrintType === "PRE_BILL" && hasUnsavedDraftChanges) ||
                (mode === "KITCHEN_DOCKET" && stationTicketGroups.length === 0)
              }
              onClick={() => void runBridgeDispatchFlow()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-indigo-300 bg-indigo-50 px-3.5 py-2.5 font-bold text-indigo-800 text-xs hover:bg-indigo-100 disabled:opacity-45 transition"
            >
              <Wifi size={15} />
              <span>{bridgeDispatching ? "Đang gửi..." : "Gửi Bridge ESC/POS"}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 font-bold text-slate-700 text-sm hover:bg-slate-100 transition"
            >
              Đóng
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
