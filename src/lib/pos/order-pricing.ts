import { ItemStatus, Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import {
  evaluateOrderPromotions,
  INACTIVE_PROMOTION_STATUSES,
  isPromotionEligibleForBranch,
  normalizePromoCode,
  PROMO_INVALID_OR_INELIGIBLE,
  PromotionCodeError,
  type AppliedPromotion,
  type PromotionCart,
} from "@/lib/enterprise/promotions";
import { toNumber } from "@/lib/format";
import {
  computeDiscount,
  computeOrderPricing,
  sanitizeAmount,
  sanitizeQty,
  type DiscountInput,
  type OrderPricingResult,
} from "@/lib/pos/pricing";
import { calculateTimedServiceCharge } from "@/lib/pos/timed-service";
import { resolveVoucherInTx } from "@/lib/enterprise/vouchers";

export { PROMO_INVALID_OR_INELIGIBLE, PromotionCodeError };

export type DbTx = Prisma.TransactionClient | PrismaClient;

export const DiscountSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("NONE") }),
  z.object({ type: z.literal("PERCENT"), value: z.number().finite().min(0).max(100) }),
  z.object({ type: z.literal("AMOUNT"), value: z.number().finite().min(0) }),
]);

const SelectedModifierEntrySchema = z.union([
  z.string().min(1).transform((modifierOptionId) => ({ modifierOptionId, qty: 1 })),
  z.object({
    modifierOptionId: z.string().min(1),
    qty: z.number().int().min(1).default(1),
  }),
]);

type ParsedItemMeta = {
  baseUnitPrice?: number;
  discount: DiscountInput;
  selectedModifiers: Array<{ modifierOptionId: string; qty: number }>;
};

export type OrderPricingOverrides = {
  orderDiscount?: DiscountInput;
  surcharge?: number;
  promoCode?: string | null;
  clearPromo?: boolean;
  customerTier?: string | null;
  autoApplyPromotions?: boolean;
  now?: Date;
};

export type BranchPricingSettingEntry = {
  key: string;
  value: string;
  enabled: boolean;
};

export type ResolvedBranchPricingSettings = {
  branchTaxRate: number;
  serviceChargeRate: number;
  serviceChargeTaxRate: number;
  taxInclusive: boolean;
  discountOverrideThresholdPct: number;
};

export type BranchPricingConfig = ResolvedBranchPricingSettings & {
  regionId: string | null;
  taxRateMap: Map<string, number>;
};

export function parseDiscountSafe(raw: unknown): DiscountInput {
  const parsed = DiscountSchema.safeParse(raw);
  return parsed.success ? parsed.data : { type: "NONE" };
}

function parseTruthySettingValue(value: string): boolean | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "bật") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "tắt") {
    return false;
  }
  return null;
}

export function resolveBranchPricingSettings(
  branch: { taxRate?: unknown; serviceChargeRate?: unknown } | null,
  settings: readonly BranchPricingSettingEntry[],
): ResolvedBranchPricingSettings {
  const settingMap = new Map(settings.map((s) => [s.key, s]));

  const branchTaxRate = Math.max(0, toNumber(branch?.taxRate, 0.08));
  const rawServiceChargeRate = toNumber(branch?.serviceChargeRate, 0);
  const serviceChargeRate = Math.max(0, Math.min(1, rawServiceChargeRate));

  // Tax inclusive mode: `tax.inclusive` takes precedence over legacy `tax.vat_mode` / `vat_mode`
  let taxInclusive = false;
  const inclusiveEntry = settingMap.get("tax.inclusive");
  if (inclusiveEntry) {
    if (inclusiveEntry.enabled) {
      taxInclusive = parseTruthySettingValue(inclusiveEntry.value) === true;
    } else {
      taxInclusive = false;
    }
  } else {
    const vatModeEntry = settingMap.get("tax.vat_mode") ?? settingMap.get("vat_mode");
    if (vatModeEntry && vatModeEntry.enabled) {
      taxInclusive = vatModeEntry.value.trim().toUpperCase() === "INCLUSIVE";
    }
  }

  // Service charge VAT rate (deterministic: 0 unless explicitly configured via BranchSetting)
  let serviceChargeTaxRate = 0;
  const scTaxRateEntry = settingMap.get("tax.service_charge_tax_rate");
  if (scTaxRateEntry && scTaxRateEntry.enabled) {
    const parsedRate = toNumber(scTaxRateEntry.value, Number.NaN);
    if (Number.isFinite(parsedRate) && parsedRate >= 0) {
      serviceChargeTaxRate = parsedRate > 1 ? parsedRate / 100 : parsedRate;
    }
  } else {
    const scTaxableEntry = settingMap.get("tax.service_charge_taxable");
    if (
      scTaxableEntry &&
      scTaxableEntry.enabled &&
      parseTruthySettingValue(scTaxableEntry.value) === true
    ) {
      serviceChargeTaxRate = branchTaxRate;
    }
  }

  // Manager override threshold for manual discounts (%)
  let discountOverrideThresholdPct = 10;
  const thresholdEntry = settingMap.get("discount.override_threshold_pct");
  if (thresholdEntry && thresholdEntry.enabled) {
    const parsedThreshold = toNumber(thresholdEntry.value, Number.NaN);
    if (Number.isFinite(parsedThreshold)) {
      discountOverrideThresholdPct = Math.max(0, Math.min(100, parsedThreshold));
    }
  }

  return {
    branchTaxRate,
    serviceChargeRate,
    serviceChargeTaxRate,
    taxInclusive,
    discountOverrideThresholdPct,
  };
}

function parseSelectedModifiers(modifiers: unknown): Array<{ modifierOptionId: string; qty: number }> {
  const rawList: unknown[] = Array.isArray(modifiers)
    ? modifiers
    : modifiers &&
        typeof modifiers === "object" &&
        "selected" in modifiers &&
        Array.isArray((modifiers as { selected?: unknown }).selected)
      ? (modifiers as { selected: unknown[] }).selected
      : [];

  const out: Array<{ modifierOptionId: string; qty: number }> = [];
  for (const entry of rawList) {
    const parsed = SelectedModifierEntrySchema.safeParse(entry);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

function readItemMeta(modifiers: unknown): ParsedItemMeta {
  const selectedModifiers = parseSelectedModifiers(modifiers);

  if (!modifiers || typeof modifiers !== "object" || Array.isArray(modifiers)) {
    return { discount: { type: "NONE" }, selectedModifiers };
  }

  const maybeMeta = (modifiers as { pricing?: unknown }).pricing;
  if (!maybeMeta || typeof maybeMeta !== "object") {
    return { discount: { type: "NONE" }, selectedModifiers };
  }

  const raw = maybeMeta as { unitPrice?: unknown; discount?: unknown };

  let baseUnitPrice: number | undefined;
  if (raw.unitPrice !== undefined && raw.unitPrice !== null) {
    if (typeof raw.unitPrice !== "number" || !Number.isFinite(raw.unitPrice) || raw.unitPrice < 0) {
      throw new Error("Invalid unitPrice: must be a non-negative finite number");
    }
    baseUnitPrice = raw.unitPrice;
  }

  return {
    baseUnitPrice,
    discount: parseDiscountSafe(raw.discount),
    selectedModifiers,
  };
}

function extractPricingRecordLocal(pricing: unknown): Record<string, unknown> {
  if (pricing && typeof pricing === "object" && !Array.isArray(pricing)) {
    return { ...(pricing as Record<string, unknown>) };
  }
  return {};
}

export async function resolvePricesMapInTx(
  tx: DbTx,
  branchId: string | null,
  variantIds: string[],
  preferredPriceBookId?: string | null,
): Promise<Map<string, number>> {
  const uniqueIds = [...new Set(variantIds.filter(Boolean))];
  const result = new Map<string, number>();
  if (uniqueIds.length === 0) return result;

  const [preferredEntries, branchEntries, globalEntries] = await Promise.all([
    preferredPriceBookId
      ? tx.priceBookEntry.findMany({
          where: {
            variantId: { in: uniqueIds },
            priceBookId: preferredPriceBookId,
            priceBook: { isActive: true },
          },
          select: { variantId: true, price: true },
        })
      : Promise.resolve([]),
    branchId
      ? tx.priceBookEntry.findMany({
          where: {
            variantId: { in: uniqueIds },
            priceBook: { branchId, isActive: true },
          },
          orderBy: { priceBook: { id: "asc" } },
          select: { variantId: true, price: true },
        })
      : Promise.resolve([]),
    tx.priceBookEntry.findMany({
      where: {
        variantId: { in: uniqueIds },
        priceBook: { branchId: null, isActive: true },
      },
      orderBy: { priceBook: { id: "asc" } },
      select: { variantId: true, price: true },
    }),
  ]);

  const preferredMap = new Map<string, number>();
  for (const e of preferredEntries) {
    if (!preferredMap.has(e.variantId)) preferredMap.set(e.variantId, toNumber(e.price, 0));
  }
  const branchMap = new Map<string, number>();
  for (const e of branchEntries) {
    if (!branchMap.has(e.variantId)) branchMap.set(e.variantId, toNumber(e.price, 0));
  }
  const globalMap = new Map<string, number>();
  for (const e of globalEntries) {
    if (!globalMap.has(e.variantId)) globalMap.set(e.variantId, toNumber(e.price, 0));
  }

  for (const id of uniqueIds) {
    result.set(id, preferredMap.get(id) ?? branchMap.get(id) ?? globalMap.get(id) ?? 0);
  }
  return result;
}

export async function getTaxRateMapInTx(tx: DbTx, branchId: string): Promise<Map<string, number>> {
  const branch = await tx.branch.findUnique({
    where: { id: branchId },
    select: { regionId: true },
  });
  if (!branch) return new Map();

  const rules = await tx.taxRule.findMany({
    where: { regionId: branch.regionId },
    select: { taxCategoryId: true, rate: true },
  });

  const rateMap = new Map<string, number>();
  for (const r of rules) {
    rateMap.set(r.taxCategoryId, toNumber(r.rate, 0));
  }
  return rateMap;
}

export async function loadBranchPricingConfigInTx(
  tx: DbTx,
  branchId: string,
): Promise<BranchPricingConfig> {
  const [branch, settings] = await Promise.all([
    tx.branch.findUnique({
      where: { id: branchId },
      select: {
        regionId: true,
        taxRate: true,
        serviceChargeRate: true,
      },
    }),
    tx.branchSetting.findMany({
      where: {
        branchId,
        key: {
          in: [
            "tax.inclusive",
            "tax.vat_mode",
            "vat_mode",
            "tax.service_charge_tax_rate",
            "tax.service_charge_taxable",
            "discount.override_threshold_pct",
          ],
        },
      },
      select: { key: true, value: true, enabled: true },
    }),
  ]);

  const resolvedSettings = resolveBranchPricingSettings(branch, settings);

  const taxRateMap = new Map<string, number>();
  if (branch?.regionId) {
    const rules = await tx.taxRule.findMany({
      where: { regionId: branch.regionId },
      select: { taxCategoryId: true, rate: true },
    });
    for (const rule of rules) {
      taxRateMap.set(rule.taxCategoryId, toNumber(rule.rate, 0));
    }
  }

  return {
    regionId: branch?.regionId ?? null,
    ...resolvedSettings,
    taxRateMap,
  };
}

/**
 * Queries active `Promotion`s eligible for `branchId`:
 * - Linked via `BranchPromotion` for `branchId`, OR
 * - Direct `Promotion.branchId === branchId`, OR
 * - HQ global (`branchId: null` with empty `branches`)
 * Optionally filtered by `promoCode` (case-insensitive match).
 */
export async function loadActiveBranchPromotionsInTx(
  tx: DbTx,
  branchId: string,
  promoCode?: string | null,
  options?: { now?: Date },
) {
  const now = options?.now ?? new Date();
  const normalizedCode = normalizePromoCode(promoCode);

  const promotions = await tx.promotion.findMany({
    where: {
      AND: [
        {
          OR: [
            { branchId },
            { branches: { some: { branchId } } },
            { AND: [{ branchId: null }, { branches: { none: {} } }] },
          ],
        },
        { status: { notIn: [...INACTIVE_PROMOTION_STATUSES] } },
        { startDate: { lte: now } },
        { OR: [{ endDate: null }, { endDate: { gte: now } }] },
        ...(normalizedCode
          ? [{ code: { equals: normalizedCode, mode: "insensitive" as const } }]
          : []),
      ],
    },
    orderBy: [{ priority: "desc" }, { code: "asc" }],
  });

  return promotions.filter((promo) => isPromotionEligibleForBranch(promo, branchId));
}

export type CalculatedOrderTotalsResult<TOrder = unknown> = {
  order: TOrder;
  computed: OrderPricingResult;
  orderDiscount: DiscountInput;
  surcharge: number;
  serviceChargeRate: number;
  serviceChargeAmount: number;
  promotionDiscount: number;
  appliedPromotions: AppliedPromotion[];
  promoCode: string | null;
  taxInclusive: boolean;
  discountOverrideThresholdPct: number;
  finalGrandTotal: number;
};

export async function calculateOrderTotalsInTx(
  tx: DbTx,
  orderId: string,
  overrides?: OrderPricingOverrides,
) {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    include: {
      customer: {
        select: { id: true, group: true },
      },
      items: {
        include: {
          itemModifiers: true,
          variant: {
            include: { product: true },
          },
        },
      },
    },
  });
  if (!order) {
    throw new Error("Order not found");
  }

  const now = overrides?.now ?? new Date();
  const prevPricing = extractPricingRecordLocal(order.pricing);
  const preferredPriceBookId =
    typeof prevPricing.priceBookId === "string" ? prevPricing.priceBookId : null;

  // Exclude cancelled/voided items from pricing calculation
  const activeItems = order.items.filter((item) => item.status !== ItemStatus.CANCELLED);

  const parsedItems = activeItems.map((item) => {
    const columnUnitPrice = toNumber(item.unitPrice, 0);
    if (columnUnitPrice < 0) {
      throw new Error("Invalid unitPrice: cannot be negative");
    }
    const meta = readItemMeta(item.modifiers);
    const normalizedModifiers = Array.isArray(item.itemModifiers) ? item.itemModifiers : [];
    return { item, columnUnitPrice, meta, normalizedModifiers };
  });

  const variantIds = activeItems.map((i) => i.variantId);
  const legacyModifierOptionIds = [
    ...new Set(
      parsedItems
        .filter((entry) => entry.normalizedModifiers.length === 0)
        .flatMap((entry) => entry.meta.selectedModifiers.map((m) => m.modifierOptionId)),
    ),
  ];

  const [priceMap, branchConfig, modifierOptions, activeBranchPromotions] = await Promise.all([
    resolvePricesMapInTx(tx, order.branchId, variantIds, preferredPriceBookId),
    loadBranchPricingConfigInTx(tx, order.branchId),
    legacyModifierOptionIds.length > 0
      ? tx.modifierOption.findMany({
          where: { id: { in: legacyModifierOptionIds } },
          select: { id: true, extraPrice: true },
        })
      : Promise.resolve([]),
    loadActiveBranchPromotionsInTx(tx, order.branchId, undefined, { now }),
  ]);

  const modExtraMap = new Map<string, number>();
  for (const opt of modifierOptions) {
    modExtraMap.set(opt.id, Math.max(0, toNumber(opt.extraPrice, 0)));
  }

  const pricingLines: Array<{
    qty: number;
    unitPrice: number;
    discount: DiscountInput;
    taxRate: number;
  }> = [];
  const promoCartItems: PromotionCart["items"] = [];
  let postLineDiscountTotal = 0;

  for (const { item, columnUnitPrice, meta, normalizedModifiers } of parsedItems) {
    const modExtra =
      normalizedModifiers.length > 0
        ? normalizedModifiers.reduce(
            (sum, mod) => sum + Math.max(0, toNumber(mod.extraPriceSnapshot, 0)),
            0,
          )
        : meta.selectedModifiers.reduce(
            (sum, sel) => sum + (modExtraMap.get(sel.modifierOptionId) ?? 0) * sel.qty,
            0,
          );

    const isTimed = Boolean(
      (item as { isTimedService?: boolean }).isTimedService ||
        (item.variant?.product as { productType?: string } | undefined)?.productType ===
          "TIMED_SERVICE",
    );

    let effectiveUnitPrice: number;
    if (isTimed) {
      const productRec = item.variant?.product as
        | {
            hourlyRate?: unknown;
            billingUnitMinutes?: number | null;
            minChargeMinutes?: number | null;
            roundingMinutes?: number | null;
          }
        | undefined;
      // Resolve hourly rate from Product.hourlyRate (with PriceBook/meta fallback, NEVER OrderItem.unitPrice)
      const hourlyRate =
        productRec?.hourlyRate !== null && productRec?.hourlyRate !== undefined
          ? Math.max(0, toNumber(productRec.hourlyRate, 0))
          : meta.baseUnitPrice !== undefined
            ? meta.baseUnitPrice
            : (priceMap.get(item.variantId) ?? 0);

      const timedItem = item as {
        startedAt?: Date | string | null;
        endedAt?: Date | string | null;
        pausedAt?: Date | string | null;
        pausedSeconds?: number | null;
      };
      const charge = calculateTimedServiceCharge({
        startedAt: timedItem.startedAt ?? null,
        endedAt: timedItem.endedAt ?? null,
        pausedAt: timedItem.pausedAt ?? null,
        pausedSeconds: timedItem.pausedSeconds ?? 0,
        hourlyRate,
        billingUnitMinutes: productRec?.billingUnitMinutes ?? null,
        minChargeMinutes: productRec?.minChargeMinutes ?? null,
        roundingMinutes: productRec?.roundingMinutes ?? null,
        now,
      });
      effectiveUnitPrice = charge.totalAmount + modExtra;
    } else {
      effectiveUnitPrice =
        meta.baseUnitPrice !== undefined
          ? meta.baseUnitPrice + modExtra
          : columnUnitPrice > 0
            ? columnUnitPrice
            : (priceMap.get(item.variantId) ?? 0) + modExtra;
    }

    const taxRate = branchConfig.taxRateMap.get(item.variant.product.taxCategoryId) ?? 0;

    const qtyNum = toNumber(item.quantity, 0);

    pricingLines.push({
      qty: qtyNum,
      unitPrice: effectiveUnitPrice,
      discount: meta.discount,
      taxRate,
    });

    const safeQty = sanitizeQty(qtyNum);
    const safeUnitPrice = sanitizeAmount(effectiveUnitPrice);
    const baseAmount = Math.round(safeQty * safeUnitPrice);
    const lineDisc = Math.min(baseAmount, computeDiscount(baseAmount, meta.discount));
    const lineNet = Math.max(0, baseAmount - lineDisc);
    postLineDiscountTotal += lineNet;

    promoCartItems.push({
      price: safeQty > 0 ? lineNet / safeQty : 0,
      quantity: safeQty,
      product: {
        categoryId: item.variant.product.categoryId ?? "",
      },
    });
  }

  // Resolve promotion code & eligibility
  const savedPromoCode =
    typeof prevPricing.promoCode === "string" ? normalizePromoCode(prevPricing.promoCode) : null;
  const explicitPromoRequested =
    !overrides?.clearPromo &&
    typeof overrides?.promoCode === "string" &&
    overrides.promoCode.trim().length > 0;
  const requestedPromoCode = overrides?.clearPromo
    ? null
    : overrides?.promoCode !== undefined
      ? normalizePromoCode(overrides.promoCode)
      : savedPromoCode;

  const customerTier =
    overrides?.customerTier !== undefined
      ? overrides.customerTier
      : (order.customer?.group ?? null);

  const promoCart: PromotionCart = {
    subtotal: postLineDiscountTotal,
    branchId: order.branchId,
    customerTier,
    items: promoCartItems,
  };

  const promoResolution = evaluateOrderPromotions(promoCart, activeBranchPromotions, {
    promoCode: requestedPromoCode,
    strictPromoCode: false,
    autoApplyPromotions: overrides?.autoApplyPromotions,
    now,
  });

  let finalPromoDiscount = promoResolution.promotionDiscount;
  let finalAppliedPromotions = [...promoResolution.appliedPromotions];
  let finalPromoCode = promoResolution.promoCode;
  let voucherCodeId: string | null = null;

  if (requestedPromoCode && promoResolution.promoCode !== requestedPromoCode) {
    const voucher = await resolveVoucherInTx(tx, {
      code: requestedPromoCode,
      branchId: order.branchId,
      customerTier,
      subtotal: postLineDiscountTotal,
      now,
      strict: explicitPromoRequested,
    });
    if (voucher) {
      voucherCodeId = voucher.voucherCodeId;
      finalPromoCode = voucher.code;
      if (voucher.discountAmount >= finalPromoDiscount) {
        finalPromoDiscount = voucher.discountAmount;
        finalAppliedPromotions = [
          {
            id: voucher.voucherCodeId,
            code: voucher.code,
            name: voucher.batchName,
            stackingRule: "EXCLUSIVE",
            priority: 100,
            discount: voucher.discountAmount,
          },
        ];
      }
    } else if (explicitPromoRequested) {
      throw new PromotionCodeError(PROMO_INVALID_OR_INELIGIBLE, requestedPromoCode);
    }
  }

  const orderDiscount = overrides?.orderDiscount ?? parseDiscountSafe(prevPricing.orderDiscount);
  const surcharge =
    overrides?.surcharge !== undefined
      ? sanitizeAmount(overrides.surcharge)
      : sanitizeAmount(toNumber(prevPricing.surcharge, 0));

  const computed = computeOrderPricing({
    lines: pricingLines,
    promotionDiscount: finalPromoDiscount,
    orderDiscount,
    serviceChargeRate: branchConfig.serviceChargeRate,
    serviceChargeTaxRate: branchConfig.serviceChargeTaxRate,
    taxInclusive: branchConfig.taxInclusive,
    surcharge,
  });

  return {
    order,
    computed,
    orderDiscount,
    surcharge: computed.surcharge,
    serviceChargeRate: computed.serviceChargeRate,
    serviceChargeAmount: computed.serviceChargeAmount,
    promotionDiscount: computed.promotionDiscount,
    appliedPromotions: finalAppliedPromotions,
    promoCode: finalPromoCode,
    voucherCodeId,
    taxInclusive: computed.taxInclusive,
    discountOverrideThresholdPct: branchConfig.discountOverrideThresholdPct,
    finalGrandTotal: computed.grandTotal,
  };
}

export async function calculateOrderTotals(orderId: string, overrides?: OrderPricingOverrides) {
  return calculateOrderTotalsInTx(prisma, orderId, overrides);
}
