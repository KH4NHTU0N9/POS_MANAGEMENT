import { ItemStatus, PayStatus, PrinterMode, PrinterStation, Role } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const BRANCH_ID = "22222222-2222-4222-8222-222222222222";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  printerFindMany: vi.fn(),
  orderFindUnique: vi.fn(),
  auditLogCreate: vi.fn(),
}));

vi.mock("@/lib/auth/guard", () => ({
  requirePermission: mocks.requirePermission,
}));

vi.mock("@/lib/auth/rate-limit", () => ({
  getClientIp: () => "127.0.0.1",
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    printerConfig: { findMany: mocks.printerFindMany },
    order: { findUnique: mocks.orderFindUnique },
    auditLog: { create: mocks.auditLogCreate },
  },
}));

vi.mock("@/app/api/orders/_serialize", () => ({
  ORDER_FULL_INCLUDE: {},
}));

import { GET } from "@/app/api/pos/printers/route";
import { POST } from "@/app/api/pos/printers/dispatch/route";

describe("/api/pos/printers & /api/pos/printers/dispatch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue({
      ok: true,
      auth: { userId: "cashier-1", role: Role.CASHIER, branchId: BRANCH_ID },
    });
    mocks.auditLogCreate.mockResolvedValue({ id: "aud-p-1" });
  });

  it("allows CASHIER and WAITER (order.read) to fetch active branch printers and blocks cross-branch", async () => {
    mocks.printerFindMany.mockResolvedValueOnce([
      { id: "p-cashier", station: PrinterStation.CASHIER, mode: PrinterMode.BROWSER, isActive: true },
    ]);

    const res = await GET(new Request("http://localhost/api/pos/printers"));
    expect(res.status).toBe(200);
    expect((await res.json()).printers).toHaveLength(1);

    const crossBranch = await GET(
      new Request("http://localhost/api/pos/printers?branchId=99999999-9999-4999-8999-999999999999"),
    );
    expect(crossBranch.status).toBe(403);
  });

  it("splits KITCHEN_DOCKET across HOT / COLD / BAR printers and logs AuditLog", async () => {
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      branchId: BRANCH_ID,
      totalAmount: 195000,
      paymentStatus: PayStatus.UNPAID,
      pricing: null,
      createdAt: new Date("2026-06-15T10:00:00.000Z"),
      branch: { id: BRANCH_ID, name: "CN 1" },
      table: { id: "t1", name: "Bàn 01" },
      customer: null,
      items: [
        {
          id: "i1",
          quantity: 1,
          unitPrice: 70000,
          status: ItemStatus.PENDING,
          note: null,
          course: 1,
          holdState: "NONE",
          seatLabel: null,
          itemModifiers: [],
          variant: { name: null, product: { name: "Phở Bò", kitchenStation: "HOT" } },
        },
        {
          id: "i2",
          quantity: 1,
          unitPrice: 80000,
          status: ItemStatus.PENDING,
          note: null,
          course: 1,
          holdState: "NONE",
          seatLabel: null,
          itemModifiers: [],
          variant: { name: null, product: { name: "Gỏi Cuốn", kitchenStation: "COLD" } },
        },
        {
          id: "i3",
          quantity: 1,
          unitPrice: 45000,
          status: ItemStatus.PENDING,
          note: null,
          course: 1,
          holdState: "NONE",
          seatLabel: null,
          itemModifiers: [],
          variant: { name: null, product: { name: "Trà Đào", kitchenStation: "BAR" } },
        },
      ],
    });

    mocks.printerFindMany.mockResolvedValueOnce([
      {
        id: "p-hot",
        name: "Bếp Nóng Relay",
        station: PrinterStation.HOT,
        mode: PrinterMode.ESCPOS_BRIDGE,
        bridgeUrl: "sandbox://hot",
        ipAddress: "192.168.1.51",
        port: 9100,
        paperWidth: 80,
        copies: 1,
        isActive: true,
      },
      {
        id: "p-bar",
        name: "Quầy Bar Relay",
        station: PrinterStation.BAR,
        mode: PrinterMode.ESCPOS_BRIDGE,
        bridgeUrl: "sandbox://bar",
        ipAddress: "192.168.1.52",
        port: 9100,
        paperWidth: 58,
        copies: 1,
        isActive: true,
      },
    ]);

    const res = await POST(
      new Request("http://localhost/api/pos/printers/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: ORDER_ID,
          mode: "KITCHEN_DOCKET",
          stationFilter: "ALL",
        }),
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.results).toHaveLength(3);
    expect(json.results.map((r: { station: string }) => r.station)).toEqual(["HOT", "COLD", "BAR"]);
    expect(json.results[0].previewText).toContain("Phở Bò");
    expect(json.results[1].previewText).toContain("Gỏi Cuốn");
    expect(json.results[2].previewText).toContain("Trà Đào");
    expect(mocks.auditLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "print.bridge_dispatch",
          entityId: ORDER_ID,
        }),
      }),
    );
  });

  it("denies dispatch for cross-branch orders with 403", async () => {
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      branchId: "99999999-9999-4999-8999-999999999999",
      items: [],
    });

    const res = await POST(
      new Request("http://localhost/api/pos/printers/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: ORDER_ID,
          mode: "BILL",
        }),
      }),
    );
    expect(res.status).toBe(403);
  });
});
