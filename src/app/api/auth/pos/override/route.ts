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

