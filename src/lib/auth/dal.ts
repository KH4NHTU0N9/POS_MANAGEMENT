import { cache } from "react";
import { redirect } from "next/navigation";
import type { Role } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSessionCookie } from "@/lib/auth/cookies";
import type { SessionChannel } from "@/lib/auth/jwt";
import { sanitizeNextPath } from "@/lib/auth/policy";
import { listPermissions, type Permission } from "@/lib/auth/rbac";
import { AuthError, requireAuth } from "@/lib/auth/session";

if (typeof window !== "undefined") {
  throw new Error("Server-only module");
}

export type VerifiedServerSession = {
  userId: string;
  name: string;
  email: string | null;
  phone: string;
  role: Role;
  branchId: string | null;
  channel: SessionChannel;
  jti: string;
  permissions: Permission[];
};

export type RequireServerSessionOptions = {
  channel?: SessionChannel;
  roles?: Role[];
  redirectTo?: string;
};

