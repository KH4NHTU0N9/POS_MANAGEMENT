import { cache } from "react";
import { redirect } from "next/navigation";
import type { Role } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSessionCookie } from "@/lib/auth/cookies";
import type { SessionChannel } from "@/lib/auth/jwt";
import { sanitizeNextPath } from "@/lib/auth/policy";
import { listPermissionsAsync, type Permission } from "@/lib/auth/rbac";
import { AuthError, requireAuth } from "@/lib/auth/session";

if (typeof window !== "undefined") {
  throw new Error("Server-only module");
}

export type VerifiedServerSession = {
  userId: string;
  name: string;
  email: string | null;
  phone: string;
  role: Role;
  branchId: string | null;
  channel: SessionChannel;
  jti: string;
  twoFactorEnabled: boolean;
  permissions: Permission[];
};

export type RequireServerSessionOptions = {
  channel?: SessionChannel;
  roles?: Role[];
  redirectTo?: string;
};

/**
 * Centralized Data Access Layer (DAL) session verifier.
 * Memoized per React server render pass via React `cache()`.
 * Performs full cryptographic + database Session/User active verification.
 */
export const verifySession = cache(
  async (): Promise<VerifiedServerSession | null> => {
    const token = await getSessionCookie();
    if (!token) {
      return null;
    }

    try {
      const auth = await requireAuth(token);
      const user = await prisma.user.findUnique({
        where: { id: auth.userId },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          isActive: true,
          twoFactorEnabled: true,
        },
      });

      if (!user || !user.isActive) {
        return null;
      }

      const permissions = await listPermissionsAsync(auth.role);

      return {
        userId: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: auth.role,
        branchId: auth.branchId,
        channel: auth.channel,
        jti: auth.jti,
        twoFactorEnabled: user.twoFactorEnabled,
        permissions,
      };
    } catch (error) {
      if (error instanceof AuthError) {
        return null;
      }
      throw error;
    }
  },
);

/**
 * Enforces an authenticated & authorized server session inside Server Components / Layouts.
 * Redirects via `next/navigation` `redirect()` when unauthenticated or unauthorized.
 */
export async function requireServerSession(
  options?: RequireServerSessionOptions,
): Promise<VerifiedServerSession> {
  const defaultRedirect = options?.channel === "POS" ? "/pos" : "/auth/admin";
  const redirectTarget = sanitizeNextPath(options?.redirectTo, defaultRedirect);

  const session = await verifySession();
  if (!session) {
    redirect(redirectTarget);
  }

  if (options?.channel && session.channel !== options.channel) {
    redirect(redirectTarget);
  }

  if (options?.roles && options.roles.length > 0 && !options.roles.includes(session.role)) {
    redirect(redirectTarget);
  }

  return session;
}
