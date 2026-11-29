import { getSessionCookie } from "@/lib/auth/cookies";
import type { SessionChannel } from "@/lib/auth/jwt";
import * as rbac from "@/lib/auth/rbac";
import type { Permission } from "@/lib/auth/rbac";
import { AuthError, requireAuth, type AuthContext } from "@/lib/auth/session";

export type RequirePermissionOptions = {
  channel?: SessionChannel;
};

export type PermissionGuardResult =
  | { ok: true; auth: AuthContext }
  | { ok: false; response: Response };

export async function requirePermission(
  permission: Permission,
  options?: RequirePermissionOptions,
): Promise<PermissionGuardResult> {
  const token = await getSessionCookie();
  if (!token) {
    return { ok: false, response: Response.json({ error: "Unauthorized" }, { status: 401 }) };
  }

  try {
    const auth = await requireAuth(token);
    if (options?.channel && auth.channel !== options.channel) {
      return { ok: false, response: Response.json({ error: "Forbidden" }, { status: 403 }) };
    }
    let canAsyncFn: typeof rbac.canAsync | undefined;
    try {
      canAsyncFn = rbac.canAsync;
    } catch {
      canAsyncFn = undefined;
    }
    const allowed =
      typeof canAsyncFn === "function"
        ? await canAsyncFn(auth.role, permission)
        : rbac.can(auth.role, permission);
    if (!allowed) {
      return { ok: false, response: Response.json({ error: "Forbidden" }, { status: 403 }) };
    }
    return { ok: true, auth };
  } catch (error) {
    if (error instanceof AuthError) {
      return { ok: false, response: Response.json({ error: "Unauthorized" }, { status: 401 }) };
    }
    console.error("[auth.guard] Unexpected error verifying session:", error);
    return { ok: false, response: Response.json({ error: "Internal server error" }, { status: 500 }) };
  }
}
