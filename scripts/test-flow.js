/**
 * End-to-End Secured Smart Ordering, KDS, Manager Override, Post-Send Void,
 * Table Transfer, Multi-Tender Checkout, BillPrintLog, Blind Shift Z-Report,
 * Refund Ledger Reversal & Audit/Stats Verification Flow.
 *
 * Run against a running Next.js server with seeded PostgreSQL 16 DB:
 *   BASE_URL=http://localhost:3005 node scripts/test-flow.js
 */

const BASE_URL = (process.env.BASE_URL || "http://localhost:3005").replace(/\/$/, "");

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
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

async function readJsonSafe(res) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text };
  }
}

async function loginAdmin(email, password, branchId) {
  const payload = branchId ? { email, password, branchId } : { email, password };
  const res = await fetch(`${BASE_URL}/api/auth/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await readJsonSafe(res);
  assert(
    res.status === 200,
    `Admin login (${email}) failed: status=${res.status}, body=${JSON.stringify(body)}`,
  );
  const cookie = extractSessionCookie(res);
  assert(cookie, `Admin login (${email}) did not return pos_session cookie`);
  return cookie;
}

async function loginPos(phone, pin, branchId) {
  const res = await fetch(`${BASE_URL}/api/auth/pos/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone, pin, branchId }),
  });
  const body = await readJsonSafe(res);
  assert(
    res.status === 200,
    `POS login (${phone}) failed: status=${res.status}, body=${JSON.stringify(body)}`,
  );
  const cookie = extractSessionCookie(res);
  assert(cookie, `POS login (${phone}) did not return pos_session cookie`);
  return cookie;
}

