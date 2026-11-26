import crypto from "node:crypto";

function assertNonEmptySecret(secret: string) {
  if (typeof secret !== "string" || secret.trim().length === 0) {
    throw new Error("Signature secret must not be empty");
  }
}

export function hmacSha256Hex(secret: string, data: string): string {
  assertNonEmptySecret(secret);
  return crypto.createHmac("sha256", secret).update(data).digest("hex");
}

export function hmacSha512Hex(secret: string, data: string): string {
  assertNonEmptySecret(secret);
  return crypto.createHmac("sha512", secret).update(data).digest("hex");
}

export function timingSafeEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export type CanonicalQueryOptions = {
  encode?: boolean;
  excludeKeys?: string[];
};

function encodeVnpayValue(value: string): string {
  return encodeURIComponent(value).replace(/%20/g, "+");
}

/**
 * Builds a deterministic sorted query string from a parameter record.
 */
export function buildCanonicalQuery(
  params: Record<string, unknown>,
  options?: CanonicalQueryOptions,
): string {
  const exclude = new Set(options?.excludeKeys ?? []);
  const encode = options?.encode ?? false;

  return Object.keys(params)
    .filter((key) => !exclude.has(key))
    .sort()
    .flatMap((key) => {
      const value = params[key];
      if (value === undefined || value === null) return [];
      const strVal = String(value);
      const formattedKey = encode ? encodeVnpayValue(key) : key;
      const formattedVal = encode ? encodeVnpayValue(strVal) : strVal;
      return [`${formattedKey}=${formattedVal}`];
    })
    .join("&");
}

/**
 * Verifies a MoMo webhook/IPN payload signature using HMAC-SHA256 over canonical sorted key=value pairs.
 */
export function verifyMomoSignature(
  payload: Record<string, unknown>,
  secret: string,
  signature?: string,
): boolean {
  if (typeof secret !== "string" || secret.trim().length === 0) return false;
  const providedSig = signature ?? (typeof payload["signature"] === "string" ? payload["signature"] : "");
  if (!providedSig) return false;

  const canonical = buildCanonicalQuery(payload, {
    encode: false,
    excludeKeys: ["signature"],
  });
  const expected = hmacSha256Hex(secret, canonical);
  return timingSafeEqual(providedSig.toLowerCase(), expected.toLowerCase());
}

/**
 * Verifies a VNPay IPN/Return query parameter signature using HMAC-SHA512 over sorted URL-encoded params.
 */
export function verifyVnpaySignature(
  params: Record<string, unknown>,
  secret: string,
  signature?: string,
): boolean {
  if (typeof secret !== "string" || secret.trim().length === 0) return false;
  const providedSig = signature ?? (typeof params["vnp_SecureHash"] === "string" ? params["vnp_SecureHash"] : "");
  if (!providedSig) return false;

  const canonical = buildCanonicalQuery(params, {
    encode: true,
    excludeKeys: ["vnp_SecureHash", "vnp_SecureHashType"],
  });
  const expected = hmacSha512Hex(secret, canonical);
  return timingSafeEqual(providedSig.toLowerCase(), expected.toLowerCase());
}

export const WEBHOOK_MAX_BODY_BYTES = 65_536;

export type BoundedBodyReadResult =
  | { ok: true; rawBody: string; byteLength: number }
  | { ok: false; status: 413; error: string };

/**
 * Safely reads a webhook request body up to `maxBytes` (default 64 KB) using streaming chunks
 * so oversized payloads are aborted with HTTP 413 before `JSON.parse` or memory exhaustion.
 */
export async function readRawBodyWithLimit(
  request: Request,
  maxBytes: number = WEBHOOK_MAX_BODY_BYTES,
): Promise<BoundedBodyReadResult> {
  const safeLimit = Math.max(1, Math.floor(maxBytes));

  const contentLengthHeader = request.headers.get("content-length")?.trim();
  if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > safeLimit) {
      return { ok: false, status: 413, error: "Payload too large" };
    }
  }

  if (request.body) {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        totalBytes += value.byteLength;
        if (totalBytes > safeLimit) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, status: 413, error: "Payload too large" };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const combined = Buffer.concat(chunks, totalBytes);
    return {
      ok: true,
      rawBody: combined.toString("utf8"),
      byteLength: totalBytes,
    };
  }

  const buffer = Buffer.from(await request.arrayBuffer());
  if (buffer.byteLength > safeLimit) {
    return { ok: false, status: 413, error: "Payload too large" };
  }

  return {
    ok: true,
    rawBody: buffer.toString("utf8"),
    byteLength: buffer.byteLength,
  };
}
