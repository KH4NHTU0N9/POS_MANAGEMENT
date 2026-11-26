import { SignJWT, jwtVerify, type JWTPayload } from "jose";

const COOKIE_NAME = "pos_session";
const TEST_ONLY_FALLBACK_SECRET = "krinnt-vitest-only-secret-key-min-32-chars!";
export const JWT_ISSUER = "krinnt-pos";
export const JWT_AUDIENCE = "krinnt-pos-web";

export type SessionChannel = "ADMIN" | "POS";

export function getAuthCookieName() {
  return COOKIE_NAME;
}

export function getAuthSecretString(): string {
  const secret = process.env["AUTH_SECRET"]?.trim();
  if (secret && secret.length >= 32) {
    return secret;
  }

  const isTestRuntime =
    process.env["VITEST"] === "true" || process.env["NODE_ENV"] === "test";
  if (isTestRuntime && (!secret || secret.length === 0)) {
    return TEST_ONLY_FALLBACK_SECRET;
  }

  throw new Error(
    "AUTH_SECRET environment variable must be set and at least 32 characters long",
  );
}

function getSecret(): Uint8Array {
  return new TextEncoder().encode(getAuthSecretString());
}

export type SessionToken = {
  sub: string; // userId
  jti: string;
  branchId: string | null;
  role: string;
  channel: SessionChannel;
};

export type VerifiedSessionPayload = JWTPayload & {
  sub?: string;
  jti?: string;
  branchId?: string | null;
  role?: string;
  channel?: SessionChannel;
};

export async function signSessionToken(payload: SessionToken, expiresInSeconds: number) {
  const now = Math.floor(Date.now() / 1000);
  return await new SignJWT({
    role: payload.role,
    branchId: payload.branchId,
    channel: payload.channel,
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(now + expiresInSeconds)
    .setSubject(payload.sub)
    .setJti(payload.jti)
    .sign(getSecret());
}

export async function verifySessionToken(token: string): Promise<VerifiedSessionPayload> {
  const { payload } = await jwtVerify(token, getSecret(), {
    algorithms: ["HS256"],
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  });
  return payload as VerifiedSessionPayload;
}
