import { NextResponse, type NextRequest } from "next/server";
import { getAuthCookieName, verifySessionToken } from "@/lib/auth/jwt";
import { sanitizeNextPath } from "@/lib/auth/policy";

const LEGACY_REDIRECTS: Array<{ prefix: string; target: string }> = [
  { prefix: "/inventory", target: "/admin/inventory" },
  { prefix: "/staff", target: "/admin/staff" },
  { prefix: "/settings", target: "/admin/settings" },
];

const ALLOWED_ADMIN_ROLES = new Set(["ADMIN", "MANAGER"]);

function isProtectedAdminPath(pathname: string): boolean {
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/docs" ||
    pathname.startsWith("/docs/")
  );
}

/**
 * Generates a 128-bit cryptographically secure per-request Base64 CSP nonce
 * compatible with both Node.js and Web Crypto runtimes (W3C CSP Level 3).
 */
export function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

/**
 * Builds the strict Content-Security-Policy header using a per-request nonce.
 * - Omits `'unsafe-inline'` in `script-src` so only same-origin bundles and nonced scripts execute.
 * - Includes `'unsafe-eval'` ONLY in non-production environments for Next.js Fast Refresh / dev stack reconstruction.
 * - Allows `'unsafe-inline'` in `style-src` for Tailwind CSS v4, PrintBill, and Recharts inline styles.
 */
export function buildCspHeader(
  nonce: string,
  isProduction: boolean = process.env["NODE_ENV"] === "production",
): string {
  const scriptSrc = isProduction
    ? `script-src 'self' 'nonce-${nonce}'`
    : `script-src 'self' 'nonce-${nonce}' 'unsafe-eval'`;

  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://img.vietqr.io",
    "font-src 'self' data:",
    "connect-src 'self' ws: wss:",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

