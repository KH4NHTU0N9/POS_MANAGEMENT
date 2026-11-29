import { describe, expect, it } from "vitest";
import { buildCircular78Xml, getEInvoiceAdapter } from "./provider";

describe("Decree 123 / Circular 78 E-Invoice Adapter", () => {
  it("builds valid XML with escaped values", () => {
    const xml = buildCircular78Xml(
      {
        orderId: "o1",
        orderCode: "HD-001",
        branchName: "Chi nhánh Trung tâm & Test",
        buyerName: "Công ty A & B",
        buyerTaxCode: "0312345678",
        paymentMethod: "VIETQR",
        subtotalAmount: 100_000,
        taxAmount: 8_000,
        totalAmount: 108_000,
        items: [
          {
            name: "Bò lúc lắc",
            unit: "Phần",
            quantity: 1,
            unitPrice: 100_000,
            lineTotal: 100_000,
            taxRatePct: 8,
          },
        ],
      },
      "1C26TPOS",
      "0000123",
    );
    expect(xml).toContain("<PBan>2.0.1</PBan>");
    expect(xml).toContain("&amp;");
    expect(xml).toContain("<TgTTTBSo>108000</TgTTTBSo>");
  });

  it("issues and cancels invoice cleanly in SANDBOX mode", async () => {
    const adapter = getEInvoiceAdapter("SANDBOX");
    const issued = await adapter.issueInvoice({
      orderId: "o2",
      orderCode: "HD-002",
      branchName: "Main Branch",
      buyerName: "Khách lẻ",
      paymentMethod: "CASH",
      subtotalAmount: 50_000,
      taxAmount: 4_000,
      totalAmount: 54_000,
      items: [],
    });
    expect(issued.ok).toBe(true);
    expect(issued.invoiceNo).toBeTruthy();
    expect(issued.lookupCode).toBeTruthy();

    const cancelled = await adapter.cancelInvoice({
      invoiceNo: issued.invoiceNo!,
      serial: issued.serial!,
      reason: "Khách đổi thông tin",
    });
    expect(cancelled.ok).toBe(true);
  });
});
