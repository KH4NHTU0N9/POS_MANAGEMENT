import {
  CashEntryStatus,
  CashEntryType,
  CourseHoldState,
  KitchenStation,
  OrderStatus,
  PayStatus,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  Prisma,
  SaleChannel,
  TableStatus,
  TransactionType,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getSessionCookie } from "@/lib/auth/cookies";
import { verifyQrSession, type QrSessionPayload } from "@/lib/auth/qr-token";
import { can, type Permission } from "@/lib/auth/rbac";
import { AuthError, requireAuth, type AuthContext } from "@/lib/auth/session";
import { restoreInventory } from "@/lib/enterprise/inventory";
import { resolvePricesMap } from "@/lib/enterprise/pricing";
import type { AppliedPromotion } from "@/lib/enterprise/promotions";
import { getVnDateKey, toNumber } from "@/lib/format";
import {
  calculateOrderTotalsInTx,
  DiscountSchema,
  getTaxRateMapInTx,
  loadActiveBranchPromotionsInTx,
  loadBranchPricingConfigInTx,
  parseDiscountSafe,
  PROMO_INVALID_OR_INELIGIBLE,
  PromotionCodeError,
  resolveBranchPricingSettings,
  resolvePricesMapInTx,
  type DbTx,
  type OrderPricingOverrides,
} from "@/lib/pos/order-pricing";
import type { DiscountInput, OrderPricingResult } from "@/lib/pos/pricing";
import { emitBranchEvent, emitOrderEvent, emitTableEvent } from "@/lib/realtime";

export {
  calculateOrderTotalsInTx,
  DiscountSchema,
  getTaxRateMapInTx,
  loadActiveBranchPromotionsInTx,
  loadBranchPricingConfigInTx,
  PROMO_INVALID_OR_INELIGIBLE,
  PromotionCodeError,
  resolveBranchPricingSettings,
  resolvePricesMapInTx,
  type DbTx,
  type OrderPricingOverrides,
};

export const ORDER_FULL_INCLUDE = {
  table: {
    select: {
      id: true,
      name: true,
      group: true,
      capacity: true,
      status: true,
      qrVersion: true,
    },
  },
  customer: {
    select: {
      id: true,
      code: true,
      name: true,
      phone: true,
      group: true,
      points: true,
      debt: true,
    },
  },
  items: {
    orderBy: { createdAt: "asc" as const },
    include: {
      variant: {
        include: {
          product: true,
        },
      },
      voidReason: {
        select: {
          code: true,
          label: true,
        },
      },
      itemModifiers: {
        orderBy: { id: "asc" as const },
        select: {
          id: true,
          modifierOptionId: true,
          nameSnapshot: true,
          extraPriceSnapshot: true,
        },
      },
    },
  },
  payments: {
    orderBy: { createdAt: "asc" as const },
    select: {
      id: true,
      provider: true,
      status: true,
      amount: true,
      createdAt: true,
    },
  },
} satisfies Prisma.OrderInclude;

export const ORDER_INCLUDE = ORDER_FULL_INCLUDE;

export const ModifierInputSchema = z.union([
  z.string().uuid(),
  z.object({
    modifierOptionId: z.string().uuid(),
    qty: z.number().int().min(1).max(20).optional(),
  }),
]);

export type ModifierInput = z.infer<typeof ModifierInputSchema>;

export type NormalizedModifierSelection = {
  modifierOptionId: string;
  qty: number;
};

export function normalizeModifierSelections(
  raw: readonly ModifierInput[] | undefined,
): NormalizedModifierSelection[] {
  if (!raw || raw.length === 0) return [];
  return raw.map((entry) =>
    typeof entry === "string"
      ? { modifierOptionId: entry, qty: 1 }
      : { modifierOptionId: entry.modifierOptionId, qty: entry.qty ?? 1 },
  );
}

function extractFallbackUnitPrice(modifiers: unknown): number {
  if (modifiers && typeof modifiers === "object" && !Array.isArray(modifiers)) {
    const pricing = (modifiers as { pricing?: unknown }).pricing;
    if (pricing && typeof pricing === "object" && "unitPrice" in pricing) {
      const val = toNumber((pricing as { unitPrice?: unknown }).unitPrice, 0);
      if (val > 0) return val;
    }
  }
  return 0;
}

type OrderItemModifierInput = {
  id: string;
  modifierOptionId?: string | null;
  nameSnapshot: string;
  extraPriceSnapshot: unknown;
};

type VoidReasonInput = {
  code: string;
  label: string;
};

export function serializeOrderItem<
  T extends {
    unitPrice: unknown;
    modifiers?: unknown;
    createdAt?: Date | string;
    course?: number;
    holdState?: CourseHoldState;
    firedAt?: Date | string | null;
    seatLabel?: string | null;
    voidReasonId?: string | null;
    voidReason?: VoidReasonInput | null;
    voidedByUserId?: string | null;
    voidedAt?: Date | string | null;
    itemModifiers?: OrderItemModifierInput[];
    variant: {
      product: {
        kitchenStation: KitchenStation;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    };
    [key: string]: unknown;
  },
>(item: T) {
  const columnPrice = toNumber(item.unitPrice, 0);
  const unitPrice = columnPrice > 0 ? columnPrice : extractFallbackUnitPrice(item.modifiers);
  const itemModifiers = Array.isArray(item.itemModifiers)
    ? item.itemModifiers.map((mod) => ({
        id: mod.id,
        modifierOptionId: mod.modifierOptionId ?? null,
        nameSnapshot: mod.nameSnapshot,
        extraPriceSnapshot: toNumber(mod.extraPriceSnapshot, 0),
      }))
    : [];

  return {
    ...item,
    unitPrice,
    course: typeof item.course === "number" ? item.course : 1,
    holdState: item.holdState ?? CourseHoldState.NONE,
    firedAt: item.firedAt ?? null,
    seatLabel: item.seatLabel ?? null,
    voidReasonId: item.voidReasonId ?? null,
    voidReason: item.voidReason
      ? {
          code: item.voidReason.code,
          label: item.voidReason.label,
        }
      : null,
    voidedByUserId: item.voidedByUserId ?? null,
    voidedAt: item.voidedAt ?? null,
    itemModifiers,
    variant: {
      ...item.variant,
      price: unitPrice,
      product: {
        ...item.variant.product,
        kitchenStation: item.variant.product.kitchenStation,
        station: item.variant.product.kitchenStation,
      },
    },
  };
}

type OrderPaymentInput = {
  id: string;
  provider: PaymentProvider;
  status: PaymentStatus;
  amount: unknown;
  createdAt: Date | string;
  [key: string]: unknown;
};

export function serializeOrder<
  T extends {
    totalAmount: unknown;
    debtAmount: unknown;
    channel: SaleChannel;
    guestCount: number;
    note: string | null;
    version?: number;
    shiftId?: string | null;
    qrApprovedAt?: Date | string | null;
    qrApprovedById?: string | null;
    mergedIntoOrderId?: string | null;
    splitParentOrderId?: string | null;
    table?: unknown | null;
    customer?: ({ debt: unknown; [key: string]: unknown } | null);
    items?: Array<Parameters<typeof serializeOrderItem>[0]>;
    payments?: OrderPaymentInput[];
    [key: string]: unknown;
  },
>(order: T) {
  return {
    ...order,
    version: typeof order.version === "number" ? order.version : 0,
    shiftId: order.shiftId ?? null,
    qrApprovedAt: order.qrApprovedAt ?? null,
    qrApprovedById: order.qrApprovedById ?? null,
    mergedIntoOrderId: order.mergedIntoOrderId ?? null,
    splitParentOrderId: order.splitParentOrderId ?? null,
    totalAmount: toNumber(order.totalAmount, 0),
    debtAmount: toNumber(order.debtAmount, 0),
    channel: order.channel,
    guestCount: order.guestCount,
    note: order.note ?? null,
    table: order.table ?? null,
    customer: order.customer
      ? {
          ...order.customer,
          debt: toNumber(order.customer.debt, 0),
        }
      : null,
    items: Array.isArray(order.items) ? order.items.map((item) => serializeOrderItem(item)) : [],
    payments: Array.isArray(order.payments)
      ? order.payments.map((payment) => ({
          id: payment.id,
          provider: payment.provider,
          status: payment.status,
          amount: toNumber(payment.amount, 0),
          createdAt: payment.createdAt,
        }))
      : [],
  };
}

export function emitOrderRealtime(
  event: "order:created" | "order:updated",
  serializedOrder: { id: string; branchId: string; tableId: string | null },
) {
  emitBranchEvent(serializedOrder.branchId, event, serializedOrder);
  if (serializedOrder.tableId) {
    emitTableEvent(serializedOrder.tableId, event, serializedOrder);
  }
  emitOrderEvent(serializedOrder.id, event, serializedOrder);
}

export type StaffOrQrAuthResult =
  | { ok: true; kind: "staff"; auth: AuthContext }
  | { ok: true; kind: "qr"; qr: QrSessionPayload }
  | { ok: false; response: Response };

export async function authenticateStaffOrQr(
  request: Request,
  staffPermission: Permission,
): Promise<StaffOrQrAuthResult> {
  const sessionToken = await getSessionCookie();
  if (sessionToken) {
    try {
      const auth = await requireAuth(sessionToken);
      if (!can(auth.role, staffPermission)) {
        return {
          ok: false,
          response: Response.json({ error: "Forbidden" }, { status: 403 }),
        };
      }
      return { ok: true, kind: "staff", auth };
    } catch (error) {
      if (!(error instanceof AuthError)) {
        console.error("[auth] Unexpected error verifying staff session:", error);
        return {
          ok: false,
          response: Response.json({ error: "Internal server error" }, { status: 500 }),
        };
      }
      // Fall through to QR header if staff cookie expired/invalid
    }
  }

  const qrHeader = request.headers.get("x-qr-session")?.trim();
  if (qrHeader) {
    const qr = verifyQrSession(qrHeader);
    if (qr) {
      return { ok: true, kind: "qr", qr };
    }
  }

  return {
    ok: false,
    response: Response.json({ error: "Unauthorized" }, { status: 401 }),
  };
}

