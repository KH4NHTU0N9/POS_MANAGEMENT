import { beforeEach, describe, expect, it, vi } from "vitest";
import { Role } from "@prisma/client";
import {
  DEFAULT_ROLE_PERMISSIONS,
  LOCKED_ADMIN_PERMISSIONS,
  can,
  canAsync,
  invalidateRbacCache,
  listPermissions,
  listPermissionsAsync,
  resolveRolePermissionsMatrix,
} from "@/lib/auth/rbac";

const mocks = vi.hoisted(() => ({
  permissionCount: vi.fn<() => Promise<number>>(),
  userRoleFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    permission: {
      count: mocks.permissionCount,
    },
    userRole: {
      findMany: mocks.userRoleFindMany,
    },
  },
}));

describe("Dynamic RBAC Matrix (rbac.ts)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateRbacCache();
  });

  it("preserves synchronous default permissions via can() and listPermissions()", () => {
    expect(can(Role.CHEF, "order.read")).toBe(true);
    expect(can(Role.CHEF, "kds.write")).toBe(true);
    expect(can(Role.CHEF, "menu.86")).toBe(true);
    expect(can(Role.CHEF, "report.read")).toBe(false);
    expect(listPermissions(Role.CHEF)).toEqual(["order.read", "kds.write", "menu.86"]);
    expect(listPermissions(Role.ADMIN)).toEqual([...DEFAULT_ROLE_PERMISSIONS.ADMIN]);
  });

  it("falls back to defaults when Permission table is empty (count === 0) or DB throws", async () => {
    mocks.permissionCount.mockResolvedValueOnce(0);
    const matrix = await resolveRolePermissionsMatrix();
    expect(matrix.CASHIER.has("order.checkout")).toBe(true);
    expect(matrix.CASHIER.has("report.read")).toBe(false);
    expect(mocks.userRoleFindMany).not.toHaveBeenCalled();

    invalidateRbacCache();
    mocks.permissionCount.mockRejectedValueOnce(new Error("DB offline"));
    expect(await canAsync(Role.MANAGER, "report.read")).toBe(true);
    expect(await canAsync(Role.CHEF, "order.checkout")).toBe(false);
  });

  it("applies custom DB RolePermission overrides, honors intentional empty role, and locks ADMIN core permissions", async () => {
    mocks.permissionCount.mockResolvedValueOnce(32);
    mocks.userRoleFindMany.mockResolvedValueOnce([
      {
        name: "ADMIN",
        permissions: [{ permission: { code: "order.read" } }], // missing locked admin perms in DB
      },
      {
        name: "CASHIER",
        permissions: [
          { permission: { code: "order.checkout" } },
          { permission: { code: "report.read" } }, // custom grant
        ],
      },
      {
        name: "CHEF",
        permissions: [], // intentionally stripped all permissions
      },
    ]);

    expect(await canAsync(Role.CASHIER, "report.read")).toBe(true);
    expect(await canAsync(Role.CASHIER, "order.checkout")).toBe(true);
    expect(await listPermissionsAsync(Role.CHEF)).toEqual([]);

    for (const locked of LOCKED_ADMIN_PERMISSIONS) {
      expect(await canAsync(Role.ADMIN, locked)).toBe(true);
    }
  });

  it("caches matrix within TTL and refreshes immediately on invalidateRbacCache()", async () => {
    mocks.permissionCount.mockResolvedValue(32);
    mocks.userRoleFindMany.mockResolvedValueOnce([
      {
        name: "WAITER",
        permissions: [{ permission: { code: "order.read" } }],
      },
    ]);

    expect(await canAsync(Role.WAITER, "discount.override")).toBe(false);
    // Second call uses cache (no extra DB query)
    expect(await canAsync(Role.WAITER, "order.read")).toBe(true);
    expect(mocks.permissionCount).toHaveBeenCalledTimes(1);

    // After invalidation, fetches fresh DB matrix
    invalidateRbacCache();
    mocks.userRoleFindMany.mockResolvedValueOnce([
      {
        name: "WAITER",
        permissions: [
          { permission: { code: "order.read" } },
          { permission: { code: "discount.override" } },
        ],
      },
    ]);

    expect(await canAsync(Role.WAITER, "discount.override")).toBe(true);
    expect(mocks.permissionCount).toHaveBeenCalledTimes(2);
  });

  it("prevents stale in-flight resolution from poisoning refreshed cache after invalidateRbacCache()", async () => {
    let resolveStaleRoles!: (rows: unknown) => void;
    let markStaleStarted!: () => void;
    const staleStarted = new Promise<void>((resolve) => {
      markStaleStarted = resolve;
    });
    const staleRolesPromise = new Promise((resolve) => {
      resolveStaleRoles = resolve;
    });

    mocks.permissionCount.mockResolvedValue(32);
    // Request A starts first and blocks on stale DB v1 query (CASHIER lacks report.read)
    mocks.userRoleFindMany.mockImplementationOnce(() => {
      markStaleStarted();
      return staleRolesPromise;
    });
    const reqA = resolveRolePermissionsMatrix();
    await staleStarted;

    // PATCH /api/admin/roles commits v2 (CASHIER granted report.read) and invalidates cache
    invalidateRbacCache();
    mocks.userRoleFindMany.mockResolvedValueOnce([
      {
        name: "CASHIER",
        permissions: [
          { permission: { code: "order.checkout" } },
          { permission: { code: "report.read" } },
        ],
      },
    ]);

    // Request B resolves and populates v2 cache
    const matrixB = await resolveRolePermissionsMatrix();
    expect(matrixB.CASHIER.has("report.read")).toBe(true);

    // Now stale Request A resolves with v1 rows (CASHIER lacks report.read)
    resolveStaleRoles([
      {
        name: "CASHIER",
        permissions: [{ permission: { code: "order.checkout" } }],
      },
    ]);
    const matrixA = await reqA;
    expect(matrixA.CASHIER.has("report.read")).toBe(false);

    // Cache MUST still retain v2 matrix (not poisoned by stale Request A)
    expect(await canAsync(Role.CASHIER, "report.read")).toBe(true);
  });
});
