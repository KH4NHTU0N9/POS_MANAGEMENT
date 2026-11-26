"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowDownCircle,
  ArrowUpCircle,
  Banknote,
  CheckCircle2,
  Clock3,
  KeyRound,
  Lock,
  RefreshCw,
  Vault,
  X,
} from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";
import {
  extractApiCode,
  extractApiError,
  parseNonNegativeNumber,
  type CashDrawerEventType,
  type OverridePromptRequest,
  type PosShift,
  type PosShiftTenderSummary,
} from "./types";

type ShiftDrawerModalProps = {
  open: boolean;
  branchId: string;
  onClose: () => void;
  onShiftChanged: (activeShift: PosShift | null) => void;
  onRequestOverride: (req: OverridePromptRequest) => void;
};

type ClosedZReport = {
  shift: PosShift;
  expectedCash: number;
  countedCash: number;
  cashVariance: number;
  tenderSummary: PosShiftTenderSummary;
};

const DRAWER_EVENT_LABELS: Record<CashDrawerEventType, string> = {
  OPEN_SALE: "Mở két bán hàng",
  NO_SALE: "Mở két không bán hàng",
  PAY_IN: "Nộp quỹ (Pay-In)",
  PAY_OUT: "Chi quỹ (Pay-Out)",
  CASH_DROP: "Rút két an toàn (Cash Drop)",
};

export function ShiftDrawerModal({
  open,
  branchId,
  onClose,
  onShiftChanged,
  onRequestOverride,
}: ShiftDrawerModalProps) {
  const [loading, setLoading] = useState(open);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [activeShift, setActiveShift] = useState<PosShift | null>(null);
  const [recentShifts, setRecentShifts] = useState<PosShift[]>([]);
  const [tab, setTab] = useState<"DRAWER" | "BLIND_CLOSE" | "HISTORY">("DRAWER");

  // Open shift form
  const [openingFloat, setOpeningFloat] = useState(0);
  const [openNotes, setOpenNotes] = useState("");

  // Drawer event form
  const [drawerType, setDrawerType] = useState<"PAY_IN" | "PAY_OUT" | "CASH_DROP" | "NO_SALE">(
    "PAY_IN",
  );
  const [drawerAmount, setDrawerAmount] = useState(0);
  const [drawerReason, setDrawerReason] = useState("");

  // Blind Close form (NEVER shows expectedCash before submit!)
  const [countedCash, setCountedCash] = useState(0);
  const [closeNotes, setCloseNotes] = useState("");
  const [revealedZReport, setRevealedZReport] = useState<ClosedZReport | null>(null);

  const loadShiftsPayload = useCallback(async () => {
    const q = branchId ? `?branchId=${encodeURIComponent(branchId)}` : "";
    const res = await fetch(`/api/pos/shifts${q}`, { credentials: "include" });
    const body = (await res.json().catch(() => ({}))) as {
      activeShift?: PosShift | null;
      recentShifts?: PosShift[];
      error?: string;
    };
    return { ok: res.ok, status: res.status, body };
  }, [branchId]);

  const fetchShifts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { ok, status, body } = await loadShiftsPayload();
      if (!ok) {
        setError(extractApiError(body, `Không thể tải thông tin ca (${status}).`));
        return;
      }
      const nextActive = body.activeShift ?? null;
      setActiveShift(nextActive);
      setRecentShifts(Array.isArray(body.recentShifts) ? body.recentShifts : []);
      onShiftChanged(nextActive);
    } catch {
      setError("Không thể kết nối máy chủ ca làm việc.");
    } finally {
      setLoading(false);
    }
  }, [loadShiftsPayload, onShiftChanged]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    async function initLoad() {
      try {
        const { ok, status, body } = await loadShiftsPayload();
        if (!alive) return;
        if (!ok) {
          setError(extractApiError(body, `Không thể tải thông tin ca (${status}).`));
          return;
        }
        const nextActive = body.activeShift ?? null;
        setActiveShift(nextActive);
        setRecentShifts(Array.isArray(body.recentShifts) ? body.recentShifts : []);
        onShiftChanged(nextActive);
      } catch {
        if (alive) setError("Không thể kết nối máy chủ ca làm việc.");
      } finally {
        if (alive) setLoading(false);
      }
    }
    void initLoad();
    return () => {
      alive = false;
    };
  }, [loadShiftsPayload, onShiftChanged, open]);

  if (!open) return null;

  async function handleOpenShift(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/pos/shifts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "OPEN",
          openingFloat: Math.max(0, Math.round(toNumber(openingFloat, 0))),
          notes: openNotes.trim() || null,
          ...(branchId ? { branchId } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { shift?: PosShift; error?: string };
      if (!res.ok || !body.shift) {
        setError(extractApiError(body, `Mở ca thất bại (${res.status}).`));
        return;
      }
      setOpeningFloat(0);
      setOpenNotes("");
      setActiveShift(body.shift);
      onShiftChanged(body.shift);
      setSuccessMsg("Đã mở ca làm việc mới thành công!");
    } catch {
      setError("Không thể kết nối máy chủ khi mở ca.");
    } finally {
      setSubmitting(false);
    }
  }

  async function submitDrawerEvent(overrideToken?: string) {
    if (!activeShift) return;
    setError(null);
    setSuccessMsg(null);

    if (drawerType !== "NO_SALE") {
      if (drawerAmount <= 0) {
        setError("Vui lòng nhập số tiền lớn hơn 0.");
        return;
      }
      if (drawerReason.trim().length < 2) {
        setError("Vui lòng nhập lý do thu/chi két tiền.");
        return;
      }
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/pos/shifts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "DRAWER_EVENT",
          type: drawerType,
          shiftId: activeShift.id,
          ...(drawerType !== "NO_SALE" ? { amount: Math.round(drawerAmount) } : {}),
          reason: drawerReason.trim() || undefined,
          ...(overrideToken ? { overrideToken } : {}),
          ...(branchId ? { branchId } : {}),
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
      };

      if (!res.ok) {
        if (res.status === 403 && extractApiCode(body) === "OVERRIDE_REQUIRED") {
          onRequestOverride({
            action: "NO_SALE_DRAWER",
            resourceType: "Shift",
            resourceId: activeShift.id,
            title: "Phê duyệt mở két không bán hàng",
            description: "Thao tác Mở két (No-Sale) yêu cầu Quản lý phê duyệt PIN/Mật khẩu.",
            defaultReason: drawerReason.trim() || "Mở két đổi tiền lẻ",
            branchId,
            onApproved: async (token) => {
              await submitDrawerEvent(token);
            },
          });
          return;
        }
        setError(extractApiError(body, `Ghi nhận két tiền thất bại (${res.status}).`));
        return;
      }

      setDrawerAmount(0);
      setDrawerReason("");
      setSuccessMsg(`Đã ghi nhận ${DRAWER_EVENT_LABELS[drawerType]}.`);
      await fetchShifts();
    } catch {
      setError("Không thể kết nối máy chủ khi ghi nhận két tiền.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleBlindClose(e: React.FormEvent) {
    e.preventDefault();
    if (!activeShift) return;
    setError(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/pos/shifts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "CLOSE",
          shiftId: activeShift.id,
          countedCash: Math.max(0, Math.round(toNumber(countedCash, 0))),
          notes: closeNotes.trim() || null,
          ...(branchId ? { branchId } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as ClosedZReport & { error?: string };
      if (!res.ok || !body.shift) {
        setError(extractApiError(body, `Chốt ca thất bại (${res.status}).`));
        return;
      }
      setRevealedZReport(body);
      setCountedCash(0);
      setCloseNotes("");
      setActiveShift(null);
      onShiftChanged(null);
      void fetchShifts();
    } catch {
      setError("Không thể kết nối máy chủ khi chốt ca.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="shift-drawer-title"
      className="fixed inset-0 z-[105] flex justify-end bg-slate-900/55 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-lg flex-col bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div
              className={`flex h-9 w-9 items-center justify-center rounded-xl text-white ${
                activeShift ? "bg-emerald-600" : "bg-amber-500 text-slate-950"
              }`}
            >
              <Clock3 size={18} />
            </div>
            <div>
              <h2 id="shift-drawer-title" className="text-base font-black text-slate-900">
                Quản lý Ca &amp; Két tiền
              </h2>
              <p className="text-xs font-semibold text-slate-600">
                {activeShift
                  ? `Ca đang mở từ ${new Date(activeShift.openedAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}`
                  : "Chưa có ca làm việc đang mở"}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loading}
              onClick={() => void fetchShifts()}
              aria-label="Làm mới"
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200"
            >
              <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng"
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-bold text-rose-700"
            >
              {error}
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-bold text-emerald-800"
            >
              {successMsg}
            </div>
          )}

          {/* Post-Blind-Close Revealed Z-Report */}
          {revealedZReport && (
            <div className="rounded-2xl border-2 border-emerald-500 bg-emerald-50/40 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <CheckCircle2 size={20} className="text-emerald-600" />
                  <span className="text-sm font-black text-emerald-950">
                    Báo cáo Chốt ca (Z-Report)
                  </span>
                </div>
                <span className="rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-black text-white">
                  ĐÃ ĐÓNG CA
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl bg-white p-2.5 border border-slate-200">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Kỳ vọng</div>
                  <div className="mt-0.5 text-xs font-black text-slate-900">
                    {formatVnd(revealedZReport.expectedCash)}
                  </div>
                </div>
                <div className="rounded-xl bg-white p-2.5 border border-slate-200">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Thực đếm</div>
                  <div className="mt-0.5 text-xs font-black text-[#0066cc]">
                    {formatVnd(revealedZReport.countedCash)}
                  </div>
                </div>
                <div
                  className={`rounded-xl p-2.5 border ${
                    revealedZReport.cashVariance === 0
                      ? "bg-emerald-100 border-emerald-300 text-emerald-900"
                      : revealedZReport.cashVariance > 0
                        ? "bg-blue-100 border-blue-300 text-blue-900"
                        : "bg-rose-100 border-rose-300 text-rose-900"
                  }`}
                >
                  <div className="text-[10px] font-bold uppercase">Chênh lệch</div>
                  <div className="mt-0.5 text-xs font-black">
                    {revealedZReport.cashVariance > 0 ? "+" : ""}
                    {formatVnd(revealedZReport.cashVariance)}
                  </div>
                </div>
              </div>

              <div className="rounded-xl bg-white border border-slate-200 p-3 space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-600">Quỹ đầu ca</span>
                  <span className="font-bold">{formatVnd(revealedZReport.tenderSummary.openingFloat)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Doanh thu tiền mặt</span>
                  <span className="font-bold">{formatVnd(revealedZReport.tenderSummary.cashSalesTotal)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Doanh thu chuyển khoản/QR/thẻ</span>
                  <span className="font-bold">
                    {formatVnd(revealedZReport.tenderSummary.nonCashSalesTotal)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Nộp quỹ / Chi quỹ / Rút két</span>
                  <span className="font-bold">
                    +{formatVnd(revealedZReport.tenderSummary.payInTotal)} / -
                    {formatVnd(
                      revealedZReport.tenderSummary.payOutTotal +
                        revealedZReport.tenderSummary.cashDropTotal,
                    )}
                  </span>
                </div>
                {revealedZReport.tenderSummary.cashRefundTotal > 0 && (
                  <div className="flex justify-between text-rose-700">
                    <span>Hoàn tiền mặt</span>
                    <span className="font-bold">
                      -{formatVnd(revealedZReport.tenderSummary.cashRefundTotal)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between border-t border-slate-100 pt-1.5 font-black text-slate-900">
                  <span>Tổng doanh thu ca</span>
                  <span className="text-[#0066cc]">
                    {formatVnd(revealedZReport.tenderSummary.totalSales)}
                  </span>
                </div>
              </div>

              {Object.keys(revealedZReport.tenderSummary.byTender ?? {}).length > 0 && (
                <div className="rounded-xl bg-white border border-slate-200 p-3 space-y-1 text-xs">
                  <div className="text-[10px] font-black uppercase text-slate-500 mb-1">
                    Chi tiết theo phương thức thanh toán
                  </div>
                  {Object.entries(revealedZReport.tenderSummary.byTender).map(([method, amt]) => (
                    <div key={method} className="flex justify-between">
                      <span className="font-bold text-slate-700">{method}</span>
                      <span className="font-black text-slate-900">{formatVnd(amt)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Open Shift Form when no active shift */}
          {!activeShift ? (
            <div className="space-y-4">
              <form
                onSubmit={handleOpenShift}
                className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-3"
              >
                <div className="text-sm font-black text-slate-900">Mở ca làm việc mới</div>
                <div>
                  <label
                    htmlFor="shift-opening-float"
                    className="block text-xs font-bold text-slate-700"
                  >
                    Tiền quỹ đầu ca (VND)
                  </label>
                  <input
                    id="shift-opening-float"
                    type="number"
                    min={0}
                    value={openingFloat === 0 ? "" : openingFloat}
                    placeholder="VD: 1000000"
                    onChange={(e) => setOpeningFloat(parseNonNegativeNumber(e.target.value))}
                    className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-black text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="shift-open-notes" className="block text-xs font-bold text-slate-700">
                    Ghi chú bàn giao đầu ca
                  </label>
                  <input
                    id="shift-open-notes"
                    value={openNotes}
                    onChange={(e) => setOpenNotes(e.target.value)}
                    placeholder="Ca sáng / Ca chiều..."
                    className="mt-1 h-9 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-medium text-slate-900"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-black text-white hover:bg-emerald-700 disabled:opacity-45 transition"
                >
                  {submitting ? "Đang mở ca..." : "Mở ca ngay"}
                </button>
              </form>

              {/* Recent closed shifts history */}
              {recentShifts.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-black uppercase tracking-wider text-slate-600">
                    Ca đã đóng gần đây
                  </div>
                  {recentShifts.slice(0, 6).map((s) => (
                    <div
                      key={s.id}
                      className="rounded-xl border border-slate-200 bg-white p-3 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between font-bold">
                        <span className="text-slate-900">
                          {new Date(s.openedAt).toLocaleDateString("vi-VN")} ·{" "}
                          {s.openedBy?.name ?? "Thu ngân"}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-black ${
                            toNumber(s.cashVariance, 0) === 0
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-rose-100 text-rose-700"
                          }`}
                        >
                          Lệch: {formatVnd(s.cashVariance ?? 0)}
                        </span>
                      </div>
                      <div className="flex justify-between text-slate-600">
                        <span>Kỳ vọng: {formatVnd(s.expectedCash ?? 0)}</span>
                        <span>Thực đếm: {formatVnd(s.countedCash ?? 0)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Active Shift Overview Card (strictly hides expectedCash!) */}
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-3.5 text-xs space-y-1">
                <div className="flex justify-between font-bold text-emerald-950">
                  <span>Nhân viên mở ca:</span>
                  <span>{activeShift.openedBy?.name ?? "Thu ngân"}</span>
                </div>
                <div className="flex justify-between font-bold text-emerald-950">
                  <span>Quỹ đầu ca:</span>
                  <span>{formatVnd(activeShift.openingFloat)}</span>
                </div>
              </div>

              {/* Tabs */}
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setTab("DRAWER")}
                  className={`h-8 rounded-lg text-xs font-bold transition ${
                    tab === "DRAWER" ? "bg-white text-[#0066cc] shadow-xs" : "text-slate-600"
                  }`}
                >
                  Thu / Chi két
                </button>
                <button
                  type="button"
                  onClick={() => setTab("BLIND_CLOSE")}
                  className={`h-8 rounded-lg text-xs font-bold transition ${
                    tab === "BLIND_CLOSE" ? "bg-white text-rose-700 shadow-xs" : "text-slate-600"
                  }`}
                >
                  Đóng ca mù
                </button>
                <button
                  type="button"
                  onClick={() => setTab("HISTORY")}
                  className={`h-8 rounded-lg text-xs font-bold transition ${
                    tab === "HISTORY" ? "bg-white text-[#0066cc] shadow-xs" : "text-slate-600"
                  }`}
                >
                  Lịch sử ({recentShifts.length})
                </button>
              </div>

              {tab === "DRAWER" && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setDrawerType("PAY_IN")}
                      className={`flex h-10 items-center justify-center gap-1.5 rounded-xl border text-xs font-bold transition ${
                        drawerType === "PAY_IN"
                          ? "border-emerald-500 bg-emerald-50 text-emerald-900"
                          : "border-slate-200 bg-white text-slate-700"
                      }`}
                    >
                      <ArrowDownCircle size={15} />
                      <span>Nộp quỹ (Pay-In)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDrawerType("PAY_OUT")}
                      className={`flex h-10 items-center justify-center gap-1.5 rounded-xl border text-xs font-bold transition ${
                        drawerType === "PAY_OUT"
                          ? "border-rose-500 bg-rose-50 text-rose-900"
                          : "border-slate-200 bg-white text-slate-700"
                      }`}
                    >
                      <ArrowUpCircle size={15} />
                      <span>Chi quỹ (Pay-Out)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDrawerType("CASH_DROP")}
                      className={`flex h-10 items-center justify-center gap-1.5 rounded-xl border text-xs font-bold transition ${
                        drawerType === "CASH_DROP"
                          ? "border-amber-500 bg-amber-50 text-amber-900"
                          : "border-slate-200 bg-white text-slate-700"
                      }`}
                    >
                      <Vault size={15} />
                      <span>Rút két (Drop)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDrawerType("NO_SALE")}
                      className={`flex h-10 items-center justify-center gap-1.5 rounded-xl border text-xs font-bold transition ${
                        drawerType === "NO_SALE"
                          ? "border-indigo-500 bg-indigo-50 text-indigo-900"
                          : "border-slate-200 bg-white text-slate-700"
                      }`}
                    >
                      <KeyRound size={15} />
                      <span>Mở két (No-Sale)</span>
                    </button>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-3">
                    {drawerType !== "NO_SALE" && (
                      <div>
                        <label htmlFor="drawer-amt" className="block text-xs font-bold text-slate-700">
                          Số tiền (VND)
                        </label>
                        <input
                          id="drawer-amt"
                          type="number"
                          min={0}
                          value={drawerAmount === 0 ? "" : drawerAmount}
                          placeholder="0"
                          onChange={(e) => setDrawerAmount(parseNonNegativeNumber(e.target.value))}
                          className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-black text-slate-900"
                        />
                      </div>
                    )}

                    <div>
                      <label htmlFor="drawer-reason" className="block text-xs font-bold text-slate-700">
                        Lý do {drawerType === "NO_SALE" ? "(cần Quản lý phê duyệt)" : "(bắt buộc)"}
                      </label>
                      <input
                        id="drawer-reason"
                        value={drawerReason}
                        onChange={(e) => setDrawerReason(e.target.value)}
                        placeholder={
                          drawerType === "NO_SALE"
                            ? "VD: Đổi tiền lẻ cho khách..."
                            : "VD: Mua đá viên / Nộp thêm tiền lẻ..."
                        }
                        className="mt-1 h-9 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-medium text-slate-900"
                      />
                    </div>

                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void submitDrawerEvent()}
                      className="w-full rounded-xl bg-[#0066cc] py-2.5 text-xs font-black text-white hover:bg-[#0052a3] disabled:opacity-45 transition"
                    >
                      {submitting
                        ? "Đang ghi nhận..."
                        : `Xác nhận ${DRAWER_EVENT_LABELS[drawerType]}`}
                    </button>
                  </div>

                  {/* Drawer Events Timeline */}
                  {(activeShift.drawerEvents?.length ?? 0) > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-black uppercase tracking-wider text-slate-600">
                        Nhật ký két tiền trong ca
                      </div>
                      {activeShift.drawerEvents!.map((evt) => (
                        <div
                          key={evt.id}
                          className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900">
                              {DRAWER_EVENT_LABELS[evt.type] ?? evt.type}
                            </div>
                            <div className="truncate text-[11px] text-slate-500">
                              {evt.reason || "Không có ghi chú"} ·{" "}
                              {new Date(evt.createdAt).toLocaleTimeString("vi-VN", {
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </div>
                          </div>
                          {evt.amount !== null && (
                            <span
                              className={`shrink-0 font-black ${
                                evt.type === "PAY_IN" ? "text-emerald-700" : "text-rose-700"
                              }`}
                            >
                              {evt.type === "PAY_IN" ? "+" : "-"}
                              {formatVnd(evt.amount)}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {tab === "BLIND_CLOSE" && (
                <form
                  onSubmit={handleBlindClose}
                  className="rounded-2xl border border-rose-200 bg-rose-50/40 p-4 space-y-3"
                >
                  <div className="flex items-start gap-2">
                    <Lock size={16} className="mt-0.5 shrink-0 text-rose-600" />
                    <div>
                      <div className="text-sm font-black text-slate-900">
                        Chốt ca mù (Blind Close)
                      </div>
                      <p className="text-xs font-medium text-slate-600">
                        Đếm toàn bộ tiền mặt thực tế trong két và nhập vào ô bên dưới. Hệ thống sẽ
                        ẩn số tiền kỳ vọng cho đến khi bạn xác nhận đóng ca và xuất báo cáo Z-Report.
                      </p>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="blind-counted-cash" className="block text-xs font-bold text-slate-700">
                      Tiền mặt thực đếm trong két (VND)
                    </label>
                    <div className="relative mt-1">
                      <Banknote
                        size={16}
                        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                      />
                      <input
                        id="blind-counted-cash"
                        type="number"
                        min={0}
                        required
                        value={countedCash === 0 ? "" : countedCash}
                        placeholder="Nhập tổng tiền mặt đếm được..."
                        onChange={(e) => setCountedCash(parseNonNegativeNumber(e.target.value))}
                        className="h-11 w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 text-base font-black text-slate-900"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="blind-close-notes" className="block text-xs font-bold text-slate-700">
                      Ghi chú chốt ca (giải trình chênh lệch nếu có)
                    </label>
                    <textarea
                      id="blind-close-notes"
                      rows={2}
                      value={closeNotes}
                      onChange={(e) => setCloseNotes(e.target.value)}
                      placeholder="Ghi chú bàn giao..."
                      className="mt-1 w-full rounded-xl border border-slate-300 bg-white p-2.5 text-xs font-medium text-slate-900"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full rounded-xl bg-rose-600 py-2.5 text-sm font-black text-white hover:bg-rose-700 disabled:opacity-45 transition"
                  >
                    {submitting ? "Đang chốt ca & tính Z-Report..." : "Xác nhận Chốt ca & Xem Z-Report"}
                  </button>
                </form>
              )}

              {tab === "HISTORY" && (
                <div className="space-y-2">
                  {recentShifts.length === 0 ? (
                    <div className="py-8 text-center text-xs font-semibold text-slate-500">
                      Chưa có lịch sử ca đã đóng.
                    </div>
                  ) : (
                    recentShifts.map((s) => (
                      <div
                        key={s.id}
                        className="rounded-xl border border-slate-200 bg-white p-3 text-xs space-y-1.5"
                      >
                        <div className="flex items-center justify-between font-bold">
                          <span className="text-slate-900">
                            {new Date(s.openedAt).toLocaleString("vi-VN", {
                              day: "2-digit",
                              month: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-black ${
                              toNumber(s.cashVariance, 0) === 0
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-rose-100 text-rose-700"
                            }`}
                          >
                            Chênh lệch: {formatVnd(s.cashVariance ?? 0)}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-1 text-slate-600">
                          <span>Kỳ vọng: {formatVnd(s.expectedCash ?? 0)}</span>
                          <span>Thực đếm: {formatVnd(s.countedCash ?? 0)}</span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
