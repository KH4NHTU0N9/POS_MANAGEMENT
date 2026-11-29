import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSessionCookie } from "@/lib/auth/cookies";
import { canLoginAdminChannel } from "@/lib/auth/policy";
import { checkDualKeyRateLimit, getClientIp } from "@/lib/auth/rate-limit";
import { AuthError, requireAuth } from "@/lib/auth/session";
import {
  buildOtpAuthUri,
  encryptTotpSecret,
  generateTotpQrDataUrl,
  generateTotpSecret,
} from "@/lib/auth/totp";
import { logAudit } from "@/lib/enterprise/audit";

export const runtime = "nodejs";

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
      route: "auth:2fa:setup",
      ip,
      identifier: auth.userId,
      maxIp: 20,
      maxIdentifier: 10,
      windowMs: 15 * 60 * 1000,
    });
    if (!rate.allowed) {
      return Response.json(
        { error: "Too many 2FA setup attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
      );
    }

    const user = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: {
        id: true,
        email: true,
        phone: true,
        branchId: true,
        twoFactorEnabled: true,
      },
    });
    if (!user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (user.twoFactorEnabled) {
      return Response.json(
        {
          error: "2FA đã được kích hoạt. Vui lòng tắt 2FA trước khi tạo khóa mới.",
          code: "TWO_FACTOR_ALREADY_ENABLED",
        },
        { status: 409 },
      );
    }

    const secret = generateTotpSecret();
    const encryptedSecret = encryptTotpSecret(secret, user.id);

    await prisma.user.update({
      where: { id: user.id },
      data: {
        twoFactorSecretEnc: encryptedSecret,
        twoFactorEnabled: false,
        twoFactorBackupCodesHash: Prisma.JsonNull,
      },
    });

    const otpauthUri = buildOtpAuthUri({
      secret,
      accountName: user.email ?? user.phone,
    });
    const qrDataUrl = await generateTotpQrDataUrl(otpauthUri);

    await logAudit(
      "AUTH_2FA_SETUP",
      "User",
      user.id,
      { branchId: user.branchId ?? undefined, userId: user.id, ipAddress: ip },
      null,
      { channel: "ADMIN" },
    );

    return Response.json({ secret, otpauthUri, qrDataUrl });
  } catch (error) {
    if (error instanceof AuthError) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("[auth.2fa.setup] Unexpected error:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
