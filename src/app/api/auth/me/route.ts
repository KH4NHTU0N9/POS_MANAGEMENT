import { prisma } from "@/lib/db";
import { getSessionCookie } from "@/lib/auth/cookies";
import { requireAuth } from "@/lib/auth/session";
import { listPermissions } from "@/lib/auth/rbac";

export const runtime = "nodejs";

export async function GET() {
  const token = await getSessionCookie();
  if (!token) return Response.json({ user: null }, { status: 200 });

  try {
    const auth = await requireAuth(token);
    const user = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: { id: true, name: true, email: true, phone: true },
    });
    if (!user) return Response.json({ user: null }, { status: 200 });

    return Response.json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        branchId: auth.branchId,
        channel: auth.channel,
        role: auth.role,
        permissions: listPermissions(auth.role),
      },
    });
  } catch {
    return Response.json({ user: null }, { status: 200 });
  }
}
