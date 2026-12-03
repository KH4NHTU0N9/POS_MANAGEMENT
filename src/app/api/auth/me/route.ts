import { z } from "zod";
import { prisma } from "@/lib/db";
import { getSessionCookie } from "@/lib/auth/cookies";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { requireAuth } from "@/lib/auth/session";
import { listPermissionsAsync } from "@/lib/auth/rbac";
import { parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

export async function GET() {
  const token = await getSessionCookie();
  if (!token) return Response.json({ user: null }, { status: 200 });

  try {
    const auth = await requireAuth(token);
    const [user, sessions] = await Promise.all([
      prisma.user.findUnique({
        where: { id: auth.userId },
        select: { id: true, name: true, email: true, phone: true, twoFactorEnabled: true },
      }),
      prisma.session.findMany({
        where: { userId: auth.userId, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: "desc" },
        take: 15,
        select: { id: true, jti: true, channel: true, createdAt: true, expiresAt: true },
      }),
    ]);
    if (!user) return Response.json({ user: null }, { status: 200 });

    const permissions = await listPermissionsAsync(auth.role);

    return Response.json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        branchId: auth.branchId,
        channel: auth.channel,
        role: auth.role,
        twoFactorEnabled: user.twoFactorEnabled,
        permissions,
      },
      sessions: sessions.map((s) => ({
        id: s.id,
        channel: s.channel,
        isCurrent: s.jti === auth.jti,
        createdAt: s.createdAt.toISOString(),
        expiresAt: s.expiresAt.toISOString(),
      })),
    });
  } catch {
    return Response.json({ user: null }, { status: 200 });
  }
}

const AccountPatchSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update_profile"),
    name: z.string().trim().min(1, "Tên hiển thị không được trống").max(120),
    email: z
      .string()
      .trim()
      .email("Email không hợp lệ")
      .max(160)
      .nullable()
      .optional(),
  }),
  z.object({
    action: z.literal("change_password"),
    currentPassword: z.string().min(1, "Vui lòng nhập mật khẩu hiện tại"),
    newPassword: z.string().min(8, "Mật khẩu mới tối thiểu 8 ký tự").max(128),
  }),
  z.object({
    action: z.literal("revoke_session"),
    sessionId: z.string().uuid("Mã phiên không hợp lệ"),
  }),
]);

export async function PATCH(request: Request) {
  const token = await getSessionCookie();
  if (!token) {
    return Response.json({ error: "Chưa đăng nhập" }, { status: 401 });
  }

  let auth: Awaited<ReturnType<typeof requireAuth>>;
  try {
    auth = await requireAuth(token);
  } catch {
    return Response.json({ error: "Phiên đăng nhập không hợp lệ" }, { status: 401 });
  }

  const parsed = await parseJsonBody(request, AccountPatchSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  try {
    if (body.action === "update_profile") {
      const updated = await prisma.user.update({
        where: { id: auth.userId },
        data: {
          name: body.name,
          ...(body.email !== undefined ? { email: body.email || null } : {}),
        },
        select: { id: true, name: true, email: true, phone: true },
      });
      return Response.json({ user: updated });
    }

    if (body.action === "change_password") {
      const dbUser = await prisma.user.findUnique({
        where: { id: auth.userId },
        select: { id: true, passwordHash: true },
      });
      if (!dbUser || !dbUser.passwordHash) {
        return Response.json(
          { error: "Tài khoản này đăng nhập bằng PIN POS và chưa đặt mật khẩu quản trị" },
          { status: 400 },
        );
      }
      const match = await verifyPassword(body.currentPassword, dbUser.passwordHash);
      if (!match) {
        return Response.json({ error: "Mật khẩu hiện tại không đúng" }, { status: 400 });
      }
      const nextHash = await hashPassword(body.newPassword);
      await prisma.user.update({
        where: { id: dbUser.id },
        data: { passwordHash: nextHash },
      });
      return Response.json({ ok: true });
    }

    if (body.action === "revoke_session") {
      await prisma.session.deleteMany({
        where: {
          id: body.sessionId,
          userId: auth.userId,
          jti: { not: auth.jti },
        },
      });
      return Response.json({ ok: true });
    }

    return Response.json({ error: "Hành động không hợp lệ" }, { status: 400 });
  } catch {
    return Response.json({ error: "Không thể cập nhật thông tin tài khoản" }, { status: 500 });
  }
}
