"use client";

import { useMemo, useState, type RefObject } from "react";
import { Ban, CheckCircle2, Clock3, Eye, EyeOff, LayoutGrid, List, Plus, Search, X } from "lucide-react";
import { formatVnd } from "@/lib/format";
import type { PosProduct, PosVariant, ResolvedDraftLine } from "./types";

type MenuCatalogPanelProps = {
  products: PosProduct[];
  draftLines: ResolvedDraftLine[];
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  loadingData: boolean;
  visible: boolean;
  canManage86: boolean;
  toggling86Id: string | null;
  menuViewMode?: "grid" | "list";
  menuFontSize?: "sm" | "md" | "lg";
  hideSearch?: boolean;
  onChangeMenuViewMode?: (mode: "grid" | "list") => void;
  onToggleHideSearch?: () => void;
  onProductClick: (product: PosProduct) => void;
  onSkuEnterAdd: (skuOrQuery: string) => void;
  onToggleVariant86: (variant: PosVariant, productName: string) => void;
};

export function MenuCatalogPanel({
  products,
  draftLines,
  searchQuery,
  onSearchQueryChange,
  searchInputRef,
  loadingData,
  visible,
  canManage86,
  toggling86Id,
  menuViewMode: externalViewMode,
  menuFontSize = "md",
  hideSearch: externalHideSearch,
  onChangeMenuViewMode,
  onToggleHideSearch,
  onProductClick,
  onSkuEnterAdd,
  onToggleVariant86,
}: MenuCatalogPanelProps) {
  const [activeCategory, setActiveCategory] = useState("all");
  const [eightySixMode, setEightySixMode] = useState(false);
  const [localViewMode, setLocalViewMode] = useState<"grid" | "list">("grid");
  const [localHideSearch, setLocalHideSearch] = useState(false);
  const [sortBy, setSortBy] = useState<"default" | "alpha" | "price_asc" | "price_desc">("default");

  const viewMode = externalViewMode ?? localViewMode;
  const hideSearch = externalHideSearch ?? localHideSearch;

  const categories = useMemo(
    () => ["all", ...new Set(products.map((p) => p.category))],
    [products],
  );

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = products.filter((product) => {
      const byCategory = activeCategory === "all" || product.category === activeCategory;
      const bySearch =
        !q ||
        product.name.toLowerCase().includes(q) ||
        (product.variants ?? []).some((v) => v.sku.toLowerCase().includes(q));
      return byCategory && bySearch;
    });
    if (sortBy === "alpha") {
      return [...list].sort((a, b) => a.name.localeCompare(b.name, "vi"));
    }
    if (sortBy === "price_asc") {
      return [...list].sort((a, b) => (a.variants?.[0]?.price ?? a.price) - (b.variants?.[0]?.price ?? b.price));
    }
    if (sortBy === "price_desc") {
      return [...list].sort((a, b) => (b.variants?.[0]?.price ?? b.price) - (a.variants?.[0]?.price ?? a.price));
    }
    return list;
  }, [activeCategory, products, searchQuery, sortBy]);

  const cartQtyByProduct = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of draftLines) {
      const pid = line.variant.product.id;
      map.set(pid, (map.get(pid) ?? 0) + line.quantity);
    }
    return map;
  }, [draftLines]);

  return (
    <main
      className={`min-h-0 flex-col bg-white ${
        visible ? "flex" : "hidden xl:flex"
      }`}
    >
      {/* Search + Sort + Grid/List + 1-tap 86 Toggle Row */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-200 bg-slate-50/70 px-3 py-2">
        {!hideSearch && (
          <div className="flex h-9 min-w-[180px] flex-1 items-center rounded-lg border border-slate-300 bg-white px-2.5 focus-within:border-[#0066cc] focus-within:ring-2 focus-within:ring-blue-100 transition">
            <Search size={15} className="shrink-0 text-slate-400" />
            <input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => onSearchQueryChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && searchQuery.trim().length > 0) {
                  e.preventDefault();
                  onSkuEnterAdd(searchQuery.trim());
                }
              }}
              placeholder="Tìm món, quét barcode / SKU (F3)"
              aria-label="Tìm kiếm thực đơn hoặc quét mã vạch"
              className="h-full min-w-0 flex-1 bg-transparent px-2 text-xs font-semibold text-slate-900 placeholder:text-slate-400 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchQueryChange("")}
                aria-label="Xóa từ khóa tìm kiếm"
                className="text-slate-400 hover:text-slate-700"
              >
                <X size={14} />
              </button>
            )}
          </div>
        )}

        <select
          aria-label="Sắp xếp thực đơn"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
          className="h-9 rounded-lg border border-slate-300 bg-white px-2 text-[11px] font-bold text-slate-700"
        >
          <option value="default">Mặc định</option>
          <option value="alpha">Tên A → Z</option>
          <option value="price_asc">Giá tăng</option>
          <option value="price_desc">Giá giảm</option>
        </select>

        <div className="flex items-center rounded-lg border border-slate-300 bg-white p-0.5">
          <button
            type="button"
            onClick={() => (onChangeMenuViewMode ? onChangeMenuViewMode("grid") : setLocalViewMode("grid"))}
            title="Dạng lưới thẻ"
            aria-label="Dạng lưới"
            className={`flex h-7 w-7 items-center justify-center rounded-md ${
              viewMode === "grid" ? "bg-[#0066cc] text-white" : "text-slate-500 hover:text-slate-800"
            }`}
          >
            <LayoutGrid size={13} />
          </button>
          <button
            type="button"
            onClick={() => (onChangeMenuViewMode ? onChangeMenuViewMode("list") : setLocalViewMode("list"))}
            title="Dạng danh sách gọn"
            aria-label="Dạng danh sách"
            className={`flex h-7 w-7 items-center justify-center rounded-md ${
              viewMode === "list" ? "bg-[#0066cc] text-white" : "text-slate-500 hover:text-slate-800"
            }`}
          >
            <List size={13} />
          </button>
        </div>

        <button
          type="button"
          onClick={() => (onToggleHideSearch ? onToggleHideSearch() : setLocalHideSearch((v) => !v))}
          title={hideSearch ? "Hiện thanh tìm kiếm" : "Ẩn thanh tìm kiếm"}
          aria-label={hideSearch ? "Hiện tìm kiếm" : "Ẩn tìm kiếm"}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 hover:text-[#0066cc]"
        >
          {hideSearch ? <Eye size={14} /> : <EyeOff size={14} />}
        </button>

        {canManage86 && (
          <button
            type="button"
            onClick={() => setEightySixMode((prev) => !prev)}
            className={`flex h-9 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-bold transition whitespace-nowrap ${
              eightySixMode
                ? "border-rose-500 bg-rose-600 text-white shadow-xs"
                : "border-slate-300 bg-white text-slate-700 hover:border-rose-300 hover:text-rose-700"
            }`}
          >
            <Ban size={14} />
            <span>Hết món (86)</span>
          </button>
        )}
      </div>

      {eightySixMode && (
        <div className="shrink-0 bg-rose-50 border-b border-rose-200 px-3 py-1.5 text-[11px] font-bold text-rose-800 flex items-center justify-between gap-2">
          <span>Chế độ 86 đang bật: Chạm vào biến thể món để bật/tắt trạng thái Hết món ngay lập tức.</span>
          <button
            type="button"
            onClick={() => setEightySixMode(false)}
            className="shrink-0 rounded bg-rose-600 px-2 py-0.5 text-white hover:bg-rose-700"
          >
            Xong
          </button>
        </div>
      )}

      {/* Category Pills */}
      <div className="flex shrink-0 gap-1.5 overflow-x-auto no-scrollbar border-b border-slate-200 px-3 py-2">
        {categories.map((category) => (
          <button
            key={category}
            type="button"
            onClick={() => setActiveCategory(category)}
            className={`h-8 shrink-0 whitespace-nowrap rounded-lg px-3.5 text-xs font-bold transition ${
              activeCategory === category
                ? "bg-[#0066cc] text-white shadow-xs"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            {category === "all" ? "Tất cả" : category}
          </button>
        ))}
      </div>

      {/* Product Grid */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {loadingData && products.length === 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-3 2xl:grid-cols-4 gap-2.5 animate-pulse">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <div key={n} className="h-36 rounded-xl bg-slate-100" />
            ))}
          </div>
        ) : filteredProducts.length === 0 ? (
          <div className="py-16 text-center text-sm font-semibold text-slate-500">
            Không tìm thấy món phù hợp{searchQuery ? ` với "${searchQuery}"` : ""}.
          </div>
        ) : (
          <div
            className={
              viewMode === "list"
                ? "grid grid-cols-1 sm:grid-cols-2 gap-1.5 content-start"
                : "grid grid-cols-2 content-start gap-2.5 sm:grid-cols-3 lg:grid-cols-3 2xl:grid-cols-4"
            }
          >
            {filteredProducts.map((product) => {
              const variants = product.variants ?? [];
              const firstAvailable = variants.find((v) => v.isAvailable !== false) ?? variants[0];
              const allSoldOut =
                variants.length > 0 && variants.every((v) => v.isAvailable === false);
              const someSoldOut =
                !allSoldOut && variants.some((v) => v.isAvailable === false);
              const qtyInCart = cartQtyByProduct.get(product.id) ?? 0;
              const hasChoices =
                variants.length > 1 || (product.modifierGroups?.length ?? 0) > 0;
              const station = product.kitchenStation ?? product.station;
              const titleSizeCls =
                menuFontSize === "lg"
                  ? "text-sm sm:text-base"
                  : menuFontSize === "sm"
                    ? "text-[11px]"
                    : "text-xs sm:text-sm";
              const unitPriceDisplay =
                product.productType === "TIMED_SERVICE"
                  ? `${formatVnd(product.hourlyRate ?? firstAvailable?.price ?? product.price ?? 0)}/giờ`
                  : formatVnd(firstAvailable?.price ?? product.price ?? 0);

              // In 86 mode: render clean variant 86 toggles directly on the card
              if (eightySixMode) {
                return (
                  <div
                    key={product.id}
                    className={`flex flex-col rounded-xl border p-2.5 transition ${
                      allSoldOut
                        ? "border-rose-300 bg-rose-50/70"
                        : "border-slate-200 bg-white"
                    }`}
                  >
                    <div className={`font-black text-slate-900 line-clamp-2 ${titleSizeCls}`}>
                      {product.name}
                    </div>
                    <div className="mt-2 space-y-1.5">
                      {variants.map((v) => {
                        const available = v.isAvailable !== false;
                        const busy = toggling86Id === v.id;
                        return (
                          <button
                            key={v.id}
                            type="button"
                            disabled={busy}
                            onClick={() => onToggleVariant86(v, product.name)}
                            className={`flex w-full items-center justify-between gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-bold transition disabled:opacity-50 ${
                              available
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-rose-50 hover:border-rose-300 hover:text-rose-800"
                                : "border-rose-300 bg-rose-100 text-rose-900 hover:bg-emerald-50 hover:border-emerald-300 hover:text-emerald-800"
                            }`}
                          >
                            <span className="truncate">{v.name || v.sku}</span>
                            <span className="inline-flex items-center gap-0.5 shrink-0">
                              {available ? <CheckCircle2 size={12} /> : <Ban size={12} />}
                              {available ? "Còn" : "Hết món"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              }

              // Compact horizontal row in List Mode OR when product has no image
              if (viewMode === "list" || !product.imageUrl) {
                return (
                  <button
                    key={product.id}
                    type="button"
                    disabled={allSoldOut}
                    onClick={() => onProductClick(product)}
                    className={`group relative flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${
                      allSoldOut
                        ? "cursor-not-allowed border-slate-200 bg-slate-100/90 opacity-70"
                        : "border-slate-200 bg-white hover:border-[#0066cc] hover:shadow-sm"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className={`line-clamp-2 font-bold text-slate-900 ${titleSizeCls}`}>
                        {product.name}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] font-semibold text-slate-500">
                        <span>{firstAvailable?.sku}</span>
                        {station && <span>· {station}</span>}
                        {product.productType === "TIMED_SERVICE" && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-teal-100 px-1 text-teal-800">
                            <Clock3 size={9} /> Tính giờ
                          </span>
                        )}
                        {hasChoices && <span className="text-[#0066cc]">· Size/Topping</span>}
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <span className="rounded bg-blue-50 px-1.5 py-0.5 text-xs font-black text-[#0066cc]">
                        {unitPriceDisplay}
                      </span>
                      {allSoldOut && (
                        <span className="rounded bg-rose-600 px-1.5 py-0.5 text-[9px] font-black text-white">
                          Hết món
                        </span>
                      )}
                    </div>
                    {qtyInCart > 0 && !allSoldOut && (
                      <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-emerald-600 px-1 text-[10px] font-black text-white shadow ring-2 ring-white">
                        {qtyInCart}
                      </span>
                    )}
                  </button>
                );
              }

              return (
                <button
                  key={product.id}
                  type="button"
                  disabled={allSoldOut}
                  onClick={() => onProductClick(product)}
                  className={`group relative flex min-h-44 flex-col overflow-hidden rounded-xl border text-left shadow-xs transition ${
                    allSoldOut
                      ? "cursor-not-allowed border-slate-200 bg-slate-100/90 opacity-75"
                      : "border-slate-200 bg-white hover:border-[#0066cc] hover:shadow-md"
                  }`}
                >
                  {/* Dish Thumbnail */}
                  <div className="relative h-24 w-full shrink-0 overflow-hidden bg-slate-100">
                    {product.imageUrl ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={product.imageUrl}
                        alt={product.name}
                        loading="lazy"
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                      />
                    ) : (
                      <div
                        className={`flex h-full w-full items-center justify-center ${
                          allSoldOut
                            ? "bg-slate-200 text-slate-500"
                            : "bg-gradient-to-br from-blue-50 to-slate-100 text-[#0066cc]"
                        }`}
                      >
                        <ChefHat size={24} />
                      </div>
                    )}
                    <span className="absolute bottom-1.5 right-1.5 rounded-md bg-white/95 px-1.5 py-0.5 text-[11px] font-black text-[#0066cc] shadow-xs backdrop-blur-[2px]">
                      {product.productType === "TIMED_SERVICE"
                        ? `${formatVnd(product.hourlyRate ?? firstAvailable?.price ?? product.price ?? 0)}/giờ`
                        : formatVnd(firstAvailable?.price ?? product.price ?? 0)}
                    </span>
                    {product.productType === "TIMED_SERVICE" && (
                      <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-md bg-teal-600/95 px-1.5 py-0.5 text-[10px] font-black text-white shadow-xs">
                        <Clock3 size={10} />
                        Tính giờ
                      </span>
                    )}
                  </div>

                  <div className="flex flex-1 flex-col p-2.5">
                    <div className="line-clamp-2 text-xs sm:text-sm font-bold text-slate-900">
                      {product.name}
                    </div>
                    <div className="mt-0.5 text-[10px] font-semibold text-slate-500 truncate">
                      {firstAvailable?.sku}
                      {hasChoices ? " · Size/Topping" : ""}
                    </div>

                    <div className="mt-auto flex items-center justify-between gap-1 pt-2 text-[10px] font-bold uppercase text-slate-500">
                      <span className="truncate">
                        {station ? `${station} · ` : ""}
                        {product.category}
                      </span>
                      {!allSoldOut && (
                        <Plus
                          size={15}
                          className="shrink-0 text-slate-500 group-hover:text-[#0066cc]"
                        />
                      )}
                    </div>

                    {/* Partial sold-out indicator */}
                    {someSoldOut && (
                      <span className="mt-1 inline-block w-fit rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-black text-amber-800">
                        Một số size đã hết
                      </span>
                    )}
                  </div>

                  {/* Full Sold-Out (86) Disabled Overlay */}
                  {allSoldOut && (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-slate-900/35">
                      <span className="rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-black uppercase tracking-wide text-white shadow-md">
                        Hết món
                      </span>
                    </div>
                  )}

                  {/* Quantity badge in draft cart */}
                  {qtyInCart > 0 && !allSoldOut && (
                    <span className="absolute -right-1.5 -top-1.5 flex h-6 min-w-6 items-center justify-center rounded-full bg-emerald-600 px-1.5 text-xs font-black text-white shadow-md ring-2 ring-white">
                      {qtyInCart}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}
