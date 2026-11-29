import { beforeEach, describe, expect, it, vi } from "vitest";
import { Role } from "@prisma/client";
import { DEFAULT_ROLE_PERMISSIONS, LOCKED_ADMIN_PERMISSIONS } from "@/lib/auth/rbac-catalog";

const mocks = vi.hoisted(() => {
  const requirePermission = vi.fn();
  const resolveRolePermissionsMatrix = vi.fn();
  const invalidateRbacCache = vi.fn();
  const permissionUpsert = vi.fn();
  const userRoleUpsert = vi.fn();
  const rolePermissionDeleteMany = vi.fn();
  const rolePermissionCreateMany = vi.fn();
  const auditLogCreate = vi.fn();

  const prismaMock = {
    permission: { upsert: permissionUpsert },
    userRole: { upsert: userRoleUpsert },
    rolePermission: {
      deleteMany: rolePermissionDeleteMany,
      createMany: rolePermissionCreateMany,
    },
    auditLog: { create: auditLogCreate },
    $transaction: vi.fn(async (cb: (tx: typeof prismaMock) => Promise<unknown>) => cb(prismaMock)),
  };

  return {
    requirePermission,
    resolveRolePermissionsMatrix,
    invalidateRbacCache,
    prismaMock,
    permissionUpsert,
    userRoleUpsert,
    rolePermissionDeleteMany,
    rolePermissionCreateMany,
    auditLogCreate,
  };
});

vi.mock("@/lib/db", () => ({
  prisma: mocks.prismaMock,
}));

vi.mock("@/lib/auth/guard", () => ({
  requirePermission: mocks.requirePermission,
}));

vi.mock("@/lib/auth/rbac", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/rbac")>();
  return {
    ...actual,
    resolveRolePermissionsMatrix: mocks.resolveRolePermissionsMatrix,
    invalidateRbacCache: mocks.invalidateRbacCache,
  };
});

import { GET, PATCH } from "@/app/api/admin/roles/route";

function defaultMatrixSets() {
  return {
    ADMIN: new Set(DEFAULT_ROLE_PERMISSIONS.ADMIN),
    MANAGER: new Set(DEFAULT_ROLE_PERMISSIONS.MANAGER),
    CASHIER: new Set(DEFAULT_ROLE_PERMISSIONS.CASHIER),
    WAITER: new Set(DEFAULT_ROLE_PERMISSIONS.WAITER),
    CHEF: new Set(DEFAULT_ROLE_PERMISSIONS.CHEF),
  };
}

describe("Admin RBAC Matrix API (/api/admin/roles)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveRolePermissionsMatrix.mockResolvedValue(defaultMatrixSets());
    mocks.permissionUpsert.mockImplementation(async ({ where }: { where: { code: string } }) => ({
      id: `perm-${where.code}`,
      code: where.code,
    }));
    mocks.userRoleUpsert.mockImplementation(async ({ where }: { where: { name: string } }) => ({
      id: `role-${where.name}`,
      name: where.name,
    }));
    mocks.rolePermissionDeleteMany.mockResolvedValue({ count: 0 });
    mocks.rolePermissionCreateMany.mockResolvedValue({ count: 1 });
    mocks.auditLogCreate.mockResolvedValue({ id: "audit-1" });
  });

  it("GET enforces unauthenticated 401, non-ADMIN 403 HQ_ADMIN_ONLY, and returns matrix for ADMIN", async () => {
    mocks.requirePermission.mockResolvedValueOnce({
      ok: false,
      response: Response.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const unauth = await GET();
    expect(unauth.status).toBe(401);

    mocks.requirePermission.mockResolvedValueOnce({
      ok: true,
      auth: {
        userId: "mgr-1",
        role: Role.MANAGER,
        branchId: "b1",
        channel: "ADMIN",
        jti: "j1",
      },
    });
    const mgrRes = await GET();
    expect(mgrRes.status).toBe(403);
    const mgrBody = (await mgrRes.json()) as { code: string };
    expect(mgrBody.code).toBe("HQ_ADMIN_ONLY");

    mocks.requirePermission.mockResolvedValueOnce({
      ok: true,
      auth: {
        userId: "adm-1",
        role: Role.ADMIN,
        branchId: "b1",
        channel: "ADMIN",
        jti: "j2",
      },
    });
    const adminRes = await GET();
    expect(adminRes.status).toBe(200);
    const adminBody = (await adminRes.json()) as {
      roles: string[];
      permissions: unknown[];
      matrix: Record<string, string[]>;
      lockedAdminPermissions: string[];
    };
    expect(adminBody.roles).toEqual(["ADMIN", "MANAGER", "CASHIER", "WAITER", "CHEF"]);
    expect(adminBody.permissions).toHaveLength(32);
    expect(adminBody.lockedAdminPermissions).toEqual([...LOCKED_ADMIN_PERMISSIONS]);
  });

  it("PATCH blocks MANAGER (403), blocks stripping LOCKED_ADMIN_PERMISSIONS (400), updates DB + AuditLog + invalidates cache", async () => {
    mocks.requirePermission.mockResolvedValueOnce({
      ok: true,
      auth: {
        userId: "mgr-1",
        role: Role.MANAGER,
        branchId: "b1",
        channel: "ADMIN",
        jti: "j1",
      },
    });
    const mgrPatch = await PATCH(
      new Request("http://localhost/api/admin/roles", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "CASHIER", permissions: ["order.read"] }),
      }),
    );
    expect(mgrPatch.status).toBe(403);

    // Stripping locked ADMIN permission fails 400
    mocks.requirePermission.mockResolvedValueOnce({
      ok: true,
      auth: {
        userId: "adm-1",
        role: Role.ADMIN,
        branchId: null,
        channel: "ADMIN",
        jti: "j2",
      },
    });
    const lockViolation = await PATCH(
      new Request("http://localhost/api/admin/roles", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: "ADMIN",
          permissions: ["order.read", "admin.read"], // missing admin.write, staff.read, staff.write, settings.*
        }),
      }),
    );
    expect(lockViolation.status).toBe(400);
    const lockBody = (await lockViolation.json()) as { code: string };
    expect(lockBody.code).toBe("ADMIN_CORE_PERMISSION_LOCKED");

    // Valid update for CASHIER writes DB, creates AuditLog, and calls invalidateRbacCache
    mocks.requirePermission.mockResolvedValueOnce({
      ok: true,
      auth: {
        userId: "adm-1",
        role: Role.ADMIN,
        branchId: "b1",
        channel: "ADMIN",
        jti: "j2",
      },
    });
    const validPatch = await PATCH(
      new Request("http://localhost/api/admin/roles", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: "CASHIER",
          permissions: ["order.read", "order.checkout", "report.read"],
        }),
      }),
    );
    expect(validPatch.status).toBe(200);
    expect(mocks.rolePermissionDeleteMany).toHaveBeenCalledWith({
      where: { roleId: "role-CASHIER" },
    });
    expect(mocks.rolePermissionCreateMany).toHaveBeenCalledTimes(1);
    expect(mocks.auditLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "rbac.roles.update",
          entity: "UserRole",
        }),
      }),
    );
    expect(mocks.invalidateRbacCache).toHaveBeenCalledTimes(1);

    // resetToDefault restores all 5 roles
    mocks.requirePermission.mockResolvedValueOnce({
      ok: true,
      auth: {
        userId: "adm-1",
        role: Role.ADMIN,
        branchId: null,
        channel: "ADMIN",
        jti: "j2",
      },
    });
    const resetRes = await PATCH(
      new Request("http://localhost/api/admin/roles", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resetToDefault: true }),
      }),
    );
    expect(resetRes.status).toBe(200);
    expect(mocks.rolePermissionDeleteMany).toHaveBeenCalledTimes(6); // 1 from earlier + 5 from reset
    expect(mocks.invalidateRbacCache).toHaveBeenCalledTimes(2);
  });
});
