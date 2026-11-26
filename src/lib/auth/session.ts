import { prisma } from "@/lib/db";
import { verifySessionToken, type SessionChannel } from "@/lib/auth/jwt";
import type { Role } from "@prisma/client";
import { parseRole } from "@/lib/auth/roles";

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthError";
  }
}

export type AuthContext = {
  userId: string;
  name?: string;
  role: Role;
  branchId: string | null;
  channel: SessionChannel;
  jti: string;
};

function parseChannel(input: unknown): SessionChannel | null {
  if (input === "ADMIN" || input === "POS") return input;
  return null;
}

export async function requireAuth(token: string): Promise<AuthContext> {
  let payload;
  try {
    payload = await verifySessionToken(token);
  } catch {
    throw new AuthError("Invalid session token");
  }

  const userId = payload.sub;
  const jti = payload.jti;
  const tokenRole = parseRole(payload.role);
  const tokenChannel = parseChannel(payload.channel);
  const branchId = typeof payload.branchId === "string" ? payload.branchId : null;

  if (typeof userId !== "string" || typeof jti !== "string" || !tokenRole || !tokenChannel) {
    throw new AuthError("Invalid session token");
  }

  const session = await prisma.session.findUnique({
    where: { jti },
    select: {
      expiresAt: true,
      userId: true,
      channel: true,
      user: {
        select: {
          name: true,
          isActive: true,
          branchId: true,
          branch: { select: { isActive: true } },
          role: { select: { name: true } },
        },
      },
    },
  });

  if (!session) throw new AuthError("Session revoked");
  if (session.userId !== userId) throw new AuthError("Session mismatch");
  if (session.expiresAt.getTime() < Date.now()) throw new AuthError("Session expired");
  if (session.channel !== tokenChannel) throw new AuthError("Session channel mismatch");
  if (!session.user.isActive) throw new AuthError("Account disabled");
  if (session.user.branch && !session.user.branch.isActive) {
    throw new AuthError("Branch archived");
  }

  const persistedRole = parseRole(session.user.role?.name);
  if (!persistedRole) {
    throw new AuthError("Invalid user role");
  }

  if (session.user.branchId && branchId && session.user.branchId !== branchId) {
    throw new AuthError("Branch assignment changed");
  }

  return {
    userId,
    name: session.user.name,
    role: persistedRole,
    branchId: session.user.branchId ?? branchId,
    channel: tokenChannel,
    jti,
  };
}
