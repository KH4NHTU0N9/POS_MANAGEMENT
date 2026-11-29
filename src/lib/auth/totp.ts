import crypto from "node:crypto";
import { SignJWT, jwtVerify, type JWTPayload } from "jose";
import QRCode from "qrcode";
import { getAuthSecretString, JWT_ISSUER } from "@/lib/auth/jwt";

if (typeof window !== "undefined") {
  throw new Error("Server-only module");
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const BACKUP_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const TWO_FACTOR_CHALLENGE_AUDIENCE = "krinnt-pos-2fa-challenge";
const TOTP_ENC_SALT = Buffer.from("krinnt-pos-2fa-v1", "utf8");
const TOTP_ENC_INFO = Buffer.from("totp-aes-256-gcm", "utf8");
const BACKUP_HMAC_INFO = Buffer.from("totp-backup-code-hmac-v1", "utf8");

const global2fa = globalThis as typeof globalThis & {
  __pos2faUsedChallenges?: Map<string, number>;
};

function getUsedChallengesMap(): Map<string, number> {
  if (!global2fa.__pos2faUsedChallenges) {
    global2fa.__pos2faUsedChallenges = new Map<string, number>();
  }
  return global2fa.__pos2faUsedChallenges;
}

function getChallengeSecretBytes(): Uint8Array {
  return new TextEncoder().encode(getAuthSecretString());
}

function deriveKey(info: Buffer): Buffer {
  const raw = crypto.hkdfSync(
    "sha256",
    Buffer.from(getAuthSecretString(), "utf8"),
    TOTP_ENC_SALT,
    info,
    32,
  );
  return Buffer.from(raw);
}

export function encodeBase32(input: Buffer | Uint8Array): string {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  let bits = 0;
  let value = 0;
  let output = "";

  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }

  return output;
}

export function decodeBase32(input: string): Buffer {
  const cleaned = input.replace(/[\s-]+/g, "").replace(/=+$/g, "").toUpperCase();
  if (cleaned.length === 0) {
    return Buffer.alloc(0);
  }

  let bits = 0;
  let value = 0;
  const out: number[] = [];

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!;
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error("Invalid Base32 character");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(out);
}

export function generateTotpSecret(numBytes = 20): string {
  return encodeBase32(crypto.randomBytes(numBytes));
}

export function buildOtpAuthUri({
  secret,
  accountName,
  issuer = "POSmangement",
  digits = 6,
  period = 30,
}: {
  secret: string;
  accountName: string;
  issuer?: string;
  digits?: number;
  period?: number;
}): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: "SHA1",
    digits: String(digits),
    period: String(period),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export async function generateTotpQrDataUrl(otpauthUri: string): Promise<string> {
  return await QRCode.toDataURL(otpauthUri, {
    width: 220,
    margin: 1,
    errorCorrectionLevel: "M",
  });
}

export function computeHotp(secretBase32: string, counter: number | bigint, digits = 6): string {
  const key = decodeBase32(secretBase32);
  if (key.length === 0) {
    throw new Error("TOTP secret must not be empty");
  }

  const counterBuf = Buffer.alloc(8);
  const bigCounter = typeof counter === "bigint" ? counter : BigInt(Math.floor(counter));
  counterBuf.writeBigUInt64BE(bigCounter, 0);

  const hmac = crypto.createHmac("sha1", key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);

  const mod = 10 ** digits;
  return String(binary % mod).padStart(digits, "0");
}

export function generateTotp(
  secretBase32: string,
  timestampMs = Date.now(),
  periodSeconds = 30,
  digits = 6,
): string {
  const step = Math.floor(timestampMs / 1000 / periodSeconds);
  return computeHotp(secretBase32, step, digits);
}

export function verifyTotp(
  secretBase32: string,
  code: string,
  opts?: {
    timestampMs?: number;
    window?: number;
    periodSeconds?: number;
    digits?: number;
  },
): boolean {
  const digits = opts?.digits ?? 6;
  const periodSeconds = opts?.periodSeconds ?? 30;
  const window = opts?.window ?? 1;
  const timestampMs = opts?.timestampMs ?? Date.now();

  const normalized = code.replace(/\s+/g, "");
  if (!new RegExp(`^\\d{${digits}}$`).test(normalized)) {
    return false;
  }

  let keyBuf: Buffer;
  try {
    keyBuf = decodeBase32(secretBase32);
  } catch {
    return false;
  }
  if (keyBuf.length === 0) {
    return false;
  }

  const currentStep = Math.floor(timestampMs / 1000 / periodSeconds);
  const submittedBuf = Buffer.from(normalized, "utf8");
  let matched = false;

  for (let offset = -window; offset <= window; offset += 1) {
    const step = currentStep + offset;
    if (step < 0) continue;
    const expected = computeHotp(secretBase32, step, digits);
    const expectedBuf = Buffer.from(expected, "utf8");
    if (
      expectedBuf.length === submittedBuf.length &&
      crypto.timingSafeEqual(expectedBuf, submittedBuf)
    ) {
      matched = true;
    }
  }

  return matched;
}

export function encryptTotpSecret(secretBase32: string, aadContext = "totp"): string {
  const key = deriveKey(TOTP_ENC_INFO);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aadContext, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(secretBase32, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`;
}

export function decryptTotpSecret(encrypted: string, aadContext = "totp"): string {
  const parts = encrypted.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Unsupported encrypted TOTP secret format");
  }
  const iv = Buffer.from(parts[1]!, "base64url");
  const tag = Buffer.from(parts[2]!, "base64url");
  const ciphertext = Buffer.from(parts[3]!, "base64url");

  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error("Malformed encrypted TOTP secret payload");
  }

  const key = deriveKey(TOTP_ENC_INFO);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(aadContext, "utf8"));
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString("utf8");
}

export function generateBackupCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    let raw = "";
    for (let j = 0; j < 8; j += 1) {
      raw += BACKUP_CODE_ALPHABET[crypto.randomInt(0, BACKUP_CODE_ALPHABET.length)]!;
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return codes;
}

function normalizeBackupCode(code: string): string {
  return code.replace(/[\s-]+/g, "").toUpperCase();
}

export function hashBackupCode(code: string): string {
  const normalized = normalizeBackupCode(code);
  const key = deriveKey(BACKUP_HMAC_INFO);
  return crypto.createHmac("sha256", key).update(normalized, "utf8").digest("hex");
}

export function hashBackupCodes(codes: readonly string[]): string[] {
  return codes.map((c) => hashBackupCode(c));
}

export function consumeBackupCode(
  submittedCode: string,
  storedHashes: unknown,
): { matched: boolean; remainingHashes: string[] } {
  const validHashes = Array.isArray(storedHashes)
    ? storedHashes.filter((h): h is string => typeof h === "string" && /^[0-9a-f]{64}$/i.test(h))
    : [];

  const normalized = normalizeBackupCode(submittedCode);
  if (normalized.length < 6 || validHashes.length === 0) {
    return { matched: false, remainingHashes: validHashes };
  }

  const candidateBuf = Buffer.from(hashBackupCode(normalized), "hex");
  let matchedIdx = -1;

  for (let i = 0; i < validHashes.length; i += 1) {
    const storedBuf = Buffer.from(validHashes[i]!, "hex");
    if (
      storedBuf.length === candidateBuf.length &&
      crypto.timingSafeEqual(storedBuf, candidateBuf)
    ) {
      matchedIdx = i;
    }
  }

  if (matchedIdx === -1) {
    return { matched: false, remainingHashes: validHashes };
  }

  return {
    matched: true,
    remainingHashes: validHashes.filter((_, idx) => idx !== matchedIdx),
  };
}

export type TwoFactorChallengePayload = JWTPayload & {
  sub?: string;
  jti?: string;
  branchId?: string | null;
  role?: string;
};

export async function signTwoFactorChallengeToken(
  payload: {
    sub: string;
    jti: string;
    branchId: string | null;
    role: string;
  },
  expiresInSeconds = 300,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return await new SignJWT({
    branchId: payload.branchId,
    role: payload.role,
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(JWT_ISSUER)
    .setAudience(TWO_FACTOR_CHALLENGE_AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(now + expiresInSeconds)
    .setSubject(payload.sub)
    .setJti(payload.jti)
    .sign(getChallengeSecretBytes());
}

export async function verifyTwoFactorChallengeToken(
  token: string,
): Promise<TwoFactorChallengePayload> {
  const { payload } = await jwtVerify(token, getChallengeSecretBytes(), {
    algorithms: ["HS256"],
    issuer: JWT_ISSUER,
    audience: TWO_FACTOR_CHALLENGE_AUDIENCE,
  });
  return payload as TwoFactorChallengePayload;
}

export function isChallengeJtiConsumed(jti: string): boolean {
  const map = getUsedChallengesMap();
  const nowSec = Math.floor(Date.now() / 1000);
  for (const [key, exp] of map.entries()) {
    if (exp <= nowSec) map.delete(key);
  }
  return map.has(jti);
}

export function consumeChallengeJti(jti: string, expEpochSec?: number): boolean {
  const map = getUsedChallengesMap();
  const nowSec = Math.floor(Date.now() / 1000);
  for (const [key, exp] of map.entries()) {
    if (exp <= nowSec) map.delete(key);
  }
  if (map.has(jti)) {
    return false;
  }
  map.set(jti, expEpochSec ?? nowSec + 300);
  return true;
}

export function resetUsedChallengeJtis(): void {
  getUsedChallengesMap().clear();
}
