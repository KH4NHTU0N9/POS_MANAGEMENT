"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { Socket } from "socket.io-client";
import {
  getSocket,
  joinBranch,
  resetSocketForSession,
  subscribeBfcacheResync,
} from "@/lib/socketClient";
import { getVnDateKey, toNumber } from "@/lib/format";
import {
  buildDraftDiscountInput,
  buildOrderPricingPreview,
  createClientUuid,
  createInitialDraft,
  DEFAULT_SESSION_SETTINGS,
  extractApiCode,
  extractApiError,
  getOrderLocationLabel,
  isActiveUnpaidOrder,
  isTypingTargetElement,
  isUnapprovedQrOrder,
  makeLineKey,
  normalizeIncomingServiceRequest,
  orderHasTable,
  playPaymentChime,
  readOfflineQueue,
  resolvePosShortcutAction,
  upsertServiceRequestAlerts,
  WALKIN_CUSTOMER,
  writeOfflineQueue,
  type CourseHoldState,
  type DisplayItemPayload,
  type DisplayStateClientPayload,
  type DraftLine,
  type DraftSale,
  type MobilePanel,
  type OfflineQueuedOrder,
  type OverridePromptRequest,
  type PosAuthUser,
  type PosBranch,
  type PosCustomer,
  type PosOrder,
  type PosOrderItem,
  type PosProduct,
  type PosPromotion,
  type PosReservation,
  type PosSessionContext,
  type PosSessionSettings,
  type PosShift,
  type PosTable,
  type PosVariant,
  type PosVoidReason,
  type PrintBillMeta,
  type QrServiceRequestAlert,
  type QuickNoteItem,
  type ResolvedDraftLine,
  type SaleMode,
  type ToastMessage,
} from "./types";

export function extractDraftPricingPatchFromOrder(order: PosOrder | null): Partial<DraftSale> {
  if (!order) {
    return {
      customerId: WALKIN_CUSTOMER.id,
      guestCount: 1,
      note: "",
      discountType: "VND",
      discountValue: 0,
      surcharge: 0,
      promoCode: "",
      linkedOrderId: null,
    };
  }
  const disc = order.pricing?.orderDiscount;
  return {
    customerId: order.customer?.id ?? WALKIN_CUSTOMER.id,
    guestCount: Math.max(1, order.guestCount ?? 1),
    note: order.note ?? "",
    discountType: disc?.type === "PERCENT" ? "PERCENT" : "VND",
    discountValue: disc && disc.type !== "NONE" ? toNumber(disc.value, 0) : 0,
    surcharge: Math.max(0, toNumber(order.pricing?.surcharge, 0)),
    promoCode: order.pricing?.promoCode ?? "",
    linkedOrderId: order.id,
  };
}

type PosSnapshot = {
  currentUser: PosAuthUser | null;
  branchList: PosBranch[];
  resolvedBranch: string;
  products: PosProduct[] | null;
  requiresAuth: boolean;
  sessionContext: PosSessionContext | null;
  fallbackShift: PosShift | null;
  tables: PosTable[] | null;
  orders: PosOrder[] | null;
  customers: PosCustomer[] | null;
  quickNotes: QuickNoteItem[] | null;
  reservations: PosReservation[] | null;
};

export function usePosWorkspace() {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const customerSearchInputRef = useRef<HTMLInputElement>(null);
  const discountInputRef = useRef<HTMLInputElement>(null);
  const draftCounterRef = useRef(1);
  const lastDisplaySigRef = useRef<string>("");
  const displayPaidCooldownUntilRef = useRef<number>(0);

  // Auth, Session Context & Core Data
  const [authUser, setAuthUser] = useState<PosAuthUser | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [staffSwitchOpen, setStaffSwitchOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const [branches, setBranches] = useState<PosBranch[]>([]);
  const [selectedBranchId, setSelectedBranchId] = useState<string>("");
  const [branchName, setBranchName] = useState<string>("POSmangement");
  const [fallbackTaxRate, setFallbackTaxRate] = useState<number>(0.08);
  const [settings, setSettings] = useState<PosSessionSettings>(DEFAULT_SESSION_SETTINGS);
  const [taxRules, setTaxRules] = useState<Record<string, number>>({});
  const [activePromotions, setActivePromotions] = useState<PosPromotion[]>([]);
  const [voidReasons, setVoidReasons] = useState<PosVoidReason[]>([]);
  const [activeShift, setActiveShift] = useState<PosShift | null>(null);

  const [tables, setTables] = useState<PosTable[]>([]);
  const [products, setProducts] = useState<PosProduct[]>([]);
  const [orders, setOrders] = useState<PosOrder[]>([]);
  const [customerList, setCustomerList] = useState<PosCustomer[]>([WALKIN_CUSTOMER]);
  const [quickNotes, setQuickNotes] = useState<QuickNoteItem[]>([]);
  const [reservations, setReservations] = useState<PosReservation[]>([]);
  const [loadingData, setLoadingData] = useState(true);

  // Drafts & UI Panels
  const [drafts, setDrafts] = useState<DraftSale[]>(() => [createInitialDraft("draft-1", 1)]);
  const [activeDraftId, setActiveDraftId] = useState<string>("draft-1");
  const [mobilePanel, setMobilePanel] = useState<MobilePanel>("MENU");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedLineKey, setSelectedLineKey] = useState<string | null>(null);

  // Operational Modals & Drawers
  const [customizingProduct, setCustomizingProduct] = useState<PosProduct | null>(null);
  const [smtModalOpen, setSmtModalOpen] = useState(false);
  const [checkoutOrderId, setCheckoutOrderId] = useState<string | null>(null);
  const [shiftDrawerOpen, setShiftDrawerOpen] = useState(false);
  const [reservationDrawerOpen, setReservationDrawerOpen] = useState(false);
  const [endOfDayModalOpen, setEndOfDayModalOpen] = useState(false);
  const [openingDisplay, setOpeningDisplay] = useState(false);
  const [qrDrawerOpen, setQrDrawerOpen] = useState(false);
  const [offlineDrawerOpen, setOfflineDrawerOpen] = useState(false);
  const [overrideRequest, setOverrideRequest] = useState<OverridePromptRequest | null>(null);
  const [printMeta, setPrintMeta] = useState<PrintBillMeta | null>(null);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);

  // Live Alerts, Offline & Mutation Flags
  const [serviceRequests, setServiceRequests] = useState<QrServiceRequestAlert[]>([]);
  const [syncMode, setSyncMode] = useState<"online" | "offline">("online");
  const [offlineQueue, setOfflineQueue] = useState<OfflineQueuedOrder[]>([]);
  const [syncingQueue, setSyncingQueue] = useState(false);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [recalculatingPricing, setRecalculatingPricing] = useState(false);
  const [firingItemId, setFiringItemId] = useState<string | null>(null);
  const [voidingItemId, setVoidingItemId] = useState<string | null>(null);
  const [timerBusyItemId, setTimerBusyItemId] = useState<string | null>(null);
  const [toggling86Id, setToggling86Id] = useState<string | null>(null);
  const [liveNowMs, setLiveNowMs] = useState<number>(() => Date.now());

  // Toast
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((type: ToastMessage["type"], text: string) => {
    setToast({ type, text });
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setOfflineQueue(readOfflineQueue()), 0);
    return () => window.clearTimeout(timer);
  }, []);

  const effectiveBranchId = authUser?.branchId ?? selectedBranchId ?? branches[0]?.id ?? "";

  const activeDraft = drafts.find((d) => d.id === activeDraftId) ?? drafts[0];
  const activeTable = tables.find((t) => t.id === activeDraft?.tableId) ?? null;
  const activeCustomer =
    customerList.find((c) => c.id === activeDraft?.customerId) ?? WALKIN_CUSTOMER;

  const variantMap = useMemo(() => {
    const map = new Map<string, PosVariant & { product: PosProduct }>();
    for (const product of products) {
      for (const variant of product.variants ?? []) {
        map.set(variant.id, { ...variant, price: toNumber(variant.price, 0), product });
      }
    }
    return map;
  }, [products]);

  const draftLines = useMemo<ResolvedDraftLine[]>(() => {
    if (!activeDraft) return [];
    return Object.values(activeDraft.lines)
      .map((line) => ({ ...line, variant: variantMap.get(line.variantId) }))
      .filter((l): l is ResolvedDraftLine => Boolean(l.variant));
  }, [activeDraft, variantMap]);

  const tableOrders = useMemo(() => {
    if (!activeDraft?.tableId || activeDraft.mode !== "DINE_IN") return [];
    return orders.filter((o) => orderHasTable(o, activeDraft.tableId!) && isActiveUnpaidOrder(o));
  }, [activeDraft, orders]);

  const activeOrder = useMemo(() => {
    if (activeDraft?.linkedOrderId) {
      const linked = orders.find(
        (o) => o.id === activeDraft.linkedOrderId && isActiveUnpaidOrder(o),
      );
      if (linked) return linked;
    }
    if (activeDraft?.mode === "DINE_IN" && tableOrders.length > 0) {
      return tableOrders.find((o) => !o.splitParentOrderId) ?? tableOrders[0] ?? null;
    }
    return null;
  }, [activeDraft, orders, tableOrders]);

  const pendingQrOrders = useMemo(() => orders.filter(isUnapprovedQrOrder), [orders]);
  const checkoutOrder = orders.find((o) => o.id === checkoutOrderId) ?? null;
  const printOrder = printMeta ? orders.find((o) => o.id === printMeta.orderId) ?? null : null;

  const canManage86 = useMemo(() => {
    if (!authUser) return false;
    if (authUser.permissions?.includes("menu.86")) return true;
    return authUser.role === "ADMIN" || authUser.role === "MANAGER" || authUser.role === "CHEF";
  }, [authUser]);

  const canViewEndOfDay = useMemo(() => {
    if (!authUser) return false;
    if (
      authUser.permissions?.includes("report.read") ||
      authUser.permissions?.includes("shift.manage")
    ) {
      return true;
    }
    return (
      authUser.role === "ADMIN" || authUser.role === "MANAGER" || authUser.role === "CASHIER"
    );
  }, [authUser]);

  const activeReservationCount = useMemo(
    () =>
      reservations.filter((r) => r.status === "PENDING" || r.status === "CONFIRMED").length,
    [reservations],
  );

  const reservationAlertCount = useMemo(
    () =>
      reservations.filter(
        (r) =>
          (r.status === "PENDING" || r.status === "CONFIRMED") &&
          (r.isAlerting || r.isOverdue),
      ).length,
    [reservations],
  );

  const markDisplayPaidCooldown = useCallback(() => {
    displayPaidCooldownUntilRef.current = Date.now() + 9000;
    lastDisplaySigRef.current = "PAID_SERVER";
  }, []);

  const hasRunningTimedItem = useMemo(
    () =>
      orders.some(
        (ord) =>
          isActiveUnpaidOrder(ord) &&
          (ord.items ?? []).some(
            (item) =>
              item.status !== "CANCELLED" &&
              Boolean(item.isTimedService || item.variant?.product?.productType === "TIMED_SERVICE") &&
              Boolean(item.startedAt) &&
              !item.endedAt &&
              !item.pausedAt,
          ),
      ),
    [orders],
  );

  useEffect(() => {
    if (!hasRunningTimedItem) return;
    const id = window.setInterval(() => {
      setLiveNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [hasRunningTimedItem]);

  useEffect(() => {
    if (authRequired || serviceRequests.length === 0) return;
    const id = window.setInterval(() => {
      playPaymentChime();
    }, 4000);
    return () => window.clearInterval(id);
  }, [authRequired, serviceRequests.length]);

  // Unified browser-safe pricing preview (exact VND parity with server calculateOrderTotalsInTx!)
  const pricingPreview = useMemo(
    () =>
      buildOrderPricingPreview({
        existingOrder: activeOrder,
        draftLines,
        draft: activeDraft,
        branchId: effectiveBranchId,
        taxRules,
        fallbackTaxRate,
        settings,
        activePromotions,
        customerGroup: activeCustomer.group,
        variantLookup: variantMap,
        nowMs: liveNowMs,
      }),
    [
      activeCustomer.group,
      activeDraft,
      activeOrder,
      activePromotions,
      draftLines,
      effectiveBranchId,
      fallbackTaxRate,
      liveNowMs,
      settings,
      taxRules,
      variantMap,
    ],
  );

  const checkoutPricingPreview = useMemo(
    () =>
      buildOrderPricingPreview({
        existingOrder: checkoutOrder,
        draftLines: [],
        draft: activeDraft,
        branchId: effectiveBranchId,
        taxRules,
        fallbackTaxRate,
        settings,
        activePromotions,
        customerGroup: activeCustomer.group,
        variantLookup: variantMap,
        nowMs: liveNowMs,
      }),
    [
      activeCustomer.group,
      activeDraft,
      activePromotions,
      checkoutOrder,
      effectiveBranchId,
      fallbackTaxRate,
      liveNowMs,
      settings,
      taxRules,
      variantMap,
    ],
  );

  // Pure async fetcher (never calls setState synchronously before await -> React 19 lint compliant)
  const fetchPosSnapshot = useCallback(
    async (branchOverride?: string): Promise<PosSnapshot> => {
      const [meRes, bRes] = await Promise.all([
        fetch("/api/auth/me", { credentials: "include" }),
        fetch("/api/branches", { credentials: "include" }).catch(() => null),
      ]);

      let currentUser: PosAuthUser | null = null;
      if (meRes.ok) {
        const meJson = (await meRes.json().catch(() => ({}))) as { user?: PosAuthUser | null };
        currentUser = meJson.user ?? null;
      }

      let branchList: PosBranch[] = [];
      if (bRes && bRes.ok) {
        const bJson = (await bRes.json().catch(() => ({}))) as { branches?: PosBranch[] };
        branchList = Array.isArray(bJson.branches) ? bJson.branches : [];
      }

      const resolvedBranch =
        branchOverride ||
        currentUser?.branchId ||
        selectedBranchId ||
        branchList[0]?.id ||
        "";
      const bq = resolvedBranch ? `?branchId=${encodeURIComponent(resolvedBranch)}` : "";
      const todayKey = getVnDateKey();
      const resvQuery = resolvedBranch
        ? `?date=${encodeURIComponent(todayKey)}&branchId=${encodeURIComponent(resolvedBranch)}`
        : `?date=${encodeURIComponent(todayKey)}`;

      const [ctxRes, tRes, mRes, oRes, cRes, shiftRes, qnRes, rsvRes] = await Promise.all([
        fetch(`/api/pos/session-context${bq}`, { credentials: "include" }).catch(() => null),
        fetch(`/api/tables${bq}`, { credentials: "include" }),
        fetch(`/api/menu${bq}`, { credentials: "include" }),
        fetch(`/api/orders${bq}`, { credentials: "include" }),
        fetch(`/api/admin/customers${bq}`, { credentials: "include" }).catch(() => null),
        fetch(`/api/pos/shifts${bq}`, { credentials: "include" }).catch(() => null),
        fetch(`/api/admin/quick-notes${bq}`, { credentials: "include" }).catch(() => null),
        fetch(`/api/pos/reservations${resvQuery}`, { credentials: "include" }).catch(() => null),
      ]);

      let nextProducts: PosProduct[] | null = null;
      if (mRes.ok) {
        const mData = (await mRes.json().catch(() => ({}))) as { products?: PosProduct[] };
        nextProducts = Array.isArray(mData.products) ? mData.products : [];
      }

      const requiresAuth = !currentUser || tRes.status === 401 || oRes.status === 401;
      if (requiresAuth) {
        return {
          currentUser,
          branchList,
          resolvedBranch,
          products: nextProducts,
          requiresAuth: true,
          sessionContext: null,
          fallbackShift: null,
          tables: [],
          orders: [],
          customers: [WALKIN_CUSTOMER],
          quickNotes: [],
          reservations: [],
        };
      }

      let sessionContext: PosSessionContext | null = null;
      if (ctxRes && ctxRes.ok) {
        const ctxJson = (await ctxRes.json().catch(() => ({}))) as {
          data?: PosSessionContext;
        };
        sessionContext = ctxJson.data ?? null;
      }

      let fallbackShift: PosShift | null = null;
      if (!sessionContext && shiftRes && shiftRes.ok) {
        const sJson = (await shiftRes.json().catch(() => ({}))) as {
          activeShift?: PosShift | null;
        };
        fallbackShift = sJson.activeShift ?? null;
      }

      let nextTables: PosTable[] | null = null;
      if (tRes.ok) {
        const tData = (await tRes.json().catch(() => ({}))) as { tables?: PosTable[] };
        nextTables = Array.isArray(tData.tables) ? tData.tables : [];
      }

      let nextOrders: PosOrder[] | null = null;
      if (oRes.ok) {
        const oData = (await oRes.json().catch(() => ({}))) as { orders?: PosOrder[] };
        nextOrders = Array.isArray(oData.orders) ? oData.orders : [];
      }

      let nextCustomers: PosCustomer[] = [WALKIN_CUSTOMER];
      if (cRes && cRes.ok) {
        const cData = (await cRes.json().catch(() => ({}))) as {
          rows?: PosCustomer[];
          customers?: PosCustomer[];
        };
        const rawRows = Array.isArray(cData.rows)
          ? cData.rows
          : Array.isArray(cData.customers)
            ? cData.customers
            : [];
        const normalized: PosCustomer[] = rawRows.map((c) => ({
          id: c.id,
          name: c.name,
          phone: c.phone || "",
          group: c.group || "Thường",
          points: Math.round(toNumber(c.points, 0)),
          debt: toNumber(c.debt, 0),
        }));
        nextCustomers = [
          WALKIN_CUSTOMER,
          ...normalized.filter((c) => c.id !== WALKIN_CUSTOMER.id),
        ];
      }

      let nextQuickNotes: QuickNoteItem[] | null = null;
      if (qnRes && qnRes.ok) {
        const qnData = (await qnRes.json().catch(() => ({}))) as { quickNotes?: QuickNoteItem[] };
        nextQuickNotes = Array.isArray(qnData.quickNotes) ? qnData.quickNotes : [];
      }

      let nextReservations: PosReservation[] | null = null;
      if (rsvRes && rsvRes.ok) {
        const rsvData = (await rsvRes.json().catch(() => ({}))) as {
          reservations?: PosReservation[];
        };
        nextReservations = Array.isArray(rsvData.reservations) ? rsvData.reservations : [];
      }

      return {
        currentUser,
        branchList,
        resolvedBranch,
        products: nextProducts,
        requiresAuth: false,
        sessionContext,
        fallbackShift,
        tables: nextTables,
        orders: nextOrders,
        customers: nextCustomers,
        quickNotes: nextQuickNotes,
        reservations: nextReservations,
      };
    },
    [selectedBranchId],
  );

  const applyPosSnapshot = useCallback((snap: PosSnapshot) => {
    setAuthUser(snap.currentUser);
    setBranches(snap.branchList);
    if (snap.resolvedBranch) {
      setSelectedBranchId((prev) => prev || snap.resolvedBranch);
    }
    if (snap.products !== null) setProducts(snap.products);
    setAuthRequired(snap.requiresAuth);

    if (snap.requiresAuth) {
      setTables([]);
      setOrders([]);
      setActiveShift(null);
      setQuickNotes([]);
      setReservations([]);
      return;
    }

    if (snap.sessionContext) {
      const ctx = snap.sessionContext;
      setBranchName(ctx.branch.name || "POSmangement");
      setFallbackTaxRate(toNumber(ctx.branch.taxRate, 0.08));
      setSettings(ctx.settings ?? DEFAULT_SESSION_SETTINGS);
      setTaxRules(ctx.taxRules ?? {});
      setActivePromotions(Array.isArray(ctx.activePromotions) ? ctx.activePromotions : []);
      setVoidReasons(Array.isArray(ctx.voidReasons) ? ctx.voidReasons : []);
      setActiveShift(ctx.activeShift ?? null);
    } else {
      const matched =
        snap.branchList.find((b) => b.id === snap.resolvedBranch) ?? snap.branchList[0];
      if (matched) {
        setBranchName(matched.name);
        setFallbackTaxRate(toNumber(matched.taxRate, 0.08));
        setSettings((prev) => ({
          ...prev,
          serviceChargeRate: toNumber(matched.serviceChargeRate, 0),
        }));
      }
      setActiveShift(snap.fallbackShift);
    }

    if (snap.tables !== null) setTables(snap.tables);
    if (snap.orders !== null) setOrders(snap.orders);
    if (snap.customers !== null) setCustomerList(snap.customers);
    if (snap.quickNotes !== null) setQuickNotes(snap.quickNotes);
    if (snap.reservations !== null) setReservations(snap.reservations);
  }, []);

  const loadData = useCallback(
    async (branchOverride?: string) => {
      setLoadingData(true);
      try {
        const snap = await fetchPosSnapshot(branchOverride);
        applyPosSnapshot(snap);
      } catch {
        setSyncMode("offline");
        showToast("error", "Mất kết nối máy chủ. Đã chuyển sang chế độ Offline.");
      } finally {
        setLoadingData(false);
      }
    },
    [applyPosSnapshot, fetchPosSnapshot, showToast],
  );

  // Initial client data load (pure async inside effect, zero synchronous setState)
  useEffect(() => {
    let alive = true;
    async function init() {
      try {
        const snap = await fetchPosSnapshot();
        if (!alive) return;
        applyPosSnapshot(snap);
      } catch {
        if (!alive) return;
        setSyncMode("offline");
        showToast("error", "Mất kết nối máy chủ. Đã chuyển sang chế độ Offline.");
      } finally {
        if (alive) setLoadingData(false);
      }
    }
    void init();
    return () => {
      alive = false;
    };
  }, [applyPosSnapshot, fetchPosSnapshot, showToast]);

  // bfcache restore & browser online resync
  useEffect(() => {
    return subscribeBfcacheResync(() => {
      setSyncMode("online");
      void loadData();
    });
  }, [loadData]);

  // Fetch single full order when a partial socket stub arrives
  const fetchSingleOrder = useCallback(async (orderId: string) => {
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
        credentials: "include",
      });
      if (!res.ok) return;
      const data = (await res.json().catch(() => ({}))) as { order?: PosOrder };
      if (data.order && Array.isArray(data.order.items)) {
        const full = data.order;
        setOrders((prev) => [full, ...prev.filter((o) => o.id !== full.id)].slice(0, 150));
      }
    } catch {
      // Best effort
    }
  }, []);

  // React 19 useEffectEvent Socket.IO handlers (zero stale closures, clean stub guards!)
  const onOrderCreatedEvent = useEffectEvent((incoming: Partial<PosOrder> | null) => {
    if (!incoming?.id) return;
    if (!Array.isArray(incoming.items)) {
      void fetchSingleOrder(incoming.id);
      return;
    }
    const full = incoming as PosOrder;
    setOrders((prev) => [full, ...prev.filter((o) => o.id !== full.id)].slice(0, 150));
    if (full.tableId && isActiveUnpaidOrder(full)) {
      setTables((prev) =>
        prev.map((t) => (t.id === full.tableId ? { ...t, status: "OCCUPIED" } : t)),
      );
    }
  });

  const onOrderUpdatedEvent = useEffectEvent((incoming: Partial<PosOrder> | null) => {
    if (!incoming?.id) return;
    if (!Array.isArray(incoming.items)) {
      void fetchSingleOrder(incoming.id);
      return;
    }
    const full = incoming as PosOrder;
    setOrders((prev) => {
      const exists = prev.some((o) => o.id === full.id);
      const nextList = exists
        ? prev.map((o) => (o.id === full.id ? full : o))
        : [full, ...prev].slice(0, 150);

      if (!isActiveUnpaidOrder(full)) {
        const involvedTableIds = new Set<string>();
        if (full.tableId) involvedTableIds.add(full.tableId);
        for (const lt of full.linkedTables ?? []) {
          involvedTableIds.add(lt.id);
        }
        if (involvedTableIds.size > 0) {
          const toFree = new Set<string>();
          for (const tid of involvedTableIds) {
            const stillHasActive = nextList.some(
              (o) => orderHasTable(o, tid) && o.id !== full.id && isActiveUnpaidOrder(o),
            );
            if (!stillHasActive) toFree.add(tid);
          }
          if (toFree.size > 0) {
            setTables((tPrev) =>
              tPrev.map((t) => (toFree.has(t.id) ? { ...t, status: "AVAILABLE" } : t)),
            );
          }
        }
      }
      return nextList;
    });
  });

  const onTableUpdatedEvent = useEffectEvent(
    (payload: { id?: string; status?: "AVAILABLE" | "OCCUPIED"; qrVersion?: number } | null) => {
      if (!payload?.id) return;
      setTables((prev) =>
        prev.map((t) =>
          t.id === payload.id
            ? {
                ...t,
                ...(payload.status ? { status: payload.status } : {}),
                ...(payload.qrVersion !== undefined ? { qrVersion: payload.qrVersion } : {}),
              }
            : t,
        ),
      );
    },
  );

  const onMenuAvailabilityEvent = useEffectEvent(
    (payload: {
      targetType?: "VARIANT" | "MODIFIER_OPTION";
      targetId?: string;
      isAvailable?: boolean;
    } | null) => {
      if (!payload?.targetId || typeof payload.isAvailable !== "boolean") return;
      if (payload.targetType === "VARIANT") {
        setProducts((prev) =>
          prev.map((p) => ({
            ...p,
            variants: p.variants.map((v) =>
              v.id === payload.targetId ? { ...v, isAvailable: payload.isAvailable } : v,
            ),
          })),
        );
      } else if (payload.targetType === "MODIFIER_OPTION") {
        setProducts((prev) =>
          prev.map((p) => ({
            ...p,
            modifierGroups: p.modifierGroups?.map((g) => ({
              ...g,
              options: g.options.map((opt) =>
                opt.id === payload.targetId ? { ...opt, isAvailable: payload.isAvailable } : opt,
              ),
            })),
          })),
        );
      }
    },
  );

  const onQrPendingEvent = useEffectEvent((incoming: Partial<PosOrder> | null) => {
    if (incoming?.id) {
      if (Array.isArray(incoming.items)) onOrderCreatedEvent(incoming);
      else void fetchSingleOrder(incoming.id);
    }
    playPaymentChime();
    showToast("info", "Có đơn đặt món QR mới chờ nhân viên duyệt!");
  });

  const onServiceRequestEvent = useEffectEvent(
    (
      payload: Parameters<typeof normalizeIncomingServiceRequest>[0],
      defaultSource: "QR" | "WAITER",
    ) => {
      const alert = normalizeIncomingServiceRequest(payload, defaultSource);
      if (!alert) return;
      setServiceRequests((prev) => upsertServiceRequestAlerts(prev, alert));
      playPaymentChime();
      showToast(
        "info",
        `${alert.tableName}: ${alert.type === "CALL_WAITER" ? "Yêu cầu phục vụ" : "Yêu cầu tính tiền"}!`,
      );
    },
  );

  const onItemTimerUpdatedEvent = useEffectEvent(
    (payload: { orderId?: string; item?: PosOrderItem | null; orderTotalAmount?: number; orderVersion?: number } | null) => {
      if (!payload?.orderId || !payload.item) return;
      setOrders((prev) =>
        prev.map((ord) => {
          if (ord.id !== payload.orderId) return ord;
          return {
            ...ord,
            ...(typeof payload.orderTotalAmount === "number"
              ? { totalAmount: payload.orderTotalAmount }
              : {}),
            ...(typeof payload.orderVersion === "number" ? { version: payload.orderVersion } : {}),
            items: (ord.items ?? []).map((it) =>
              it.id === payload.item!.id ? payload.item! : it,
            ),
          };
        }),
      );
      setLiveNowMs(Date.now());
    },
  );

  const onPaymentUpdatedEvent = useEffectEvent(
    (payload: { orderId?: string; status?: string } | null) => {
      if (!payload?.orderId) return;
      if (payload.status === "SUCCEEDED") {
        playPaymentChime();
        void fetchSingleOrder(payload.orderId);
      }
    },
  );

  const onReservationUpdatedEvent = useEffectEvent((incoming: PosReservation | null) => {
    if (!incoming?.id) return;
    if (getVnDateKey(incoming.reservedAt) !== getVnDateKey()) return;
    setReservations((prev) => {
      const next = [incoming, ...prev.filter((r) => r.id !== incoming.id)];
      return next.sort(
        (a, b) => new Date(a.reservedAt).getTime() - new Date(b.reservedAt).getTime(),
      );
    });
  });

  // Realtime Socket.IO subscription using locked Wave 3 contract
  useEffect(() => {
    if (authRequired || !authUser || syncMode === "offline") return;
    let alive = true;
    let activeSocket: Socket | null = null;

    const handleCreated = (p: Partial<PosOrder>) => onOrderCreatedEvent(p);
    const handleUpdated = (p: Partial<PosOrder>) => onOrderUpdatedEvent(p);
    const handleTable = (p: { id?: string; status?: "AVAILABLE" | "OCCUPIED"; qrVersion?: number }) =>
      onTableUpdatedEvent(p);
    const handleAvail = (p: {
      targetType?: "VARIANT" | "MODIFIER_OPTION";
      targetId?: string;
      isAvailable?: boolean;
    }) => onMenuAvailabilityEvent(p);
    const handleQrPending = (p: Partial<PosOrder>) => onQrPendingEvent(p);
    const handleQrService = (p: Parameters<typeof normalizeIncomingServiceRequest>[0]) =>
      onServiceRequestEvent(p, "QR");
    const handlePosService = (p: Parameters<typeof normalizeIncomingServiceRequest>[0]) =>
      onServiceRequestEvent(p, "WAITER");
    const handleItemTimerUpdated = (p: {
      orderId?: string;
      item?: PosOrderItem | null;
      orderTotalAmount?: number;
      orderVersion?: number;
    }) => onItemTimerUpdatedEvent(p);
    const handlePayment = (p: { orderId?: string; status?: string }) => onPaymentUpdatedEvent(p);
    const handleReservation = (p: PosReservation) => onReservationUpdatedEvent(p);

    async function connect() {
      try {
        const socket = effectiveBranchId
          ? await joinBranch(effectiveBranchId, "pos")
          : await getSocket();
        if (!alive) return;
        activeSocket = socket;
        socket.on("order:created", handleCreated);
        socket.on("order:updated", handleUpdated);
        socket.on("table:updated", handleTable);
        socket.on("menu:availability", handleAvail);
        socket.on("qr:order_pending", handleQrPending);
        socket.on("qr:service_request", handleQrService);
        socket.on("pos:service_request", handlePosService);
        socket.on("item:timer_updated", handleItemTimerUpdated);
        socket.on("payment:updated", handlePayment);
        socket.on("reservation:updated", handleReservation);
      } catch {
        // Best effort realtime
      }
    }

    void connect();
    return () => {
      alive = false;
      if (activeSocket) {
        activeSocket.off("order:created", handleCreated);
        activeSocket.off("order:updated", handleUpdated);
        activeSocket.off("table:updated", handleTable);
        activeSocket.off("menu:availability", handleAvail);
        activeSocket.off("qr:order_pending", handleQrPending);
        activeSocket.off("qr:service_request", handleQrService);
        activeSocket.off("pos:service_request", handlePosService);
        activeSocket.off("item:timer_updated", handleItemTimerUpdated);
        activeSocket.off("payment:updated", handlePayment);
        activeSocket.off("reservation:updated", handleReservation);
      }
    };
  }, [authRequired, authUser, effectiveBranchId, syncMode]);

  // Debounced Customer Facing Display cart sync (G3)
  useEffect(() => {
    if (authRequired || !authUser || syncMode === "offline" || !effectiveBranchId) return;
    if (checkoutOrderId) return; // Checkout modal manages PAYMENT/PAID display states

    const activeServerItems: DisplayItemPayload[] = (activeOrder?.items ?? [])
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
          note:
            [
              item.itemModifiers?.length
                ? item.itemModifiers.map((m) => m.nameSnapshot).join(", ")
                : "",
              item.note ?? "",
            ]
              .filter(Boolean)
              .join(" | ") || null,
        };
      });

    const unsentDisplayItems: DisplayItemPayload[] = draftLines.map((line) => {
      const qty = Math.max(0, Number(toNumber(line.quantity, 0).toFixed(3)));
      const baseP =
        line.customUnitPrice !== undefined && Number.isFinite(line.customUnitPrice)
          ? Math.max(0, line.customUnitPrice)
          : Math.max(0, toNumber(line.variant.price, 0));
      const uPrice = baseP + Math.max(0, toNumber(line.modifierExtraPrice, 0));
      return {
        name: line.variant.product.name,
        variantName: line.variant.name ?? null,
        quantity: qty > 0 ? qty : 1,
        unit: line.variant.product.unit ?? "Phần",
        unitPrice: uPrice,
        lineTotal: Math.round(qty * uPrice),
        note:
          [
            line.modifierNames.length > 0 ? line.modifierNames.join(", ") : "",
            line.note.trim(),
          ]
            .filter(Boolean)
            .join(" | ") || null,
      };
    });

    const combinedItems = [...activeServerItems, ...unsentDisplayItems];

    // Respect PAID celebration cooldown when cart just cleared after checkout
    if (combinedItems.length === 0 && Date.now() < displayPaidCooldownUntilRef.current) {
      return;
    }

    const pointsDiscount = Math.max(0, toNumber(activeOrder?.pointsDiscount, 0));
    const displayPayload: DisplayStateClientPayload =
      combinedItems.length > 0
        ? {
            mode: "CART",
            branchName,
            tableName: activeOrder
              ? getOrderLocationLabel(activeOrder, activeDraft?.mode)
              : activeDraft?.mode === "DINE_IN"
                ? activeTable?.name ?? null
                : activeDraft?.mode === "TAKE_AWAY"
                  ? "Mang đi"
                  : "Giao hàng",
            orderCode: activeOrder ? `#${activeOrder.id.slice(0, 8).toUpperCase()}` : null,
            customerName:
              activeCustomer.id !== WALKIN_CUSTOMER.id ? activeCustomer.name : null,
            items: combinedItems,
            subtotal: pricingPreview.pricing.subtotal,
            discount: pricingPreview.pricing.totalDiscount,
            pointsDiscount,
            serviceCharge: pricingPreview.pricing.serviceChargeAmount,
            tax: pricingPreview.pricing.taxTotal,
            totalAmount: Math.max(0, pricingPreview.pricing.grandTotal - pointsDiscount),
          }
        : {
            mode: "IDLE",
            branchName,
            tableName: null,
            orderCode: null,
            customerName: null,
            items: [],
            subtotal: 0,
            discount: 0,
            pointsDiscount: 0,
            serviceCharge: 0,
            tax: 0,
            totalAmount: 0,
          };

    const sig = JSON.stringify(displayPayload);
    if (sig === lastDisplaySigRef.current) return;

    const timer = window.setTimeout(() => {
      lastDisplaySigRef.current = sig;
      const endpoint = `/api/pos/display/state?branchId=${encodeURIComponent(effectiveBranchId)}`;
      void fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          ...displayPayload,
          updatedAt: new Date().toISOString(),
        }),
      }).catch(() => undefined);
    }, 350);

    return () => window.clearTimeout(timer);
  }, [
    activeCustomer.id,
    activeCustomer.name,
    activeDraft?.mode,
    activeOrder,
    activeTable?.name,
    authRequired,
    authUser,
    branchName,
    checkoutOrderId,
    draftLines,
    effectiveBranchId,
    pricingPreview.pricing.grandTotal,
    pricingPreview.pricing.serviceChargeAmount,
    pricingPreview.pricing.subtotal,
    pricingPreview.pricing.taxTotal,
    pricingPreview.pricing.totalDiscount,
    syncMode,
  ]);

  // Draft Mutations
  function updateDraft(next: Partial<DraftSale>) {
    if (!activeDraft) return;
    setDrafts((cur) => cur.map((d) => (d.id === activeDraft.id ? { ...d, ...next } : d)));
  }

  function updateLine(lineKey: string, next: Partial<DraftLine>) {
    if (!activeDraft) return;
    setDrafts((cur) =>
      cur.map((d) => {
        if (d.id !== activeDraft.id || !d.lines[lineKey]) return d;
        return { ...d, lines: { ...d.lines, [lineKey]: { ...d.lines[lineKey], ...next } } };
      }),
    );
  }

  function removeLine(lineKey: string) {
    if (!activeDraft) return;
    setDrafts((cur) =>
      cur.map((d) => {
        if (d.id !== activeDraft.id) return d;
        const copy = { ...d.lines };
        delete copy[lineKey];
        return { ...d, lines: copy };
      }),
    );
    if (selectedLineKey === lineKey) setSelectedLineKey(null);
  }

  function addDraft() {
    const idx = ++draftCounterRef.current;
    const next = createInitialDraft(`draft-${idx}`, idx);
    setDrafts((cur) => [...cur, next]);
    setActiveDraftId(next.id);
    setSelectedLineKey(null);
  }

  function closeDraft(id: string) {
    setDrafts((cur) => {
      if (cur.length <= 1) return cur;
      const remaining = cur.filter((d) => d.id !== id);
      if (activeDraftId === id) {
        setActiveDraftId(remaining[0]?.id ?? "");
        setSelectedLineKey(null);
      }
      return remaining;
    });
  }

  // Table & Mode switching (CLEARS draft discount/surcharge/promo/customer/note to fix draft leak bug!)
  function handleSelectTable(tableId: string, autoOpenMenu = true) {
    const targetOrder =
      orders.find((o) => orderHasTable(o, tableId) && !o.splitParentOrderId && isActiveUnpaidOrder(o)) ??
      orders.find((o) => orderHasTable(o, tableId) && isActiveUnpaidOrder(o)) ??
      null;

    updateDraft({
      mode: "DINE_IN",
      tableId,
      ...extractDraftPricingPatchFromOrder(targetOrder),
    });
    setSelectedLineKey(null);
    if (autoOpenMenu && mobilePanel === "TABLES") setMobilePanel("MENU");
  }

  async function handleOpenCustomerDisplay() {
    setOpeningDisplay(true);
    try {
      const url = effectiveBranchId
        ? `/api/pos/display/token?branchId=${encodeURIComponent(effectiveBranchId)}`
        : "/api/pos/display/token";
      const res = await fetch(url, { credentials: "include" });
      const body = (await res.json().catch(() => ({}))) as {
        displayUrl?: string;
        token?: string;
        error?: string;
      };
      if (!res.ok || !body.displayUrl) {
        showToast("error", extractApiError(body, "Không thể lấy mã ghép nối màn hình khách."));
        return;
      }
      const win = window.open(body.displayUrl, "_blank", "noopener,noreferrer");
      if (!win) {
        showToast(
          "info",
          `Trình duyệt chặn popup. Hãy mở trực tiếp: ${body.displayUrl}`,
        );
      } else {
        showToast("success", "Đã mở Màn hình hiển thị khách hàng ở tab mới!");
      }
    } catch {
      showToast("error", "Không thể kết nối máy chủ để mở màn hình khách.");
    } finally {
      setOpeningDisplay(false);
    }
  }

  function handleSelectMode(mode: SaleMode) {
    updateDraft({
      mode,
      tableId: mode === "DINE_IN" ? activeDraft?.tableId ?? null : null,
      ...extractDraftPricingPatchFromOrder(null),
    });
    setSelectedLineKey(null);
  }

  function handleSelectOrderOnTable(orderId: string) {
    const target = orders.find((o) => o.id === orderId) ?? null;
    updateDraft(extractDraftPricingPatchFromOrder(target));
    setSelectedLineKey(null);
  }

  function addLineToCart(params: {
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
    forceNewLine?: boolean;
  }) {
    if (!activeDraft) return;
    const lineKey = makeLineKey(params.variantId, params.modifierOptionIds, {
      note: params.note,
      course: params.course,
      holdState: params.holdState,
      seatLabel: params.seatLabel,
      customUnitPrice: params.customUnitPrice,
      uniqueSuffix: params.forceNewLine ? Date.now().toString(36) : undefined,
    });
    setSelectedLineKey(lineKey);
    setDrafts((cur) =>
      cur.map((d) => {
        if (d.id !== activeDraft.id) return d;
        const existing = d.lines[lineKey];
        const nextQty = existing
          ? Number((existing.quantity + params.quantity).toFixed(3))
          : Number(params.quantity.toFixed(3));
        return {
          ...d,
          lines: {
            ...d.lines,
            [lineKey]: existing
              ? { ...existing, quantity: nextQty }
              : {
                  lineKey,
                  variantId: params.variantId,
                  quantity: nextQty,
                  ...(params.customUnitPrice !== undefined
                    ? { customUnitPrice: params.customUnitPrice }
                    : {}),
                  note: params.note,
                  discount: 0,
                  course: params.course,
                  holdState: params.holdState,
                  seatLabel: params.seatLabel,
                  modifierOptionIds: params.modifierOptionIds,
                  modifierNames: params.modifierNames,
                  modifierExtraPrice: params.modifierExtraPrice,
                },
          },
        };
      }),
    );
  }

  function handleProductClick(product: PosProduct) {
    const availableVariants = (product.variants ?? []).filter((v) => v.isAvailable !== false);
    if (availableVariants.length === 0) {
      showToast("error", `Món "${product.name}" hiện đã hết hàng.`);
      return;
    }
    const hasChoices =
      (product.variants?.length ?? 0) > 1 ||
      (product.modifierGroups?.length ?? 0) > 0 ||
      Boolean(product.allowDecimalQty) ||
      Boolean(product.isOpenPrice);
    if (hasChoices) {
      setCustomizingProduct(product);
      return;
    }
    addLineToCart({
      variantId: availableVariants[0]!.id,
      quantity: 1,
      note: "",
      course: 1,
      holdState: "NONE",
      seatLabel: "",
      modifierOptionIds: [],
      modifierNames: [],
      modifierExtraPrice: 0,
    });
  }

  function handleSkuEnterAdd(rawQuery: string) {
    const q = rawQuery.trim().toLowerCase();
    if (!q) return;

    for (const product of products) {
      const exactVariant = (product.variants ?? []).find((v) => v.sku.toLowerCase() === q);
      if (exactVariant) {
        if (exactVariant.isAvailable === false) {
          showToast("error", `Mã SKU "${exactVariant.sku}" (${product.name}) hiện đã hết hàng.`);
          return;
        }
        const requiresModal =
          (product.modifierGroups ?? []).some((g) => g.minSelect > 0) ||
          Boolean(product.allowDecimalQty) ||
          Boolean(product.isOpenPrice);
        if (requiresModal) {
          setCustomizingProduct(product);
        } else {
          addLineToCart({
            variantId: exactVariant.id,
            quantity: 1,
            note: "",
            course: 1,
            holdState: "NONE",
            seatLabel: "",
            modifierOptionIds: [],
            modifierNames: [],
            modifierExtraPrice: 0,
          });
          setSearchQuery("");
          showToast("success", `Đã thêm nhanh ${product.name} (${exactVariant.sku}).`);
        }
        return;
      }
    }
    showToast("info", `Không tìm thấy mã SKU/barcode khớp chính xác "${rawQuery}".`);
  }

  function handleRepeatLine(line: ResolvedDraftLine) {
    addLineToCart({
      variantId: line.variantId,
      quantity: line.variant.product.allowDecimalQty ? line.quantity : 1,
      customUnitPrice: line.customUnitPrice,
      note: line.note,
      course: line.course,
      holdState: line.holdState,
      seatLabel: line.seatLabel,
      modifierOptionIds: line.modifierOptionIds,
      modifierNames: line.modifierNames,
      modifierExtraPrice: line.modifierExtraPrice,
      forceNewLine: true,
    });
  }

  function enqueueOfflineOrder(entry: OfflineQueuedOrder) {
    const nextQueue = [...readOfflineQueue(), entry];
    writeOfflineQueue(nextQueue);
    setOfflineQueue(nextQueue);
    updateDraft({ lines: {}, note: "", discountValue: 0, surcharge: 0, promoCode: "" });
    setSelectedLineKey(null);
    showToast("info", `Đã lưu đơn vào hàng đợi Offline (${nextQueue.length} đơn chờ đồng bộ).`);
  }

  // Single Atomic Batch sendToKitchen (ZERO sequential for loops!)
  async function sendToKitchen(overrideToken?: string): Promise<PosOrder | null> {
    if (!activeDraft || draftLines.length === 0) return null;
    if (!activeShift) {
      showToast("error", "Chưa mở ca làm việc. Vui lòng mở ca (F7) trước khi báo bếp.");
      setShiftDrawerOpen(true);
      return null;
    }
    if (activeDraft.mode === "DINE_IN" && !activeDraft.tableId) {
      showToast("error", "Vui lòng chọn Phòng/Bàn hoặc chuyển sang Mang đi / Giao hàng.");
      return null;
    }

    const realCustomerId =
      activeDraft.customerId && activeDraft.customerId !== WALKIN_CUSTOMER.id
        ? activeDraft.customerId
        : null;
    const orderDiscount = buildDraftDiscountInput(activeDraft);
    const surcharge = Math.max(0, Math.round(toNumber(activeDraft.surcharge, 0)));
    const promoCode = activeDraft.promoCode.trim() || null;
    const idempotencyKey = createClientUuid();

    const serializedItems = draftLines.map((line) => ({
      variantId: line.variantId,
      quantity: Number(line.quantity.toFixed(3)),
      ...(line.customUnitPrice !== undefined && Number.isFinite(line.customUnitPrice)
        ? { unitPrice: Math.max(0, Math.round(line.customUnitPrice)) }
        : {}),
      discount:
        line.discount > 0
          ? ({ type: "AMOUNT" as const, value: Math.round(line.discount * line.quantity) })
          : ({ type: "NONE" as const }),
      note: line.note.trim() || undefined,
      course: line.course,
      holdState: line.holdState,
      seatLabel: line.seatLabel.trim() || undefined,
      modifiers:
        line.modifierOptionIds.length > 0
          ? line.modifierOptionIds.map((id) => ({ modifierOptionId: id, qty: 1 }))
          : undefined,
    }));

    const offlineEntry: OfflineQueuedOrder = {
      queuedId: `offline-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      idempotencyKey,
      queuedAt: new Date().toISOString(),
      label:
        activeTable?.name ?? (activeDraft.mode === "TAKE_AWAY" ? "Mang đi" : "Giao hàng"),
      targetOrderId: activeOrder?.id ?? null,
      expectedVersion: activeOrder?.version,
      payload: {
        branchId: effectiveBranchId || null,
        tableId: activeDraft.mode === "DINE_IN" ? activeDraft.tableId : null,
        channel: activeDraft.mode,
        customerId: realCustomerId,
        guestCount: Math.max(1, Math.round(toNumber(activeDraft.guestCount, 1))),
        note: activeDraft.note.trim() || undefined,
        promoCode,
        orderDiscount,
        surcharge,
        items: serializedItems,
      },
    };

    if (syncMode === "offline") {
      enqueueOfflineOrder(offlineEntry);
      return null;
    }

    setSubmittingOrder(true);
    try {
      if (activeOrder) {
        const res = await fetch(
          `/api/pos/orders/${encodeURIComponent(activeOrder.id)}/items`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": idempotencyKey,
            },
            credentials: "include",
            body: JSON.stringify({
              items: serializedItems,
              ...(activeOrder.version !== undefined
                ? { expectedVersion: activeOrder.version }
                : {}),
              ...(overrideToken ? { overrideToken } : {}),
            }),
          },
        );

        if (res.status >= 500) {
          setSyncMode("offline");
          enqueueOfflineOrder({ ...offlineEntry, lastError: `Lỗi máy chủ (${res.status})` });
          return null;
        }

        const body = (await res.json().catch(() => ({}))) as {
          data?: { order?: PosOrder };
          order?: PosOrder;
          error?: unknown;
          code?: string;
        };

        if (!res.ok) {
          if (res.status === 401) {
            setAuthRequired(true);
            showToast("error", "Phiên đăng nhập đã hết hạn.");
            return null;
          }
          if (res.status === 403 && extractApiCode(body) === "OVERRIDE_REQUIRED") {
            setOverrideRequest({
              action: "DISCOUNT_OVERRIDE",
              resourceType: "Order",
              resourceId: activeOrder.id,
              title: "Phê duyệt giảm giá theo món",
              description: "Cần Quản lý phê duyệt để áp dụng giảm giá trên dòng món.",
              defaultReason: "Giảm giá dòng món tại POS",
              branchId: effectiveBranchId,
              onApproved: async (token) => {
                await sendToKitchen(token);
              },
            });
            return null;
          }
          if (res.status === 409 && extractApiCode(body) === "ORDER_VERSION_CONFLICT") {
            void loadData();
          }
          showToast("error", extractApiError(body, "Không thể thêm món vào đơn hiện tại."));
          return null;
        }

        const updatedOrder = body.data?.order ?? body.order ?? null;
        if (updatedOrder) {
          setOrders((prev) => [updatedOrder, ...prev.filter((o) => o.id !== updatedOrder.id)]);
        } else {
          await loadData();
        }
        updateDraft({ lines: {} });
        setSelectedLineKey(null);
        showToast(
          "success",
          `Đã gửi bếp ${draftLines.length} dòng món vào đơn #${activeOrder.id.slice(0, 8).toUpperCase()}!`,
        );
        return updatedOrder ?? activeOrder;
      }

      const createEndpoint = authUser?.branchId ? "/api/pos/orders" : "/api/orders";
      const res = await fetch(createEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        credentials: "include",
        body: JSON.stringify({
          ...(!authUser?.branchId && effectiveBranchId ? { branchId: effectiveBranchId } : {}),
          tableId: activeDraft.mode === "DINE_IN" ? activeDraft.tableId : null,
          channel: activeDraft.mode,
          customerId: realCustomerId,
          guestCount: Math.max(1, Math.round(toNumber(activeDraft.guestCount, 1))),
          note: activeDraft.note.trim() || undefined,
          promoCode,
          orderDiscount,
          surcharge,
          ...(overrideToken ? { overrideToken } : {}),
          items: serializedItems,
        }),
      });

      if (res.status >= 500) {
        setSyncMode("offline");
        enqueueOfflineOrder({ ...offlineEntry, lastError: `Lỗi máy chủ (${res.status})` });
        return null;
      }

      const body = (await res.json().catch(() => ({}))) as {
        data?: { order?: PosOrder };
        order?: PosOrder;
        error?: unknown;
        code?: string;
      };

      if (!res.ok) {
        if (res.status === 401) {
          setAuthRequired(true);
          showToast("error", "Phiên đăng nhập đã hết hạn.");
          return null;
        }
        if (res.status === 403 && extractApiCode(body) === "OVERRIDE_REQUIRED") {
          setOverrideRequest({
            action: "DISCOUNT_OVERRIDE",
            resourceType: "Order",
            resourceId: activeDraft.tableId ?? effectiveBranchId,
            title: "Phê duyệt giảm giá đơn mới",
            description: "Áp dụng chiết khấu thủ công yêu cầu Quản lý phê duyệt.",
            defaultReason: "Giảm giá hóa đơn mới tại POS",
            branchId: effectiveBranchId,
            onApproved: async (token) => {
              await sendToKitchen(token);
            },
          });
          return null;
        }
        showToast("error", extractApiError(body, "Gửi đơn xuống bếp thất bại."));
        return null;
      }

      const created = body.data?.order ?? body.order ?? null;
      if (!created) {
        showToast("error", "Không nhận được dữ liệu đơn hàng từ máy chủ.");
        return null;
      }

      setOrders((prev) => [created, ...prev.filter((o) => o.id !== created.id)]);
      if (created.tableId) {
        setTables((prev) =>
          prev.map((t) => (t.id === created.tableId ? { ...t, status: "OCCUPIED" } : t)),
        );
      }
      updateDraft({ lines: {}, linkedOrderId: created.id });
      setSelectedLineKey(null);
      showToast("success", `Đã báo bếp đơn #${created.id.slice(0, 8).toUpperCase()}!`);
      return created;
    } catch {
      setSyncMode("offline");
      enqueueOfflineOrder({ ...offlineEntry, lastError: "Mất kết nối mạng" });
      return null;
    } finally {
      setSubmittingOrder(false);
    }
  }

  async function handleApplyPricingToOrder(
    overrides?: { promoCode?: string | null; clearPromo?: boolean },
    overrideToken?: string,
  ) {
    if (!activeOrder || !activeDraft) return;
    setRecalculatingPricing(true);
    try {
      const orderDiscount = buildDraftDiscountInput(activeDraft);
      const surcharge = Math.max(0, Math.round(toNumber(activeDraft.surcharge, 0)));
      const promoCode =
        overrides?.promoCode !== undefined
          ? overrides.promoCode
          : activeDraft.promoCode.trim() || null;

      const res = await fetch(
        `/api/pos/orders/${encodeURIComponent(activeOrder.id)}/pricing/recalculate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            orderDiscount,
            surcharge,
            ...(overrides?.clearPromo ? { clearPromo: true } : { promoCode }),
            ...(activeOrder.version !== undefined
              ? { expectedVersion: activeOrder.version }
              : {}),
            ...(overrideToken ? { overrideToken } : {}),
          }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as {
        data?: { order?: PosOrder };
        order?: PosOrder;
        error?: unknown;
        code?: string;
      };
      if (!res.ok) {
        if (res.status === 403 && extractApiCode(body) === "OVERRIDE_REQUIRED") {
          setOverrideRequest({
            action: "DISCOUNT_OVERRIDE",
            resourceType: "Order",
            resourceId: activeOrder.id,
            title: "Phê duyệt giảm giá hóa đơn",
            description: "Áp dụng chiết khấu thủ công yêu cầu mã PIN Quản lý.",
            defaultReason: "Cập nhật chiết khấu đơn POS",
            branchId: effectiveBranchId,
            onApproved: async (token) => {
              await handleApplyPricingToOrder(overrides, token);
            },
          });
          return;
        }
        showToast("error", extractApiError(body, "Không thể áp dụng khuyến mại / tính lại giá."));
        return;
      }
      const updated = body.data?.order ?? body.order;
      if (updated) {
        setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
      }
      showToast("success", "Đã cập nhật giá & khuyến mại lên đơn hàng!");
    } catch {
      showToast("error", "Không thể kết nối máy chủ để cập nhật giá.");
    } finally {
      setRecalculatingPricing(false);
    }
  }

  async function openCheckout() {
    if (!activeShift) {
      showToast("error", "Chưa mở ca làm việc. Vui lòng mở ca (F7) trước khi thanh toán.");
      setShiftDrawerOpen(true);
      return;
    }
    if (draftLines.length > 0) {
      const sent = await sendToKitchen();
      if (sent) setCheckoutOrderId(sent.id);
      return;
    }
    if (activeOrder) {
      setCheckoutOrderId(activeOrder.id);
    }
  }

  async function handleTimerAction(
    item: PosOrderItem,
    action: "START" | "PAUSE" | "RESUME" | "STOP",
  ) {
    setTimerBusyItemId(item.id);
    try {
      const res = await fetch(`/api/pos/order-items/${encodeURIComponent(item.id)}/timer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action,
          ...(activeOrder?.version !== undefined
            ? { expectedVersion: activeOrder.version }
            : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        data?: { order?: PosOrder };
        error?: unknown;
      };
      if (!res.ok) {
        showToast("error", extractApiError(body, "Không thể cập nhật bộ đếm giờ dịch vụ."));
        return;
      }
      const updated = body.data?.order;
      if (updated) {
        setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
      }
      setLiveNowMs(Date.now());
      const label =
        action === "START"
          ? "Đã bắt đầu tính giờ"
          : action === "PAUSE"
            ? "Đã tạm dừng tính giờ"
            : action === "RESUME"
              ? "Đã tiếp tục tính giờ"
              : "Đã chốt giờ dịch vụ";
      showToast("success", `${label}: ${item.variant?.product?.name ?? "Dịch vụ"}.`);
    } catch {
      showToast("error", "Lỗi kết nối khi cập nhật bộ đếm giờ.");
    } finally {
      setTimerBusyItemId(null);
    }
  }

  function acknowledgeServiceRequest(id: string) {
    setServiceRequests((prev) => prev.filter((r) => r.id !== id));
  }

  function acknowledgeAllServiceRequests() {
    setServiceRequests([]);
  }

  function handleOpenTableFromRequest(req: QrServiceRequestAlert, openCheckoutAfter = false) {
    handleSelectTable(req.tableId);
    acknowledgeServiceRequest(req.id);
    if (openCheckoutAfter) {
      const targetOrder =
        (req.orderId ? orders.find((o) => o.id === req.orderId && isActiveUnpaidOrder(o)) : null) ??
        orders.find((o) => orderHasTable(o, req.tableId) && !o.splitParentOrderId && isActiveUnpaidOrder(o)) ??
        orders.find((o) => orderHasTable(o, req.tableId) && isActiveUnpaidOrder(o)) ??
        null;
      if (targetOrder) {
        if (!activeShift) {
          showToast("error", "Chưa mở ca làm việc. Vui lòng mở ca (F7) trước khi thanh toán.");
          setShiftDrawerOpen(true);
        } else {
          setCheckoutOrderId(targetOrder.id);
        }
      }
    }
  }

  async function handleFireItem(
    item: PosOrderItem,
    holdState: "HELD" | "FIRED",
    fireCourse = false,
  ) {
    setFiringItemId(item.id);
    try {
      const res = await fetch(`/api/order-items/${encodeURIComponent(item.id)}/fire`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ holdState, fireCourse }),
      });
      const body = (await res.json().catch(() => ({}))) as { order?: PosOrder; error?: string };
      if (!res.ok) {
        showToast("error", extractApiError(body, "Cập nhật giữ/ra món thất bại."));
        return;
      }
      if (body.order) {
        setOrders((prev) => prev.map((o) => (o.id === body.order!.id ? body.order! : o)));
      }
      showToast(
        "success",
        holdState === "FIRED"
          ? `Đã báo bếp ra món (Món ${item.course ?? 1})!`
          : `Đã tạm giữ món ${item.variant?.product?.name}.`,
      );
    } catch {
      showToast("error", "Lỗi kết nối khi cập nhật trạng thái ra món.");
    } finally {
      setFiringItemId(null);
    }
  }

  async function handleVoidItem(
    item: PosOrderItem,
    reason: PosVoidReason,
    note: string,
    overrideToken?: string,
  ): Promise<boolean> {
    setVoidingItemId(item.id);
    try {
      const res = await fetch(`/api/order-items/${encodeURIComponent(item.id)}/void`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          voidReasonId: reason.id,
          ...(note ? { note } : {}),
          ...(overrideToken ? { overrideToken } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        order?: PosOrder;
        error?: string;
        code?: string;
      };
      if (!res.ok) {
        if (res.status === 403 && extractApiCode(body) === "OVERRIDE_REQUIRED") {
          setOverrideRequest({
            action: "ITEM_VOID",
            resourceType: "OrderItem",
            resourceId: item.id,
            title: "Phê duyệt hủy món đã gửi bếp",
            description: `Hủy ${item.quantity} × ${item.variant?.product?.name} (${reason.label}) cần mã PIN Quản lý.`,
            defaultReason: reason.label,
            branchId: effectiveBranchId,
            onApproved: async (token) => {
              await handleVoidItem(item, reason, note, token);
            },
          });
          return false;
        }
        showToast("error", extractApiError(body, "Hủy món thất bại."));
        return false;
      }
      if (body.order) {
        setOrders((prev) => prev.map((o) => (o.id === body.order!.id ? body.order! : o)));
        setPrintMeta({
          orderId: body.order.id,
          mode: "KITCHEN_VOID",
          printType: "KITCHEN_VOID",
          voidReasonLabel: note ? `${reason.label} (${note})` : reason.label,
          customItems: [
            {
              name:
                (item.variant?.product?.name ?? "Món") +
                (item.variant?.name ? ` (${item.variant.name})` : ""),
              quantity: item.quantity,
              price: toNumber(item.unitPrice ?? item.variant?.price, 0),
              note: item.note ?? null,
              course: item.course,
              station: item.variant?.product?.kitchenStation,
            },
          ],
        });
      }
      showToast("success", `Đã hủy món ${item.variant?.product?.name} (${reason.label}).`);
      return true;
    } catch {
      showToast("error", "Không thể kết nối máy chủ khi hủy món.");
      return false;
    } finally {
      setVoidingItemId(null);
    }
  }

  async function handleCancelOrder(overrideToken?: string) {
    if (!activeOrder) return;
    if (!overrideToken) {
      const ok = window.confirm(
        `Xác nhận hủy đơn #${activeOrder.id.slice(0, 8).toUpperCase()}? Kho nguyên liệu các món còn hiệu lực sẽ được hoàn trả.`,
      );
      if (!ok) return;
    }
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(activeOrder.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          status: "CANCELLED",
          ...(activeOrder.version !== undefined ? { expectedVersion: activeOrder.version } : {}),
          ...(overrideToken ? { overrideToken } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      if (!res.ok) {
        if (res.status === 403 && extractApiCode(body) === "OVERRIDE_REQUIRED") {
          setOverrideRequest({
            action: "CANCEL_ORDER",
            resourceType: "Order",
            resourceId: activeOrder.id,
            title: "Phê duyệt hủy đơn đã chế biến",
            description: "Đơn hàng có món đang/đã chế biến, cần Quản lý phê duyệt hủy.",
            defaultReason: "Khách hủy đơn tại bàn",
            branchId: effectiveBranchId,
            onApproved: async (token) => {
              await handleCancelOrder(token);
            },
          });
          return;
        }
        showToast("error", extractApiError(body, "Hủy đơn hàng thất bại."));
        return;
      }
      updateDraft(extractDraftPricingPatchFromOrder(null));
      showToast("success", `Đã hủy đơn #${activeOrder.id.slice(0, 8).toUpperCase()}.`);
      await loadData();
    } catch {
      showToast("error", "Lỗi kết nối khi hủy đơn hàng.");
    }
  }

  async function handleToggleVariant86(variant: PosVariant, productName: string) {
    setToggling86Id(variant.id);
    const nextAvailable = variant.isAvailable === false;
    try {
      const res = await fetch("/api/pos/menu/availability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          targetType: "VARIANT",
          targetId: variant.id,
          isAvailable: nextAvailable,
          ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        showToast("error", extractApiError(body, "Không thể cập nhật trạng thái hết món."));
        return;
      }
      setProducts((prev) =>
        prev.map((p) => ({
          ...p,
          variants: p.variants.map((v) =>
            v.id === variant.id ? { ...v, isAvailable: nextAvailable } : v,
          ),
        })),
      );
      showToast(
        "success",
        nextAvailable
          ? `Đã mở bán lại "${productName}${variant.name ? ` (${variant.name})` : ""}".`
          : `Đã báo hết món (86) "${productName}${variant.name ? ` (${variant.name})` : ""}".`,
      );
    } catch {
      showToast("error", "Lỗi kết nối khi cập nhật trạng thái hết món.");
    } finally {
      setToggling86Id(null);
    }
  }

  async function syncOfflineEntries(targetIds?: string[]) {
    const queue = readOfflineQueue();
    if (queue.length === 0 || syncingQueue) return;
    setSyncingQueue(true);

    const remaining: OfflineQueuedOrder[] = [];
    let syncedCount = 0;

    for (const item of queue) {
      if (targetIds && !targetIds.includes(item.queuedId)) {
        remaining.push(item);
        continue;
      }
      try {
        const endpoint = item.targetOrderId
          ? `/api/pos/orders/${encodeURIComponent(item.targetOrderId)}/items`
          : authUser?.branchId
            ? "/api/pos/orders"
            : "/api/orders";
        const bodyPayload = item.targetOrderId
          ? {
              items: item.payload.items,
              ...(item.expectedVersion !== undefined
                ? { expectedVersion: item.expectedVersion }
                : {}),
            }
          : item.payload;

        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": item.idempotencyKey,
          },
          credentials: "include",
          body: JSON.stringify(bodyPayload),
        });
        if (res.ok) {
          syncedCount += 1;
        } else {
          const errJson = (await res.json().catch(() => ({}))) as unknown;
          remaining.push({
            ...item,
            lastError: extractApiError(errJson, `HTTP ${res.status}`),
          });
        }
      } catch {
        remaining.push({ ...item, lastError: "Mất kết nối máy chủ" });
      }
    }

    writeOfflineQueue(remaining);
    setOfflineQueue(remaining);
    setSyncingQueue(false);

    if (syncedCount > 0) {
      showToast("success", `Đã đồng bộ thành công ${syncedCount} đơn hàng Offline.`);
      await loadData();
    } else if (remaining.length > 0) {
      showToast("error", "Chưa thể đồng bộ đơn Offline. Kiểm tra kết nối hoặc lỗi chi tiết.");
    }
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
    } catch {
      // Clear local session regardless
    } finally {
      resetSocketForSession();
      setAuthUser(null);
      setTables([]);
      setOrders([]);
      setActiveShift(null);
      setCheckoutOrderId(null);
      setPrintMeta(null);
      setAuthRequired(true);
      setLoggingOut(false);
      showToast("info", "Đã đăng xuất khỏi POS.");
    }
  }

  async function handleStaffLoginSuccess() {
    resetSocketForSession();
    setStaffSwitchOpen(false);
    setAuthRequired(false);
    showToast("success", "Đăng nhập thu ngân thành công!");
    await loadData();
  }

  function handleSelectBranch(nextBranchId: string) {
    resetSocketForSession();
    setSelectedBranchId(nextBranchId);
    updateDraft({ tableId: null, ...extractDraftPricingPatchFromOrder(null) });
    void loadData(nextBranchId);
  }

  // React 19 useEffectEvent Keyboard Hotkeys (F1, F2, F3, F4, F7, F9, F10, ?, Escape)
  const handleGlobalKeyDown = useEffectEvent((e: KeyboardEvent) => {
    const hasBlockingModal = Boolean(
      overrideRequest ||
        checkoutOrderId ||
        staffSwitchOpen ||
        printMeta ||
        customizingProduct ||
        smtModalOpen ||
        endOfDayModalOpen ||
        shortcutHelpOpen,
    );
    const action = resolvePosShortcutAction({
      key: e.key,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      isTypingTarget: isTypingTargetElement(e.target),
      authRequired,
      hasBlockingModal,
    });
    if (!action) return;

    if (action !== "CLOSE_MODAL") {
      e.preventDefault();
    }

    switch (action) {
      case "OPEN_RESERVATIONS":
        setReservationDrawerOpen((prev) => !prev);
        break;
      case "CYCLE_MODE": {
        const order: SaleMode[] = ["DINE_IN", "TAKE_AWAY", "DELIVERY"];
        const curIdx = order.indexOf(activeDraft?.mode ?? "DINE_IN");
        const nextMode = order[(curIdx + 1) % order.length] ?? "DINE_IN";
        handleSelectMode(nextMode);
        break;
      }
      case "FOCUS_MENU_SEARCH":
        if (mobilePanel !== "MENU") setMobilePanel("MENU");
        window.setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }, 0);
        break;
      case "FOCUS_CUSTOMER_SEARCH":
        if (mobilePanel !== "CART") setMobilePanel("CART");
        window.setTimeout(() => {
          customerSearchInputRef.current?.focus();
          customerSearchInputRef.current?.select();
        }, 0);
        break;
      case "FOCUS_DISCOUNT":
        if (mobilePanel !== "CART") setMobilePanel("CART");
        window.setTimeout(() => {
          discountInputRef.current?.focus();
          discountInputRef.current?.select();
        }, 0);
        break;
      case "TOGGLE_SHIFT":
        setShiftDrawerOpen((prev) => !prev);
        break;
      case "FAST_CHECKOUT":
      case "OPEN_CHECKOUT":
        void openCheckout();
        break;
      case "SEND_TO_KITCHEN":
        void sendToKitchen();
        break;
      case "NEW_DRAFT_OR_HOME":
        addDraft();
        break;
      case "SWITCH_PANEL_TABLES_MENU":
        setMobilePanel((prev) => (prev === "TABLES" ? "MENU" : "TABLES"));
        break;
      case "TOGGLE_SHORTCUT_HELP":
        setShortcutHelpOpen((prev) => !prev);
        break;
      case "CLOSE_MODAL":
        if (overrideRequest) setOverrideRequest(null);
        else if (shortcutHelpOpen) setShortcutHelpOpen(false);
        else if (printMeta) setPrintMeta(null);
        else if (customizingProduct) setCustomizingProduct(null);
        else if (smtModalOpen) setSmtModalOpen(false);
        else if (reservationDrawerOpen) setReservationDrawerOpen(false);
        else if (endOfDayModalOpen) setEndOfDayModalOpen(false);
        else if (shiftDrawerOpen) setShiftDrawerOpen(false);
        else if (qrDrawerOpen) setQrDrawerOpen(false);
        else if (offlineDrawerOpen) setOfflineDrawerOpen(false);
        else if (checkoutOrderId) setCheckoutOrderId(null);
        else if (staffSwitchOpen) setStaffSwitchOpen(false);
        break;
    }
  });

  useEffect(() => {
    const listener = (e: KeyboardEvent) => handleGlobalKeyDown(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return {
    searchInputRef,
    customerSearchInputRef,
    discountInputRef,
    authUser,
    authRequired,
    staffSwitchOpen,
    setStaffSwitchOpen,
    loggingOut,
    branches,
    effectiveBranchId,
    branchName,
    activePromotions,
    voidReasons,
    activeShift,
    setActiveShift,
    tables,
    setTables,
    products,
    orders,
    setOrders,
    customerList,
    setCustomerList,
    quickNotes,
    reservations,
    activeReservationCount,
    reservationAlertCount,
    loadingData,
    drafts,
    activeDraft,
    setActiveDraftId,
    activeTable,
    activeCustomer,
    draftLines,
    tableOrders,
    activeOrder,
    pendingQrOrders,
    checkoutOrder,
    checkoutOrderId,
    setCheckoutOrderId,
    printOrder,
    printMeta,
    setPrintMeta,
    shortcutHelpOpen,
    setShortcutHelpOpen,
    canManage86,
    canViewEndOfDay,
    pricingPreview,
    checkoutPricingPreview,
    mobilePanel,
    setMobilePanel,
    searchQuery,
    setSearchQuery,
    selectedLineKey,
    setSelectedLineKey,
    customizingProduct,
    setCustomizingProduct,
    smtModalOpen,
    setSmtModalOpen,
    shiftDrawerOpen,
    setShiftDrawerOpen,
    reservationDrawerOpen,
    setReservationDrawerOpen,
    endOfDayModalOpen,
    setEndOfDayModalOpen,
    openingDisplay,
    qrDrawerOpen,
    setQrDrawerOpen,
    offlineDrawerOpen,
    setOfflineDrawerOpen,
    overrideRequest,
    setOverrideRequest,
    serviceRequests,
    setServiceRequests,
    syncMode,
    setSyncMode,
    offlineQueue,
    setOfflineQueue,
    syncingQueue,
    submittingOrder,
    recalculatingPricing,
    firingItemId,
    voidingItemId,
    timerBusyItemId,
    toggling86Id,
    liveNowMs,
    toast,
    setToast,
    showToast,
    loadData,
    updateDraft,
    updateLine,
    removeLine,
    addDraft,
    closeDraft,
    handleSelectTable,
    handleOpenCustomerDisplay,
    markDisplayPaidCooldown,
    handleSelectMode,
    handleSelectOrderOnTable,
    addLineToCart,
    handleProductClick,
    handleSkuEnterAdd,
    handleRepeatLine,
    sendToKitchen,
    handleApplyPricingToOrder,
    openCheckout,
    handleFireItem,
    handleVoidItem,
    handleTimerAction,
    acknowledgeServiceRequest,
    acknowledgeAllServiceRequests,
    handleOpenTableFromRequest,
    handleCancelOrder,
    handleToggleVariant86,
    syncOfflineEntries,
    handleLogout,
    handleStaffLoginSuccess,
    handleSelectBranch,
  };
}
