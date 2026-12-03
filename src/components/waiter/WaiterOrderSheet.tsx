"use client";

import { useMemo, useState } from "react";
import {
  BellRing,
  Clock3,
  Flame,
  Minus,
  Plus,
  Search,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";
import { formatQty } from "@/components/pos/types";
import type {
  PosOrder,
  PosOrderItem,
  PosProduct,
  PosTable,
  QuickNoteItem,
  WaiterDraftLine,
} from "./types";

type WaiterOrderSheetProps = {
  selectedTable: PosTable | null;
  activeOrder: PosOrder | null;
  products: PosProduct[];
  quickNotes: QuickNoteItem[];
  draftLines: WaiterDraftLine[];
  submittingOrder: boolean;
  firingItemId: string | null;
  onSelectProduct: (product: PosProduct) => void;
  onUpdateDraftQty: (lineKey: string, nextQty: number) => void;
  onUpdateDraftNote: (lineKey: string, note: string) => void;
  onRemoveDraftLine: (lineKey: string) => void;
  onSendToKitchen: () => void;
  onFireHeldItem: (item: PosOrderItem) => void;
  onOpenBillRequest: () => void;
  onSwitchToTables: () => void;
};

function getItemStatusBadge(status: string): { label: string; className: string } {
  switch (status) {
    case "PENDING":
      return { label: "Chờ bếp", className: "bg-slate-100 text-slate-700" };
    case "PREPARING":
      return { label: "Đang làm", className: "bg-amber-100 text-amber-800" };
    case "READY":
      return { label: "Sẵn sàng", className: "bg-emerald-100 text-emerald-800" };
    case "SERVED":
      return { label: "Đã ra", className: "bg-blue-100 text-blue-800" };
    case "CANCELLED":
      return { label: "Đã hủy", className: "bg-rose-100 text-rose-700" };
    default:
      return { label: status, className: "bg-slate-100 text-slate-700" };
  }
}

export function WaiterOrderSheet({
  selectedTable,
  activeOrder,
  products,
  quickNotes,
  draftLines,
  submittingOrder,
  firingItemId,
  onSelectProduct,
  onUpdateDraftQty,
  onUpdateDraftNote,
  onRemoveDraftLine,
  onSendToKitchen,
  onFireHeldItem,
  onOpenBillRequest,
  onSwitchToTables,
}: WaiterOrderSheetProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState("all");
  const [selectedLineKey, setSelectedLineKey] = useState<string | null>(null);

  const categories = useMemo(
    () => ["all", ...new Set(products.map((p) => p.category))],
    [products],
  );

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      const byCat = activeCategory === "all" || p.category === activeCategory;
      const byQ =
        !q ||
        p.name.toLowerCase().includes(q) ||
        (p.variants ?? []).some((v) => v.sku.toLowerCase().includes(q));
      return byCat && byQ;
    });
  }, [activeCategory, products, searchQuery]);

  const totalDraftQty = useMemo(
    () => draftLines.reduce((s, l) => s + l.quantity, 0),
    [draftLines],
  );

  const selectedLine = selectedLineKey
    ? draftLines.find((l) => l.lineKey === selectedLineKey) ?? null
    : draftLines[0] ?? null;

  const matchingQuickNotes = useMemo(() => {
    if (!selectedLine) return [];
    const catId = selectedLine.variant.product.categoryId;
    return quickNotes
      .filter((qn) => qn.isActive && (qn.categoryId === null || (catId && qn.categoryId === catId)))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
  }, [quickNotes, selectedLine]);

  if (!selectedTable) {
    return (
      <div className="p-6 text-center space-y-3">
        <p className="text-sm font-bold text-slate-600">
          Vui lòng chọn bàn từ Sơ đồ bàn để gọi món.
        </p>
        <button
          type="button"
          onClick={onSwitchToTables}
          className="inline-flex h-11 items-center justify-center rounded-xl bg-[#0066cc] px-5 text-sm font-black text-white"
        >
          Về Sơ đồ bàn
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col pb-24">
      {/* Table Summary Header */}
      <div className="sticky top-14 z-20 border-b border-slate-200 bg-white px-3 py-2.5 space-y-2 shadow-2xs">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-base font-black text-slate-900 truncate">
                {selectedTable.name}
              </span>
              {selectedTable.group && (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                  {selectedTable.group}
                </span>
              )}
              {activeOrder && (
                <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-black text-[#0066cc]">
                  {formatVnd(activeOrder.totalAmount)}
                </span>
              )}
            </div>
          </div>

          {activeOrder && (
            <button
              type="button"
              onClick={onOpenBillRequest}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-rose-600 px-3 text-xs font-black text-white hover:bg-rose-700 active:scale-[0.98]"
            >
              <BellRing size={14} />
              <span>Báo tính tiền</span>
            </button>
          )}
        </div>

        {/* Search + Categories */}
        <div className="flex h-10 items-center rounded-xl border border-slate-300 bg-slate-50 px-3 focus-within:border-[#0066cc] focus-within:bg-white">
          <Search size={15} className="shrink-0 text-slate-400" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm món nhanh..."
            aria-label="Tìm món"
            className="min-w-0 flex-1 bg-transparent px-2 text-sm font-semibold text-slate-900 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Xóa tìm kiếm"
              className="text-slate-400"
            >
              <X size={15} />
            </button>
          )}
        </div>

        <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setActiveCategory(cat)}
              className={`h-8 shrink-0 rounded-lg px-3 text-xs font-bold transition whitespace-nowrap ${
                activeCategory === cat
                  ? "bg-[#0066cc] text-white"
                  : "bg-slate-100 text-slate-700"
              }`}
            >
              {cat === "all" ? "Tất cả" : cat}
            </button>
          ))}
        </div>
      </div>

      {/* Draft Cart Preview + QuickNote Chips */}
      {draftLines.length > 0 && (
        <div className="m-3 rounded-2xl border border-orange-200 bg-orange-50/70 p-3 space-y-2">
          <div className="text-xs font-black uppercase text-orange-800">
            Món chờ gửi bếp ({formatQty(totalDraftQty)})
          </div>
          <div className="space-y-2">
            {draftLines.map((line) => {
              const isSelected = selectedLine?.lineKey === line.lineKey;
              const isDecimal = Boolean(line.variant.product.allowDecimalQty);
              const step = isDecimal ? 0.1 : 1;
              return (
                <div
                  key={line.lineKey}
                  onClick={() => setSelectedLineKey(line.lineKey)}
                  className={`rounded-xl border bg-white p-2.5 ${
                    isSelected ? "border-[#0066cc] ring-1 ring-blue-200" : "border-orange-200"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-black text-slate-900 truncate">
                        {line.variant.product.name}
                        {line.variant.name ? ` (${line.variant.name})` : ""}
                      </div>
                      {line.modifierNames.length > 0 && (
                        <div className="text-[11px] font-semibold text-emerald-700">
                          + {line.modifierNames.join(", ")}
                        </div>
                      )}
                      {line.note && (
                        <div className="text-[11px] font-semibold text-amber-700">
                          Ghi chú: {line.note}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          const next = Number((line.quantity - step).toFixed(3));
                          if (next <= (isDecimal ? 0.04 : 0)) onRemoveDraftLine(line.lineKey);
                          else onUpdateDraftQty(line.lineKey, next);
                        }}
                        className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 active:scale-95"
                      >
                        <Minus size={16} />
                      </button>
                      <span className="min-w-7 text-center text-sm font-black tabular-nums">
                        {formatQty(line.quantity)}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdateDraftQty(
                            line.lineKey,
                            Number((line.quantity + step).toFixed(3)),
                          );
                        }}
                        className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#0066cc] text-white active:scale-95"
                      >
                        <Plus size={16} />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveDraftLine(line.lineKey);
                        }}
                        aria-label="Xóa món nháp"
                        className="flex h-11 w-11 items-center justify-center rounded-xl text-rose-600 hover:bg-rose-50 active:scale-95"
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {selectedLine && matchingQuickNotes.length > 0 && (
            <div className="pt-1 space-y-1">
              <div className="text-[10px] font-bold uppercase text-slate-600">
                Ghi chú nhanh cho: {selectedLine.variant.product.name}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {matchingQuickNotes.slice(0, 10).map((qn) => {
                  const tokens = selectedLine.note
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
                        onUpdateDraftNote(selectedLine.lineKey, nextTokens.join(", "));
                      }}
                      className={`h-8 rounded-lg border px-2.5 text-xs font-bold transition ${
                        active
                          ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                          : "border-slate-200 bg-white text-slate-700"
                      }`}
                    >
                      {qn.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Existing Sent Order Items (Read-only + Fire Held) */}
      {activeOrder && (activeOrder.items?.length ?? 0) > 0 && (
        <div className="mx-3 mt-2 rounded-2xl border border-slate-200 bg-white p-3 space-y-2">
          <div className="text-xs font-black uppercase text-slate-600">
            Món đã gửi bếp ({activeOrder.items.filter((i) => i.status !== "CANCELLED").length})
          </div>
          <div className="space-y-1.5">
            {activeOrder.items
              .filter((i) => i.status !== "CANCELLED")
              .map((item) => {
                const badge = getItemStatusBadge(item.status);
                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-2.5 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-slate-900 truncate">
                        {formatQty(item.quantity)} × {item.variant?.product?.name ?? "Món"}
                        {item.variant?.name ? ` (${item.variant.name})` : ""}
                      </div>
                      {item.note && (
                        <div className="text-[10px] font-semibold text-amber-700 truncate">
                          {item.note}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {item.holdState === "HELD" && (
                        <button
                          type="button"
                          disabled={firingItemId === item.id}
                          onClick={() => onFireHeldItem(item)}
                          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-orange-600 px-3 text-xs font-black text-white active:scale-95"
                        >
                          <Flame size={14} />
                          <span>Ra món</span>
                        </button>
                      )}
                      <span className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${badge.className}`}>
                        {badge.label}
                      </span>
                    </div>
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {/* 2-Column Touch Menu Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 p-3">
        {filteredProducts.map((product) => {
          const variants = product.variants ?? [];
          const firstAvail = variants.find((v) => v.isAvailable !== false) ?? variants[0];
          const allSoldOut =
            variants.length > 0 && variants.every((v) => v.isAvailable === false);
          const isTimed = product.productType === "TIMED_SERVICE";

          return (
            <button
              key={product.id}
              type="button"
              disabled={allSoldOut}
              onClick={() => onSelectProduct(product)}
              className={`relative flex min-h-28 flex-col justify-between rounded-2xl border p-3 text-left transition active:scale-[0.98] ${
                allSoldOut
                  ? "border-slate-200 bg-slate-100 opacity-60 cursor-not-allowed"
                  : "border-slate-200 bg-white shadow-xs hover:border-[#0066cc]"
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-1">
                  <span className="text-xs font-black text-slate-900 line-clamp-2">
                    {product.name}
                  </span>
                  {!allSoldOut && (
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-[#0066cc]">
                      <Plus size={15} />
                    </span>
                  )}
                </div>
                {isTimed && (
                  <span className="mt-1 inline-flex items-center gap-1 rounded bg-teal-100 px-1.5 py-0.5 text-[10px] font-black text-teal-900">
                    <Clock3 size={10} />
                    Tính giờ
                  </span>
                )}
              </div>

              <div className="mt-2 flex items-center justify-between">
                <span className="text-xs font-black text-[#0066cc]">
                  {isTimed
                    ? `${formatVnd(product.hourlyRate ?? toNumber(firstAvail?.price ?? product.price, 0))}/h`
                    : formatVnd(toNumber(firstAvail?.price ?? product.price, 0))}
                </span>
                {allSoldOut && (
                  <span className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-black text-white">
                    Hết
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Sticky Send-to-Kitchen Bar above Bottom Nav */}
      {draftLines.length > 0 && (
        <div className="fixed bottom-16 left-0 right-0 z-30 border-t border-slate-200 bg-white/95 px-3 py-2.5 backdrop-blur-xs">
          <button
            type="button"
            disabled={submittingOrder}
            onClick={onSendToKitchen}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-amber-500 text-sm font-black text-slate-950 shadow-md hover:bg-amber-600 disabled:opacity-50"
          >
            <Send size={16} />
            <span>
              {submittingOrder
                ? "Đang gửi bếp..."
                : `Gửi bếp (${formatQty(totalDraftQty)} món) · ${selectedTable.name}`}
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
