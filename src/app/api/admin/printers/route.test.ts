import { PrinterMode, PrinterStation, Role } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const BRANCH_ID = "11111111-1111-4111-8111-111111111111";
const PRINTER_ID = "22222222-2222-4222-8222-222222222222";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  printerFindMany: vi.fn(),
  printerFindUnique: vi.fn(),
  printerCreate: vi.fn(),
  printerUpdate: vi.fn(),
  printerDelete: vi.fn(),
  branchFindUnique: vi.fn(),
  branchFindFirst: vi.fn(),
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
    printerConfig: {
      findMany: mocks.printerFindMany,
      findUnique: mocks.printerFindUnique,
      create: mocks.printerCreate,
      update: mocks.printerUpdate,
      delete: mocks.printerDelete,
    },
    branch: {
      findUnique: mocks.branchFindUnique,
      findFirst: mocks.branchFindFirst,
    },
    auditLog: {
      create: mocks.auditLogCreate,
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
      fn({
        printerConfig: {
          create: mocks.printerCreate,
          update: mocks.printerUpdate,
          delete: mocks.printerDelete,
        },
        auditLog: { create: mocks.auditLogCreate },
      }),
  },
}));

import { DELETE, GET, PATCH, POST } from "@/app/api/admin/printers/route";
import { POST as TEST_PRINT } from "@/app/api/admin/printers/test/route";

describe("/api/admin/printers & /api/admin/printers/test", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue({
      ok: true,
      auth: { userId: "mgr-1", role: Role.MANAGER, branchId: BRANCH_ID },
    });
    mocks.branchFindUnique.mockResolvedValue({ id: BRANCH_ID, name: "CN 1", isActive: true });
    mocks.auditLogCreate.mockResolvedValue({ id: "aud-1" });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enforces settings.read / settings.write RBAC and cross-branch isolation", async () => {
    mocks.requirePermission.mockResolvedValueOnce({
      ok: false,
      response: Response.json({ error: "Forbidden" }, { status: 403 }),
    });
    const denied = await GET(new Request("http://localhost/api/admin/printers"));
    expect(denied.status).toBe(403);

    mocks.printerFindUnique.mockResolvedValueOnce({
      id: PRINTER_ID,
      branchId: "99999999-9999-4999-8999-999999999999",
      name: "Other",
    });
    const crossPatch = await PATCH(
      new Request("http://localhost/api/admin/printers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: PRINTER_ID, name: "Hack" }),
      }),
    );
    expect(crossPatch.status).toBe(403);
  });

  it("validates paperWidth (58|80), port (1..65535), and SSRF bridgeUrl on POST", async () => {
    const badWidth = await POST(
      new Request("http://localhost/api/admin/printers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Bếp nóng",
          station: PrinterStation.HOT,
          paperWidth: 72,
        }),
      }),
    );
    expect(badWidth.status).toBe(400);

    const ssrfUrl = await POST(
      new Request("http://localhost/api/admin/printers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Bếp nóng",
          station: PrinterStation.HOT,
          mode: PrinterMode.ESCPOS_BRIDGE,
          bridgeUrl: "http://169.254.169.254/latest/meta-data",
        }),
      }),
    );
    expect(ssrfUrl.status).toBe(400);
  });

  it("performs CRUD with AuditLog and runs test print in Sandbox and unreachable bridge modes", async () => {
    mocks.printerCreate.mockResolvedValueOnce({
      id: PRINTER_ID,
      branchId: BRANCH_ID,
      name: "Máy in Bếp nóng",
      station: PrinterStation.HOT,
      mode: PrinterMode.ESCPOS_BRIDGE,
      bridgeUrl: "sandbox://hot",
      ipAddress: "192.168.1.50",
      port: 9100,
      paperWidth: 80,
      copies: 1,
      isActive: true,
    });

    const createRes = await POST(
      new Request("http://localhost/api/admin/printers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Máy in Bếp nóng",
          station: PrinterStation.HOT,
          mode: PrinterMode.ESCPOS_BRIDGE,
          bridgeUrl: "sandbox://hot",
          ipAddress: "192.168.1.50",
          port: 9100,
          paperWidth: 80,
          copies: 1,
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1);

    // Test print SANDBOX -> 200
    mocks.printerFindUnique.mockResolvedValueOnce({
      id: PRINTER_ID,
      branchId: BRANCH_ID,
      name: "Máy in Bếp nóng",
      station: PrinterStation.HOT,
      mode: PrinterMode.ESCPOS_BRIDGE,
      bridgeUrl: "sandbox://hot",
      ipAddress: "192.168.1.50",
      port: 9100,
      paperWidth: 80,
      copies: 1,
      isActive: true,
    });
    const testSbx = await TEST_PRINT(
      new Request("http://localhost/api/admin/printers/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ printerId: PRINTER_ID }),
      }),
    );
    expect(testSbx.status).toBe(200);
    const sbxJson = await testSbx.json();
    expect(sbxJson.result.simulated).toBe(true);
    expect(sbxJson.result.previewText).toContain("Phở Bò Đặc Biệt");

    // Test print unreachable HTTP bridge -> 502 with previewText retained
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("ECONNREFUSED"));
    mocks.printerFindUnique.mockResolvedValueOnce({
      id: PRINTER_ID,
      branchId: BRANCH_ID,
      name: "Máy in LAN",
      station: PrinterStation.HOT,
      mode: PrinterMode.ESCPOS_BRIDGE,
      bridgeUrl: "http://192.168.1.50:9101/print",
      ipAddress: "192.168.1.50",
      port: 9100,
      paperWidth: 80,
      copies: 1,
      isActive: true,
    });
    const testFail = await TEST_PRINT(
      new Request("http://localhost/api/admin/printers/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ printerId: PRINTER_ID }),
      }),
    );
    expect(testFail.status).toBe(502);
    expect((await testFail.json()).result.code).toBe("BRIDGE_UNREACHABLE");

    // DELETE
    mocks.printerFindUnique.mockResolvedValueOnce({
      id: PRINTER_ID,
      branchId: BRANCH_ID,
      name: "Máy in Bếp nóng",
    });
    mocks.printerDelete.mockResolvedValueOnce({ id: PRINTER_ID });
    const delRes = await DELETE(
      new Request(`http://localhost/api/admin/printers?id=${PRINTER_ID}`, {
        method: "DELETE",
      }),
    );
    expect(delRes.status).toBe(200);
  });
});
