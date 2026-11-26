export type DiscountInput =
  | { type: "NONE" }
  | { type: "PERCENT"; value: number }
  | { type: "AMOUNT"; value: number };

export type PricingLineInput = {
  qty: number;
  unitPrice: number;
  discount?: DiscountInput;
  taxRate: number;
};

export type PricingLineResult = {
  qty: number;
  unitPrice: number;
  baseAmount: number;
  discountAmount: number;
  netAmount: number;
  taxAmount: number;
  totalAmount: number;
};

export type TaxBreakdownItem = {
  rate: number;
  taxableAmount: number;
  taxAmount: number;
};

export type OrderPricingInput = {
  lines: PricingLineInput[];
  orderDiscount?: DiscountInput;
  promotionDiscount?: number;
  serviceChargeRate?: number;
  serviceChargeTaxRate?: number;
  taxInclusive?: boolean;
  surcharge?: number;
};

export type OrderPricingResult = {
  lines: PricingLineResult[];
  subtotal: number;
  lineDiscountTotal: number;
  promotionDiscount: number;
  orderDiscountAmount: number;
  totalDiscount: number;
  serviceChargeRate: number;
  serviceChargeAmount: number;
  surcharge: number;
  taxInclusive: boolean;
  taxableAmount: number;
  taxTotal: number;
  taxBreakdown: TaxBreakdownItem[];
  grandTotal: number;
};

function roundCurrency(value: number): number {
  return Math.round(value);
}

function sanitizeRate(rate: number | undefined, maxRate?: number): number {
  if (rate === undefined || !Number.isFinite(rate) || rate <= 0) return 0;
  return maxRate !== undefined ? Math.min(rate, maxRate) : rate;
}

function normalizeRateKey(rate: number): number {
  return Math.round(rate * 10000) / 10000;
}

export function sanitizeQty(qty: number): number {
  if (!Number.isFinite(qty)) return 0;
  if (qty <= 0) return 0;
  return Math.floor(qty);
}

export function sanitizeAmount(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  if (amount <= 0) return 0;
  return roundCurrency(amount);
}

export function computeDiscount(baseAmount: number, discount?: DiscountInput): number {
  if (!discount || discount.type === "NONE") return 0;
  const safeBase = sanitizeAmount(baseAmount);
  if (safeBase === 0) return 0;

  if (discount.type === "PERCENT") {
    if (!Number.isFinite(discount.value)) return 0;
    const pct = Math.max(0, Math.min(discount.value, 100));
    return roundCurrency(safeBase * (pct / 100));
  }

  return Math.min(safeBase, sanitizeAmount(discount.value));
}

export function computeLine(input: PricingLineInput): PricingLineResult {
  const qty = sanitizeQty(input.qty);
  const unitPrice = sanitizeAmount(input.unitPrice);
  const safeTaxRate = sanitizeRate(input.taxRate);

  const baseAmount = roundCurrency(qty * unitPrice);
  const discountAmount = Math.min(baseAmount, computeDiscount(baseAmount, input.discount));
  const netAmount = Math.max(0, baseAmount - discountAmount);
  const taxAmount = roundCurrency(netAmount * safeTaxRate);
  const totalAmount = netAmount + taxAmount;

  return {
    qty,
    unitPrice,
    baseAmount,
    discountAmount,
    netAmount,
    taxAmount,
    totalAmount,
  };
}

/**
 * Allocates an integer VND target total proportionally across weights using the
 * Largest Remainder (Hamilton) method so allocated integer amounts sum EXACTLY
 * to `targetTotal` with zero rounding drift across mixed-VAT lines.
 */
function allocateProportionally(weights: number[], totalWeight: number, targetTotal: number): number[] {
  if (weights.length === 0) return [];
  if (totalWeight <= 0 || targetTotal <= 0) return weights.map(() => 0);
  if (totalWeight === targetTotal) return weights.map((w) => Math.max(0, roundCurrency(w)));

  const floors: number[] = [];
  const remainders: Array<{ index: number; remainder: number }> = [];
  let floorSum = 0;

  for (let i = 0; i < weights.length; i += 1) {
    const weight = Math.max(0, weights[i] ?? 0);
    if (weight === 0) {
      floors.push(0);
      continue;
    }
    const exact = (weight * targetTotal) / totalWeight;
    const floored = Math.floor(exact);
    floors.push(floored);
    floorSum += floored;
    remainders.push({ index: i, remainder: exact - floored });
  }

  let leftover = Math.max(0, targetTotal - floorSum);
  if (leftover > 0 && remainders.length > 0) {
    remainders.sort((a, b) => {
      if (b.remainder !== a.remainder) return b.remainder - a.remainder;
      return a.index - b.index;
    });
    for (let i = 0; i < remainders.length && leftover > 0; i += 1) {
      floors[remainders[i]!.index] += 1;
      leftover -= 1;
    }
  }

  return floors;
}

function addTaxBucket(
  buckets: Map<number, { taxableAmount: number; taxAmount: number }>,
  rate: number,
  taxableAmount: number,
  taxAmount: number,
) {
  if (taxableAmount <= 0 && taxAmount <= 0) return;
  const key = normalizeRateKey(rate);
  const current = buckets.get(key) ?? { taxableAmount: 0, taxAmount: 0 };
  current.taxableAmount += taxableAmount;
  current.taxAmount += taxAmount;
  buckets.set(key, current);
}

function buildSortedTaxBreakdown(
  buckets: Map<number, { taxableAmount: number; taxAmount: number }>,
): TaxBreakdownItem[] {
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([rate, entry]) => ({
      rate,
      taxableAmount: entry.taxableAmount,
      taxAmount: entry.taxAmount,
    }));
}

