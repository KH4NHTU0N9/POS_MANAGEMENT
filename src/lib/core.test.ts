import { describe, expect, it } from "vitest";
import { Role } from "@prisma/client";
import { can, listPermissions } from "@/lib/auth/rbac";
import { signQrSession, verifyQrSession } from "@/lib/auth/qr-token";
import { checkRateLimit, resetRateLimit } from "@/lib/auth/rate-limit";
import { buildCsv, sanitizeCsvCell } from "@/lib/csv";
import { formatVnd, getVnDateKey, getVnRangeStart, toNumber } from "@/lib/format";
import { evaluatePromotion, evaluatePromotions } from "@/lib/enterprise/promotions";
import {
  buildCanonicalQuery,
  hmacSha256Hex,
  hmacSha512Hex,
  verifyMomoSignature,
  verifyVnpaySignature,
} from "@/lib/payments/signature";

describe("core libs", () => {
  it("enforces updated RBAC permissions safely", () => {
    expect(can(Role.CHEF, "order.read")).toBe(true);
    expect(can(Role.CHEF, "kds.write")).toBe(true);
    expect(can(Role.CHEF, "order.write")).toBe(false);

    expect(can(Role.CASHIER, "customer.write")).toBe(true);
    expect(can(Role.CASHIER, "report.read")).toBe(false);
    expect(can(Role.CASHIER, "inventory.read")).toBe(false);

    expect(can(Role.ADMIN, "settings.write")).toBe(true);
    expect(can("UNKNOWN_ROLE" as Role, "order.read")).toBe(false);
    expect(listPermissions("UNKNOWN_ROLE" as Role)).toEqual([]);
  });

  it("signs and verifies QR session tokens with expiration", () => {
    const token = signQrSession({ tableId: "t1", branchId: "b1", qrToken: "T01" }, 3600);
    const verified = verifyQrSession(token);
    expect(verified).not.toBeNull();
    expect(verified?.tableId).toBe("t1");
    expect(verified?.branchId).toBe("b1");
    expect(verified?.qrToken).toBe("T01");

    // Tampered token must fail
    const [body, sig] = token.split(".");
    expect(verifyQrSession(`${body}.${sig}x`)).toBeNull();
    expect(verifyQrSession("invalid")).toBeNull();
  });

  it("enforces sliding-window rate limit", () => {
    resetRateLimit("test-key");
    const t0 = 1_700_000_000_000;
    expect(checkRateLimit("test-key", 2, 10_000, t0).allowed).toBe(true);
    expect(checkRateLimit("test-key", 2, 10_000, t0 + 1000).allowed).toBe(true);
    const blocked = checkRateLimit("test-key", 2, 10_000, t0 + 2000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(8);

    // After window slides past t0, allowed again
    expect(checkRateLimit("test-key", 2, 10_000, t0 + 10_001).allowed).toBe(true);
  });

  it("formats VND, converts decimals, and computes VN timezone ranges", () => {
    expect(toNumber({ toNumber: () => 45000.5 })).toBe(45000.5);
    expect(toNumber("123.45")).toBe(123.45);
    expect(toNumber(null, 9)).toBe(9);
    expect(formatVnd(35000)).toBe("35.000 đ");
    expect(formatVnd(-50000)).toBe("-50.000 đ");
    expect(formatVnd(-0.2)).toBe("0 đ");

    // 2026-06-15T20:00:00Z is 2026-06-16T03:00:00+07:00 in Vietnam
    const utcMoment = new Date("2026-06-15T20:00:00.000Z");
    expect(getVnDateKey(utcMoment)).toBe("2026-06-16");
    expect(getVnRangeStart("today", utcMoment).toISOString()).toBe("2026-06-15T17:00:00.000Z");
    expect(getVnRangeStart("7d", utcMoment).toISOString()).toBe("2026-06-09T17:00:00.000Z");
    expect(getVnRangeStart("30d", utcMoment).toISOString()).toBe("2026-05-17T17:00:00.000Z");
  });

  it("sanitizes CSV injection and prepends UTF-8 BOM", () => {
    expect(sanitizeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(sanitizeCsvCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(sanitizeCsvCell("-1+1")).toBe("'-1+1");
    expect(sanitizeCsvCell("@evil")).toBe("'@evil");
    expect(sanitizeCsvCell('a,"b"')).toBe('"a,""b"""');

    const csv = buildCsv(["Tên", "Ghi chú"], [["Cà phê", "=1+1"]]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toBe("\uFEFFTên,Ghi chú\r\nCà phê,'=1+1");
  });

  it("validates and evaluates promotions with stacking and priority", () => {
    const now = new Date("2026-06-15T12:00:00.000Z");
    const cart = {
      subtotal: 200000,
      branchId: "b1",
      customerTier: "VIP",
      items: [
        { price: 50000, quantity: 2, product: { categoryId: "bev" } },
        { price: 100000, quantity: 1, product: { categoryId: "food" } },
      ],
    };

    // Malformed rules return 0
    expect(evaluatePromotion(cart, { rules: { broken: true } }, now)).toBe(0);

    // Date window & customerTier & targetCategory FIXED_DISCOUNT clamp
    const targetFixed = evaluatePromotion(
      cart,
      {
        startDate: new Date("2026-01-01T00:00:00Z"),
        endDate: new Date("2026-12-31T00:00:00Z"),
        rules: {
          conditions: { customerTier: "VIP", categories: ["bev"], minCartValue: 100000 },
          action: { type: "FIXED_DISCOUNT", value: 150000, targetCategory: "bev" },
        },
      },
      now,
    );
    expect(targetFixed).toBe(100000); // clamped to bev subtotal (100000)

    // Stackable promotions accumulate in priority order
    const stacked = evaluatePromotions(
      cart,
      [
        {
          id: "p1",
          stackingRule: "STACKABLE",
          priority: 20,
          rules: { conditions: {}, action: { type: "PERCENT_DISCOUNT", value: 10 } },
        },
        {
          id: "p2",
          stackingRule: "STACKABLE",
          priority: 10,
          rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: 15000 } },
        },
        {
          id: "p3",
          stackingRule: "EXCLUSIVE",
          priority: 5,
          rules: { conditions: {}, action: { type: "FIXED_DISCOUNT", value: 50000 } },
        },
      ],
      now,
    );
    expect(stacked.totalDiscount).toBe(35000);
    expect(stacked.applied.map((a) => a.id)).toEqual(["p1", "p2"]);
  });

  it("verifies MoMo and VNPay signatures and rejects empty secret", () => {
    expect(() => hmacSha256Hex("", "data")).toThrow();
    expect(() => hmacSha512Hex("   ", "data")).toThrow();

    const momoPayload = { partnerCode: "MOMO", orderId: "ORD-1", amount: 50000, resultCode: 0 };
    const momoSig = hmacSha256Hex("momo-secret", buildCanonicalQuery(momoPayload));
    expect(verifyMomoSignature({ ...momoPayload, signature: momoSig }, "momo-secret")).toBe(true);
    expect(verifyMomoSignature({ ...momoPayload, signature: momoSig }, "wrong-secret")).toBe(false);
    expect(verifyMomoSignature(momoPayload, "", momoSig)).toBe(false);

    const vnpayParams = { vnp_Amount: "5000000", vnp_OrderInfo: "Thanh toan don 1", vnp_TxnRef: "ORD1" };
    const vnpaySig = hmacSha512Hex("vnpay-secret", buildCanonicalQuery(vnpayParams, { encode: true }));
    expect(verifyVnpaySignature({ ...vnpayParams, vnp_SecureHash: vnpaySig }, "vnpay-secret")).toBe(true);
    expect(verifyVnpaySignature({ ...vnpayParams, vnp_SecureHash: "deadbeef" }, "vnpay-secret")).toBe(false);
  });
});
