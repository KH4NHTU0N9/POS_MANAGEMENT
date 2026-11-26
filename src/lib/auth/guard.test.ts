import { beforeEach, describe, expect, it, vi } from "vitest";
import { Role } from "@prisma/client";
import { requirePermission } from "@/lib/auth/guard";
import { AuthError, type AuthContext } from "@/lib/auth/session";

const mocks = vi.hoisted(() => {
  return {
    getSessionCookie: vi.fn<() => Promise<string | null>>(),
    requireAuth: vi.fn<(token: string) => Promise<AuthContext>>(),
    can: vi.fn<(role: Role, permission: string) => boolean>(),
  };
});

vi.mock("@/lib/auth/cookies", () => ({
  getSessionCookie: mocks.getSessionCookie,
}));

vi.mock("@/lib/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/session")>();
  return {
    AuthError: actual.AuthError,
    requireAuth: mocks.requireAuth,
  };
});

vi.mock("@/lib/auth/rbac", () => ({
  can: mocks.can,
}));

describe("auth guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when cookie is missing", async () => {
    mocks.getSessionCookie.mockResolvedValueOnce(null);

    const result = await requirePermission("table.read");

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
    }
  });

  it("returns 401 when session throws AuthError (revoked, disabled, or archived branch)", async () => {
    for (const reason of ["Session revoked", "Account disabled", "Branch archived"]) {
      mocks.getSessionCookie.mockResolvedValueOnce("bad-token");
      mocks.requireAuth.mockRejectedValueOnce(new AuthError(reason));

      const result = await requirePermission("table.read");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(401);
      }
    }
  });

  it("returns 500 when unexpected non-AuthError occurs (e.g. DB error)", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getSessionCookie.mockResolvedValueOnce("valid-token");
    mocks.requireAuth.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const result = await requirePermission("table.read");

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(500);
    }
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("returns 403 when channel does not match required channel", async () => {
    mocks.getSessionCookie.mockResolvedValueOnce("token");
    mocks.requireAuth.mockResolvedValueOnce({
      userId: "u1",
      name: "Admin",
      role: Role.ADMIN,
      branchId: "b1",
      channel: "POS",
      jti: "jti-1",
    });

    const result = await requirePermission("admin.read", { channel: "ADMIN" });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(403);
    }
    expect(mocks.can).not.toHaveBeenCalled();
  });

  it("returns 403 when permission is denied", async () => {
    mocks.getSessionCookie.mockResolvedValueOnce("token");
    mocks.requireAuth.mockResolvedValueOnce({
      userId: "u1",
      name: "Phục vụ Lan",
      role: Role.WAITER,
      branchId: "b1",
      channel: "POS",
      jti: "jti-2",
    });
    mocks.can.mockReturnValueOnce(false);

    const result = await requirePermission("order.checkout");

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(403);
    }
  });

  it("returns auth context including name when channel and permission are granted", async () => {
    mocks.getSessionCookie.mockResolvedValueOnce("token");
    mocks.requireAuth.mockResolvedValueOnce({
      userId: "u1",
      name: "Quản lý Chi nhánh",
      role: Role.MANAGER,
      branchId: "b1",
      channel: "ADMIN",
      jti: "jti-3",
    });
    mocks.can.mockReturnValueOnce(true);

    const result = await requirePermission("override.approve", { channel: "ADMIN" });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.auth.userId).toBe("u1");
      expect(result.auth.name).toBe("Quản lý Chi nhánh");
      expect(result.auth.role).toBe(Role.MANAGER);
      expect(result.auth.branchId).toBe("b1");
      expect(result.auth.channel).toBe("ADMIN");
      expect(result.auth.jti).toBe("jti-3");
    }
  });
});
