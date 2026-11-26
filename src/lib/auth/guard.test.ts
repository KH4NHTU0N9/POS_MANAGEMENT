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

