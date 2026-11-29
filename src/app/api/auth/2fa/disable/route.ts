import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getSessionCookie } from "@/lib/auth/cookies";
import { verifyPassword } from "@/lib/auth/password";
import { canLoginAdminChannel } from "@/lib/auth/policy";
import { checkDualKeyRateLimit, getClientIp } from "@/lib/auth/rate-limit";
import { AuthError, requireAuth } from "@/lib/auth/session";
import { consumeBackupCode, decryptTotpSecret, verifyTotp } from "@/lib/auth/totp";
import { logAudit } from "@/lib/enterprise/audit";
import { parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const BodySchema = z.object({
  password: z.string().min(6).max(128),
  code: z.string().trim().min(6).max(20),
});

function verifySameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const reqUrl = new URL(request.url);
    const originUrl = new URL(origin);
    const expectedHost = request.headers.get("host") || reqUrl.host;
    return originUrl.host === expectedHost;
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  if (!verifySameOrigin(request)) {
    return Response.json({ error: "Cross-origin request forbidden" }, { status: 403 });
  }

  const token = await getSessionCookie();
  if (!token) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const ip = getClientIp(request);

  try {
    const auth = await requireAuth(token);
    if (auth.channel !== "ADMIN" || !canLoginAdminChannel(auth.role)) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }

    const rate = await checkDualKeyRateLimit({
      route: "auth:2fa:disable",
      ip,
      identifier: auth.userId,
      maxIp: 20,
      maxIdentifier: 10,
      windowMs: 15 * 60 * 1000,
    });
    if (!rate.allowed) {
      return Response.json(
        { error: "Too many 2FA attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
      );
    }

    const parsed = await parseJsonBody(request, BodySchema);
    if (!parsed.ok) return parsed.response;

    const user = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: {
        id: true,
        branchId: true,
        passwordHash: true,
        twoFactorEnabled: true,
        twoFactorSecretEnc: true,
        twoFactorBackupCodesHash: true,
      },
    });
    if (!user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!user.twoFactorEnabled || !user.twoFactorSecretEnc) {
      return Response.json(
        { error: "2FA chưa được kích hoạt trên tài khoản này.", code: "TWO_FACTOR_NOT_ENABLED" },
        { status: 400 },
      );
    }

    if (!user.passwordHash || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
      return Response.json(
        { error: "Mật khẩu hiện tại không chính xác.", code: "INVALID_PASSWORD" },
        { status: 401 },
      );
    }

    const secret = decryptTotpSecret(user.twoFactorSecretEnc, user.id);
    const totpOk = verifyTotp(secret, parsed.data.code);
    const backupResult = totpOk
      ? { matched: false }
      : consumeBackupCode(parsed.data.code, user.twoFactorBackupCodesHash);

    if (!totpOk && !backupResult.matched) {
      return Response.json(
        { error: "Mã xác thực 2FA không chính xác.", code: "INVALID_2FA_CODE" },
        { status: 401 },
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          twoFactorEnabled: false,
          twoFactorSecretEnc: null,
          twoFactorBackupCodesHash: Prisma.JsonNull,
        },
      });
      await tx.session.deleteMany({
        where: {
          userId: user.id,
          jti: { not: auth.jti },
        },
      });
    });

    await logAudit(
      "AUTH_2FA_DISABLED",
      "User",
      user.id,
      { branchId: user.branchId ?? undefined, userId: user.id, ipAddress: ip },
      { twoFactorEnabled: true },
      { twoFactorEnabled: false },
    );

    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof AuthError) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("[auth.2fa.disable] Unexpected error:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
