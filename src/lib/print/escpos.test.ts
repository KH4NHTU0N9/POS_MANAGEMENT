import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildEscPosTicket,
  EscPosBridgeAdapter,
  getPrintAdapter,
  splitKitchenTicketByStation,
  toEscPosAscii,
  validateBridgeUrl,
  type PrintDocumentInput,
} from "@/lib/print/escpos";

const SAMPLE_DOC: PrintDocumentInput = {
  orderId: "abcdef12-1111-4111-8111-111111111111",
  mode: "BILL",
  printType: "RECEIPT",
  branchName: "Chi nhánh Quận 1",
  tableName: "Bàn VIP 02",
  cashierName: "Thu ngân A",
  items: [
    { name: "Phở Bò Đặc Biệt", quantity: 2, price: 65000, station: "HOT", note: "Ít hành" },
    { name: "Trà Đào Cam Sả", quantity: 1, price: 45000, station: "BAR" },
  ],
  subtotal: 175000,
  tax: 14000,
  totalAmount: 189000,
  paidAmount: 200000,
  changeAmount: 11000,
  paymentStatus: "PAID",
};

describe("ESC/POS print builder & bridge adapters", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("folds Vietnamese diacritics safely and generates valid ESC/POS init + cut sequences for 58mm/80mm", () => {
    expect(toEscPosAscii("Phở Bò Đặc Biệt - Đống Đa")).toBe("Pho Bo Dac Biet - Dong Da");

    const ticket80 = buildEscPosTicket(SAMPLE_DOC, { paperWidth: 80 });
    expect(ticket80.lineWidth).toBe(48);
    expect(ticket80.bytes[0]).toBe(0x1b);
    expect(ticket80.bytes[1]).toBe(0x40); // ESC @
    expect(ticket80.bytes.slice(-3)).toEqual(new Uint8Array([0x1d, 0x56, 0x42, 0x00].slice(-3)));
    expect(ticket80.previewText).toContain("Phở Bò Đặc Biệt");
    expect(ticket80.previewText).toContain("189,000d");

    const ticket58 = buildEscPosTicket(SAMPLE_DOC, { paperWidth: 58, copies: 2 });
    expect(ticket58.lineWidth).toBe(32);
    expect(ticket58.byteLength).toBeGreaterThan(ticket80.byteLength); // 2 copies
    for (const line of ticket58.previewText.split("\n")) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
  });

  it("splits kitchen dockets cleanly by HOT / COLD / BAR stations", () => {
    const groups = splitKitchenTicketByStation({
      ...SAMPLE_DOC,
      mode: "KITCHEN_DOCKET",
      items: [
        { name: "Bò lúc lắc", quantity: 1, price: 90000, station: "HOT" },
        { name: "Gỏi cuốn", quantity: 2, price: 40000, station: "COLD" },
        { name: "Trà đào", quantity: 2, price: 45000, station: "BAR" },
        { name: "Món mặc định", quantity: 1, price: 20000, station: null },
      ],
    });

    expect(groups.map((g) => g.station)).toEqual(["HOT", "COLD", "BAR"]);
    expect(groups[0]?.doc.items).toHaveLength(2); // HOT + null fallback
    expect(groups[1]?.doc.items).toHaveLength(1);
    expect(groups[2]?.doc.items).toHaveLength(1);
  });

  it("validates bridge URLs against SSRF schemes & metadata IPs while allowing LAN relays", () => {
    expect(validateBridgeUrl("sandbox://thermal-relay")).toEqual({
      ok: true,
      url: "sandbox://thermal-relay",
      isSandbox: true,
    });
    expect(validateBridgeUrl("http://192.168.1.50:9101/print")).toEqual({
      ok: true,
      url: "http://192.168.1.50:9101/print",
      isSandbox: false,
    });
    expect(validateBridgeUrl("file:///etc/passwd").ok).toBe(false);
    expect(validateBridgeUrl("http://169.254.169.254/latest/meta-data").ok).toBe(false);
    expect(validateBridgeUrl("http://user:pass@192.168.1.50:9101/print").ok).toBe(false);
  });

  it("runs deterministic SANDBOX simulation and live HTTP bridge relay (with BRIDGE_UNREACHABLE fallback)", async () => {
    const adapter = new EscPosBridgeAdapter();

    // 1. Sandbox mode (empty bridgeUrl or sandbox://)
    const sbx = await adapter.dispatch(SAMPLE_DOC, {
      name: "Bếp Nóng",
      station: "HOT",
      mode: "ESCPOS_BRIDGE",
      bridgeUrl: "sandbox://hot-kitchen",
      paperWidth: 80,
      copies: 1,
    });
    expect(sbx.ok).toBe(true);
    expect(sbx.simulated).toBe(true);
    expect(sbx.driver).toBe("SANDBOX_SIMULATION");
    expect(sbx.jobId.startsWith("SBX-")).toBe(true);
    expect(sbx.byteLength).toBeGreaterThan(0);

    // 2. Live HTTP bridge mock
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const live = await adapter.dispatch(SAMPLE_DOC, {
      name: "Bếp Nóng LAN",
      station: "HOT",
      mode: "ESCPOS_BRIDGE",
      bridgeUrl: "http://192.168.1.50:9101/print",
      ipAddress: "192.168.1.50",
      port: 9101,
      paperWidth: 80,
      copies: 1,
    });
    expect(live.ok).toBe(true);
    expect(live.simulated).toBe(false);
    expect(live.driver).toBe("HTTP_BRIDGE");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 3. Unreachable HTTP bridge -> BRIDGE_UNREACHABLE with preview retained
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const failed = await adapter.dispatch(SAMPLE_DOC, {
      name: "Bếp Nóng LAN",
      station: "HOT",
      mode: "ESCPOS_BRIDGE",
      bridgeUrl: "http://192.168.1.50:9101/print",
      paperWidth: 80,
    });
    expect(failed.ok).toBe(false);
    expect(failed.code).toBe("BRIDGE_UNREACHABLE");
    expect(failed.previewText).toContain("Phở Bò Đặc Biệt");

    // 4. BrowserPrintAdapter via factory
    const browserRes = await getPrintAdapter("BROWSER").dispatch(SAMPLE_DOC, {
      name: "Thu ngân Browser",
      station: "CASHIER",
      mode: "BROWSER",
    });
    expect(browserRes.ok).toBe(true);
    expect(browserRes.driver).toBe("BROWSER_POPUP");
  });
});
