"use client";

import { useMemo, useState } from "react";
import { AlertCircle, Minus, PauseCircle, Plus, Scale, Tag, X } from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";
import {
  formatQty,
  parseNonNegativeNumber,
  type CourseHoldState,
  type PosProduct,
  type QuickNoteItem,
} from "./types";

const QUICK_WEIGHT_CHIPS = [0.5, 1, 1.2, 1.5, 2] as const;

type VariantModifierModalProps = {
  product: PosProduct;
  quickNotes?: QuickNoteItem[];
  onClose: () => void;
  onConfirm: (params: {
    variantId: string;
    quantity: number;
    customUnitPrice?: number;
    note: string;
    course: number;
    holdState: CourseHoldState;
    seatLabel: string;
    modifierOptionIds: string[];
    modifierNames: string[];
    modifierExtraPrice: number;
  }) => void;
};

function toggleQuickNoteInText(current: string, label: string): string {
  const tokens = current
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const idx = tokens.findIndex((t) => t.toLowerCase() === label.trim().toLowerCase());
  if (idx >= 0) {
    tokens.splice(idx, 1);
  } else {
    tokens.push(label.trim());
  }
  return tokens.join(", ");
}

function hasQuickNoteInText(current: string, label: string): boolean {
  const target = label.trim().toLowerCase();
  return current
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .includes(target);
}

function computeInitialModifierIds(product: PosProduct): string[] {
  const initial: string[] = [];
  for (const group of product.modifierGroups ?? []) {
    let count = 0;
    for (const opt of group.options ?? []) {
      if (opt.isDefault === true && opt.isAvailable !== false) {
        if (group.maxSelect > 0 && count >= group.maxSelect) break;
        initial.push(opt.id);
        count += 1;
      }
    }
  }
  return initial;
}

export function VariantModifierModal({
  product,
  quickNotes = [],
  onClose,
  onConfirm,
}: VariantModifierModalProps) {
  const variants = useMemo(() => product.variants ?? [], [product.variants]);
  const firstAvailableVariant =
    variants.find((v) => v.isAvailable !== false) ?? variants[0];

  const allowDecimalQty = Boolean(product.allowDecimalQty);
  const isOpenPrice = Boolean(product.isOpenPrice);
  const productUnit = product.unit?.trim() || (allowDecimalQty ? "kg" : "Phần");

  const [variantId, setVariantId] = useState<string>(firstAvailableVariant?.id ?? "");
  const [selectedModifierIds, setSelectedModifierIds] = useState<string[]>(() =>
    computeInitialModifierIds(product),
  );
  const [quantity, setQuantity] = useState<number>(1);
  const [qtyInput, setQtyInput] = useState<string>("1");
  const [customPrice, setCustomPrice] = useState<number>(() =>
    Math.max(0, Math.round(toNumber(firstAvailableVariant?.price, 0))),
  );
  const [note, setNote] = useState("");
  const [course, setCourse] = useState(1);
  const [holdState, setHoldState] = useState<CourseHoldState>("NONE");
  const [seatLabel, setSeatLabel] = useState("");

  const selectedVariant = variants.find((v) => v.id === variantId) ?? null;
  const modifierGroups = useMemo(() => product.modifierGroups ?? [], [product.modifierGroups]);

  const matchingQuickNotes = useMemo(() => {
    return quickNotes
      .filter(
        (qn) =>
          qn.isActive &&
          (qn.categoryId === null || (product.categoryId && qn.categoryId === product.categoryId)),
      )
      .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
  }, [product.categoryId, quickNotes]);

  const groupValidation = useMemo(() => {
    const map = new Map<string, { count: number; satisfied: boolean }>();
    for (const group of modifierGroups) {
      const optIds = new Set((group.options ?? []).map((o) => o.id));
      const count = selectedModifierIds.filter((id) => optIds.has(id)).length;
      const minOk = group.minSelect <= 0 || count >= group.minSelect;
      const maxOk = group.maxSelect <= 0 || count <= group.maxSelect;
      map.set(group.id, { count, satisfied: minOk && maxOk });
    }
    return map;
  }, [modifierGroups, selectedModifierIds]);

  const effectiveQty = allowDecimalQty
    ? Math.max(0.05, Number(quantity.toFixed(3)))
    : Math.max(1, Math.round(quantity));

  const allConstraintsSatisfied = useMemo(() => {
    if (!selectedVariant || selectedVariant.isAvailable === false) return false;
    if (!Number.isFinite(quantity) || (allowDecimalQty ? quantity < 0.05 : quantity < 1)) {
      return false;
    }
    for (const group of modifierGroups) {
      if (!groupValidation.get(group.id)?.satisfied) return false;
    }
    return true;
  }, [allowDecimalQty, groupValidation, modifierGroups, quantity, selectedVariant]);

  const selectedModifierObjects = useMemo(() => {
    const allOptions = modifierGroups.flatMap((g) => g.options ?? []);
    return allOptions.filter((opt) => selectedModifierIds.includes(opt.id));
  }, [modifierGroups, selectedModifierIds]);

  const extraPrice = useMemo(
    () => selectedModifierObjects.reduce((s, o) => s + toNumber(o.extraPrice, 0), 0),
    [selectedModifierObjects],
  );
  const baseUnitPrice = isOpenPrice
    ? Math.max(0, Math.round(customPrice))
    : toNumber(selectedVariant?.price, 0);
  const unitPrice = baseUnitPrice + extraPrice;
  const lineTotal = Math.round(unitPrice * effectiveQty);

  function setDecimalOrIntQty(nextVal: number) {
    const clamped = allowDecimalQty
      ? Math.max(0.05, Number(nextVal.toFixed(3)))
      : Math.max(1, Math.round(nextVal));
    setQuantity(clamped);
    setQtyInput(formatQty(clamped));
  }

  function handleSelectVariant(vId: string) {
    setVariantId(vId);
    if (isOpenPrice) {
      const nextVar = variants.find((v) => v.id === vId);
      if (nextVar) {
        setCustomPrice(Math.max(0, Math.round(toNumber(nextVar.price, 0))));
      }
    }
  }

  function toggleModifier(groupId: string, optionId: string, maxSelect: number) {
    const group = modifierGroups.find((g) => g.id === groupId);
    if (!group) return;
    const groupOptIds = new Set((group.options ?? []).map((o) => o.id));

    setSelectedModifierIds((prev) => {
      if (prev.includes(optionId)) {
        return prev.filter((id) => id !== optionId);
      }
      const selectedInGroup = prev.filter((id) => groupOptIds.has(id));
      if (maxSelect === 1) {
        return [...prev.filter((id) => !groupOptIds.has(id)), optionId];
      }
      if (maxSelect > 0 && selectedInGroup.length >= maxSelect) {
        // Capped multi-select: replace oldest or ignore; replacing oldest keeps 1-tap ergonomic
        const withoutOldest = prev.filter((id) => id !== selectedInGroup[0]);
        return [...withoutOldest, optionId];
      }
      return [...prev, optionId];
    });
  }

  function handleConfirm() {
    if (!allConstraintsSatisfied || !selectedVariant) return;
    onConfirm({
      variantId: selectedVariant.id,
      quantity: effectiveQty,
      ...(isOpenPrice ? { customUnitPrice: baseUnitPrice } : {}),
      note: note.trim(),
      course,
      holdState,
      seatLabel: seatLabel.trim(),
      modifierOptionIds: selectedModifierObjects.map((o) => o.id),
      modifierNames: selectedModifierObjects.map((o) => o.name),
      modifierExtraPrice: extraPrice,
    });
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="picker-modal-title"
      className="fixed inset-0 z-[95] flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            {product.imageUrl && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={product.imageUrl}
                alt={product.name}
                className="h-12 w-12 shrink-0 rounded-xl border border-slate-200 object-cover"
              />
            )}
            <div className="min-w-0">
              <h2 id="picker-modal-title" className="truncate text-base font-black text-slate-900">
                {product.name}
              </h2>
              {product.description && (
                <p className="mt-0.5 truncate text-xs font-medium text-slate-600">
                  {product.description}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng tùy chọn món"
            className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-200"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Variants */}
          <div>
            <div className="mb-2 text-xs font-black uppercase tracking-wider text-slate-600">
              Chọn kích cỡ / phân loại
            </div>
            <div className="grid grid-cols-2 gap-2">
              {variants.map((v) => {
                const soldOut = v.isAvailable === false;
                const active = variantId === v.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    disabled={soldOut}
                    onClick={() => handleSelectVariant(v.id)}
                    className={`relative rounded-xl border p-2.5 text-left transition ${
                      soldOut
                        ? "cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400"
                        : active
                          ? "border-[#0066cc] bg-blue-50 text-[#0066cc] ring-2 ring-blue-100"
                          : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-xs font-bold">{v.name || v.sku}</span>
                      {soldOut && (
                        <span className="rounded bg-rose-600 px-1.5 py-0.5 text-[9px] font-black text-white">
                          Hết món
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-sm font-black">{formatVnd(v.price)}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Modifier Groups with strict minSelect / maxSelect */}
          {modifierGroups.map((group) => {
            const state = groupValidation.get(group.id) ?? { count: 0, satisfied: true };
            const isRadio = group.maxSelect === 1;
            return (
              <div key={group.id}>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="text-xs font-black uppercase tracking-wider text-slate-700">
                    {group.name}
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] font-bold">
                    {group.minSelect > 0 && (
                      <span
                        className={`rounded px-1.5 py-0.5 ${
                          state.count >= group.minSelect
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-rose-100 text-rose-700"
                        }`}
                      >
                        Chọn tối thiểu {group.minSelect}
                      </span>
                    )}
                    {group.maxSelect > 0 && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">
                        Tối đa {group.maxSelect}
                      </span>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  {(group.options ?? []).map((opt) => {
                    const soldOut = opt.isAvailable === false;
                    const checked = selectedModifierIds.includes(opt.id);
                    return (
                      <label
                        key={opt.id}
                        className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs font-bold transition ${
                          soldOut
                            ? "cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400"
                            : checked
                              ? "cursor-pointer border-emerald-500 bg-emerald-50 text-emerald-900"
                              : "cursor-pointer border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type={isRadio ? "radio" : "checkbox"}
                            name={isRadio ? `mod-group-${group.id}` : undefined}
                            disabled={soldOut}
                            checked={checked}
                            onChange={() => toggleModifier(group.id, opt.id, group.maxSelect)}
                            className="h-4 w-4 shrink-0 accent-emerald-600"
                          />
                          <span className="truncate">{opt.name}</span>
                          {soldOut && (
                            <span className="shrink-0 rounded bg-rose-600 px-1.5 py-0.5 text-[9px] font-black text-white">
                              Hết món
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 text-slate-600">
                          {toNumber(opt.extraPrice, 0) > 0
                            ? `+${formatVnd(opt.extraPrice)}`
                            : "Miễn phí"}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {/* Course, Hold & Seat Label */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <span className="text-[11px] font-bold text-slate-600 mr-1">Thứ tự ra món:</span>
                {[1, 2, 3].map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setCourse(c)}
                    className={`h-7 rounded-lg px-2.5 text-xs font-bold transition ${
                      course === c
                        ? "bg-indigo-600 text-white"
                        : "bg-white border border-slate-200 text-slate-700"
                    }`}
                  >
                    Món {c}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setHoldState((prev) => (prev === "HELD" ? "NONE" : "HELD"))}
                className={`flex h-7 items-center gap-1 rounded-lg px-2.5 text-xs font-bold transition ${
                  holdState === "HELD"
                    ? "bg-amber-500 text-slate-950"
                    : "bg-white border border-slate-200 text-slate-700"
                }`}
              >
                <PauseCircle size={13} />
                <span>{holdState === "HELD" ? "Giữ món (Hold)" : "Ra ngay"}</span>
              </button>
            </div>

            <div className="grid grid-cols-[120px_1fr] gap-2.5 items-end">
              <div>
                <label htmlFor="picker-seat" className="block text-[11px] font-bold text-slate-600 mb-1">
                  Số ghế
                </label>
                <input
                  id="picker-seat"
                  value={seatLabel}
                  onChange={(e) => setSeatLabel(e.target.value)}
                  placeholder="Ghế 1..."
                  className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold"
                />
              </div>
              <div>
                <label htmlFor="picker-note" className="block text-[11px] font-bold text-slate-600 mb-1">
                  Ghi chú bếp
                </label>
                <input
                  id="picker-note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Ít đường, ít đá, không hành..."
                  className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium"
                />
              </div>
            </div>

            {/* 1-Tap Quick Note Chips (G5) */}
            {matchingQuickNotes.length > 0 && (
              <div className="pt-0.5">
                <div className="mb-1.5 text-[10px] font-black uppercase tracking-wider text-slate-500">
                  Ghi chú nhanh (chạm để thêm / bỏ)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {matchingQuickNotes.map((qn) => {
                    const active = hasQuickNoteInText(note, qn.label);
                    return (
                      <button
                        key={qn.id}
                        type="button"
                        onClick={() => setNote((prev) => toggleQuickNoteInText(prev, qn.label))}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                          active
                            ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                            : "border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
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

          {/* Open Price Input for Market-Price Dishes (G8) */}
          {isOpenPrice && (
            <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-3 space-y-1.5">
              <label
                htmlFor="picker-open-price"
                className="flex items-center gap-1.5 text-xs font-black text-amber-900"
              >
                <Tag size={13} />
                <span>Giá thời giá (VNĐ / {productUnit})</span>
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="picker-open-price"
                  type="number"
                  min={0}
                  step={1000}
                  value={customPrice === 0 ? "" : customPrice}
                  placeholder="Nhập giá thời giá..."
                  onChange={(e) => setCustomPrice(Math.round(parseNonNegativeNumber(e.target.value)))}
                  className="h-10 flex-1 rounded-lg border border-amber-300 bg-white px-3 text-right text-sm font-black text-slate-900 focus:border-[#0066cc] focus:outline-none"
                />
                <span className="text-xs font-bold text-amber-900">đ / {productUnit}</span>
              </div>
            </div>
          )}

          {/* Quantity / Decimal Weight Selector (G8) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                {allowDecimalQty && <Scale size={14} className="text-[#0066cc]" />}
                <span>
                  {allowDecimalQty ? `Trọng lượng / Số lượng (${productUnit})` : "Số lượng"}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="Giảm số lượng"
                  onClick={() => setDecimalOrIntQty(quantity - (allowDecimalQty ? 0.1 : 1))}
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 bg-white hover:bg-slate-100"
                >
                  <Minus size={14} />
                </button>
                <div className="relative flex items-center">
                  <input
                    aria-label="Số lượng"
                    type="number"
                    step={allowDecimalQty ? "0.05" : "1"}
                    min={allowDecimalQty ? "0.05" : "1"}
                    value={qtyInput}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setQtyInput(raw);
                      const parsed = Number(raw);
                      if (Number.isFinite(parsed) && parsed > 0) {
                        setQuantity(
                          allowDecimalQty
                            ? Number(parsed.toFixed(3))
                            : Math.max(1, Math.round(parsed)),
                        );
                      }
                    }}
                    onBlur={() => setDecimalOrIntQty(quantity)}
                    className={`h-9 rounded-lg border border-slate-300 text-center text-sm font-black ${
                      allowDecimalQty ? "w-20" : "w-14"
                    }`}
                  />
                  {allowDecimalQty && (
                    <span className="ml-1.5 text-xs font-bold text-slate-600">{productUnit}</span>
                  )}
                </div>
                <button
                  type="button"
                  aria-label="Tăng số lượng"
                  onClick={() => setDecimalOrIntQty(quantity + (allowDecimalQty ? 0.1 : 1))}
                  className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#0066cc] text-white hover:bg-[#0052a3]"
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>

            {allowDecimalQty && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-slate-500">Chọn nhanh:</span>
                {QUICK_WEIGHT_CHIPS.map((w) => {
                  const active = Math.abs(quantity - w) < 0.001;
                  return (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setDecimalOrIntQty(w)}
                      className={`h-7 rounded-lg border px-2.5 text-xs font-bold transition ${
                        active
                          ? "border-[#0066cc] bg-[#0066cc] text-white"
                          : "border-slate-200 bg-white text-slate-700 hover:border-blue-300"
                      }`}
                    >
                      {w} {productUnit}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {!allConstraintsSatisfied && (
            <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
              <AlertCircle size={14} className="shrink-0 text-amber-600" />
              <span>Vui lòng chọn đầy đủ các nhóm tùy chọn bắt buộc trước khi thêm vào đơn.</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex gap-2 border-t border-slate-200 bg-slate-50 p-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
          >
            Hủy
          </button>
          <button
            type="button"
            disabled={!allConstraintsSatisfied}
            onClick={handleConfirm}
            className="flex-1 rounded-xl bg-[#0066cc] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#0052a3] disabled:opacity-45 transition"
          >
            Thêm vào đơn · {formatVnd(lineTotal)}
          </button>
        </div>
      </div>
    </div>
  );
}
