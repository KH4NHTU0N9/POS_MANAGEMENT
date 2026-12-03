"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { Socket } from "socket.io-client";
import {
  AlertCircle,
  CheckCircle2,
  ChefHat,
  ConciergeBell,
  KeyRound,
  LogOut,
  ShieldAlert,
  Table2,
  Utensils,
  UtensilsCrossed,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { toNumber } from "@/lib/format";
import {
  joinBranch,
  resetSocketForSession,
  subscribeBfcacheResync,
} from "@/lib/socketClient";
import { PosLoginModal } from "@/components/pos/PosLoginModal";
import { VariantModifierModal } from "@/components/pos/VariantModifierModal";
import {
  createClientUuid,
  extractApiError,
  isActiveUnpaidOrder,
  isUnapprovedQrOrder,
  makeLineKey,
  orderHasTable,
  playPaymentChime,
} from "@/components/pos/types";
import { WaiterBillRequestModal } from "./WaiterBillRequestModal";
import { WaiterFloorMap } from "./WaiterFloorMap";
import { WaiterOrderSheet } from "./WaiterOrderSheet";
import { WaiterReadyQueueTab } from "./WaiterReadyQueueTab";
import {
  buildWaiterReadyItems,
  buildWaiterTableStates,
  type CourseHoldState,
  type PosAuthUser,
  type PosBranch,
  type PosOrder,
  type PosOrderItem,
  type PosProduct,
  type PosTable,
  type PosVariant,
  type QuickNoteItem,
  type ToastMessage,
  type WaiterBillRequestType,
  type WaiterDraftLine,
  type WaiterTab,
} from "./types";

type DraftEntry = {
  lineKey: string;
  variantId: string;
  quantity: number;
  customUnitPrice?: number;
  note: string;
  discount: number;
  course: number;
  holdState: CourseHoldState;
  seatLabel: string;
  modifierOptionIds: string[];
  modifierNames: string[];
  modifierExtraPrice: number;
};

export function WaiterWorkspace() {
  const [authUser, setAuthUser] = useState<PosAuthUser | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [staffSwitchOpen, setStaffSwitchOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const [branches, setBranches] = useState<PosBranch[]>([]);
  const [selectedBranchId, setSelectedBranchId] = useState("");
  const [tables, setTables] = useState<PosTable[]>([]);
  const [products, setProducts] = useState<PosProduct[]>([]);
  const [orders, setOrders] = useState<PosOrder[]>([]);
  const [quickNotes, setQuickNotes] = useState<QuickNoteItem[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [socketConnected, setSocketConnected] = useState(false);

  const [activeTab, setActiveTab] = useState<WaiterTab>("TABLES");
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [draftsByTable, setDraftsByTable] = useState<Record<string, Record<string, DraftEntry>>>({});
  const [customizingProduct, setCustomizingProduct] = useState<PosProduct | null>(null);
  const [billRequestOpen, setBillRequestOpen] = useState(false);
  const [billRequestedTableIds, setBillRequestedTableIds] = useState<Set<string>>(() => new Set());

  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [submittingBillReq, setSubmittingBillReq] = useState(false);
  const [servingItemId, setServingItemId] = useState<string | null>(null);
  const [approvingQrId, setApprovingQrId] = useState<string | null>(null);
  const [firingItemId, setFiringItemId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const mutationQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  const showToast = useCallback((type: ToastMessage["type"], text: string) => {
    setToast({ type, text });
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      window.clearInterval(id);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const effectiveBranchId = authUser?.branchId ?? selectedBranchId ?? branches[0]?.id ?? "";

  const hasOrderWrite = useMemo(() => {
    if (!authUser) return false;
    if (Array.isArray(authUser.permissions)) {
      return authUser.permissions.includes("order.write");
    }
    return (
      authUser.role === "ADMIN" ||
      authUser.role === "MANAGER" ||
      authUser.role === "CASHIER" ||
      authUser.role === "WAITER"
    );
  }, [authUser]);

  const loadData = useCallback(
    async (explicitBranchId?: string) => {
      setLoadingData(true);
      try {
        const [meRes, branchesRes] = await Promise.all([
          fetch("/api/auth/me", { credentials: "include" }),
          fetch("/api/branches", { credentials: "include" }),
        ]);

        let currentUser: PosAuthUser | null = null;
        if (meRes.ok) {
          const meJson = (await meRes.json().catch(() => ({}))) as { user?: PosAuthUser | null };
          currentUser = meJson.user ?? null;
        }
        setAuthUser(currentUser);

        const branchJson = branchesRes.ok
          ? ((await branchesRes.json().catch(() => ({}))) as { branches?: PosBranch[] })
          : { branches: [] };
        const branchList = Array.isArray(branchJson.branches) ? branchJson.branches : [];
        setBranches(branchList);

        if (!currentUser) {
          setAuthRequired(true);
          setLoadingData(false);
          return;
        }
        setAuthRequired(false);

        const canWrite = Array.isArray(currentUser.permissions)
          ? currentUser.permissions.includes("order.write")
          : currentUser.role === "ADMIN" ||
            currentUser.role === "MANAGER" ||
            currentUser.role === "CASHIER" ||
            currentUser.role === "WAITER";
        if (!canWrite) {
          setLoadingData(false);
          return;
        }

        const resolvedBranch =
          explicitBranchId ||
          currentUser.branchId ||
          selectedBranchId ||
          branchList[0]?.id ||
          "";
        if (!selectedBranchId && resolvedBranch) {
          setSelectedBranchId(resolvedBranch);
        }

        const branchParam = resolvedBranch ? `branchId=${encodeURIComponent(resolvedBranch)}` : "";
        const [tablesRes, menuRes, ordersRes, qnRes] = await Promise.all([
          fetch(`/api/tables${branchParam ? `?${branchParam}` : ""}`, { credentials: "include" }),
          fetch(`/api/menu${branchParam ? `?${branchParam}` : ""}`, { credentials: "include" }),
          fetch(
            `/api/orders?${branchParam ? `${branchParam}&` : ""}approvedOnly=false&limit=100`,
            { credentials: "include" },
          ),
          fetch(`/api/admin/quick-notes${branchParam ? `?${branchParam}` : ""}`, {
            credentials: "include",
          }),
        ]);

        if (tablesRes.ok) {
          const tj = (await tablesRes.json().catch(() => ({}))) as { tables?: PosTable[] };
          setTables(Array.isArray(tj.tables) ? tj.tables : []);
        }
        if (menuRes.ok) {
          const mj = (await menuRes.json().catch(() => ({}))) as { products?: PosProduct[] };
          setProducts(Array.isArray(mj.products) ? mj.products : []);
        }
        if (ordersRes.ok) {
          const oj = (await ordersRes.json().catch(() => ({}))) as { orders?: PosOrder[] };
          setOrders(Array.isArray(oj.orders) ? oj.orders : []);
        }
        if (qnRes.ok) {
          const qj = (await qnRes.json().catch(() => ({}))) as { quickNotes?: QuickNoteItem[] };
          setQuickNotes(Array.isArray(qj.quickNotes) ? qj.quickNotes : []);
        }
      } catch {
        showToast("error", "Không thể tải dữ liệu phục vụ.");
      } finally {
        setLoadingData(false);
      }
    },
    [selectedBranchId, showToast],
  );

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadData();
    });
    return () => {
      active = false;
    };
  }, [loadData]);

  useEffect(() => {
    return subscribeBfcacheResync(() => {
      void loadData();
    });
  }, [loadData]);

  const fetchSingleOrder = useCallback(async (orderId: string) => {
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
        credentials: "include",
      });
      if (!res.ok) return;
      const body = (await res.json().catch(() => ({}))) as { order?: PosOrder };
      if (!body.order?.id) return;
      setOrders((prev) => {
        const exists = prev.some((o) => o.id === body.order!.id);
        return exists
          ? prev.map((o) => (o.id === body.order!.id ? body.order! : o))
          : [body.order!, ...prev];
      });
    } catch {
      // Best effort
    }
  }, []);

  const onOrderCreated = useEffectEvent((incoming: Partial<PosOrder> | null) => {
    if (!incoming?.id) return;
    if (!Array.isArray(incoming.items)) {
      void fetchSingleOrder(incoming.id);
      return;
    }
    setOrders((prev) => [incoming as PosOrder, ...prev.filter((o) => o.id !== incoming.id)]);
  });

  const onOrderUpdated = useEffectEvent((incoming: Partial<PosOrder> | null) => {
    if (!incoming?.id) return;
    if (!Array.isArray(incoming.items)) {
      void fetchSingleOrder(incoming.id);
      return;
    }
    const full = incoming as PosOrder;
    let newlyReady = false;
    setOrders((prev) => {
      const prevOrder = prev.find((o) => o.id === full.id);
      if (prevOrder) {
        const prevReadyIds = new Set(
          (prevOrder.items ?? []).filter((i) => i.status === "READY").map((i) => i.id),
        );
        newlyReady = (full.items ?? []).some(
          (i) => i.status === "READY" && i.holdState !== "HELD" && !prevReadyIds.has(i.id),
        );
      }
      const exists = prev.some((o) => o.id === full.id);
      return exists ? prev.map((o) => (o.id === full.id ? full : o)) : [full, ...prev];
    });
    if (newlyReady) {
      playPaymentChime();
      showToast("info", `Món đã sẵn sàng tại ${full.displayTableName ?? full.table?.name ?? "bàn"}!`);
    }
    if (full.paymentStatus === "PAID" || full.status === "CANCELLED") {
      setBillRequestedTableIds((prev) => {
        const next = new Set(prev);
        if (full.tableId) next.delete(full.tableId);
        for (const lt of full.linkedTables ?? []) next.delete(lt.id);
        return next;
      });
    }
  });

  const onItemUpdated = useEffectEvent((incomingItem: Partial<PosOrderItem> & { orderId?: string } | null) => {
    if (!incomingItem?.id) return;
    let becameReady = false;
    setOrders((prev) =>
      prev.map((ord) => {
        const hasItem = (ord.items ?? []).some((i) => i.id === incomingItem.id);
        if (!hasItem) return ord;
        return {
          ...ord,
          items: ord.items.map((it) => {
            if (it.id !== incomingItem.id) return it;
            if (it.status !== "READY" && incomingItem.status === "READY") {
              becameReady = true;
            }
            return { ...it, ...incomingItem };
          }),
        };
      }),
    );
    if (becameReady) {
      playPaymentChime();
      showToast("info", "Có món mới vừa hoàn thành tại bếp (READY)!");
    }
  });

  const onTableUpdated = useEffectEvent(
    (payload: { id?: string; status?: "AVAILABLE" | "OCCUPIED" } | null) => {
      if (!payload?.id) return;
      setTables((prev) =>
        prev.map((t) => (t.id === payload.id ? { ...t, status: payload.status ?? t.status } : t)),
      );
      if (payload.status === "AVAILABLE") {
        setBillRequestedTableIds((prev) => {
          const next = new Set(prev);
          next.delete(payload.id!);
          return next;
        });
      }
    },
  );

  const onMenuAvailability = useEffectEvent(
    (payload: { targetType?: string; targetId?: string; isAvailable?: boolean } | null) => {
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
      }
    },
  );

  const onServiceRequest = useEffectEvent(
    (payload: { tableId?: string; type?: string } | null) => {
      if (!payload?.tableId || !payload.type) return;
      if (payload.type.startsWith("REQUEST_BILL_")) {
        setBillRequestedTableIds((prev) => new Set(prev).add(payload.tableId!));
      }
    },
  );

  useEffect(() => {
    if (authRequired || !authUser || !hasOrderWrite || !effectiveBranchId) return;
    let alive = true;
    let activeSocket: Socket | null = null;

    const handleConnect = () => setSocketConnected(true);
    const handleDisconnect = () => setSocketConnected(false);
    const handleCreated = (p: Partial<PosOrder>) => onOrderCreated(p);
    const handleUpdated = (p: Partial<PosOrder>) => onOrderUpdated(p);
    const handleItem = (p: Partial<PosOrderItem>) => onItemUpdated(p);
    const handleTable = (p: { id?: string; status?: "AVAILABLE" | "OCCUPIED" }) =>
      onTableUpdated(p);
    const handleAvail = (p: { targetType?: string; targetId?: string; isAvailable?: boolean }) =>
      onMenuAvailability(p);
    const handleQrPending = (p: Partial<PosOrder>) => {
      onOrderCreated(p);
      playPaymentChime();
      showToast("info", "Có đơn QR mới từ khách!");
    };
    const handleService = (p: { tableId?: string; type?: string }) => onServiceRequest(p);
    const handlePayment = (p: { orderId?: string }) => {
      if (p?.orderId) void fetchSingleOrder(p.orderId);
    };

    async function connect() {
      try {
        const socket = await joinBranch(effectiveBranchId, "pos");
        if (!alive) return;
        activeSocket = socket;
        setSocketConnected(socket.connected);
        socket.on("connect", handleConnect);
        socket.on("disconnect", handleDisconnect);
        socket.on("order:created", handleCreated);
        socket.on("order:updated", handleUpdated);
        socket.on("item:updated", handleItem);
        socket.on("item:voided", handleUpdated);
        socket.on("table:updated", handleTable);
        socket.on("menu:availability", handleAvail);
        socket.on("qr:order_pending", handleQrPending);
        socket.on("qr:service_request", handleService);
        socket.on("pos:service_request", handleService);
        socket.on("payment:updated", handlePayment);
      } catch {
        setSocketConnected(false);
      }
    }
    void connect();

    return () => {
      alive = false;
      if (activeSocket) {
        activeSocket.off("connect", handleConnect);
        activeSocket.off("disconnect", handleDisconnect);
        activeSocket.off("order:created", handleCreated);
        activeSocket.off("order:updated", handleUpdated);
        activeSocket.off("item:updated", handleItem);
        activeSocket.off("item:voided", handleUpdated);
        activeSocket.off("table:updated", handleTable);
        activeSocket.off("menu:availability", handleAvail);
        activeSocket.off("qr:order_pending", handleQrPending);
        activeSocket.off("qr:service_request", handleService);
        activeSocket.off("pos:service_request", handleService);
        activeSocket.off("payment:updated", handlePayment);
      }
    };
  }, [authRequired, authUser, effectiveBranchId, fetchSingleOrder, hasOrderWrite, showToast]);

  const variantMap = useMemo(() => {
    const map = new Map<string, PosVariant & { product: PosProduct }>();
    for (const product of products) {
      for (const variant of product.variants ?? []) {
        map.set(variant.id, { ...variant, price: toNumber(variant.price, 0), product });
      }
    }
    return map;
  }, [products]);

  const tableStates = useMemo(
    () => buildWaiterTableStates({ tables, orders, billRequestedTableIds }),
    [billRequestedTableIds, orders, tables],
  );

  const selectedTable = useMemo(
    () => tables.find((t) => t.id === selectedTableId) ?? null,
    [selectedTableId, tables],
  );

  const activeOrderForSelectedTable = useMemo(() => {
    if (!selectedTableId) return null;
    const tableOrders = orders.filter(
      (o) => orderHasTable(o, selectedTableId) && isActiveUnpaidOrder(o),
    );
    return tableOrders.find((o) => !o.splitParentOrderId) ?? tableOrders[0] ?? null;
  }, [orders, selectedTableId]);

  const currentDraftLines = useMemo<WaiterDraftLine[]>(() => {
    if (!selectedTableId) return [];
    const lines = draftsByTable[selectedTableId] ?? {};
    return Object.values(lines)
      .map((l) => ({ ...l, variant: variantMap.get(l.variantId) }))
      .filter((l): l is WaiterDraftLine => Boolean(l.variant));
  }, [draftsByTable, selectedTableId, variantMap]);

  const draftCountByTable = useMemo(() => {
    const map = new Map<string, number>();
    for (const [tid, lines] of Object.entries(draftsByTable)) {
      const qty = Object.values(lines).reduce((s, l) => s + l.quantity, 0);
      if (qty > 0) map.set(tid, qty);
    }
    return map;
  }, [draftsByTable]);

  const readyItems = useMemo(() => buildWaiterReadyItems(orders), [orders]);
  const pendingQrOrders = useMemo(() => orders.filter(isUnapprovedQrOrder), [orders]);

  function addDraftLineForTable(params: {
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
  }) {
    if (!selectedTableId) return;
    const lineKey = makeLineKey(params.variantId, params.modifierOptionIds, {
      note: params.note,
      course: params.course,
      holdState: params.holdState,
      seatLabel: params.seatLabel,
      customUnitPrice: params.customUnitPrice,
    });
    setDraftsByTable((prev) => {
      const tableLines = prev[selectedTableId] ?? {};
      const existing = tableLines[lineKey];
      const nextQty = existing
        ? Number((existing.quantity + params.quantity).toFixed(3))
        : Number(params.quantity.toFixed(3));
      return {
        ...prev,
        [selectedTableId]: {
          ...tableLines,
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
    });
  }

  function handleSelectProduct(product: PosProduct) {
    const availableVariants = (product.variants ?? []).filter((v) => v.isAvailable !== false);
    if (availableVariants.length === 0) return;
    const hasChoices =
      (product.variants?.length ?? 0) > 1 ||
      (product.modifierGroups?.length ?? 0) > 0 ||
      Boolean(product.allowDecimalQty) ||
      Boolean(product.isOpenPrice);
    if (hasChoices) {
      setCustomizingProduct(product);
      return;
    }
    addDraftLineForTable({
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

  async function handleSendToKitchen() {
    if (!selectedTableId || currentDraftLines.length === 0 || submittingOrder) return;
    setSubmittingOrder(true);
    try {
      const itemsPayload = currentDraftLines.map((line) => ({
        variantId: line.variantId,
        quantity: line.quantity,
        ...(line.customUnitPrice !== undefined ? { unitPrice: line.customUnitPrice } : {}),
        ...(line.note.trim() ? { note: line.note.trim() } : {}),
        course: line.course,
        holdState: line.holdState,
        ...(line.seatLabel.trim() ? { seatLabel: line.seatLabel.trim() } : {}),
        ...(line.modifierOptionIds.length > 0
          ? { modifiers: line.modifierOptionIds.map((id) => ({ modifierOptionId: id, qty: 1 })) }
          : {}),
      }));

      const endpoint = activeOrderForSelectedTable
        ? `/api/pos/orders/${encodeURIComponent(activeOrderForSelectedTable.id)}/items`
        : authUser?.branchId
          ? "/api/pos/orders"
          : "/api/orders";

      const payload = activeOrderForSelectedTable
        ? {
            items: itemsPayload,
            ...(activeOrderForSelectedTable.version !== undefined
              ? { expectedVersion: activeOrderForSelectedTable.version }
              : {}),
          }
        : {
            branchId: effectiveBranchId,
            tableId: selectedTableId,
            channel: "DINE_IN",
            guestCount: 1,
            items: itemsPayload,
          };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": createClientUuid(),
        },
        credentials: "include",
        body: JSON.stringify(payload),
      });

      const body = (await res.json().catch(() => ({}))) as {
        data?: { order?: PosOrder };
        order?: PosOrder;
        error?: unknown;
      };
      if (!res.ok) {
        showToast("error", extractApiError(body, "Không thể gửi món xuống bếp."));
        return;
      }

      const nextOrder = body.data?.order ?? body.order;
      if (nextOrder) {
        setOrders((prev) => {
          const exists = prev.some((o) => o.id === nextOrder.id);
          return exists
            ? prev.map((o) => (o.id === nextOrder.id ? nextOrder : o))
            : [nextOrder, ...prev];
        });
      }

      setDraftsByTable((prev) => {
        const copy = { ...prev };
        delete copy[selectedTableId];
        return copy;
      });
      showToast("success", `Đã gửi bếp cho ${selectedTable?.name ?? "bàn"}!`);
    } catch {
      showToast("error", "Lỗi kết nối máy chủ khi gửi bếp.");
    } finally {
      setSubmittingOrder(false);
    }
  }

  function handleMarkServed(itemId: string) {
    mutationQueueRef.current = mutationQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        setServingItemId(itemId);
        try {
          const res = await fetch(`/api/order-items/${encodeURIComponent(itemId)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ status: "SERVED" }),
          });
          const body = (await res.json().catch(() => ({}))) as {
            order?: PosOrder;
            error?: string;
          };
          if (!res.ok) {
            showToast("error", extractApiError(body, "Không thể xác nhận đã bưng món."));
            return;
          }
          if (body.order) {
            setOrders((prev) => prev.map((o) => (o.id === body.order!.id ? body.order! : o)));
          }
          showToast("success", "Đã xác nhận bưng món (SERVED)!");
        } catch {
          showToast("error", "Lỗi kết nối khi cập nhật trạng thái món.");
        } finally {
          setServingItemId(null);
        }
      });
  }

  async function handleFireHeldItem(item: PosOrderItem) {
    setFiringItemId(item.id);
    try {
      const res = await fetch(`/api/order-items/${encodeURIComponent(item.id)}/fire`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ holdState: "FIRED", fireCourse: true }),
      });
      const body = (await res.json().catch(() => ({}))) as { order?: PosOrder; error?: string };
      if (!res.ok) {
        showToast("error", extractApiError(body, "Không thể báo bếp ra món."));
        return;
      }
      if (body.order) {
        setOrders((prev) => prev.map((o) => (o.id === body.order!.id ? body.order! : o)));
      }
      showToast("success", "Đã báo bếp ra món!");
    } catch {
      showToast("error", "Lỗi kết nối khi báo bếp ra món.");
    } finally {
      setFiringItemId(null);
    }
  }

  async function handleApproveQrOrder(orderId: string) {
    setApprovingQrId(orderId);
    try {
      const res = await fetch(`/api/pos/orders/${encodeURIComponent(orderId)}/approve-qr`, {
        method: "POST",
        credentials: "include",
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        showToast("error", extractApiError(body, "Không thể duyệt đơn QR."));
        return;
      }
      showToast("success", "Đã duyệt đơn QR và báo bếp!");
      await loadData();
    } catch {
      showToast("error", "Lỗi kết nối khi duyệt đơn QR.");
    } finally {
      setApprovingQrId(null);
    }
  }

  async function handleSubmitBillRequest(type: WaiterBillRequestType, note: string) {
    if (!selectedTable || submittingBillReq) return;
    setSubmittingBillReq(true);
    try {
      const res = await fetch("/api/pos/service-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          tableId: selectedTable.id,
          ...(activeOrderForSelectedTable ? { orderId: activeOrderForSelectedTable.id } : {}),
          type,
          ...(note ? { note } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        showToast("error", extractApiError(body, "Không thể gửi yêu cầu tính tiền."));
        return;
      }
      setBillRequestedTableIds((prev) => new Set(prev).add(selectedTable.id));
      setBillRequestOpen(false);
      showToast("success", `Đã báo thu ngân tính tiền cho ${selectedTable.name}!`);
    } catch {
      showToast("error", "Lỗi kết nối khi báo tính tiền.");
    } finally {
      setSubmittingBillReq(false);
    }
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
    } catch {
      // Ignore
    } finally {
      resetSocketForSession();
      setAuthUser(null);
      setTables([]);
      setOrders([]);
      setAuthRequired(true);
      setLoggingOut(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#f3f6f9] text-slate-900">
      {/* Compact Sticky Header */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 bg-[#0066cc] px-3 text-white shadow-md">
        <div className="flex items-center gap-2 min-w-0">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-[#0066cc]">
            <ConciergeBell size={17} />
          </span>
          <div className="min-w-0">
            <div className="text-sm font-black leading-tight truncate">
              Phục vụ<span className="hidden sm:inline"> (Waiter)</span>
            </div>
            <div className="text-[10px] font-semibold text-white/85 truncate">
              {authUser?.name || authUser?.phone || authUser?.email || "Chưa đăng nhập"}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {authUser?.role === "ADMIN" && branches.length > 0 && (
            <select
              aria-label="Chọn chi nhánh"
              value={effectiveBranchId}
              onChange={(e) => {
                resetSocketForSession();
                setSelectedBranchId(e.target.value);
                void loadData(e.target.value);
              }}
              className="h-8 max-w-[96px] sm:max-w-[140px] rounded-lg bg-white/15 px-2 text-xs font-bold text-white focus:outline-none"
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id} className="text-slate-900">
                  {b.name}
                </option>
              ))}
            </select>
          )}

          <span
            className={`inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[11px] font-bold ${
              socketConnected ? "bg-emerald-500/90 text-white" : "bg-white/15 text-white/80"
            }`}
          >
            {socketConnected ? <Wifi size={13} /> : <WifiOff size={13} />}
            <span className="hidden sm:inline">{socketConnected ? "Live" : "Offline"}</span>
          </span>

          <button
            type="button"
            onClick={() => setStaffSwitchOpen(true)}
            aria-label="Đổi nhân viên"
            className="flex h-8 items-center gap-1 rounded-lg bg-white/15 px-2.5 text-xs font-bold text-white hover:bg-white/25"
          >
            <KeyRound size={14} />
            <span className="hidden sm:inline">Đổi NV</span>
          </button>

          <button
            type="button"
            disabled={loggingOut}
            onClick={() => void handleLogout()}
            aria-label="Đăng xuất"
            className="flex h-8 items-center gap-1 rounded-lg bg-rose-600/90 px-2.5 text-xs font-bold text-white hover:bg-rose-700"
          >
            <LogOut size={14} />
          </button>
        </div>
      </header>

      {/* Toast */}
      {toast && (
        <div
          role={toast.type === "error" ? "alert" : "status"}
          className={`sticky top-14 z-30 flex items-center justify-between gap-2 px-4 py-2 text-xs font-bold ${
            toast.type === "error"
              ? "bg-rose-600 text-white"
              : toast.type === "success"
                ? "bg-emerald-600 text-white"
                : "bg-slate-800 text-white"
          }`}
        >
          <span className="flex items-center gap-1.5 truncate">
            {toast.type === "error" ? <AlertCircle size={14} /> : <CheckCircle2 size={14} />}
            {toast.text}
          </span>
          <button type="button" onClick={() => setToast(null)} aria-label="Đóng">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Strict RBAC Gate (e.g. CHEF lacking order.write) */}
      {authUser && !hasOrderWrite ? (
        <div className="mx-auto mt-10 max-w-md rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm space-y-4">
          <ShieldAlert size={36} className="mx-auto text-rose-600" />
          <div className="space-y-1">
            <h2 className="text-base font-black text-slate-900">
              Tài khoản hiện tại không có quyền Phục vụ (order.write)
            </h2>
            <p className="text-xs font-medium text-slate-600">
              Vai trò hiện tại ({authUser.role}) không được phép nhận gọi món tại bàn.
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => setStaffSwitchOpen(true)}
              className="h-11 rounded-xl bg-[#0066cc] text-sm font-black text-white"
            >
              Đổi nhân viên bằng PIN
            </button>
            <Link
              href="/kds"
              className="flex h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 text-sm font-bold text-slate-800"
            >
              <ChefHat size={16} />
              Mở Màn hình Bếp (/kds)
            </Link>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="h-10 rounded-xl bg-rose-50 text-xs font-bold text-rose-700"
            >
              Đăng xuất
            </button>
          </div>
        </div>
      ) : authUser && hasOrderWrite ? (
        <main className="pb-20">
          {activeTab === "TABLES" && (
            <WaiterFloorMap
              tableStates={tableStates}
              selectedTableId={selectedTableId}
              draftCountByTable={draftCountByTable}
              loadingData={loadingData}
              nowMs={nowMs}
              onSelectTable={(tid) => {
                setSelectedTableId(tid);
                setActiveTab("ORDER");
              }}
              onRefresh={() => void loadData()}
            />
          )}

          {activeTab === "ORDER" && (
            <WaiterOrderSheet
              selectedTable={selectedTable}
              activeOrder={activeOrderForSelectedTable}
              products={products}
              quickNotes={quickNotes}
              draftLines={currentDraftLines}
              submittingOrder={submittingOrder}
              firingItemId={firingItemId}
              onSelectProduct={handleSelectProduct}
              onUpdateDraftQty={(lineKey, nextQty) => {
                if (!selectedTableId) return;
                setDraftsByTable((prev) => {
                  const tableLines = prev[selectedTableId] ?? {};
                  const cur = tableLines[lineKey];
                  if (!cur) return prev;
                  return {
                    ...prev,
                    [selectedTableId]: {
                      ...tableLines,
                      [lineKey]: { ...cur, quantity: nextQty },
                    },
                  };
                });
              }}
              onUpdateDraftNote={(lineKey, note) => {
                if (!selectedTableId) return;
                setDraftsByTable((prev) => {
                  const tableLines = prev[selectedTableId] ?? {};
                  const cur = tableLines[lineKey];
                  if (!cur) return prev;
                  return {
                    ...prev,
                    [selectedTableId]: {
                      ...tableLines,
                      [lineKey]: { ...cur, note },
                    },
                  };
                });
              }}
              onRemoveDraftLine={(lineKey) => {
                if (!selectedTableId) return;
                setDraftsByTable((prev) => {
                  const tableLines = { ...(prev[selectedTableId] ?? {}) };
                  delete tableLines[lineKey];
                  return { ...prev, [selectedTableId]: tableLines };
                });
              }}
              onSendToKitchen={() => void handleSendToKitchen()}
              onFireHeldItem={(item) => void handleFireHeldItem(item)}
              onOpenBillRequest={() => setBillRequestOpen(true)}
              onSwitchToTables={() => setActiveTab("TABLES")}
            />
          )}

          {activeTab === "READY" && (
            <WaiterReadyQueueTab
              readyItems={readyItems}
              pendingQrOrders={pendingQrOrders}
              servingItemId={servingItemId}
              approvingQrId={approvingQrId}
              nowMs={nowMs}
              onMarkServed={handleMarkServed}
              onApproveQrOrder={(oid) => void handleApproveQrOrder(oid)}
            />
          )}
        </main>
      ) : null}

      {/* Fixed Mobile Bottom Navigation Bar */}
      {authUser && hasOrderWrite && (
        <nav
          aria-label="Điều hướng phục vụ"
          className="fixed bottom-0 left-0 right-0 z-40 grid h-16 grid-cols-3 border-t border-slate-200 bg-white shadow-lg"
        >
          <button
            type="button"
            onClick={() => setActiveTab("TABLES")}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-black transition ${
              activeTab === "TABLES" ? "text-[#0066cc] bg-blue-50/50" : "text-slate-600"
            }`}
          >
            <Table2 size={20} />
            <span>Bàn ({tables.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("ORDER")}
            className={`relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-black transition ${
              activeTab === "ORDER" ? "text-[#0066cc] bg-blue-50/50" : "text-slate-600"
            }`}
          >
            <UtensilsCrossed size={20} />
            <span>
              Gọi món
              {currentDraftLines.length > 0 ? ` (+${currentDraftLines.length})` : ""}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("READY")}
            className={`relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-black transition ${
              activeTab === "READY" ? "text-emerald-700 bg-emerald-50/60" : "text-slate-600"
            }`}
          >
            <div className="relative">
              <Utensils size={20} />
              {(readyItems.length > 0 || pendingQrOrders.length > 0) && (
                <span className="absolute -right-2.5 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-600 px-1 text-[10px] font-black text-white">
                  {readyItems.length + pendingQrOrders.length}
                </span>
              )}
            </div>
            <span>Bưng món</span>
          </button>
        </nav>
      )}

      {/* POS Channel PIN Login / Switch */}
      <PosLoginModal
        open={authRequired || staffSwitchOpen}
        canDismiss={!authRequired && Boolean(authUser)}
        branches={branches}
        defaultBranchId={effectiveBranchId}
        onClose={() => setStaffSwitchOpen(false)}
        onLoginSuccess={async () => {
          resetSocketForSession();
          setStaffSwitchOpen(false);
          setAuthRequired(false);
          showToast("success", "Đăng nhập thành công!");
          await loadData();
        }}
      />

      {customizingProduct && (
        <VariantModifierModal
          key={customizingProduct.id}
          product={customizingProduct}
          quickNotes={quickNotes}
          onClose={() => setCustomizingProduct(null)}
          onConfirm={(params) => {
            addDraftLineForTable(params);
            setCustomizingProduct(null);
          }}
        />
      )}

      {selectedTable && (
        <WaiterBillRequestModal
          open={billRequestOpen}
          tableName={selectedTable.name}
          submitting={submittingBillReq}
          onClose={() => setBillRequestOpen(false)}
          onSubmit={(type, note) => void handleSubmitBillRequest(type, note)}
        />
      )}
    </div>
  );
}
