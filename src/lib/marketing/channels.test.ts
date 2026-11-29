import { describe, expect, it } from "vitest";
import { getMarketingChannelAdapter, renderMarketingTemplate } from "./channels";

describe("Marketing Omnichannel Adapter", () => {
  it("interpolates customer variables cleanly", () => {
    const text = renderMarketingTemplate(
      "Chúc mừng sinh nhật {{customerName}}! Tặng bạn mã {{voucherCode}} tại {{branchName}} (hiện có {{points}} điểm).",
      {
        customerName: "Minh Anh",
        voucherCode: "BDAY-8899",
        branchName: "Chi nhánh 1",
        points: 120,
      },
    );
    expect(text).toContain("Minh Anh");
    expect(text).toContain("BDAY-8899");
    expect(text).toContain("120 điểm");
  });

  it("dispatches in SANDBOX_PREVIEW when credentials are unset and rejects missing recipient", async () => {
    const adapter = getMarketingChannelAdapter("ZALO_ZNS");
    const okRes = await adapter.send({
      channel: "ZALO_ZNS",
      recipient: "0901234567",
      content: "Xin chào",
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.status).toBe("SANDBOX_PREVIEW");

    const failRes = await adapter.send({
      channel: "ZALO_ZNS",
      recipient: "",
      content: "Xin chào",
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.status).toBe("FAILED");
  });
});
