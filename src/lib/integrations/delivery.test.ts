import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  calculatePartnerCommission,
  normalizeDeliveryWebhookPayload,
  verifyDeliveryWebhookSignature,
} from "./delivery";

describe("Delivery Partner & Webhook Helpers", () => {
  it("calculates commission accurately", () => {
    expect(calculatePartnerCommission(200_000, 0.2)).toBe(40_000);
    expect(calculatePartnerCommission(155_000, 0.25)).toBe(38_750);
  });

  it("verifies HMAC-SHA256 webhook signature", () => {
    const raw = JSON.stringify({ order_sn: "SPF-001", items: [] });
    const secret = "super-secret-webhook";
    const sig = crypto.createHmac("sha256", secret).update(raw).digest("hex");

    expect(
      verifyDeliveryWebhookSignature({
        rawBody: raw,
        signatureHeader: `sha256=${sig}`,
        secret,
      }),
    ).toBe(true);

    expect(
      verifyDeliveryWebhookSignature({
        rawBody: raw,
        signatureHeader: "deadbeef",
        secret,
      }),
    ).toBe(false);
  });

  it("normalizes ShopeeFood and GrabFood payloads", () => {
    const shopee = normalizeDeliveryWebhookPayload("shopeefood", {
      order_sn: "SPF-9988",
      receiver: { name: "Lan", phone: "0909123456", address: "12 Lê Lợi" },
      items: [{ sku: "CF01", itemName: "Cà phê sữa", qty: 2, price: 35000 }],
    });
    expect(shopee).not.toBeNull();
    expect(shopee?.provider).toBe("SHOPEEFOOD");
    expect(shopee?.externalOrderCode).toBe("SPF-9988");
    expect(shopee?.items[0]?.quantity).toBe(2);
  });
});
