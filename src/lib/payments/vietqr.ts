import crypto from "node:crypto";
import { getAuthSecretString } from "@/lib/auth/jwt";

const NAPAS_GUID = "A000000727";
const NAPAS_SERVICE_CODE_ACCOUNT = "QRIBFTTA";
const ISO4217_VND = "704";
const COUNTRY_CODE_VN = "VN";
const DEFAULT_VIEW_TOKEN_TTL_SECONDS = 3600;
const PAYMENT_VIEW_HMAC_DOMAIN = "payment-view:v1:";

const VIETQR_BANK_CODE_TO_BIN: Readonly<Record<string, string>> = {
  VCB: "970436",
  VIETCOMBANK: "970436",
  TCB: "970407",
  TECHCOMBANK: "970407",
  MB: "970422",
  MBBANK: "970422",
  ACB: "970416",
  BIDV: "970418",
  ICB: "970415",
  VIETINBANK: "970415",
  VPB: "970432",
  VPBANK: "970432",
  TPB: "970423",
  TPBANK: "970423",
  STB: "970403",
  SACOMBANK: "970403",
  VBA: "970405",
  AGRIBANK: "970405",
  VIB: "970441",
  HDB: "970437",
  HDBANK: "970437",
  OCB: "970448",
  MSB: "970426",
  SHB: "970443",
  EIB: "970431",
  EXIMBANK: "970431",
};

export type VietQrPayloadInput = {
  bankBin: string;
  accountNo: string;
  amount: number;
  addInfo?: string;
};

export type VietQrImageUrlInput = {
  bankBin: string;
  accountNo: string;
  accountName?: string;
  amount?: number;
  addInfo?: string;
  template?: string;
};

export type VietQrAccountConfig = {
  bankBin: string;
  accountNo: string;
  accountName: string;
};

export type PaymentViewTokenPayload = {
  scope: "payment_view";
  paymentId: string;
  orderId: string;
  iat: number;
  exp: number;
};

function formatTlv(tag: string, value: string): string {
  const byteLength = Buffer.byteLength(value, "utf8");
  if (byteLength > 99) {
    throw new Error(`EMVCo TLV value for tag ${tag} exceeds maximum length of 99 bytes`);
  }
  return `${tag}${String(byteLength).padStart(2, "0")}${value}`;
}

/**
 * Normalizes a 6-digit NAPAS BIN or common Vietnamese bank short code into a 6-digit BIN.
 */
export function normalizeVietQrBankBin(rawBankBin: string): string | null {
  const trimmed = rawBankBin.trim().toUpperCase();
  if (/^\d{6}$/.test(trimmed)) {
    return trimmed;
  }
  return VIETQR_BANK_CODE_TO_BIN[trimmed] ?? null;
}

function normalizeAccountNo(rawAccountNo: string): string | null {
  const cleaned = rawAccountNo.trim().replace(/[\s-]+/g, "");
  if (!/^[A-Za-z0-9]{1,32}$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

/**
 * Sanitizes additional transaction purpose info to printable ASCII (max 25 chars)
 * for broad compatibility across NAPAS 247 / Vietnamese banking apps.
 */
export function sanitizeVietQrAddInfo(raw?: string): string {
  if (!raw) return "";
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/[^A-Za-z0-9 \-_.]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 25)
    .trim();
}

/**
 * Computes CRC-16/CCITT-FALSE (ISO/IEC 13239 / EMVCo QRCPS-MPM):
 * polynomial 0x1021, initial value 0xFFFF, no reflection, final XOR 0x0000.
 * Check value for ASCII "123456789" is "29B1".
 */
export function computeCrc16Ccitt(data: string): string {
  const bytes = Buffer.from(data, "utf8");
  let crc = 0xffff;

  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i]! << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }

  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/**
 * Verifies that an EMVCo MPM QR payload terminates with a valid Tag 63 CRC-16/CCITT-FALSE checksum.
 */
export function verifyVietQrCrc(payload: string): boolean {
  if (typeof payload !== "string" || payload.length < 12) return false;
  const crcHeader = payload.slice(-8, -4);
  const providedCrc = payload.slice(-4);
  if (crcHeader !== "6304" || !/^[0-9A-Fa-f]{4}$/.test(providedCrc)) {
    return false;
  }
  const expectedCrc = computeCrc16Ccitt(payload.slice(0, -4));
  return expectedCrc === providedCrc.toUpperCase();
}

/**
 * Builds a spec-compliant EMVCo Merchant-Presented Mode / NAPAS 247 dynamic VietQR TLV payload
 * (GUID A000000727, service code QRIBFTTA, currency VND 704, dynamic point of initiation 12).
 */
export function buildVietQrPayload(input: VietQrPayloadInput): string {
  const bankBin = normalizeVietQrBankBin(input.bankBin);
  if (!bankBin) {
    throw new Error("Invalid VietQR bankBin: expected 6-digit NAPAS BIN");
  }

  const accountNo = normalizeAccountNo(input.accountNo);
  if (!accountNo) {
    throw new Error("Invalid VietQR accountNo: expected 1-32 alphanumeric characters");
  }

  if (typeof input.amount !== "number" || !Number.isFinite(input.amount)) {
    throw new Error("Invalid VietQR amount: must be a finite positive number");
  }
  const integerVnd = Math.round(input.amount);
  if (integerVnd <= 0) {
    throw new Error("Invalid VietQR amount: must be greater than 0 VND");
  }
  const amountStr = String(integerVnd);
  if (amountStr.length > 13) {
    throw new Error("Invalid VietQR amount: exceeds EMVCo 13-character limit");
  }

  const beneficiaryOrg = `${formatTlv("00", bankBin)}${formatTlv("01", accountNo)}`;
  const merchantAccountInfo = [
    formatTlv("00", NAPAS_GUID),
    formatTlv("01", beneficiaryOrg),
    formatTlv("02", NAPAS_SERVICE_CODE_ACCOUNT),
  ].join("");

  const sanitizedAddInfo = sanitizeVietQrAddInfo(input.addInfo);

  const segments: string[] = [
    formatTlv("00", "01"), // Payload Format Indicator
    formatTlv("01", "12"), // Dynamic QR (one-time exact amount)
    formatTlv("38", merchantAccountInfo), // NAPAS 247 Merchant Account Info
    formatTlv("53", ISO4217_VND), // Transaction Currency (VND)
    formatTlv("54", amountStr), // Transaction Amount
    formatTlv("58", COUNTRY_CODE_VN), // Country Code
  ];

  if (sanitizedAddInfo.length > 0) {
    segments.push(formatTlv("62", formatTlv("08", sanitizedAddInfo)));
  }

  const payloadWithoutCrc = `${segments.join("")}6304`;
  const crc = computeCrc16Ccitt(payloadWithoutCrc);
  return `${payloadWithoutCrc}${crc}`;
}

/**
 * Builds the hosted VietQR Quick Link image URL (`https://img.vietqr.io/image/...`).
 */
export function buildVietQrImageUrl(input: VietQrImageUrlInput): string {
  const bankBin = normalizeVietQrBankBin(input.bankBin) ?? input.bankBin.trim();
  const accountNo = normalizeAccountNo(input.accountNo) ?? input.accountNo.trim();
  if (!bankBin || !accountNo) {
    throw new Error("Invalid VietQR bankBin or accountNo");
  }

  const rawTemplate = input.template?.trim() || "compact2";
  const safeTemplate = /^[A-Za-z0-9_-]{1,32}$/.test(rawTemplate) ? rawTemplate : "compact2";

  const params = new URLSearchParams();
  if (typeof input.amount === "number" && Number.isFinite(input.amount) && Math.round(input.amount) > 0) {
    params.set("amount", String(Math.round(input.amount)));
  }
  const sanitizedAddInfo = sanitizeVietQrAddInfo(input.addInfo);
  if (sanitizedAddInfo.length > 0) {
    params.set("addInfo", sanitizedAddInfo);
  }
  const accountName = input.accountName?.trim();
  if (accountName) {
    params.set("accountName", accountName);
  }

  const base = `https://img.vietqr.io/image/${encodeURIComponent(bankBin)}-${encodeURIComponent(accountNo)}-${encodeURIComponent(safeTemplate)}.png`;
  const query = params.toString();
  return query.length > 0 ? `${base}?${query}` : base;
}

/**
 * Reads the configured VietQR merchant bank account from environment variables.
 * Returns `null` when bank ID or account number is not configured or invalid.
 */
export function getConfiguredVietQrAccount(): VietQrAccountConfig | null {
  const rawBankId = process.env["NEXT_PUBLIC_VIETQR_BANK_ID"]?.trim() ?? "";
  const rawAccountNo = process.env["NEXT_PUBLIC_VIETQR_ACCOUNT_NO"]?.trim() ?? "";
  const accountName =
    process.env["NEXT_PUBLIC_VIETQR_ACCOUNT_NAME"]?.trim() || "POSMANGEMENT";

  if (!rawBankId || !rawAccountNo) {
    return null;
  }

  const bankBin = normalizeVietQrBankBin(rawBankId);
  const accountNo = normalizeAccountNo(rawAccountNo);
  if (!bankBin || !accountNo) {
    return null;
  }

  return {
    bankBin,
    accountNo,
    accountName,
  };
}

function signPaymentViewBody(body: string): string {
  return crypto
    .createHmac("sha256", getAuthSecretString())
    .update(`${PAYMENT_VIEW_HMAC_DOMAIN}${body}`)
    .digest("base64url");
}

/**
 * Issues a short-lived payment-scoped HMAC-SHA256 view token authorizing `/pay`
 * to query `GET /api/payments/[paymentId]` without exposing `tableQrToken`.
 */
export function signPaymentViewToken(
  paymentId: string,
  orderId: string,
  ttlSeconds: number = DEFAULT_VIEW_TOKEN_TTL_SECONDS,
): string {
  const trimmedPaymentId = paymentId.trim();
  const trimmedOrderId = orderId.trim();
  if (!trimmedPaymentId || !trimmedOrderId) {
    throw new Error("paymentId and orderId must be non-empty strings");
  }

  const now = Math.floor(Date.now() / 1000);
  const effectiveTtl = Number.isFinite(ttlSeconds)
    ? Math.floor(ttlSeconds)
    : DEFAULT_VIEW_TOKEN_TTL_SECONDS;

  const payload: PaymentViewTokenPayload = {
    scope: "payment_view",
    paymentId: trimmedPaymentId,
    orderId: trimmedOrderId,
    iat: now,
    exp: now + effectiveTtl,
  };

  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = signPaymentViewBody(body);
  return `${body}.${signature}`;
}

/**
 * Verifies a payment-scoped view token in constant time and checks paymentId binding & expiration.
 */
export function verifyPaymentViewToken(token: string, expectedPaymentId: string): boolean {
  if (
    typeof token !== "string" ||
    token.length === 0 ||
    typeof expectedPaymentId !== "string" ||
    expectedPaymentId.trim().length === 0
  ) {
    return false;
  }

  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf(".")) {
    return false;
  }

  const body = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  if (!body || !providedSig) {
    return false;
  }

  let expectedSig: string;
  try {
    expectedSig = signPaymentViewBody(body);
  } catch {
    return false;
  }

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as Partial<PaymentViewTokenPayload>;

    if (
      parsed.scope !== "payment_view" ||
      typeof parsed.paymentId !== "string" ||
      parsed.paymentId !== expectedPaymentId.trim() ||
      typeof parsed.orderId !== "string" ||
      parsed.orderId.length === 0 ||
      typeof parsed.iat !== "number" ||
      !Number.isFinite(parsed.iat) ||
      typeof parsed.exp !== "number" ||
      !Number.isFinite(parsed.exp)
    ) {
      return false;
    }

    const now = Math.floor(Date.now() / 1000);
    return parsed.exp > now;
  } catch {
    return false;
  }
}
