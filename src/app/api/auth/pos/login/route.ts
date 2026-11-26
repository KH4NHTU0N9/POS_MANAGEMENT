import crypto from "node:crypto";
import { AuthChannel } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { DUMMY_BCRYPT_HASH, verifyPassword } from "@/lib/auth/password";
import { signSessionToken, verifySessionToken } from "@/lib/auth/jwt";
import { getSessionCookie, setSessionCookie } from "@/lib/auth/cookies";
import { canLoginPosChannel, isBranchScopeAllowed } from "@/lib/auth/policy";
import { parseRole } from "@/lib/auth/roles";
import { checkDualKeyRateLimit, getClientIp } from "@/lib/auth/rate-limit";
import { logAudit } from "@/lib/enterprise/audit";
import { parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const LOGIN_RATE_LIMIT_MAX_IP = 15;
const LOGIN_RATE_LIMIT_MAX_IDENTIFIER = 10;
const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;

const BodySchema = z.object({
  phone: z.string().trim().min(6).max(20),
  pin: z.string().min(4).max(128),
  branchId: z.string().uuid(),
});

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

async function recordFailedLoginAttempt(user: {
  id: string;
  branchId: string | null;
  lockedUntil: Date | null;
}, ip: string) {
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
      { channel: "POS", failedAttempts: updated.failedAttempts, lockedUntil: lockedUntil.toISOString() },
    );
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);

  const parsed = await parseJsonBody(request, BodySchema);
  if (!parsed.ok) {
    const ipRate = await checkDualKeyRateLimit({
      route: "auth:pos",
      ip,
      maxIp: LOGIN_RATE_LIMIT_MAX_IP,
      maxIdentifier: LOGIN_RATE_LIMIT_MAX_IDENTIFIER,
      windowMs: LOGIN_RATE_LIMIT_WINDOW_MS,
    });
    if (!ipRate.allowed) {
      return Response.json(
        { error: "Too many login attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(ipRate.retryAfterSeconds) } },
      );
    }
    return parsed.response;
  }

  const { phone, pin, branchId } = parsed.data;

  const rate = await checkDualKeyRateLimit({
    route: "auth:pos",
    ip,
    identifier: phone,
    maxIp: LOGIN_RATE_LIMIT_MAX_IP,
    maxIdentifier: LOGIN_RATE_LIMIT_MAX_IDENTIFIER,
    windowMs: LOGIN_RATE_LIMIT_WINDOW_MS,
  });
  if (!rate.allowed) {
    return Response.json(
      { error: "Too many login attempts. Please try again later." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  const user = await prisma.user.findUnique({
    where: { phone },
    include: { role: true },
  });

  if (!user) {
    await verifyPassword(pin, DUMMY_BCRYPT_HASH);
    return Response.json({ error: "Invalid credentials" }, { status: 401 });
  }

  if (!user.isActive) {
    return Response.json(
      { error: "Tài khoản đã bị vô hiệu hóa. Vui lòng liên hệ Quản lý." },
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
        error: "Tài khoản tạm thời bị khóa do nhập sai mã PIN nhiều lần. Vui lòng thử lại sau.",
        lockedUntil: user.lockedUntil.toISOString(),
      },
      { status: 423, headers: { "Retry-After": String(retryAfterSeconds) } },
    );
  }

  if (!user.passcode || !user.role) {
    await verifyPassword(pin, DUMMY_BCRYPT_HASH);
    return Response.json({ error: "Invalid credentials" }, { status: 401 });
  }

  const ok = await verifyPassword(pin, user.passcode);
  if (!ok) {
    await recordFailedLoginAttempt(user, ip);
    return Response.json({ error: "Invalid credentials" }, { status: 401 });
  }

  if (user.failedAttempts > 0 || user.lockedUntil !== null) {
    await prisma.user.update({
      where: { id: user.id },
      data: { failedAttempts: 0, lockedUntil: null },
    });
  }

  const role = parseRole(user.role.name);
  if (!role) return Response.json({ error: "Invalid role" }, { status: 403 });
  if (!canLoginPosChannel(role)) {
    return Response.json(
      {
        error:
          "Tài khoản Quản trị/Quản lý không được đăng nhập POS bằng PIN. Vui lòng dùng cổng Quản trị.",
      },
      { status: 403 },
    );
  }
  if (
    !isBranchScopeAllowed({
      role,
      userBranchId: user.branchId ?? null,
      requestedBranchId: branchId,
    })
  ) {
    return Response.json({ error: "Branch access denied" }, { status: 403 });
  }

  const branch = await prisma.branch.findUnique({
    where: { id: branchId },
    select: { id: true, isActive: true },
  });
  if (!branch) {
    return Response.json({ error: "Branch not found" }, { status: 404 });
  }
  if (!branch.isActive) {
    return Response.json({ error: "Chi nhánh đã ngừng hoạt động" }, { status: 403 });
  }

  await revokeExistingSessionCookie();

  const jti = crypto.randomUUID();
  const expiresInSeconds = 60 * 60 * 12; // 12h
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);

  await prisma.session.create({
    data: {
      userId: user.id,
      jti,
      channel: AuthChannel.POS,
      expiresAt,
    },
  });

  const token = await signSessionToken(
    {
      sub: user.id,
      jti,
      branchId,
      role,
      channel: "POS",
    },
    expiresInSeconds,
  );

  await setSessionCookie(token, expiresInSeconds);

  await logAudit(
    "AUTH_LOGIN",
    "Session",
    jti,
    { branchId, userId: user.id, ipAddress: ip },
    null,
    { channel: "POS", role },
  );

  return Response.json({ ok: true });
}
