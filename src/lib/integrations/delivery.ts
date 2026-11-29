import crypto from "node:crypto";

export type NormalizedDeliveryItem = {
  sku?: string;
  name: string;
  quantity: number;
  unitPrice: number;
  note?: string;
};

export type NormalizedDeliveryOrder = {
  provider: string;
  externalOrderCode: string;
  branchSlugOrId?: string;
  customerName: string;
  customerPhone: string;
  customerAddress: string;
  deliveryFee: number;
  note?: string;
  items: NormalizedDeliveryItem[];
};

export function verifyDeliveryWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string | null;
  secret: string | null;
}): boolean {
  if (!params.secret || params.secret.trim().length === 0) {
    return false;
  }
  const provided = (params.signatureHeader ?? "").trim();
  if (!provided) return false;

  const expectedHex = crypto
    .createHmac("sha256", params.secret)
    .update(params.rawBody, "utf8")
    .digest("hex");

  const cleanProvided = provided.replace(/^sha256=/i, "");
  if (cleanProvided.length !== expectedHex.length) {
    return false;
  }
  return crypto.timingSafeEqual(
    Buffer.from(cleanProvided, "utf8"),
    Buffer.from(expectedHex, "utf8"),
  );
}

export function calculatePartnerCommission(grossAmount: number, commissionRate: number): number {
  const safeGross = Math.max(0, Math.round(grossAmount));
  const safeRate = Math.max(0, Math.min(1, commissionRate));
  return Math.round(safeGross * safeRate);
}

export function normalizeDeliveryWebhookPayload(
  providerRaw: string,
  payload: Record<string, unknown>,
): NormalizedDeliveryOrder | null {
  const provider = providerRaw.trim().toUpperCase();

  // Support GrabFood / ShopeeFood / generic normalized structure
  const externalOrderCode = String(
    payload.externalOrderCode ??
      payload.orderCode ??
      payload.shortOrderNumber ??
      payload.order_sn ??
      payload.orderId ??
      "",
  ).trim();

  if (!externalOrderCode) return null;

  const receiver =
    payload.receiver && typeof payload.receiver === "object"
      ? (payload.receiver as Record<string, unknown>)
      : {};
  const customer =
    payload.customer && typeof payload.customer === "object"
      ? (payload.customer as Record<string, unknown>)
      : {};

  const customerName = String(
    payload.customerName ?? receiver.name ?? customer.name ?? "Khách giao hàng",
  ).trim();
  const customerPhone = String(
    payload.customerPhone ?? receiver.phone ?? customer.phone ?? "",
  ).trim();
  const customerAddress = String(
    payload.customerAddress ?? receiver.address ?? customer.address ?? "Giao qua đối tác",
  ).trim();

  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  const items: NormalizedDeliveryItem[] = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const name = String(item.name ?? item.itemName ?? "").trim();
    const sku = item.sku ? String(item.sku).trim() : undefined;
    const quantity = Math.max(1, Math.round(Number(item.quantity ?? item.qty ?? 1) || 1));
    const unitPrice = Math.max(0, Math.round(Number(item.unitPrice ?? item.price ?? 0) || 0));
    if (!name && !sku) continue;
    items.push({
      sku,
      name: name || sku || "Món",
      quantity,
      unitPrice,
      note: item.note ? String(item.note).trim() : undefined,
    });
  }

  return {
    provider,
    externalOrderCode,
    branchSlugOrId: payload.branchId
      ? String(payload.branchId)
      : payload.merchantId
        ? String(payload.merchantId)
        : undefined,
    customerName,
    customerPhone,
    customerAddress,
    deliveryFee: Math.max(0, Math.round(Number(payload.deliveryFee ?? 0) || 0)),
    note: payload.note ? String(payload.note).trim() : undefined,
    items,
  };
}
