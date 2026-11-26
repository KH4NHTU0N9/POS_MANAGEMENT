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

