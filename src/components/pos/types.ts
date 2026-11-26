import {
  computeDiscount,
  computeOrderPricing,
  sanitizeAmount,
  sanitizeQty,
  type DiscountInput,
  type OrderPricingResult,
  type PricingLineInput,
} from "@/lib/pos/pricing";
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

export type PosProduct = {
  id: string;
  name: string;
  description?: string | null;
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
  name: string;
  phone: string;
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
  type: QrServiceRequestType;
  note: string | null;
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
      discount?: DiscountInput;
      note?: string;
      course?: number;
      holdState?: CourseHoldState;
      seatLabel?: string;
      modifiers?: Array<{ modifierOptionId: string; qty: number }>;
    }>;
  };
};

