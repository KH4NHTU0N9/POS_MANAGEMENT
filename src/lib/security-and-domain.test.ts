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

describe("Vietnam timezone date keys & number formatting (format.ts)", () => {
  it("keeps VN date key on 2026-11-26 at 2026-11-26T00:30:00+07:00 (2026-11-25T17:30:00Z)", () => {
    const vnEarlyMorningFromUtc = new Date("2026-11-25T17:30:00.000Z");
    const vnEarlyMorningFromOffset = new Date("2026-11-26T00:30:00+07:00");

    expect(vnEarlyMorningFromUtc.getTime()).toBe(vnEarlyMorningFromOffset.getTime());
    expect(getVnDateKey(vnEarlyMorningFromUtc)).toBe("2026-11-26");
    expect(getVnDateKey("2026-11-26T00:30:00+07:00")).toBe("2026-11-26");

    const todayStart = getVnRangeStart("today", vnEarlyMorningFromUtc);
    expect(todayStart.toISOString()).toBe("2026-11-25T17:00:00.000Z");
    expect(getVnDateKey(todayStart)).toBe("2026-11-26");

    const sevenDayStart = getVnRangeStart("7d", vnEarlyMorningFromUtc);
    expect(sevenDayStart.toISOString()).toBe("2026-11-19T17:00:00.000Z");
    expect(getVnDateKey(sevenDayStart)).toBe("2026-11-20");

    const thirtyDayStart = getVnRangeStart("30d", vnEarlyMorningFromUtc);
    expect(thirtyDayStart.toISOString()).toBe("2026-10-27T17:00:00.000Z");
    expect(getVnDateKey(thirtyDayStart)).toBe("2026-10-28");
  });

  it("handles 1ms before VN midnight without advancing day prematurely", () => {
    const justBeforeMidnightVn = new Date("2026-11-25T16:59:59.999Z"); // 23:59:59.999+07:00
    expect(getVnDateKey(justBeforeMidnightVn)).toBe("2026-11-25");
    expect(getVnRangeStart("today", justBeforeMidnightVn).toISOString()).toBe(
      "2026-11-24T17:00:00.000Z",
    );
  });

  it("converts edge numeric values and formats VND cleanly", () => {
    expect(toNumber(BigInt(50000))).toBe(50000);
    expect(toNumber({ toString: () => "12500.5" })).toBe(12500.5);
    expect(toNumber({ toNumber: () => { throw new Error("boom"); } }, 7)).toBe(7);
    expect(toNumber(Number.NaN, 42)).toBe(42);
    expect(toNumber(Number.POSITIVE_INFINITY, 0)).toBe(0);
    expect(toNumber("   ", 5)).toBe(5);
    expect(toNumber({}, 3)).toBe(3);

    expect(formatVnd(125000)).toBe("125.000 đ");
    expect(formatVnd(-0)).toBe("0 đ");
    expect(formatVnd(-15000)).toBe("-15.000 đ");
  });
});

describe("RBAC permissions & role escalation boundaries (rbac.ts & policy.ts)", () => {
  it("grants CHEF order.read, kds.write, and menu.86, but denies order.write, checkout, and admin scopes", () => {
    expect(can(Role.CHEF, "order.read")).toBe(true);
    expect(can(Role.CHEF, "kds.write")).toBe(true);
    expect(can(Role.CHEF, "menu.86")).toBe(true);
    expect(can(Role.CHEF, "order.write")).toBe(false);
    expect(can(Role.CHEF, "order.checkout")).toBe(false);
    expect(can(Role.CHEF, "report.read")).toBe(false);
    expect(can(Role.CHEF, "inventory.read")).toBe(false);
    expect(can(Role.CHEF, "staff.write")).toBe(false);
    expect(listPermissions(Role.CHEF)).toEqual(["order.read", "kds.write", "menu.86"]);
  });

  it("restricts WAITER from order.checkout, discount.override, shift.manage, and overrides", () => {
    expect(can(Role.WAITER, "menu.read")).toBe(true);
    expect(can(Role.WAITER, "table.read")).toBe(true);
    expect(can(Role.WAITER, "order.read")).toBe(true);
    expect(can(Role.WAITER, "order.write")).toBe(true);
    expect(can(Role.WAITER, "order.checkout")).toBe(false);
    expect(can(Role.WAITER, "discount.override")).toBe(false);
    expect(can(Role.WAITER, "price.override")).toBe(false);
    expect(can(Role.WAITER, "shift.manage")).toBe(false);
    expect(can(Role.WAITER, "drawer.open_no_sale")).toBe(false);
    expect(can(Role.WAITER, "override.approve")).toBe(false);
  });

  it("grants CASHIER checkout and shift.manage but denies overrides, refunds, drawer no-sale, and admin scopes", () => {
    expect(can(Role.CASHIER, "menu.read")).toBe(true);
    expect(can(Role.CASHIER, "table.read")).toBe(true);
    expect(can(Role.CASHIER, "order.read")).toBe(true);
    expect(can(Role.CASHIER, "order.write")).toBe(true);
    expect(can(Role.CASHIER, "order.checkout")).toBe(true);
    expect(can(Role.CASHIER, "shift.manage")).toBe(true);
    expect(can(Role.CASHIER, "customer.read")).toBe(true);
    expect(can(Role.CASHIER, "customer.write")).toBe(true);

    expect(can(Role.CASHIER, "discount.override")).toBe(false);
    expect(can(Role.CASHIER, "price.override")).toBe(false);
    expect(can(Role.CASHIER, "payment.refund")).toBe(false);
    expect(can(Role.CASHIER, "drawer.open_no_sale")).toBe(false);
    expect(can(Role.CASHIER, "override.approve")).toBe(false);
    expect(can(Role.CASHIER, "order.cancel_paid")).toBe(false);
    expect(can(Role.CASHIER, "audit.read")).toBe(false);
    expect(can(Role.CASHIER, "report.read")).toBe(false);
    expect(can(Role.CASHIER, "inventory.read")).toBe(false);
    expect(can(Role.CASHIER, "inventory.write")).toBe(false);
    expect(can(Role.CASHIER, "staff.read")).toBe(false);
    expect(can(Role.CASHIER, "admin.read")).toBe(false);
  });

  it("grants MANAGER operational overrides & refunds, while reserving admin.write and order.cancel_paid for ADMIN", () => {
    expect(can(Role.MANAGER, "order.checkout")).toBe(true);
    expect(can(Role.MANAGER, "discount.override")).toBe(true);
    expect(can(Role.MANAGER, "price.override")).toBe(true);
    expect(can(Role.MANAGER, "payment.refund")).toBe(true);
    expect(can(Role.MANAGER, "override.approve")).toBe(true);
    expect(can(Role.MANAGER, "drawer.open_no_sale")).toBe(true);
    expect(can(Role.MANAGER, "shift.manage")).toBe(true);
    expect(can(Role.MANAGER, "audit.read")).toBe(true);
    expect(can(Role.MANAGER, "menu.86")).toBe(true);
    expect(can(Role.MANAGER, "admin.write")).toBe(false);
    expect(can(Role.MANAGER, "order.cancel_paid")).toBe(false);

    expect(can(Role.ADMIN, "admin.write")).toBe(true);
    expect(can(Role.ADMIN, "order.cancel_paid")).toBe(true);
    expect(can(Role.ADMIN, "override.approve")).toBe(true);
    expect(can(Role.ADMIN, "audit.read")).toBe(true);
    expect(can(Role.ADMIN, "drawer.open_no_sale")).toBe(true);
    expect(can(Role.ADMIN, "shift.manage")).toBe(true);
    expect(can(Role.ADMIN, "menu.86")).toBe(true);
    expect(can(Role.ADMIN, "order.checkout")).toBe(true);
  });

  it("enforces canAssignRole privilege escalation boundaries", () => {
    expect(canAssignRole("MANAGER", "ADMIN")).toBe(false);
    expect(canAssignRole("MANAGER", "MANAGER")).toBe(false);
    expect(canAssignRole("MANAGER", "CASHIER")).toBe(true);
    expect(canAssignRole("MANAGER", "WAITER")).toBe(true);
    expect(canAssignRole("MANAGER", "CHEF")).toBe(true);

    expect(canAssignRole("ADMIN", "ADMIN")).toBe(true);
    expect(canAssignRole("ADMIN", "MANAGER")).toBe(true);
    expect(canAssignRole("CASHIER", "WAITER")).toBe(false);
    expect(canAssignRole("CHEF", "CHEF")).toBe(false);
  });
});

describe("Trusted-proxy IP extraction & dual-key rate limiting (rate-limit.ts)", () => {
  const originalTrustedProxies = process.env["TRUSTED_PROXY_CIDRS"];

  afterEach(() => {
    if (originalTrustedProxies === undefined) {
      delete process.env["TRUSTED_PROXY_CIDRS"];
    } else {
      process.env["TRUSTED_PROXY_CIDRS"] = originalTrustedProxies;
    }
    resetRateLimit();
  });

  it("ignores spoofed X-Forwarded-For and X-Real-IP completely when TRUSTED_PROXY_CIDRS is unset", () => {
    delete process.env["TRUSTED_PROXY_CIDRS"];

    const reqA = new Request("http://localhost/api/auth/pos/login", {
      headers: {
        "x-forwarded-for": "1.2.3.4, 5.6.7.8",
        "x-real-ip": "9.9.9.9",
      },
    });
    const reqB = new Request("http://localhost/api/auth/pos/login", {
      headers: {
        "x-forwarded-for": "198.51.100.77",
      },
    });

    expect(getClientIp(reqA)).toBe("direct-client");
    expect(getClientIp(reqB)).toBe("direct-client");
    expect(getClientIp(reqA, "203.0.113.15")).toBe("203.0.113.15");
  });

  it("extracts rightmost untrusted IP from X-Forwarded-For only when behind TRUSTED_PROXY_CIDRS", () => {
    process.env["TRUSTED_PROXY_CIDRS"] = "127.0.0.1/32, 10.0.0.0/8, 2001:db8::/32";

    // Spoofed leftmost IP (6.6.6.6) is ignored; rightmost hop outside trusted CIDRs (203.0.113.50) wins
    const proxiedReq = new Request("http://localhost/api/auth/pos/login", {
      headers: {
        "x-forwarded-for": "6.6.6.6, 203.0.113.50, 10.1.2.3",
      },
    });
    expect(getClientIp(proxiedReq, "127.0.0.1")).toBe("203.0.113.50");
    // Dual-stack IPv4-mapped IPv6 peer matches IPv4 CIDR
    expect(getClientIp(proxiedReq, "::ffff:127.0.0.1")).toBe("203.0.113.50");
    // Next.js App Router without socket peerIp still strips trusted proxy hops right-to-left
    expect(getClientIp(proxiedReq)).toBe("203.0.113.50");

    // Untrusted peerIp MUST NOT be allowed to spoof X-Forwarded-For
    expect(getClientIp(proxiedReq, "198.51.100.9")).toBe("198.51.100.9");

    // IPv6 trusted CIDR support
    const ipv6Req = new Request("http://localhost/api/auth/pos/login", {
      headers: {
        "x-forwarded-for": "2001:db8::1234, 2606:4700::1, 2001:db8::5",
      },
    });
    expect(getClientIp(ipv6Req)).toBe("2606:4700::1");

    // Malformed rightmost X-Forwarded-For token fails closed
    const injectedReq = new Request("http://localhost/api/auth/pos/login", {
      headers: {
        "x-forwarded-for": "203.0.113.50, invalid-hop",
      },
    });
    expect(getClientIp(injectedReq, "127.0.0.1")).toBe("127.0.0.1");
  });

  it("enforces dual-key rate limits independently across both IP and identifier", async () => {
    // 1. Identifier limit blocks distributed brute force across rotating IPs
    for (let i = 0; i < 3; i += 1) {
      const res = await checkDualKeyRateLimit({
        route: "auth:pos",
        ip: `203.0.113.${i + 1}`,
        identifier: "0900000001",
        maxIp: 10,
        maxIdentifier: 3,
        windowMs: 60_000,
      });
      expect(res.allowed).toBe(true);
    }
    const idBlocked = await checkDualKeyRateLimit({
      route: "auth:pos",
      ip: "203.0.113.99",
      identifier: "0900000001",
      maxIp: 10,
      maxIdentifier: 3,
      windowMs: 60_000,
    });
    expect(idBlocked.allowed).toBe(false);
    expect(idBlocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    // 2. IP limit blocks credential spraying across distinct identifiers without burning victim quota
    for (let i = 0; i < 2; i += 1) {
      const res = await checkDualKeyRateLimit({
        route: "auth:admin",
        ip: "198.51.100.5",
        identifier: `user${i}@example.com`,
        maxIp: 2,
        maxIdentifier: 5,
        windowMs: 60_000,
      });
      expect(res.allowed).toBe(true);
    }
    const ipBlocked = await checkDualKeyRateLimit({
      route: "auth:admin",
      ip: "198.51.100.5",
      identifier: "victim@example.com",
      maxIp: 2,
      maxIdentifier: 5,
      windowMs: 60_000,
    });
    expect(ipBlocked.allowed).toBe(false);

    // Victim's own identifier from a clean IP still has full remaining quota
    const victimClean = await checkDualKeyRateLimit({
      route: "auth:admin",
      ip: "198.51.100.200",
      identifier: "victim@example.com",
      maxIp: 2,
      maxIdentifier: 5,
      windowMs: 60_000,
    });
    expect(victimClean.allowed).toBe(true);
  });
});

describe("JWT secret hardening (jwt.ts)", () => {
  it("rejects missing or short AUTH_SECRET in non-test runtimes and allows test-only fallback in Vitest", () => {
    const prevSecret = process.env["AUTH_SECRET"];
    const prevVitest = process.env["VITEST"];
    const prevNodeEnv = process.env["NODE_ENV"];
    const env = process.env as Record<string, string | undefined>;

    try {
      // Development without AUTH_SECRET must throw (no dev fallback secret)
      delete env["AUTH_SECRET"];
      delete env["VITEST"];
      env["NODE_ENV"] = "development";
      expect(() => getAuthSecretString()).toThrow(/AUTH_SECRET/i);

      // Development with short AUTH_SECRET (< 32 chars) must throw
      env["AUTH_SECRET"] = "too-short-secret";
      expect(() => getAuthSecretString()).toThrow(/AUTH_SECRET/i);

      // Production without AUTH_SECRET must throw
      delete env["AUTH_SECRET"];
      env["NODE_ENV"] = "production";
      expect(() => getAuthSecretString()).toThrow(/AUTH_SECRET/i);

      // Valid >= 32-char secret succeeds in both development and production
      const strongSecret = "0123456789abcdef0123456789abcdef";
      env["AUTH_SECRET"] = strongSecret;
      expect(getAuthSecretString()).toBe(strongSecret);
      env["NODE_ENV"] = "development";
      expect(getAuthSecretString()).toBe(strongSecret);

      // Test-only fallback works ONLY when VITEST === "true" or NODE_ENV === "test"
      delete env["AUTH_SECRET"];
      env["NODE_ENV"] = "test";
      expect(getAuthSecretString().length).toBeGreaterThanOrEqual(32);

      env["NODE_ENV"] = "development";
      env["VITEST"] = "true";
      expect(getAuthSecretString().length).toBeGreaterThanOrEqual(32);
    } finally {
      if (prevSecret === undefined) delete env["AUTH_SECRET"];
      else env["AUTH_SECRET"] = prevSecret;
      if (prevVitest === undefined) delete env["VITEST"];
      else env["VITEST"] = prevVitest;
      if (prevNodeEnv === undefined) delete env["NODE_ENV"];
      else env["NODE_ENV"] = prevNodeEnv;
    }
  });
});
