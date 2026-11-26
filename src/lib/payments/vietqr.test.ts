import { afterEach, describe, expect, it, vi } from "vitest";
import { signQrSession } from "@/lib/auth/qr-token";
import { readRawBodyWithLimit, WEBHOOK_MAX_BODY_BYTES } from "@/lib/payments/signature";
import {
  buildVietQrImageUrl,
  buildVietQrPayload,
  computeCrc16Ccitt,
  getConfiguredVietQrAccount,
  sanitizeVietQrAddInfo,
  signPaymentViewToken,
  verifyPaymentViewToken,
  verifyVietQrCrc,
} from "@/lib/payments/vietqr";

function parseEmvTlv(input: string): Array<{ tag: string; length: number; value: string }> {
  const entries: Array<{ tag: string; length: number; value: string }> = [];
  let cursor = 0;
  while (cursor < input.length) {
    const tag = input.slice(cursor, cursor + 2);
    const lenStr = input.slice(cursor + 2, cursor + 4);
    const length = Number.parseInt(lenStr, 10);
    expect(lenStr).toMatch(/^\d{2}$/);
    const valueStart = cursor + 4;
    const valueEnd = valueStart + length;
    expect(valueEnd).toBeLessThanOrEqual(input.length);
    entries.push({ tag, length, value: input.slice(valueStart, valueEnd) });
    cursor = valueEnd;
  }
  return entries;
}

describe("CRC-16/CCITT-FALSE & EMVCo/NAPAS 247 Dynamic VietQR (vietqr.ts)", () => {
  const originalBankId = process.env["NEXT_PUBLIC_VIETQR_BANK_ID"];
  const originalAccountNo = process.env["NEXT_PUBLIC_VIETQR_ACCOUNT_NO"];
  const originalAccountName = process.env["NEXT_PUBLIC_VIETQR_ACCOUNT_NAME"];

  afterEach(() => {
    vi.useRealTimers();
    if (originalBankId === undefined) delete process.env["NEXT_PUBLIC_VIETQR_BANK_ID"];
    else process.env["NEXT_PUBLIC_VIETQR_BANK_ID"] = originalBankId;

    if (originalAccountNo === undefined) delete process.env["NEXT_PUBLIC_VIETQR_ACCOUNT_NO"];
    else process.env["NEXT_PUBLIC_VIETQR_ACCOUNT_NO"] = originalAccountNo;

    if (originalAccountName === undefined) delete process.env["NEXT_PUBLIC_VIETQR_ACCOUNT_NAME"];
    else process.env["NEXT_PUBLIC_VIETQR_ACCOUNT_NAME"] = originalAccountName;
  });

  it('matches the standard CRC-16/CCITT-FALSE check vector ("123456789" -> "29B1")', () => {
    expect(computeCrc16Ccitt("123456789")).toBe("29B1");
    expect(computeCrc16Ccitt("")).toBe("FFFF");
    expect(computeCrc16Ccitt("A")).toBe("B915");
    expect(computeCrc16Ccitt("123456789")).toMatch(/^[0-9A-F]{4}$/);
  });

  it("generates a spec-compliant dynamic EMVCo NAPAS 247 VietQR TLV payload with valid Tag 63 CRC", () => {
    const payload = buildVietQrPayload({
      bankBin: "970436",
      accountNo: "0123456789",
      amount: 125000,
      addInfo: "POS1234ABCD",
    });

    const topTags = parseEmvTlv(payload);
    const byTag = new Map(topTags.map((t) => [t.tag, t.value]));

    // Tag 00: Payload Format Indicator
    expect(byTag.get("00")).toBe("01");
    // Tag 01: Point of Initiation Method (12 = Dynamic QR)
    expect(byTag.get("01")).toBe("12");
    // Tag 53: Currency VND (ISO 4217 numeric 704)
    expect(byTag.get("53")).toBe("704");
    // Tag 54: Integer VND amount
    expect(byTag.get("54")).toBe("125000");
    // Tag 58: Country Code
    expect(byTag.get("58")).toBe("VN");

    // Tag 38: NAPAS 247 Merchant Account Info
    const tag38Raw = byTag.get("38");
    expect(tag38Raw).toBeDefined();
    const tag38 = new Map(parseEmvTlv(tag38Raw!).map((t) => [t.tag, t.value]));
    expect(tag38.get("00")).toBe("A000000727");
    expect(tag38.get("02")).toBe("QRIBFTTA");

    const beneficiaryRaw = tag38.get("01");
    expect(beneficiaryRaw).toBeDefined();
    const beneficiary = new Map(parseEmvTlv(beneficiaryRaw!).map((t) => [t.tag, t.value]));
    expect(beneficiary.get("00")).toBe("970436");
    expect(beneficiary.get("01")).toBe("0123456789");

    // Tag 62: Additional Data (08 = Purpose of Transaction)
    const tag62Raw = byTag.get("62");
    expect(tag62Raw).toBeDefined();
    const tag62 = new Map(parseEmvTlv(tag62Raw!).map((t) => [t.tag, t.value]));
    expect(tag62.get("08")).toBe("POS1234ABCD");

    // Tag 63 MUST be last, length 04, and match CRC-16/CCITT-FALSE over payload including "6304"
    const lastTag = topTags[topTags.length - 1];
    expect(lastTag?.tag).toBe("63");
    expect(lastTag?.length).toBe(4);
    expect(lastTag?.value).toBe(computeCrc16Ccitt(payload.slice(0, -4)));
    expect(verifyVietQrCrc(payload)).toBe(true);

    // Tampering any digit (e.g. changing amount 125000 -> 125001) invalidates CRC
    const tamperedAmount = payload.replace("5406125000", "5406125001");
    expect(tamperedAmount).not.toBe(payload);
    expect(verifyVietQrCrc(tamperedAmount)).toBe(false);

    // Tampering checksum itself invalidates CRC
    const flippedLastChar = payload.endsWith("0") ? "1" : "0";
    expect(verifyVietQrCrc(`${payload.slice(0, -1)}${flippedLastChar}`)).toBe(false);
  });

  it("sanitizes Vietnamese diacritics/special characters in addInfo to max 25 ASCII chars and omits empty Tag 62", () => {
    const sanitized = sanitizeVietQrAddInfo("Thanh toán đơn hàng #POS-999999999999999");
    expect(sanitized).toBe("Thanh toan don hang POS-9");
    expect(sanitized.length).toBeLessThanOrEqual(25);
    expect(/^[\x20-\x7E]*$/.test(sanitized)).toBe(true);

    const payloadWithDiacritics = buildVietQrPayload({
      bankBin: "VCB",
      accountNo: "0123 456 789",
      amount: 88500.4,
      addInfo: "Đơn bàn T01 - Phở đặc biệt!",
    });
    const tags = new Map(parseEmvTlv(payloadWithDiacritics).map((t) => [t.tag, t.value]));
    expect(tags.get("54")).toBe("88500");
    const tag62 = new Map(parseEmvTlv(tags.get("62")!).map((t) => [t.tag, t.value]));
    expect(tag62.get("08")).toBe("Don ban T01 - Pho dac bie");
    expect(verifyVietQrCrc(payloadWithDiacritics)).toBe(true);

    // Omitting addInfo omits Tag 62 cleanly
    const payloadNoAddInfo = buildVietQrPayload({
      bankBin: "970436",
      accountNo: "0123456789",
      amount: 50000,
    });
    const noInfoTags = new Map(parseEmvTlv(payloadNoAddInfo).map((t) => [t.tag, t.value]));
    expect(noInfoTags.has("62")).toBe(false);
    expect(verifyVietQrCrc(payloadNoAddInfo)).toBe(true);
  });

  it("rejects invalid bankBin, accountNo, or non-positive amount", () => {
    expect(() =>
      buildVietQrPayload({ bankBin: "123", accountNo: "0123456789", amount: 50000 }),
    ).toThrow(/bankBin/i);
    expect(() =>
      buildVietQrPayload({ bankBin: "970436", accountNo: "!!!", amount: 50000 }),
    ).toThrow(/accountNo/i);
    expect(() =>
      buildVietQrPayload({ bankBin: "970436", accountNo: "0123456789", amount: 0 }),
    ).toThrow(/amount/i);
    expect(() =>
      buildVietQrPayload({ bankBin: "970436", accountNo: "0123456789", amount: -10000 }),
    ).toThrow(/amount/i);
  });

  it("builds VietQR quick-link image URL and reads configured env account", () => {
    const url = buildVietQrImageUrl({
      bankBin: "970436",
      accountNo: "0123456789",
      accountName: "POSMANGEMENT",
      amount: 125000,
      addInfo: "POS1234ABCD",
      template: "compact2",
    });

    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://img.vietqr.io");
    expect(parsed.pathname).toBe("/image/970436-0123456789-compact2.png");
    expect(parsed.searchParams.get("amount")).toBe("125000");
    expect(parsed.searchParams.get("addInfo")).toBe("POS1234ABCD");
    expect(parsed.searchParams.get("accountName")).toBe("POSMANGEMENT");

    process.env["NEXT_PUBLIC_VIETQR_BANK_ID"] = "970436";
    process.env["NEXT_PUBLIC_VIETQR_ACCOUNT_NO"] = "0123456789";
    process.env["NEXT_PUBLIC_VIETQR_ACCOUNT_NAME"] = "POSMANGEMENT";
    expect(getConfiguredVietQrAccount()).toEqual({
      bankBin: "970436",
      accountNo: "0123456789",
      accountName: "POSMANGEMENT",
    });

    delete process.env["NEXT_PUBLIC_VIETQR_ACCOUNT_NO"];
    expect(getConfiguredVietQrAccount()).toBeNull();
  });
});

describe("Payment-scoped HMAC viewToken (vietqr.ts)", () => {
  const originalAuthSecret = process.env["AUTH_SECRET"];

  afterEach(() => {
    vi.useRealTimers();
    if (originalAuthSecret === undefined) delete process.env["AUTH_SECRET"];
    else process.env["AUTH_SECRET"] = originalAuthSecret;
  });

  it("signs and verifies a valid payment viewToken bound strictly to paymentId", () => {
    const paymentId = "11111111-1111-4111-8111-111111111111";
    const otherPaymentId = "22222222-2222-4222-8222-222222222222";
    const orderId = "33333333-3333-4333-8333-333333333333";

    const token = signPaymentViewToken(paymentId, orderId, 3600);
    expect(verifyPaymentViewToken(token, paymentId)).toBe(true);
    // Must reject cross-payment replay (IDOR protection)
    expect(verifyPaymentViewToken(token, otherPaymentId)).toBe(false);
    expect(verifyPaymentViewToken(token, "")).toBe(false);
  });

  it("rejects tampered body, tampered signature, malformed tokens, and QR session replay", () => {
    const paymentId = "11111111-1111-4111-8111-111111111111";
    const orderId = "33333333-3333-4333-8333-333333333333";
    const token = signPaymentViewToken(paymentId, orderId, 3600);
    const [body, sig] = token.split(".");
    expect(body).toBeTruthy();
    expect(sig).toBeTruthy();

    // Tampered payload with original signature
    const forgedPayload = Buffer.from(
      JSON.stringify({
        scope: "payment_view",
        paymentId: "99999999-9999-4999-8999-999999999999",
        orderId,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
      "utf8",
    ).toString("base64url");
    expect(verifyPaymentViewToken(`${forgedPayload}.${sig}`, "99999999-9999-4999-8999-999999999999")).toBe(false);

    // Tampered signature
    const flippedSigChar = sig!.endsWith("a") ? "b" : "a";
    expect(verifyPaymentViewToken(`${body}.${sig!.slice(0, -1)}${flippedSigChar}`, paymentId)).toBe(false);

    // Malformed strings
    expect(verifyPaymentViewToken("", paymentId)).toBe(false);
    expect(verifyPaymentViewToken("no-dot-here", paymentId)).toBe(false);
    expect(verifyPaymentViewToken(`${body}.${sig}.extra`, paymentId)).toBe(false);
    expect(verifyPaymentViewToken(`.${sig}`, paymentId)).toBe(false);

    // Domain separation: a valid QR session token signed with the same secret MUST NOT verify as a payment viewToken
    const qrToken = signQrSession({
      tableId: paymentId,
      branchId: orderId,
      qrToken: "T01",
    });
    expect(verifyPaymentViewToken(qrToken, paymentId)).toBe(false);
  });

  it("rejects expired tokens and tokens signed with a rotated secret", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-26T12:00:00.000Z"));

    const paymentId = "11111111-1111-4111-8111-111111111111";
    const orderId = "33333333-3333-4333-8333-333333333333";

    const shortLived = signPaymentViewToken(paymentId, orderId, 60);
    expect(verifyPaymentViewToken(shortLived, paymentId)).toBe(true);

    // At 59s -> still valid
    vi.advanceTimersByTime(59_000);
    expect(verifyPaymentViewToken(shortLived, paymentId)).toBe(true);

    // At 60s -> expired (exp <= now)
    vi.advanceTimersByTime(1_000);
    expect(verifyPaymentViewToken(shortLived, paymentId)).toBe(false);

    // Non-positive TTL fails closed immediately
    const expiredImmediately = signPaymentViewToken(paymentId, orderId, 0);
    expect(verifyPaymentViewToken(expiredImmediately, paymentId)).toBe(false);

    // Secret rotation invalidates previously signed token
    process.env["AUTH_SECRET"] = "secret-one-with-at-least-32-characters!!";
    const tokenUnderSecretOne = signPaymentViewToken(paymentId, orderId, 3600);
    expect(verifyPaymentViewToken(tokenUnderSecretOne, paymentId)).toBe(true);

    process.env["AUTH_SECRET"] = "secret-two-with-at-least-32-characters!!";
    expect(verifyPaymentViewToken(tokenUnderSecretOne, paymentId)).toBe(false);
  });
});

describe("Webhook 64 KB bounded body reader (signature.ts)", () => {
  it("accepts bodies at or below 64 KB and rejects oversized bodies with 413", async () => {
    const exactLimit = "a".repeat(WEBHOOK_MAX_BODY_BYTES);
    const okReq = new Request("http://localhost/api/webhooks/momo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: exactLimit,
    });
    const okRes = await readRawBodyWithLimit(okReq);
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.byteLength).toBe(WEBHOOK_MAX_BODY_BYTES);
    }

    // Declared Content-Length > 64 KB rejected immediately
    const headerTooBigReq = new Request("http://localhost/api/webhooks/vnpay", {
      method: "POST",
      headers: { "content-length": String(WEBHOOK_MAX_BODY_BYTES + 1) },
      body: "{}",
    });
    const headerRes = await readRawBodyWithLimit(headerTooBigReq);
    expect(headerRes).toEqual({ ok: false, status: 413, error: "Payload too large" });

    // Actual streamed body > 64 KB without Content-Length rejected with 413
    const oversizedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(40_000).fill(65));
        controller.enqueue(new Uint8Array(30_000).fill(66));
        controller.close();
      },
    });
    const streamReq = new Request("http://localhost/api/webhooks/momo", {
      method: "POST",
      body: oversizedStream,
      duplex: "half",
    } as RequestInit);
    const streamRes = await readRawBodyWithLimit(streamReq);
    expect(streamRes).toEqual({ ok: false, status: 413, error: "Payload too large" });
  });
});
