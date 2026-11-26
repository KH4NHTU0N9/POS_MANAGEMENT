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

async function run() {
  console.log(`🚀 Starting Enterprise E2E Security & Operational Flow against ${BASE_URL}\n`);

  let adminCookie = null;
  let cashierCookie = null;
  let activeOrderId = null;
  let openedShiftId = null;
  let branchId = null;

  try {
    // =========================================================================
    // 1. Unauthenticated Security Gates
    // =========================================================================
    console.log("1️⃣ Verifying unauthenticated security gates...");

    const patchPayRes = await fetch(`${BASE_URL}/api/payments`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "SUCCEEDED" }),
    });
    assert(patchPayRes.status === 405, `Expected PATCH /api/payments -> 405, got ${patchPayRes.status}`);

    const patchOrderRes = await fetch(
      `${BASE_URL}/api/orders/00000000-0000-0000-0000-000000000000`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "COMPLETED" }),
      },
    );
    assert(patchOrderRes.status === 401, `Expected unauth PATCH /api/orders -> 401, got ${patchOrderRes.status}`);

    for (const endpoint of ["/api/tables", "/api/inventory", "/api/dashboard", "/api/admin/audit"]) {
      const res = await fetch(`${BASE_URL}${endpoint}`);
      assert(res.status === 401, `Expected unauth GET ${endpoint} -> 401, got ${res.status}`);
    }

    const forgedAdminRes = await fetch(`${BASE_URL}/admin`, {
      redirect: "manual",
      headers: { Cookie: "pos_session=forged_invalid_token" },
    });
    const forgedLocation = forgedAdminRes.headers.get("location") || "";
    assert(
      forgedAdminRes.status === 307 && forgedLocation.includes("/auth/admin"),
      `Expected forged GET /admin -> 307 /auth/admin, got ${forgedAdminRes.status} (${forgedLocation})`,
    );

    const unauthDocsRes = await fetch(`${BASE_URL}/docs`, { redirect: "manual" });
    const docsLoc = unauthDocsRes.headers.get("location") || "";
    assert(
      unauthDocsRes.status === 307 && docsLoc.includes("/auth/admin"),
      `Expected unauth GET /docs -> 307 /auth/admin, got ${unauthDocsRes.status} (${docsLoc})`,
    );

    console.log("✅ Unauthenticated gates verified (405, 401, 307).");

    // =========================================================================
    // 2. Admin & Manager Login + Dynamic Table Discovery
    // =========================================================================
    console.log("\n2️⃣ Logging in Admin & Manager and discovering tables dynamically...");
    adminCookie = await loginAdmin("admin@krinnt.local", "Admin@123456");

    const meRes = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: { Cookie: adminCookie },
    });
    const meJson = await readJsonSafe(meRes);
    assert(
      meRes.status === 200 && meJson.user?.role === "ADMIN" && meJson.user?.channel === "ADMIN",
      `Invalid Admin session: ${JSON.stringify(meJson)}`,
    );

    const adminTablesRes = await fetch(`${BASE_URL}/api/admin/tables`, {
      headers: { Cookie: adminCookie },
    });
    const adminTablesJson = await readJsonSafe(adminTablesRes);
    assert(
      adminTablesRes.status === 200 && Array.isArray(adminTablesJson.tables) && adminTablesJson.tables.length >= 2,
      `GET /api/admin/tables failed or <2 tables: status=${adminTablesRes.status}, body=${JSON.stringify(adminTablesJson)}`,
    );

    const availableTables = adminTablesJson.tables.filter((t) => t.status === "AVAILABLE");
    assert(
      availableTables.length >= 2,
      `Expected at least 2 AVAILABLE tables for transfer E2E, found ${availableTables.length}`,
    );
    const sourceTable = availableTables[0];
    const targetTable = availableTables[1];
    branchId = sourceTable.branchId;
    assert(sourceTable.qrToken && sourceTable.qrToken.length >= 2, "Source table missing qrToken");
    console.log(
      `✅ Discovered tables dynamically: source=${sourceTable.name} (qrToken=${sourceTable.qrToken}), target=${targetTable.name}, branchId=${branchId}.`,
    );

    const managerCookie = await loginAdmin("manager@krinnt.local", "Manager@1234");
    const suffix = String(Date.now()).slice(-7);
    const escalateRes = await fetch(`${BASE_URL}/api/admin/staff`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: managerCookie },
      body: JSON.stringify({
        phone: `098${suffix}`,
        email: `escalate-${suffix}@krinnt.local`,
        roleName: "ADMIN",
        password: "Escalate@12345",
        branchId,
      }),
    });
    assert(escalateRes.status === 403, `Expected Manager creating ADMIN -> 403, got ${escalateRes.status}`);

    // =========================================================================
    // 3. POS PIN Channel Policy & Role Logins
    // =========================================================================
    console.log("\n3️⃣ Verifying ADMIN/MANAGER POS PIN block (403) & POS role logins...");

    const adminPosPinRes = await fetch(`${BASE_URL}/api/auth/pos/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "0900000000", pin: "246890", branchId }),
    });
    assert(adminPosPinRes.status === 403, `Expected ADMIN POS PIN -> 403, got ${adminPosPinRes.status}`);

    const managerPosPinRes = await fetch(`${BASE_URL}/api/auth/pos/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "0900000002", pin: "258091", branchId }),
    });
    assert(managerPosPinRes.status === 403, `Expected MANAGER POS PIN -> 403, got ${managerPosPinRes.status}`);

    cashierCookie = await loginPos("0900000001", "135790", branchId);
    const waiterCookie = await loginPos("0900000004", "357910", branchId);
    const chefCookie = await loginPos("0900000003", "468020", branchId);

    const cashierAdminApiRes = await fetch(`${BASE_URL}/api/admin/staff`, {
      headers: { Cookie: cashierCookie },
    });
    assert(cashierAdminApiRes.status === 403, `Expected Cashier GET /api/admin/staff -> 403, got ${cashierAdminApiRes.status}`);

    console.log("✅ ADMIN/MANAGER POS PIN blocked (403) and Cashier/Waiter/Chef POS sessions active.");

    // =========================================================================
    // 4. Blind Shift Open (ensure clean shift for Z-report)
    // =========================================================================
    console.log("\n4️⃣ Opening blind shift for Z-report verification...");
    const existingShiftRes = await fetch(`${BASE_URL}/api/pos/shifts?branchId=${encodeURIComponent(branchId)}`, {
      headers: { Cookie: cashierCookie },
    });
    const existingShiftJson = await readJsonSafe(existingShiftRes);
    assert(existingShiftRes.status === 200, `GET /api/pos/shifts failed: ${existingShiftRes.status}`);

    if (existingShiftJson.activeShift?.id) {
      // Close pre-existing open shift cleanly before starting fresh E2E shift
      const preCloseRes = await fetch(`${BASE_URL}/api/pos/shifts`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cashierCookie },
        body: JSON.stringify({
          action: "CLOSE",
          shiftId: existingShiftJson.activeShift.id,
          countedCash: existingShiftJson.activeShift.openingFloat || 0,
          notes: "Closed prior stale shift before E2E run",
        }),
      });
      assert(preCloseRes.status === 200, `Failed closing stale shift: ${preCloseRes.status}`);
    }

    const openingFloat = 500000;
    const openShiftRes = await fetch(`${BASE_URL}/api/pos/shifts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cashierCookie },
      body: JSON.stringify({
        action: "OPEN",
        openingFloat,
        notes: "E2E blind shift test",
      }),
    });
    const openShiftJson = await readJsonSafe(openShiftRes);
    assert(
      openShiftRes.status === 201 && openShiftJson.shift?.id,
      `POST /api/pos/shifts OPEN failed: status=${openShiftRes.status}, body=${JSON.stringify(openShiftJson)}`,
    );
    openedShiftId = openShiftJson.shift.id;

    // Blind-close check: Cashier reading active shift MUST NOT see expectedCash
    const blindCheckRes = await fetch(`${BASE_URL}/api/pos/shifts`, {
      headers: { Cookie: cashierCookie },
    });
    const blindCheckJson = await readJsonSafe(blindCheckRes);
    assert(
      blindCheckRes.status === 200 &&
        blindCheckJson.activeShift?.id === openedShiftId &&
        blindCheckJson.activeShift?.expectedCash === undefined,
      `Blind shift check failed: expectedCash leaked to Cashier: ${JSON.stringify(blindCheckJson.activeShift)}`,
    );
    console.log(`✅ Blind shift opened (#${openedShiftId}, openingFloat=${openingFloat} đ, expectedCash hidden).`);

    // =========================================================================
    // 5. QR Session + Order with Modifier + QR Approval
    // =========================================================================
    console.log(`\n5️⃣ Opening QR session for ${sourceTable.name} & creating order with modifier...`);
    const qrRes = await fetch(`${BASE_URL}/api/qr/${encodeURIComponent(sourceTable.qrToken)}`);
    const qrJson = await readJsonSafe(qrRes);
    assert(
      qrRes.status === 200 && typeof qrJson.qrSessionToken === "string" && Array.isArray(qrJson.products),
      `GET /api/qr/${sourceTable.qrToken} failed: status=${qrRes.status}, body=${JSON.stringify(qrJson)}`,
    );

    const modProduct = qrJson.products.find(
      (p) =>
        Array.isArray(p.variants) &&
        p.variants.some((v) => v.price > 0) &&
        Array.isArray(p.modifierGroups) &&
        p.modifierGroups.some((g) => Array.isArray(g.options) && g.options.some((o) => o.extraPrice > 0)),
    );
    assert(modProduct, "No seeded product with priced modifier option found in QR menu");
    const modVariant = modProduct.variants.find((v) => v.price > 0);
    const modOption = modProduct.modifierGroups
      .flatMap((g) => g.options)
      .find((o) => o.extraPrice > 0 && o.isAvailable !== false);
    assert(modVariant && modOption, "Missing variant or modifier option");

    const secondProduct = qrJson.products.find(
      (p) => p.id !== modProduct.id && Array.isArray(p.variants) && p.variants.some((v) => v.price > 0),
    );
    assert(secondProduct, "No second product found for post-send void test");
    const secondVariant = secondProduct.variants.find((v) => v.price > 0);

    const createOrderRes = await fetch(`${BASE_URL}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-qr-session": qrJson.qrSessionToken,
      },
      body: JSON.stringify({
        tableId: sourceTable.id,
        items: [
          {
            variantId: modVariant.id,
            quantity: 2,
            modifiers: [modOption.id],
            note: "E2E item with modifier",
          },
          {
            variantId: secondVariant.id,
            quantity: 1,
            note: "E2E item to void post-send",
          },
        ],
      }),
    });
    const createOrderJson = await readJsonSafe(createOrderRes);
    assert(
      createOrderRes.status === 201 || createOrderRes.status === 200,
      `QR order creation failed: status=${createOrderRes.status}, body=${JSON.stringify(createOrderJson)}`,
    );
    let order = createOrderJson.order;
    activeOrderId = order.id;
    assert(order.items.length === 2, `Expected 2 order items, got ${order.items.length}`);

    const mainItem = order.items.find((i) => i.variantId === modVariant.id);
    const voidItem = order.items.find((i) => i.variantId === secondVariant.id);
    assert(mainItem && voidItem, "Order items did not match requested variants");
    assert(
      mainItem.unitPrice === modVariant.price + modOption.extraPrice,
      `Expected modifier-adjusted unitPrice=${modVariant.price + modOption.extraPrice}, got ${mainItem.unitPrice}`,
    );

    if (createOrderJson.pendingQrApproval || !order.qrApprovedAt) {
      const approveRes = await fetch(`${BASE_URL}/api/pos/orders/${order.id}/approve-qr`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: waiterCookie },
        body: JSON.stringify({ action: "APPROVE" }),
      });
      const approveJson = await readJsonSafe(approveRes);
      assert(approveRes.status === 200 && approveJson.order?.qrApprovedAt, `QR approve failed: ${JSON.stringify(approveJson)}`);
      order = approveJson.order;
    }

    console.log(
      `✅ QR order #${order.id} created & approved (item1="${modProduct.name}" + "${modOption.name}" = ${mainItem.unitPrice} đ, total=${order.totalAmount} đ).`,
    );

    // =========================================================================
    // 6. WAITER Checkout Blocked (403)
    // =========================================================================
    console.log("\n6️⃣ Verifying WAITER checkout is blocked (403)...");
    const waiterCheckoutRes = await fetch(`${BASE_URL}/api/pos/orders/${order.id}/checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: waiterCookie },
      body: JSON.stringify({ paymentMethod: "CASH", amountPaid: order.totalAmount }),
    });
    assert(
      waiterCheckoutRes.status === 403,
      `Expected WAITER checkout -> 403, got ${waiterCheckoutRes.status}`,
    );
    console.log("✅ WAITER checkout correctly rejected with 403.");

    // =========================================================================
    // 7. KDS Progression (PENDING -> PREPARING -> READY -> SERVED + RECALL) as CHEF
    // =========================================================================
    console.log("\n7️⃣ Running KDS lifecycle (PENDING -> PREPARING -> READY -> SERVED + RECALL) as CHEF...");
    for (const nextStatus of ["PREPARING", "READY", "SERVED"]) {
      const res = await fetch(`${BASE_URL}/api/order-items/${mainItem.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: chefCookie },
        body: JSON.stringify({ status: nextStatus }),
      });
      const json = await readJsonSafe(res);
      assert(
        res.status === 200 && json.item?.status === nextStatus,
        `KDS item1 -> ${nextStatus} failed: status=${res.status}, body=${JSON.stringify(json)}`,
      );
    }

    // KDS RECALL from SERVED -> PREPARING, then re-serve
    const recallRes = await fetch(`${BASE_URL}/api/order-items/${mainItem.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: chefCookie },
      body: JSON.stringify({
        status: "PREPARING",
        action: "RECALL",
        reason: "E2E KDS recall verification",
      }),
    });
    const recallJson = await readJsonSafe(recallRes);
    assert(
      recallRes.status === 200 && recallJson.item?.status === "PREPARING",
      `KDS RECALL failed: status=${recallRes.status}, body=${JSON.stringify(recallJson)}`,
    );

    for (const nextStatus of ["READY", "SERVED"]) {
      const res = await fetch(`${BASE_URL}/api/order-items/${mainItem.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: chefCookie },
        body: JSON.stringify({ status: nextStatus }),
      });
      assert(res.status === 200, `KDS re-advance -> ${nextStatus} failed: ${res.status}`);
    }

    // Move item2 into PREPARING so it becomes a post-send item before voiding
    const prepItem2Res = await fetch(`${BASE_URL}/api/order-items/${voidItem.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: chefCookie },
      body: JSON.stringify({ status: "PREPARING" }),
    });
    assert(prepItem2Res.status === 200, `KDS item2 -> PREPARING failed: ${prepItem2Res.status}`);
    console.log("✅ KDS progression + RECALL verified.");

    // =========================================================================
    // 8. Manager PIN Override + Post-Send Item Void
    // =========================================================================
    console.log("\n8️⃣ Verifying Manager PIN Override + Post-Send Item Void...");
    const ctxRes = await fetch(`${BASE_URL}/api/pos/session-context`, {
      headers: { Cookie: cashierCookie },
    });
    const ctxJson = await readJsonSafe(ctxRes);
    const voidReasons = ctxJson.data?.voidReasons || [];
    const pinVoidReason = voidReasons.find((r) => r.requiresManagerPin === true);
    assert(pinVoidReason?.id, `No manager-PIN void reason found in session-context: ${JSON.stringify(voidReasons)}`);

    // Cashier without overrideToken -> 403 OVERRIDE_REQUIRED
    const voidNoOverrideRes = await fetch(`${BASE_URL}/api/order-items/${voidItem.id}/void`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cashierCookie },
      body: JSON.stringify({ voidReasonId: pinVoidReason.id, note: "Attempt without override" }),
    });
    assert(
      voidNoOverrideRes.status === 403,
      `Expected post-send void without overrideToken -> 403, got ${voidNoOverrideRes.status}`,
    );

    // Obtain Manager PIN overrideToken (0900000002 / 258091)
    const overrideRes = await fetch(`${BASE_URL}/api/auth/pos/override`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cashierCookie },
      body: JSON.stringify({
        action: "ITEM_VOID",
        resourceType: "OrderItem",
        resourceId: voidItem.id,
        reason: "Khách đổi ý sau khi báo bếp",
        approverIdentifier: "0900000002",
        approverPin: "258091",
      }),
    });
    const overrideJson = await readJsonSafe(overrideRes);
    assert(
      overrideRes.status === 201 && overrideJson.overrideToken,
      `POST /api/auth/pos/override failed: status=${overrideRes.status}, body=${JSON.stringify(overrideJson)}`,
    );

    const voidOkRes = await fetch(`${BASE_URL}/api/order-items/${voidItem.id}/void`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cashierCookie },
      body: JSON.stringify({
        voidReasonId: pinVoidReason.id,
        overrideToken: overrideJson.overrideToken,
        note: "E2E approved void",
      }),
    });
    const voidOkJson = await readJsonSafe(voidOkRes);
    assert(
      voidOkRes.status === 200 && voidOkJson.item?.status === "CANCELLED",
      `Post-send void failed: status=${voidOkRes.status}, body=${JSON.stringify(voidOkJson)}`,
    );
    order = voidOkJson.order;
    assert(order.totalAmount > 0, `Expected remaining order totalAmount > 0, got ${order.totalAmount}`);
    console.log(`✅ Post-send item void succeeded with Manager PIN override (new total=${order.totalAmount} đ).`);

    // =========================================================================
    // 9. Table Transfer (sourceTable -> targetTable)
    // =========================================================================
    console.log(`\n9️⃣ Transferring order from ${sourceTable.name} -> ${targetTable.name}...`);
    const transferRes = await fetch(`${BASE_URL}/api/pos/tables/transfer`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cashierCookie },
      body: JSON.stringify({
        orderId: order.id,
        targetTableId: targetTable.id,
      }),
    });
    const transferJson = await readJsonSafe(transferRes);
    assert(
      transferRes.status === 200 &&
        transferJson.order?.tableId === targetTable.id &&
        transferJson.sourceTable?.status === "AVAILABLE" &&
        transferJson.targetTable?.status === "OCCUPIED",
      `Table transfer failed: status=${transferRes.status}, body=${JSON.stringify(transferJson)}`,
    );
    order = transferJson.order;
    console.log(`✅ Transferred order #${order.id}: ${sourceTable.name}=AVAILABLE, ${targetTable.name}=OCCUPIED.`);

    // =========================================================================
    // 10. Pre-Bill Anti-Fraud + BillPrintLog
    // =========================================================================
    console.log("\n🔟 Verifying Pre-Bill anti-fraud gate & BillPrintLog...");
    const unsavedPreBillRes = await fetch(`${BASE_URL}/api/pos/orders/${order.id}/print-bill`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cashierCookie },
      body: JSON.stringify({ printType: "PRE_BILL", hasUnsavedDraftChanges: true }),
    });
    assert(
      unsavedPreBillRes.status === 409,
      `Expected unsaved draft PRE_BILL -> 409, got ${unsavedPreBillRes.status}`,
    );

    const preBillRes = await fetch(`${BASE_URL}/api/pos/orders/${order.id}/print-bill`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cashierCookie },
      body: JSON.stringify({ printType: "PRE_BILL", hasUnsavedDraftChanges: false }),
    });
    const preBillJson = await readJsonSafe(preBillRes);
    assert(
      preBillRes.status === 201 && preBillJson.printSeq === 1,
      `PRE_BILL print failed: status=${preBillRes.status}, body=${JSON.stringify(preBillJson)}`,
    );
    console.log("✅ Pre-Bill anti-fraud (409) & BillPrintLog (printSeq=1) verified.");

    // =========================================================================
    // 11. Multi-Tender Checkout (CASH + VIETQR) + Receipt Print + Ledger Check
    // =========================================================================
    console.log("\n1️⃣1️⃣ Executing Multi-Tender Checkout (CASH + VIETQR)...");
    const orderTotal = Math.round(order.totalAmount);
    const cashLeg = Math.floor(orderTotal / 2);
    const vietQrLeg = orderTotal - cashLeg;

    const checkoutRes = await fetch(`${BASE_URL}/api/pos/orders/${order.id}/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cashierCookie,
        "Idempotency-Key": `e2e-checkout-${order.id}`,
      },
      body: JSON.stringify({
        payments: [
          { method: "CASH", amount: cashLeg },
          { method: "VIETQR", amount: vietQrLeg, reference: `VIETQR-E2E-${Date.now()}` },
        ],
      }),
    });
    const checkoutJson = await readJsonSafe(checkoutRes);
    assert(
      checkoutRes.status === 200 &&
        checkoutJson.success === true &&
        checkoutJson.data?.order?.paymentStatus === "PAID" &&
        checkoutJson.data?.order?.status === "COMPLETED",
      `Multi-tender checkout failed: status=${checkoutRes.status}, body=${JSON.stringify(checkoutJson)}`,
    );

    const receiptPrintRes = await fetch(`${BASE_URL}/api/pos/orders/${order.id}/print-bill`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cashierCookie },
      body: JSON.stringify({ printType: "RECEIPT" }),
    });
    assert(receiptPrintRes.status === 201, `RECEIPT print failed: ${receiptPrintRes.status}`);

    // Verify CashEntry & double-entry AccountingEntry
    const cashflowRes = await fetch(
      `${BASE_URL}/api/admin/cashflow?branchId=${encodeURIComponent(branchId)}`,
      { headers: { Cookie: adminCookie } },
    );
    const cashflowJson = await readJsonSafe(cashflowRes);
    assert(
      cashflowRes.status === 200 &&
        Array.isArray(cashflowJson.entries) &&
        cashflowJson.entries.some(
          (e) => e.orderId === order.id && e.rawType === "INCOME" && e.amount === orderTotal,
        ),
      `Missing CashEntry(INCOME, ${orderTotal}) for order ${order.id}`,
    );

    const invoicesRes = await fetch(
      `${BASE_URL}/api/admin/invoices?branchId=${encodeURIComponent(branchId)}`,
      { headers: { Cookie: adminCookie } },
    );
    const invoicesJson = await readJsonSafe(invoicesRes);
    const orderLedger = (invoicesJson.ledger || []).filter((e) => e.orderId === order.id);
    assert(
      invoicesRes.status === 200 &&
        orderLedger.some((e) => e.debit === "1111") &&
        orderLedger.some((e) => e.debit === "1121"),
      `Expected both 1111 (CASH) and 1121 (VIETQR) ledger legs for multi-tender order ${order.id}`,
    );
    console.log(
      `✅ Multi-tender checkout succeeded (CASH=${cashLeg} đ + VIETQR=${vietQrLeg} đ, CashEntry & balanced AccountingEntry verified).`,
    );

    // =========================================================================
    // 12. Refund with Ledger Reversal
    // =========================================================================
    console.log("\n1️⃣2️⃣ Executing Manager Refund with append-only CashEntry & AccountingEntry reversals...");
    const refundRes = await fetch(`${BASE_URL}/api/orders/${order.id}/refund`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: managerCookie },
      body: JSON.stringify({
        reason: "E2E automated refund reversal check",
        restoreInventory: true,
      }),
    });
    const refundJson = await readJsonSafe(refundRes);
    assert(
      refundRes.status === 200 &&
        refundJson.order?.status === "CANCELLED" &&
        refundJson.refund?.totalRefunded === orderTotal &&
        Array.isArray(refundJson.refund?.reversalCashEntryIds) &&
        refundJson.refund.reversalCashEntryIds.length >= 1,
      `Refund failed: status=${refundRes.status}, body=${JSON.stringify(refundJson)}`,
    );

    const cashflowAfterRefundRes = await fetch(
      `${BASE_URL}/api/admin/cashflow?branchId=${encodeURIComponent(branchId)}`,
      { headers: { Cookie: adminCookie } },
    );
    const cashflowAfterRefundJson = await readJsonSafe(cashflowAfterRefundRes);
    assert(
      cashflowAfterRefundRes.status === 200 &&
        (cashflowAfterRefundJson.entries || []).some(
          (e) => e.orderId === order.id && e.rawType === "EXPENSE" && e.isReversal === true,
        ),
      `Missing reversal CashEntry(EXPENSE) after refund for order ${order.id}`,
    );
    activeOrderId = null; // order is now cleanly refunded/cancelled
    console.log("✅ Refund & append-only ledger reversal verified.");

    // =========================================================================
    // 13. Blind Shift Close Z-Report
    // =========================================================================
    console.log("\n1️⃣3️⃣ Closing blind shift and verifying Z-report reconciliation...");
    const closeShiftRes = await fetch(`${BASE_URL}/api/pos/shifts`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cashierCookie },
      body: JSON.stringify({
        action: "CLOSE",
        shiftId: openedShiftId,
        countedCash: openingFloat,
        notes: "E2E blind close Z-report",
      }),
    });
    const closeShiftJson = await readJsonSafe(closeShiftRes);
    assert(
      closeShiftRes.status === 200 &&
        closeShiftJson.shift?.status === "CLOSED" &&
        typeof closeShiftJson.shift?.expectedCash === "number" &&
        typeof closeShiftJson.shift?.cashVariance === "number" &&
        closeShiftJson.shift?.tenderSummary &&
        closeShiftJson.shift.expectedCash === openingFloat &&
        closeShiftJson.shift.cashVariance === 0,
      `Blind shift Z-report close failed: status=${closeShiftRes.status}, body=${JSON.stringify(closeShiftJson)}`,
    );
    openedShiftId = null;
    console.log(
      `✅ Blind shift closed with Z-report (expectedCash=${closeShiftJson.shift.expectedCash} đ, variance=${closeShiftJson.shift.cashVariance} đ).`,
    );

    // =========================================================================
    // 14. Admin Audit & SQL Stats Verification
    // =========================================================================
    console.log("\n1️⃣4️⃣ Verifying /api/admin/audit & /api/admin/stats SQL endpoints...");
    const auditRes = await fetch(
      `${BASE_URL}/api/admin/audit?branchId=${encodeURIComponent(branchId)}`,
      { headers: { Cookie: adminCookie } },
    );
    const auditJson = await readJsonSafe(auditRes);
    assert(
      auditRes.status === 200 &&
        auditJson.summary?.postSendVoidCount >= 1 &&
        auditJson.summary?.overrideCount >= 1 &&
        auditJson.summary?.auditLogTotal > 0,
      `GET /api/admin/audit check failed: status=${auditRes.status}, summary=${JSON.stringify(auditJson.summary)}`,
    );

    const statsRes = await fetch(
      `${BASE_URL}/api/admin/stats?range=today&branchId=${encodeURIComponent(branchId)}`,
      { headers: { Cookie: adminCookie } },
    );
    const statsJson = await readJsonSafe(statsRes);
    assert(
      statsRes.status === 200 &&
        statsJson.stats &&
        statsJson.stats.totalTables >= 4 &&
        Array.isArray(statsJson.stats.revenueByHour) &&
        statsJson.stats.revenueByHour.length === 24 &&
        Array.isArray(statsJson.stats.revenueByDay) &&
        statsJson.stats.revenueByDay.length === 7 &&
        typeof statsJson.stats.cogs === "number",
      `GET /api/admin/stats check failed: status=${statsRes.status}, body=${JSON.stringify(statsJson)}`,
    );

    // Verify both source and target tables are back to AVAILABLE
    const finalTablesRes = await fetch(
      `${BASE_URL}/api/admin/tables?branchId=${encodeURIComponent(branchId)}`,
      { headers: { Cookie: adminCookie } },
    );
    const finalTablesJson = await readJsonSafe(finalTablesRes);
    const finalSource = (finalTablesJson.tables || []).find((t) => t.id === sourceTable.id);
    const finalTarget = (finalTablesJson.tables || []).find((t) => t.id === targetTable.id);
    assert(
      finalSource?.status === "AVAILABLE" && finalTarget?.status === "AVAILABLE",
      `Expected tables cleaned back to AVAILABLE; got source=${finalSource?.status}, target=${finalTarget?.status}`,
    );

    console.log(
      `✅ Audit & SQL stats verified (postSendVoidCount=${auditJson.summary.postSendVoidCount}, overrideCount=${auditJson.summary.overrideCount}, tables clean).`,
    );
    console.log("\n🎉 ALL ENTERPRISE E2E SECURITY & OPERATIONAL FLOW CHECKS PASSED!");
  } catch (err) {
    // Best-effort cleanup if a step aborted mid-flight
    if (activeOrderId && adminCookie) {
      await fetch(`${BASE_URL}/api/orders/${activeOrderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({ status: "CANCELLED", reason: "E2E failure cleanup" }),
      }).catch(() => undefined);
    }
    if (openedShiftId && cashierCookie) {
      await fetch(`${BASE_URL}/api/pos/shifts`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cashierCookie },
        body: JSON.stringify({
          action: "CLOSE",
          shiftId: openedShiftId,
          countedCash: 500000,
          notes: "E2E failure cleanup",
        }),
      }).catch(() => undefined);
    }
    console.error("\n❌ E2E FLOW ERROR:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

run();
