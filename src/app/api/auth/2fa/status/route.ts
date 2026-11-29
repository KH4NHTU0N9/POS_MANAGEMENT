import { prisma } from "@/lib/db";
import { getSessionCookie } from "@/lib/auth/cookies";
import { canLoginAdminChannel } from "@/lib/auth/policy";
import { AuthError, requireAuth } from "@/lib/auth/session";

export const runtime = "nodejs";

export async function GET() {
  const token = await getSessionCookie();
  if (!token) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const auth = await requireAuth(token);
    if (auth.channel !== "ADMIN" || !canLoginAdminChannel(auth.role)) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }

    const user = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: {
        twoFactorEnabled: true,
        twoFactorBackupCodesHash: true,
      },
    });
    if (!user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const backupCodesRemaining = Array.isArray(user.twoFactorBackupCodesHash)
      ? user.twoFactorBackupCodesHash.length
      : 0;

    return Response.json({
      enabled: user.twoFactorEnabled,
      backupCodesRemaining,
    });
  } catch (error) {
    if (error instanceof AuthError) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("[auth.2fa.status] Unexpected error:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
