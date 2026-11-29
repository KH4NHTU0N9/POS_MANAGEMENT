import {
  isActiveUnpaidOrder,
  orderHasTable,
  type CourseHoldState,
  type DraftLine,
  type PosAuthUser,
  type PosBranch,
  type PosOrder,
  type PosOrderItem,
  type PosProduct,
  type PosTable,
  type PosVariant,
  type QrServiceRequestType,
  type QuickNoteItem,
  type ToastMessage,
} from "@/components/pos/types";

export type {
  CourseHoldState,
  DraftLine,
  PosAuthUser,
  PosBranch,
  PosOrder,
  PosOrderItem,
  PosProduct,
  PosTable,
  PosVariant,
  QrServiceRequestType,
  QuickNoteItem,
  ToastMessage,
};

export type WaiterTab = "TABLES" | "ORDER" | "READY";

export type WaiterTableVisualStatus =
  | "BILL_REQUESTED"
  | "READY_TO_SERVE"
  | "OCCUPIED"
  | "AVAILABLE";

export type WaiterTableState = {
  table: PosTable;
  visualStatus: WaiterTableVisualStatus;
  orders: PosOrder[];
  primaryOrder: PosOrder | null;
  readyCount: number;
  pendingCount: number;
  totalSpend: number;
  hasPendingQr: boolean;
};

export type WaiterReadyItem = {
  item: PosOrderItem;
  order: PosOrder;
  tableName: string;
  createdAtMs: number;
};

export type WaiterBillRequestType =
  | "REQUEST_BILL_CASH"
  | "REQUEST_BILL_CARD"
  | "REQUEST_BILL_VIETQR";

export type WaiterDraftLine = DraftLine & {
  variant: PosVariant & { product: PosProduct };
};

export function computeWaiterTableVisualStatus(params: {
  table: PosTable;
  orders: PosOrder[];
  billRequestedTableIds: Set<string>;
}): WaiterTableVisualStatus {
  const { table, orders, billRequestedTableIds } = params;
  const activeOrders = orders.filter(
    (o) => orderHasTable(o, table.id) && isActiveUnpaidOrder(o),
  );
  if (billRequestedTableIds.has(table.id) && (table.status === "OCCUPIED" || activeOrders.length > 0)) {
    return "BILL_REQUESTED";
  }
  const hasReady = activeOrders.some((o) =>
    (o.items ?? []).some((i) => i.status === "READY" && i.holdState !== "HELD"),
  );
  if (hasReady) return "READY_TO_SERVE";
  if (table.status === "OCCUPIED" || activeOrders.length > 0) return "OCCUPIED";
  return "AVAILABLE";
}

export function buildWaiterTableStates(params: {
  tables: PosTable[];
  orders: PosOrder[];
  billRequestedTableIds: Set<string>;
}): WaiterTableState[] {
  const { tables, orders, billRequestedTableIds } = params;
  return tables.map((table) => {
    const activeOrders = orders.filter(
      (o) => orderHasTable(o, table.id) && isActiveUnpaidOrder(o),
    );
    const primaryOrder =
      activeOrders.find((o) => !o.splitParentOrderId) ?? activeOrders[0] ?? null;

    let readyCount = 0;
    let pendingCount = 0;
    let totalSpend = 0;
    let hasPendingQr = false;

    for (const ord of activeOrders) {
      totalSpend += ord.totalAmount;
      if (ord.qrApprovedAt === null && !ord.userId) {
        hasPendingQr = true;
      }
      for (const it of ord.items ?? []) {
        if (it.status === "CANCELLED") continue;
        if (it.status === "READY" && it.holdState !== "HELD") readyCount += 1;
        else if (it.status === "PENDING" || it.status === "PREPARING") pendingCount += 1;
      }
    }

    const visualStatus = computeWaiterTableVisualStatus({
      table,
      orders: activeOrders,
      billRequestedTableIds,
    });

    return {
      table,
      visualStatus,
      orders: activeOrders,
      primaryOrder,
      readyCount,
      pendingCount,
      totalSpend,
      hasPendingQr,
    };
  });
}

export function buildWaiterReadyItems(orders: PosOrder[]): WaiterReadyItem[] {
  const list: WaiterReadyItem[] = [];
  for (const order of orders) {
    if (!isActiveUnpaidOrder(order)) continue;
    // Waiter pickup shows approved active orders
    if (order.qrApprovedAt === null && !order.userId) continue;
    const tableName = order.displayTableName ?? order.table?.name ?? "Mang đi";
    const createdAtMs = new Date(order.createdAt).getTime() || 0;
    for (const item of order.items ?? []) {
      if (item.status === "READY" && item.holdState !== "HELD") {
        list.push({ item, order, tableName, createdAtMs });
      }
    }
  }
  return list.sort((a, b) => a.createdAtMs - b.createdAtMs);
}
