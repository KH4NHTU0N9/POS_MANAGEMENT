/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * KiotViet / Enterprise Admin Parity, SSR Integrity, API Structure & Security Headers Verification.
 *
 * Usage:
 *   BASE_URL=http://localhost:3005 node scripts/test-kiot-parity.js
 *   node scripts/test-kiot-parity.js --static-only
 */

const fs = require("node:fs");
const path = require("node:path");

const root = process.cwd();
const staticOnly = process.argv.includes("--static-only");
const BASE_URL = (
  process.env.BASE_URL ||
  process.env.NEXT_PUBLIC_TEST_BASE_URL ||
  "http://localhost:3005"
).replace(/\/$/, "");

const requiredPages = [
  "src/app/admin/page.tsx",
  "src/app/admin/audit/page.tsx",
  "src/app/admin/branches/page.tsx",
  "src/app/admin/cashflow/page.tsx",
  "src/app/admin/customers/page.tsx",
  "src/app/admin/inventory/page.tsx",
  "src/app/admin/invoices/page.tsx",
  "src/app/admin/menu/page.tsx",
  "src/app/admin/promotions/page.tsx",
  "src/app/admin/purchase-returns/page.tsx",
  "src/app/admin/purchases/page.tsx",
  "src/app/admin/reports/page.tsx",
  "src/app/admin/settings/page.tsx",
  "src/app/admin/staff/page.tsx",
  "src/app/admin/stocktakes/page.tsx",
  "src/app/admin/tables/page.tsx",
  "src/app/pos/page.tsx",
  "src/app/kds/page.tsx",
  "src/app/order/[qrToken]/page.tsx",
  "src/app/docs/page.tsx",
];

const requiredApis = [
  "src/app/api/auth/me/route.ts",
  "src/app/api/menu/route.ts",
  "src/app/api/orders/route.ts",
  "src/app/api/tables/route.ts",
  "src/app/api/admin/stats/route.ts",
  "src/app/api/admin/products/route.ts",
  "src/app/api/admin/inventory/route.ts",
  "src/app/api/admin/invoices/route.ts",
  "src/app/api/admin/customers/route.ts",
  "src/app/api/admin/tables/route.ts",
  "src/app/api/admin/staff/route.ts",
  "src/app/api/admin/promotions/route.ts",
  "src/app/api/admin/cashflow/route.ts",
  "src/app/api/admin/documents/route.ts",
  "src/app/api/admin/settings/route.ts",
  "src/app/api/admin/reports/summary/route.ts",
  "src/app/api/admin/audit/route.ts",
  "src/app/api/admin/modifiers/route.ts",
  "src/app/api/admin/bom/route.ts",
  "src/app/api/admin/pricing-config/route.ts",
];

const adminSsrRoutes = [
  "/admin",
  "/admin/audit",
  "/admin/branches",
  "/admin/cashflow",
  "/admin/customers",
  "/admin/inventory",
  "/admin/invoices",
  "/admin/menu",
  "/admin/promotions",
  "/admin/purchase-returns",
  "/admin/purchases",
  "/admin/reports",
  "/admin/settings",
  "/admin/staff",
  "/admin/stocktakes",
  "/admin/tables",
];

const adminApiChecks = [
  { path: "/api/admin/stats", validate: (d) => Boolean(d && typeof d.stats === "object") },
  { path: "/api/admin/products", validate: (d) => Array.isArray(d?.products) },
  { path: "/api/admin/inventory", validate: (d) => Array.isArray(d?.items) },
  { path: "/api/admin/invoices", validate: (d) => Array.isArray(d?.invoices) && Array.isArray(d?.ledger) },
  { path: "/api/admin/customers", validate: (d) => Array.isArray(d?.rows) },
  { path: "/api/admin/tables", validate: (d) => Array.isArray(d?.tables) },
  { path: "/api/admin/staff", validate: (d) => Array.isArray(d?.users) },
  { path: "/api/admin/promotions", validate: (d) => Array.isArray(d?.rows) },
  { path: "/api/admin/cashflow", validate: (d) => Array.isArray(d?.entries) && Boolean(d?.summary) },
  { path: "/api/admin/documents", validate: (d) => Array.isArray(d?.rows) },
  { path: "/api/admin/settings", validate: (d) => Array.isArray(d?.rows) },
  { path: "/api/admin/reports/summary", validate: (d) => Boolean(d && typeof d.summary === "object") },
  { path: "/api/admin/audit", validate: (d) => Boolean(d && typeof d.summary === "object") },
  { path: "/api/admin/modifiers", validate: (d) => Array.isArray(d?.groups) },
  { path: "/api/admin/bom", validate: (d) => Array.isArray(d?.items) },
  {
    path: "/api/admin/pricing-config",
    validate: (d) => Array.isArray(d?.priceBooks) && Array.isArray(d?.taxRules),
  },
];

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function assertFile(file) {
  const full = path.join(root, file);
  if (!fs.existsSync(full)) {
    throw new Error(`Missing required file: ${file}`);
  }
}

function extractSessionCookie(res) {
  const setCookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [res.headers.get("set-cookie") || ""];

  for (const header of setCookies) {
    const match = header.match(/\bpos_session=([^;]+)/);
    if (match && match[1]) {
      return `pos_session=${match[1]}`;
    }
  }
  return null;
}

