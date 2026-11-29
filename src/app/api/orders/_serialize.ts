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
import { canAsync, type Permission } from "@/lib/auth/rbac";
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
  orderTables: {
    orderBy: [{ isPrimary: "desc" as const }, { createdAt: "asc" as const }],
    include: {
      table: {
        select: {
          id: true,
          name: true,
          group: true,
          capacity: true,
          status: true,
        },
      },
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
    quantity: unknown;
    unitPrice: unknown;
    modifiers?: unknown;
    createdAt?: Date | string;
    course?: number;
    holdState?: CourseHoldState;
    firedAt?: Date | string | null;
    seatLabel?: string | null;
    isTimedService?: boolean;
    startedAt?: Date | string | null;
    endedAt?: Date | string | null;
    pausedAt?: Date | string | null;
    pausedSeconds?: number | null;
    servedByUserId?: string | null;
    voidReasonId?: string | null;
    voidReason?: VoidReasonInput | null;
    voidedByUserId?: string | null;
    voidedAt?: Date | string | null;
    itemModifiers?: OrderItemModifierInput[];
    variant: {
      product: {
        kitchenStation: KitchenStation;
        unit?: string;
        allowDecimalQty?: boolean;
        isOpenPrice?: boolean;
        productType?: string;
        billingUnitMinutes?: number | null;
        hourlyRate?: unknown;
        minChargeMinutes?: number | null;
        roundingMinutes?: number | null;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    };
    [key: string]: unknown;
  },
>(item: T) {
  const quantity = toNumber(item.quantity, 0);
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
    quantity,
    unitPrice,
    course: typeof item.course === "number" ? item.course : 1,
    holdState: item.holdState ?? CourseHoldState.NONE,
    firedAt: item.firedAt ?? null,
    seatLabel: item.seatLabel ?? null,
    isTimedService: Boolean(item.isTimedService || item.variant.product.productType === "TIMED_SERVICE"),
    startedAt: item.startedAt ?? null,
    endedAt: item.endedAt ?? null,
    pausedAt: item.pausedAt ?? null,
    pausedSeconds: typeof item.pausedSeconds === "number" ? item.pausedSeconds : 0,
    servedByUserId: item.servedByUserId ?? null,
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
        unit: item.variant.product.unit ?? "Phần",
        allowDecimalQty: Boolean(item.variant.product.allowDecimalQty),
        isOpenPrice: Boolean(item.variant.product.isOpenPrice),
        productType: item.variant.product.productType ?? "STANDARD",
        billingUnitMinutes: item.variant.product.billingUnitMinutes ?? null,
        hourlyRate:
          item.variant.product.hourlyRate !== null && item.variant.product.hourlyRate !== undefined
            ? toNumber(item.variant.product.hourlyRate, 0)
            : null,
        minChargeMinutes: item.variant.product.minChargeMinutes ?? null,
        roundingMinutes: item.variant.product.roundingMinutes ?? null,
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

type OrderTableLinkInput = {
  tableId: string;
  isPrimary: boolean;
  table: {
    id: string;
    name: string;
    group: string;
    capacity: number;
    status: TableStatus;
  };
};

export function serializeOrder<
  T extends {
    totalAmount: unknown;
    debtAmount: unknown;
    pointsRedeemed?: number;
    pointsDiscount?: unknown;
    channel: SaleChannel;
    guestCount: number;
    note: string | null;
    version?: number;
    shiftId?: string | null;
    qrApprovedAt?: Date | string | null;
    qrApprovedById?: string | null;
    mergedIntoOrderId?: string | null;
    splitParentOrderId?: string | null;
    table?: ({ id?: string; name?: string; group?: string; capacity?: number; status?: TableStatus; [key: string]: unknown } | null);
    orderTables?: OrderTableLinkInput[];
    customer?: ({ debt: unknown; [key: string]: unknown } | null);
    items?: Array<Parameters<typeof serializeOrderItem>[0]>;
    payments?: OrderPaymentInput[];
    [key: string]: unknown;
  },
>(order: T) {
  const linkedTablesMap = new Map<
    string,
    { id: string; name: string; group: string; capacity: number; isPrimary: boolean }
  >();

  if (order.table && typeof order.table.id === "string" && typeof order.table.name === "string") {
    linkedTablesMap.set(order.table.id, {
      id: order.table.id,
      name: order.table.name,
      group: order.table.group ?? "",
      capacity: typeof order.table.capacity === "number" ? order.table.capacity : 4,
      isPrimary: true,
    });
  }

  if (Array.isArray(order.orderTables)) {
    for (const link of order.orderTables) {
      if (!link?.table) continue;
      const existing = linkedTablesMap.get(link.table.id);
      linkedTablesMap.set(link.table.id, {
        id: link.table.id,
        name: link.table.name,
        group: link.table.group,
        capacity: link.table.capacity,
        isPrimary: existing ? existing.isPrimary || link.isPrimary : link.isPrimary,
      });
    }
  }

  const linkedTables = [...linkedTablesMap.values()].sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const displayTableName =
    linkedTables.length > 0 ? linkedTables.map((t) => t.name).join(" + ") : null;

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
    pointsRedeemed: typeof order.pointsRedeemed === "number" ? order.pointsRedeemed : 0,
    pointsDiscount: toNumber(order.pointsDiscount, 0),
    channel: order.channel,
    guestCount: order.guestCount,
    note: order.note ?? null,
    table: order.table ?? null,
    linkedTables,
    displayTableName,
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
      if (!(await canAsync(auth.role, staffPermission))) {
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

export async function getAllowNegativeStock(tx: DbTx, branchId: string): Promise<boolean> {
  const settings = await tx.branchSetting.findMany({
    where: {
      branchId,
      key: { in: ["allow_negative_stock", "inventory.allow_negative"] },
    },
    select: { key: true, value: true, enabled: true },
  });

  const preferred =
    settings.find((s) => s.key === "allow_negative_stock") ??
    settings.find((s) => s.key === "inventory.allow_negative");

  if (!preferred) return false;
  if (!preferred.enabled) return false;
  const val = preferred.value.trim().toLowerCase();
  return val === "true" || val === "1" || val === "yes" || val === "bật";
}

export async function freeTableIfSafe(
  tx: DbTx,
  tableId: string | null | undefined,
  excludeOrderId: string,
): Promise<boolean> {
  if (!tableId) return false;

  const remainingActive = await tx.order.count({
    where: {
      id: { not: excludeOrderId },
      status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
      paymentStatus: { not: PayStatus.PAID },
      OR: [{ tableId }, { orderTables: { some: { tableId } } }],
    },
  });

  if (remainingActive === 0) {
    await tx.table.update({
      where: { id: tableId },
      data: { status: TableStatus.AVAILABLE },
    });
    return true;
  }

  return false;
}

export async function releaseAllOrderTablesInTx(
  tx: DbTx,
  orderId: string,
  primaryTableId?: string | null,
) {
  const linked = await tx.orderTable.findMany({
    where: { orderId },
    select: { tableId: true },
  });
  const tableIds = [
    ...new Set([
      ...(primaryTableId ? [primaryTableId] : []),
      ...linked.map((l) => l.tableId),
    ]),
  ].sort();

  const released: Array<{
    id: string;
    branchId: string;
    name: string;
    group: string;
    capacity: number;
    status: TableStatus;
    qrVersion: number;
  }> = [];

  for (const tid of tableIds) {
    const remainingActive = await tx.order.count({
      where: {
        id: { not: orderId },
        status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
        paymentStatus: { not: PayStatus.PAID },
        OR: [{ tableId: tid }, { orderTables: { some: { tableId: tid } } }],
      },
    });
    if (remainingActive === 0) {
      const updated = await tx.table.update({
        where: { id: tid },
        data: {
          status: TableStatus.AVAILABLE,
          qrVersion: { increment: 1 },
        },
        select: {
          id: true,
          branchId: true,
          name: true,
          group: true,
          capacity: true,
          status: true,
          qrVersion: true,
        },
      });
      released.push(updated);
    }
  }

  return released;
}

export async function restoreOrderInventoryAll(
  tx: DbTx,
  params: { branchId: string; orderId: string; userId?: string },
) {
  await restoreInventory(tx, params);

  const subDocs = await tx.inventoryTransaction.findMany({
    where: {
      branchId: params.branchId,
      type: TransactionType.SALE,
      documentId: { startsWith: `${params.orderId}:` },
    },
    distinct: ["documentId"],
    select: { documentId: true },
  });

  for (const row of subDocs) {
    if (row.documentId) {
      await restoreInventory(tx, {
        branchId: params.branchId,
        orderId: row.documentId,
        userId: params.userId,
      });
    }
  }
}

export async function recordPaidOrderLedger(
  tx: DbTx,
  params: {
    orderId: string;
    branchId: string;
    grandTotal: number;
    taxTotal: number;
    paymentMethod: PaymentMethod;
    partnerName: string;
    userId?: string | null;
  },
) {
  const safeGrandTotal = Math.max(0, Math.round(params.grandTotal));
  const safeTaxTotal = Math.max(0, Math.min(safeGrandTotal, Math.round(params.taxTotal)));
  const netRevenue = Math.max(0, safeGrandTotal - safeTaxTotal);
  const shortId = params.orderId.slice(0, 8).toUpperCase();
  const cashCode = `PT-${shortId}`;
  const docCode = `HD-${shortId}`;

  const existingCash = await tx.cashEntry.findFirst({
    where: {
      branchId: params.branchId,
      OR: [
        { code: cashCode },
        {
          orderId: params.orderId,
          type: CashEntryType.INCOME,
          status: CashEntryStatus.ACTIVE,
        },
      ],
    },
    select: { id: true },
  });

  if (!existingCash && safeGrandTotal > 0) {
    await tx.cashEntry.create({
      data: {
        branchId: params.branchId,
        code: cashCode,
        type: CashEntryType.INCOME,
        category: "Bán hàng",
        partner: params.partnerName,
        amount: safeGrandTotal,
        createdDate: getVnDateKey(),
        note: `Thu tiền đơn hàng #${shortId} (${params.paymentMethod})`,
        status: CashEntryStatus.ACTIVE,
        orderId: params.orderId,
        userId: params.userId ?? null,
      },
    });
  }

  const existingAccounting = await tx.accountingEntry.findFirst({
    where: {
      branchId: params.branchId,
      orderId: params.orderId,
    },
    select: { id: true },
  });

  if (!existingAccounting && safeGrandTotal > 0) {
    const debitAccount = params.paymentMethod === PaymentMethod.CASH ? "1111" : "1121";
    const entries: Prisma.AccountingEntryCreateManyInput[] = [];

    if (netRevenue > 0) {
      entries.push({
        branchId: params.branchId,
        doc: docCode,
        debit: debitAccount,
        credit: "5111",
        amount: netRevenue,
        note: `Doanh thu bán hàng đơn #${shortId}`,
        orderId: params.orderId,
      });
    }

    if (safeTaxTotal > 0) {
      entries.push({
        branchId: params.branchId,
        doc: docCode,
        debit: debitAccount,
        credit: "33311",
        amount: safeTaxTotal,
        note: `Thuế GTGT đầu ra đơn #${shortId}`,
        orderId: params.orderId,
      });
    }

    if (entries.length > 0) {
      await tx.accountingEntry.createMany({ data: entries });
    }
  }
}

export function extractPricingRecord(pricing: unknown): Record<string, unknown> {
  if (pricing && typeof pricing === "object" && !Array.isArray(pricing)) {
    return { ...(pricing as Record<string, unknown>) };
  }
  return {};
}

export function buildMergedOrderPricing(
  existingPricing: unknown,
  computed: OrderPricingResult,
  options?: {
    orderDiscount?: DiscountInput;
    surcharge?: number;
    promoCode?: string | null;
    appliedPromotions?: AppliedPromotion[];
    channel?: SaleChannel;
    customerId?: string | null;
    guestCount?: number;
    priceBookId?: string | null;
    note?: string | null;
  },
): Prisma.InputJsonValue {
  const prev = extractPricingRecord(existingPricing);
  const surchargeAlreadyIncluded = Math.max(0, Math.round(computed.surcharge ?? 0));
  const surcharge =
    options?.surcharge !== undefined
      ? Math.max(0, Math.round(options.surcharge))
      : surchargeAlreadyIncluded > 0
        ? surchargeAlreadyIncluded
        : Math.max(0, Math.round(toNumber(prev.surcharge, 0)));
  const orderDiscount = options?.orderDiscount ?? parseDiscountSafe(prev.orderDiscount);
  const finalGrandTotal = Math.max(0, computed.grandTotal - surchargeAlreadyIncluded + surcharge);

  const promoCode =
    options?.promoCode !== undefined
      ? options.promoCode
      : computed.promotionDiscount > 0 && typeof prev.promoCode === "string"
        ? prev.promoCode
        : null;
  const appliedPromotions =
    options?.appliedPromotions !== undefined
      ? options.appliedPromotions
      : computed.promotionDiscount > 0 && Array.isArray(prev.appliedPromotions)
        ? prev.appliedPromotions
        : [];

  return {
    ...prev,
    ...(options?.channel !== undefined ? { channel: options.channel } : {}),
    ...(options?.customerId !== undefined ? { customerId: options.customerId } : {}),
    ...(options?.guestCount !== undefined ? { guestCount: options.guestCount } : {}),
    ...(options?.priceBookId !== undefined ? { priceBookId: options.priceBookId } : {}),
    ...(options?.note !== undefined ? { note: options.note } : {}),
    orderDiscount,
    surcharge,
    promoCode,
    appliedPromotions,
    subtotal: computed.subtotal,
    lineDiscountTotal: computed.lineDiscountTotal,
    promotionDiscount: computed.promotionDiscount,
    orderDiscountAmount: computed.orderDiscountAmount,
    totalDiscount: computed.totalDiscount,
    serviceChargeRate: computed.serviceChargeRate,
    serviceChargeAmount: computed.serviceChargeAmount,
    taxInclusive: computed.taxInclusive,
    taxableAmount: computed.taxableAmount,
    taxTotal: computed.taxTotal,
    totalTax: computed.taxTotal,
    taxBreakdown: computed.taxBreakdown,
    grandTotal: finalGrandTotal,
    totalAmount: finalGrandTotal,
  } as Prisma.InputJsonValue;
}

async function resolveMenuTaxRateMap(
  branchId: string | null,
  allowFallback: boolean,
): Promise<Map<string, number>> {
  if (branchId) {
    return getTaxRateMapInTx(prisma, branchId);
  }
  if (!allowFallback) return new Map();

  const firstBranch = await prisma.branch.findFirst({
    where: { isActive: true },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!firstBranch) return new Map();
  return getTaxRateMapInTx(prisma, firstBranch.id);
}

export async function loadMenuProducts(options: {
  branchId: string | null;
  includeInactive: boolean;
  allowAnyActivePriceBookFallback: boolean;
}) {
  const { branchId, includeInactive, allowAnyActivePriceBookFallback } = options;

  const products = await prisma.product.findMany({
    where: includeInactive ? {} : { isActive: true },
    include: {
      category: true,
      variants: {
        where: includeInactive ? {} : { isActive: true },
        orderBy: { id: "asc" },
      },
      modifierGroups: {
        include: {
          options: {
            orderBy: { name: "asc" },
          },
        },
        orderBy: { name: "asc" },
      },
    },
    orderBy: { name: "asc" },
  });

  const allVariantIds = products.flatMap((p) => p.variants.map((v) => v.id));
  const [priceMap, taxRateMap] = await Promise.all([
    resolvePricesMap(branchId, allVariantIds),
    resolveMenuTaxRateMap(branchId, allowAnyActivePriceBookFallback),
  ]);

  if (allowAnyActivePriceBookFallback && allVariantIds.length > 0) {
    const missingVariantIds = allVariantIds.filter((id) => (priceMap.get(id) ?? 0) <= 0);
    if (missingVariantIds.length > 0) {
      const fallbackEntries = await prisma.priceBookEntry.findMany({
        where: {
          variantId: { in: missingVariantIds },
          priceBook: { isActive: true },
        },
        orderBy: { priceBook: { id: "asc" } },
        select: { variantId: true, price: true },
      });

      for (const entry of fallbackEntries) {
        if ((priceMap.get(entry.variantId) ?? 0) <= 0) {
          priceMap.set(entry.variantId, toNumber(entry.price, 0));
        }
      }
    }
  }

  return products.map((p) => {
    const resolvedTaxRate = taxRateMap.get(p.taxCategoryId) ?? 0;

    const variants = p.variants.map((v) => ({
      ...v,
      isAvailable: v.isAvailable,
      price: toNumber(priceMap.get(v.id), 0),
    }));

    const modifierGroups = p.modifierGroups.map((g) => ({
      ...g,
      options: g.options.map((opt) => ({
        ...opt,
        isAvailable: opt.isAvailable,
        isDefault: opt.isDefault,
        extraPrice: toNumber(opt.extraPrice, 0),
        materialAmount: opt.materialAmount !== null ? toNumber(opt.materialAmount, 0) : null,
      })),
    }));

    return {
      ...p,
      imageUrl: p.imageUrl ?? null,
      unit: p.unit ?? "Phần",
      allowDecimalQty: Boolean(p.allowDecimalQty),
      isOpenPrice: Boolean(p.isOpenPrice),
      productType: p.productType,
      billingUnitMinutes: p.billingUnitMinutes ?? null,
      hourlyRate:
        p.hourlyRate !== null && p.hourlyRate !== undefined ? toNumber(p.hourlyRate, 0) : null,
      minChargeMinutes: p.minChargeMinutes ?? null,
      roundingMinutes: p.roundingMinutes ?? null,
      taxCategoryId: p.taxCategoryId,
      taxRate: resolvedTaxRate,
      category: p.category.name,
      categoryName: p.category.name,
      station: p.kitchenStation,
      kitchenStation: p.kitchenStation,
      price: toNumber(variants[0]?.price, 0),
      variants,
      modifierGroups,
    };
  });
}
