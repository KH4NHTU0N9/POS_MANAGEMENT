import {
  computeDiscount,
  computeOrderPricing,
  sanitizeAmount,
  sanitizeQty,
  type DiscountInput,
  type OrderPricingResult,
  type PricingLineInput,
} from "@/lib/pos/pricing";
import { calculateTimedServiceCharge } from "@/lib/pos/timed-service";
import {
  evaluateOrderPromotions,
  type AppliedPromotion,
  type PromotionCart,
} from "@/lib/enterprise/promotions";
import { toNumber } from "@/lib/format";

export type SaleMode = "DINE_IN" | "TAKE_AWAY" | "DELIVERY";
export type PaymentMethod =
  | "CASH"
  | "CARD"
  | "TRANSFER"
  | "VIETQR"
  | "MOMO"
  | "VNPAY"
  | "APPLE_PAY"
  | "DEBT"
  | "OTHER";
export type CourseHoldState = "NONE" | "HELD" | "FIRED";
export type ItemStatus = "PENDING" | "PREPARING" | "READY" | "SERVED" | "CANCELLED";
export type OrderStatus = "PENDING" | "PREPARING" | "SERVED" | "COMPLETED" | "CANCELLED";
export type PayStatus = "UNPAID" | "PARTIAL" | "PAID";
export type MobilePanel = "TABLES" | "MENU" | "CART";
export type BillPrintType = "PRE_BILL" | "RECEIPT" | "REPRINT" | "KITCHEN_VOID";
export type CashDrawerEventType = "OPEN_SALE" | "NO_SALE" | "PAY_IN" | "PAY_OUT" | "CASH_DROP";
export type OverrideAction =
  | "DISCOUNT_OVERRIDE"
  | "ITEM_VOID"
  | "PRICE_OVERRIDE"
  | "PAID_REFUND"
  | "NO_SALE_DRAWER"
  | "REPRINT_OVERRIDE"
  | "CANCEL_ORDER";

export type PosTable = {
  id: string;
  name: string;
  group?: string;
  capacity?: number;
  status: "AVAILABLE" | "OCCUPIED";
  qrToken: string;
  qrVersion?: number;
};

export type PosVariant = {
  id: string;
  name: string | null;
  price: number;
  sku: string;
  isAvailable?: boolean;
};

export type PosModifierOption = {
  id: string;
  name: string;
  extraPrice: number;
  isAvailable?: boolean;
  isDefault?: boolean;
};

export type PosModifierGroup = {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: PosModifierOption[];
};

export type ProductType = "STANDARD" | "COMBO" | "TIMED_SERVICE";

export type PosProduct = {
  id: string;
  name: string;
  imageUrl?: string | null;
  description?: string | null;
  unit?: string;
  allowDecimalQty?: boolean;
  isOpenPrice?: boolean;
  productType?: ProductType;
  billingUnitMinutes?: number | null;
  hourlyRate?: number | null;
  minChargeMinutes?: number | null;
  roundingMinutes?: number | null;
  category: string;
  categoryId?: string;
  taxCategoryId?: string;
  taxRate?: number;
  price: number;
  station?: "HOT" | "COLD" | "BAR";
  kitchenStation?: "HOT" | "COLD" | "BAR";
  variants: PosVariant[];
  modifierGroups?: PosModifierGroup[];
};

export type QuickNoteItem = {
  id: string;
  branchId: string | null;
  categoryId: string | null;
  label: string;
  sortOrder: number;
  isActive: boolean;
  category?: { id: string; name: string } | null;
};

export type PosLinkedTable = {
  id: string;
  name: string;
  group: string;
  capacity: number;
  isPrimary: boolean;
};

export type ReservationStatus = "PENDING" | "CONFIRMED" | "SEATED" | "CANCELLED" | "NO_SHOW";

export type PosReservation = {
  id: string;
  branchId: string;
  code: string;
  customerId: string | null;
  customerName: string;
  customerPhone: string;
  guestCount: number;
  adultsCount?: number;
  childrenCount?: number;
  reservedAt: string;
  endsAt: string;
  durationMinutes: number;
  tableId: string | null;
  status: ReservationStatus;
  depositAmount: number;
  depositMethod: PaymentMethod | null;
  preOrderItems: Array<{ variantId: string; qty: number; note: string | null }>;
  note: string | null;
  orderId: string | null;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  isOverdue: boolean;
  isAlerting: boolean;
  table: {
    id: string;
    name: string;
    group: string;
    capacity: number;
    status: "AVAILABLE" | "OCCUPIED";
  } | null;
  customer: {
    id: string;
    code: string | null;
    name: string;
    phone: string | null;
    group: string;
    points: number;
  } | null;
  order: {
    id: string;
    status: string;
    paymentStatus: string;
    totalAmount: number;
    tableId: string | null;
    createdAt: string;
  } | null;
  createdBy: { id: string; name: string } | null;
};

export type DisplayItemPayload = {
  name: string;
  variantName?: string | null;
  quantity: number;
  unit?: string;
  unitPrice: number;
  lineTotal: number;
  note?: string | null;
};

export type DisplayStateClientPayload = {
  mode: "IDLE" | "CART" | "PAYMENT" | "PAID";
  branchName?: string;
  tableName?: string | null;
  orderCode?: string | null;
  customerName?: string | null;
  items: DisplayItemPayload[];
  subtotal: number;
  discount: number;
  pointsDiscount: number;
  serviceCharge: number;
  tax: number;
  totalAmount: number;
  paidAmount?: number;
  changeAmount?: number;
  qrUrl?: string | null;
  bankAccountLabel?: string | null;
  paymentRef?: string | null;
  updatedAt?: string;
};

export type OrderItemModifierSnapshot = {
  id: string;
  modifierOptionId?: string | null;
  nameSnapshot: string;
  extraPriceSnapshot: number;
};

export type PosOrderItem = {
  id: string;
  variantId?: string;
  quantity: number;
  unitPrice?: number;
  status: ItemStatus | string;
  note?: string | null;
  course?: number;
  holdState?: CourseHoldState;
  firedAt?: string | null;
  seatLabel?: string | null;
  isTimedService?: boolean;
  startedAt?: string | null;
  endedAt?: string | null;
  pausedAt?: string | null;
  pausedSeconds?: number;
  servedByUserId?: string | null;
  voidReasonId?: string | null;
  voidReason?: { code: string; label: string } | null;
  voidedByUserId?: string | null;
  voidedAt?: string | null;
  itemModifiers?: OrderItemModifierSnapshot[];
  modifiers?: unknown;
  variant: PosVariant & {
    product: {
      id: string;
      name: string;
      unit?: string;
      allowDecimalQty?: boolean;
      isOpenPrice?: boolean;
      productType?: ProductType;
      billingUnitMinutes?: number | null;
      hourlyRate?: number | null;
      minChargeMinutes?: number | null;
      roundingMinutes?: number | null;
      categoryId?: string;
      taxCategoryId?: string;
      kitchenStation?: "HOT" | "COLD" | "BAR";
      station?: "HOT" | "COLD" | "BAR";
    };
  };
};

export type PosOrderPayment = {
  id: string;
  provider: string;
  status: string;
  amount: number;
  createdAt: string;
};

export type PosOrderPricingSnapshot = {
  subtotal?: number;
  lineDiscountTotal?: number;
  promotionDiscount?: number;
  orderDiscountAmount?: number;
  totalDiscount?: number;
  serviceChargeRate?: number;
  serviceChargeAmount?: number;
  surcharge?: number;
  taxInclusive?: boolean;
  taxableAmount?: number;
  taxTotal?: number;
  totalTax?: number;
  taxBreakdown?: Array<{ rate: number; taxableAmount: number; taxAmount: number }>;
  grandTotal?: number;
  totalAmount?: number;
  promoCode?: string | null;
  orderDiscount?: DiscountInput;
  appliedPromotions?: AppliedPromotion[];
  splitMode?: "BY_ITEMS" | "EQUAL";
  splitRatio?: {
    numerator: number;
    denominator: number;
    splitIndex: number;
    splitCount: number;
  };
};

export type PosOrder = {
  id: string;
  branchId?: string;
  tableId: string | null;
  userId?: string | null;
  channel?: SaleMode;
  status: OrderStatus | string;
  paymentStatus: PayStatus | string;
  paymentMethod?: string | null;
  totalAmount: number;
  debtAmount?: number;
  pointsRedeemed?: number;
  pointsDiscount?: number;
  guestCount?: number;
  note?: string | null;
  version?: number;
  shiftId?: string | null;
  qrApprovedAt?: string | null;
  qrApprovedById?: string | null;
  mergedIntoOrderId?: string | null;
  splitParentOrderId?: string | null;
  createdAt: string;
  items: PosOrderItem[];
  table: PosTable | null;
  linkedTables?: PosLinkedTable[];
  displayTableName?: string | null;
  customer?: {
    id: string;
    name: string;
    phone?: string | null;
    group?: string;
    points?: number;
    debt?: number;
  } | null;
  pricing?: PosOrderPricingSnapshot | null;
  payments?: PosOrderPayment[];
};

export type PosCustomer = {
  id: string;
  code?: string | null;
  name: string;
  phone: string;
  customerType?: string;
  taxCode?: string | null;
  group: string;
  points: number;
  debt: number;
};

export type PosBranch = {
  id: string;
  name: string;
  taxRate?: number;
  serviceChargeRate?: number;
  currency?: string;
};

export type PosAuthUser = {
  id: string;
  name?: string | null;
  email: string | null;
  phone: string | null;
  branchId: string | null;
  role: string;
  permissions?: string[];
};

export type PosSessionSettings = {
  taxInclusive: boolean;
  vatMode?: string;
  vatRate?: number;
  serviceChargeRate: number;
  serviceChargeTaxRate: number;
  qrRequireStaffApproval: boolean;
  maxPreBillPrints: number;
  discountOverrideThresholdPct: number;
  allowMixedPayment?: boolean;
  autoCloseOnQrPaid?: boolean;
  autoKds?: boolean;
  allowNegativeStock: boolean;
};

export type PosPromotion = {
  id: string;
  code: string;
  name: string;
  scope?: string;
  discountType?: string;
  discountValue?: number;
  stackingRule?: string;
  priority?: number;
  startDate?: string | null;
  endDate?: string | null;
  autoApply?: boolean;
  rules: unknown;
};

export type PosVoidReason = {
  id: string;
  branchId?: string | null;
  code: string;
  label: string;
  restoresInventory: boolean;
  requiresManagerPin: boolean;
};

export type PosDrawerEvent = {
  id: string;
  shiftId: string;
  branchId: string;
  userId: string;
  user?: { id: string; name: string } | null;
  type: CashDrawerEventType;
  reason: string | null;
  approvedByUserId: string | null;
  approvedBy?: { id: string; name: string } | null;
  amount: number | null;
  createdAt: string;
};

export type PosShiftTenderSummary = {
  openingFloat: number;
  cashSalesTotal: number;
  nonCashSalesTotal: number;
  totalSales: number;
  cashRefundTotal: number;
  nonCashRefundTotal: number;
  payInTotal: number;
  payOutTotal: number;
  cashDropTotal: number;
  noSaleCount: number;
  paymentCount: number;
  legacyOrderCount: number;
  expectedCash: number;
  byTender: Record<string, number>;
  refundsByTender: Record<string, number>;
  computedAt: string;
};

export type PosShift = {
  id: string;
  branchId?: string;
  status: "OPEN" | "CLOSED" | "REVIEWED";
  openingFloat: number;
  openedAt: string;
  closedAt?: string | null;
  openedByUserId?: string;
  closedByUserId?: string | null;
  openedBy?: { id: string; name: string; phone?: string | null } | null;
  closedBy?: { id: string; name: string; phone?: string | null } | null;
  notes?: string | null;
  expectedCash?: number | null;
  countedCash?: number | null;
  cashVariance?: number | null;
  tenderSummary?: PosShiftTenderSummary | null;
  drawerEvents?: PosDrawerEvent[];
};

export type PosSessionContext = {
  branch: {
    id: string;
    name: string;
    timezone?: string;
    currency?: string;
    taxRate: number;
    serviceChargeRate: number;
  };
  user: {
    id: string;
    role: string;
    permissions: string[];
  };
  settings: PosSessionSettings;
  taxRules: Record<string, number>;
  activePromotions: PosPromotion[];
  voidReasons: PosVoidReason[];
  activeShift: PosShift | null;
};

export type DraftLine = {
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

export type ResolvedDraftLine = DraftLine & {
  variant: PosVariant & { product: PosProduct };
};

export type DraftSale = {
  id: string;
  name: string;
  tableId: string | null;
  mode: SaleMode;
  customerId: string | null;
  guestCount: number;
  note: string;
  discountType: "VND" | "PERCENT";
  discountValue: number;
  surcharge: number;
  promoCode: string;
  autoKitchen: boolean;
  linkedOrderId: string | null;
  lines: Record<string, DraftLine>;
};

export type QrServiceRequestType =
  | "CALL_WAITER"
  | "REQUEST_BILL_CASH"
  | "REQUEST_BILL_CARD"
  | "REQUEST_BILL_VIETQR";

export type QrServiceRequestAlert = {
  id: string;
  tableId: string;
  tableName: string;
  group?: string;
  orderId?: string | null;
  type: QrServiceRequestType;
  note: string | null;
  source?: "QR" | "WAITER";
  requestedByName?: string | null;
  createdAt: string;
};

export type OfflineQueuedOrder = {
  queuedId: string;
  idempotencyKey: string;
  queuedAt: string;
  label: string;
  targetOrderId?: string | null;
  expectedVersion?: number;
  lastError?: string | null;
  payload: {
    branchId?: string | null;
    tableId: string | null;
    channel: SaleMode;
    customerId: string | null;
    guestCount: number;
    note?: string;
    promoCode?: string | null;
    orderDiscount?: DiscountInput;
    surcharge?: number;
    items: Array<{
      variantId: string;
      quantity: number;
      unitPrice?: number;
      discount?: DiscountInput;
      note?: string;
      course?: number;
      holdState?: CourseHoldState;
      seatLabel?: string;
      modifiers?: Array<{ modifierOptionId: string; qty: number }>;
    }>;
  };
};

export type ToastMessage = {
  type: "success" | "error" | "info";
  text: string;
};

export type OverridePromptRequest = {
  action: OverrideAction;
  resourceType: string;
  resourceId: string;
  params?: Record<string, unknown>;
  title: string;
  description: string;
  defaultReason?: string;
  branchId?: string;
  onApproved: (
    overrideToken: string,
    approvedBy: { id: string; name: string; role: string },
  ) => void | Promise<void>;
};

export type PrintBillMeta = {
  orderId: string;
  mode?: "BILL" | "KITCHEN_DOCKET" | "KITCHEN_VOID" | "TABLE_TRANSFER";
  printType?: BillPrintType;
  paidAmount?: number;
  changeAmount?: number;
  subtotal?: number;
  promotionDiscount?: number;
  pointsDiscount?: number;
  discount?: number;
  serviceCharge?: number;
  surcharge?: number;
  tax?: number;
  taxInclusive?: boolean;
  hasUnsavedDraftChanges?: boolean;
  voidReasonLabel?: string;
  fromTableName?: string;
  toTableName?: string;
  customItems?: Array<{
    name: string;
    quantity: number;
    price: number;
    note?: string | null;
    course?: number;
    holdState?: CourseHoldState;
    seatLabel?: string | null;
    station?: string;
  }>;
};

export const OFFLINE_QUEUE_KEY = "krinnt_pos_offline_queue_v2";

export const WALKIN_CUSTOMER: PosCustomer = {
  id: "walkin",
  name: "Khách lẻ",
  phone: "",
  group: "Thường",
  points: 0,
  debt: 0,
};

export const DEFAULT_SESSION_SETTINGS: PosSessionSettings = {
  taxInclusive: false,
  vatMode: "EXCLUSIVE",
  vatRate: 0.08,
  serviceChargeRate: 0,
  serviceChargeTaxRate: 0,
  qrRequireStaffApproval: true,
  maxPreBillPrints: 2,
  discountOverrideThresholdPct: 10,
  allowMixedPayment: true,
  autoCloseOnQrPaid: false,
  autoKds: true,
  allowNegativeStock: false,
};

export function createInitialDraft(id: string, index: number): DraftSale {
  return {
    id,
    name: `Phiếu ${index}`,
    tableId: null,
    mode: "DINE_IN",
    customerId: WALKIN_CUSTOMER.id,
    guestCount: 1,
    note: "",
    discountType: "VND",
    discountValue: 0,
    surcharge: 0,
    promoCode: "",
    autoKitchen: true,
    linkedOrderId: null,
    lines: {},
  };
}

export function formatQty(qty: number): string {
  const safe = toNumber(qty, 0);
  if (!Number.isFinite(safe)) return "0";
  if (Number.isInteger(safe)) return String(safe);
  return Number(safe.toFixed(3)).toString();
}

export function orderHasTable(order: PosOrder, tableId: string): boolean {
  if (order.tableId === tableId) return true;
  return Boolean(order.linkedTables?.some((lt) => lt.id === tableId));
}

export function makeLineKey(
  variantId: string,
  modifierOptionIds: string[],
  options?: {
    note?: string;
    course?: number;
    holdState?: CourseHoldState;
    seatLabel?: string;
    customUnitPrice?: number;
    uniqueSuffix?: string;
  },
): string {
  const mods = modifierOptionIds.length > 0 ? [...modifierOptionIds].sort().join(",") : "";
  const note = (options?.note ?? "").trim().toLowerCase();
  const course = options?.course ?? 1;
  const hold = options?.holdState ?? "NONE";
  const seat = (options?.seatLabel ?? "").trim().toLowerCase();
  const priceTag =
    options?.customUnitPrice !== undefined && Number.isFinite(options.customUnitPrice)
      ? `::p${Math.round(options.customUnitPrice)}`
      : "";
  const suffix = options?.uniqueSuffix ? `::${options.uniqueSuffix}` : "";
  return `${variantId}::m[${mods}]::c${course}::h${hold}::s[${seat}]::n[${note}]${priceTag}${suffix}`;
}

export function parseNonNegativeNumber(raw: string): number {
  if (raw.trim() === "") return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return parsed;
}

export function extractApiError(body: unknown, fallback: string): string {
  if (!body || typeof body !== "object") return fallback;
  const record = body as { error?: unknown; message?: unknown };
  if (typeof record.error === "string" && record.error.trim()) return record.error;
  if (record.error && typeof record.error === "object") {
    const nested = record.error as { message?: unknown };
    if (typeof nested.message === "string" && nested.message.trim()) return nested.message;
  }
  if (typeof record.message === "string" && record.message.trim()) return record.message;
  return fallback;
}

export function extractApiCode(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const record = body as { code?: unknown; error?: unknown };
  if (typeof record.code === "string" && record.code.trim()) return record.code;
  if (record.error && typeof record.error === "object") {
    const nested = record.error as { code?: unknown };
    if (typeof nested.code === "string" && nested.code.trim()) return nested.code;
  }
  return null;
}

export function getOrderLocationLabel(
  order: PosOrder | null | undefined,
  draftMode?: SaleMode,
): string {
  if (order?.displayTableName) return order.displayTableName;
  if (order?.table?.name) return order.table.name;
  const channel = order?.channel ?? draftMode;
  if (channel === "TAKE_AWAY") return "Mang đi";
  if (channel === "DELIVERY") return "Giao hàng";
  return "Tại quầy";
}

export function isActiveUnpaidOrder(order: PosOrder): boolean {
  return (
    order.paymentStatus !== "PAID" &&
    order.status !== "CANCELLED" &&
    order.status !== "COMPLETED"
  );
}

export function isUnapprovedQrOrder(order: PosOrder): boolean {
  return (
    isActiveUnpaidOrder(order) &&
    order.qrApprovedAt === null &&
    !order.userId
  );
}

export function readOfflineQueue(): OfflineQueuedOrder[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(OFFLINE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineQueuedOrder[]) : [];
  } catch {
    return [];
  }
}

export function writeOfflineQueue(queue: OfflineQueuedOrder[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch {
    // Ignore storage quota errors
  }
}

export function createClientUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function formatElapsedTimer(isoDate: string, nowMs: number): string {
  const created = new Date(isoDate).getTime();
  if (!Number.isFinite(created)) return "0p";
  const diffSec = Math.max(0, Math.floor((nowMs - created) / 1000));
  if (diffSec < 3600) {
    const mins = Math.floor(diffSec / 60);
    const secs = diffSec % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  return `${hrs}g${String(mins).padStart(2, "0")}p`;
}

export function playPaymentChime(): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const notes = [880, 1318.51]; // A5 -> E6 crisp "ting-ting"
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.38);
    });

    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 800);
  } catch {
    // Audio playback blocked or unavailable
  }
}

export function extractOrderItemDiscount(modifiers: unknown): DiscountInput {
  if (!modifiers || typeof modifiers !== "object" || Array.isArray(modifiers)) {
    return { type: "NONE" };
  }
  const pricing = (modifiers as { pricing?: unknown }).pricing;
  if (!pricing || typeof pricing !== "object") return { type: "NONE" };
  const raw = (pricing as { discount?: unknown }).discount;
  if (!raw || typeof raw !== "object") return { type: "NONE" };
  const rec = raw as { type?: unknown; value?: unknown };
  if (rec.type === "PERCENT" && typeof rec.value === "number" && Number.isFinite(rec.value)) {
    return { type: "PERCENT", value: Math.max(0, Math.min(100, rec.value)) };
  }
  if (rec.type === "AMOUNT" && typeof rec.value === "number" && Number.isFinite(rec.value)) {
    return { type: "AMOUNT", value: Math.max(0, rec.value) };
  }
  return { type: "NONE" };
}

export function buildDraftDiscountInput(draft: DraftSale | undefined): DiscountInput {
  if (!draft) return { type: "NONE" };
  const rawVal = Math.max(0, toNumber(draft.discountValue, 0));
  if (rawVal <= 0) return { type: "NONE" };
  if (draft.discountType === "PERCENT") {
    return { type: "PERCENT", value: Math.min(100, rawVal) };
  }
  return { type: "AMOUNT", value: Math.round(rawVal) };
}

export type OrderPricingPreviewResult = {
  pricing: OrderPricingResult;
  appliedPromotions: AppliedPromotion[];
  promoCode: string | null;
};

/**
 * Browser-safe unified order pricing preview using `computeOrderPricing` from `@/lib/pos/pricing`
 * and `evaluateOrderPromotions` from `@/lib/enterprise/promotions`.
 * Mirrors server `calculateOrderTotalsInTx` to the exact VND!
 */
export function buildOrderPricingPreview(params: {
  existingOrder: PosOrder | null;
  draftLines: ResolvedDraftLine[];
  draft: DraftSale | undefined;
  branchId: string;
  taxRules: Record<string, number>;
  fallbackTaxRate: number;
  settings: PosSessionSettings;
  activePromotions: PosPromotion[];
  customerGroup?: string | null;
  variantLookup: Map<string, PosVariant & { product: PosProduct }>;
  nowMs?: number;
}): OrderPricingPreviewResult {
  const {
    existingOrder,
    draftLines,
    draft,
    branchId,
    taxRules,
    fallbackTaxRate,
    settings,
    activePromotions,
    customerGroup,
    variantLookup,
    nowMs,
  } = params;

  const effectiveNowMs =
    typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
  const hasTaxRules = Object.keys(taxRules).length > 0;

  const resolveTaxRate = (taxCategoryId?: string, productTaxRate?: number): number => {
    if (taxCategoryId && hasTaxRules) {
      return toNumber(taxRules[taxCategoryId], 0);
    }
    if (productTaxRate !== undefined && Number.isFinite(productTaxRate)) {
      return Math.max(0, productTaxRate);
    }
    return Math.max(0, fallbackTaxRate);
  };

  const pricingLines: PricingLineInput[] = [];
  const promoCartItems: PromotionCart["items"] = [];
  let postLineDiscountTotal = 0;

  // 1. Existing non-cancelled items on active server order
  if (existingOrder) {
    for (const item of existingOrder.items ?? []) {
      if (item.status === "CANCELLED") continue;
      const qty = sanitizeQty(item.quantity);
      if (qty <= 0) continue;
      const lookupVariant = item.variantId ? variantLookup.get(item.variantId) : undefined;
      const isTimed = Boolean(
        item.isTimedService ||
          item.variant?.product?.productType === "TIMED_SERVICE" ||
          lookupVariant?.product.productType === "TIMED_SERVICE",
      );

      let unitPrice: number;
      if (isTimed) {
        const prod = item.variant?.product;
        const fallbackProd = lookupVariant?.product;
        const hourlyRate =
          prod?.hourlyRate !== null && prod?.hourlyRate !== undefined
            ? Math.max(0, toNumber(prod.hourlyRate, 0))
            : fallbackProd?.hourlyRate !== null && fallbackProd?.hourlyRate !== undefined
              ? Math.max(0, toNumber(fallbackProd.hourlyRate, 0))
              : Math.max(0, toNumber(lookupVariant?.price, 0));
        const modExtra = Array.isArray(item.itemModifiers)
          ? item.itemModifiers.reduce(
              (sum, m) => sum + Math.max(0, toNumber(m.extraPriceSnapshot, 0)),
              0,
            )
          : 0;
        const charge = calculateTimedServiceCharge({
          startedAt: item.startedAt ?? null,
          endedAt: item.endedAt ?? null,
          pausedAt: item.pausedAt ?? null,
          pausedSeconds: item.pausedSeconds ?? 0,
          hourlyRate,
          billingUnitMinutes:
            prod?.billingUnitMinutes ?? fallbackProd?.billingUnitMinutes ?? null,
          minChargeMinutes:
            prod?.minChargeMinutes ?? fallbackProd?.minChargeMinutes ?? null,
          roundingMinutes:
            prod?.roundingMinutes ?? fallbackProd?.roundingMinutes ?? null,
          now: effectiveNowMs,
        });
        unitPrice = charge.totalAmount + modExtra;
      } else {
        unitPrice = Math.max(0, toNumber(item.unitPrice ?? item.variant?.price, 0));
      }

      const discount = extractOrderItemDiscount(item.modifiers);
      const taxCatId =
        item.variant?.product?.taxCategoryId ?? lookupVariant?.product.taxCategoryId;
      const taxRate = resolveTaxRate(taxCatId, lookupVariant?.product.taxRate);

      pricingLines.push({ qty, unitPrice, discount, taxRate });

      const baseAmount = Math.round(qty * sanitizeAmount(unitPrice));
      const lineDisc = Math.min(baseAmount, computeDiscount(baseAmount, discount));
      const lineNet = Math.max(0, baseAmount - lineDisc);
      postLineDiscountTotal += lineNet;

      promoCartItems.push({
        price: qty > 0 ? lineNet / qty : 0,
        quantity: qty,
        product: {
          categoryId:
            item.variant?.product?.categoryId ?? lookupVariant?.product.categoryId ?? "",
        },
      });
    }
  }

  // 2. Unsent draft lines
  for (const line of draftLines) {
    const qty = sanitizeQty(line.quantity);
    if (qty <= 0) continue;
    const isTimedDraft = line.variant.product.productType === "TIMED_SERVICE";
    const baseUnitPrice = isTimedDraft
      ? 0
      : line.customUnitPrice !== undefined && Number.isFinite(line.customUnitPrice)
        ? Math.max(0, line.customUnitPrice)
        : Math.max(0, toNumber(line.variant.price, 0));
    const unitPrice = baseUnitPrice + Math.max(0, toNumber(line.modifierExtraPrice, 0));
    const discount: DiscountInput =
      line.discount > 0
        ? { type: "AMOUNT", value: Math.round(line.discount * qty) }
        : { type: "NONE" };
    const taxRate = resolveTaxRate(
      line.variant.product.taxCategoryId,
      line.variant.product.taxRate,
    );

    pricingLines.push({ qty, unitPrice, discount, taxRate });

    const baseAmount = Math.round(qty * sanitizeAmount(unitPrice));
    const lineDisc = Math.min(baseAmount, computeDiscount(baseAmount, discount));
    const lineNet = Math.max(0, baseAmount - lineDisc);
    postLineDiscountTotal += lineNet;

    promoCartItems.push({
      price: qty > 0 ? lineNet / qty : 0,
      quantity: qty,
      product: {
        categoryId: line.variant.product.categoryId ?? "",
      },
    });
  }

  // 3. Evaluate promotions identically to server
  const requestedPromoCode = draft?.promoCode?.trim() || null;
  const promoResolution = evaluateOrderPromotions(
    {
      subtotal: postLineDiscountTotal,
      branchId,
      customerTier: customerGroup ?? null,
      items: promoCartItems,
    },
    activePromotions,
    {
      promoCode: requestedPromoCode,
      strictPromoCode: false,
    },
  );

  // 4. Manual order discount & surcharge
  const orderDiscount = buildDraftDiscountInput(draft);
  const surcharge = Math.max(0, Math.round(toNumber(draft?.surcharge, 0)));

  const pricing = computeOrderPricing({
    lines: pricingLines,
    promotionDiscount: promoResolution.promotionDiscount,
    orderDiscount,
    serviceChargeRate: settings.serviceChargeRate,
    serviceChargeTaxRate: settings.serviceChargeTaxRate,
    taxInclusive: settings.taxInclusive,
    surcharge,
  });

  return {
    pricing,
    appliedPromotions: promoResolution.appliedPromotions,
    promoCode: promoResolution.promoCode,
  };
}

export type PosShortcutAction =
  | "OPEN_RESERVATIONS"
  | "CYCLE_MODE"
  | "FOCUS_MENU_SEARCH"
  | "FOCUS_CUSTOMER_SEARCH"
  | "FOCUS_DISCOUNT"
  | "TOGGLE_SHIFT"
  | "FAST_CHECKOUT"
  | "OPEN_CHECKOUT"
  | "SEND_TO_KITCHEN"
  | "NEW_DRAFT_OR_HOME"
  | "SWITCH_PANEL_TABLES_MENU"
  | "TOGGLE_SHORTCUT_HELP"
  | "CLOSE_MODAL";

export function isTypingTargetElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: unknown; isContentEditable?: unknown };
  if (el.isContentEditable === true) return true;
  if (typeof el.tagName !== "string") return false;
  const tag = el.tagName.toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function resolvePosShortcutAction(params: {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  isTypingTarget: boolean;
  authRequired: boolean;
  hasBlockingModal: boolean;
}): PosShortcutAction | null {
  if (params.altKey && params.key === "1" && !params.ctrlKey && !params.metaKey) {
    return "SWITCH_PANEL_TABLES_MENU";
  }
  if (params.ctrlKey || params.metaKey || params.altKey) return null;

  if (params.key === "Escape") return "CLOSE_MODAL";
  if (params.key === "?" || (params.key === "/" && params.shiftKey)) {
    return params.isTypingTarget ? null : "TOGGLE_SHORTCUT_HELP";
  }

  if (params.authRequired) return null;

  if (params.key === "F7") return "TOGGLE_SHIFT";
  if (params.hasBlockingModal) return null;

  switch (params.key) {
    case "F1":
      return "OPEN_RESERVATIONS";
    case "F2":
      return "CYCLE_MODE";
    case "F3":
      return "FOCUS_MENU_SEARCH";
    case "F4":
      return "FOCUS_CUSTOMER_SEARCH";
    case "F6":
      return "FOCUS_DISCOUNT";
    case "F8":
      return "FAST_CHECKOUT";
    case "F9":
      return "OPEN_CHECKOUT";
    case "F10":
      return "SEND_TO_KITCHEN";
    case "Home":
      return params.isTypingTarget ? null : "NEW_DRAFT_OR_HOME";
    default:
      return null;
  }
}

export function normalizeIncomingServiceRequest(
  payload: {
    id?: string;
    tableId?: string;
    tableName?: string;
    group?: string;
    orderId?: string | null;
    type?: QrServiceRequestType;
    note?: string | null;
    source?: "QR" | "WAITER";
    requestedByName?: string | null;
    createdAt?: string;
  } | null | undefined,
  defaultSource: "QR" | "WAITER" = "QR",
): QrServiceRequestAlert | null {
  if (!payload?.tableId || !payload.type) return null;
  const createdAt = payload.createdAt ?? new Date().toISOString();
  const id =
    payload.id && payload.id.trim().length > 0
      ? payload.id.trim()
      : `${payload.tableId}-${payload.type}-${createdAt}`;
  return {
    id,
    tableId: payload.tableId,
    tableName: payload.tableName ?? "Bàn",
    group: payload.group,
    orderId: payload.orderId ?? null,
    type: payload.type,
    note: payload.note ?? null,
    source: payload.source ?? defaultSource,
    requestedByName: payload.requestedByName ?? null,
    createdAt,
  };
}

export function upsertServiceRequestAlerts(
  prev: QrServiceRequestAlert[],
  incoming: QrServiceRequestAlert,
): QrServiceRequestAlert[] {
  const dedupKey = `${incoming.tableId}-${incoming.type}-${incoming.createdAt}`;
  const filtered = prev.filter(
    (item) =>
      item.id !== incoming.id &&
      `${item.tableId}-${item.type}-${item.createdAt}` !== dedupKey,
  );
  return [incoming, ...filtered].slice(0, 30);
}
