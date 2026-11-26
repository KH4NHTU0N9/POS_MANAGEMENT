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

