"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Socket } from "socket.io-client";
import {
  BellRing,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock3,
  CreditCard,
  Minus,
  Plus,
  QrCode,
  Receipt,
  RefreshCw,
  Search,
  ShoppingBag,
  Trash2,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";
import { computeOrderPricing } from "@/lib/pos/pricing";
import { joinOrder, joinTable, subscribeBfcacheResync } from "@/lib/socketClient";

type Station = "HOT" | "COLD" | "BAR";
type PaymentProviderChoice = "VIETQR" | "MOMO" | "VNPAY";
type ServiceRequestType =
  | "CALL_WAITER"
  | "REQUEST_BILL_CASH"
  | "REQUEST_BILL_CARD"
  | "REQUEST_BILL_VIETQR";

type ModifierOption = {
  id: string;
  name: string;
  extraPrice: number;
  isAvailable?: boolean;
  isDefault?: boolean;
};

type ModifierGroup = {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: ModifierOption[];
};

type MenuVariant = {
  id: string;
  name: string | null;
  sku: string;
  price: number;
  isAvailable?: boolean;
};

type MenuProduct = {
  id: string;
  imageUrl?: string | null;
  name: string;
  description?: string | null;
  category: string;
  taxRate?: number;
  kitchenStation?: Station;
  station?: Station;
  variants: MenuVariant[];
  modifierGroups?: ModifierGroup[];
};

type BranchInfo = {
  id: string;
  name: string;
  currency?: string;
  taxRate: number;
  serviceChargeRate: number;
  serviceChargeTaxRate: number;
  taxInclusive: boolean;
  qrRequireStaffApproval: boolean;
};

type TableInfo = {
  id: string;
  name: string;
  group?: string;
  qrToken: string;
  branchId: string;
};

type OrderItemModifier = {
  id: string;
  modifierOptionId?: string | null;
  nameSnapshot: string;
  extraPriceSnapshot?: number;
};

type OrderItem = {
  id: string;
  quantity: number;
  unitPrice?: number;
  status: "PENDING" | "PREPARING" | "READY" | "SERVED" | "CANCELLED";
  note: string | null;
  itemModifiers?: OrderItemModifier[];
  variant: {
    id: string;
    name: string | null;
    sku: string;
    price?: number;
    product: {
      id: string;
      name: string;
      category?: string;
      kitchenStation?: Station;
      station?: Station;
    };
  };
};

type OrderPaymentSummary = {
  id: string;
  provider: string;
  status: "INITIATED" | "PENDING" | "SUCCEEDED" | "FAILED" | "REFUNDED" | string;
  amount: number;
  createdAt?: string;
};

type Order = {
  id: string;
  status: "PENDING" | "PREPARING" | "SERVED" | "COMPLETED" | "CANCELLED";
  paymentStatus: "UNPAID" | "PARTIAL" | "PAID";
  paymentMethod: string | null;
  totalAmount: number;
  debtAmount?: number;
  tableId: string | null;
  qrApprovedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
  items: OrderItem[];
  payments?: OrderPaymentSummary[];
};

type CartModifierSnapshot = {
  id: string;
  name: string;
  extraPrice: number;
};

type CartLine = {
  key: string;
  productId: string;
  productName: string;
  variantId: string;
  variantName: string | null;
  basePrice: number;
  taxRate: number;
  modifierIds: string[];
  modifiers: CartModifierSnapshot[];
  note: string;
  quantity: number;
};

type MenuAvailabilityEvent = {
  targetType: "VARIANT" | "MODIFIER_OPTION";
  targetId: string;
  isAvailable: boolean;
};

const ORDER_STATUS_VI: Record<Order["status"], string> = {
  PENDING: "Chờ chế biến",
  PREPARING: "Đang chế biến",
  SERVED: "Đã phục vụ",
  COMPLETED: "Hoàn tất",
  CANCELLED: "Đã hủy",
};

const ITEM_STATUS_VI: Record<OrderItem["status"], string> = {
  PENDING: "Chờ bếp",
  PREPARING: "Đang chế biến",
  READY: "Sẵn sàng",
  SERVED: "Đã phục vụ",
  CANCELLED: "Đã hủy",
};

const PAYMENT_STATUS_VI: Record<Order["paymentStatus"], string> = {
  UNPAID: "Chưa thanh toán",
  PARTIAL: "Thanh toán một phần",
  PAID: "Đã thanh toán",
};

const PAYMENT_METHOD_VI: Record<string, string> = {
  VIETQR: "Chuyển khoản VietQR",
  MOMO: "Ví MoMo",
  VNPAY: "VNPay",
  CASH: "Tiền mặt",
  CARD: "Thẻ ngân hàng",
  TRANSFER: "Chuyển khoản",
  DEBT: "Ghi nợ",
};

const STATION_VI: Record<Station, string> = {
  HOT: "Bếp nóng",
  COLD: "Bếp lạnh",
  BAR: "Quầy bar",
};

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .trim();
}

function normalizeNote(note: string): string {
  return note.trim().replace(/\s+/g, " ");
}

function buildCartLineKey(
  variantId: string,
  modifierIds: readonly string[],
  note: string,
): string {
  const sortedMods = [...modifierIds].sort().join(",");
  const normNote = normalizeNote(note).toLowerCase();
  return `${variantId}::${sortedMods}::${normNote}`;
}

function pickActiveOrder(orders: Order[] | undefined): Order | null {
  if (!Array.isArray(orders) || orders.length === 0) return null;
  const activeUnpaid = orders.find(
    (o) => o.status !== "CANCELLED" && o.status !== "COMPLETED" && o.paymentStatus !== "PAID",
  );
  if (activeUnpaid) return activeUnpaid;
  return null;
}

function computeOrderBalanceDue(order: Order | null): number {
  if (!order) return 0;
  const total = Math.max(0, Math.round(toNumber(order.totalAmount, 0)));
  if (order.paymentStatus === "PAID") return 0;
  const succeededSum = (order.payments ?? [])
    .filter((p) => p.status === "SUCCEEDED")
    .reduce((sum, p) => sum + Math.round(toNumber(p.amount, 0)), 0);
  return Math.max(0, total - succeededSum);
}

function hasFullOrderShape(payload: unknown): payload is Order {
  if (!payload || typeof payload !== "object") return false;
  const rec = payload as Record<string, unknown>;
  return typeof rec.id === "string" && rec.id.length > 0 && Array.isArray(rec.items);
}

function productNeedsPicker(product: MenuProduct): boolean {
  return (product.variants?.length ?? 0) > 1 || (product.modifierGroups?.length ?? 0) > 0;
}

function buildDefaultModifiersMap(product: MenuProduct): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const group of product.modifierGroups ?? []) {
    const defaults = group.options
      .filter((opt) => opt.isDefault === true && opt.isAvailable !== false)
      .map((opt) => opt.id);
    const maxCap = group.maxSelect >= 0 ? group.maxSelect : defaults.length;
    map[group.id] = defaults.slice(0, maxCap);
  }
  return map;
}

export default function SmartOrderingClient({ qrToken }: { qrToken: string }) {
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [payingProvider, setPayingProvider] = useState<PaymentProviderChoice | null>(null);
  const [serviceBusy, setServiceBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [table, setTable] = useState<TableInfo | null>(null);
  const [branch, setBranch] = useState<BranchInfo | null>(null);
  const [qrSessionToken, setQrSessionToken] = useState<string | null>(null);
  const [products, setProducts] = useState<MenuProduct[]>([]);
  const [activeOrder, setActiveOrder] = useState<Order | null>(null);
  const [recentPaidOrder, setRecentPaidOrder] = useState<Order | null>(null);
  const [dismissedPaidId, setDismissedPaidId] = useState<string | null>(null);

  // Menu browse filters
  const [searchQuery, setSearchQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState<string>("all");

  // Cart state keyed by (variantId, sortedModifierIds, normalizedNote)
  const [cartLines, setCartLines] = useState<CartLine[]>([]);
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);

  // Modifier Picker modal state
  const [pickerProductId, setPickerProductId] = useState<string | null>(null);
  const [pickerVariantId, setPickerVariantId] = useState<string>("");
  const [pickerSelectedByGroup, setPickerSelectedByGroup] = useState<Record<string, string[]>>({});
  const [pickerQty, setPickerQty] = useState<number>(1);
  const [pickerNote, setPickerNote] = useState<string>("");

  // Request Bill modal state
  const [billModalOpen, setBillModalOpen] = useState(false);
  const [billNote, setBillNote] = useState("");

  // Refs for lifecycle, deduplication & deterministic idempotency keys
  const activeOrderIdRef = useRef<string | null>(null);
  const lastSeenOrderIdRef = useRef<string | null>(null);
  const qrSessionTokenRef = useRef<string | null>(null);
  const reloadDebounceRef = useRef<number | null>(null);
  const orderIdempotencyKeyRef = useRef<string | null>(null);
  const paymentIdempotencyMapRef = useRef<Map<string, string>>(new Map());
  const paymentAttemptNonceRef = useRef<number>(1);
  const menuSectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    activeOrderIdRef.current = activeOrder?.id ?? null;
    if (activeOrder?.id) {
      lastSeenOrderIdRef.current = activeOrder.id;
    }
  }, [activeOrder?.id]);

  useEffect(() => {
    qrSessionTokenRef.current = qrSessionToken;
  }, [qrSessionToken]);

  // Reset cart order idempotency key whenever cart contents change
  useEffect(() => {
    orderIdempotencyKeyRef.current = null;
  }, [cartLines]);

  const productMap = useMemo(() => {
    const map = new Map<string, MenuProduct>();
    for (const p of products) {
      map.set(p.id, p);
    }
    return map;
  }, [products]);

  const variantLookup = useMemo(() => {
    const map = new Map<
      string,
      { variant: MenuVariant; product: MenuProduct }
    >();
    for (const p of products) {
      for (const v of p.variants ?? []) {
        map.set(v.id, { variant: { ...v, price: toNumber(v.price, 0) }, product: p });
      }
    }
    return map;
  }, [products]);

  const modifierOptionLookup = useMemo(() => {
    const map = new Map<string, ModifierOption>();
    for (const p of products) {
      for (const g of p.modifierGroups ?? []) {
        for (const opt of g.options ?? []) {
          map.set(opt.id, { ...opt, extraPrice: toNumber(opt.extraPrice, 0) });
        }
      }
    }
    return map;
  }, [products]);

  const categories = useMemo(
    () => ["all", ...new Set(products.map((p) => p.category))],
    [products],
  );

  const filteredProducts = useMemo(() => {
    const q = normalizeSearch(searchQuery);
    return products.filter((product) => {
      if (activeCategory !== "all" && product.category !== activeCategory) {
        return false;
      }
      if (!q) return true;
      if (normalizeSearch(product.name).includes(q)) return true;
      if (product.description && normalizeSearch(product.description).includes(q)) return true;
      if (normalizeSearch(product.category).includes(q)) return true;
      if (
        (product.variants ?? []).some((v) =>
          normalizeSearch(v.name ?? v.sku).includes(q),
        )
      ) {
        return true;
      }
      return false;
    });
  }, [activeCategory, products, searchQuery]);

  // Reconcile cart prices & live availability with latest menu products
  const resolvedCartLines = useMemo(() => {
    return cartLines.map((line) => {
      const latestVariant = variantLookup.get(line.variantId)?.variant;
      const latestProduct = productMap.get(line.productId);
      const basePrice = latestVariant ? toNumber(latestVariant.price, line.basePrice) : line.basePrice;
      const taxRate =
        latestProduct && typeof latestProduct.taxRate === "number"
          ? latestProduct.taxRate
          : line.taxRate;

      const updatedModifiers = line.modifiers.map((m) => {
        const liveOpt = modifierOptionLookup.get(m.id);
        return {
          ...m,
          extraPrice: liveOpt ? toNumber(liveOpt.extraPrice, m.extraPrice) : m.extraPrice,
          isAvailable: liveOpt ? liveOpt.isAvailable !== false : true,
        };
      });

      const variantAvailable = latestVariant ? latestVariant.isAvailable !== false : true;
      const hasUnavailableModifier = updatedModifiers.some((m) => !m.isAvailable);
      const modifierExtraSum = updatedModifiers.reduce((sum, m) => sum + m.extraPrice, 0);
      const unitPrice = basePrice + modifierExtraSum;

      return {
        ...line,
        basePrice,
        taxRate,
        modifiers: updatedModifiers,
        unitPrice,
        isUnavailable: !variantAvailable || hasUnavailableModifier,
      };
    });
  }, [cartLines, variantLookup, productMap, modifierOptionLookup]);

  const hasUnavailableInCart = useMemo(
    () => resolvedCartLines.some((l) => l.isUnavailable),
    [resolvedCartLines],
  );

  // Server-parity transparent pricing preview via canonical browser-safe computeOrderPricing
  const cartPricing = useMemo(() => {
    const branchTaxFallback = branch?.taxRate ?? 0;
    return computeOrderPricing({
      lines: resolvedCartLines.map((line) => ({
        qty: line.quantity,
        unitPrice: line.unitPrice,
        taxRate: Number.isFinite(line.taxRate) ? line.taxRate : branchTaxFallback,
      })),
      serviceChargeRate: branch?.serviceChargeRate ?? 0,
      serviceChargeTaxRate: branch?.serviceChargeTaxRate ?? 0,
      taxInclusive: branch?.taxInclusive ?? false,
    });
  }, [resolvedCartLines, branch]);

  const cartItemCount = useMemo(
    () => resolvedCartLines.reduce((sum, l) => sum + l.quantity, 0),
    [resolvedCartLines],
  );

  const qtyByProductId = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of resolvedCartLines) {
      map.set(line.productId, (map.get(line.productId) ?? 0) + line.quantity);
    }
    return map;
  }, [resolvedCartLines]);

  const fetchQrSession = useCallback(async () => {
    const headers: Record<string, string> = {};
    if (qrSessionTokenRef.current) {
      headers["x-qr-session"] = qrSessionTokenRef.current;
    }
    const query = lastSeenOrderIdRef.current
      ? `?paidOrderId=${encodeURIComponent(lastSeenOrderIdRef.current)}`
      : "";
    const res = await fetch(`/api/qr/${encodeURIComponent(qrToken)}${query}`, {
      cache: "no-store",
      headers,
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(
        res.status === 404
          ? "Mã QR bàn không hợp lệ hoặc đã bị vô hiệu hóa."
          : errBody.error || "Không tải được thực đơn theo mã QR.",
      );
    }

    const data = (await res.json()) as {
      table?: TableInfo;
      branch?: BranchInfo | null;
      qrSessionToken?: string;
      products?: MenuProduct[];
      activeOrder?: Order | null;
      orders?: Order[];
      recentPaidOrder?: Order | null;
    };

    if (!data.table || !data.qrSessionToken) {
      throw new Error("Dữ liệu phiên đặt món không hợp lệ.");
    }

    const resolvedActive =
      data.activeOrder !== undefined ? data.activeOrder : pickActiveOrder(data.orders);

    return {
      table: data.table,
      branch: data.branch ?? null,
      qrSessionToken: data.qrSessionToken,
      products: Array.isArray(data.products) ? data.products : [],
      activeOrder: resolvedActive,
      recentPaidOrder: data.recentPaidOrder ?? null,
    };
  }, [qrToken]);

  const loadQrSession = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const session = await fetchQrSession();
        setTable(session.table);
        setBranch(session.branch);
        setQrSessionToken(session.qrSessionToken);
        setProducts(session.products);
        setActiveOrder(session.activeOrder);
        setRecentPaidOrder(session.recentPaidOrder);

        // If any provider's latest payment on the active order failed/superseded, rotate attempt nonce so retry creates a fresh payment
        if (session.activeOrder?.payments?.length) {
          const latestByProvider = new Map<string, string>();
          for (const p of session.activeOrder.payments) {
            latestByProvider.set(p.provider, p.status);
          }
          for (const [providerKey, status] of latestByProvider.entries()) {
            if (status === "FAILED") {
              let cleared = false;
              for (const mapKey of paymentIdempotencyMapRef.current.keys()) {
                if (mapKey.includes(`:${providerKey}:`)) {
                  paymentIdempotencyMapRef.current.delete(mapKey);
                  cleared = true;
                }
              }
              if (cleared) {
                paymentAttemptNonceRef.current += 1;
              }
            }
          }
        }
      } catch (err) {
        if (!opts?.silent) {
          setError(
            err instanceof Error ? err.message : "Không tải được dữ liệu QR. Vui lòng thử lại.",
          );
        }
      } finally {
        if (!opts?.silent) {
          setLoading(false);
        }
      }
    },
    [fetchQrSession],
  );

  const scheduleDebouncedReload = useCallback(() => {
    if (reloadDebounceRef.current !== null) {
      window.clearTimeout(reloadDebounceRef.current);
    }
    reloadDebounceRef.current = window.setTimeout(() => {
      reloadDebounceRef.current = null;
      void loadQrSession({ silent: true });
    }, 250);
  }, [loadQrSession]);

  // Initial session load
  useEffect(() => {
    let alive = true;
    async function init() {
      try {
        const session = await fetchQrSession();
        if (!alive) return;
        setTable(session.table);
        setBranch(session.branch);
        setQrSessionToken(session.qrSessionToken);
        setProducts(session.products);
        setActiveOrder(session.activeOrder);
        setRecentPaidOrder(session.recentPaidOrder);
        setError(null);
      } catch (err) {
        if (alive) {
          setError(
            err instanceof Error ? err.message : "Không tải được dữ liệu QR. Vui lòng thử lại.",
          );
        }
      } finally {
        if (alive) setLoading(false);
      }
    }
    void init();
    return () => {
      alive = false;
      if (reloadDebounceRef.current !== null) {
        window.clearTimeout(reloadDebounceRef.current);
      }
    };
  }, [fetchQrSession]);

  // bfcache restore recovery (Back from /pay never leaves paying buttons frozen!)
  useEffect(() => {
    return subscribeBfcacheResync(() => {
      setPayingProvider(null);
      setSubmitting(false);
      void loadQrSession({ silent: true });
    });
  }, [loadQrSession]);

  // Close modals on Escape
  useEffect(() => {
    if (!pickerProductId && !billModalOpen && !cartDrawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPickerProductId(null);
        setBillModalOpen(false);
        setCartDrawerOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pickerProductId, billModalOpen, cartDrawerOpen]);

  // Socket.IO realtime: joinTable + joinOrder + live menu:availability + debounced reloads
  useEffect(() => {
    if (!table || !qrSessionToken) return;
    let alive = true;
    let activeSocket: Socket | null = null;
    const tableId = table.id;
    const sessionToken = qrSessionToken;

    const handleOrderEvent = (incoming: unknown) => {
      if (!alive) return;
      if (!hasFullOrderShape(incoming)) {
        scheduleDebouncedReload();
        return;
      }
      if (incoming.tableId !== tableId) return;

      if (incoming.status === "CANCELLED") {
        setActiveOrder((prev) => (prev?.id === incoming.id ? null : prev));
        scheduleDebouncedReload();
        return;
      }

      if (incoming.paymentStatus === "PAID" || incoming.status === "COMPLETED") {
        setActiveOrder((prev) => (prev?.id === incoming.id ? null : prev));
        setRecentPaidOrder(incoming);
        setDismissedPaidId(null);
        setPayingProvider(null);
        scheduleDebouncedReload();
        return;
      }

      setActiveOrder(incoming);
      void joinOrder(incoming.id, sessionToken).catch(() => undefined);
    };

    const handlePaymentEvent = (payload: { orderId?: string; status?: string }) => {
      if (!alive) return;
      if (payload?.orderId && activeOrderIdRef.current && payload.orderId !== activeOrderIdRef.current) {
        return;
      }
      if (payload?.status === "SUCCEEDED") {
        setPayingProvider(null);
      } else if (payload?.status === "FAILED") {
        setPayingProvider(null);
        paymentAttemptNonceRef.current += 1;
        paymentIdempotencyMapRef.current.clear();
      }
      scheduleDebouncedReload();
    };

    const handleMenuAvailability = (payload: unknown) => {
      if (!alive || !payload || typeof payload !== "object") return;
      const ev = payload as Partial<MenuAvailabilityEvent>;
      if (!ev.targetId || typeof ev.isAvailable !== "boolean") return;

      setProducts((prev) =>
        prev.map((prod) => ({
          ...prod,
          variants: prod.variants.map((v) =>
            ev.targetType === "VARIANT" && v.id === ev.targetId
              ? { ...v, isAvailable: ev.isAvailable }
              : v,
          ),
          modifierGroups: prod.modifierGroups?.map((g) => ({
            ...g,
            options: g.options.map((opt) =>
              ev.targetType === "MODIFIER_OPTION" && opt.id === ev.targetId
                ? { ...opt, isAvailable: ev.isAvailable }
                : opt,
            ),
          })),
        })),
      );

      // If an option just became unavailable while open in the picker, deselect it automatically
      if (ev.targetType === "MODIFIER_OPTION" && ev.isAvailable === false) {
        setPickerSelectedByGroup((prev) => {
          let changed = false;
          const next: Record<string, string[]> = {};
          for (const [groupId, ids] of Object.entries(prev)) {
            const filtered = ids.filter((id) => id !== ev.targetId);
            if (filtered.length !== ids.length) changed = true;
            next[groupId] = filtered;
          }
          return changed ? next : prev;
        });
      }
    };

    const handleReconnect = () => {
      if (!alive) return;
      void joinTable(tableId, sessionToken).catch(() => undefined);
      if (activeOrderIdRef.current) {
        void joinOrder(activeOrderIdRef.current, sessionToken).catch(() => undefined);
      }
      scheduleDebouncedReload();
    };

    async function connectSocket() {
      try {
        const socket = await joinTable(tableId, sessionToken);
        if (!alive) return;
        activeSocket = socket;
        if (activeOrderIdRef.current) {
          await joinOrder(activeOrderIdRef.current, sessionToken);
        }
        socket.on("order:created", handleOrderEvent);
        socket.on("order:updated", handleOrderEvent);
        socket.on("payment:updated", handlePaymentEvent);
        socket.on("menu:availability", handleMenuAvailability);
        socket.io.on("reconnect", handleReconnect);
      } catch {
        // Fallback to manual refresh if socket unavailable
      }
    }

    void connectSocket();

    return () => {
      alive = false;
      if (activeSocket) {
        activeSocket.off("order:created", handleOrderEvent);
        activeSocket.off("order:updated", handleOrderEvent);
        activeSocket.off("payment:updated", handlePaymentEvent);
        activeSocket.off("menu:availability", handleMenuAvailability);
        activeSocket.io.off("reconnect", handleReconnect);
      }
    };
  }, [table, qrSessionToken, scheduleDebouncedReload]);

  // Also join order room whenever activeOrder.id appears after initial connect
  useEffect(() => {
    if (!activeOrder?.id || !qrSessionToken) return;
    void joinOrder(activeOrder.id, qrSessionToken).catch(() => undefined);
  }, [activeOrder?.id, qrSessionToken]);

  // Modifier Picker computed state
  const pickerProduct = pickerProductId ? (productMap.get(pickerProductId) ?? null) : null;

  const openProductPicker = useCallback((product: MenuProduct) => {
    const variants = product.variants ?? [];
    const firstAvailable = variants.find((v) => v.isAvailable !== false) ?? variants[0];
    setPickerProductId(product.id);
    setPickerVariantId(firstAvailable?.id ?? "");
    setPickerSelectedByGroup(buildDefaultModifiersMap(product));
    setPickerQty(1);
    setPickerNote("");
  }, []);

  const addSimpleProductToCart = useCallback(
    (product: MenuProduct) => {
      const variant = product.variants?.[0];
      if (!variant || variant.isAvailable === false) return;
      const key = buildCartLineKey(variant.id, [], "");
      const taxRate = typeof product.taxRate === "number" ? product.taxRate : (branch?.taxRate ?? 0);

      setCartLines((prev) => {
        const idx = prev.findIndex((l) => l.key === key);
        if (idx >= 0) {
          return prev.map((l, i) => (i === idx ? { ...l, quantity: l.quantity + 1 } : l));
        }
        return [
          ...prev,
          {
            key,
            productId: product.id,
            productName: product.name,
            variantId: variant.id,
            variantName: variant.name,
            basePrice: toNumber(variant.price, 0),
            taxRate,
            modifierIds: [],
            modifiers: [],
            note: "",
            quantity: 1,
          },
        ];
      });
    },
    [branch?.taxRate],
  );

  const pickerSelectedVariant = useMemo(() => {
    if (!pickerProduct) return null;
    return (
      pickerProduct.variants.find((v) => v.id === pickerVariantId) ??
      pickerProduct.variants[0] ??
      null
    );
  }, [pickerProduct, pickerVariantId]);

  const pickerValidation = useMemo(() => {
    if (!pickerProduct || !pickerSelectedVariant) {
      return { valid: false, missingGroups: [] as string[] };
    }
    if (pickerSelectedVariant.isAvailable === false) {
      return { valid: false, missingGroups: ["Biến thể đã tạm hết"] };
    }
    const missingGroups: string[] = [];
    for (const group of pickerProduct.modifierGroups ?? []) {
      const selectedIds = (pickerSelectedByGroup[group.id] ?? []).filter((id) => {
        const opt = group.options.find((o) => o.id === id);
        return Boolean(opt && opt.isAvailable !== false);
      });
      if (group.minSelect > 0 && selectedIds.length < group.minSelect) {
        missingGroups.push(`${group.name} (tối thiểu ${group.minSelect})`);
      }
      if (group.maxSelect >= 0 && selectedIds.length > group.maxSelect) {
        missingGroups.push(`${group.name} (tối đa ${group.maxSelect})`);
      }
    }
    return { valid: missingGroups.length === 0, missingGroups };
  }, [pickerProduct, pickerSelectedVariant, pickerSelectedByGroup]);

  const pickerUnitPrice = useMemo(() => {
    if (!pickerProduct || !pickerSelectedVariant) return 0;
    let total = toNumber(pickerSelectedVariant.price, 0);
    for (const group of pickerProduct.modifierGroups ?? []) {
      const selectedIds = new Set(pickerSelectedByGroup[group.id] ?? []);
      for (const opt of group.options) {
        if (selectedIds.has(opt.id)) {
          total += toNumber(opt.extraPrice, 0);
        }
      }
    }
    return total;
  }, [pickerProduct, pickerSelectedVariant, pickerSelectedByGroup]);

  const togglePickerModifier = useCallback((group: ModifierGroup, option: ModifierOption) => {
    if (option.isAvailable === false) return;
    if (group.maxSelect === 0) return;

    setPickerSelectedByGroup((prev) => {
      const current = prev[group.id] ?? [];
      const isSelected = current.includes(option.id);

      if (group.maxSelect === 1) {
        if (isSelected) {
          // Radio behavior: allow deselect only when minSelect === 0
          if (group.minSelect === 0) {
            return { ...prev, [group.id]: [] };
          }
          return prev;
        }
        return { ...prev, [group.id]: [option.id] };
      }

      if (isSelected) {
        return { ...prev, [group.id]: current.filter((id) => id !== option.id) };
      }
      if (current.length >= group.maxSelect) {
        return prev;
      }
      return { ...prev, [group.id]: [...current, option.id] };
    });
  }, []);

  const confirmPickerAddToCart = useCallback(() => {
    if (!pickerProduct || !pickerSelectedVariant || !pickerValidation.valid) return;

    const selectedSnapshots: CartModifierSnapshot[] = [];
    for (const group of pickerProduct.modifierGroups ?? []) {
      const selectedIds = new Set(pickerSelectedByGroup[group.id] ?? []);
      for (const opt of group.options) {
        if (selectedIds.has(opt.id) && opt.isAvailable !== false) {
          selectedSnapshots.push({
            id: opt.id,
            name: opt.name,
            extraPrice: toNumber(opt.extraPrice, 0),
          });
        }
      }
    }

    const modifierIds = selectedSnapshots.map((m) => m.id).sort();
    const cleanedNote = normalizeNote(pickerNote);
    const key = buildCartLineKey(pickerSelectedVariant.id, modifierIds, cleanedNote);
    const taxRate =
      typeof pickerProduct.taxRate === "number"
        ? pickerProduct.taxRate
        : (branch?.taxRate ?? 0);

    setCartLines((prev) => {
      const idx = prev.findIndex((l) => l.key === key);
      if (idx >= 0) {
        return prev.map((l, i) =>
          i === idx ? { ...l, quantity: l.quantity + pickerQty } : l,
        );
      }
      return [
        ...prev,
        {
          key,
          productId: pickerProduct.id,
          productName: pickerProduct.name,
          variantId: pickerSelectedVariant.id,
          variantName: pickerSelectedVariant.name,
          basePrice: toNumber(pickerSelectedVariant.price, 0),
          taxRate,
          modifierIds,
          modifiers: selectedSnapshots,
          note: cleanedNote,
          quantity: pickerQty,
        },
      ];
    });

    setPickerProductId(null);
  }, [
    pickerProduct,
    pickerSelectedVariant,
    pickerValidation.valid,
    pickerSelectedByGroup,
    pickerNote,
    pickerQty,
    branch?.taxRate,
  ]);

  const updateCartLineQty = useCallback((key: string, delta: number) => {
    setCartLines((prev) =>
      prev
        .map((line) =>
          line.key === key ? { ...line, quantity: line.quantity + delta } : line,
        )
        .filter((line) => line.quantity > 0),
    );
  }, []);

  const removeCartLine = useCallback((key: string) => {
    setCartLines((prev) => prev.filter((line) => line.key !== key));
  }, []);

  async function placeOrder() {
    if (!table || !qrSessionToken || resolvedCartLines.length === 0 || submitting) return;
    if (hasUnavailableInCart) {
      setError("Giỏ hàng có món hoặc tùy chọn vừa tạm hết. Vui lòng xóa khỏi giỏ trước khi gửi.");
      setCartDrawerOpen(true);
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);

    if (!orderIdempotencyKeyRef.current) {
      orderIdempotencyKeyRef.current = `QR_ORD_${table.id.slice(0, 8)}_${crypto.randomUUID()}`;
    }

    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-qr-session": qrSessionToken,
          "Idempotency-Key": orderIdempotencyKeyRef.current,
        },
        body: JSON.stringify({
          tableId: table.id,
          appendToActive: true,
          items: resolvedCartLines.map((line) => ({
            variantId: line.variantId,
            quantity: line.quantity,
            modifiers: line.modifierIds.length > 0 ? line.modifierIds : undefined,
            note: line.note || undefined,
          })),
        }),
      });

      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        if (res.status === 409) {
          void loadQrSession({ silent: true });
        }
        throw new Error(errBody.error || "Đặt món thất bại. Vui lòng thử lại.");
      }

      const data = (await res.json()) as { order?: Order; pendingQrApproval?: boolean };
      if (data.order) {
        setActiveOrder(data.order);
        setDismissedPaidId(recentPaidOrder?.id ?? null);
      }
      setCartLines([]);
      setCartDrawerOpen(false);
      orderIdempotencyKeyRef.current = null;
      setSuccessMsg(
        data.pendingQrApproval || data.order?.qrApprovedAt === null
          ? "Đã gửi đơn thành công! Đang chờ nhân viên xác nhận trước khi chuyển xuống bếp."
          : "Đã gửi order thành công xuống bếp!",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Đặt món thất bại. Vui lòng thử lại.");
    } finally {
      setSubmitting(false);
    }
  }

  async function sendServiceRequest(type: ServiceRequestType, note?: string) {
    if (!qrSessionToken || serviceBusy) return;
    setServiceBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/qr/${encodeURIComponent(qrToken)}/service-request`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-qr-session": qrSessionToken,
        },
        body: JSON.stringify({
          type,
          note: note?.trim() ? note.trim() : undefined,
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || "Không thể gửi yêu cầu hỗ trợ. Vui lòng thử lại.");
      }

      const labels: Record<ServiceRequestType, string> = {
        CALL_WAITER: "Đã gọi nhân viên phục vụ đến bàn!",
        REQUEST_BILL_CASH: "Đã gửi yêu cầu tính tiền (Tiền mặt) đến thu ngân!",
        REQUEST_BILL_CARD: "Đã gửi yêu cầu tính tiền (Thẻ ngân hàng) đến thu ngân!",
        REQUEST_BILL_VIETQR: "Đã gửi yêu cầu tính tiền (VietQR tại bàn) đến thu ngân!",
      };
      setSuccessMsg(labels[type]);
      setBillModalOpen(false);
      setBillNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gửi yêu cầu thất bại.");
    } finally {
      setServiceBusy(false);
    }
  }

  async function payOrder(provider: PaymentProviderChoice) {
    if (!activeOrder || !qrSessionToken || payingProvider) return;
    const balanceDue = computeOrderBalanceDue(activeOrder);
    if (balanceDue <= 0) {
      setError("Đơn hàng không còn số dư cần thanh toán.");
      return;
    }

    setPayingProvider(provider);
    setError(null);
    setSuccessMsg(null);

    try {
      // Deterministic idempotencyKey per (orderId, provider, Math.round(balanceDue)) for this attempt
      const attemptScopeKey = `${activeOrder.id}:${provider}:${Math.round(balanceDue)}`;
      let idempotencyKey = paymentIdempotencyMapRef.current.get(attemptScopeKey);
      if (!idempotencyKey) {
        const compactOrderId = activeOrder.id.replace(/-/g, "").slice(0, 16);
        idempotencyKey = `QR_${compactOrderId}_${provider}_${Math.round(balanceDue)}_A${paymentAttemptNonceRef.current}`;
        paymentIdempotencyMapRef.current.set(attemptScopeKey, idempotencyKey);
      }

      const res = await fetch("/api/payments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-qr-session": qrSessionToken,
        },
        body: JSON.stringify({
          orderId: activeOrder.id,
          provider,
          idempotencyKey,
        }),
      });

      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        if (res.status === 409) {
          paymentAttemptNonceRef.current += 1;
          paymentIdempotencyMapRef.current.delete(attemptScopeKey);
        }
        throw new Error(errBody.error || "Khởi tạo thanh toán thất bại.");
      }

      const data = (await res.json()) as {
        payUrl?: string;
        payment?: { payUrl?: string };
      };
      const payUrl = data.payUrl ?? data.payment?.payUrl;
      if (
        payUrl &&
        (payUrl.startsWith("/") || payUrl.startsWith("https://") || payUrl.startsWith("http://"))
      ) {
        window.location.href = payUrl;
      } else {
        throw new Error("Không nhận được đường dẫn cổng thanh toán.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Khởi tạo thanh toán thất bại.");
      setPayingProvider(null);
    }
  }

  const activeBalanceDue = useMemo(() => computeOrderBalanceDue(activeOrder), [activeOrder]);
  const showPaidReceipt =
    !activeOrder && recentPaidOrder !== null && dismissedPaidId !== recentPaidOrder.id;

  if (loading && !table) {
    return (
      <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center p-6 text-slate-700 text-sm font-semibold">
        Đang tải thực đơn theo mã QR...
      </div>
    );
  }

  if (error && !table) {
    return (
      <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center p-6 text-slate-900">
        <div className="mx-auto max-w-md w-full rounded-2xl border border-slate-200 bg-white p-6 shadow-sm text-center">
          <UtensilsCrossed size={32} className="mx-auto text-[#0066cc]" />
          <h1 className="mt-3 text-xl font-black text-slate-900">Order theo mã QR</h1>
          <p className="mt-2 text-sm text-slate-600">{error}</p>
          <button
            type="button"
            onClick={() => void loadQrSession()}
            className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[#0066cc] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#0052a3] transition"
          >
            <RefreshCw size={15} />
            Thử lại
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#f8fafc] text-slate-900">
      {/* Sticky Header */}
      <header className="sticky top-0 z-30 bg-[#0066cc] text-white shadow-sm">
        <div className="mx-auto max-w-3xl h-16 px-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wider text-white/85 truncate">
              {branch?.name || "POSmangement"}
            </div>
            <h1 className="text-lg sm:text-xl font-black tracking-tight truncate">
              Order tại bàn {table?.name}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={serviceBusy}
              onClick={() => void sendServiceRequest("CALL_WAITER")}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 px-3 py-2 text-xs font-bold text-white hover:bg-white/25 disabled:opacity-50 transition"
            >
              <BellRing size={14} />
              <span className="hidden xs:inline">Gọi nhân viên</span>
            </button>
            <button
              type="button"
              onClick={() => setBillModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-3 py-2 text-xs font-black text-slate-950 hover:bg-amber-300 transition"
            >
              <Receipt size={14} />
              <span>Tính tiền</span>
            </button>
            <button
              type="button"
              onClick={() => void loadQrSession()}
              aria-label="Làm mới đơn hàng"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white hover:bg-white/25 transition"
            >
              <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-4 space-y-4 pb-36">
        {/* Quick Service Request Bar (Mobile-friendly full labels) */}
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={serviceBusy}
            onClick={() => void sendServiceRequest("CALL_WAITER")}
            className="flex items-center justify-center gap-2 rounded-xl border border-blue-200 bg-white px-3 py-2.5 text-xs font-bold text-[#0052a3] shadow-2xs hover:bg-blue-50 disabled:opacity-50 transition"
          >
            <BellRing size={15} />
            Gọi nhân viên
          </button>
          <button
            type="button"
            onClick={() => setBillModalOpen(true)}
            className="flex items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs font-bold text-amber-950 shadow-2xs hover:bg-amber-100 transition"
          >
            <Receipt size={15} />
            Yêu cầu tính tiền
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="shrink-0 rounded-lg bg-rose-700 px-3 py-1 text-xs font-bold text-white hover:bg-rose-800"
            >
              Đóng
            </button>
          </div>
        )}

        {successMsg && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800"
          >
            <span className="flex items-center gap-2">
              <CheckCircle2 size={18} className="shrink-0 text-emerald-600" />
              <span>{successMsg}</span>
            </span>
            <button
              type="button"
              onClick={() => setSuccessMsg(null)}
              aria-label="Đóng thông báo"
              className="text-emerald-700 hover:text-emerald-950"
            >
              <X size={15} />
            </button>
          </div>
        )}

        {/* Recent Paid Order Receipt Card */}
        {showPaidReceipt && recentPaidOrder && (
          <section className="rounded-2xl border-2 border-emerald-300 bg-emerald-50/70 p-5 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-emerald-200">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 size={28} className="text-emerald-600 shrink-0" />
                <div>
                  <h2 className="text-base font-black text-emerald-900">
                    Đã thanh toán thành công
                  </h2>
                  <div className="text-xs font-semibold text-emerald-800">
                    Đơn #{recentPaidOrder.id.slice(0, 8).toUpperCase()} ·{" "}
                    {PAYMENT_METHOD_VI[recentPaidOrder.paymentMethod ?? ""] ??
                      recentPaidOrder.paymentMethod ??
                      "Đã thanh toán"}
                  </div>
                </div>
              </div>
              <span className="rounded-full bg-emerald-600 px-3 py-1 text-xs font-black text-white">
                {formatVnd(recentPaidOrder.totalAmount)}
              </span>
            </div>

            <div className="mt-3 space-y-1.5">
              {(recentPaidOrder.items ?? [])
                .filter((it) => it.status !== "CANCELLED")
                .map((item) => {
                  const unitPrice = toNumber(item.unitPrice ?? item.variant.price, 0);
                  return (
                    <div
                      key={item.id}
                      className="flex items-start justify-between gap-3 rounded-xl bg-white/90 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900">
                          {item.quantity} x {item.variant.product.name}
                          {item.variant.name ? ` (${item.variant.name})` : ""}
                        </div>
                        {item.itemModifiers && item.itemModifiers.length > 0 && (
                          <div className="text-[11px] text-slate-600">
                            {item.itemModifiers.map((m) => m.nameSnapshot).join(", ")}
                          </div>
                        )}
                      </div>
                      <div className="font-black text-slate-900 shrink-0">
                        {formatVnd(unitPrice * item.quantity)}
                      </div>
                    </div>
                  );
                })}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-emerald-200">
              <div className="text-xs font-semibold text-emerald-900">
                Cảm ơn quý khách đã dùng bữa!
              </div>
              <button
                type="button"
                onClick={() => {
                  setDismissedPaidId(recentPaidOrder.id);
                  menuSectionRef.current?.scrollIntoView({ behavior: "smooth" });
                }}
                className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-black text-white hover:bg-emerald-700 transition"
              >
                Đặt đơn mới
              </button>
            </div>
          </section>
        )}

        {/* Active Order Status Card */}
        {activeOrder && (
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Đơn đang phục vụ
                </div>
                <div className="font-black text-slate-900 text-base">
                  #{activeOrder.id.slice(0, 8).toUpperCase()}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-blue-50 border border-blue-200 px-3 py-1 text-xs font-bold text-[#0066cc]">
                  {ORDER_STATUS_VI[activeOrder.status] ?? activeOrder.status}
                </span>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-bold ${
                    activeOrder.paymentStatus === "PAID"
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-amber-100 text-amber-800"
                  }`}
                >
                  {PAYMENT_STATUS_VI[activeOrder.paymentStatus] ?? activeOrder.paymentStatus}
                </span>
              </div>
            </div>

            {/* Staff Approval Pending Badge */}
            {activeOrder.qrApprovedAt === null && (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-bold text-amber-900">
                <Clock3 size={16} className="shrink-0 text-amber-600" />
                <span>Đang chờ nhân viên xác nhận đơn</span>
              </div>
            )}

            <div className="mt-3 space-y-2">
              {(activeOrder.items ?? []).map((item) => {
                const isCancelled = item.status === "CANCELLED";
                const fallbackPrice = variantLookup.get(item.variant.id)?.variant.price ?? 0;
                const unitPrice = toNumber(item.unitPrice ?? item.variant.price, fallbackPrice);
                return (
                  <div
                    key={item.id}
                    className={`flex items-start justify-between gap-3 rounded-xl border p-3 ${
                      isCancelled
                        ? "border-slate-100 bg-slate-50/50 opacity-60 line-through"
                        : "border-slate-100 bg-slate-50"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-slate-900 break-words">
                        {item.variant.product.name}
                        {item.variant.name ? (
                          <span className="ml-1 text-xs font-semibold text-slate-600">
                            ({item.variant.name})
                          </span>
                        ) : null}
                      </div>
                      {item.itemModifiers && item.itemModifiers.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {item.itemModifiers.map((m) => (
                            <span
                              key={m.id}
                              className="rounded bg-white border border-slate-200 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700"
                            >
                              + {m.nameSnapshot}
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="mt-1 text-xs font-semibold text-slate-600">
                        SL: {item.quantity} · {ITEM_STATUS_VI[item.status] ?? item.status}
                      </div>
                      {item.note && (
                        <div className="mt-1 text-xs font-medium text-amber-800">
                          Ghi chú: {item.note}
                        </div>
                      )}
                    </div>
                    <div className="text-sm font-black text-slate-900 shrink-0">
                      {isCancelled ? "0 đ" : formatVnd(unitPrice * item.quantity)}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-4 pt-3 border-t border-slate-100 space-y-1">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                <span>Tổng giá trị đơn</span>
                <span>{formatVnd(activeOrder.totalAmount)}</span>
              </div>
              <div className="flex items-center justify-between">
                <div className="text-sm font-bold text-slate-800">Còn cần thanh toán</div>
                <div className="text-xl font-black text-[#0066cc]">
                  {formatVnd(activeBalanceDue)}
                </div>
              </div>
            </div>

            {activeOrder.paymentStatus === "PAID" || activeBalanceDue <= 0 ? (
              <div className="mt-3 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-center text-sm font-bold text-emerald-800">
                Đơn hàng đã được thanh toán. Cảm ơn quý khách!
              </div>
            ) : (
              <div className="mt-4 space-y-2.5">
                <button
                  type="button"
                  onClick={() => void payOrder("VIETQR")}
                  disabled={payingProvider !== null}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-black text-white hover:bg-emerald-700 disabled:opacity-50 transition shadow-xs"
                >
                  <QrCode size={17} />
                  {payingProvider === "VIETQR"
                    ? "Đang tạo mã VietQR..."
                    : "Thanh toán VietQR (Chuyển khoản QR)"}
                </button>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => void payOrder("MOMO")}
                    disabled={payingProvider !== null}
                    className="rounded-xl bg-[#a50064] px-3 py-2.5 text-xs sm:text-sm font-bold text-white hover:opacity-95 disabled:opacity-50 transition"
                  >
                    {payingProvider === "MOMO" ? "Đang chuyển MoMo..." : "Ví MoMo"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void payOrder("VNPAY")}
                    disabled={payingProvider !== null}
                    className="rounded-xl bg-[#0066cc] px-3 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-[#0052a3] disabled:opacity-50 transition"
                  >
                    {payingProvider === "VNPAY" ? "Đang chuyển VNPay..." : "VNPay"}
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Menu Section with Sticky Search & Categories */}
        <section
          ref={menuSectionRef}
          className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-clip"
        >
          <div className="p-4 pb-2">
            <h2 className="text-lg font-black text-slate-900">Thực đơn</h2>
            <p className="text-xs text-slate-600">
              Chọn món, tùy chọn topping &amp; ghi chú riêng. Gọi thêm món sẽ cộng dồn vào đơn tại
              bàn.
            </p>
          </div>

          {/* Sticky Search Bar + Category Filter Pills */}
          <div className="sticky top-16 z-20 bg-white/95 backdrop-blur-xs border-b border-slate-100 px-4 py-3 space-y-2.5">
            <div className="relative">
              <Search
                size={15}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm món ăn, đồ uống..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0066cc] focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex gap-2 overflow-x-auto no-scrollbar pb-0.5">
              {categories.map((category) => (
                <button
                  key={category}
                  type="button"
                  onClick={() => setActiveCategory(category)}
                  className={`shrink-0 whitespace-nowrap rounded-xl px-3.5 py-1.5 text-xs font-bold transition ${
                    activeCategory === category
                      ? "bg-[#0066cc] text-white shadow-xs"
                      : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {category === "all" ? "Tất cả" : category}
                </button>
              ))}
            </div>
          </div>

          {/* Products List */}
          <div className="p-4 space-y-3">
            {filteredProducts.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-500">
                Không tìm thấy món phù hợp với từ khóa hoặc danh mục đã chọn.
              </div>
            ) : (
              filteredProducts.map((product) => {
                const variants = product.variants ?? [];
                if (variants.length === 0) return null;

                const availableVariants = variants.filter((v) => v.isAvailable !== false);
                const isSoldOut = availableVariants.length === 0;
                const minPrice = Math.min(
                  ...(availableVariants.length > 0 ? availableVariants : variants).map((v) =>
                    toNumber(v.price, 0),
                  ),
                );
                const stationKey = product.kitchenStation ?? product.station ?? "HOT";
                const needsPicker = productNeedsPicker(product);
                const inCartCount = qtyByProductId.get(product.id) ?? 0;

                return (
                  <div
                    key={product.id}
                    className={`rounded-xl border p-3.5 transition ${
                      isSoldOut
                        ? "border-slate-200 bg-slate-50/70 opacity-70"
                        : "border-slate-200 bg-white hover:border-blue-300"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div
                        className={`flex min-w-0 flex-1 items-start gap-3 ${!isSoldOut ? "cursor-pointer" : ""}`}
                        onClick={() => {
                          if (!isSoldOut) openProductPicker(product);
                        }}
                      >
                        <div className="h-20 w-20 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
                          {product.imageUrl ? (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img
                              src={product.imageUrl}
                              alt={product.name}
                              loading="lazy"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-slate-400">
                              <UtensilsCrossed size={22} />
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-slate-900 break-words">
                              {product.name}
                            </span>
                            {isSoldOut && (
                              <span className="rounded-md bg-rose-100 border border-rose-200 px-2 py-0.5 text-[11px] font-black text-rose-700">
                                Tạm hết
                              </span>
                            )}
                            {inCartCount > 0 && (
                              <span className="rounded-full bg-[#0066cc] px-2 py-0.5 text-[11px] font-black text-white">
                                Trong giỏ: {inCartCount}
                              </span>
                            )}
                          </div>

                          {product.description && (
                            <p className="mt-1 text-xs text-slate-600 line-clamp-2">
                              {product.description}
                            </p>
                          )}

                          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                            <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">
                              {STATION_VI[stationKey] ?? stationKey}
                            </span>
                            <span className="font-black text-[#0066cc] text-sm">
                              {variants.length > 1 ? `Từ ${formatVnd(minPrice)}` : formatVnd(minPrice)}
                            </span>
                            {(product.modifierGroups?.length ?? 0) > 0 && (
                              <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-bold text-[#0052a3]">
                                Có tùy chọn
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {isSoldOut ? (
                          <span className="rounded-xl bg-slate-200 px-3 py-2 text-xs font-bold text-slate-500">
                            Tạm hết
                          </span>
                        ) : needsPicker ? (
                          <button
                            type="button"
                            onClick={() => openProductPicker(product)}
                            className="inline-flex items-center gap-1 rounded-xl bg-[#0066cc] px-3.5 py-2 text-xs font-black text-white hover:bg-[#0052a3] transition"
                          >
                            <Plus size={14} />
                            Chọn
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => openProductPicker(product)}
                              className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 transition"
                              title="Thêm ghi chú riêng cho món"
                            >
                              Ghi chú
                            </button>
                            <button
                              type="button"
                              aria-label={`Thêm ${product.name}`}
                              onClick={() => addSimpleProductToCart(product)}
                              className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#0066cc] text-white hover:bg-[#0052a3] transition"
                            >
                              <Plus size={16} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </main>

      {/* ===================== STICKY CART BAR + EXPANDABLE PRICING DRAWER ===================== */}
      <div className="fixed bottom-0 inset-x-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur-sm shadow-[0_-6px_24px_rgba(15,23,42,0.12)]">
        {/* Expandable Cart & Transparent Pricing Preview */}
        {cartDrawerOpen && resolvedCartLines.length > 0 && (
          <div className="mx-auto max-w-3xl border-b border-slate-200 bg-slate-50/95 px-4 py-3 max-h-[55vh] overflow-y-auto space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-xs font-black uppercase tracking-wider text-slate-700">
                Giỏ hàng đang chọn ({cartItemCount} món)
              </div>
              <button
                type="button"
                onClick={() => setCartDrawerOpen(false)}
                className="text-xs font-bold text-slate-600 hover:text-slate-900"
              >
                Thu gọn
              </button>
            </div>

            <div className="space-y-2">
              {resolvedCartLines.map((line) => (
                <div
                  key={line.key}
                  className={`rounded-xl border p-3 bg-white ${
                    line.isUnavailable ? "border-rose-300 bg-rose-50/60" : "border-slate-200"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold text-slate-900 break-words">
                        {line.productName}
                        {line.variantName ? (
                          <span className="ml-1 text-xs font-semibold text-slate-600">
                            ({line.variantName})
                          </span>
                        ) : null}
                      </div>
                      {line.modifiers.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {line.modifiers.map((m) => (
                            <span
                              key={`${line.key}-${m.id}`}
                              className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                                m.isAvailable
                                  ? "bg-blue-50 text-[#0052a3]"
                                  : "bg-rose-100 text-rose-700 line-through"
                              }`}
                            >
                              + {m.name}
                              {m.extraPrice > 0 ? ` (${formatVnd(m.extraPrice)})` : ""}
                              {!m.isAvailable ? " [Tạm hết]" : ""}
                            </span>
                          ))}
                        </div>
                      )}
                      {line.note && (
                        <div className="mt-1 text-xs font-semibold text-amber-800">
                          Ghi chú: {line.note}
                        </div>
                      )}
                      {line.isUnavailable && (
                        <div className="mt-1 text-xs font-bold text-rose-700">
                          Món hoặc tùy chọn vừa tạm hết, vui lòng xóa khỏi giỏ.
                        </div>
                      )}
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-sm font-black text-slate-900">
                        {formatVnd(line.unitPrice * line.quantity)}
                      </div>
                      <div className="mt-1.5 flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          aria-label={`Giảm ${line.productName}`}
                          onClick={() => updateCartLineQty(line.key, -1)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-100"
                        >
                          <Minus size={13} />
                        </button>
                        <span className="w-6 text-center text-xs font-black">{line.quantity}</span>
                        <button
                          type="button"
                          aria-label={`Tăng ${line.productName}`}
                          disabled={line.isUnavailable}
                          onClick={() => updateCartLineQty(line.key, 1)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#0066cc] text-white hover:bg-[#0052a3] disabled:opacity-40"
                        >
                          <Plus size={13} />
                        </button>
                        <button
                          type="button"
                          aria-label={`Xóa ${line.productName}`}
                          onClick={() => removeCartLine(line.key)}
                          className="ml-1 flex h-7 w-7 items-center justify-center rounded-lg text-rose-600 hover:bg-rose-50"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Transparent Server-Matched Pricing Breakdown */}
            <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-1.5 text-xs">
              <div className="flex items-center justify-between text-slate-600">
                <span>Tạm tính</span>
                <span className="font-bold text-slate-900">{formatVnd(cartPricing.subtotal)}</span>
              </div>
              {cartPricing.serviceChargeAmount > 0 && (
                <div className="flex items-center justify-between text-slate-600">
                  <span>
                    Phí phục vụ ({Math.round(cartPricing.serviceChargeRate * 1000) / 10}%)
                  </span>
                  <span className="font-bold text-slate-900">
                    {formatVnd(cartPricing.serviceChargeAmount)}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between text-slate-600">
                <span>
                  Thuế VAT{cartPricing.taxInclusive ? " (đã bao gồm trong giá)" : ""}
                </span>
                <span className="font-bold text-slate-900">{formatVnd(cartPricing.taxTotal)}</span>
              </div>
              <div className="flex items-center justify-between border-t border-slate-100 pt-1.5 text-sm font-black text-slate-900">
                <span>Tổng dự kiến</span>
                <span className="text-[#0066cc]">{formatVnd(cartPricing.grandTotal)}</span>
              </div>
            </div>
          </div>
        )}

        <div className="mx-auto max-w-3xl px-4 py-3 flex items-center justify-between gap-3">
          <button
            type="button"
            disabled={cartItemCount === 0}
            onClick={() => setCartDrawerOpen((prev) => !prev)}
            className="min-w-0 flex-1 text-left disabled:opacity-60"
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600">
              <ShoppingBag size={14} className="text-[#0066cc]" />
              <span>{cartItemCount} món đang chọn</span>
              {cartItemCount > 0 &&
                (cartDrawerOpen ? <ChevronDown size={14} /> : <ChevronUp size={14} />)}
            </div>
            <div className="text-base sm:text-lg font-black text-slate-900 truncate">
              Tổng dự kiến:{" "}
              <span className="text-[#0066cc]">{formatVnd(cartPricing.grandTotal)}</span>
            </div>
            {cartItemCount > 0 && (
              <div className="text-[11px] font-medium text-slate-500 truncate">
                Tạm tính {formatVnd(cartPricing.subtotal)}
                {cartPricing.serviceChargeAmount > 0
                  ? ` · Phí PV ${formatVnd(cartPricing.serviceChargeAmount)}`
                  : ""}
                {cartPricing.taxTotal > 0
                  ? ` · VAT ${formatVnd(cartPricing.taxTotal)}${cartPricing.taxInclusive ? " (đã gồm)" : ""}`
                  : ""}
              </div>
            )}
          </button>

          <button
            type="button"
            onClick={() => void placeOrder()}
            disabled={!table || resolvedCartLines.length === 0 || submitting || hasUnavailableInCart}
            className="shrink-0 rounded-xl bg-emerald-600 px-5 py-3 text-sm font-black text-white hover:bg-emerald-700 disabled:opacity-45 transition shadow-sm"
          >
            {submitting ? "Đang gửi..." : "Gửi order"}
          </button>
        </div>
      </div>

      {/* ===================== MODIFIER & VARIANT PICKER MODAL ===================== */}
      {pickerProduct && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 p-0 sm:p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-label={`Tùy chọn món ${pickerProduct.name}`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setPickerProductId(null);
          }}
        >
          <div className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-t-3xl sm:rounded-2xl bg-white shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div className="flex min-w-0 items-center gap-3">
                {pickerProduct.imageUrl && (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={pickerProduct.imageUrl}
                    alt={pickerProduct.name}
                    className="h-14 w-14 shrink-0 rounded-xl border border-slate-200 object-cover"
                  />
                )}
                <div className="min-w-0">
                  <h3 className="text-base font-black text-slate-900 break-words">
                    {pickerProduct.name}
                  </h3>
                  {pickerProduct.description && (
                    <p className="mt-1 text-xs text-slate-600">{pickerProduct.description}</p>
                  )}
                </div>
              </div>
              <button
                type="button"
                aria-label="Đóng hộp chọn món"
                onClick={() => setPickerProductId(null)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            {/* Modal Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Variants Selector */}
              {pickerProduct.variants.length > 1 && (
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-black uppercase tracking-wider text-slate-700">
                      Kích cỡ / Biến thể
                    </span>
                    <span className="rounded bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-[#0066cc]">
                      Bắt buộc · Chọn 1
                    </span>
                  </div>
                  <div className="space-y-2">
                    {pickerProduct.variants.map((variant) => {
                      const available = variant.isAvailable !== false;
                      const isSelected = pickerSelectedVariant?.id === variant.id;
                      return (
                        <button
                          key={variant.id}
                          type="button"
                          disabled={!available}
                          onClick={() => setPickerVariantId(variant.id)}
                          className={`w-full flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                            !available
                              ? "border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed"
                              : isSelected
                                ? "border-[#0066cc] bg-blue-50/70 ring-1 ring-[#0066cc]"
                                : "border-slate-200 bg-white hover:bg-slate-50"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                                isSelected
                                  ? "border-[#0066cc] bg-[#0066cc]"
                                  : "border-slate-300 bg-white"
                              }`}
                            >
                              {isSelected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                            </span>
                            <span className="text-sm font-bold truncate">
                              {variant.name || variant.sku}
                            </span>
                            {!available && (
                              <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-black text-rose-700">
                                Tạm hết
                              </span>
                            )}
                          </div>
                          <span className="text-sm font-black text-slate-900 shrink-0">
                            {formatVnd(variant.price)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Modifier Groups */}
              {(pickerProduct.modifierGroups ?? []).map((group) => {
                const selectedIds = pickerSelectedByGroup[group.id] ?? [];
                const selectedCount = selectedIds.length;
                const needsMore = group.minSelect > 0 && selectedCount < group.minSelect;
                const isSingle = group.maxSelect === 1;
                const atCap = !isSingle && group.maxSelect >= 0 && selectedCount >= group.maxSelect;

                return (
                  <div key={group.id} className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-xs font-black uppercase tracking-wider text-slate-800">
                          {group.name}
                        </span>
                        {needsMore && (
                          <div className="text-[11px] font-bold text-rose-600 mt-0.5">
                            Chọn tối thiểu {group.minSelect} (đã chọn {selectedCount})
                          </div>
                        )}
                      </div>
                      <span
                        className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                          needsMore
                            ? "bg-rose-100 text-rose-700"
                            : group.minSelect > 0
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {group.minSelect > 0
                          ? `Bắt buộc · Tối thiểu ${group.minSelect}${
                              group.maxSelect > 0 ? `, tối đa ${group.maxSelect}` : ""
                            }`
                          : group.maxSelect === 1
                            ? "Tùy chọn · Tối đa 1"
                            : `Tùy chọn · Tối đa ${group.maxSelect}`}
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      {group.options.map((opt) => {
                        const available = opt.isAvailable !== false;
                        const isSelected = selectedIds.includes(opt.id);
                        const disabledByCap = !isSelected && atCap;
                        const disabled = !available || disabledByCap;

                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={disabled}
                            onClick={() => togglePickerModifier(group, opt)}
                            className={`w-full flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                              !available
                                ? "border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed"
                                : isSelected
                                  ? "border-[#0066cc] bg-blue-50/70 ring-1 ring-[#0066cc]"
                                  : disabledByCap
                                    ? "border-slate-200 bg-slate-50 text-slate-400 cursor-not-allowed"
                                    : "border-slate-200 bg-white hover:bg-slate-50"
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={`flex h-4 w-4 shrink-0 items-center justify-center border ${
                                  isSingle ? "rounded-full" : "rounded"
                                } ${
                                  isSelected
                                    ? "border-[#0066cc] bg-[#0066cc] text-white"
                                    : "border-slate-300 bg-white"
                                }`}
                              >
                                {isSelected && (
                                  <span className="h-1.5 w-1.5 rounded-full bg-white" />
                                )}
                              </span>
                              <span className="text-sm font-semibold truncate">{opt.name}</span>
                              {!available && (
                                <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-black text-rose-700">
                                  Tạm hết
                                </span>
                              )}
                            </div>

                            <span className="text-xs font-bold text-slate-700 shrink-0">
                              {toNumber(opt.extraPrice, 0) > 0
                                ? `+${formatVnd(opt.extraPrice)}`
                                : "Miễn phí"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {/* Item-level Note */}
              <div>
                <label
                  htmlFor="qr-picker-note"
                  className="block text-xs font-black uppercase tracking-wider text-slate-700 mb-1.5"
                >
                  Ghi chú cho bếp (không bắt buộc)
                </label>
                <input
                  id="qr-picker-note"
                  type="text"
                  value={pickerNote}
                  onChange={(e) => setPickerNote(e.target.value)}
                  maxLength={200}
                  placeholder="Ví dụ: Ít đá, không hành, để riêng nước sốt..."
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0066cc] focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            {/* Modal Footer: Qty Stepper + Add to Cart */}
            <div className="border-t border-slate-200 bg-slate-50 px-5 py-4 space-y-2.5">
              {!pickerValidation.valid && pickerValidation.missingGroups.length > 0 && (
                <div className="text-xs font-bold text-rose-600">
                  Vui lòng hoàn tất: {pickerValidation.missingGroups.join(" · ")}
                </div>
              )}

              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-2 py-1.5">
                  <button
                    type="button"
                    aria-label="Giảm số lượng"
                    disabled={pickerQty <= 1}
                    onClick={() => setPickerQty((q) => Math.max(1, q - 1))}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-800 hover:bg-slate-100 disabled:opacity-40"
                  >
                    <Minus size={15} />
                  </button>
                  <span className="w-7 text-center text-sm font-black text-slate-900">
                    {pickerQty}
                  </span>
                  <button
                    type="button"
                    aria-label="Tăng số lượng"
                    onClick={() => setPickerQty((q) => Math.min(50, q + 1))}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-800 hover:bg-slate-100"
                  >
                    <Plus size={15} />
                  </button>
                </div>

                <button
                  type="button"
                  disabled={!pickerValidation.valid}
                  onClick={confirmPickerAddToCart}
                  className="flex-1 rounded-xl bg-[#0066cc] px-4 py-3 text-sm font-black text-white hover:bg-[#0052a3] disabled:opacity-45 disabled:cursor-not-allowed transition shadow-xs"
                >
                  Thêm vào giỏ · {formatVnd(pickerUnitPrice * pickerQty)}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== REQUEST BILL MODAL ===================== */}
      {billModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 p-0 sm:p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-label="Yêu cầu tính tiền"
          onClick={(e) => {
            if (e.target === e.currentTarget) setBillModalOpen(false);
          }}
        >
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-2xl bg-white p-5 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-black text-slate-900">Yêu cầu tính tiền</h3>
                <p className="text-xs text-slate-600">
                  Chọn hình thức thanh toán để nhân viên hỗ trợ nhanh nhất tại bàn {table?.name}
                </p>
              </div>
              <button
                type="button"
                aria-label="Đóng hộp yêu cầu tính tiền"
                onClick={() => setBillModalOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <div>
              <label
                htmlFor="qr-bill-note"
                className="block text-xs font-bold text-slate-700 mb-1"
              >
                Ghi chú (không bắt buộc)
              </label>
              <input
                id="qr-bill-note"
                type="text"
                value={billNote}
                onChange={(e) => setBillNote(e.target.value)}
                maxLength={250}
                placeholder="Ví dụ: Xuất hóa đơn đỏ, cần tiền lẻ..."
                className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-[#0066cc] focus:bg-white focus:outline-none"
              />
            </div>

            <div className="space-y-2">
              <button
                type="button"
                disabled={serviceBusy}
                onClick={() => void sendServiceRequest("REQUEST_BILL_CASH", billNote)}
                className="w-full flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-900 hover:bg-slate-50 disabled:opacity-50 transition"
              >
                <span>Gọi tính tiền · Tiền mặt</span>
                <Receipt size={16} className="text-slate-500" />
              </button>
              <button
                type="button"
                disabled={serviceBusy}
                onClick={() => void sendServiceRequest("REQUEST_BILL_CARD", billNote)}
                className="w-full flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-900 hover:bg-slate-50 disabled:opacity-50 transition"
              >
                <span>Gọi tính tiền · Thẻ ngân hàng (POS)</span>
                <CreditCard size={16} className="text-slate-500" />
              </button>
              <button
                type="button"
                disabled={serviceBusy}
                onClick={() => void sendServiceRequest("REQUEST_BILL_VIETQR", billNote)}
                className="w-full flex items-center justify-between rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3 text-sm font-bold text-[#0052a3] hover:bg-blue-100 disabled:opacity-50 transition"
              >
                <span>Gọi tính tiền · VietQR tại bàn</span>
                <QrCode size={16} className="text-[#0066cc]" />
              </button>
            </div>

            {activeOrder && activeBalanceDue > 0 && (
              <div className="border-t border-slate-200 pt-3 space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Hoặc tự thanh toán Online ngay ({formatVnd(activeBalanceDue)})
                </div>
                <button
                  type="button"
                  disabled={payingProvider !== null}
                  onClick={() => {
                    setBillModalOpen(false);
                    void payOrder("VIETQR");
                  }}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-black text-white hover:bg-emerald-700 disabled:opacity-50 transition"
                >
                  <QrCode size={16} />
                  Quét VietQR tự thanh toán ngay
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
