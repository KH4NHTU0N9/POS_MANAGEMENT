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

describe("proxy route guard, CSP nonce & legacy redirects", () => {
  it("exposes page-route matcher excluding static assets, favicon, and Socket.IO endpoints", () => {
    expect(proxyConfig.matcher).toEqual([
      "/((?!_next/static|_next/image|favicon.ico|api/socketio|api/socket).*)",
    ]);
  });

  it("redirects unauthenticated /admin request with 307 to /auth/admin?next=%2Fadmin", async () => {
    const res = await proxy(makeRequest("/admin"));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "http://localhost:3000/auth/admin?next=%2Fadmin",
    );
  });

  it("preserves pathname and query string in next param on unauthenticated /admin subpath", async () => {
    const res = await proxy(makeRequest("/admin/orders?tab=pending&page=2"));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "http://localhost:3000/auth/admin?next=%2Fadmin%2Forders%3Ftab%3Dpending%26page%3D2",
    );
  });

  it("protects /docs and /docs/* for ADMIN and MANAGER on ADMIN channel", async () => {
    const unauthRoot = await proxy(makeRequest("/docs"));
    expect(unauthRoot.status).toBe(307);
    expect(unauthRoot.headers.get("location")).toBe(
      "http://localhost:3000/auth/admin?next=%2Fdocs",
    );

    const unauthSub = await proxy(makeRequest("/docs/architecture?v=1"));
    expect(unauthSub.status).toBe(307);
    expect(unauthSub.headers.get("location")).toBe(
      "http://localhost:3000/auth/admin?next=%2Fdocs%2Farchitecture%3Fv%3D1",
    );

    const cashierToken = await makeSignedToken({ role: "CASHIER", channel: "ADMIN" });
    const cashierRes = await proxy(makeRequest("/docs", cashierToken));
    expect(cashierRes.status).toBe(307);
    expect(cashierRes.headers.get("location")).toBe(
      "http://localhost:3000/auth/admin?next=%2Fdocs",
    );

    const posAdminToken = await makeSignedToken({ role: "ADMIN", channel: "POS" });
    const posRes = await proxy(makeRequest("/docs", posAdminToken));
    expect(posRes.status).toBe(307);

    const managerToken = await makeSignedToken({ role: "MANAGER", channel: "ADMIN" });
    const managerRes = await proxy(makeRequest("/docs", managerToken));
    expect(managerRes.status).toBe(200);
    expect(managerRes.headers.get("x-middleware-next")).toBe("1");
    expect(managerRes.headers.get("content-security-policy")).toContain("script-src 'self' 'nonce-");

    const adminToken = await makeSignedToken({ role: "ADMIN", channel: "ADMIN" });
    const adminRes = await proxy(makeRequest("/docs/runbook", adminToken));
    expect(adminRes.status).toBe(200);
    expect(adminRes.headers.get("x-middleware-next")).toBe("1");
  });

  it("redirects forged cookie pos_session=fake_token on /admin/menu with 307 to /auth/admin?next=%2Fadmin%2Fmenu", async () => {
    const res = await proxy(makeRequest("/admin/menu", "fake_token"));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "http://localhost:3000/auth/admin?next=%2Fadmin%2Fmenu",
    );
  });

  it("redirects expired JWT cookie on /admin with 307 to /auth/admin", async () => {
    const expiredToken = await makeSignedToken({
      role: "ADMIN",
      channel: "ADMIN",
      expiresInSeconds: -60,
    });
    const res = await proxy(makeRequest("/admin", expiredToken));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "http://localhost:3000/auth/admin?next=%2Fadmin",
    );
  });

  it("redirects JWT signed with wrong secret on /admin/staff", async () => {
    const now = Math.floor(Date.now() / 1000);
    const wrongSecretToken = await new SignJWT({
      role: "ADMIN",
      branchId: "branch-1",
      channel: "ADMIN",
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .setSubject("user-1")
      .setJti("jti-wrong-secret")
      .sign(new TextEncoder().encode("wrong-secret-key-that-is-32-chars-long!!"));

    const res = await proxy(makeRequest("/admin/staff", wrongSecretToken));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "http://localhost:3000/auth/admin?next=%2Fadmin%2Fstaff",
    );
  });

  it("redirects valid JWT with channel POS (even with ADMIN role) on /admin with 307 to /auth/admin", async () => {
    const posAdminToken = await makeSignedToken({
      role: "ADMIN",
      channel: "POS",
    });
    const res = await proxy(makeRequest("/admin", posAdminToken));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "http://localhost:3000/auth/admin?next=%2Fadmin",
    );
  });

  it("redirects valid JWT with non-admin roles (WAITER, CHEF, CASHIER) on /admin with 307 to /auth/admin", async () => {
    for (const disallowedRole of ["WAITER", "CHEF", "CASHIER"]) {
      const token = await makeSignedToken({
        role: disallowedRole,
        channel: "ADMIN",
      });
      const res = await proxy(makeRequest("/admin", token));

      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toBe(
        "http://localhost:3000/auth/admin?next=%2Fadmin",
      );
    }
  });

  it("allows valid JWT with channel ADMIN and role ADMIN on /admin and /admin/menu", async () => {
    const adminToken = await makeSignedToken({
      role: "ADMIN",
      channel: "ADMIN",
    });

    const rootRes = await proxy(makeRequest("/admin", adminToken));
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get("location")).toBeNull();
    expect(rootRes.headers.get("x-middleware-next")).toBe("1");

    const subRes = await proxy(makeRequest("/admin/menu", adminToken));
    expect(subRes.status).toBe(200);
    expect(subRes.headers.get("location")).toBeNull();
    expect(subRes.headers.get("x-middleware-next")).toBe("1");
  });

  it("allows valid JWT with channel ADMIN and role MANAGER on /admin", async () => {
    const managerToken = await makeSignedToken({
      role: "MANAGER",
      channel: "ADMIN",
    });

    const res = await proxy(makeRequest("/admin/reports", managerToken));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("redirects legacy routes /inventory, /staff, /settings to /admin/* equivalents", async () => {
    const cases: Array<{ from: string; expected: string }> = [
      { from: "/inventory", expected: "http://localhost:3000/admin/inventory" },
      {
        from: "/inventory/batches?low=1",
        expected: "http://localhost:3000/admin/inventory/batches?low=1",
      },
      { from: "/staff", expected: "http://localhost:3000/admin/staff" },
      { from: "/staff/roles", expected: "http://localhost:3000/admin/staff/roles" },
      { from: "/settings", expected: "http://localhost:3000/admin/settings" },
      { from: "/settings/tax", expected: "http://localhost:3000/admin/settings/tax" },
    ];

    for (const c of cases) {
      const res = await proxy(makeRequest(c.from));
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toBe(c.expected);
    }
  });

  it("passes through non-admin, non-legacy paths with per-request nonce and CSP headers", async () => {
    const seenNonces = new Set<string>();

    for (const path of ["/pos", "/kds", "/auth/admin", "/inventory-report"]) {
      const res = await proxy(makeRequest(path));
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("x-middleware-next")).toBe("1");

      const csp = res.headers.get("content-security-policy");
      const forwardedNonce = res.headers.get("x-middleware-request-x-nonce");
      const forwardedCsp = res.headers.get("x-middleware-request-content-security-policy");

      expect(csp).toBeTruthy();
      expect(forwardedNonce).toBeTruthy();
      expect(forwardedCsp).toBe(csp);
      expect(csp).toContain(`'nonce-${forwardedNonce}'`);
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("style-src 'self' 'unsafe-inline'");
      expect(csp).toContain("img-src 'self' data: blob: https://img.vietqr.io");
      expect(csp).toContain("font-src 'self' data:");
      expect(csp).toContain("connect-src 'self' ws: wss:");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'self'");
      expect(csp).toContain("form-action 'self'");

      seenNonces.add(forwardedNonce!);
    }

    expect(seenNonces.size).toBe(4);
  });

  it("overwrites client-supplied x-nonce header to prevent nonce fixation", async () => {
    const res = await proxy(
      makeRequest("/pos", undefined, {
        "x-nonce": "attacker-fixed-nonce",
      }),
    );

    const forwardedNonce = res.headers.get("x-middleware-request-x-nonce");
    const csp = res.headers.get("content-security-policy");

    expect(forwardedNonce).toBeTruthy();
    expect(forwardedNonce).not.toBe("attacker-fixed-nonce");
    expect(csp).toContain(`'nonce-${forwardedNonce}'`);
    expect(csp).not.toContain("attacker-fixed-nonce");
  });

  it("builds production CSP without unsafe-eval or script unsafe-inline, and dev CSP with unsafe-eval", () => {
    const nonce = generateCspNonce();
    expect(Buffer.from(nonce, "base64").length).toBe(16);

    const prodCsp = buildCspHeader(nonce, true);
    expect(prodCsp).toContain(`script-src 'self' 'nonce-${nonce}';`);
    expect(prodCsp).not.toContain("'unsafe-eval'");
    const prodScriptDirective = prodCsp
      .split(";")
      .map((d) => d.trim())
      .find((d) => d.startsWith("script-src"));
    expect(prodScriptDirective).toBe(`script-src 'self' 'nonce-${nonce}'`);

    const devCsp = buildCspHeader(nonce, false);
    const devScriptDirective = devCsp
      .split(";")
      .map((d) => d.trim())
      .find((d) => d.startsWith("script-src"));
    expect(devScriptDirective).toBe(`script-src 'self' 'nonce-${nonce}' 'unsafe-eval'`);
  });
});
