export type MarketingChannelType = "ZALO_ZNS" | "SMS" | "EMAIL";

export type MarketingSendInput = {
  channel: MarketingChannelType;
  recipient: string;
  subject?: string | null;
  content: string;
  metadata?: Record<string, unknown>;
};

export type MarketingSendResult = {
  ok: boolean;
  status: "SENT" | "SANDBOX_PREVIEW" | "FAILED";
  providerRef: string;
  errorMessage?: string;
};

export function renderMarketingTemplate(
  template: string,
  vars: {
    customerName?: string;
    points?: number;
    voucherCode?: string;
    branchName?: string;
    debtAmount?: number;
  },
): string {
  return template
    .replace(/\{\{\s*customerName\s*\}\}/gi, vars.customerName || "Quý khách")
    .replace(/\{\{\s*points\s*\}\}/gi, String(vars.points ?? 0))
    .replace(/\{\{\s*voucherCode\s*\}\}/gi, vars.voucherCode || "")
    .replace(/\{\{\s*branchName\s*\}\}/gi, vars.branchName || "Cửa hàng")
    .replace(
      /\{\{\s*debtAmount\s*\}\}/gi,
      (vars.debtAmount ?? 0).toLocaleString("vi-VN"),
    );
}

export interface MarketingChannelAdapter {
  readonly channel: MarketingChannelType;
  send(input: MarketingSendInput): Promise<MarketingSendResult>;
}

class PluggableMarketingAdapter implements MarketingChannelAdapter {
  readonly channel: MarketingChannelType;
  private readonly webhookUrl: string | undefined;
  private readonly apiToken: string | undefined;

  constructor(channel: MarketingChannelType, webhookUrl?: string, apiToken?: string) {
    this.channel = channel;
    this.webhookUrl = webhookUrl?.trim();
    this.apiToken = apiToken?.trim();
  }

  async send(input: MarketingSendInput): Promise<MarketingSendResult> {
    if (!input.recipient.trim()) {
      return {
        ok: false,
        status: "FAILED",
        providerRef: "",
        errorMessage: "Thiếu thông tin người nhận (SĐT / Email)",
      };
    }

    if (!this.webhookUrl || !this.apiToken) {
      return {
        ok: true,
        status: "SANDBOX_PREVIEW",
        providerRef: `SBX-${this.channel}-${Date.now().toString(36).toUpperCase()}`,
      };
    }

    try {
      const res = await fetch(this.webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiToken}`,
        },
        body: JSON.stringify({
          channel: this.channel,
          recipient: input.recipient,
          subject: input.subject ?? undefined,
          content: input.content,
          metadata: input.metadata ?? {},
        }),
      });
      if (!res.ok) {
        return {
          ok: false,
          status: "FAILED",
          providerRef: "",
          errorMessage: `Provider HTTP ${res.status}`,
        };
      }
      const json = (await res.json().catch(() => ({}))) as { messageId?: string };
      return {
        ok: true,
        status: "SENT",
        providerRef: json.messageId ?? `${this.channel}-${Date.now()}`,
      };
    } catch (err) {
      return {
        ok: false,
        status: "FAILED",
        providerRef: "",
        errorMessage: err instanceof Error ? err.message : "Network error",
      };
    }
  }
}

export function getMarketingChannelAdapter(
  channel: MarketingChannelType,
): MarketingChannelAdapter {
  switch (channel) {
    case "ZALO_ZNS":
      return new PluggableMarketingAdapter(
        "ZALO_ZNS",
        process.env["ZALO_ZNS_ENDPOINT"],
        process.env["ZALO_ZNS_ACCESS_TOKEN"],
      );
    case "SMS":
      return new PluggableMarketingAdapter(
        "SMS",
        process.env["SMS_GATEWAY_ENDPOINT"],
        process.env["SMS_GATEWAY_TOKEN"],
      );
    case "EMAIL":
      return new PluggableMarketingAdapter(
        "EMAIL",
        process.env["EMAIL_GATEWAY_ENDPOINT"],
        process.env["EMAIL_GATEWAY_TOKEN"],
      );
  }
}
