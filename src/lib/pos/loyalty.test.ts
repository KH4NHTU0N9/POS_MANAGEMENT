import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  calculateEarnedPoints,
  calculateLoyaltyRedemption,
  computeMaxRedeemablePoints,
  DEFAULT_LOYALTY_CONFIG,
  DEFAULT_LOYALTY_TIER_RULES,
  resolveCustomerTier,
  resolveLoyaltyConfigFromSettings,
  type LoyaltyConfig,
} from "@/lib/pos/loyalty";

describe("pos loyalty (canonical browser-safe engine)", () => {
  it("stays 100% browser-safe with zero Prisma or Node built-in imports", () => {
    const loyaltySource = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/pos/loyalty.ts"),
      "utf8",
    );

    expect(loyaltySource).not.toMatch(
      /@prisma\/client|node:|from\s+["']fs["']|from\s+["']crypto["']/,
    );
  });

  describe("resolveLoyaltyConfigFromSettings", () => {
    it("falls back to DEFAULT_LOYALTY_CONFIG when settings are empty or disabled", () => {
      expect(resolveLoyaltyConfigFromSettings([])).toEqual(DEFAULT_LOYALTY_CONFIG);

      const disabled = resolveLoyaltyConfigFromSettings([
        { key: "loyalty.earn_vnd_per_point", value: "25000", enabled: false },
        { key: "loyalty.redeem_vnd_per_point", value: "2000", enabled: false },
        { key: "loyalty.max_redeem_pct", value: "30", enabled: false },
        {
          key: "loyalty.tier_thresholds",
          value: JSON.stringify({ Member: 0, Gold: 5_000_000 }),
          enabled: false,
        },
      ]);
      expect(disabled).toEqual(DEFAULT_LOYALTY_CONFIG);
    });

    it("parses valid settings, clamps bounds, and sorts tier thresholds ascending", () => {
      const cfg = resolveLoyaltyConfigFromSettings([
        { key: "loyalty.earn_vnd_per_point", value: "20000", enabled: true },
        { key: "loyalty.redeem_vnd_per_point", value: "500", enabled: true },
        { key: "loyalty.max_redeem_pct", value: "40", enabled: true },
        {
          key: "loyalty.tier_thresholds",
          value: JSON.stringify({ VIP: 50_000_000, Thường: 0, Vàng: 15_000_000, Bạc: 3_000_000 }),
          enabled: true,
        },
      ]);

      expect(cfg.earnVndPerPoint).toBe(20_000);
      expect(cfg.redeemVndPerPoint).toBe(500);
      expect(cfg.maxRedeemPct).toBe(40);
      expect(cfg.tierRules).toEqual([
        { name: "Thường", minSpent: 0 },
        { name: "Bạc", minSpent: 3_000_000 },
        { name: "Vàng", minSpent: 15_000_000 },
        { name: "VIP", minSpent: 50_000_000 },
      ]);

      // Lower clamps & upper clamp on maxRedeemPct + invalid JSON fallback
      const clamped = resolveLoyaltyConfigFromSettings([
        { key: "loyalty.earn_vnd_per_point", value: "100", enabled: true },
        { key: "loyalty.redeem_vnd_per_point", value: "10", enabled: true },
        { key: "loyalty.max_redeem_pct", value: "250", enabled: true },
        { key: "loyalty.tier_thresholds", value: "{bad-json", enabled: true },
      ]);

      expect(clamped.earnVndPerPoint).toBe(1_000);
      expect(clamped.redeemVndPerPoint).toBe(100);
      expect(clamped.maxRedeemPct).toBe(100);
      expect(clamped.tierRules).toEqual([...DEFAULT_LOYALTY_TIER_RULES]);

      // Non-positive or NaN numbers fall back to defaults
      const invalidNums = resolveLoyaltyConfigFromSettings([
        { key: "loyalty.earn_vnd_per_point", value: "-5000", enabled: true },
        { key: "loyalty.redeem_vnd_per_point", value: "0", enabled: true },
        { key: "loyalty.max_redeem_pct", value: "NaN", enabled: true },
      ]);
      expect(invalidNums.earnVndPerPoint).toBe(DEFAULT_LOYALTY_CONFIG.earnVndPerPoint);
      expect(invalidNums.redeemVndPerPoint).toBe(DEFAULT_LOYALTY_CONFIG.redeemVndPerPoint);
      expect(invalidNums.maxRedeemPct).toBe(DEFAULT_LOYALTY_CONFIG.maxRedeemPct);
    });
  });

  describe("computeMaxRedeemablePoints", () => {
    it("caps redeemable points by min(customerPoints, floor(orderTotal * maxRedeemPct / redeemRate))", () => {
      // Bill cap wins: 200,000 * 50% = 100,000 -> 100 pts (customer has 500)
      expect(
        computeMaxRedeemablePoints({
          orderTotal: 200_000,
          customerPoints: 500,
        }),
      ).toEqual({
        maxRedeemablePoints: 100,
        maxRedeemableAmount: 100_000,
      });

      // Customer balance wins: customer has 30 pts (< 100 bill cap)
      expect(
        computeMaxRedeemablePoints({
          orderTotal: 200_000,
          customerPoints: 30,
        }),
      ).toEqual({
        maxRedeemablePoints: 30,
        maxRedeemableAmount: 30_000,
      });

      // Non-divisible bill cap floors cleanly: 155,000 * 50% = 77,500 -> 77 pts = 77,000 VND
      expect(
        computeMaxRedeemablePoints({
          orderTotal: 155_000,
          customerPoints: 200,
        }),
      ).toEqual({
        maxRedeemablePoints: 77,
        maxRedeemableAmount: 77_000,
      });
    });

    it("handles zero/negative orderTotal and customerPoints safely", () => {
      expect(computeMaxRedeemablePoints({ orderTotal: 0, customerPoints: 100 })).toEqual({
        maxRedeemablePoints: 0,
        maxRedeemableAmount: 0,
      });
      expect(computeMaxRedeemablePoints({ orderTotal: -50_000, customerPoints: -10 })).toEqual({
        maxRedeemablePoints: 0,
        maxRedeemableAmount: 0,
      });
    });
  });

  describe("calculateLoyaltyRedemption", () => {
    it("accepts valid point redemptions and zero-point no-op", () => {
      const zeroRes = calculateLoyaltyRedemption({
        orderTotal: 200_000,
        customerPoints: 120,
        pointsToRedeem: 0,
      });
      expect(zeroRes).toEqual({
        ok: true,
        pointsRedeemed: 0,
        pointsDiscount: 0,
        maxRedeemablePoints: 100,
        maxRedeemableAmount: 100_000,
        payableAfterPoints: 200_000,
      });

      const validRes = calculateLoyaltyRedemption({
        orderTotal: 200_000,
        customerPoints: 120,
        pointsToRedeem: 60,
      });
      expect(validRes).toEqual({
        ok: true,
        pointsRedeemed: 60,
        pointsDiscount: 60_000,
        maxRedeemablePoints: 100,
        maxRedeemableAmount: 100_000,
        payableAfterPoints: 140_000,
      });

      // Boundary: exact max redeemable (50% of 200,000 = 100 pts)
      const boundaryRes = calculateLoyaltyRedemption({
        orderTotal: 200_000,
        customerPoints: 100,
        pointsToRedeem: 100,
      });
      expect(boundaryRes.ok).toBe(true);
      if (boundaryRes.ok) {
        expect(boundaryRes.pointsDiscount).toBe(100_000);
        expect(boundaryRes.payableAfterPoints).toBe(100_000);
      }
    });

    it("rejects insufficient customer points with INSUFFICIENT_POINTS", () => {
      const res = calculateLoyaltyRedemption({
        orderTotal: 500_000,
        customerPoints: 40,
        pointsToRedeem: 50,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe("INSUFFICIENT_POINTS");
        expect(res.maxRedeemablePoints).toBe(40);
        expect(res.maxRedeemableAmount).toBe(40_000);
      }
    });

    it("rejects redemptions exceeding maxRedeemPct with POINTS_EXCEED_LIMIT", () => {
      const res = calculateLoyaltyRedemption({
        orderTotal: 200_000,
        customerPoints: 500,
        pointsToRedeem: 101,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe("POINTS_EXCEED_LIMIT");
        expect(res.maxRedeemablePoints).toBe(100);
        expect(res.maxRedeemableAmount).toBe(100_000);
      }
    });

    it("rejects negative, float, NaN, and Infinity points with INVALID_POINTS", () => {
      for (const bad of [-1, -100, 1.5, 0.25, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        const res = calculateLoyaltyRedemption({
          orderTotal: 200_000,
          customerPoints: 100,
          pointsToRedeem: bad,
        });
        expect(res.ok, `Expected ${String(bad)} to be rejected`).toBe(false);
        if (!res.ok) {
          expect(res.code).toBe("INVALID_POINTS");
        }
      }
    });
  });

  describe("calculateEarnedPoints", () => {
    it("floors collected VND by earnVndPerPoint and ignores non-positive amounts", () => {
      expect(calculateEarnedPoints(0)).toBe(0);
      expect(calculateEarnedPoints(-50_000)).toBe(0);
      expect(calculateEarnedPoints(9_999)).toBe(0);
      expect(calculateEarnedPoints(10_000)).toBe(1);
      expect(calculateEarnedPoints(99_999)).toBe(9);
      expect(calculateEarnedPoints(150_000)).toBe(15);

      const customCfg: LoyaltyConfig = {
        ...DEFAULT_LOYALTY_CONFIG,
        earnVndPerPoint: 25_000,
      };
      expect(calculateEarnedPoints(74_999, customCfg)).toBe(2);
      expect(calculateEarnedPoints(75_000, customCfg)).toBe(3);
    });
  });

  describe("resolveCustomerTier", () => {
    it("auto-upgrades across Thường -> Bạc -> Vàng -> VIP thresholds", () => {
      expect(resolveCustomerTier({ totalSpent: 0, currentGroup: "Thường" })).toBe("Thường");
      expect(resolveCustomerTier({ totalSpent: 1_999_999, currentGroup: "Thường" })).toBe("Thường");
      expect(resolveCustomerTier({ totalSpent: 2_000_000, currentGroup: "Thường" })).toBe("Bạc");
      expect(resolveCustomerTier({ totalSpent: 9_999_999, currentGroup: "Bạc" })).toBe("Bạc");
      expect(resolveCustomerTier({ totalSpent: 10_000_000, currentGroup: "Bạc" })).toBe("Vàng");
      expect(resolveCustomerTier({ totalSpent: 29_999_999, currentGroup: "Vàng" })).toBe("Vàng");
      expect(resolveCustomerTier({ totalSpent: 30_000_000, currentGroup: "Vàng" })).toBe("VIP");
      expect(resolveCustomerTier({ totalSpent: 100_000_000, currentGroup: null })).toBe("VIP");
    });

    it("preserves a manually assigned higher tier even when cumulative spent is below threshold", () => {
      expect(resolveCustomerTier({ totalSpent: 0, currentGroup: "VIP" })).toBe("VIP");
      expect(resolveCustomerTier({ totalSpent: 500_000, currentGroup: "Vàng" })).toBe("Vàng");
      expect(resolveCustomerTier({ totalSpent: 100_000, currentGroup: "bạc" })).toBe("Bạc");
      // Still upgrades if spent surpasses the manually assigned tier
      expect(resolveCustomerTier({ totalSpent: 35_000_000, currentGroup: "Bạc" })).toBe("VIP");
    });
  });
});
