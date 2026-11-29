import { z } from "zod";
import { prisma } from "@/lib/db";
import { getSessionCookie } from "@/lib/auth/cookies";
import { canLoginAdminChannel } from "@/lib/auth/policy";
import { checkDualKeyRateLimit, getClientIp } from "@/lib/auth/rate-limit";
import { AuthError, requireAuth } from "@/lib/auth/session";
import {
  decryptTotpSecret,
  generateBackupCodes,
  hashBackupCodes,
  verifyTotp,
} from "@/lib/auth/totp";
import { logAudit } from "@/lib/enterprise/audit";
import { parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const BodySchema = z.object({
  code: z.string().trim().min(6).max(12),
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
      route: "auth:2fa:enable",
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
        twoFactorEnabled: true,
        twoFactorSecretEnc: true,
      },
    });
    if (!user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (user.twoFactorEnabled) {
      return Response.json(
        {
          error: "2FA đã được kích hoạt.",
          code: "TWO_FACTOR_ALREADY_ENABLED",
        },
        { status: 409 },
      );
    }

    if (!user.twoFactorSecretEnc) {
      return Response.json(
        { error: "Chưa khởi tạo thiết lập 2FA", code: "TWO_FACTOR_NOT_INITIALIZED" },
        { status: 400 },
      );
    }

    const secret = decryptTotpSecret(user.twoFactorSecretEnc, user.id);
    if (!verifyTotp(secret, parsed.data.code)) {
      return Response.json(
        { error: "Mã OTP không hợp lệ hoặc đã hết hạn", code: "INVALID_2FA_CODE" },
        { status: 401 },
      );
    }

    const backupCodes = generateBackupCodes(8);
    const hashedBackupCodes = hashBackupCodes(backupCodes);

    await prisma.user.update({
      where: { id: user.id },
      data: {
        twoFactorEnabled: true,
        twoFactorBackupCodesHash: hashedBackupCodes,
      },
    });

    await logAudit(
      "AUTH_2FA_ENABLED",
      "User",
      user.id,
      { branchId: user.branchId ?? undefined, userId: user.id, ipAddress: ip },
      { twoFactorEnabled: false },
      { twoFactorEnabled: true, backupCodesCount: backupCodes.length },
    );

    return Response.json({ ok: true, backupCodes });
  } catch (error) {
    if (error instanceof AuthError) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("[auth.2fa.enable] Unexpected error:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
