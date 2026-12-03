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
  "src/app/admin/damage-items/page.tsx",
  "src/app/admin/delivery-partners/page.tsx",
  "src/app/admin/e-invoices/page.tsx",
  "src/app/admin/e-menu/page.tsx",
  "src/app/admin/forecasts/page.tsx",
  "src/app/admin/internal-use/page.tsx",
  "src/app/admin/inventory/page.tsx",
  "src/app/admin/invoices/page.tsx",
  "src/app/admin/manufacturing/page.tsx",
  "src/app/admin/marketing/page.tsx",
  "src/app/admin/menu/page.tsx",
  "src/app/admin/orders/page.tsx",
  "src/app/admin/payment/page.tsx",
  "src/app/admin/promotions/page.tsx",
  "src/app/admin/purchase-invoices/page.tsx",
  "src/app/admin/purchase-returns/page.tsx",
  "src/app/admin/purchases/page.tsx",
  "src/app/admin/reports/page.tsx",
  "src/app/admin/reservations/page.tsx",
  "src/app/admin/returns/page.tsx",
  "src/app/admin/settings/page.tsx",
  "src/app/admin/settings/print-templates/page.tsx",
  "src/app/admin/settings/printers/page.tsx",
  "src/app/admin/staff/page.tsx",
  "src/app/admin/staff/attendance/page.tsx",
  "src/app/admin/staff/commissions/page.tsx",
  "src/app/admin/staff/payroll/page.tsx",
  "src/app/admin/staff/roles/page.tsx",
  "src/app/admin/staff/schedule/page.tsx",
  "src/app/admin/staff/settings/page.tsx",
  "src/app/admin/stocktakes/page.tsx",
  "src/app/admin/suppliers/page.tsx",
  "src/app/admin/tables/page.tsx",
  "src/app/admin/tax-declaration/page.tsx",
  "src/app/admin/transfers/page.tsx",
  "src/app/attendance-kiosk/page.tsx",
  "src/app/display/page.tsx",
  "src/app/pos/page.tsx",
  "src/app/reception/page.tsx",
  "src/app/kds/page.tsx",
  "src/app/store/page.tsx",
  "src/app/store/[branchSlug]/page.tsx",
  "src/app/store/track/[orderId]/page.tsx",
  "src/app/waiter/page.tsx",
  "src/app/order/[qrToken]/page.tsx",
  "src/app/docs/page.tsx",
];

const requiredApis = [
  "src/app/api/auth/me/route.ts",
  "src/app/api/auth/2fa/status/route.ts",
  "src/app/api/auth/2fa/setup/route.ts",
  "src/app/api/auth/2fa/enable/route.ts",
  "src/app/api/auth/2fa/disable/route.ts",
  "src/app/api/auth/2fa/verify/route.ts",
  "src/app/api/menu/route.ts",
  "src/app/api/orders/route.ts",
  "src/app/api/tables/route.ts",
  "src/app/api/admin/stats/route.ts",
  "src/app/api/admin/products/route.ts",
  "src/app/api/admin/inventory/route.ts",
  "src/app/api/admin/invoices/route.ts",
  "src/app/api/admin/returns/route.ts",
  "src/app/api/admin/customers/route.ts",
  "src/app/api/admin/customers/debt-alerts/route.ts",
  "src/app/api/admin/delivery-partners/route.ts",
  "src/app/api/admin/e-invoices/route.ts",
  "src/app/api/admin/forecasts/route.ts",
  "src/app/api/admin/hr/schedules/route.ts",
  "src/app/api/admin/hr/attendance/route.ts",
  "src/app/api/admin/hr/commissions/route.ts",
  "src/app/api/admin/hr/payroll/route.ts",
  "src/app/api/admin/marketing/route.ts",
  "src/app/api/admin/orders/route.ts",
  "src/app/api/admin/printers/route.ts",
  "src/app/api/admin/printers/test/route.ts",
  "src/app/api/admin/roles/route.ts",
  "src/app/api/admin/tables/route.ts",
  "src/app/api/admin/staff/route.ts",
  "src/app/api/admin/promotions/route.ts",
  "src/app/api/admin/vouchers/route.ts",
  "src/app/api/admin/cashflow/route.ts",
  "src/app/api/admin/documents/route.ts",
  "src/app/api/admin/settings/route.ts",
  "src/app/api/admin/reports/summary/route.ts",
  "src/app/api/admin/reports/deep/route.ts",
  "src/app/api/admin/audit/route.ts",
  "src/app/api/admin/modifiers/route.ts",
  "src/app/api/admin/bom/route.ts",
  "src/app/api/admin/pricing-config/route.ts",
  "src/app/api/admin/suppliers/route.ts",
  "src/app/api/admin/quick-notes/route.ts",
  "src/app/api/hr/attendance/kiosk/route.ts",
  "src/app/api/integrations/delivery/[provider]/webhook/route.ts",
  "src/app/api/pos/customers/route.ts",
  "src/app/api/pos/order-items/[itemId]/timer/route.ts",
  "src/app/api/pos/orders/[orderId]/e-invoice/route.ts",
  "src/app/api/pos/printers/route.ts",
  "src/app/api/pos/printers/dispatch/route.ts",
  "src/app/api/pos/reservations/route.ts",
  "src/app/api/pos/reservations/[id]/seat/route.ts",
  "src/app/api/pos/display/token/route.ts",
  "src/app/api/pos/display/state/route.ts",
  "src/app/api/pos/orders/[orderId]/transfer-items/route.ts",
  "src/app/api/pos/orders/[orderId]/tables/route.ts",
  "src/app/api/pos/reports/end-of-day/route.ts",
  "src/app/api/store/route.ts",
  "src/app/api/store/[branchSlug]/route.ts",
  "src/app/api/store/[branchSlug]/orders/route.ts",
  "src/app/api/store/track/[orderId]/route.ts",
];

const adminSsrRoutes = [
  "/admin",
  "/admin/audit",
  "/admin/branches",
  "/admin/cashflow",
  "/admin/customers",
  "/admin/damage-items",
  "/admin/delivery-partners",
  "/admin/e-invoices",
  "/admin/e-menu",
  "/admin/forecasts",
  "/admin/internal-use",
  "/admin/inventory",
  "/admin/invoices",
  "/admin/manufacturing",
  "/admin/marketing",
  "/admin/menu",
  "/admin/orders",
  "/admin/payment",
  "/admin/promotions",
  "/admin/purchase-invoices",
  "/admin/purchase-returns",
  "/admin/purchases",
  "/admin/reports",
  "/admin/reservations",
  "/admin/returns",
  "/admin/settings",
  "/admin/settings/print-templates",
  "/admin/settings/printers",
  "/admin/staff",
  "/admin/staff/attendance",
  "/admin/staff/commissions",
  "/admin/staff/payroll",
  "/admin/staff/roles",
  "/admin/staff/schedule",
  "/admin/staff/settings",
  "/admin/stocktakes",
  "/admin/suppliers",
  "/admin/tables",
  "/admin/tax-declaration",
  "/admin/transfers",
  "/reception",
  "/attendance-kiosk",
  "/display",
  "/store",
];

const adminApiChecks = [
  { path: "/api/admin/stats", validate: (d) => Boolean(d && typeof d.stats === "object") },
  { path: "/api/admin/products", validate: (d) => Array.isArray(d?.products) },
  { path: "/api/admin/inventory", validate: (d) => Array.isArray(d?.items) },
  { path: "/api/admin/invoices", validate: (d) => Array.isArray(d?.invoices) && Array.isArray(d?.ledger) },
  { path: "/api/admin/returns", validate: (d) => Array.isArray(d?.rows) && Boolean(d?.summary) },
  { path: "/api/admin/customers", validate: (d) => Array.isArray(d?.rows) },
  { path: "/api/admin/delivery-partners", validate: (d) => Array.isArray(d?.rows) },
  { path: "/api/admin/e-invoices", validate: (d) => Array.isArray(d?.records) },
  {
    path: "/api/admin/forecasts",
    validate: (d) => Boolean(d?.revenueForecast && Array.isArray(d.revenueForecast.points) && Array.isArray(d?.alerts)),
  },
  { path: "/api/admin/hr/schedules", validate: (d) => Array.isArray(d?.templates) && Array.isArray(d?.schedules) },
  { path: "/api/admin/hr/attendance", validate: (d) => Array.isArray(d?.rows) && Array.isArray(d?.staff) },
  { path: "/api/admin/hr/commissions", validate: (d) => Array.isArray(d?.rules) },
  { path: "/api/admin/hr/payroll", validate: (d) => Array.isArray(d?.paysheets) },
  { path: "/api/admin/marketing", validate: (d) => Array.isArray(d?.campaigns) },
  { path: "/api/admin/orders", validate: (d) => Array.isArray(d?.orders) },
  { path: "/api/admin/printers", validate: (d) => Array.isArray(d?.printers) },
  { path: "/api/admin/roles", validate: (d) => Array.isArray(d?.roles) && Array.isArray(d?.permissions) },
  { path: "/api/admin/tables", validate: (d) => Array.isArray(d?.tables) },
  { path: "/api/admin/staff", validate: (d) => Array.isArray(d?.users) },
  { path: "/api/admin/promotions", validate: (d) => Array.isArray(d?.rows) },
  { path: "/api/admin/vouchers", validate: (d) => Array.isArray(d?.batches) },
  { path: "/api/admin/cashflow", validate: (d) => Array.isArray(d?.entries) && Boolean(d?.summary) },
  { path: "/api/admin/documents", validate: (d) => Array.isArray(d?.rows) },
  { path: "/api/admin/settings", validate: (d) => Array.isArray(d?.rows) },
  {
    path: "/api/admin/reports/summary",
    validate: (d) =>
      Boolean(
        d &&
          typeof d.summary === "object" &&
          typeof d.summary.pnl === "object" &&
          Array.isArray(d.summary.dishProfitability) &&
          typeof d.summary.endOfDay === "object",
      ),
  },
  {
    path: "/api/admin/reports/deep",
    validate: (d) =>
      Boolean(d && typeof d.menuEngineering === "object" && Array.isArray(d.tableEfficiency) && typeof d.rfm === "object"),
  },
  { path: "/api/admin/audit", validate: (d) => Boolean(d && typeof d.summary === "object") },
  { path: "/api/admin/modifiers", validate: (d) => Array.isArray(d?.groups) },
  { path: "/api/admin/bom", validate: (d) => Array.isArray(d?.items) },
  {
    path: "/api/admin/pricing-config",
    validate: (d) => Array.isArray(d?.priceBooks) && Array.isArray(d?.taxRules),
  },
  {
    path: "/api/admin/suppliers",
    validate: (d) => Array.isArray(d?.suppliers ?? d?.rows),
  },
  {
    path: "/api/admin/quick-notes",
    validate: (d) => Array.isArray(d?.notes ?? d?.quickNotes ?? d?.rows),
  },
  {
    path: "/api/pos/customers",
    validate: (d) => Array.isArray(d?.customers),
  },
  {
    path: "/api/pos/reservations",
    validate: (d) => Array.isArray(d?.reservations) && Boolean(d?.summary),
  },
  {
    path: "/api/pos/reports/end-of-day",
    validate: (d) => Boolean(d?.sales && d?.cashflow && d?.products && d?.channelsAndTables),
  },
  {
    path: "/api/pos/display/token",
    validate: (d) => typeof d?.token === "string" && typeof d?.displayUrl === "string",
  },
  {
    path: "/api/store",
    validate: (d) => Array.isArray(d?.branches),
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

function assertSecurityHeaders(res, label) {
  const xfo = res.headers.get("x-frame-options");
  const xcto = res.headers.get("x-content-type-options");
  const csp = res.headers.get("content-security-policy") || "";

  assert(xfo === "DENY", `${label}: expected x-frame-options=DENY, got ${xfo}`);
  assert(xcto === "nosniff", `${label}: expected x-content-type-options=nosniff, got ${xcto}`);
  assert(
    csp.includes("nonce-"),
    `${label}: expected content-security-policy containing 'nonce-', got "${csp}"`,
  );
}

async function loginHqAdmin(baseUrl) {
  // Omit branchId to sign in as HQ Admin
  const res = await fetch(`${baseUrl}/api/auth/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "admin@krinnt.local",
      password: "Admin@123456",
    }),
  });
  const text = await res.text();
  assert(
    res.status === 200,
    `HQ Admin login failed: status=${res.status}, body=${text.slice(0, 300)}`,
  );
  const cookie = extractSessionCookie(res);
  assert(cookie, "HQ Admin login did not return pos_session cookie");
  return cookie;
}

async function checkLiveHttp(baseUrl) {
  console.log(`\n🌐 Running live HQ Admin SSR, API & Security Header checks against ${baseUrl}...`);

  // 1. Unauthenticated /docs must redirect 307 to /auth/admin
  const unauthDocs = await fetch(`${baseUrl}/docs`, { redirect: "manual" });
  const unauthDocsLoc = unauthDocs.headers.get("location") || "";
  assert(
    unauthDocs.status === 307 && unauthDocsLoc.includes("/auth/admin"),
    `Expected unauth GET /docs -> 307 /auth/admin, got ${unauthDocs.status} (${unauthDocsLoc})`,
  );
  console.log(`ok unauth /docs -> 307 (${unauthDocsLoc})`);

  // 2. Log in as HQ Admin (branchId omitted)
  const adminCookie = await loginHqAdmin(baseUrl);
  console.log("ok HQ Admin login (admin@krinnt.local, branchId omitted)");

  // 3. Authenticated /docs returns HTTP 200 + valid security headers
  const authDocs = await fetch(`${baseUrl}/docs`, {
    redirect: "manual",
    headers: { Cookie: adminCookie },
  });
  const authDocsHtml = await authDocs.text();
  assert(authDocs.status === 200, `Expected auth GET /docs -> 200, got ${authDocs.status}`);
  assert(!authDocsHtml.includes("__next_error__"), "/docs rendered Next.js error boundary");
  assertSecurityHeaders(authDocs, "GET /docs");
  console.log("ok auth /docs -> 200 + security headers verified");

  // 4. All 16 /admin/* SSR routes return HTTP 200 (zero error templates) + security headers
  for (const route of adminSsrRoutes) {
    const start = Date.now();
    const res = await fetch(`${baseUrl}${route}`, {
      redirect: "manual",
      headers: { Cookie: adminCookie },
    });
    const elapsed = Date.now() - start;
    const html = await res.text();

    assert(res.status === 200, `${route} returned HTTP ${res.status} (expected 200)`);
    assert(
      !html.includes("__next_error__") &&
        !html.includes("NEXT_HTTP_ERROR_FALLBACK") &&
        !html.includes("Application error: a server-side exception"),
      `${route} rendered an uncaught Next.js error template`,
    );
    assertSecurityHeaders(res, `GET ${route}`);
    console.log(`ok SSR ${route} 200 ${elapsed}ms`);
  }
  console.log(`ok all ${adminSsrRoutes.length} /admin/* SSR routes returned 200 with strict security headers`);

  // 5. All 16 Admin API endpoints return HTTP 200 + valid structured JSON (zero 400 Branch not selected, zero 500)
  for (const check of adminApiChecks) {
    const start = Date.now();
    const res = await fetch(`${baseUrl}${check.path}`, {
      headers: { Cookie: adminCookie },
    });
    const elapsed = Date.now() - start;
    const text = await res.text();

    assert(
      res.status === 200,
      `${check.path} returned HTTP ${res.status} (expected 200): ${text.slice(0, 300)}`,
    );

    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`${check.path} did not return valid JSON: ${text.slice(0, 200)}`);
    }

    assert(
      check.validate(json),
      `${check.path} returned unexpected JSON structure: ${JSON.stringify(json).slice(0, 300)}`,
    );
    assertSecurityHeaders(res, `GET ${check.path}`);
    console.log(`ok API ${check.path} 200 ${elapsed}ms`);
  }
  console.log(`ok all ${adminApiChecks.length} Admin API endpoints returned 200 with valid JSON`);
}

async function main() {
  [...requiredPages, ...requiredApis].forEach(assertFile);
  console.log(`ok ${requiredPages.length} required pages exist (including all 16 /admin/* + /docs)`);
  console.log(`ok ${requiredApis.length} required APIs exist`);

  if (staticOnly) {
    console.log("skip live HTTP checks (--static-only)");
    return;
  }

  await checkLiveHttp(BASE_URL);
  console.log("\n🎉 ALL KIOT PARITY, SSR, ADMIN API & SECURITY HEADER CHECKS PASSED!");
}

main().catch((error) => {
  console.error("❌ PARITY CHECK FAILED:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
