import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeDiscount, computeLine, computeOrderPricing } from "@/lib/pos/pricing";

describe("pos pricing (canonical browser-safe engine)", () => {
  it("stays 100% browser-safe with zero Prisma or Node built-in imports", () => {
    const pricingSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/pos/pricing.ts"),
      "utf8",
    );
    const promotionsSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/enterprise/promotions.ts"),
      "utf8",
    );

    expect(pricingSource).not.toMatch(/@prisma\/client|node:|from\s+["']fs["']|from\s+["']crypto["']/);
    expect(promotionsSource).not.toMatch(/@prisma\/client|node:|from\s+["']fs["']|from\s+["']crypto["']/);
  });

  it("computes percent discount safely including NaN and Infinity", () => {
    expect(computeDiscount(100000, { type: "PERCENT", value: 10 })).toBe(10000);
    expect(computeDiscount(100000, { type: "PERCENT", value: 200 })).toBe(100000);
    expect(computeDiscount(100000, { type: "PERCENT", value: -5 })).toBe(0);
    expect(computeDiscount(100000, { type: "PERCENT", value: Number.NaN })).toBe(0);
    expect(computeDiscount(100000, { type: "PERCENT", value: Number.POSITIVE_INFINITY })).toBe(0);
    expect(computeDiscount(100000, { type: "PERCENT", value: Number.NEGATIVE_INFINITY })).toBe(0);
  });

  it("computes line amount with discount and tax", () => {
    const line = computeLine({
      qty: 2,
      unitPrice: 30000,
      discount: { type: "AMOUNT", value: 5000 },
      taxRate: 0.08,
    });
    expect(line.baseAmount).toBe(60000);
    expect(line.discountAmount).toBe(5000);
    expect(line.netAmount).toBe(55000);
    expect(line.taxAmount).toBe(4400);
    expect(line.totalAmount).toBe(59400);
  });

  it("clamps invalid inputs", () => {
    const line = computeLine({
      qty: -1,
      unitPrice: -100,
      discount: { type: "AMOUNT", value: 99999 },
      taxRate: -1,
    });
    expect(line.baseAmount).toBe(0);
    expect(line.discountAmount).toBe(0);
    expect(line.netAmount).toBe(0);
    expect(line.taxAmount).toBe(0);
    expect(line.totalAmount).toBe(0);
  });

  it("distributes order-level discount into tax base", () => {
    const totals = computeOrderPricing({
      lines: [
        { qty: 1, unitPrice: 50000, discount: { type: "NONE" }, taxRate: 0.1 },
        { qty: 1, unitPrice: 50000, discount: { type: "NONE" }, taxRate: 0.1 },
      ],
      orderDiscount: { type: "AMOUNT", value: 10000 },
    });

    expect(totals.subtotal).toBe(100000);
    expect(totals.orderDiscountAmount).toBe(10000);
    expect(totals.taxableAmount).toBe(90000);
    expect(totals.taxTotal).toBe(9000);
    expect(totals.grandTotal).toBe(99000);
    expect(totals.taxBreakdown).toEqual([{ rate: 0.1, taxableAmount: 90000, taxAmount: 9000 }]);
  });

  it("computes Exclusive mixed 8%/10% VAT with proportional discount allocation and taxBreakdown", () => {
    const totals = computeOrderPricing({
      lines: [
        { qty: 2, unitPrice: 50000, taxRate: 0.08 }, // Food: 100,000 @ 8%
        { qty: 1, unitPrice: 100000, taxRate: 0.1 }, // Alcohol: 100,000 @ 10%
      ],
      orderDiscount: { type: "AMOUNT", value: 20000 }, // 10% off 200,000 -> 90k Food, 90k Alcohol
    });

    expect(totals.subtotal).toBe(200000);
    expect(totals.orderDiscountAmount).toBe(20000);
    expect(totals.taxableAmount).toBe(180000);
    // Food: 90,000 * 8% = 7,200; Alcohol: 90,000 * 10% = 9,000
    expect(totals.lines[0]?.netAmount).toBe(90000);
    expect(totals.lines[0]?.taxAmount).toBe(7200);
    expect(totals.lines[1]?.netAmount).toBe(90000);
    expect(totals.lines[1]?.taxAmount).toBe(9000);
    expect(totals.taxTotal).toBe(16200);
    expect(totals.grandTotal).toBe(196200);
    expect(totals.taxBreakdown).toEqual([
      { rate: 0.08, taxableAmount: 90000, taxAmount: 7200 },
      { rate: 0.1, taxableAmount: 90000, taxAmount: 9000 },
    ]);
  });

  it("back-calculates Inclusive VAT accurately for mixed 8%/10% lines without double-taxing", () => {
    const totals = computeOrderPricing({
      lines: [
        { qty: 1, unitPrice: 108000, taxRate: 0.08 }, // net 100,000 + tax 8,000
        { qty: 1, unitPrice: 110000, taxRate: 0.1 }, // net 100,000 + tax 10,000
      ],
      taxInclusive: true,
    });

    expect(totals.taxInclusive).toBe(true);
    expect(totals.subtotal).toBe(218000);
    expect(totals.lines[0]?.netAmount).toBe(100000);
    expect(totals.lines[0]?.taxAmount).toBe(8000);
    expect(totals.lines[0]?.totalAmount).toBe(108000);
    expect(totals.lines[1]?.netAmount).toBe(100000);
    expect(totals.lines[1]?.taxAmount).toBe(10000);
    expect(totals.lines[1]?.totalAmount).toBe(110000);
    expect(totals.taxableAmount).toBe(200000);
    expect(totals.taxTotal).toBe(18000);
    expect(totals.grandTotal).toBe(218000);
    expect(totals.taxBreakdown).toEqual([
      { rate: 0.08, taxableAmount: 100000, taxAmount: 8000 },
      { rate: 0.1, taxableAmount: 100000, taxAmount: 10000 },
    ]);

    // Non-divisible inclusive VND back-calculation: 100,000 @ 8% -> tax = round(100000 - 100000/1.08) = 7407, net = 92593
    const nonExact = computeOrderPricing({
      lines: [{ qty: 1, unitPrice: 100000, taxRate: 0.08 }],
      taxInclusive: true,
    });
    expect(nonExact.taxTotal).toBe(7407);
    expect(nonExact.taxableAmount).toBe(92593);
    expect(nonExact.taxableAmount + nonExact.taxTotal).toBe(100000);
    expect(nonExact.grandTotal).toBe(100000);
  });

  it("applies Service Charge (both untaxed and taxed) and Non-taxable Surcharge in exact pipeline order", () => {
    // Exclusive VAT with 5% service charge (untaxed) + 15,000 non-taxable surcharge
    const untaxedSc = computeOrderPricing({
      lines: [{ qty: 2, unitPrice: 50000, taxRate: 0.08 }], // netGoods = 100,000
      serviceChargeRate: 0.05, // 5,000
      surcharge: 15000,
    });
    expect(untaxedSc.serviceChargeRate).toBe(0.05);
    expect(untaxedSc.serviceChargeAmount).toBe(5000);
    expect(untaxedSc.taxableAmount).toBe(100000);
    expect(untaxedSc.taxTotal).toBe(8000); // surcharge & untaxed SC not taxed
    expect(untaxedSc.surcharge).toBe(15000);
    expect(untaxedSc.grandTotal).toBe(100000 + 5000 + 8000 + 15000);

    // Exclusive VAT with 5% service charge taxed at 8% + 15,000 non-taxable surcharge
    const taxedSc = computeOrderPricing({
      lines: [{ qty: 2, unitPrice: 50000, taxRate: 0.08 }],
      serviceChargeRate: 0.05,
      serviceChargeTaxRate: 0.08, // 5,000 * 0.08 = 400
      surcharge: 15000,
    });
    expect(taxedSc.serviceChargeAmount).toBe(5000);
    expect(taxedSc.taxableAmount).toBe(105000);
    expect(taxedSc.taxTotal).toBe(8400);
    expect(taxedSc.taxBreakdown).toEqual([{ rate: 0.08, taxableAmount: 105000, taxAmount: 8400 }]);
    expect(taxedSc.grandTotal).toBe(100000 + 5000 + 8400 + 15000);

    // Inclusive VAT with 5% service charge (tax-inclusive at 8%) + 10,000 surcharge
    const inclusiveSc = computeOrderPricing({
      lines: [{ qty: 1, unitPrice: 108000, taxRate: 0.08 }],
      serviceChargeRate: 0.05, // round(108000 * 0.05) = 5400
      serviceChargeTaxRate: 0.08, // back-calc tax = round(5400 - 5400/1.08) = 400, net = 5000
      taxInclusive: true,
      surcharge: 10000,
    });
    expect(inclusiveSc.serviceChargeAmount).toBe(5400);
    expect(inclusiveSc.taxableAmount).toBe(105000);
    expect(inclusiveSc.taxTotal).toBe(8400);
    expect(inclusiveSc.grandTotal).toBe(108000 + 5400 + 10000);
  });

  it("stacks line discount -> promotionDiscount -> manual orderDiscount in canonical order", () => {
    // Subtotal 200,000; Line discount 20,000 -> postLineDiscount = 180,000
    // Promotion discount 30,000 -> afterPromo = 150,000
    // Manual order discount 10% on afterPromo = 15,000 -> netGoods = 135,000
    // Service charge 5% on 135,000 = 6,750
    // Tax 8% on 135,000 = 10,800
    // Non-taxable surcharge = 10,000
    // Grand total = 135,000 + 6,750 + 10,800 + 10,000 = 162,550
    const totals = computeOrderPricing({
      lines: [
        {
          qty: 2,
          unitPrice: 100000,
          discount: { type: "AMOUNT", value: 20000 },
          taxRate: 0.08,
        },
      ],
      promotionDiscount: 30000,
      orderDiscount: { type: "PERCENT", value: 10 },
      serviceChargeRate: 0.05,
      surcharge: 10000,
    });

    expect(totals.subtotal).toBe(200000);
    expect(totals.lineDiscountTotal).toBe(20000);
    expect(totals.promotionDiscount).toBe(30000);
    expect(totals.orderDiscountAmount).toBe(15000);
    expect(totals.totalDiscount).toBe(65000);
    expect(totals.serviceChargeAmount).toBe(6750);
    expect(totals.taxableAmount).toBe(135000);
    expect(totals.taxTotal).toBe(10800);
    expect(totals.surcharge).toBe(10000);
    expect(totals.grandTotal).toBe(162550);
  });

  it("maintains strict integer VND rounding with zero drift across equal lines", () => {
    // 3 equal lines of 10,000 = 30,000; orderDiscount = 10,000 -> netGoods = 20,000
    // Largest-remainder allocation produces [6667, 6667, 6666] summing to EXACT 20,000
    const totals = computeOrderPricing({
      lines: [
        { qty: 1, unitPrice: 10000, taxRate: 0.08 },
        { qty: 1, unitPrice: 10000, taxRate: 0.08 },
        { qty: 1, unitPrice: 10000, taxRate: 0.08 },
      ],
      orderDiscount: { type: "AMOUNT", value: 10000 },
    });

    expect(totals.lines.map((l) => l.netAmount)).toEqual([6667, 6667, 6666]);
    expect(totals.taxableAmount).toBe(20000);
    expect(Number.isInteger(totals.taxTotal)).toBe(true);
    expect(Number.isInteger(totals.grandTotal)).toBe(true);
    expect(totals.grandTotal).toBe(totals.taxableAmount + totals.taxTotal);
  });

  it("zeros out all lines, tax, service charge, and grandTotal on 100% discount", () => {
    const totalsPercent = computeOrderPricing({
      lines: [
        { qty: 2, unitPrice: 50000, discount: { type: "NONE" }, taxRate: 0.08 },
        { qty: 1, unitPrice: 30000, discount: { type: "AMOUNT", value: 5000 }, taxRate: 0.1 },
      ],
      orderDiscount: { type: "PERCENT", value: 100 },
      serviceChargeRate: 0.05,
    });

    expect(totalsPercent.subtotal).toBe(130000);
    expect(totalsPercent.lineDiscountTotal).toBe(5000);
    expect(totalsPercent.promotionDiscount).toBe(0);
    expect(totalsPercent.orderDiscountAmount).toBe(125000);
    expect(totalsPercent.totalDiscount).toBe(130000);
    expect(totalsPercent.serviceChargeAmount).toBe(0);
    expect(totalsPercent.taxableAmount).toBe(0);
    expect(totalsPercent.taxTotal).toBe(0);
    expect(totalsPercent.taxBreakdown).toEqual([]);
    expect(totalsPercent.grandTotal).toBe(0);
    for (const line of totalsPercent.lines) {
      expect(line.netAmount).toBe(0);
      expect(line.taxAmount).toBe(0);
      expect(line.totalAmount).toBe(0);
    }

    const totalsAmount = computeOrderPricing({
      lines: [{ qty: 1, unitPrice: 50000, discount: { type: "NONE" }, taxRate: 0.08 }],
      orderDiscount: { type: "AMOUNT", value: 999999 },
    });
    expect(totalsAmount.orderDiscountAmount).toBe(50000);
    expect(totalsAmount.taxableAmount).toBe(0);
    expect(totalsAmount.taxTotal).toBe(0);
    expect(totalsAmount.grandTotal).toBe(0);

    // 100% covered by promotionDiscount
    const totalsPromo = computeOrderPricing({
      lines: [{ qty: 1, unitPrice: 50000, taxRate: 0.1 }],
      promotionDiscount: 100000,
      orderDiscount: { type: "PERCENT", value: 10 },
      serviceChargeRate: 0.05,
    });
    expect(totalsPromo.promotionDiscount).toBe(50000);
    expect(totalsPromo.orderDiscountAmount).toBe(0);
    expect(totalsPromo.serviceChargeAmount).toBe(0);
    expect(totalsPromo.taxTotal).toBe(0);
    expect(totalsPromo.grandTotal).toBe(0);
  });

  it("computes decimal weight quantities accurately with strict integer VND rounding", () => {
    const seafoodLine = computeLine({
      qty: 1.25,
      unitPrice: 200000,
      taxRate: 0.08,
    });
    expect(seafoodLine.qty).toBe(1.25);
    expect(seafoodLine.baseAmount).toBe(250000);
    expect(seafoodLine.netAmount).toBe(250000);
    expect(seafoodLine.taxAmount).toBe(20000);
    expect(seafoodLine.totalAmount).toBe(270000);

    const lightWeightLine = computeLine({
      qty: 0.35,
      unitPrice: 180000,
      taxRate: 0.1,
    });
    expect(lightWeightLine.qty).toBe(0.35);
    expect(lightWeightLine.baseAmount).toBe(63000);
    expect(lightWeightLine.netAmount).toBe(63000);
    expect(lightWeightLine.taxAmount).toBe(6300);
    expect(lightWeightLine.totalAmount).toBe(69300);

    // 3-decimal quantization & integer VND rounding: 0.3333 -> 0.333, round(0.333 * 199000) = 66267
    const subGramLine = computeLine({
      qty: 0.3333,
      unitPrice: 199000,
      taxRate: 0.08,
    });
    expect(subGramLine.qty).toBe(0.333);
    expect(subGramLine.baseAmount).toBe(66267);
    expect(Number.isInteger(subGramLine.taxAmount)).toBe(true);
    expect(Number.isInteger(subGramLine.totalAmount)).toBe(true);
  });

  it("allocates proportional discount across decimal-weight mixed-VAT lines with zero VND rounding drift", () => {
    // Line 0: 1.25 kg * 200,000 = 250,000 @ 8% VAT
    // Line 1: 0.35 kg * 180,000 =  63,000 @ 10% VAT
    // Subtotal = 313,000; orderDiscount = 33,000 -> netGoods = 280,000
    // Largest-remainder proportional allocation:
    //   250,000 * 280,000 / 313,000 = 223,642.1725... -> 223,642
    //    63,000 * 280,000 / 313,000 =  56,357.8274... ->  56,358 (+1 remainder)
    // Sum = 223,642 + 56,358 = 280,000 exact!
    // VAT: round(223,642 * 0.08) = 17,891; round(56,358 * 0.10) = 5,636; total tax = 23,527
    const exclusive = computeOrderPricing({
      lines: [
        { qty: 1.25, unitPrice: 200000, taxRate: 0.08 },
        { qty: 0.35, unitPrice: 180000, taxRate: 0.1 },
      ],
      orderDiscount: { type: "AMOUNT", value: 33000 },
    });

    expect(exclusive.subtotal).toBe(313000);
    expect(exclusive.orderDiscountAmount).toBe(33000);
    expect(exclusive.lines[0]?.baseAmount).toBe(250000);
    expect(exclusive.lines[1]?.baseAmount).toBe(63000);
    expect(exclusive.lines.map((l) => l.netAmount)).toEqual([223642, 56358]);
    expect(exclusive.taxableAmount).toBe(280000);
    expect(exclusive.lines[0]?.taxAmount).toBe(17891);
    expect(exclusive.lines[1]?.taxAmount).toBe(5636);
    expect(exclusive.taxTotal).toBe(23527);
    expect(exclusive.grandTotal).toBe(303527);
    expect(exclusive.taxBreakdown).toEqual([
      { rate: 0.08, taxableAmount: 223642, taxAmount: 17891 },
      { rate: 0.1, taxableAmount: 56358, taxAmount: 5636 },
    ]);
    expect(Number.isInteger(exclusive.grandTotal)).toBe(true);

    // Inclusive VAT with decimal weights & proportional discount: taxableAmount + taxTotal === grandTotal === 280,000
    const inclusive = computeOrderPricing({
      lines: [
        { qty: 1.25, unitPrice: 200000, taxRate: 0.08 },
        { qty: 0.35, unitPrice: 180000, taxRate: 0.1 },
      ],
      orderDiscount: { type: "AMOUNT", value: 33000 },
      taxInclusive: true,
    });

    expect(inclusive.subtotal).toBe(313000);
    expect(inclusive.grandTotal).toBe(280000);
    expect(inclusive.taxableAmount + inclusive.taxTotal).toBe(280000);
    expect(Number.isInteger(inclusive.taxableAmount)).toBe(true);
    expect(Number.isInteger(inclusive.taxTotal)).toBe(true);
    expect(Number.isInteger(inclusive.grandTotal)).toBe(true);
  });
});
