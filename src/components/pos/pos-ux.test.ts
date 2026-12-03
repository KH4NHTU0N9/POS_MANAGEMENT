import { describe, expect, it } from "vitest";
import {
  buildOrderPricingPreview,
  createInitialDraft,
  DEFAULT_SESSION_SETTINGS,
  isTypingTargetElement,
  normalizeIncomingServiceRequest,
  resolvePosShortcutAction,
  upsertServiceRequestAlerts,
  type PosOrder,
  type PosProduct,
  type PosVariant,
} from "@/components/pos/types";

describe("POS UX helpers (F08 preview + F09 shortcuts & service request popup)", () => {
  it("computes buildOrderPricingPreview identically for live running, paused, and stopped TIMED_SERVICE items", () => {
    const timedProduct: PosProduct = {
      id: "p-bida",
      name: "Bàn Bida VIP",
      category: "Dịch vụ",
      categoryId: "cat-svc",
      taxCategoryId: "tc-food",
      taxRate: 0.08,
      price: 120000,
      productType: "TIMED_SERVICE",
      hourlyRate: 120000,
      billingUnitMinutes: 15,
      minChargeMinutes: 15,
      roundingMinutes: 15,
      variants: [{ id: "v-bida", name: "Giờ chuẩn", sku: "BIDA-1", price: 120000 }],
    };
    const variantLookup = new Map<string, PosVariant & { product: PosProduct }>([
      ["v-bida", { ...timedProduct.variants[0]!, product: timedProduct }],
    ]);

    const t0 = new Date("2026-06-15T10:00:00.000Z");
    const order: PosOrder = {
      id: "ord-1",
      tableId: "t-1",
      status: "PENDING",
      paymentStatus: "UNPAID",
      totalAmount: 0,
      createdAt: t0.toISOString(),
      table: null,
      items: [
        {
          id: "item-1",
          variantId: "v-bida",
          quantity: 1,
          unitPrice: 999999, // Must be ignored for TIMED_SERVICE in favor of Product.hourlyRate
          status: "PENDING",
          isTimedService: true,
          startedAt: t0.toISOString(),
          endedAt: null,
          pausedAt: null,
          pausedSeconds: 0,
          itemModifiers: [
            { id: "m1", modifierOptionId: "opt1", nameSnapshot: "Gậy VIP", extraPriceSnapshot: 20000 },
          ],
          variant: {
            ...timedProduct.variants[0]!,
            product: {
              id: "p-bida",
              name: "Bàn Bida VIP",
              productType: "TIMED_SERVICE",
              hourlyRate: 120000,
              billingUnitMinutes: 15,
              minChargeMinutes: 15,
              roundingMinutes: 15,
              categoryId: "cat-svc",
              taxCategoryId: "tc-food",
            },
          },
        },
      ],
    };

    // At +20m (1200s): 2 x 15m blocks = 60,000 + 20,000 modifier = 80,000 -> +8% VAT = 86,400
    const running = buildOrderPricingPreview({
      existingOrder: order,
      draftLines: [],
      draft: createInitialDraft("d1", 1),
      branchId: "b1",
      taxRules: { "tc-food": 0.08 },
      fallbackTaxRate: 0.08,
      settings: DEFAULT_SESSION_SETTINGS,
      activePromotions: [],
      variantLookup,
      nowMs: new Date("2026-06-15T10:20:00.000Z").getTime(),
    });
    expect(running.pricing.subtotal).toBe(80000);
    expect(running.pricing.taxTotal).toBe(6400);
    expect(running.pricing.grandTotal).toBe(86400);

    // Paused at +10m: advancing nowMs does NOT increase price (1 block = 30,000 + 20,000 mod = 50,000 -> 54,000)
    const pausedOrder: PosOrder = {
      ...order,
      items: [{ ...order.items[0]!, pausedAt: new Date("2026-06-15T10:10:00.000Z").toISOString() }],
    };
    const paused = buildOrderPricingPreview({
      existingOrder: pausedOrder,
      draftLines: [],
      draft: createInitialDraft("d1", 1),
      branchId: "b1",
      taxRules: { "tc-food": 0.08 },
      fallbackTaxRate: 0.08,
      settings: DEFAULT_SESSION_SETTINGS,
      activePromotions: [],
      variantLookup,
      nowMs: new Date("2026-06-15T15:00:00.000Z").getTime(),
    });
    expect(paused.pricing.subtotal).toBe(50000);
    expect(paused.pricing.grandTotal).toBe(54000);

    // Stopped at +45m: 3 blocks = 90,000 + 20,000 mod = 110,000 -> 118,800
    const stoppedOrder: PosOrder = {
      ...order,
      items: [{ ...order.items[0]!, endedAt: new Date("2026-06-15T10:45:00.000Z").toISOString() }],
    };
    const stopped = buildOrderPricingPreview({
      existingOrder: stoppedOrder,
      draftLines: [],
      draft: createInitialDraft("d1", 1),
      branchId: "b1",
      taxRules: { "tc-food": 0.08 },
      fallbackTaxRate: 0.08,
      settings: DEFAULT_SESSION_SETTINGS,
      activePromotions: [],
      variantLookup,
      nowMs: new Date("2026-06-15T18:00:00.000Z").getTime(),
    });
    expect(stopped.pricing.subtotal).toBe(110000);
    expect(stopped.pricing.grandTotal).toBe(118800);
  });

  it("maps POS hotkeys F1-F10, ?, Escape and guards typing targets & blocking modals", () => {
    const base = {
      isTypingTarget: false,
      authRequired: false,
      hasBlockingModal: false,
    };

    expect(resolvePosShortcutAction({ ...base, key: "F1" })).toBe("OPEN_RESERVATIONS");
    expect(resolvePosShortcutAction({ ...base, key: "F2" })).toBe("CYCLE_MODE");
    expect(resolvePosShortcutAction({ ...base, key: "F3" })).toBe("FOCUS_MENU_SEARCH");
    expect(resolvePosShortcutAction({ ...base, key: "F4" })).toBe("FOCUS_CUSTOMER_SEARCH");
    expect(resolvePosShortcutAction({ ...base, key: "F6" })).toBe("FOCUS_DISCOUNT");
    expect(resolvePosShortcutAction({ ...base, key: "F7" })).toBe("TOGGLE_SHIFT");
    expect(resolvePosShortcutAction({ ...base, key: "F8" })).toBe("FAST_CHECKOUT");
    expect(resolvePosShortcutAction({ ...base, key: "F9" })).toBe("OPEN_CHECKOUT");
    expect(resolvePosShortcutAction({ ...base, key: "F10" })).toBe("SEND_TO_KITCHEN");
    expect(resolvePosShortcutAction({ ...base, key: "Home" })).toBe("NEW_DRAFT_OR_HOME");
    expect(resolvePosShortcutAction({ ...base, key: "1", altKey: true })).toBe(
      "SWITCH_PANEL_TABLES_MENU",
    );
    expect(resolvePosShortcutAction({ ...base, key: "?" })).toBe("TOGGLE_SHORTCUT_HELP");
    expect(resolvePosShortcutAction({ ...base, key: "/", shiftKey: true })).toBe(
      "TOGGLE_SHORTCUT_HELP",
    );
    expect(resolvePosShortcutAction({ ...base, key: "Escape" })).toBe("CLOSE_MODAL");

    // Typing target blocks ?
    expect(resolvePosShortcutAction({ ...base, key: "?", isTypingTarget: true })).toBeNull();
    expect(isTypingTargetElement({ tagName: "input" } as unknown as EventTarget)).toBe(true);
    expect(isTypingTargetElement({ tagName: "TEXTAREA" } as unknown as EventTarget)).toBe(true);
    expect(isTypingTargetElement({ tagName: "SELECT" } as unknown as EventTarget)).toBe(true);
    expect(isTypingTargetElement({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget)).toBe(true);
    expect(isTypingTargetElement({ tagName: "BUTTON" } as unknown as EventTarget)).toBe(false);

    // Blocking modal blocks F1/F2/F3/F4/F9/F10, allows Escape and F7
    expect(resolvePosShortcutAction({ ...base, hasBlockingModal: true, key: "F10" })).toBeNull();
    expect(resolvePosShortcutAction({ ...base, hasBlockingModal: true, key: "F9" })).toBeNull();
    expect(resolvePosShortcutAction({ ...base, hasBlockingModal: true, key: "F2" })).toBeNull();
    expect(resolvePosShortcutAction({ ...base, hasBlockingModal: true, key: "Escape" })).toBe(
      "CLOSE_MODAL",
    );
  });

  it("normalizes and deduplicates both qr:service_request and pos:service_request alerts", () => {
    const qrAlert = normalizeIncomingServiceRequest(
      {
        tableId: "t1",
        tableName: "Bàn 01",
        type: "CALL_WAITER",
        note: "Xin thêm đá",
        createdAt: "2026-06-15T10:00:00.000Z",
      },
      "QR",
    );
    expect(qrAlert).not.toBeNull();
    expect(qrAlert?.source).toBe("QR");

    const waiterAlert = normalizeIncomingServiceRequest(
      {
        id: "aud-100",
        tableId: "t2",
        tableName: "Bàn 02",
        orderId: "ord-2",
        type: "REQUEST_BILL_VIETQR",
        requestedByName: "Lan Phục Vụ",
        source: "WAITER",
        createdAt: "2026-06-15T10:01:00.000Z",
      },
      "WAITER",
    );
    expect(waiterAlert).toMatchObject({
      id: "aud-100",
      tableId: "t2",
      orderId: "ord-2",
      source: "WAITER",
      requestedByName: "Lan Phục Vụ",
    });

    let list = upsertServiceRequestAlerts([], qrAlert!);
    list = upsertServiceRequestAlerts(list, waiterAlert!);
    // Re-emitting same QR alert deduplicates instead of duplicating
    list = upsertServiceRequestAlerts(list, qrAlert!);
    expect(list).toHaveLength(2);
    expect(list[0]?.id).toBe(qrAlert!.id);
  });
});
