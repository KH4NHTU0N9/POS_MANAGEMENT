import { afterEach, describe, expect, it } from "vitest";
import { Role } from "@prisma/client";
import { buildCsv, sanitizeCsvCell } from "@/lib/csv";
import {
  buildCanonicalQuery,
  hmacSha256Hex,
  hmacSha512Hex,
  timingSafeEqual,
  verifyMomoSignature,
  verifyVnpaySignature,
} from "@/lib/payments/signature";
import {
  evaluatePromotion,
  evaluatePromotions,
  type PromotionCart,
} from "@/lib/enterprise/promotions";
import { formatVnd, getVnDateKey, getVnRangeStart, toNumber } from "@/lib/format";
import { can, listPermissions } from "@/lib/auth/rbac";
import { canAssignRole } from "@/lib/auth/policy";
import { getAuthSecretString } from "@/lib/auth/jwt";
import {
  checkDualKeyRateLimit,
  getClientIp,
  resetRateLimit,
} from "@/lib/auth/rate-limit";

describe("CSV export & formula injection protection (csv.ts)", () => {
  it("neutralizes spreadsheet formula prefixes (=, +, -, @, tab, CR)", () => {
    expect(sanitizeCsvCell("=cmd|' /C calc'!A0")).toBe("'=cmd|' /C calc'!A0");
    expect(sanitizeCsvCell("+1+1")).toBe("'+1+1");
    expect(sanitizeCsvCell("-2+3")).toBe("'-2+3");
    expect(sanitizeCsvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(sanitizeCsvCell("\t=1+1")).toBe(`"'\t=1+1"`);
    expect(sanitizeCsvCell("\r=1+1")).toBe(`"'\r=1+1"`);
  });

  it("escapes double quotes, commas, and newlines per RFC 4180", () => {
    expect(sanitizeCsvCell('Khách nói "ít đường"')).toBe('"Khách nói ""ít đường"""');
    expect(sanitizeCsvCell("Cà phê, sữa đá")).toBe('"Cà phê, sữa đá"');
    expect(sanitizeCsvCell("Dòng 1\nDòng 2")).toBe('"Dòng 1\nDòng 2"');
    expect(sanitizeCsvCell('=cmd|"calc",1')).toBe(`"'=cmd|""calc"",1"`);
  });

  it("handles null, undefined, numbers, and booleans cleanly", () => {
    expect(sanitizeCsvCell(null)).toBe("");
    expect(sanitizeCsvCell(undefined)).toBe("");
    expect(sanitizeCsvCell(0)).toBe("0");
    expect(sanitizeCsvCell(35000)).toBe("35000");
    expect(sanitizeCsvCell(true)).toBe("true");
  });

  it("builds UTF-8 BOM CSV with CRLF and sanitizes both headers and cells", () => {
    const csv = buildCsv(
      ["Mã đơn", "Khách hàng", "=Công thức"],
      [
        ["HD-001", 'Nguyễn "An"', "=cmd|' /C calc'!A0"],
        ["HD-002", "+1+1", "-2+3"],
        ["HD-003", "@SUM(A1)", "Bình thường, ổn"],
      ],
    );

    expect(csv.startsWith("\uFEFF")).toBe(true);
    const lines = csv.slice(1).split("\r\n");
    expect(lines).toEqual([
      "Mã đơn,Khách hàng,'=Công thức",
      `HD-001,"Nguyễn ""An""",'=cmd|' /C calc'!A0`,
      "HD-002,'+1+1,'-2+3",
      `HD-003,'@SUM(A1),"Bình thường, ổn"`,
    ]);
  });
});

describe("Payment webhook HMAC signatures (signature.ts)", () => {
  it("throws when secret is empty or whitespace-only", () => {
    expect(() => hmacSha256Hex("", "payload")).toThrow(/must not be empty/i);
    expect(() => hmacSha256Hex("   ", "payload")).toThrow(/must not be empty/i);
    expect(() => hmacSha512Hex("", "payload")).toThrow(/must not be empty/i);
    expect(() => hmacSha512Hex("\t\n ", "payload")).toThrow(/must not be empty/i);
  });

  it("compares strings in constant time and handles length mismatch", () => {
    expect(timingSafeEqual("abcdef", "abcdef")).toBe(true);
    expect(timingSafeEqual("abcdef", "abcdeg")).toBe(false);
    expect(timingSafeEqual("short", "much-longer")).toBe(false);
  });

  it("verifies valid MoMo signature and rejects tampered payload or bad secret", () => {
    const secret = "momo-webhook-secret-key-2026";
    const payload = {
      partnerCode: "MOMO",
      orderId: "ORD-1001",
      requestId: "REQ-1001",
      amount: 120000,
      resultCode: 0,
      message: "Successful.",
    };
    const canonical = buildCanonicalQuery(payload, { encode: false });
    const validSig = hmacSha256Hex(secret, canonical);

    expect(verifyMomoSignature({ ...payload, signature: validSig }, secret)).toBe(true);
    expect(verifyMomoSignature({ ...payload, signature: validSig.toUpperCase() }, secret)).toBe(true);
    expect(verifyMomoSignature(payload, secret, validSig)).toBe(true);

    // Tampered amount
    expect(verifyMomoSignature({ ...payload, amount: 1200, signature: validSig }, secret)).toBe(false);
    // Tampered extra field
    expect(verifyMomoSignature({ ...payload, extra: "injected", signature: validSig }, secret)).toBe(false);
    // Wrong secret / empty secret / missing signature
    expect(verifyMomoSignature({ ...payload, signature: validSig }, "wrong-secret")).toBe(false);
    expect(verifyMomoSignature({ ...payload, signature: validSig }, "")).toBe(false);
    expect(verifyMomoSignature(payload, secret)).toBe(false);
  });

  it("verifies valid VNPay signature and rejects tampered params or bad secret", () => {
    const secret = "vnpay-webhook-secret-key-2026";
    const params = {
      vnp_TxnRef: "ORD-2002",
      vnp_Amount: "15000000",
      vnp_OrderInfo: "Thanh toan don hang 2002",
      vnp_ResponseCode: "00",
      vnp_TransactionStatus: "00",
    };
    const canonical = buildCanonicalQuery(params, { encode: true });
    expect(canonical).toContain("vnp_OrderInfo=Thanh+toan+don+hang+2002");

    const validSig = hmacSha512Hex(secret, canonical);

    expect(
      verifyVnpaySignature(
        { ...params, vnp_SecureHashType: "SHA512", vnp_SecureHash: validSig },
        secret,
      ),
    ).toBe(true);
    expect(verifyVnpaySignature({ ...params, vnp_SecureHash: validSig.toUpperCase() }, secret)).toBe(true);
    expect(verifyVnpaySignature(params, secret, validSig)).toBe(true);

    // Tampered payload
    expect(
      verifyVnpaySignature({ ...params, vnp_Amount: "100", vnp_SecureHash: validSig }, secret),
    ).toBe(false);
    expect(
      verifyVnpaySignature({ ...params, vnp_ResponseCode: "24", vnp_SecureHash: validSig }, secret),
    ).toBe(false);
    // Wrong secret / empty secret / missing signature
    expect(verifyVnpaySignature({ ...params, vnp_SecureHash: validSig }, "wrong")).toBe(false);
    expect(verifyVnpaySignature({ ...params, vnp_SecureHash: validSig }, "")).toBe(false);
    expect(verifyVnpaySignature(params, secret)).toBe(false);
  });
});

describe("Promotion evaluation rules & stacking (promotions.ts)", () => {
  const now = new Date("2026-11-26T05:00:00.000Z");

  const baseCart: PromotionCart = {
    subtotal: 200000,
    branchId: "branch-1",
    customerTier: "VIP",
    items: [
      { price: 40000, quantity: 2, product: { categoryId: "cat-bev" } }, // 80,000
      { price: 120000, quantity: 1, product: { categoryId: "cat-food" } }, // 120,000
    ],
  };

  it("clamps FIXED_DISCOUNT so it never exceeds subtotal (or targetCategory subtotal) and floors at 0", () => {
    expect(
      evaluatePromotion(
        baseCart,
        { rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: 500000 } } },
        now,
      ),
    ).toBe(200000);

    expect(
      evaluatePromotion(
        baseCart,
        { rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: -10000 } } },
        now,
      ),
    ).toBe(0);

    expect(
      evaluatePromotion(
        baseCart,
        {
          rules: {
            conditions: {},
            action: { type: "FIXED_DISCOUNT", value: 150000, targetCategory: "cat-bev" },
          },
        },
        now,
      ),
    ).toBe(80000);
  });

  it("clamps PERCENT_DISCOUNT strictly within [0, 100]", () => {
    expect(
      evaluatePromotion(
        baseCart,
        { rules: { conditions: {}, action: { type: "PERCENT_DISCOUNT", value: 150 } } },
        now,
      ),
    ).toBe(200000);

    expect(
      evaluatePromotion(
        baseCart,
        { rules: { conditions: {}, action: { type: "PERCENT_DISCOUNT", value: -25 } } },
        now,
      ),
    ).toBe(0);

    expect(
      evaluatePromotion(
        baseCart,
        {
          rules: {
            conditions: {},
            action: { type: "PERCENT_DISCOUNT", value: 25, targetCategory: "cat-bev" },
          },
        },
        now,
      ),
    ).toBe(20000);
  });

  it("validates categories, customerTier, minCartValue, and branchIds conditions", () => {
    // Matching categories
    expect(
      evaluatePromotion(
        baseCart,
        {
          rules: {
            conditions: { categories: ["cat-bev"] },
            action: { type: "FIXED_DISCOUNT", value: 10000 },
          },
        },
        now,
      ),
    ).toBe(10000);

    // Non-matching category
    expect(
      evaluatePromotion(
        baseCart,
        {
          rules: {
            conditions: { categories: ["cat-dessert"] },
            action: { type: "FIXED_DISCOUNT", value: 10000 },
          },
        },
        now,
      ),
    ).toBe(0);

    // Category item with quantity 0 must not match
    expect(
      evaluatePromotion(
        {
          ...baseCart,
          items: [
            { price: 40000, quantity: 0, product: { categoryId: "cat-bev" } },
            { price: 120000, quantity: 1, product: { categoryId: "cat-food" } },
          ],
        },
        {
          rules: {
            conditions: { categories: ["cat-bev"] },
            action: { type: "FIXED_DISCOUNT", value: 10000 },
          },
        },
        now,
      ),
    ).toBe(0);

    // customerTier check
    expect(
      evaluatePromotion(
        baseCart,
        {
          rules: {
            conditions: { customerTier: "VIP" },
            action: { type: "FIXED_DISCOUNT", value: 15000 },
          },
        },
        now,
      ),
    ).toBe(15000);

    expect(
      evaluatePromotion(
        { ...baseCart, customerTier: "STANDARD" },
        {
          rules: {
            conditions: { customerTier: "VIP" },
            action: { type: "FIXED_DISCOUNT", value: 15000 },
          },
        },
        now,
      ),
    ).toBe(0);

    expect(
      evaluatePromotion(
        { ...baseCart, customerTier: null },
        {
          rules: {
            conditions: { customerTier: "VIP" },
            action: { type: "FIXED_DISCOUNT", value: 15000 },
          },
        },
        now,
      ),
    ).toBe(0);

    // minCartValue & branchIds
    expect(
      evaluatePromotion(
        baseCart,
        {
          rules: {
            conditions: { minCartValue: 250000 },
            action: { type: "FIXED_DISCOUNT", value: 10000 },
          },
        },
        now,
      ),
    ).toBe(0);

    expect(
      evaluatePromotion(
        baseCart,
        {
          rules: {
            conditions: { branchIds: ["branch-other"] },
            action: { type: "FIXED_DISCOUNT", value: 10000 },
          },
        },
        now,
      ),
    ).toBe(0);
  });

  it("enforces startDate/endDate windows and inactive status filtering", () => {
    const promoBase = {
      rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: 20000 } },
    };

    // Before startDate -> 0
    expect(
      evaluatePromotion(
        baseCart,
        { ...promoBase, startDate: new Date("2026-11-27T00:00:00.000Z") },
        now,
      ),
    ).toBe(0);

    // After endDate -> 0
    expect(
      evaluatePromotion(
        baseCart,
        { ...promoBase, endDate: new Date("2026-11-25T23:59:59.000Z") },
        now,
      ),
    ).toBe(0);

    // Inclusive boundary match (now === startDate === endDate)
    expect(
      evaluatePromotion(baseCart, { ...promoBase, startDate: now, endDate: now }, now),
    ).toBe(20000);

    // Invalid date string -> 0
    expect(
      evaluatePromotion(baseCart, { ...promoBase, startDate: "invalid-date" }, now),
    ).toBe(0);

    // Inactive statuses -> 0
    for (const status of ["Tạm dừng", "Hết hạn", "Đã hủy", "INACTIVE", "PAUSED", "EXPIRED", "CANCELLED"]) {
      expect(evaluatePromotion(baseCart, { ...promoBase, status }, now)).toBe(0);
    }
  });

  it("resolves EXCLUSIVE vs STACKABLE promotions strictly by priority and clamps total to subtotal", () => {
    // 1. Highest priority is EXCLUSIVE -> applies ONLY that exclusive promo
    const exclusiveWins = evaluatePromotions(
      baseCart,
      [
        {
          id: "ex-high",
          stackingRule: "EXCLUSIVE",
          priority: 50,
          rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: 25000 } },
        },
        {
          id: "st-low",
          stackingRule: "STACKABLE",
          priority: 10,
          rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: 40000 } },
        },
      ],
      now,
    );
    expect(exclusiveWins.totalDiscount).toBe(25000);
    expect(exclusiveWins.applied.map((a) => a.id)).toEqual(["ex-high"]);

    // 2. Highest priority is STACKABLE -> stacks all STACKABLE in priority order, skips EXCLUSIVE
    const stackableWins = evaluatePromotions(
      baseCart,
      [
        {
          id: "st-1",
          stackingRule: "STACKABLE",
          priority: 30,
          rules: { conditions: {}, action: { type: "PERCENT_DISCOUNT", value: 10 } }, // 20,000
        },
        {
          id: "ex-mid",
          stackingRule: "EXCLUSIVE",
          priority: 20,
          rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: 100000 } }, // skipped
        },
        {
          id: "st-2",
          stackingRule: "STACKABLE",
          priority: 10,
          rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: 15000 } }, // 15,000
        },
      ],
      now,
    );
    expect(stackableWins.totalDiscount).toBe(35000);
    expect(stackableWins.applied.map((a) => a.id)).toEqual(["st-1", "st-2"]);

    // 3. Cumulative stackable discount never exceeds cart subtotal
    const capped = evaluatePromotions(
      baseCart,
      [
        {
          id: "st-a",
          stackingRule: "STACKABLE",
          priority: 20,
          rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: 150000 } },
        },
        {
          id: "st-b",
          stackingRule: "STACKABLE",
          priority: 10,
          rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: 100000 } },
        },
        {
          id: "st-c",
          stackingRule: "STACKABLE",
          priority: 5,
          rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: 10000 } },
        },
      ],
      now,
    );
    expect(capped.totalDiscount).toBe(200000);
    expect(capped.applied.map((a) => ({ id: a.id, discount: a.discount }))).toEqual([
      { id: "st-a", discount: 150000 },
      { id: "st-b", discount: 50000 },
    ]);

    // 4. Higher-priority EXCLUSIVE that does NOT qualify (discount=0) does not block STACKABLE
    const nonQualifyingExclusive = evaluatePromotions(
      baseCart,
      [
        {
          id: "ex-unmet",
          stackingRule: "EXCLUSIVE",
          priority: 100,
          rules: {
            conditions: { minCartValue: 999999 },
            action: { type: "FIXED_DISCOUNT", value: 50000 },
          },
        },
        {
          id: "st-ok",
          stackingRule: "STACKABLE",
          priority: 10,
          rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: 12000 } },
        },
      ],
      now,
    );
    expect(nonQualifyingExclusive.totalDiscount).toBe(12000);
    expect(nonQualifyingExclusive.applied.map((a) => a.id)).toEqual(["st-ok"]);

    // 5. Same priority breaks tie by higher discount
    const tieBreak = evaluatePromotions(
      baseCart,
      [
        {
          id: "ex-small",
          stackingRule: "EXCLUSIVE",
          priority: 10,
          rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: 10000 } },
        },
        {
          id: "ex-big",
          stackingRule: "EXCLUSIVE",
          priority: 10,
          rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: 30000 } },
        },
      ],
      now,
    );
    expect(tieBreak.totalDiscount).toBe(30000);
    expect(tieBreak.applied.map((a) => a.id)).toEqual(["ex-big"]);
  });
});

