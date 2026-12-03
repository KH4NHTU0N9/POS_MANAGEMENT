"use client";

import { use, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  Bike,
  CheckCircle2,
  MapPin,
  Minus,
  Plus,
  Search,
  ShoppingBag,
  ShoppingCart,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { formatVnd } from "@/lib/format";

type StoreModifierOption = {
  id: string;
  name: string;
  extraPrice: number;
  isAvailable?: boolean;
  isDefault?: boolean;
};

type StoreModifierGroup = {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: StoreModifierOption[];
};

type StoreVariant = {
  id: string;
  name: string | null;
  sku: string;
  price: number;
  isAvailable?: boolean;
};

type StoreProduct = {
  id: string;
  name: string;
  description?: string | null;
  imageUrl?: string | null;
  category: string;
  variants: StoreVariant[];
  modifierGroups?: StoreModifierGroup[];
};

type StoreBranchInfo = {
  id: string;
  name: string;
  slug: string;
  address: string;
  taxRate: number;
  serviceChargeRate: number;
  taxInclusive: boolean;
  defaultDeliveryFee: number;
};

type CartItem = {
  key: string;
  product: StoreProduct;
  variant: StoreVariant;
  quantity: number;
  selectedModifiers: StoreModifierOption[];
  note: string;
};

export default function StoreBranchPage({
  params,
}: {
  params: Promise<{ branchSlug: string }>;
}) {
  const { branchSlug } = use(params);
  const router = useRouter();

  const [branch, setBranch] = useState<StoreBranchInfo | null>(null);
  const [products, setProducts] = useState<StoreProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeCategory, setActiveCategory] = useState("ALL");
  const [search, setSearch] = useState("");
  const [cart, setCart] = useState<CartItem[]>([]);

  // Product detail modal
  const [customizingProduct, setCustomizingProduct] = useState<StoreProduct | null>(null);
  const [selectedVariantId, setSelectedVariantId] = useState("");
  const [selectedModifierIds, setSelectedModifierIds] = useState<Record<string, boolean>>({});
  const [itemNote, setItemNote] = useState("");

  // Checkout drawer/state
  const [channel, setChannel] = useState<"TAKE_AWAY" | "DELIVERY">("TAKE_AWAY");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerAddress, setCustomerAddress] = useState("");
  const [pickupTime, setPickupTime] = useState("Ngay bây giờ");
  const [orderNote, setOrderNote] = useState("");
  const [promoCode, setPromoCode] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<"COD" | "VIETQR" | "MOMO" | "VNPAY">("COD");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [vietQrModal, setVietQrModal] = useState<{
    orderId: string;
    orderCode: string;
    totalAmount: number;
    vietQrImageUrl: string | null;
  } | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setLoading(true);
      fetch(`/api/store/${encodeURIComponent(branchSlug)}`, { cache: "no-store" })
        .then(async (res) => {
          if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(body.error || "Không tải được thực đơn cửa hàng");
          }
          return res.json() as Promise<{ branch: StoreBranchInfo; products: StoreProduct[] }>;
        })
        .then((data) => {
          if (!active) return;
          setBranch(data.branch);
          setProducts(data.products ?? []);
          setError(null);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : "Lỗi tải thực đơn");
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    });
    return () => {
      active = false;
    };
  }, [branchSlug]);

  const categories = useMemo(
    () => ["ALL", ...new Set(products.map((p) => p.category))],
    [products],
  );

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (activeCategory !== "ALL" && p.category !== activeCategory) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || (p.description ?? "").toLowerCase().includes(q);
    });
  }, [activeCategory, products, search]);

  function openProductModal(product: StoreProduct) {
    const firstVar = product.variants.find((v) => v.isAvailable !== false) ?? product.variants[0];
    if (!firstVar) return;
    if (
      product.variants.length <= 1 &&
      (!product.modifierGroups || product.modifierGroups.length === 0)
    ) {
      addToCart(product, firstVar, [], "");
      return;
    }
    const defaults: Record<string, boolean> = {};
    for (const g of product.modifierGroups ?? []) {
      for (const opt of g.options) {
        if (opt.isDefault && opt.isAvailable !== false) defaults[opt.id] = true;
      }
    }
    setCustomizingProduct(product);
    setSelectedVariantId(firstVar.id);
    setSelectedModifierIds(defaults);
    setItemNote("");
  }

  function addToCart(
    product: StoreProduct,
    variant: StoreVariant,
    selectedModifiers: StoreModifierOption[],
    note: string,
  ) {
    const modKey = selectedModifiers
      .map((m) => m.id)
      .sort()
      .join(",");
    const key = `${variant.id}|${modKey}|${note.trim()}`;
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.key === key);
      if (idx >= 0) {
        return prev.map((c, i) => (i === idx ? { ...c, quantity: c.quantity + 1 } : c));
      }
      return [...prev, { key, product, variant, quantity: 1, selectedModifiers, note: note.trim() }];
    });
  }

  function confirmCustomize() {
    if (!customizingProduct) return;
    const variant =
      customizingProduct.variants.find((v) => v.id === selectedVariantId) ??
      customizingProduct.variants[0];
    if (!variant) return;
    const mods: StoreModifierOption[] = [];
    for (const g of customizingProduct.modifierGroups ?? []) {
      for (const opt of g.options) {
        if (selectedModifierIds[opt.id]) mods.push(opt);
      }
    }
    addToCart(customizingProduct, variant, mods, itemNote);
    setCustomizingProduct(null);
  }

  const cartSubtotal = useMemo(
    () =>
      cart.reduce((sum, item) => {
        const modExtra = item.selectedModifiers.reduce((m, opt) => m + opt.extraPrice, 0);
        return sum + (item.variant.price + modExtra) * item.quantity;
      }, 0),
    [cart],
  );
  const deliveryFee = channel === "DELIVERY" ? (branch?.defaultDeliveryFee ?? 15000) : 0;

  async function handleSubmitOrder(e: React.FormEvent) {
    e.preventDefault();
    if (cart.length === 0 || submitting) return;
    setSubmitError(null);
    setSubmitting(true);
    try {
      const res = await fetch(`/api/store/${encodeURIComponent(branchSlug)}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel,
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          customerAddress: channel === "DELIVERY" ? customerAddress.trim() : undefined,
          pickupTime: pickupTime.trim(),
          note: orderNote.trim() || undefined,
          promoCode: promoCode.trim() || null,
          paymentMethod,
          items: cart.map((c) => ({
            variantId: c.variant.id,
            quantity: c.quantity,
            modifiers: c.selectedModifiers.map((m) => m.id),
            note: c.note || undefined,
          })),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        orderId?: string;
        orderCode?: string;
        totalAmount?: number;
        vietQrImageUrl?: string | null;
        trackingUrl?: string;
      };
      if (!res.ok || !data.orderId) {
        throw new Error(data.error || "Không thể đặt đơn hàng");
      }

      setCart([]);
      if (paymentMethod === "VIETQR" && data.vietQrImageUrl) {
        setVietQrModal({
          orderId: data.orderId,
          orderCode: data.orderCode ?? "",
          totalAmount: data.totalAmount ?? cartSubtotal + deliveryFee,
          vietQrImageUrl: data.vietQrImageUrl,
        });
      } else {
        router.push(data.trackingUrl || `/store/track/${data.orderId}`);
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Lỗi đặt đơn");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen overflow-x-hidden bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-[#0066cc] text-white shadow">
        <div className="mx-auto flex max-w-7xl flex-col gap-2.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              href="/store"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15 hover:bg-white/25"
              title="Đổi chi nhánh"
            >
              <ArrowLeft size={18} />
            </Link>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-base font-black">
                {branch?.name ?? "Thực đơn điện tử"}
              </h1>
              {branch?.address && (
                <p className="flex items-center gap-1 truncate text-[11px] text-blue-100">
                  <MapPin size={12} className="shrink-0" />
                  <span className="truncate">{branch.address}</span>
                </p>
              )}
            </div>
          </div>

          <div className="relative w-full sm:w-64 md:w-72 shrink-0">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm món ăn, đồ uống..."
              className="h-9 w-full rounded-xl bg-white pl-8 pr-3 text-xs text-slate-900"
            />
          </div>
        </div>
      </header>

      {error ? (
        <div className="mx-auto max-w-3xl p-6">
          <div className="flex items-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-semibold text-rose-800">
            <AlertCircle size={18} /> {error}
          </div>
        </div>
      ) : loading ? (
        <div className="mx-auto max-w-7xl p-6 text-center text-sm text-slate-500">
          Đang tải thực đơn...
        </div>
      ) : (
        <main className="mx-auto grid max-w-7xl grid-cols-1 gap-6 px-4 pt-6 pb-24 lg:grid-cols-12 lg:pb-6">
          {/* Left: Menu */}
          <div className="space-y-4 lg:col-span-8">
            <div className="flex flex-wrap gap-2">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setActiveCategory(cat)}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                    activeCategory === cat
                      ? "bg-[#0066cc] text-white"
                      : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {cat === "ALL" ? "Tất cả món" : cat}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {filteredProducts.map((product) => {
                const minPrice = Math.min(...product.variants.map((v) => v.price));
                const anyAvail = product.variants.some((v) => v.isAvailable !== false);
                if (!product.imageUrl) {
                  return (
                    <div
                      key={product.id}
                      className={`flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-3.5 py-3 shadow-2xs transition ${
                        anyAvail ? "hover:border-[#0066cc] hover:shadow-md" : "opacity-60"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[10px] font-bold uppercase text-[#0066cc]">
                          {product.category}
                        </div>
                        <h3 className="truncate text-sm font-black text-slate-900">{product.name}</h3>
                        {product.description && (
                          <p className="mt-0.5 line-clamp-1 text-xs text-slate-500">
                            {product.description}
                          </p>
                        )}
                        <div className="mt-1.5 text-sm font-black text-slate-900">
                          {formatVnd(minPrice)}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={!anyAvail}
                        onClick={() => openProductModal(product)}
                        className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl bg-[#0066cc] px-3 text-xs font-bold text-white hover:bg-[#0052a3] disabled:bg-slate-300"
                      >
                        <Plus size={14} /> {anyAvail ? "Chọn" : "Hết"}
                      </button>
                    </div>
                  );
                }

                return (
                  <div
                    key={product.id}
                    className={`flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs transition ${
                      anyAvail ? "hover:border-[#0066cc] hover:shadow-md" : "opacity-60"
                    }`}
                  >
                    <div>
                      <div className="mb-2.5 aspect-[4/3] w-full overflow-hidden rounded-xl bg-slate-100">
                        <img
                          src={product.imageUrl}
                          alt={product.name}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <div className="text-[11px] font-bold text-[#0066cc]">{product.category}</div>
                      <h3 className="mt-0.5 text-sm font-black text-slate-900">{product.name}</h3>
                      {product.description && (
                        <p className="mt-1 line-clamp-2 text-xs text-slate-500">
                          {product.description}
                        </p>
                      )}
                    </div>

                    <div className="mt-3 flex items-center justify-between pt-2 border-t border-slate-100">
                      <span className="text-sm font-black text-slate-900">
                        {formatVnd(minPrice)}
                      </span>
                      <button
                        type="button"
                        disabled={!anyAvail}
                        onClick={() => openProductModal(product)}
                        className="inline-flex h-8 items-center gap-1 rounded-xl bg-[#0066cc] px-3 text-xs font-bold text-white hover:bg-[#0052a3] disabled:bg-slate-300"
                      >
                        <Plus size={14} /> {anyAvail ? "Chọn món" : "Hết hàng"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Cart & Checkout */}
          <div id="store-cart-section" className="pb-16 lg:pb-0 lg:col-span-4">
            <div className="sticky top-20 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2">
                  <ShoppingCart size={18} className="text-[#0066cc]" />
                  <h2 className="text-sm font-black text-slate-900">
                    Giỏ hàng ({cart.reduce((s, c) => s + c.quantity, 0)})
                  </h2>
                </div>
                {cart.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCart([])}
                    className="text-xs font-semibold text-rose-600 hover:underline"
                  >
                    Xóa hết
                  </button>
                )}
              </div>

              {cart.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400">
                  Chọn món từ thực đơn để bắt đầu đặt hàng.
                </div>
              ) : (
                <form onSubmit={(e) => void handleSubmitOrder(e)} className="mt-3 space-y-3 text-xs">
                  <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                    {cart.map((item) => {
                      const unitTotal =
                        item.variant.price +
                        item.selectedModifiers.reduce((m, o) => m + o.extraPrice, 0);
                      return (
                        <div
                          key={item.key}
                          className="flex items-start justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 p-2.5"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-bold text-slate-900">
                              {item.product.name}
                              {item.variant.name ? ` (${item.variant.name})` : ""}
                            </div>
                            {item.selectedModifiers.length > 0 && (
                              <div className="text-[11px] text-slate-500">
                                + {item.selectedModifiers.map((m) => m.name).join(", ")}
                              </div>
                            )}
                            {item.note && (
                              <div className="text-[11px] italic text-slate-500">“{item.note}”</div>
                            )}
                            <div className="mt-1 font-bold text-[#0066cc]">
                              {formatVnd(unitTotal * item.quantity)}
                            </div>
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                setCart((prev) =>
                                  prev
                                    .map((c) =>
                                      c.key === item.key ? { ...c, quantity: c.quantity - 1 } : c,
                                    )
                                    .filter((c) => c.quantity > 0),
                                )
                              }
                              className="flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 bg-white"
                            >
                              <Minus size={12} />
                            </button>
                            <span className="w-5 text-center font-bold">{item.quantity}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setCart((prev) =>
                                  prev.map((c) =>
                                    c.key === item.key ? { ...c, quantity: c.quantity + 1 } : c,
                                  ),
                                )
                              }
                              className="flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 bg-white"
                            >
                              <Plus size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setCart((prev) => prev.filter((c) => c.key !== item.key))
                              }
                              className="ml-1 text-rose-500"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Channel */}
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setChannel("TAKE_AWAY")}
                      className={`flex h-9 items-center justify-center gap-1.5 rounded-xl border font-bold ${
                        channel === "TAKE_AWAY"
                          ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                          : "border-slate-200 text-slate-600"
                      }`}
                    >
                      <ShoppingBag size={14} /> Tự đến lấy
                    </button>
                    <button
                      type="button"
                      onClick={() => setChannel("DELIVERY")}
                      className={`flex h-9 items-center justify-center gap-1.5 rounded-xl border font-bold ${
                        channel === "DELIVERY"
                          ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                          : "border-slate-200 text-slate-600"
                      }`}
                    >
                      <Bike size={14} /> Giao tận nơi
                    </button>
                  </div>

                  <div className="space-y-2">
                    <input
                      required
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Họ và tên người nhận *"
                      className="h-9 w-full rounded-xl border border-slate-200 px-3"
                    />
                    <input
                      required
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="Số điện thoại liên hệ *"
                      className="h-9 w-full rounded-xl border border-slate-200 px-3"
                    />
                    {channel === "DELIVERY" && (
                      <input
                        required
                        value={customerAddress}
                        onChange={(e) => setCustomerAddress(e.target.value)}
                        placeholder="Địa chỉ giao hàng chi tiết *"
                        className="h-9 w-full rounded-xl border border-slate-200 px-3"
                      />
                    )}
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        value={pickupTime}
                        onChange={(e) => setPickupTime(e.target.value)}
                        placeholder="Giờ nhận"
                        className="h-9 rounded-xl border border-slate-200 px-3"
                      />
                      <div className="relative">
                        <Tag
                          size={13}
                          className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
                        />
                        <input
                          value={promoCode}
                          onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                          placeholder="Mã KM / Voucher"
                          className="h-9 w-full rounded-xl border border-slate-200 pl-7 pr-2 font-mono uppercase"
                        />
                      </div>
                    </div>
                    <input
                      value={orderNote}
                      onChange={(e) => setOrderNote(e.target.value)}
                      placeholder="Ghi chú cho quán..."
                      className="h-9 w-full rounded-xl border border-slate-200 px-3"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block font-bold text-slate-700">Phương thức thanh toán</label>
                    <select
                      value={paymentMethod}
                      onChange={(e) =>
                        setPaymentMethod(e.target.value as "COD" | "VIETQR" | "MOMO" | "VNPAY")
                      }
                      className="h-9 w-full rounded-xl border border-slate-200 bg-white px-3 font-semibold"
                    >
                      <option value="COD">Tiền mặt khi nhận hàng (COD)</option>
                      <option value="VIETQR">Chuyển khoản VietQR động</option>
                      <option value="MOMO">Ví MoMo</option>
                      <option value="VNPAY">VNPay</option>
                    </select>
                  </div>

                  <div className="space-y-1 rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="flex justify-between text-slate-600">
                      <span>Tạm tính</span>
                      <span className="font-bold">{formatVnd(cartSubtotal)}</span>
                    </div>
                    {deliveryFee > 0 && (
                      <div className="flex justify-between text-slate-600">
                        <span>Phí giao hàng</span>
                        <span className="font-bold">{formatVnd(deliveryFee)}</span>
                      </div>
                    )}
                    <div className="flex justify-between border-t border-slate-200 pt-1.5 text-sm font-black text-slate-900">
                      <span>Dự kiến thanh toán</span>
                      <span className="text-[#0066cc]">{formatVnd(cartSubtotal + deliveryFee)}</span>
                    </div>
                  </div>

                  {submitError && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 font-semibold text-rose-700">
                      {submitError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="h-10 w-full rounded-xl bg-[#0066cc] font-black text-white hover:bg-[#0052a3] disabled:opacity-60"
                  >
                    {submitting ? "Đang gửi đơn..." : "Đặt đơn ngay"}
                  </button>
                </form>
              )}
            </div>
          </div>
        </main>
      )}

      {/* Customize Variant / Modifiers Modal */}
      {customizingProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-base font-black text-slate-900">{customizingProduct.name}</h3>
              <button type="button" onClick={() => setCustomizingProduct(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="max-h-[70vh] space-y-4 overflow-y-auto p-5 text-xs">
              {customizingProduct.variants.length > 1 && (
                <div>
                  <div className="mb-1.5 font-bold text-slate-700">Chọn kích cỡ / phiên bản</div>
                  <div className="grid grid-cols-2 gap-2">
                    {customizingProduct.variants.map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        disabled={v.isAvailable === false}
                        onClick={() => setSelectedVariantId(v.id)}
                        className={`rounded-xl border p-2 text-left transition ${
                          selectedVariantId === v.id
                            ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                            : "border-slate-200"
                        }`}
                      >
                        <div className="font-bold">{v.name || "Tiêu chuẩn"}</div>
                        <div className="text-[11px]">{formatVnd(v.price)}</div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(customizingProduct.modifierGroups ?? []).map((g) => (
                <div key={g.id}>
                  <div className="mb-1.5 font-bold text-slate-700">{g.name}</div>
                  <div className="space-y-1.5">
                    {g.options.map((opt) => (
                      <label
                        key={opt.id}
                        className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2"
                      >
                        <span className="flex items-center gap-2 font-medium">
                          <input
                            type="checkbox"
                            disabled={opt.isAvailable === false}
                            checked={Boolean(selectedModifierIds[opt.id])}
                            onChange={(e) =>
                              setSelectedModifierIds((prev) => ({
                                ...prev,
                                [opt.id]: e.target.checked,
                              }))
                            }
                          />
                          {opt.name}
                        </span>
                        <span className="font-bold text-slate-700">
                          {opt.extraPrice > 0 ? `+${formatVnd(opt.extraPrice)}` : "0đ"}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              ))}

              <div>
                <div className="mb-1 font-bold text-slate-700">Ghi chú món</div>
                <input
                  value={itemNote}
                  onChange={(e) => setItemNote(e.target.value)}
                  placeholder="Ít đá, không hành..."
                  className="h-9 w-full rounded-xl border border-slate-200 px-3"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3.5 text-xs">
              <button
                type="button"
                onClick={() => setCustomizingProduct(null)}
                className="h-9 rounded-xl border border-slate-200 px-4 font-bold"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={confirmCustomize}
                className="h-9 rounded-xl bg-[#0066cc] px-4 font-bold text-white"
              >
                Thêm vào giỏ
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Dynamic VietQR Modal */}
      {vietQrModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 text-center shadow-2xl">
            <CheckCircle2 size={36} className="mx-auto text-emerald-600" />
            <h3 className="mt-2 text-base font-black text-slate-900">
              Đã tạo đơn {vietQrModal.orderCode}
            </h3>
            <p className="mt-1 text-xs text-slate-500">
              Quét mã VietQR bên dưới để thanh toán <b>{formatVnd(vietQrModal.totalAmount)}</b>
            </p>
            {vietQrModal.vietQrImageUrl && (
              <img
                src={vietQrModal.vietQrImageUrl}
                alt="VietQR"
                className="mx-auto mt-3 h-56 w-56 rounded-xl border border-slate-200 object-contain"
              />
            )}
            <button
              type="button"
              onClick={() => router.push(`/store/track/${vietQrModal.orderId}`)}
              className="mt-4 h-10 w-full rounded-xl bg-[#0066cc] text-xs font-bold text-white"
            >
              Theo dõi trạng thái đơn hàng
            </button>
          </div>
        </div>
      )}
      {/* Sticky Mobile Bottom Cart Bar */}
      {cart.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 px-4 py-2.5 shadow-lg backdrop-blur-xs lg:hidden">
          <a
            href="#store-cart-section"
            className="flex h-11 w-full items-center justify-between rounded-xl bg-[#0066cc] px-4 text-xs font-black text-white shadow"
          >
            <span className="flex items-center gap-2">
              <ShoppingCart size={15} />
              <span>Giỏ hàng ({cart.reduce((s, c) => s + c.quantity, 0)} món)</span>
            </span>
            <span>{formatVnd(cartSubtotal + deliveryFee)} · Đặt đơn →</span>
          </a>
        </div>
      )}
    </div>
  );
}
