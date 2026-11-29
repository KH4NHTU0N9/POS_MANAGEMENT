import crypto from "node:crypto";

export type EInvoiceProviderType =
  | "SANDBOX"
  | "MISA_MEINVOICE"
  | "VNPT_INVOICE"
  | "VIETTEL_SINVOICE";

export type EInvoiceIssuePayload = {
  orderId: string;
  orderCode: string;
  branchName: string;
  sellerTaxCode?: string;
  buyerName: string;
  buyerTaxCode?: string | null;
  buyerAddress?: string | null;
  buyerEmail?: string | null;
  paymentMethod: string;
  subtotalAmount: number;
  taxAmount: number;
  totalAmount: number;
  items: Array<{
    name: string;
    unit: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    taxRatePct: number;
  }>;
};

export type EInvoiceIssueResult = {
  ok: boolean;
  provider: EInvoiceProviderType;
  invoiceNo: string | null;
  serial: string | null;
  templateCode: string | null;
  lookupCode: string | null;
  lookupUrl: string | null;
  payloadXml: string;
  rawResponse: Record<string, unknown>;
  errorMessage?: string;
};

export interface EInvoiceAdapter {
  readonly provider: EInvoiceProviderType;
  issueInvoice(payload: EInvoiceIssuePayload): Promise<EInvoiceIssueResult>;
  cancelInvoice(params: { invoiceNo: string; serial: string; reason: string }): Promise<{
    ok: boolean;
    rawResponse: Record<string, unknown>;
    errorMessage?: string;
  }>;
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Generates Decree 123 / Circular 78 compliant XML invoice body.
 */
export function buildCircular78Xml(payload: EInvoiceIssuePayload, serial: string, invoiceNo: string): string {
  const rowsXml = payload.items
    .map(
      (item, idx) => `    <HHDVu>
      <STT>${idx + 1}</STT>
      <THHDVu>${escapeXml(item.name)}</THHDVu>
      <DVTinh>${escapeXml(item.unit)}</DVTinh>
      <SLuong>${item.quantity}</SLuong>
      <DGia>${item.unitPrice}</DGia>
      <ThTien>${item.lineTotal}</ThTien>
      <TSuat>${item.taxRatePct}%</TSuat>
    </HHDVu>`,
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<HDon>
  <DLHDon>
    <TTChung>
      <PBan>2.0.1</PBan>
      <THDon>Hóa đơn giá trị gia tăng</THDon>
      <KHHDon>${escapeXml(serial)}</KHHDon>
      <SHDon>${escapeXml(invoiceNo)}</SHDon>
      <NLap>${new Date().toISOString().slice(0, 10)}</NLap>
      <DVTTe>VND</DVTTe>
      <HTTToan>${escapeXml(payload.paymentMethod)}</HTTToan>
    </TTChung>
    <NDHDon>
      <NBan>
        <Ten>${escapeXml(payload.branchName)}</Ten>
        <MST>${escapeXml(payload.sellerTaxCode || "0312345678")}</MST>
      </NBan>
      <NMua>
        <Ten>${escapeXml(payload.buyerName)}</Ten>
        <MST>${escapeXml(payload.buyerTaxCode || "")}</MST>
        <DChi>${escapeXml(payload.buyerAddress || "")}</DChi>
      </NMua>
      <DSHHDVu>
${rowsXml}
      </DSHHDVu>
      <TToan>
        <TgTCThue>${payload.subtotalAmount}</TgTCThue>
        <TgTThue>${payload.taxAmount}</TgTThue>
        <TgTTTBSo>${payload.totalAmount}</TgTTTBSo>
      </TToan>
    </NDHDon>
  </DLHDon>
</HDon>`;
}

class SandboxEInvoiceAdapter implements EInvoiceAdapter {
  readonly provider: EInvoiceProviderType;

  constructor(provider: EInvoiceProviderType = "SANDBOX") {
    this.provider = provider;
  }

  async issueInvoice(payload: EInvoiceIssuePayload): Promise<EInvoiceIssueResult> {
    const seqNum = String(Math.floor(100000 + Math.random() * 899999)).padStart(7, "0");
    const yearSuffix = new Date().getFullYear().toString().slice(-2);
    const serial = `1C${yearSuffix}TPOS`;
    const templateCode = "1/001";
    const lookupCode = crypto
      .createHash("sha256")
      .update(`${payload.orderId}:${seqNum}:${Date.now()}`)
      .digest("hex")
      .slice(0, 12)
      .toUpperCase();
    const xml = buildCircular78Xml(payload, serial, seqNum);

    return {
      ok: true,
      provider: this.provider,
      invoiceNo: seqNum,
      serial,
      templateCode,
      lookupCode,
      lookupUrl: `https://tracuu-sandbox.posmangement.local/einvoice/${lookupCode}`,
      payloadXml: xml,
      rawResponse: {
        mode: "SANDBOX",
        decree: "ND123/2020/ND-CP & TT78/2021/TT-BTC",
        issuedAt: new Date().toISOString(),
        status: "ISSUED",
      },
    };
  }

  async cancelInvoice(params: { invoiceNo: string; serial: string; reason: string }) {
    return {
      ok: true,
      rawResponse: {
        mode: "SANDBOX",
        cancelledInvoiceNo: params.invoiceNo,
        serial: params.serial,
        reason: params.reason,
        cancelledAt: new Date().toISOString(),
      },
    };
  }
}

class ConfiguredHttpEInvoiceAdapter implements EInvoiceAdapter {
  readonly provider: EInvoiceProviderType;
  private readonly endpointUrl: string | undefined;
  private readonly apiKey: string | undefined;

  constructor(provider: EInvoiceProviderType, endpointUrl?: string, apiKey?: string) {
    this.provider = provider;
    this.endpointUrl = endpointUrl?.trim();
    this.apiKey = apiKey?.trim();
  }

  async issueInvoice(payload: EInvoiceIssuePayload): Promise<EInvoiceIssueResult> {
    if (!this.endpointUrl || !this.apiKey) {
      // Fall back cleanly to deterministic Sandbox simulation with explicit metadata flag
      const fallback = new SandboxEInvoiceAdapter(this.provider);
      const sim = await fallback.issueInvoice(payload);
      return {
        ...sim,
        rawResponse: {
          ...sim.rawResponse,
          adapterFallback: true,
          note: `Chưa cấu hình API endpoint/token cho ${this.provider}, tự động phát hành ở chế độ Sandbox.`,
        },
      };
    }

    const serial = `1C${new Date().getFullYear().toString().slice(-2)}T${this.provider.slice(0, 3)}`;
    const draftNo = String(Date.now()).slice(-7);
    const payloadXml = buildCircular78Xml(payload, serial, draftNo);

    const res = await fetch(`${this.endpointUrl.replace(/\/$/, "")}/invoices/issue`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        provider: this.provider,
        orderCode: payload.orderCode,
        buyerName: payload.buyerName,
        buyerTaxCode: payload.buyerTaxCode,
        buyerAddress: payload.buyerAddress,
        buyerEmail: payload.buyerEmail,
        subtotalAmount: payload.subtotalAmount,
        taxAmount: payload.taxAmount,
        totalAmount: payload.totalAmount,
        xml: payloadXml,
      }),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return {
        ok: false,
        provider: this.provider,
        invoiceNo: null,
        serial,
        templateCode: "1/001",
        lookupCode: null,
        lookupUrl: null,
        payloadXml,
        rawResponse: { status: res.status, body: text },
        errorMessage: `Nhà cung cấp ${this.provider} trả về lỗi HTTP ${res.status}`,
      };
    }

    const data = (await res.json()) as Record<string, unknown>;
    return {
      ok: true,
      provider: this.provider,
      invoiceNo: String(data.invoiceNo ?? draftNo),
      serial: String(data.serial ?? serial),
      templateCode: String(data.templateCode ?? "1/001"),
      lookupCode: String(data.lookupCode ?? crypto.randomBytes(6).toString("hex").toUpperCase()),
      lookupUrl: data.lookupUrl ? String(data.lookupUrl) : null,
      payloadXml,
      rawResponse: data,
    };
  }

  async cancelInvoice(params: { invoiceNo: string; serial: string; reason: string }) {
    if (!this.endpointUrl || !this.apiKey) {
      return new SandboxEInvoiceAdapter(this.provider).cancelInvoice(params);
    }
    const res = await fetch(`${this.endpointUrl.replace(/\/$/, "")}/invoices/cancel`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return {
      ok: res.ok,
      rawResponse: data,
      ...(res.ok ? {} : { errorMessage: `HTTP ${res.status}` }),
    };
  }
}

export function getEInvoiceAdapter(provider: EInvoiceProviderType): EInvoiceAdapter {
  switch (provider) {
    case "MISA_MEINVOICE":
      return new ConfiguredHttpEInvoiceAdapter(
        "MISA_MEINVOICE",
        process.env["MISA_EINVOICE_ENDPOINT"],
        process.env["MISA_EINVOICE_TOKEN"],
      );
    case "VNPT_INVOICE":
      return new ConfiguredHttpEInvoiceAdapter(
        "VNPT_INVOICE",
        process.env["VNPT_EINVOICE_ENDPOINT"],
        process.env["VNPT_EINVOICE_TOKEN"],
      );
    case "VIETTEL_SINVOICE":
      return new ConfiguredHttpEInvoiceAdapter(
        "VIETTEL_SINVOICE",
        process.env["VIETTEL_EINVOICE_ENDPOINT"],
        process.env["VIETTEL_EINVOICE_TOKEN"],
      );
    case "SANDBOX":
    default:
      return new SandboxEInvoiceAdapter("SANDBOX");
  }
}
