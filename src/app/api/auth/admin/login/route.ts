import crypto from "node:crypto";
import { AuthChannel } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { DUMMY_BCRYPT_HASH, verifyPassword } from "@/lib/auth/password";
import { signSessionToken, verifySessionToken } from "@/lib/auth/jwt";
import { getSessionCookie, setSessionCookie } from "@/lib/auth/cookies";
import { canLoginAdminChannel, isBranchScopeAllowed } from "@/lib/auth/policy";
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
  email: z.string().trim().email().max(120),
  password: z.string().min(6).max(128),
  branchId: z.string().uuid().optional(),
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
      { channel: "ADMIN", failedAttempts: updated.failedAttempts, lockedUntil: lockedUntil.toISOString() },
    );
  }
}

