import { requirePermission, type RequirePermissionOptions } from "@/lib/auth/guard";
import type { SessionChannel } from "@/lib/auth/jwt";
import type { Permission } from "@/lib/auth/rbac";
import type { Role } from "@prisma/client";

export type PosAuthContext = {
  userId: string;
  role: Role;
  branchId: string;
  channel: SessionChannel;
  jti: string;
};

export async function requirePosPermission(
  permission: Permission,
  options?: RequirePermissionOptions,
): Promise<
  | { ok: true; auth: PosAuthContext }
  | { ok: false; response: Response }
> {
  const guard = await requirePermission(permission, options);
  if (!guard.ok) return guard;
  if (!guard.auth.branchId) {
    return { ok: false, response: Response.json({ error: "Branch not selected" }, { status: 400 }) };
  }

  return {
    ok: true,
    auth: {
      userId: guard.auth.userId,
      role: guard.auth.role,
      branchId: guard.auth.branchId,
      channel: guard.auth.channel,
      jti: guard.auth.jti,
    },
  };
}
