import { describe, expect, it } from "vitest";
import {
  evaluateVoucherDiscount,
  generateVoucherCodeStrings,
  sanitizeVoucherPrefix,
} from "./vouchers";

describe("Batch Voucher & Coupon Engine", () => {
  it("sanitizes voucher prefixes cleanly", () => {
    expect(sanitizeVoucherPrefix(" tet 2026! ")).toBe("TET2026");
    expect(sanitizeVoucherPrefix("vip_gold")).toBe("VIP_GOLD");
    expect(sanitizeVoucherPrefix("   ")).toBe("VC");
  });

  it("generates unique uppercase codes without collisions", () => {
    const codes = generateVoucherCodeStrings({
      prefix: "KM26",
      count: 50,
      suffixLength: 6,
    });
    expect(codes).toHaveLength(50);
    expect(new Set(codes).size).toBe(50);
    for (const c of codes) {
      expect(c).toMatch(/^KM26-[A-Z0-9]{6}$/);
    }
  });

  it("evaluates PERCENT vouchers with maxDiscount cap and minOrderAmount guard", () => {
    const tooSmall = evaluateVoucherDiscount({
      subtotal: 90_000,
      discountType: "PERCENT",
      discountValue: 20,
      maxDiscount: 50_000,
      minOrderAmount: 100_000,
    });
    expect(tooSmall.valid).toBe(false);
    expect(tooSmall.discountAmount).toBe(0);

    const capped = evaluateVoucherDiscount({
      subtotal: 500_000,
      discountType: "PERCENT",
      discountValue: 20,
      maxDiscount: 50_000,
      minOrderAmount: 100_000,
    });
    expect(capped.valid).toBe(true);
    expect(capped.discountAmount).toBe(50_000);
  });

  it("caps FIXED vouchers at subtotal", () => {
    const res = evaluateVoucherDiscount({
      subtotal: 35_000,
      discountType: "FIXED",
      discountValue: 50_000,
      minOrderAmount: 0,
    });
    expect(res.valid).toBe(true);
    expect(res.discountAmount).toBe(35_000);
  });
});
