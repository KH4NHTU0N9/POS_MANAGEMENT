import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { SignJWT } from "jose";
import {
  buildCspHeader,
  config as proxyConfig,
  generateCspNonce,
  proxy,
} from "@/proxy";
import {
  getAuthCookieName,
  JWT_AUDIENCE,
  JWT_ISSUER,
  signSessionToken,
  type SessionChannel,
} from "@/lib/auth/jwt";

function makeRequest(
  path: string,
  cookieValue?: string,
  extraHeaders?: Record<string, string>,
): NextRequest {
  const url = `http://localhost:3000${path}`;
  const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
  if (cookieValue !== undefined) {
    headers.cookie = `${getAuthCookieName()}=${cookieValue}`;
  }
  return new NextRequest(url, { headers });
}

async function makeSignedToken(overrides?: {
  role?: string;
  channel?: SessionChannel;
  expiresInSeconds?: number;
}): Promise<string> {
  return signSessionToken(
    {
      sub: "user-1",
      jti: "jti-proxy-test",
      branchId: "branch-1",
      role: overrides?.role ?? "ADMIN",
      channel: overrides?.channel ?? "ADMIN",
    },
    overrides?.expiresInSeconds ?? 3600,
  );
}

