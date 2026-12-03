"use client";

import { useMemo, useState, type RefObject } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  Ban,
  Calculator,
  Clock3,
  CopyPlus,
  Flame,
  History,
  Home,
  Link2,
  Loader2,
  Minus,
  MoreHorizontal,
  PauseCircle,
  Play,
  Plus,
  Printer,
  Send,
  Square,
  Tag,
  Trash2,
  UserPlus,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";
import { calculateTimedServiceCharge, formatDurationHms } from "@/lib/pos/timed-service";
import {
  formatQty,
  parseNonNegativeNumber,
  type CourseHoldState,
  type DraftLine,
  type DraftSale,
  type OrderPricingPreviewResult,
  type PosCustomer,
  type PosOrder,
  type PosOrderItem,
  type PosPromotion,
  type PosTable,
  type PosVoidReason,
  type QuickNoteItem,
  type ResolvedDraftLine,
} from "./types";

type OrderCartPanelProps = {
  activeDraft: DraftSale | undefined;
  activeTable: PosTable | null;
  activeOrder: PosOrder | null;
  tableOrders: PosOrder[];
  activeCustomer: PosCustomer;
  customerList: PosCustomer[];
  draftLines: ResolvedDraftLine[];
  pricingPreview: OrderPricingPreviewResult;
  activePromotions: PosPromotion[];
  voidReasons: PosVoidReason[];
  quickNotes?: QuickNoteItem[];
  selectedLineKey: string | null;
  visible: boolean;
  submittingOrder: boolean;
  recalculatingPricing: boolean;
  firingItemId: string | null;
  voidingItemId: string | null;
  timerBusyItemId?: string | null;
  liveNowMs?: number;
  customerSearchInputRef?: RefObject<HTMLInputElement | null>;
  discountInputRef?: RefObject<HTMLInputElement | null>;
  branchId?: string;
  onCustomerCreated?: (customer: PosCustomer) => void;
  onSelectLineKey: (key: string | null) => void;
  onSelectOrderOnTable: (orderId: string) => void;
  onUpdateDraft: (next: Partial<DraftSale>) => void;
  onUpdateLine: (lineKey: string, next: Partial<DraftLine>) => void;
  onRemoveLine: (lineKey: string) => void;
  onRepeatLine: (line: ResolvedDraftLine) => void;
  onClearDraftCart: () => void;
  onApplyPricingToOrder: (overrides?: { promoCode?: string | null; clearPromo?: boolean }) => void;
  onSendToKitchen: () => void;
  onOpenCheckout: () => void;
  onOpenPreBill: () => void;
  onOpenKitchenDocket: () => void;
  onOpenSplitMergeTransfer: () => void;
  onCancelOrder: () => void;
  onFireItem: (item: PosOrderItem, holdState: "HELD" | "FIRED", fireCourse?: boolean) => void;
  onVoidItem: (item: PosOrderItem, voidReason: PosVoidReason, note: string) => Promise<boolean>;
  onTimerAction?: (item: PosOrderItem, action: "START" | "PAUSE" | "RESUME" | "STOP") => void;
};

function getItemStatusMeta(status: string): { label: string; className: string } {
  switch (status) {
    case "PENDING":
      return { label: "Chờ bếp", className: "bg-slate-100 text-slate-700" };
    case "PREPARING":
      return { label: "Đang làm", className: "bg-amber-100 text-amber-800" };
    case "READY":
      return { label: "Sẵn sàng", className: "bg-emerald-100 text-emerald-800" };
    case "SERVED":
      return { label: "Đã ra món", className: "bg-blue-100 text-blue-800" };
    case "CANCELLED":
      return { label: "Đã hủy", className: "bg-rose-100 text-rose-700" };
    default:
      return { label: status, className: "bg-slate-100 text-slate-700" };
  }
}

export function OrderCartPanel({
  activeDraft,
  activeTable,
  activeOrder,
  tableOrders,
  activeCustomer,
  customerList,
  draftLines,
  pricingPreview,
  activePromotions,
  voidReasons,
  quickNotes = [],
  selectedLineKey,
  visible,
  submittingOrder,
  recalculatingPricing,
  firingItemId,
  voidingItemId,
  timerBusyItemId = null,
  liveNowMs,
  customerSearchInputRef,
  discountInputRef,
  branchId,
  onCustomerCreated,
  onSelectLineKey,
  onSelectOrderOnTable,
  onUpdateDraft,
  onUpdateLine,
  onRemoveLine,
  onRepeatLine,
  onClearDraftCart,
  onApplyPricingToOrder,
  onSendToKitchen,
  onOpenCheckout,
  onOpenPreBill,
  onOpenKitchenDocket,
  onOpenSplitMergeTransfer,
  onCancelOrder,
  onFireItem,
  onVoidItem,
  onTimerAction,
}: OrderCartPanelProps) {
  const [customerQuery, setCustomerQuery] = useState("");
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [footerMoreOpen, setFooterMoreOpen] = useState(false);
  const [kitchenHistoryOpen, setKitchenHistoryOpen] = useState(false);
  const [custModalOpen, setCustModalOpen] = useState(false);
  const [custTab, setCustTab] = useState<"INDIVIDUAL" | "BUSINESS">("INDIVIDUAL");
  const [newCustName, setNewCustName] = useState("");
  const [newCustPhone, setNewCustPhone] = useState("");
  const [newCustTaxCode, setNewCustTaxCode] = useState("");
  const [newCustAddress, setNewCustAddress] = useState("");
  const [custError, setCustError] = useState<string | null>(null);
  const [creatingCust, setCreatingCust] = useState(false);
  const [voidTargetItem, setVoidTargetItem] = useState<PosOrderItem | null>(null);
  const [selectedVoidReasonId, setSelectedVoidReasonId] = useState("");
  const [voidNote, setVoidNote] = useState("");

  async function handleCreateQuickCustomer(e: React.FormEvent) {
    e.preventDefault();
    if (!newCustName.trim()) {
      setCustError("Vui lòng nhập tên khách hàng.");
      return;
    }
    setCreatingCust(true);
    setCustError(null);
    try {
      const res = await fetch("/api/pos/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          branchId: branchId || undefined,
          name: newCustName.trim(),
          phone: newCustPhone.trim(),
          customerType: custTab,
          taxCode: custTab === "BUSINESS" ? newCustTaxCode.trim() || null : null,
          address: newCustAddress.trim() || null,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Không thể tạo khách hàng (${res.status})`);
      }
      const data = (await res.json()) as { customer: PosCustomer };
      onCustomerCreated?.(data.customer);
      onUpdateDraft({ customerId: data.customer.id });
      setCustModalOpen(false);
      setNewCustName("");
      setNewCustPhone("");
      setNewCustTaxCode("");
      setNewCustAddress("");
      setCustomerQuery("");
    } catch (err) {
      setCustError(err instanceof Error ? err.message : "Lỗi tạo khách hàng.");
    } finally {
      setCreatingCust(false);
    }
  }

  const filteredCustomers = useMemo(() => {
    const q = customerQuery.trim().toLowerCase();
    return customerList.filter(
      (c) => !q || `${c.name} ${c.phone}`.toLowerCase().includes(q),
    );
  }, [customerList, customerQuery]);

  const unsentItemCount = useMemo(
    () => draftLines.reduce((sum, l) => sum + l.quantity, 0),
    [draftLines],
  );

  const selectedDraftLine =
    selectedLineKey && activeDraft ? activeDraft.lines[selectedLineKey] ?? null : null;
  const selectedResolvedDraftLine = selectedLineKey
    ? draftLines.find((l) => l.lineKey === selectedLineKey) ?? null
    : null;
  const selectedLineQuickNotes = useMemo(() => {
    if (!selectedResolvedDraftLine) return [];
    const catId = selectedResolvedDraftLine.variant.product.categoryId;
    return quickNotes
      .filter((qn) => qn.isActive && (qn.categoryId === null || (catId && qn.categoryId === catId)))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
  }, [quickNotes, selectedResolvedDraftLine]);

  const linkedTableCount = activeOrder?.linkedTables?.length ?? 0;
  const dineInLocationText =
    activeOrder?.displayTableName || activeTable?.name || "Chưa chọn bàn";

  const { pricing, appliedPromotions, promoCode: resolvedPromoCode } = pricingPreview;
  const activePromoCode = activeDraft?.promoCode?.trim() || resolvedPromoCode || "";

  const openVoidDialog = (item: PosOrderItem) => {
    setVoidTargetItem(item);
    setSelectedVoidReasonId(voidReasons[0]?.id ?? "");
    setVoidNote("");
  };

  async function handleConfirmVoid() {
    if (!voidTargetItem) return;
    const reason = voidReasons.find((r) => r.id === selectedVoidReasonId);
    if (!reason) return;
    const ok = await onVoidItem(voidTargetItem, reason, voidNote.trim());
    if (ok) {
      setVoidTargetItem(null);
      setVoidNote("");
    }
  }

  return (
    <aside
      className={`min-h-0 flex-col border-l border-slate-200 bg-[#f8fafc] ${
        visible ? "flex" : "hidden xl:flex"
      }`}
    >
      {/* Header: Current Location, Split Bills, Customer & Guest Count */}
      <div className="shrink-0 border-b border-slate-200 bg-white p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-sm font-black text-slate-900 truncate">
              <Home size={15} className="shrink-0 text-[#0066cc]" />
              <span className="truncate">
                {activeDraft?.mode === "DINE_IN"
                  ? dineInLocationText
                  : activeDraft?.mode === "TAKE_AWAY"
                    ? "Bán nhanh · Mang đi"
                    : "Giao hàng"}
              </span>
              {linkedTableCount > 1 && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-black text-indigo-800">
                  <Link2 size={10} />
                  Ghép {linkedTableCount} bàn
                </span>
              )}
              {activeOrder && (
                <span className="shrink-0 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-black text-[#0066cc]">
                  #{activeOrder.id.slice(0, 8).toUpperCase()}
                </span>
              )}
            </div>
          </div>

          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setMoreMenuOpen((prev) => !prev)}
              aria-label="Thao tác thêm cho đơn hàng"
              aria-expanded={moreMenuOpen}
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 transition"
            >
              <MoreHorizontal size={16} />
            </button>

            {moreMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl z-40 text-xs font-bold">
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onClearDraftCart();
                  }}
                  disabled={draftLines.length === 0}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  <Trash2 size={14} />
                  Xóa món nháp
                </button>
                {activeOrder && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onOpenKitchenDocket();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-slate-700 hover:bg-slate-100"
                    >
                      <Printer size={14} />
                      In phiếu bếp / bar
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onCancelOrder();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-rose-700 hover:bg-rose-50"
                    >
                      <X size={14} />
                      Hủy đơn đã gửi bếp
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Multi-check switcher when table has split bills */}
        {tableOrders.length > 1 && (
          <div className="flex gap-1 overflow-x-auto no-scrollbar">
            {tableOrders.map((ord, idx) => {
              const selected = ord.id === activeOrder?.id;
              return (
                <button
                  key={ord.id}
                  type="button"
                  onClick={() => onSelectOrderOnTable(ord.id)}
                  className={`h-7 shrink-0 rounded-md px-2 text-[11px] font-bold transition whitespace-nowrap ${
                    selected
                      ? "bg-[#0066cc] text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  Đơn {idx + 1} · {formatVnd(ord.totalAmount)}
                </button>
              );
            })}
          </div>
        )}

        {/* Customer & Guest Count */}
        <div className="grid grid-cols-[minmax(0,1fr)_32px_68px] gap-1.5">
          <div className="min-w-0">
            <div className="flex items-center rounded-lg border border-slate-300 bg-white px-2 h-8 focus-within:border-[#0066cc]">
              <UserRound size={13} className="shrink-0 text-slate-400" />
              <input
                ref={customerSearchInputRef}
                aria-label="Tìm khách hàng"
                value={customerQuery}
                onChange={(e) => setCustomerQuery(e.target.value)}
                placeholder={`${activeCustomer.name}${activeCustomer.phone ? ` · ${activeCustomer.phone}` : ""} (F4)`}
                className="min-w-0 flex-1 bg-transparent px-1.5 text-xs font-semibold text-slate-900 placeholder:text-slate-600 focus:outline-none"
              />
              {customerQuery && (
                <button
                  type="button"
                  onClick={() => setCustomerQuery("")}
                  aria-label="Xóa tìm khách hàng"
                  className="text-slate-400 hover:text-slate-700"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setCustError(null);
              setCustModalOpen(true);
            }}
            title="Thêm nhanh khách hàng mới"
            aria-label="Thêm nhanh khách hàng mới"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-blue-200 bg-blue-50 text-[#0066cc] hover:bg-blue-100 transition"
          >
            <UserPlus size={14} />
          </button>
          <div className="flex items-center rounded-lg border border-slate-300 bg-white px-2 h-8">
            <Users size={13} className="shrink-0 text-slate-400" />
            <input
              aria-label="Số khách"
              type="number"
              min={1}
              max={200}
              value={activeDraft?.guestCount ?? 1}
              onChange={(e) => {
                const v = Math.max(
                  1,
                  Math.min(200, Math.round(parseNonNegativeNumber(e.target.value) || 1)),
                );
                onUpdateDraft({ guestCount: v });
              }}
              className="min-w-0 w-full bg-transparent pl-1 text-xs font-bold text-slate-900 focus:outline-none"
            />
          </div>
        </div>

        {customerQuery.trim().length > 0 && (
          <div className="max-h-28 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-sm">
            {filteredCustomers.length === 0 ? (
              <div className="px-3 py-2 text-xs text-slate-500">Không tìm thấy khách hàng.</div>
            ) : (
              filteredCustomers.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    onUpdateDraft({ customerId: c.id });
                    setCustomerQuery("");
                  }}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs font-semibold hover:bg-blue-50"
                >
                  <span className="truncate text-slate-900">{c.name}</span>
                  <span className="shrink-0 text-slate-500">{c.phone || c.group}</span>
                </button>
              ))
            )}
          </div>
        )}
      </div>

      {/* Orange Unsent-Delta Banner */}
      {unsentItemCount > 0 && (
        <div className="shrink-0 flex items-center justify-between gap-2 border-b border-orange-200 bg-orange-50 px-3 py-2 text-xs font-bold text-orange-900">
          <span className="flex items-center gap-1.5 min-w-0">
            <AlertTriangle size={14} className="shrink-0 text-orange-600" />
            <span className="truncate">Có {formatQty(unsentItemCount)} món chưa báo bếp</span>
          </span>
          <button
            type="button"
            disabled={
              submittingOrder || (activeDraft?.mode === "DINE_IN" && !activeDraft?.tableId)
            }
            onClick={onSendToKitchen}
            className="shrink-0 rounded-md bg-orange-600 px-2.5 py-1 text-[11px] font-black text-white hover:bg-orange-700 disabled:opacity-45 transition"
          >
            Báo bếp (F10)
          </button>
        </div>
      )}

      {/* Scrollable Items Area: Unsent Draft Items + Sent Kitchen Items */}
      <div className="min-h-0 flex-1 overflow-y-auto p-2.5 space-y-2.5">
        {draftLines.length === 0 && !activeOrder && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white py-8 px-4 text-center text-xs font-semibold text-slate-500">
            Chưa có món trong đơn. Chạm món từ Thực đơn hoặc quét mã SKU để bắt đầu.
          </div>
        )}

        {/* Section 1: Unsent Draft Items */}
        {draftLines.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-1 text-[10px] font-black uppercase tracking-wider text-orange-700">
              <span>Món mới chưa báo bếp ({formatQty(unsentItemCount)})</span>
            </div>

            {draftLines.map((line) => {
              const basePrice =
                line.customUnitPrice !== undefined && Number.isFinite(line.customUnitPrice)
                  ? Math.max(0, line.customUnitPrice)
                  : toNumber(line.variant.price, 0);
              const unitPriceWithMod = basePrice + toNumber(line.modifierExtraPrice, 0);
              const lineFinal = Math.max(
                0,
                Math.round((unitPriceWithMod - toNumber(line.discount, 0)) * line.quantity),
              );
              const isSelected = selectedLineKey === line.lineKey;
              const isDecimal = Boolean(line.variant.product.allowDecimalQty);
              const qtyStep = isDecimal ? 0.1 : 1;
              const unitSuffix = isDecimal ? ` ${line.variant.product.unit || "kg"}` : "";

              return (
                <div
                  key={line.lineKey}
                  className={`rounded-xl border bg-white p-2.5 shadow-xs transition ${
                    isSelected
                      ? "border-[#0066cc] ring-2 ring-blue-100"
                      : "border-orange-200"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectLineKey(isSelected ? null : line.lineKey)}
                    className="flex w-full items-start justify-between gap-2 text-left"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-xs font-bold text-slate-900 truncate">
                          {line.variant.product.name}
                          {line.variant.name ? ` (${line.variant.name})` : ""}
                        </span>
                        {line.customUnitPrice !== undefined && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-black text-amber-900">
                            Thời giá
                          </span>
                        )}
                        {line.course > 1 && (
                          <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[9px] font-black text-indigo-800">
                            Món {line.course}
                          </span>
                        )}
                        {line.holdState === "HELD" && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-black text-amber-800">
                            Giữ món
                          </span>
                        )}
                        {line.seatLabel && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold text-slate-600">
                            {line.seatLabel}
                          </span>
                        )}
                      </div>
                      {line.modifierNames.length > 0 && (
                        <div className="mt-0.5 text-[11px] font-semibold text-emerald-700 truncate">
                          + {line.modifierNames.join(", ")}
                        </div>
                      )}
                      {line.note && (
                        <div className="mt-0.5 text-[11px] font-semibold text-amber-700 truncate">
                          Ghi chú: {line.note}
                        </div>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-xs font-black text-slate-900">
                        {formatVnd(lineFinal)}
                      </div>
                      {line.discount > 0 && (
                        <div className="text-[10px] font-bold text-rose-600">
                          -{formatVnd(Math.round(line.discount * line.quantity))}
                        </div>
                      )}
                    </div>
                  </button>

                  {/* Line Controls: Qty -/+, Repeat, Delete */}
                  <div className="mt-2 flex items-center justify-between border-t border-slate-100 pt-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={`Giảm số lượng ${line.variant.product.name}`}
                        onClick={() => {
                          const nextQty = Number((line.quantity - qtyStep).toFixed(3));
                          if (nextQty <= (isDecimal ? 0.04 : 0)) onRemoveLine(line.lineKey);
                          else onUpdateLine(line.lineKey, { quantity: nextQty });
                        }}
                        className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                      >
                        <Minus size={13} />
                      </button>
                      <span className="min-w-8 px-1 text-center text-xs font-black text-slate-900 tabular-nums whitespace-nowrap">
                        {formatQty(line.quantity)}
                        {unitSuffix}
                      </span>
                      <button
                        type="button"
                        aria-label={`Tăng số lượng ${line.variant.product.name}`}
                        onClick={() =>
                          onUpdateLine(line.lineKey, {
                            quantity: Number((line.quantity + qtyStep).toFixed(3)),
                          })
                        }
                        className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#0066cc] text-white hover:bg-[#0052a3]"
                      >
                        <Plus size={13} />
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onRepeatLine(line)}
                        title="Nhân bản món này"
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-slate-100 px-2 text-[11px] font-bold text-slate-700 hover:bg-blue-50 hover:text-[#0066cc] transition"
                      >
                        <CopyPlus size={13} />
                        <span>Nhân bản</span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Xóa ${line.variant.product.name}`}
                        onClick={() => onRemoveLine(line.lineKey)}
                        className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 transition"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Selected Draft Line Detail Editor (Course, Hold, Seat, Note, Line Discount) */}
        {selectedLineKey && selectedDraftLine && (
          <div className="rounded-xl border border-blue-200 bg-white p-2.5 space-y-2 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-black uppercase tracking-wider text-[#0066cc]">
                Tùy chỉnh dòng đang chọn
              </span>
              <button
                type="button"
                onClick={() => onSelectLineKey(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X size={13} />
              </button>
            </div>

            {/* Course Selector & Hold Toggle */}
            <div className="flex flex-wrap items-center gap-1.5">
              {[1, 2, 3].map((course) => (
                <button
                  key={course}
                  type="button"
                  onClick={() => onUpdateLine(selectedLineKey, { course })}
                  className={`h-7 rounded-md px-2 text-[11px] font-bold transition ${
                    selectedDraftLine.course === course
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  Món {course}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  const nextHold: CourseHoldState =
                    selectedDraftLine.holdState === "HELD" ? "NONE" : "HELD";
                  onUpdateLine(selectedLineKey, { holdState: nextHold });
                }}
                className={`ml-auto flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-bold transition ${
                  selectedDraftLine.holdState === "HELD"
                    ? "bg-amber-500 text-slate-950"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                <PauseCircle size={12} />
                <span>{selectedDraftLine.holdState === "HELD" ? "Đang giữ món" : "Giữ món"}</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <input
                value={selectedDraftLine.seatLabel}
                onChange={(e) => onUpdateLine(selectedLineKey, { seatLabel: e.target.value })}
                placeholder="Số ghế (VD: Ghế 1)"
                className="h-8 rounded-lg border border-slate-300 px-2.5 text-xs font-semibold text-slate-900"
              />
              <input
                type="number"
                min={0}
                value={selectedDraftLine.discount === 0 ? "" : selectedDraftLine.discount}
                placeholder="Giảm/món (đ)"
                onChange={(e) =>
                  onUpdateLine(selectedLineKey, {
                    discount: parseNonNegativeNumber(e.target.value),
                  })
                }
                className="h-8 rounded-lg border border-slate-300 px-2.5 text-xs font-bold text-slate-900"
              />
            </div>

            <input
              value={selectedDraftLine.note}
              onChange={(e) => onUpdateLine(selectedLineKey, { note: e.target.value })}
              placeholder="Ghi chú bếp: ít đá, không hành..."
              className="h-8 w-full rounded-lg border border-slate-300 px-2.5 text-xs font-semibold text-slate-900"
            />
            {selectedLineQuickNotes.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {selectedLineQuickNotes.slice(0, 10).map((qn) => {
                  const tokens = selectedDraftLine.note
                    .split(",")
                    .map((t) => t.trim())
                    .filter(Boolean);
                  const active = tokens.some(
                    (t) => t.toLowerCase() === qn.label.trim().toLowerCase(),
                  );
                  return (
                    <button
                      key={qn.id}
                      type="button"
                      onClick={() => {
                        const nextTokens = active
                          ? tokens.filter((t) => t.toLowerCase() !== qn.label.trim().toLowerCase())
                          : [...tokens, qn.label.trim()];
                        onUpdateLine(selectedLineKey, { note: nextTokens.join(", ") });
                      }}
                      className={`rounded-md border px-2 py-0.5 text-[10px] font-bold transition ${
                        active
                          ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                          : "border-slate-200 bg-slate-50 text-slate-700 hover:border-blue-300"
                      }`}
                    >
                      {qn.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Section 2: Already-Sent Kitchen Items */}
        {activeOrder && (
          <div className="rounded-xl border border-slate-200 bg-white p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-1.5">
              <div className="text-[10px] font-black uppercase tracking-wider text-slate-700">
                Đã gửi bếp #{activeOrder.id.slice(0, 8).toUpperCase()}
              </div>
              <div className="flex items-center gap-1.5">
                {activeOrder.qrApprovedAt === null && !activeOrder.userId && (
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-black text-amber-800">
                    Chờ duyệt QR
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setKitchenHistoryOpen(true)}
                  className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700 hover:bg-blue-50 hover:text-[#0066cc]"
                >
                  <History size={11} /> Lịch sử báo bếp
                </button>
              </div>
            </div>

            <div className="space-y-2">
              {(activeOrder.items ?? []).map((item) => {
                const isCancelled = item.status === "CANCELLED";
                const isTimed = Boolean(
                  item.isTimedService || item.variant?.product?.productType === "TIMED_SERVICE",
                );
                const modExtra = Array.isArray(item.itemModifiers)
                  ? item.itemModifiers.reduce(
                      (sum, m) => sum + Math.max(0, toNumber(m.extraPriceSnapshot, 0)),
                      0,
                    )
                  : 0;
                const timedCharge = isTimed
                  ? calculateTimedServiceCharge({
                      startedAt: item.startedAt ?? null,
                      endedAt: item.endedAt ?? null,
                      pausedAt: item.pausedAt ?? null,
                      pausedSeconds: item.pausedSeconds ?? 0,
                      hourlyRate: item.variant?.product?.hourlyRate ?? 0,
                      billingUnitMinutes: item.variant?.product?.billingUnitMinutes ?? null,
                      minChargeMinutes: item.variant?.product?.minChargeMinutes ?? null,
                      roundingMinutes: item.variant?.product?.roundingMinutes ?? null,
                      now: liveNowMs,
                    })
                  : null;
                const unitPrice = timedCharge
                  ? timedCharge.totalAmount + modExtra
                  : toNumber(item.unitPrice ?? item.variant?.price, 0);
                const statusMeta = getItemStatusMeta(item.status);
                const holdState = item.holdState ?? "NONE";
                const course = item.course ?? 1;
                const isFiring = firingItemId === item.id;
                const isVoiding = voidingItemId === item.id;
                const isTimerBusy = timerBusyItemId === item.id;

                return (
                  <div
                    key={item.id}
                    className={`rounded-lg border p-2 text-xs ${
                      isCancelled
                        ? "border-rose-100 bg-rose-50/40 opacity-70"
                        : holdState === "HELD"
                          ? "border-amber-300 bg-amber-50/50"
                          : "border-slate-100 bg-slate-50/60"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div
                          className={`font-bold ${
                            isCancelled ? "line-through text-slate-500" : "text-slate-900"
                          }`}
                        >
                          {formatQty(item.quantity)}
                          {item.variant?.product?.allowDecimalQty
                            ? ` ${item.variant.product.unit || "kg"}`
                            : ""}{" "}
                          × {item.variant?.product?.name ?? "Món"}
                          {item.variant?.name ? ` (${item.variant.name})` : ""}
                        </div>

                        {item.itemModifiers && item.itemModifiers.length > 0 && (
                          <div className="mt-0.5 text-[10px] font-semibold text-emerald-700">
                            + {item.itemModifiers.map((m) => m.nameSnapshot).join(", ")}
                          </div>
                        )}
                        {item.note && (
                          <div className="mt-0.5 text-[10px] font-medium text-amber-800">
                            {item.note}
                          </div>
                        )}
                        {isCancelled && item.voidReason && (
                          <div className="mt-0.5 text-[10px] font-bold text-rose-700">
                            Hủy: {item.voidReason.label}
                          </div>
                        )}
                        {timedCharge && !isCancelled && (
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 rounded-md border border-teal-200 bg-teal-50/70 px-2 py-1 text-[10px]">
                            <span className="inline-flex items-center gap-1 font-black text-teal-900 tabular-nums">
                              <Clock3 size={11} />
                              {formatDurationHms(timedCharge.elapsedSeconds)}
                            </span>
                            <span className="font-semibold text-teal-800">
                              {timedCharge.state === "RUNNING"
                                ? "Đang tính giờ"
                                : timedCharge.state === "PAUSED"
                                  ? "Đang tạm dừng"
                                  : timedCharge.state === "STOPPED"
                                    ? "Đã chốt giờ"
                                    : "Chưa bắt đầu"}
                            </span>
                            {timedCharge.billableMinutes > 0 && (
                              <span className="text-teal-700 font-semibold">
                                ({timedCharge.billableMinutes}p · {timedCharge.blocks} block)
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                      <span
                        className={`shrink-0 font-black ${
                          isCancelled ? "line-through text-slate-400" : "text-slate-900"
                        }`}
                      >
                        {formatVnd(Math.round(item.quantity * unitPrice))}
                      </span>
                    </div>

                    {/* Timed Service Controls */}
                    {timedCharge && !isCancelled && onTimerAction && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1">
                        {timedCharge.state === "NOT_STARTED" && (
                          <button
                            type="button"
                            disabled={isTimerBusy}
                            onClick={() => onTimerAction(item, "START")}
                            className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-black text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <Play size={10} />
                            <span>Bắt đầu</span>
                          </button>
                        )}
                        {timedCharge.state === "RUNNING" && (
                          <>
                            <button
                              type="button"
                              disabled={isTimerBusy}
                              onClick={() => onTimerAction(item, "PAUSE")}
                              className="inline-flex items-center gap-1 rounded bg-amber-500 px-2 py-0.5 text-[10px] font-black text-slate-950 hover:bg-amber-600 disabled:opacity-50"
                            >
                              <PauseCircle size={10} />
                              <span>Tạm dừng</span>
                            </button>
                            <button
                              type="button"
                              disabled={isTimerBusy}
                              onClick={() => onTimerAction(item, "STOP")}
                              className="inline-flex items-center gap-1 rounded bg-teal-700 px-2 py-0.5 text-[10px] font-black text-white hover:bg-teal-800 disabled:opacity-50"
                            >
                              <Square size={10} />
                              <span>Chốt giờ</span>
                            </button>
                          </>
                        )}
                        {timedCharge.state === "PAUSED" && (
                          <>
                            <button
                              type="button"
                              disabled={isTimerBusy}
                              onClick={() => onTimerAction(item, "RESUME")}
                              className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-black text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              <Play size={10} />
                              <span>Tiếp tục</span>
                            </button>
                            <button
                              type="button"
                              disabled={isTimerBusy}
                              onClick={() => onTimerAction(item, "STOP")}
                              className="inline-flex items-center gap-1 rounded bg-teal-700 px-2 py-0.5 text-[10px] font-black text-white hover:bg-teal-800 disabled:opacity-50"
                            >
                              <Square size={10} />
                              <span>Chốt giờ</span>
                            </button>
                          </>
                        )}
                      </div>
                    )}

                    {/* Status + Course + Hold/Fire + Void action row */}
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1">
                      <div className="flex flex-wrap items-center gap-1">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${statusMeta.className}`}
                        >
                          {statusMeta.label}
                        </span>
                        <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700">
                          Món {course}
                        </span>
                        {holdState === "HELD" && (
                          <span className="rounded bg-amber-200 px-1.5 py-0.5 text-[10px] font-black text-amber-900">
                            HELD
                          </span>
                        )}
                        {holdState === "FIRED" && (
                          <span className="rounded bg-orange-100 px-1.5 py-0.5 text-[10px] font-black text-orange-800">
                            FIRED
                          </span>
                        )}
                        {item.seatLabel && (
                          <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                            {item.seatLabel}
                          </span>
                        )}
                      </div>

                      {!isCancelled && (
                        <div className="flex items-center gap-1">
                          {holdState === "HELD" ? (
                            <button
                              type="button"
                              disabled={isFiring}
                              onClick={() => onFireItem(item, "FIRED", true)}
                              className="inline-flex items-center gap-0.5 rounded bg-orange-600 px-2 py-0.5 text-[10px] font-black text-white hover:bg-orange-700 disabled:opacity-50"
                            >
                              <Flame size={11} />
                              <span>Ra món</span>
                            </button>
                          ) : item.status === "PENDING" ? (
                            <button
                              type="button"
                              disabled={isFiring}
                              onClick={() => onFireItem(item, "HELD", false)}
                              className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900 hover:bg-amber-200 disabled:opacity-50"
                            >
                              <PauseCircle size={11} />
                              <span>Giữ</span>
                            </button>
                          ) : null}

                          <button
                            type="button"
                            disabled={isVoiding}
                            onClick={() => openVoidDialog(item)}
                            className="inline-flex items-center gap-0.5 rounded bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                          >
                            <Ban size={11} />
                            <span>Hủy món</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Pricing, Promo, Discount, Surcharge & Operational Action Bar Footer */}
      <div className="shrink-0 border-t border-slate-200 bg-white p-2.5 space-y-2">
        {/* Promo Code Input + 1-Click Eligible Promo Pills */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <div className="flex h-8 min-w-0 flex-1 items-center rounded-lg border border-slate-300 bg-white px-2 focus-within:border-[#0066cc]">
              <Tag size={13} className="shrink-0 text-slate-400" />
              <input
                aria-label="Mã khuyến mại"
                value={activeDraft?.promoCode ?? ""}
                onChange={(e) => {
                  const val = e.target.value.toUpperCase();
                  onUpdateDraft({ promoCode: val });
                }}
                placeholder="Nhập mã voucher / khuyến mại"
                className="min-w-0 flex-1 bg-transparent px-1.5 text-xs font-bold uppercase text-slate-900 placeholder:normal-case placeholder:font-medium placeholder:text-slate-400 focus:outline-none"
              />
              {activePromoCode && (
                <button
                  type="button"
                  aria-label="Xóa mã khuyến mại"
                  onClick={() => {
                    onUpdateDraft({ promoCode: "" });
                    if (activeOrder) {
                      onApplyPricingToOrder({ promoCode: null, clearPromo: true });
                    }
                  }}
                  className="text-slate-400 hover:text-rose-600"
                >
                  <X size={13} />
                </button>
              )}
            </div>
            {activeOrder && (
              <button
                type="button"
                disabled={recalculatingPricing}
                onClick={() =>
                  onApplyPricingToOrder({
                    promoCode: (activeDraft?.promoCode ?? "").trim() || null,
                  })
                }
                title="Áp dụng mã khuyến mại, giảm giá và phụ thu lên đơn hàng"
                className="h-8 shrink-0 rounded-lg bg-slate-900 px-2.5 text-[11px] font-bold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {recalculatingPricing ? "..." : "Cập nhật giá"}
              </button>
            )}
          </div>

          {activePromotions.length > 0 && (
            <div className="flex gap-1 overflow-x-auto no-scrollbar">
              {activePromotions.slice(0, 6).map((promo) => {
                const isApplied =
                  activePromoCode.toUpperCase() === promo.code.toUpperCase() ||
                  appliedPromotions.some((ap) => ap.code?.toUpperCase() === promo.code.toUpperCase());
                return (
                  <button
                    key={promo.id}
                    type="button"
                    onClick={() => {
                      onUpdateDraft({ promoCode: promo.code });
                      if (activeOrder) {
                        onApplyPricingToOrder({ promoCode: promo.code });
                      }
                    }}
                    className={`h-6 shrink-0 rounded-md border px-2 text-[10px] font-bold transition whitespace-nowrap ${
                      isApplied
                        ? "border-emerald-500 bg-emerald-50 text-emerald-800"
                        : "border-slate-200 bg-slate-50 text-slate-700 hover:border-[#0066cc] hover:text-[#0066cc]"
                    }`}
                  >
                    {promo.code} · {promo.name}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Manual Discount & Surcharge */}
        <div className="grid grid-cols-2 gap-1.5">
          <div className="flex h-8 rounded-lg border border-slate-300 overflow-hidden bg-white">
            <select
              aria-label="Loại giảm giá hóa đơn"
              value={activeDraft?.discountType ?? "VND"}
              onChange={(e) => {
                const nextType = e.target.value as "VND" | "PERCENT";
                onUpdateDraft({
                  discountType: nextType,
                  discountValue:
                    nextType === "PERCENT"
                      ? Math.min(100, toNumber(activeDraft?.discountValue, 0))
                      : toNumber(activeDraft?.discountValue, 0),
                });
              }}
              className="w-13 border-r border-slate-300 bg-slate-50 px-1 text-[11px] font-bold text-slate-800"
            >
              <option value="VND">đ</option>
              <option value="PERCENT">%</option>
            </select>
            <input
              ref={discountInputRef}
              id="pos-discount-input"
              aria-label="Giảm giá hóa đơn"
              type="number"
              min={0}
              max={activeDraft?.discountType === "PERCENT" ? 100 : undefined}
              value={activeDraft?.discountValue === 0 ? "" : activeDraft?.discountValue ?? ""}
              placeholder="Giảm giá (F6)"
              onChange={(e) => {
                const raw = parseNonNegativeNumber(e.target.value);
                onUpdateDraft({
                  discountValue: activeDraft?.discountType === "PERCENT" ? Math.min(100, raw) : raw,
                });
              }}
              className="min-w-0 flex-1 px-2 text-xs font-bold text-slate-900 focus:outline-none"
            />
          </div>

          <input
            aria-label="Phụ thu"
            type="number"
            min={0}
            value={activeDraft?.surcharge === 0 ? "" : activeDraft?.surcharge ?? ""}
            placeholder="Phụ thu (đ)"
            onChange={(e) =>
              onUpdateDraft({ surcharge: parseNonNegativeNumber(e.target.value) })
            }
            className="h-8 w-full rounded-lg border border-slate-300 px-2.5 text-xs font-bold text-slate-900 focus:border-[#0066cc] focus:outline-none"
          />
        </div>

        {/* Unified computeOrderPricing Breakdown */}
        <div className="space-y-0.5 rounded-lg bg-slate-50 px-2.5 py-2 text-[11px]">
          <div className="flex justify-between text-slate-600 font-medium">
            <span>Tạm tính</span>
            <span className="font-bold text-slate-800">{formatVnd(pricing.subtotal)}</span>
          </div>
          {pricing.lineDiscountTotal > 0 && (
            <div className="flex justify-between text-rose-600 font-semibold">
              <span>Giảm theo món</span>
              <span>-{formatVnd(pricing.lineDiscountTotal)}</span>
            </div>
          )}
          {pricing.promotionDiscount > 0 && (
            <div className="flex justify-between text-emerald-700 font-semibold">
              <span className="truncate pr-2">
                Khuyến mại{appliedPromotions[0]?.code ? ` (${appliedPromotions[0].code})` : ""}
              </span>
              <span>-{formatVnd(pricing.promotionDiscount)}</span>
            </div>
          )}
          {pricing.orderDiscountAmount > 0 && (
            <div className="flex justify-between text-rose-600 font-semibold">
              <span>Giảm giá HĐ</span>
              <span>-{formatVnd(pricing.orderDiscountAmount)}</span>
            </div>
          )}
          {pricing.serviceChargeAmount > 0 && (
            <div className="flex justify-between text-slate-600 font-medium">
              <span>Phí phục vụ ({Math.round(pricing.serviceChargeRate * 100)}%)</span>
              <span className="font-bold text-slate-800">
                {formatVnd(pricing.serviceChargeAmount)}
              </span>
            </div>
          )}
          <div className="flex justify-between text-slate-600 font-medium">
            <span>
              Thuế VAT {pricing.taxInclusive ? "(đã gồm)" : "(chưa gồm)"}
            </span>
            <span className="font-bold text-slate-800">{formatVnd(pricing.taxTotal)}</span>
          </div>
          {pricing.surcharge > 0 && (
            <div className="flex justify-between text-slate-600 font-medium">
              <span>Phụ thu</span>
              <span className="font-bold text-slate-800">{formatVnd(pricing.surcharge)}</span>
            </div>
          )}
          {toNumber(activeOrder?.pointsDiscount, 0) > 0 && (
            <div className="flex justify-between text-indigo-700 font-semibold">
              <span>Đổi điểm tích lũy</span>
              <span>-{formatVnd(activeOrder!.pointsDiscount!)}</span>
            </div>
          )}
          <div className="flex items-center justify-between border-t border-slate-200 pt-1.5 mt-1 text-base font-black text-slate-900">
            <span>Tổng cộng</span>
            <span className="text-[#0066cc]">
              {formatVnd(Math.max(0, pricing.grandTotal - toNumber(activeOrder?.pointsDiscount, 0)))}
            </span>
          </div>
        </div>

        {/* Sticky 3-Button Operational Action Bar (Báo bếp F10 | Thanh toán F9 | ⋯) */}
        <div className="relative flex items-center gap-1.5">
          <button
            type="button"
            onClick={onSendToKitchen}
            disabled={
              submittingOrder ||
              draftLines.length === 0 ||
              (activeDraft?.mode === "DINE_IN" && !activeDraft?.tableId)
            }
            className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-amber-500 text-xs font-black text-slate-950 hover:bg-amber-600 disabled:opacity-40 transition"
          >
            <Send size={14} />
            <span>{submittingOrder ? "Đang gửi..." : "Báo bếp (F10)"}</span>
          </button>
          <button
            type="button"
            onClick={onOpenCheckout}
            disabled={
              submittingOrder ||
              (!activeOrder && draftLines.length === 0) ||
              (activeDraft?.mode === "DINE_IN" && !activeDraft?.tableId && !activeOrder)
            }
            className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#0066cc] text-xs font-black text-white hover:bg-[#0052a3] disabled:opacity-40 transition shadow-xs"
          >
            <Calculator size={15} />
            <span>Thanh toán (F9)</span>
          </button>
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setFooterMoreOpen((v) => !v)}
              aria-label="Thao tác đơn hàng"
              title="In tạm tính, Chuyển/Gộp/Tách & Thao tác khác"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 transition"
            >
              <MoreHorizontal size={16} />
            </button>
            {footerMoreOpen && (
              <div className="absolute bottom-12 right-0 z-50 w-52 rounded-xl border border-slate-200 bg-white p-1.5 text-xs font-bold shadow-2xl">
                <button
                  type="button"
                  onClick={() => {
                    setFooterMoreOpen(false);
                    onOpenSplitMergeTransfer();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-slate-800 hover:bg-blue-50 hover:text-[#0066cc]"
                >
                  <ArrowLeftRight size={14} /> Chuyển / Gộp / Tách bàn
                </button>
                <button
                  type="button"
                  disabled={!activeOrder}
                  onClick={() => {
                    setFooterMoreOpen(false);
                    onOpenPreBill();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-slate-800 hover:bg-blue-50 hover:text-[#0066cc] disabled:opacity-40"
                >
                  <Printer size={14} /> In tạm tính
                </button>
                <button
                  type="button"
                  disabled={!activeOrder}
                  onClick={() => {
                    setFooterMoreOpen(false);
                    onOpenKitchenDocket();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-slate-800 hover:bg-blue-50 hover:text-[#0066cc] disabled:opacity-40"
                >
                  <Printer size={14} /> In phiếu bếp / bar
                </button>
                <button
                  type="button"
                  disabled={!activeOrder}
                  onClick={() => {
                    setFooterMoreOpen(false);
                    setKitchenHistoryOpen(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-slate-800 hover:bg-blue-50 hover:text-[#0066cc] disabled:opacity-40"
                >
                  <History size={14} /> Lịch sử báo bếp
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Inline 2-Tab Create Customer Modal (Cá nhân | Công ty) */}
      {custModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/55 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !creatingCust) setCustModalOpen(false);
          }}
        >
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-black text-slate-900">Thêm nhanh khách hàng</h3>
              <button
                type="button"
                onClick={() => setCustModalOpen(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X size={16} />
              </button>
            </div>
            <form onSubmit={(e) => void handleCreateQuickCustomer(e)} className="space-y-3 p-5 text-xs">
              <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setCustTab("INDIVIDUAL")}
                  className={`h-8 rounded-md font-bold ${
                    custTab === "INDIVIDUAL" ? "bg-white text-[#0066cc] shadow-xs" : "text-slate-600"
                  }`}
                >
                  Cá nhân
                </button>
                <button
                  type="button"
                  onClick={() => setCustTab("BUSINESS")}
                  className={`h-8 rounded-md font-bold ${
                    custTab === "BUSINESS" ? "bg-white text-[#0066cc] shadow-xs" : "text-slate-600"
                  }`}
                >
                  Công ty / Tổ chức
                </button>
              </div>
              {custError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-semibold text-rose-800">
                  {custError}
                </div>
              )}
              <div>
                <label className="block font-bold text-slate-700">
                  {custTab === "BUSINESS" ? "Tên công ty / đơn vị *" : "Tên khách hàng *"}
                </label>
                <input
                  required
                  value={newCustName}
                  onChange={(e) => setNewCustName(e.target.value)}
                  placeholder={custTab === "BUSINESS" ? "VD: Công ty TNHH ABC" : "VD: Nguyễn Văn A"}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 font-semibold"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700">Số điện thoại</label>
                <input
                  value={newCustPhone}
                  onChange={(e) => setNewCustPhone(e.target.value)}
                  placeholder="09xx..."
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 font-semibold"
                />
              </div>
              {custTab === "BUSINESS" && (
                <div>
                  <label className="block font-bold text-slate-700">Mã số thuế (Xuất HĐĐT)</label>
                  <input
                    value={newCustTaxCode}
                    onChange={(e) => setNewCustTaxCode(e.target.value)}
                    placeholder="VD: 0312345678"
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 font-mono font-bold"
                  />
                </div>
              )}
              <div>
                <label className="block font-bold text-slate-700">Địa chỉ</label>
                <input
                  value={newCustAddress}
                  onChange={(e) => setNewCustAddress(e.target.value)}
                  placeholder="Số nhà, quận/huyện..."
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 font-medium"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCustModalOpen(false)}
                  className="h-9 rounded-lg border border-slate-300 px-4 font-bold text-slate-700"
                >
                  Đóng
                </button>
                <button
                  type="submit"
                  disabled={creatingCust}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 font-bold text-white"
                >
                  {creatingCust && <Loader2 size={13} className="animate-spin" />}
                  Lưu & Chọn khách
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Kitchen Dispatch History Modal */}
      {kitchenHistoryOpen && activeOrder && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/55 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setKitchenHistoryOpen(false);
          }}
        >
          <div className="flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div>
                <h3 className="text-sm font-black text-slate-900">
                  Lịch sử báo bếp · #{activeOrder.id.slice(0, 8).toUpperCase()}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Theo dõi trạng thái từng lượt món đã chuyển bếp/bar
                </p>
              </div>
              <button
                type="button"
                onClick={() => setKitchenHistoryOpen(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X size={16} />
              </button>
            </div>
            <div className="flex-1 divide-y divide-slate-100 overflow-y-auto px-5 py-2 text-xs">
              {(activeOrder.items ?? []).length === 0 ? (
                <div className="py-8 text-center font-semibold text-slate-500">
                  Chưa có món nào được gửi xuống bếp.
                </div>
              ) : (
                (activeOrder.items ?? []).map((it) => {
                  const st = getItemStatusMeta(it.status);
                  return (
                    <div key={it.id} className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 truncate">
                          {formatQty(it.quantity)} × {it.variant?.product?.name ?? "Món"}
                          {it.variant?.name ? ` (${it.variant.name})` : ""}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          Trạm: {it.variant?.product?.kitchenStation ?? "HOT"}
                          {it.firedAt
                            ? ` · Báo lúc ${new Date(it.firedAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}`
                            : ""}
                          {it.note ? ` · "${it.note}"` : ""}
                        </div>
                      </div>
                      <span className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-bold ${st.className}`}>
                        {st.label}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3 text-xs">
              <button
                type="button"
                onClick={() => {
                  setKitchenHistoryOpen(false);
                  onOpenKitchenDocket();
                }}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 font-bold text-[#0066cc]"
              >
                <Printer size={13} /> In phiếu bếp
              </button>
              <button
                type="button"
                onClick={() => setKitchenHistoryOpen(false)}
                className="h-8 rounded-lg bg-[#0066cc] px-4 font-bold text-white"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inline Void Reason Picker Modal */}
      {voidTargetItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="void-item-title"
          className="fixed inset-0 z-[105] flex items-center justify-center bg-slate-900/55 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setVoidTargetItem(null);
          }}
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 id="void-item-title" className="text-base font-black text-slate-900">
                  Hủy món đã gửi bếp
                </h3>
                <p className="mt-0.5 text-xs font-semibold text-slate-600">
                  {formatQty(voidTargetItem.quantity)}
                  {voidTargetItem.variant?.product?.allowDecimalQty
                    ? ` ${voidTargetItem.variant.product.unit || "kg"}`
                    : ""}{" "}
                  × {voidTargetItem.variant?.product?.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setVoidTargetItem(null)}
                aria-label="Đóng"
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X size={17} />
              </button>
            </div>

            {voidReasons.length === 0 ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
                Chưa có danh mục lý do hủy món. Vui lòng liên hệ Quản trị viên cấu hình VoidReason.
              </div>
            ) : (
              <div className="space-y-2 max-h-52 overflow-y-auto">
                {voidReasons.map((reason) => {
                  const active = selectedVoidReasonId === reason.id;
                  return (
                    <button
                      key={reason.id}
                      type="button"
                      onClick={() => setSelectedVoidReasonId(reason.id)}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left text-xs font-bold transition ${
                        active
                          ? "border-rose-500 bg-rose-50 text-rose-900 ring-2 ring-rose-100"
                          : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                      }`}
                    >
                      <span>{reason.label}</span>
                      <div className="flex shrink-0 items-center gap-1">
                        {reason.restoresInventory && (
                          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                            Hoàn kho
                          </span>
                        )}
                        {reason.requiresManagerPin && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                            Cần PIN QL
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            <div>
              <label htmlFor="void-item-note" className="block text-xs font-bold text-slate-700 mb-1">
                Ghi chú thêm (không bắt buộc)
              </label>
              <input
                id="void-item-note"
                value={voidNote}
                onChange={(e) => setVoidNote(e.target.value)}
                placeholder="VD: Khách đổi sang món khác..."
                className="h-9 w-full rounded-xl border border-slate-300 px-3 text-xs font-medium text-slate-900"
              />
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setVoidTargetItem(null)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
              >
                Đóng
              </button>
              <button
                type="button"
                disabled={!selectedVoidReasonId || voidingItemId === voidTargetItem.id}
                onClick={() => void handleConfirmVoid()}
                className="flex-1 rounded-xl bg-rose-600 px-4 py-2 text-xs font-black text-white hover:bg-rose-700 disabled:opacity-45 transition"
              >
                {voidingItemId === voidTargetItem.id ? "Đang hủy..." : "Xác nhận hủy món"}
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
