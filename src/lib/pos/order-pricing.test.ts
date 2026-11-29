import { ItemStatus } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildMergedOrderPricing } from "@/app/api/orders/_serialize";
import {
  calculateOrderTotals,
  calculateOrderTotalsInTx,
  PROMO_INVALID_OR_INELIGIBLE,
  PromotionCodeError,
} from "@/lib/pos/order-pricing";
import { computeOrderPricing } from "@/lib/pos/pricing";

const mocks = vi.hoisted(() => ({
  orderFindUnique: vi.fn(),
  priceBookEntryFindMany: vi.fn(),
  branchFindUnique: vi.fn(),
  branchSettingFindMany: vi.fn(),
  taxRuleFindMany: vi.fn(),
  modifierOptionFindMany: vi.fn(),
  promotionFindMany: vi.fn(),
  voucherCodeFindUnique: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    order: { findUnique: mocks.orderFindUnique },
    priceBookEntry: { findMany: mocks.priceBookEntryFindMany },
    branch: { findUnique: mocks.branchFindUnique },
    branchSetting: { findMany: mocks.branchSettingFindMany },
    taxRule: { findMany: mocks.taxRuleFindMany },
    modifierOption: { findMany: mocks.modifierOptionFindMany },
    promotion: { findMany: mocks.promotionFindMany },
    voucherCode: { findUnique: mocks.voucherCodeFindUnique },
  },
}));

function setupDefaultBranchMocks(options?: {
  regionId?: string;
  taxRate?: number;
  serviceChargeRate?: number;
  settings?: Array<{ key: string; value: string; enabled: boolean }>;
  taxRules?: Array<{ taxCategoryId: string; rate: number }>;
  promotions?: Array<Record<string, unknown>>;
}) {
  mocks.branchFindUnique.mockResolvedValue({
    regionId: options?.regionId ?? "reg-1",
    taxRate: options?.taxRate ?? 0.08,
    serviceChargeRate: options?.serviceChargeRate ?? 0,
  });
  mocks.branchSettingFindMany.mockResolvedValue(options?.settings ?? []);
  mocks.taxRuleFindMany.mockResolvedValue(
    options?.taxRules ?? [{ taxCategoryId: "tc-food", rate: 0.08 }],
  );
  mocks.promotionFindMany.mockResolvedValue(options?.promotions ?? []);
}

describe("order pricing (unified server & client canonical pipeline)", () => {
  const fixedNow = new Date("2026-06-15T12:00:00.000Z");

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.priceBookEntryFindMany.mockResolvedValue([]);
    mocks.modifierOptionFindMany.mockResolvedValue([]);
    mocks.voucherCodeFindUnique.mockResolvedValue(null);
    setupDefaultBranchMocks();
  });

  it("uses TaxRule.rate directly and adds legacy ModifierOption.extraPrice to unitPrice identically to computeOrderPricing", async () => {
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: "ord-1",
      branchId: "b1",
      pricing: { orderDiscount: { type: "PERCENT", value: 10 } },
      customer: null,
      items: [
        {
          id: "item-1",
          variantId: "v1",
          quantity: 2,
          status: ItemStatus.PENDING,
          unitPrice: { toNumber: () => 0 },
          itemModifiers: [],
          modifiers: {
            selected: [{ modifierOptionId: "mod-1", qty: 1 }],
            pricing: { discount: { type: "NONE" } },
          },
          variant: { product: { categoryId: "cat-bev", taxCategoryId: "tc-food" } },
        },
      ],
    });
    // branchEntries then globalEntries
    mocks.priceBookEntryFindMany
      .mockResolvedValueOnce([{ variantId: "v1", price: 35000 }])
      .mockResolvedValueOnce([]);
    mocks.modifierOptionFindMany.mockResolvedValueOnce([
      { id: "mod-1", extraPrice: { toNumber: () => 5000 } },
    ]);

    const result = await calculateOrderTotals("ord-1", { now: fixedNow });
    const clientPreview = computeOrderPricing({
      lines: [{ qty: 2, unitPrice: 40000, discount: { type: "NONE" }, taxRate: 0.08 }],
      orderDiscount: { type: "PERCENT", value: 10 },
    });

    // Base 35000 + modifier 5000 = 40000 * 2 = 80000; 10% order discount = 8000 -> net 72000; 8% tax = 5760 -> grand 77760
    expect(result.computed).toEqual(clientPreview);
    expect(result.finalGrandTotal).toBe(77760);
    expect(result.computed.subtotal).toBe(80000);
    expect(result.computed.orderDiscountAmount).toBe(8000);
    expect(result.computed.taxableAmount).toBe(72000);
    expect(result.computed.taxTotal).toBe(5760);
    expect(result.computed.grandTotal).toBe(77760);
  });

  it("prices normalized itemModifiers identically to legacy modifiers and excludes CANCELLED items", async () => {
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: "ord-norm",
      branchId: "b1",
      pricing: null,
      customer: null,
      items: [
        {
          id: "item-active",
          variantId: "v1",
          quantity: 2,
          status: ItemStatus.PREPARING,
          unitPrice: 40000,
          itemModifiers: [
            { id: "im-1", modifierOptionId: "mod-1", nameSnapshot: "Trân châu", extraPriceSnapshot: 5000 },
          ],
          modifiers: {
            pricing: { unitPrice: 35000, discount: { type: "NONE" } },
          },
          variant: { product: { categoryId: "cat-bev", taxCategoryId: "tc-food" } },
        },
        {
          id: "item-cancelled",
          variantId: "v2",
          quantity: 5,
          status: ItemStatus.CANCELLED,
          unitPrice: 55000,
          itemModifiers: [],
          modifiers: {
            pricing: { unitPrice: 55000, discount: { type: "NONE" } },
          },
          variant: { product: { categoryId: "cat-food", taxCategoryId: "tc-food" } },
        },
      ],
    });

    const result = await calculateOrderTotals("ord-norm", { now: fixedNow });

    // Only item-active (2 * 40,000 = 80,000) is included; cancelled item (5 * 55,000) is excluded!
    expect(mocks.modifierOptionFindMany).not.toHaveBeenCalled();
    expect(result.computed.lines).toHaveLength(1);
    expect(result.computed.subtotal).toBe(80000);
    expect(result.computed.taxTotal).toBe(6400);
    expect(result.finalGrandTotal).toBe(86400);
  });

  it("matches computeOrderPricing for mixed 8%/10% VAT, promoCode + manual discount, service charge, and surcharge", async () => {
    setupDefaultBranchMocks({
      serviceChargeRate: 0.05,
      taxRules: [
        { taxCategoryId: "tc-food", rate: 0.08 },
        { taxCategoryId: "tc-alcohol", rate: 0.1 },
      ],
      promotions: [
        {
          id: "promo-welcome",
          code: "WELCOME10",
          name: "Giảm 10% hóa đơn từ 100.000 đ",
          status: "Đang chạy",
          stackingRule: "EXCLUSIVE",
          priority: 10,
          startDate: new Date("2026-01-01T00:00:00.000Z"),
          endDate: new Date("2027-12-31T23:59:59.000Z"),
          rules: {
            conditions: { minCartValue: 100000, branchIds: ["b1"] },
            action: { type: "PERCENT_DISCOUNT", value: 10 },
          },
        },
      ],
    });

    mocks.orderFindUnique.mockResolvedValueOnce({
      id: "ord-full",
      branchId: "b1",
      pricing: null,
      customer: { id: "cust-1", group: "VIP" },
      items: [
        {
          id: "i-food",
          variantId: "v-food",
          quantity: 1,
          status: ItemStatus.SERVED,
          unitPrice: 100000,
          itemModifiers: [],
          modifiers: { pricing: { unitPrice: 100000, discount: { type: "NONE" } } },
          variant: { product: { categoryId: "cat-food", taxCategoryId: "tc-food" } },
        },
        {
          id: "i-alc",
          variantId: "v-alc",
          quantity: 1,
          status: ItemStatus.SERVED,
          unitPrice: 100000,
          itemModifiers: [],
          modifiers: { pricing: { unitPrice: 100000, discount: { type: "NONE" } } },
          variant: { product: { categoryId: "cat-alc", taxCategoryId: "tc-alcohol" } },
        },
      ],
    });

    const serverResult = await calculateOrderTotals("ord-full", {
      promoCode: "welcome10", // case-insensitive match
      orderDiscount: { type: "AMOUNT", value: 10000 },
      surcharge: 15000,
      now: fixedNow,
    });

    // Subtotal 200,000 -> WELCOME10 (-20,000) -> afterPromo 180,000 -> manual (-10,000) -> netGoods 170,000
    // Allocated equally: 85,000 Food @ 8% (tax 6,800) + 85,000 Alcohol @ 10% (tax 8,500) -> taxTotal 15,300
    // Service charge 5% of 170,000 = 8,500
    // Surcharge = 15,000 -> grandTotal = 170,000 + 8,500 + 15,300 + 15,000 = 208,800
    const clientPreview = computeOrderPricing({
      lines: [
        { qty: 1, unitPrice: 100000, taxRate: 0.08 },
        { qty: 1, unitPrice: 100000, taxRate: 0.1 },
      ],
      promotionDiscount: 20000,
      orderDiscount: { type: "AMOUNT", value: 10000 },
      serviceChargeRate: 0.05,
      surcharge: 15000,
    });

    expect(serverResult.computed).toEqual(clientPreview);
    expect(serverResult.promoCode).toBe("WELCOME10");
    expect(serverResult.promotionDiscount).toBe(20000);
    expect(serverResult.appliedPromotions).toHaveLength(1);
    expect(serverResult.serviceChargeRate).toBe(0.05);
    expect(serverResult.serviceChargeAmount).toBe(8500);
    expect(serverResult.surcharge).toBe(15000);
    expect(serverResult.taxInclusive).toBe(false);
    expect(serverResult.finalGrandTotal).toBe(208800);
    expect(serverResult.computed.taxBreakdown).toEqual([
      { rate: 0.08, taxableAmount: 85000, taxAmount: 6800 },
      { rate: 0.1, taxableAmount: 85000, taxAmount: 8500 },
    ]);
  });

  it("supports tax.inclusive BranchSetting back-calculation identically to computeOrderPricing", async () => {
    setupDefaultBranchMocks({
      settings: [{ key: "tax.inclusive", value: "true", enabled: true }],
      taxRules: [{ taxCategoryId: "tc-food", rate: 0.08 }],
    });

    mocks.orderFindUnique.mockResolvedValueOnce({
      id: "ord-inc",
      branchId: "b1",
      pricing: null,
      customer: null,
      items: [
        {
          id: "i-1",
          variantId: "v-1",
          quantity: 1,
          status: ItemStatus.PENDING,
          unitPrice: 108000,
          itemModifiers: [],
          modifiers: null,
          variant: { product: { categoryId: "cat-food", taxCategoryId: "tc-food" } },
        },
      ],
    });

    const result = await calculateOrderTotals("ord-inc", { now: fixedNow });
    const clientPreview = computeOrderPricing({
      lines: [{ qty: 1, unitPrice: 108000, taxRate: 0.08 }],
      taxInclusive: true,
    });

    expect(result.taxInclusive).toBe(true);
    expect(result.computed).toEqual(clientPreview);
    expect(result.computed.taxableAmount).toBe(100000);
    expect(result.computed.taxTotal).toBe(8000);
    expect(result.finalGrandTotal).toBe(108000);
  });

  it("throws PROMO_INVALID_OR_INELIGIBLE on explicit invalid/ineligible promoCode, but drops stale saved promo gracefully", async () => {
    setupDefaultBranchMocks({
      promotions: [
        {
          id: "promo-1",
          code: "WELCOME10",
          name: "Giảm 10% từ 100k",
          status: "Đang chạy",
          stackingRule: "EXCLUSIVE",
          priority: 10,
          startDate: new Date("2026-01-01T00:00:00.000Z"),
          endDate: new Date("2027-12-31T23:59:59.000Z"),
          rules: {
            conditions: { minCartValue: 100000, branchIds: ["b1"] },
            action: { type: "PERCENT_DISCOUNT", value: 10 },
          },
        },
      ],
    });

    const smallOrder = {
      id: "ord-small",
      branchId: "b1",
      pricing: { promoCode: "WELCOME10" },
      customer: null,
      items: [
        {
          id: "i-1",
          variantId: "v-1",
          quantity: 1,
          status: ItemStatus.PENDING,
          unitPrice: 50000,
          itemModifiers: [],
          modifiers: null,
          variant: { product: { categoryId: "cat-food", taxCategoryId: "tc-food" } },
        },
      ],
    };

    // 1. Explicit unknown code -> throws PROMO_INVALID_OR_INELIGIBLE
    mocks.orderFindUnique.mockResolvedValueOnce(smallOrder);
    await expect(
      calculateOrderTotals("ord-small", { promoCode: "NOPE999", now: fixedNow }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof PromotionCodeError && err.code === PROMO_INVALID_OR_INELIGIBLE,
    );

    // 2. Explicit valid code whose minCartValue (100k) is not met (50k) -> throws PROMO_INVALID_OR_INELIGIBLE
    mocks.orderFindUnique.mockResolvedValueOnce(smallOrder);
    await expect(
      calculateOrderTotals("ord-small", { promoCode: "WELCOME10", now: fixedNow }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof PromotionCodeError && err.code === PROMO_INVALID_OR_INELIGIBLE,
    );

    // 3. No explicit override (recalculating after void dropped cart below minCartValue) -> drops saved promo gracefully
    mocks.orderFindUnique.mockResolvedValueOnce(smallOrder);
    const recalculated = await calculateOrderTotals("ord-small", { now: fixedNow });
    expect(recalculated.promoCode).toBeNull();
    expect(recalculated.promotionDiscount).toBe(0);
    expect(recalculated.finalGrandTotal).toBe(54000);
  });

  it("auto-applies promotions with rules.autoApply === true without silently applying voucher-only promos", async () => {
    setupDefaultBranchMocks({
      promotions: [
        {
          id: "promo-voucher",
          code: "WELCOME10",
          name: "Voucher 10%",
          status: "Đang chạy",
          stackingRule: "EXCLUSIVE",
          priority: 20,
          startDate: new Date("2026-01-01T00:00:00.000Z"),
          endDate: null,
          rules: {
            conditions: { minCartValue: 100000 },
            action: { type: "PERCENT_DISCOUNT", value: 10 },
          },
        },
        {
          id: "promo-happy",
          code: "HAPPY5K",
          name: "Happy Hour tự động giảm 5k",
          status: "Đang chạy",
          stackingRule: "STACKABLE",
          priority: 10,
          startDate: new Date("2026-01-01T00:00:00.000Z"),
          endDate: null,
          rules: {
            autoApply: true,
            conditions: { minCartValue: 50000 },
            action: { type: "FIXED_DISCOUNT", value: 5000 },
          },
        },
      ],
    });

    mocks.orderFindUnique.mockResolvedValueOnce({
      id: "ord-auto",
      branchId: "b1",
      pricing: null,
      customer: null,
      items: [
        {
          id: "i-1",
          variantId: "v-1",
          quantity: 1,
          status: ItemStatus.PENDING,
          unitPrice: 120000,
          itemModifiers: [],
          modifiers: null,
          variant: { product: { categoryId: "cat-food", taxCategoryId: "tc-food" } },
        },
      ],
    });

    const result = await calculateOrderTotals("ord-auto", { now: fixedNow });
    expect(result.promotionDiscount).toBe(5000);
    expect(result.appliedPromotions.map((p) => p.code)).toEqual(["HAPPY5K"]);
    expect(result.promoCode).toBeNull();
  });

  it("shares identical execution between calculateOrderTotalsInTx and calculateOrderTotals", async () => {
    const fakeTx = {
      order: { findUnique: mocks.orderFindUnique },
      priceBookEntry: { findMany: mocks.priceBookEntryFindMany },
      branch: { findUnique: mocks.branchFindUnique },
      branchSetting: { findMany: mocks.branchSettingFindMany },
      taxRule: { findMany: mocks.taxRuleFindMany },
      modifierOption: { findMany: mocks.modifierOptionFindMany },
      promotion: { findMany: mocks.promotionFindMany },
    };

    const orderFixture = {
      id: "ord-tx",
      branchId: "b1",
      pricing: { surcharge: 10000 },
      customer: null,
      items: [
        {
          id: "i-1",
          variantId: "v-1",
          quantity: 1,
          status: ItemStatus.PENDING,
          unitPrice: 100000,
          itemModifiers: [],
          modifiers: null,
          variant: { product: { categoryId: "cat-food", taxCategoryId: "tc-food" } },
        },
      ],
    };

    mocks.orderFindUnique.mockResolvedValueOnce(orderFixture);
    const txRes = await calculateOrderTotalsInTx(fakeTx as never, "ord-tx", { now: fixedNow });

    mocks.orderFindUnique.mockResolvedValueOnce(orderFixture);
    const stdRes = await calculateOrderTotals("ord-tx", { now: fixedNow });

    expect(txRes.computed).toEqual(stdRes.computed);
    expect(txRes.finalGrandTotal).toBe(118000);
    expect(stdRes.finalGrandTotal).toBe(118000);
  });

  it("does not double-count surcharge in buildMergedOrderPricing for both canonical and legacy callers", () => {
    // Canonical caller: computeOrderPricing already includes surcharge
    const canonicalComputed = computeOrderPricing({
      lines: [{ qty: 1, unitPrice: 100000, taxRate: 0.08 }],
      surcharge: 10000,
    });
    expect(canonicalComputed.grandTotal).toBe(118000);

    const mergedCanonical = buildMergedOrderPricing(null, canonicalComputed, {
      surcharge: 10000,
    }) as Record<string, unknown>;
    expect(mergedCanonical.surcharge).toBe(10000);
    expect(mergedCanonical.grandTotal).toBe(118000);
    expect(mergedCanonical.totalAmount).toBe(118000);

    // Legacy caller: computeOrderPricing omitted surcharge (0), passed surcharge only to buildMergedOrderPricing
    const legacyComputed = computeOrderPricing({
      lines: [{ qty: 1, unitPrice: 100000, taxRate: 0.08 }],
    });
    expect(legacyComputed.grandTotal).toBe(108000);

    const mergedLegacy = buildMergedOrderPricing(null, legacyComputed, {
      surcharge: 10000,
    }) as Record<string, unknown>;
    expect(mergedLegacy.surcharge).toBe(10000);
    expect(mergedLegacy.grandTotal).toBe(118000);
    expect(mergedLegacy.totalAmount).toBe(118000);
  });

  it("rejects negative unitPrice in item modifiers", async () => {
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: "ord-bad",
      branchId: "b1",
      pricing: null,
      customer: null,
      items: [
        {
          id: "item-1",
          variantId: "v1",
          quantity: 1,
          status: ItemStatus.PENDING,
          unitPrice: 0,
          itemModifiers: [],
          modifiers: { pricing: { unitPrice: -1000 } },
          variant: { product: { categoryId: "cat-food", taxCategoryId: "tc-food" } },
        },
      ],
    });

    await expect(calculateOrderTotals("ord-bad", { now: fixedNow })).rejects.toThrow(
      /Invalid unitPrice/,
    );
  });

  it("computes TIMED_SERVICE items from Product.hourlyRate (never OrderItem.unitPrice) and freezes once endedAt is set", async () => {
    const start = new Date("2026-06-15T11:20:00.000Z"); // 40m before fixedNow (12:00:00Z)
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: "ord-timed",
      branchId: "b1",
      pricing: { orderDiscount: { type: "PERCENT", value: 10 } },
      customer: null,
      items: [
        {
          id: "item-bida",
          variantId: "v-bida",
          quantity: 1,
          status: ItemStatus.PENDING,
          // Simulate stale/frozen OrderItem.unitPrice = 999999 — must NOT be used as hourlyRate!
          unitPrice: 999999,
          isTimedService: true,
          startedAt: start,
          endedAt: null,
          pausedAt: null,
          pausedSeconds: 600, // 10m paused -> 30m elapsed -> 2 x 15m blocks @ 120,000/h = 60,000
          itemModifiers: [
            { id: "im-cue", modifierOptionId: "m-cue", nameSnapshot: "Gậy VIP", extraPriceSnapshot: 20000 },
          ],
          modifiers: null,
          variant: {
            product: {
              categoryId: "cat-svc",
              taxCategoryId: "tc-food",
              productType: "TIMED_SERVICE",
              hourlyRate: 120000,
              billingUnitMinutes: 15,
              minChargeMinutes: 15,
              roundingMinutes: 15,
            },
          },
        },
        {
          id: "item-drink",
          variantId: "v-drink",
          quantity: 1,
          status: ItemStatus.SERVED,
          unitPrice: 20000,
          isTimedService: false,
          itemModifiers: [],
          modifiers: null,
          variant: { product: { categoryId: "cat-bev", taxCategoryId: "tc-food", productType: "STANDARD" } },
        },
      ],
    });

    const runningRes = await calculateOrderTotals("ord-timed", { now: fixedNow });
    // Timed: 60,000 + 20,000 mod = 80,000; Drink: 20,000 -> Subtotal 100,000
    // 10% order discount = 10,000 -> net 90,000 -> 8% tax = 7,200 -> grand 97,200
    expect(runningRes.computed).toEqual(
      computeOrderPricing({
        lines: [
          { qty: 1, unitPrice: 80000, taxRate: 0.08 },
          { qty: 1, unitPrice: 20000, taxRate: 0.08 },
        ],
        orderDiscount: { type: "PERCENT", value: 10 },
      }),
    );
    expect(runningRes.finalGrandTotal).toBe(97200);

    // Stopped timed item: advancing `now` by 5 hours produces identical frozen total
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: "ord-timed-stopped",
      branchId: "b1",
      pricing: null,
      customer: null,
      items: [
        {
          id: "item-bida",
          variantId: "v-bida",
          quantity: 1,
          status: ItemStatus.SERVED,
          unitPrice: 60000,
          isTimedService: true,
          startedAt: start,
          endedAt: new Date("2026-06-15T11:50:00.000Z"),
          pausedAt: null,
          pausedSeconds: 0,
          itemModifiers: [],
          modifiers: null,
          variant: {
            product: {
              categoryId: "cat-svc",
              taxCategoryId: "tc-food",
              productType: "TIMED_SERVICE",
              hourlyRate: 120000,
              billingUnitMinutes: 15,
              minChargeMinutes: 15,
              roundingMinutes: 15,
            },
          },
        },
      ],
    });

    const stoppedRes = await calculateOrderTotals("ord-timed-stopped", {
      now: new Date("2026-06-15T17:00:00.000Z"),
    });
    expect(stoppedRes.computed.subtotal).toBe(60000);
    expect(stoppedRes.finalGrandTotal).toBe(64800);
  });
});
