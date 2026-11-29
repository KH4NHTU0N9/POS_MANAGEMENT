import crypto from "node:crypto";
import { AuthChannel } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getSessionCookie, setSessionCookie } from "@/lib/auth/cookies";
import { signSessionToken, verifySessionToken } from "@/lib/auth/jwt";
import { canLoginAdminChannel, isBranchScopeAllowed } from "@/lib/auth/policy";
import { checkDualKeyRateLimit, getClientIp } from "@/lib/auth/rate-limit";
import { parseRole } from "@/lib/auth/roles";
import {
  consumeBackupCode,
  consumeChallengeJti,
  decryptTotpSecret,
  isChallengeJtiConsumed,
  verifyTotp,
  verifyTwoFactorChallengeToken,
} from "@/lib/auth/totp";
import { logAudit } from "@/lib/enterprise/audit";
import { parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;

const BodySchema = z
  .object({
    challengeToken: z.string().min(10).max(2048),
    code: z.string().trim().min(6).max(20).optional(),
    totpCode: z.string().trim().min(6).max(20).optional(),
    backupCode: z.string().trim().min(6).max(20).optional(),
  })
  .refine((v) => Boolean(v.code || v.totpCode || v.backupCode), {
    message: "Mã xác thực 2FA là bắt buộc",
    path: ["code"],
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

async function revokeExistingSessionCookie() {
  const existingToken = await getSessionCookie();
  if (!existingToken) return;
  try {
    const payload = await verifySessionToken(existingToken);
    if (typeof payload.jti === "string" && payload.jti.length > 0) {
      await prisma.session.deleteMany({ where: { jti: payload.jti } });
    }
  } catch {
    // Ignore expired or invalid previous token
  }
}

async function recordFailedLoginAttempt(
  user: {
    id: string;
    branchId: string | null;
    lockedUntil: Date | null;
  },
  ip: string,
) {
  const now = new Date();
  const lockExpired = user.lockedUntil !== null && user.lockedUntil.getTime() <= now.getTime();

  const updated = lockExpired
    ? await prisma.user.update({
        where: { id: user.id },
        data: { failedAttempts: 1, lockedUntil: null },
        select: { failedAttempts: true },
      })
    : await prisma.user.update({
        where: { id: user.id },
        data: { failedAttempts: { increment: 1 } },
        select: { failedAttempts: true },
      });

  if (updated.failedAttempts >= MAX_FAILED_ATTEMPTS) {
    const lockedUntil = new Date(now.getTime() + LOCKOUT_DURATION_MS);
    await prisma.user.update({
      where: { id: user.id },
      data: { lockedUntil },
    });
    await logAudit(
      "AUTH_LOCKOUT",
      "User",
      user.id,
      { branchId: user.branchId ?? undefined, userId: user.id, ipAddress: ip },
      null,
      { channel: "ADMIN", failedAttempts: updated.failedAttempts, lockedUntil: lockedUntil.toISOString(), reason: "2FA_VERIFY" },
    );
  }
}

export async function POST(request: Request) {
  if (!verifySameOrigin(request)) {
    return Response.json({ error: "Cross-origin request forbidden" }, { status: 403 });
  }

  const ip = getClientIp(request);

  const parsed = await parseJsonBody(request, BodySchema);
  if (!parsed.ok) {
    const ipRate = await checkDualKeyRateLimit({
      route: "auth:2fa:verify",
      ip,
      maxIp: 20,
      maxIdentifier: 10,
      windowMs: 15 * 60 * 1000,
    });
    if (!ipRate.allowed) {
      return Response.json(
        { error: "Too many 2FA attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(ipRate.retryAfterSeconds) } },
      );
    }
    return parsed.response;
  }

  let challenge;
  try {
    challenge = await verifyTwoFactorChallengeToken(parsed.data.challengeToken);
  } catch {
    return Response.json(
      { error: "Phiên xác thực 2FA đã hết hạn, vui lòng đăng nhập lại.", code: "CHALLENGE_EXPIRED" },
      { status: 401 },
    );
  }

  const userId = challenge.sub;
  const challengeJti = challenge.jti;
  if (typeof userId !== "string" || typeof challengeJti !== "string" || isChallengeJtiConsumed(challengeJti)) {
    return Response.json(
      { error: "Phiên xác thực 2FA đã được sử dụng hoặc hết hạn.", code: "CHALLENGE_EXPIRED" },
      { status: 401 },
    );
  }

  const rate = await checkDualKeyRateLimit({
    route: "auth:2fa:verify",
    ip,
    identifier: userId,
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

  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { role: true },
  });
  if (!user) {
    return Response.json({ error: "Invalid credentials" }, { status: 401 });
  }

  if (!user.isActive) {
    return Response.json(
      { error: "Tài khoản đã bị vô hiệu hóa. Vui lòng liên hệ Quản trị viên." },
      { status: 403 },
    );
  }

  if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((user.lockedUntil.getTime() - Date.now()) / 1000),
    );
    return Response.json(
      {
        error: "Tài khoản tạm thời bị khóa do nhập sai mã nhiều lần. Vui lòng thử lại sau.",
        lockedUntil: user.lockedUntil.toISOString(),
      },
      { status: 423, headers: { "Retry-After": String(retryAfterSeconds) } },
    );
  }

  const role = parseRole(user.role?.name);
  if (!role || !canLoginAdminChannel(role)) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  const requestedBranchId = typeof challenge.branchId === "string" ? challenge.branchId : null;
  if (
    !isBranchScopeAllowed({
      role,
      userBranchId: user.branchId ?? null,
      requestedBranchId,
    })
  ) {
    return Response.json({ error: "Branch access denied" }, { status: 403 });
  }

  const resolvedBranchId = requestedBranchId ?? user.branchId ?? null;
  if (resolvedBranchId) {
    const branch = await prisma.branch.findUnique({
      where: { id: resolvedBranchId },
      select: { id: true, isActive: true },
    });
    if (!branch) return Response.json({ error: "Branch not found" }, { status: 404 });
    if (!branch.isActive) return Response.json({ error: "Chi nhánh đã ngừng hoạt động" }, { status: 403 });
  }

  if (!user.twoFactorEnabled || !user.twoFactorSecretEnc) {
    return Response.json(
      { error: "2FA chưa được kích hoạt trên tài khoản này.", code: "TWO_FACTOR_NOT_ENABLED" },
      { status: 400 },
    );
  }

  const submittedCode = (parsed.data.code ?? parsed.data.totpCode ?? parsed.data.backupCode ?? "").trim();
  const secret = decryptTotpSecret(user.twoFactorSecretEnc, user.id);

  let twoFactorMethod: "totp" | "backup_code" | null = null;
  let remainingBackupHashes: string[] | null = null;

  if (verifyTotp(secret, submittedCode)) {
    twoFactorMethod = "totp";
  } else {
    const backup = consumeBackupCode(submittedCode, user.twoFactorBackupCodesHash);
    if (backup.matched) {
      twoFactorMethod = "backup_code";
      remainingBackupHashes = backup.remainingHashes;
    }
  }

  if (!twoFactorMethod) {
    await recordFailedLoginAttempt(user, ip);
    return Response.json(
      { error: "Mã xác thực 2FA không chính xác.", code: "INVALID_2FA_CODE" },
      { status: 401 },
    );
  }

  const consumedOk = consumeChallengeJti(
    challengeJti,
    typeof challenge.exp === "number" ? challenge.exp : undefined,
  );
  if (!consumedOk) {
    return Response.json(
      { error: "Phiên xác thực 2FA đã được sử dụng.", code: "CHALLENGE_EXPIRED" },
      { status: 401 },
    );
  }

  await revokeExistingSessionCookie();

  const jti = crypto.randomUUID();
  const expiresInSeconds = 60 * 60 * 12;
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: {
        failedAttempts: 0,
        lockedUntil: null,
        ...(remainingBackupHashes !== null ? { twoFactorBackupCodesHash: remainingBackupHashes } : {}),
      },
    });
    await tx.session.create({
      data: {
        userId: user.id,
        jti,
        channel: AuthChannel.ADMIN,
        expiresAt,
      },
    });
  });

  const sessionToken = await signSessionToken(
    {
      sub: user.id,
      jti,
      branchId: resolvedBranchId,
      role,
      channel: "ADMIN",
    },
    expiresInSeconds,
  );

  await setSessionCookie(sessionToken, expiresInSeconds);

  await logAudit(
    "AUTH_LOGIN",
    "Session",
    jti,
    { branchId: resolvedBranchId ?? undefined, userId: user.id, ipAddress: ip },
    null,
    { channel: "ADMIN", role, twoFactorMethod },
  );

  if (twoFactorMethod === "backup_code") {
    await logAudit(
      "AUTH_2FA_BACKUP_USED",
      "User",
      user.id,
      { branchId: resolvedBranchId ?? undefined, userId: user.id, ipAddress: ip },
      null,
      { remainingBackupCodes: remainingBackupHashes?.length ?? 0 },
    );
  }

  return Response.json({ ok: true });
}
