import { OverrideAction } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getSessionCookie } from "@/lib/auth/cookies";
import { computeOverrideConstraintHash } from "@/lib/auth/override";
import { DUMMY_BCRYPT_HASH, verifyPassword } from "@/lib/auth/password";
import { canApproveOverride, isBranchScopeAllowed } from "@/lib/auth/policy";
import { checkPersistentRateLimit, getClientIp } from "@/lib/auth/rate-limit";
import { parseRole } from "@/lib/auth/roles";
import { AuthError, requireAuth } from "@/lib/auth/session";
import { mapPrismaError, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const OVERRIDE_RATE_LIMIT_MAX = 5;
const OVERRIDE_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
const OVERRIDE_TTL_MS = 60_000;

const OverrideBodySchema = z
  .object({
    action: z.nativeEnum(OverrideAction),
    resourceType: z.string().trim().min(1).max(100),
    resourceId: z.string().trim().min(1).max(128),
    params: z.record(z.unknown()).optional(),
    reason: z.string().trim().min(3).max(300),
    approverIdentifier: z.string().trim().min(3).max(200),
    approverPin: z.string().min(4).max(128).optional(),
    approverPassword: z.string().min(6).max(128).optional(),
    branchId: z.string().uuid().optional(),
  })
  .refine((data) => Boolean(data.approverPin) || Boolean(data.approverPassword), {
    message: "Either approverPin or approverPassword is required",
    path: ["approverPin"],
  });

export async function POST(request: Request) {
  const token = await getSessionCookie();
  if (!token) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let auth;
  try {
    auth = await requireAuth(token);
  } catch (error) {
    if (error instanceof AuthError) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("[auth.pos.override] Unexpected session verification error:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }

  const parsed = await parseJsonBody(request, OverrideBodySchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const {
    action,
    resourceType,
    resourceId,
    params,
    reason,
    approverIdentifier,
    approverPin,
    approverPassword,
    branchId: requestedBranchId,
  } = parsed.data;

  const ip = getClientIp(request);
  const rawIdentifier = approverIdentifier.trim();
  const normalizedIdentifier = rawIdentifier.toLowerCase();

  const rate = await checkPersistentRateLimit(
    `auth:override:${ip}:${normalizedIdentifier}`,
    OVERRIDE_RATE_LIMIT_MAX,
    OVERRIDE_RATE_LIMIT_WINDOW_MS,
  );
  if (!rate.allowed) {
    return Response.json(
      { error: "Too many supervisor override attempts. Please try again later." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  const targetBranchId = requestedBranchId ?? auth.branchId;
  if (!targetBranchId) {
    return Response.json(
      { error: "Branch is required for supervisor override" },
      { status: 400 },
    );
  }

  if (
    !isBranchScopeAllowed({
      role: auth.role,
      userBranchId: auth.branchId,
      requestedBranchId: targetBranchId,
    })
  ) {
    return Response.json({ error: "Branch access denied" }, { status: 403 });
  }

  try {
    const targetBranch = await prisma.branch.findUnique({
      where: { id: targetBranchId },
      select: { id: true, isActive: true },
    });
    if (!targetBranch) {
      return Response.json({ error: "Branch not found" }, { status: 404 });
    }
    if (!targetBranch.isActive) {
      return Response.json({ error: "Branch archived" }, { status: 403 });
    }

    const approver = await prisma.user.findFirst({
      where: {
        OR: [{ phone: rawIdentifier }, { email: normalizedIdentifier }],
      },
      include: {
        role: true,
        branch: { select: { isActive: true } },
      },
    });

    if (!approver || !approver.role) {
      await verifyPassword(approverPassword ?? approverPin ?? "", DUMMY_BCRYPT_HASH);
      return Response.json({ error: "Invalid approver credentials" }, { status: 401 });
    }

    if (!approver.isActive) {
      return Response.json({ error: "Approver account is disabled" }, { status: 403 });
    }

    const nowMs = Date.now();
    if (approver.lockedUntil && approver.lockedUntil.getTime() > nowMs) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((approver.lockedUntil.getTime() - nowMs) / 1000),
      );
      return Response.json(
        { error: "Approver account is temporarily locked due to too many failed attempts" },
        { status: 423, headers: { "Retry-After": String(retryAfterSeconds) } },
      );
    }

    let credentialsValid = true;

    if (approverPassword !== undefined) {
      if (!approver.passwordHash) {
        await verifyPassword(approverPassword, DUMMY_BCRYPT_HASH);
        credentialsValid = false;
      } else {
        const ok = await verifyPassword(approverPassword, approver.passwordHash);
        if (!ok) credentialsValid = false;
      }
    }

    if (approverPin !== undefined) {
      if (!approver.passcode) {
        await verifyPassword(approverPin, DUMMY_BCRYPT_HASH);
        credentialsValid = false;
      } else {
        const ok = await verifyPassword(approverPin, approver.passcode);
        if (!ok) credentialsValid = false;
      }
    }

    if (!credentialsValid) {
      const incremented = await prisma.user.update({
        where: { id: approver.id },
        data: { failedAttempts: { increment: 1 } },
        select: { failedAttempts: true },
      });

      if (incremented.failedAttempts >= MAX_FAILED_ATTEMPTS) {
        await prisma.user.update({
          where: { id: approver.id },
          data: { lockedUntil: new Date(Date.now() + LOCKOUT_DURATION_MS) },
        });
      }

      return Response.json({ error: "Invalid approver credentials" }, { status: 401 });
    }

    if (approver.failedAttempts > 0 || approver.lockedUntil !== null) {
      await prisma.user.update({
        where: { id: approver.id },
        data: { failedAttempts: 0, lockedUntil: null },
      });
    }

    const approverRole = parseRole(approver.role.name);
    if (!approverRole || !canApproveOverride(approverRole)) {
      return Response.json(
        { error: "Approver does not have permission to grant supervisor overrides" },
        { status: 403 },
      );
    }

    if (approver.branch && !approver.branch.isActive) {
      return Response.json({ error: "Approver branch is archived" }, { status: 403 });
    }

    if (
      !isBranchScopeAllowed({
        role: approverRole,
        userBranchId: approver.branchId ?? null,
        requestedBranchId: targetBranchId,
      })
    ) {
      return Response.json(
        { error: "Approver is not authorized for this branch" },
        { status: 403 },
      );
    }

    const constraintHash = computeOverrideConstraintHash({
      action,
      resourceType,
      resourceId,
      params,
    });
    const expiresAt = new Date(Date.now() + OVERRIDE_TTL_MS);

    const approval = await prisma.$transaction(async (tx) => {
      const created = await tx.overrideApproval.create({
        data: {
          branchId: targetBranchId,
          action,
          resourceType,
          resourceId,
          constraintHash,
          reason,
          requestedByUserId: auth.userId,
          approvedByUserId: approver.id,
          expiresAt,
        },
        select: {
          id: true,
          expiresAt: true,
        },
      });

      await tx.auditLog.create({
        data: {
          branchId: targetBranchId,
          userId: approver.id,
          action: "override.grant",
          entity: "OverrideApproval",
          entityId: created.id,
          newValue: {
            action,
            resourceType,
            resourceId,
            constraintHash,
            reason,
            requestedByUserId: auth.userId,
            approvedByUserId: approver.id,
            approvedByRole: approverRole,
            expiresAt: created.expiresAt.toISOString(),
          },
          ipAddress: ip,
        },
      });

      return created;
    });

    return Response.json(
      {
        overrideToken: approval.id,
        expiresAt: approval.expiresAt.toISOString(),
        approvedBy: {
          id: approver.id,
          name: approver.name,
          role: approverRole,
        },
      },
      { status: 201 },
    );
  } catch (error) {
    return mapPrismaError(error, "auth.pos.override");
  }
}
