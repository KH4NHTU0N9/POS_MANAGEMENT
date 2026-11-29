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
  return Math.round(qty * 1000) / 1000;
}

export function sanitizeAmount(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  if (amount <= 0) return 0;
  return roundCurrency(amount);
}

export function resolveTimedLineUnitPrice(
  chargeTotalAmount: number,
  modifierExtra: number = 0,
): number {
  return sanitizeAmount(chargeTotalAmount) + sanitizeAmount(modifierExtra);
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

/**
 * Canonical browser-safe order pricing pipeline (Square / Toast / Sapo / NĐ 70/2025):
 * 1. Line baseAmount = round(qty * unitPrice)
 * 2. Line discount -> postLineDiscount = max(0, subtotal - lineDiscountTotal)
 * 3. Promotion discount (clamped to postLineDiscount) -> afterPromo
 * 4. Manual order discount (applied on afterPromo) -> netGoods; allocate
 *    (promotionDiscount + orderDiscountAmount) proportionally across lines
 * 5. Service charge = round(netGoods * serviceChargeRate)
 * 6. Tax (Exclusive forward calc OR Inclusive back-calc per line + service charge)
 * 7. Non-taxable surcharge -> grandTotal (strict integer VND >= 0)
 */
export function computeOrderPricing(input: OrderPricingInput): OrderPricingResult {
  const taxInclusive = Boolean(input.taxInclusive);
  const serviceChargeRate = sanitizeRate(input.serviceChargeRate, 1);
  const serviceChargeTaxRate = sanitizeRate(input.serviceChargeTaxRate);
  const surcharge = sanitizeAmount(input.surcharge ?? 0);

  // Steps 1 & 2: Line base amounts and line-level discounts
  const baseLines = input.lines.map((lineInput) => {
    const qty = sanitizeQty(lineInput.qty);
    const unitPrice = sanitizeAmount(lineInput.unitPrice);
    const taxRate = sanitizeRate(lineInput.taxRate);
    const baseAmount = roundCurrency(qty * unitPrice);
    const discountAmount = Math.min(baseAmount, computeDiscount(baseAmount, lineInput.discount));
    const postLineAmount = Math.max(0, baseAmount - discountAmount);
    return {
      qty,
      unitPrice,
      taxRate,
      baseAmount,
      discountAmount,
      postLineAmount,
    };
  });

  const subtotal = baseLines.reduce((sum, line) => sum + line.baseAmount, 0);
  const lineDiscountTotal = baseLines.reduce((sum, line) => sum + line.discountAmount, 0);
  const postLineDiscount = Math.max(0, subtotal - lineDiscountTotal);

  // Step 3: Promotion discount (clamped to postLineDiscount)
  const promotionDiscount = Math.min(postLineDiscount, sanitizeAmount(input.promotionDiscount ?? 0));
  const afterPromo = Math.max(0, postLineDiscount - promotionDiscount);

  // Step 4: Manual order discount (applied on afterPromo)
  const orderDiscountAmount = Math.min(afterPromo, computeDiscount(afterPromo, input.orderDiscount));
  const netGoods = Math.max(0, afterPromo - orderDiscountAmount);
  const totalDiscount = lineDiscountTotal + promotionDiscount + orderDiscountAmount;

  // 100% discount or empty goods fast path
  if (postLineDiscount === 0 || netGoods === 0) {
    const zeroLines: PricingLineResult[] = baseLines.map((line) => ({
      qty: line.qty,
      unitPrice: line.unitPrice,
      baseAmount: line.baseAmount,
      discountAmount: line.discountAmount,
      netAmount: 0,
      taxAmount: 0,
      totalAmount: 0,
    }));

    return {
      lines: zeroLines,
      subtotal,
      lineDiscountTotal,
      promotionDiscount,
      orderDiscountAmount,
      totalDiscount,
      serviceChargeRate,
      serviceChargeAmount: 0,
      surcharge,
      taxInclusive,
      taxableAmount: 0,
      taxTotal: 0,
      taxBreakdown: [],
      grandTotal: Math.max(0, roundCurrency(surcharge)),
    };
  }

  // Proportionally allocate (promotionDiscount + orderDiscountAmount) across lines
  const allocatedLineAmounts = allocateProportionally(
    baseLines.map((line) => line.postLineAmount),
    postLineDiscount,
    netGoods,
  );

  // Step 5: Service charge on netGoods
  const serviceChargeAmount = roundCurrency(netGoods * serviceChargeRate);

  // Step 6: Tax calculation (Exclusive vs Inclusive back-calc) + taxBreakdown
  const taxBuckets = new Map<number, { taxableAmount: number; taxAmount: number }>();

  const computedLines: PricingLineResult[] = baseLines.map((line, index) => {
    const allocated = allocatedLineAmounts[index] ?? 0;
    if (allocated <= 0) {
      return {
        qty: line.qty,
        unitPrice: line.unitPrice,
        baseAmount: line.baseAmount,
        discountAmount: line.discountAmount,
        netAmount: 0,
        taxAmount: 0,
        totalAmount: 0,
      };
    }

    if (taxInclusive) {
      const taxAmount =
        line.taxRate > 0 ? roundCurrency(allocated - allocated / (1 + line.taxRate)) : 0;
      const netAmount = Math.max(0, allocated - taxAmount);
      addTaxBucket(taxBuckets, line.taxRate, netAmount, taxAmount);
      return {
        qty: line.qty,
        unitPrice: line.unitPrice,
        baseAmount: line.baseAmount,
        discountAmount: line.discountAmount,
        netAmount,
        taxAmount,
        totalAmount: allocated,
      };
    }

    const netAmount = allocated;
    const taxAmount = roundCurrency(netAmount * line.taxRate);
    addTaxBucket(taxBuckets, line.taxRate, netAmount, taxAmount);
    return {
      qty: line.qty,
      unitPrice: line.unitPrice,
      baseAmount: line.baseAmount,
      discountAmount: line.discountAmount,
      netAmount,
      taxAmount,
      totalAmount: netAmount + taxAmount,
    };
  });

  let serviceChargeTax = 0;
  let serviceChargeTaxable = 0;

  if (serviceChargeAmount > 0 && serviceChargeTaxRate > 0) {
    if (taxInclusive) {
      serviceChargeTax = roundCurrency(
        serviceChargeAmount - serviceChargeAmount / (1 + serviceChargeTaxRate),
      );
      serviceChargeTaxable = Math.max(0, serviceChargeAmount - serviceChargeTax);
    } else {
      serviceChargeTaxable = serviceChargeAmount;
      serviceChargeTax = roundCurrency(serviceChargeAmount * serviceChargeTaxRate);
    }
    addTaxBucket(taxBuckets, serviceChargeTaxRate, serviceChargeTaxable, serviceChargeTax);
  }

  const linesTaxableTotal = computedLines.reduce((sum, line) => sum + line.netAmount, 0);
  const linesTaxTotal = computedLines.reduce((sum, line) => sum + line.taxAmount, 0);
  const taxableAmount = linesTaxableTotal + serviceChargeTaxable;
  const taxTotal = linesTaxTotal + serviceChargeTax;
  const taxBreakdown = buildSortedTaxBreakdown(taxBuckets);

  // Step 7: Grand total + non-taxable surcharge (strict integer VND >= 0)
  const grandTotalBeforeSurcharge = taxInclusive
    ? netGoods + serviceChargeAmount
    : netGoods + serviceChargeAmount + taxTotal;
  const grandTotal = Math.max(0, roundCurrency(grandTotalBeforeSurcharge + surcharge));

  return {
    lines: computedLines,
    subtotal,
    lineDiscountTotal,
    promotionDiscount,
    orderDiscountAmount,
    totalDiscount,
    serviceChargeRate,
    serviceChargeAmount,
    surcharge,
    taxInclusive,
    taxableAmount,
    taxTotal,
    taxBreakdown,
    grandTotal,
  };
}
