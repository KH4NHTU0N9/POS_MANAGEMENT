import { beforeEach, describe, expect, it, vi } from "vitest";
import { Role } from "@prisma/client";

type SqlLike = {
  strings?: readonly string[];
  values?: readonly unknown[];
};

const mocks = vi.hoisted(() => {
  const requirePermission = vi.fn();
  const queryRaw = vi.fn();
  const branchFindUnique = vi.fn();
  const shiftFindMany = vi.fn();
  const attendanceLogFindMany = vi.fn();
  const inventoryBalanceFindMany = vi.fn();
  const stockBatchFindMany = vi.fn();
  const customerFindMany = vi.fn();
  const auditLogFindMany = vi.fn();

  return {
    requirePermission,
    queryRaw,
    branchFindUnique,
    shiftFindMany,
    attendanceLogFindMany,
    inventoryBalanceFindMany,
    stockBatchFindMany,
    customerFindMany,
    auditLogFindMany,
  };
});

vi.mock("@/lib/auth/guard", () => ({
  requirePermission: mocks.requirePermission,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    branch: {
      findUnique: mocks.branchFindUnique,
      findFirst: vi.fn(),
    },
    shift: { findMany: mocks.shiftFindMany },
    attendanceLog: { findMany: mocks.attendanceLogFindMany },
    inventoryBalance: { findMany: mocks.inventoryBalanceFindMany },
    stockBatch: { findMany: mocks.stockBatchFindMany },
    customer: { findMany: mocks.customerFindMany },
    auditLog: { findMany: mocks.auditLogFindMany },
  },
}));

import { GET as statsGET } from "@/app/api/admin/stats/route";

describe("GET /api/admin/stats", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue({
      ok: true,
      auth: {
        userId: "admin-1",
        role: Role.ADMIN,
        branchId: null,
        channel: "ADMIN",
        jti: "jti-1",
      },
    });
    mocks.branchFindUnique.mockResolvedValue({ id: "branch-1", isActive: true });
    mocks.shiftFindMany.mockResolvedValue([]);
    mocks.attendanceLogFindMany.mockResolvedValue([]);
    mocks.stockBatchFindMany.mockResolvedValue([]);
    mocks.customerFindMany.mockResolvedValue([]);
    mocks.auditLogFindMany.mockResolvedValue([]);
  });

  it("emits LOW_STOCK smartAlerts via SQL filtering even when >50 healthy items precede low-stock rows", async () => {
    const inventoryRows = [
      ...Array.from({ length: 60 }, (_, idx) => ({
        branchId: idx % 2 === 0 ? "branch-1" : "branch-2",
        branchName: idx % 2 === 0 ? "Chi nhánh 1" : "Chi nhánh 2",
        materialId: `mat-healthy-${idx}`,
        materialName: `Nguyên liệu đủ ${idx}`,
        materialUnit: "kg",
        quantity: 50,
        minThreshold: 10,
      })),
      {
        branchId: "branch-1",
        branchName: "Chi nhánh 1",
        materialId: "mat-low-1",
        materialName: "Cà phê hạt",
        materialUnit: "kg",
        quantity: 0,
        minThreshold: 5,
      },
      {
        branchId: "branch-2",
        branchName: "Chi nhánh 2",
        materialId: "mat-low-2",
        materialName: "Sữa tươi",
        materialUnit: "lít",
        quantity: 2,
        minThreshold: 10,
      },
    ];

    const capturedLowStockQueries: Array<{ sql: string; values: readonly unknown[] }> = [];

    mocks.queryRaw.mockImplementation(async (query: SqlLike) => {
      const sql = Array.isArray(query?.strings) ? query.strings.join("?") : String(query);
      const values = Array.isArray(query?.values) ? query.values : [];

      if (sql.includes('FROM "InventoryBalance" ib') && sql.includes('LIMIT 5')) {
        capturedLowStockQueries.push({ sql, values });
        const branchFilter = values.find((v): v is string => typeof v === "string");
        return inventoryRows
          .filter(
            (r) =>
              r.minThreshold > 0 &&
              r.quantity <= r.minThreshold &&
              (!branchFilter || r.branchId === branchFilter),
          )
          .sort((a, b) => b.minThreshold - b.quantity - (a.minThreshold - a.quantity) || a.quantity - b.quantity)
          .slice(0, 5)
          .map((r) => ({
            materialId: r.materialId,
            materialName: r.materialName,
            materialUnit: r.materialUnit,
            branchName: r.branchName,
            quantity: r.quantity,
            minThreshold: r.minThreshold,
          }));
      }

      if (sql.includes('FROM "InventoryBalance" ib') && sql.includes('COUNT(*)')) {
        const branchFilter = values.find((v): v is string => typeof v === "string");
        const cnt = inventoryRows.filter(
          (r) =>
            r.minThreshold > 0 &&
            r.quantity <= r.minThreshold &&
            (!branchFilter || r.branchId === branchFilter),
        ).length;
        return [{ cnt }];
      }

      if (sql.includes('AS "orderCount"')) {
        return [
          {
            orderCount: 0,
            paidOrderCount: 0,
            unpaidOrderCount: 0,
            partialOrderCount: 0,
            totalRevenue: 0,
            totalDebt: 0,
            discountTotal: 0,
            taxTotal: 0,
            activeGuests: 0,
          },
        ];
      }
      if (sql.includes('AS "returnsCount"')) return [{ returnsCount: 0, returnsAmount: 0 }];
      if (sql.includes('AS "totalTables"')) return [{ totalTables: 0, occupiedTables: 0 }];
      if (sql.includes('AS "cogs"')) return [{ cogs: 0 }];
      if (sql.includes('AS "totalVariance"')) {
        return [{ totalVariance: 0, varianceShiftCount: 0, closedShiftCount: 0 }];
      }
      if (sql.includes('AS "cnt"')) return [{ cnt: 0 }];
      if (sql.includes('AS "printAnomalies"')) {
        return [
          {
            printAnomalies: 0,
            printAnomalyAmount: 0,
            postSendVoids: 0,
            postSendVoidAmount: 0,
            noSaleDrawer: 0,
          },
        ];
      }
      return [];
    });

    const res = await statsGET(new Request("http://localhost/api/admin/stats?range=today"));
    expect(res.status).toBe(200);
    expect(mocks.inventoryBalanceFindMany).not.toHaveBeenCalled();

    const body = (await res.json()) as {
      stats: {
        lowStockCount: number;
        smartAlerts: Array<{
          id: string;
          type: string;
          severity: string;
          title: string;
          detail: string;
          href: string;
        }>;
      };
    };

    expect(body.stats.lowStockCount).toBe(2);
    const lowStockAlerts = body.stats.smartAlerts.filter((a) => a.type === "LOW_STOCK");
    expect(lowStockAlerts).toHaveLength(2);
    expect(lowStockAlerts[0]).toEqual({
      id: "low-mat-low-2-Chi nhánh 2",
      type: "LOW_STOCK",
      severity: "warning",
      title: "Sắp hết: Sữa tươi",
      detail: "Chi nhánh 2 · Còn 2 / tối thiểu 10 lít",
      href: "/admin/inventory",
    });
    expect(lowStockAlerts[1]).toEqual({
      id: "low-mat-low-1-Chi nhánh 1",
      type: "LOW_STOCK",
      severity: "danger",
      title: "Sắp hết: Cà phê hạt",
      detail: "Chi nhánh 1 · Còn 0 / tối thiểu 5 kg",
      href: "/admin/inventory",
    });

    expect(capturedLowStockQueries).toHaveLength(1);
    expect(capturedLowStockQueries[0]?.sql).toContain('ib."minThreshold" > 0');
    expect(capturedLowStockQueries[0]?.sql).toContain('ib."quantity" <= ib."minThreshold"');

    // Scoped single-branch request filters by branchId in SQL
    const branchRes = await statsGET(
      new Request("http://localhost/api/admin/stats?range=today&branchId=branch-1"),
    );
    expect(branchRes.status).toBe(200);
    const branchBody = (await branchRes.json()) as typeof body;
    expect(branchBody.stats.lowStockCount).toBe(1);
    expect(branchBody.stats.smartAlerts.filter((a) => a.type === "LOW_STOCK")).toEqual([
      {
        id: "low-mat-low-1-Chi nhánh 1",
        type: "LOW_STOCK",
        severity: "danger",
        title: "Sắp hết: Cà phê hạt",
        detail: "Chi nhánh 1 · Còn 0 / tối thiểu 5 kg",
        href: "/admin/inventory",
      },
    ]);
  });
});
