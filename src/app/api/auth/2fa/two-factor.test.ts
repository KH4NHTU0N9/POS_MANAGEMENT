import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma, Role } from "@prisma/client";
import { resetRateLimit } from "@/lib/auth/rate-limit";
import { verifySessionToken } from "@/lib/auth/jwt";
import {
  encryptTotpSecret,
  generateTotp,
  hashBackupCodes,
  resetUsedChallengeJtis,
} from "@/lib/auth/totp";

const mocks = vi.hoisted(() => {
  const userFindUnique = vi.fn();
  const userUpdate = vi.fn();
  const branchFindUnique = vi.fn();
  const sessionFindUnique = vi.fn();
  const sessionCreate = vi.fn();
  const sessionDeleteMany = vi.fn();
  const getSessionCookie = vi.fn<() => Promise<string | null>>();
  const setSessionCookie = vi.fn<(token: string, maxAge: number) => Promise<void>>();
  const requireAuth = vi.fn();
  const verifyPassword = vi.fn<(pw: string, hash: string) => Promise<boolean>>();
  const logAudit = vi.fn();

  const prismaMock = {
    user: {
      findUnique: userFindUnique,
      update: userUpdate,
    },
    branch: {
      findUnique: branchFindUnique,
    },
    session: {
      findUnique: sessionFindUnique,
      create: sessionCreate,
      deleteMany: sessionDeleteMany,
    },
    $transaction: vi.fn(async (cb: (tx: typeof prismaMock) => Promise<unknown>) => cb(prismaMock)),
  };

  return {
    prismaMock,
    userFindUnique,
    userUpdate,
    branchFindUnique,
    sessionFindUnique,
    sessionCreate,
    sessionDeleteMany,
    getSessionCookie,
    setSessionCookie,
    requireAuth,
    verifyPassword,
    logAudit,
  };
});

vi.mock("@/lib/db", () => ({
  prisma: mocks.prismaMock,
}));

vi.mock("@/lib/auth/cookies", () => ({
  getSessionCookie: mocks.getSessionCookie,
  setSessionCookie: mocks.setSessionCookie,
}));

vi.mock("@/lib/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/session")>();
  return {
    AuthError: actual.AuthError,
    requireAuth: mocks.requireAuth,
  };
});

vi.mock("@/lib/auth/password", () => ({
  DUMMY_BCRYPT_HASH: "$2b$12$dummyhash",
  verifyPassword: mocks.verifyPassword,
}));

vi.mock("@/lib/enterprise/audit", () => ({
  logAudit: mocks.logAudit,
}));

import { POST as setupPOST } from "@/app/api/auth/2fa/setup/route";
import { POST as enablePOST } from "@/app/api/auth/2fa/enable/route";
import { POST as disablePOST } from "@/app/api/auth/2fa/disable/route";
import { POST as verifyPOST } from "@/app/api/auth/2fa/verify/route";
import { GET as statusGET } from "@/app/api/auth/2fa/status/route";
import { POST as adminLoginPOST } from "@/app/api/auth/admin/login/route";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const BRANCH_ID = "22222222-2222-4222-8222-222222222222";
const KNOWN_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

describe("2FA TOTP API Routes (/api/auth/2fa/* & /api/auth/admin/login)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimit();
    resetUsedChallengeJtis();
    mocks.getSessionCookie.mockResolvedValue("admin-session-token");
    mocks.requireAuth.mockResolvedValue({
      userId: USER_ID,
      name: "Admin",
      role: Role.ADMIN,
      branchId: BRANCH_ID,
      channel: "ADMIN",
      jti: "current-jti",
    });
    mocks.verifyPassword.mockResolvedValue(true);
    mocks.branchFindUnique.mockResolvedValue({ id: BRANCH_ID, isActive: true });
    mocks.sessionCreate.mockResolvedValue({ id: "sess-1" });
    mocks.sessionDeleteMany.mockResolvedValue({ count: 0 });
    mocks.logAudit.mockResolvedValue(undefined);
  });

  it("handles GET /status and POST /setup (401, 403, 200, 409)", async () => {
    mocks.getSessionCookie.mockResolvedValueOnce(null);
    const unauth = await setupPOST(new Request("http://localhost/api/auth/2fa/setup", { method: "POST" }));
    expect(unauth.status).toBe(401);

    mocks.requireAuth.mockResolvedValueOnce({
      userId: USER_ID,
      role: Role.CASHIER,
      branchId: BRANCH_ID,
      channel: "POS",
      jti: "pos-jti",
    });
    const forbidden = await setupPOST(new Request("http://localhost/api/auth/2fa/setup", { method: "POST" }));
    expect(forbidden.status).toBe(403);

    mocks.userFindUnique.mockResolvedValueOnce({
      id: USER_ID,
      email: "admin@krinnt.local",
      phone: "0900000000",
      branchId: BRANCH_ID,
      twoFactorEnabled: false,
    });
    mocks.userUpdate.mockResolvedValueOnce({});
    const okRes = await setupPOST(new Request("http://localhost/api/auth/2fa/setup", { method: "POST" }));
    expect(okRes.status).toBe(200);
    expect(mocks.userUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: USER_ID },
        data: expect.objectContaining({
          twoFactorEnabled: false,
          twoFactorBackupCodesHash: Prisma.JsonNull,
        }),
      }),
    );
    const okData = (await okRes.json()) as { secret: string; otpauthUri: string; qrDataUrl: string };
    expect(okData.secret.length).toBeGreaterThanOrEqual(16);
    expect(okData.otpauthUri).toContain("otpauth://totp/");
    expect(okData.qrDataUrl.startsWith("data:image/png;base64,")).toBe(true);

    mocks.userFindUnique.mockResolvedValueOnce({
      id: USER_ID,
      email: "admin@krinnt.local",
      phone: "0900000000",
      branchId: BRANCH_ID,
      twoFactorEnabled: true,
    });
    const conflictRes = await setupPOST(new Request("http://localhost/api/auth/2fa/setup", { method: "POST" }));
    expect(conflictRes.status).toBe(409);

    mocks.userFindUnique.mockResolvedValueOnce({
      twoFactorEnabled: true,
      twoFactorBackupCodesHash: ["a", "b"],
    });
    const statusRes = await statusGET();
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({ enabled: true, backupCodesRemaining: 2 });
  });

  it("handles POST /enable: rejects bad OTP (401) and enables with 8 backup codes on valid OTP (200)", async () => {
    const encSecret = encryptTotpSecret(KNOWN_SECRET, USER_ID);
    mocks.userFindUnique.mockResolvedValue({
      id: USER_ID,
      branchId: BRANCH_ID,
      twoFactorEnabled: false,
      twoFactorSecretEnc: encSecret,
    });

    const badRes = await enablePOST(
      new Request("http://localhost/api/auth/2fa/enable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "000000" }),
      }),
    );
    expect(badRes.status).toBe(401);

    const validCode = generateTotp(KNOWN_SECRET);
    const okRes = await enablePOST(
      new Request("http://localhost/api/auth/2fa/enable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: validCode }),
      }),
    );
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { ok: boolean; backupCodes: string[] };
    expect(okBody.ok).toBe(true);
    expect(okBody.backupCodes).toHaveLength(8);
    expect(mocks.userUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: USER_ID },
        data: expect.objectContaining({ twoFactorEnabled: true }),
      }),
    );
  });

  it("enforces 2FA on /api/auth/admin/login while preserving non-2FA login compatibility", async () => {
    mocks.getSessionCookie.mockResolvedValue(null);

    // 1. Non-2FA user logs in immediately with session cookie
    mocks.userFindUnique.mockResolvedValueOnce({
      id: USER_ID,
      email: "admin@krinnt.local",
      branchId: BRANCH_ID,
      isActive: true,
      lockedUntil: null,
      failedAttempts: 0,
      passwordHash: "hash",
      twoFactorEnabled: false,
      twoFactorSecretEnc: null,
      twoFactorBackupCodesHash: null,
      role: { name: "ADMIN" },
    });

    const non2faRes = await adminLoginPOST(
      new Request("http://localhost/api/auth/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@krinnt.local", password: "Password@123" }),
      }),
    );
    expect(non2faRes.status).toBe(200);
    expect(await non2faRes.json()).toEqual({ ok: true });
    expect(mocks.setSessionCookie).toHaveBeenCalledTimes(1);

    // 2. 2FA-enabled user without inline code receives challengeToken with NO session cookie
    vi.clearAllMocks();
    mocks.getSessionCookie.mockResolvedValue(null);
    mocks.verifyPassword.mockResolvedValue(true);
    mocks.branchFindUnique.mockResolvedValue({ id: BRANCH_ID, isActive: true });

    const encSecret = encryptTotpSecret(KNOWN_SECRET, USER_ID);
    mocks.userFindUnique.mockResolvedValueOnce({
      id: USER_ID,
      email: "admin@krinnt.local",
      branchId: BRANCH_ID,
      isActive: true,
      lockedUntil: null,
      failedAttempts: 0,
      passwordHash: "hash",
      twoFactorEnabled: true,
      twoFactorSecretEnc: encSecret,
      twoFactorBackupCodesHash: [],
      role: { name: "ADMIN" },
    });

    const challengeRes = await adminLoginPOST(
      new Request("http://localhost/api/auth/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@krinnt.local", password: "Password@123" }),
      }),
    );
    expect(challengeRes.status).toBe(200);
    const challengeBody = (await challengeRes.json()) as {
      ok: boolean;
      requiresTwoFactor: boolean;
      challengeToken: string;
    };
    expect(challengeBody.ok).toBe(false);
    expect(challengeBody.requiresTwoFactor).toBe(true);
    expect(mocks.setSessionCookie).not.toHaveBeenCalled();

    // challengeToken MUST NOT be accepted as a web session JWT
    await expect(verifySessionToken(challengeBody.challengeToken)).rejects.toThrow();

    // 3. 2FA-enabled user with valid inline totpCode gets immediate session
    mocks.userFindUnique.mockResolvedValueOnce({
      id: USER_ID,
      email: "admin@krinnt.local",
      branchId: BRANCH_ID,
      isActive: true,
      lockedUntil: null,
      failedAttempts: 0,
      passwordHash: "hash",
      twoFactorEnabled: true,
      twoFactorSecretEnc: encSecret,
      twoFactorBackupCodesHash: [],
      role: { name: "ADMIN" },
    });
    const inlineRes = await adminLoginPOST(
      new Request("http://localhost/api/auth/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "admin@krinnt.local",
          password: "Password@123",
          totpCode: generateTotp(KNOWN_SECRET),
        }),
      }),
    );
    expect(inlineRes.status).toBe(200);
    expect(await inlineRes.json()).toEqual({ ok: true });
    expect(mocks.setSessionCookie).toHaveBeenCalledTimes(1);
  });

  it("verifies challengeToken, blocks replay, consumes backup code once, and locks after 5 failures", async () => {
    mocks.getSessionCookie.mockResolvedValue(null);
    const encSecret = encryptTotpSecret(KNOWN_SECRET, USER_ID);
    const backupPlain = "ABCD-2345";
    let storedBackupHashes = hashBackupCodes([backupPlain, "EFGH-6789"]);

    // Obtain challengeToken
    mocks.userFindUnique.mockResolvedValue({
      id: USER_ID,
      email: "admin@krinnt.local",
      branchId: BRANCH_ID,
      isActive: true,
      lockedUntil: null,
      failedAttempts: 0,
      passwordHash: "hash",
      twoFactorEnabled: true,
      twoFactorSecretEnc: encSecret,
      twoFactorBackupCodesHash: storedBackupHashes,
      role: { name: "ADMIN" },
    });
    mocks.userUpdate.mockImplementation(async (args: { data?: { twoFactorBackupCodesHash?: string[] } }) => {
      if (Array.isArray(args?.data?.twoFactorBackupCodesHash)) {
        storedBackupHashes = args.data.twoFactorBackupCodesHash;
      }
      return { failedAttempts: 1 };
    });

    const loginRes = await adminLoginPOST(
      new Request("http://localhost/api/auth/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@krinnt.local", password: "Password@123" }),
      }),
    );
    const { challengeToken } = (await loginRes.json()) as { challengeToken: string };

    // Verify with backup code
    const verifyOk = await verifyPOST(
      new Request("http://localhost/api/auth/2fa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challengeToken, code: backupPlain }),
      }),
    );
    expect(verifyOk.status).toBe(200);
    expect(mocks.setSessionCookie).toHaveBeenCalledTimes(1);
    expect(storedBackupHashes).toHaveLength(1);

    // Replaying same challengeToken fails (401)
    const replayRes = await verifyPOST(
      new Request("http://localhost/api/auth/2fa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challengeToken, code: generateTotp(KNOWN_SECRET) }),
      }),
    );
    expect(replayRes.status).toBe(401);

    // 5 failed attempts on a fresh challenge lock the account -> 423 on 6th
    const loginRes2 = await adminLoginPOST(
      new Request("http://localhost/api/auth/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@krinnt.local", password: "Password@123" }),
      }),
    );
    const { challengeToken: challenge2 } = (await loginRes2.json()) as { challengeToken: string };

    let failCount = 0;
    let lockedUntil: Date | null = null;
    mocks.userFindUnique.mockImplementation(async () => ({
      id: USER_ID,
      email: "admin@krinnt.local",
      branchId: BRANCH_ID,
      isActive: true,
      lockedUntil,
      failedAttempts: failCount,
      passwordHash: "hash",
      twoFactorEnabled: true,
      twoFactorSecretEnc: encSecret,
      twoFactorBackupCodesHash: storedBackupHashes,
      role: { name: "ADMIN" },
    }));
    mocks.userUpdate.mockImplementation(async (args: { data?: { lockedUntil?: Date | null; failedAttempts?: unknown } }) => {
      if (args?.data?.lockedUntil instanceof Date) {
        lockedUntil = args.data.lockedUntil;
      } else {
        failCount += 1;
      }
      return { failedAttempts: failCount };
    });

    for (let i = 0; i < 5; i += 1) {
      const bad = await verifyPOST(
        new Request("http://localhost/api/auth/2fa/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ challengeToken: challenge2, code: "000000" }),
        }),
      );
      expect(bad.status).toBe(401);
    }

    const lockedRes = await verifyPOST(
      new Request("http://localhost/api/auth/2fa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challengeToken: challenge2, code: generateTotp(KNOWN_SECRET) }),
      }),
    );
    expect(lockedRes.status).toBe(423);
  });

  it("handles POST /disable: validates password & TOTP and revokes other sessions", async () => {
    const encSecret = encryptTotpSecret(KNOWN_SECRET, USER_ID);
    mocks.userFindUnique.mockResolvedValue({
      id: USER_ID,
      branchId: BRANCH_ID,
      passwordHash: "hash",
      twoFactorEnabled: true,
      twoFactorSecretEnc: encSecret,
      twoFactorBackupCodesHash: [],
    });

    mocks.verifyPassword.mockResolvedValueOnce(false);
    const badPw = await disablePOST(
      new Request("http://localhost/api/auth/2fa/disable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "WrongPassword", code: generateTotp(KNOWN_SECRET) }),
      }),
    );
    expect(badPw.status).toBe(401);

    mocks.verifyPassword.mockResolvedValueOnce(true);
    const okRes = await disablePOST(
      new Request("http://localhost/api/auth/2fa/disable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "ValidPassword@123", code: generateTotp(KNOWN_SECRET) }),
      }),
    );
    expect(okRes.status).toBe(200);
    expect(mocks.sessionDeleteMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, jti: { not: "current-jti" } },
    });
  });

  it("locks account after 5 wrong inline totpCode attempts on /api/auth/admin/login and restarts at 1 after expired lockout", async () => {
    mocks.getSessionCookie.mockResolvedValue(null);
    const encSecret = encryptTotpSecret(KNOWN_SECRET, USER_ID);

    let failCount = 0;
    let lockedUntil: Date | null = null;
    mocks.userFindUnique.mockImplementation(async () => ({
      id: USER_ID,
      email: "admin@krinnt.local",
      branchId: BRANCH_ID,
      isActive: true,
      lockedUntil,
      failedAttempts: failCount,
      passwordHash: "hash",
      twoFactorEnabled: true,
      twoFactorSecretEnc: encSecret,
      twoFactorBackupCodesHash: [],
      role: { name: "ADMIN" },
    }));
    mocks.userUpdate.mockImplementation(
      async (args: { data?: { failedAttempts?: unknown; lockedUntil?: Date | null } }) => {
        const data = args?.data ?? {};
        if (typeof data.failedAttempts === "number") {
          failCount = data.failedAttempts;
        } else if (
          data.failedAttempts &&
          typeof data.failedAttempts === "object" &&
          "increment" in data.failedAttempts
        ) {
          failCount += Number((data.failedAttempts as { increment: number }).increment);
        }
        if ("lockedUntil" in data) {
          lockedUntil = data.lockedUntil ?? null;
        }
        return { failedAttempts: failCount };
      },
    );

    for (let i = 1; i <= 5; i += 1) {
      const res = await adminLoginPOST(
        new Request("http://localhost/api/auth/admin/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "admin@krinnt.local",
            password: "Password@123",
            totpCode: "000000",
          }),
        }),
      );
      expect(res.status).toBe(401);
      expect(failCount).toBe(i);
    }

    expect(lockedUntil).toBeInstanceOf(Date);

    // 6th attempt even with valid TOTP is rejected with 423 Locked
    const lockedRes = await adminLoginPOST(
      new Request("http://localhost/api/auth/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "admin@krinnt.local",
          password: "Password@123",
          totpCode: generateTotp(KNOWN_SECRET),
        }),
      }),
    );
    expect(lockedRes.status).toBe(423);

    // Expired lockout restarts at failedAttempts=1 instead of re-locking at 6
    lockedUntil = new Date(Date.now() - 60_000);
    const afterExpiryBad = await adminLoginPOST(
      new Request("http://localhost/api/auth/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "admin@krinnt.local",
          password: "Password@123",
          totpCode: "000000",
        }),
      }),
    );
    expect(afterExpiryBad.status).toBe(401);
    expect(failCount).toBe(1);
    expect(lockedUntil).toBeNull();
  });

  it("does not reset failedAttempts when re-issuing challengeToken after 4 failed /2fa/verify attempts", async () => {
    mocks.getSessionCookie.mockResolvedValue(null);
    const encSecret = encryptTotpSecret(KNOWN_SECRET, USER_ID);

    let failCount = 0;
    let lockedUntil: Date | null = null;
    mocks.userFindUnique.mockImplementation(async () => ({
      id: USER_ID,
      email: "admin@krinnt.local",
      branchId: BRANCH_ID,
      isActive: true,
      lockedUntil,
      failedAttempts: failCount,
      passwordHash: "hash",
      twoFactorEnabled: true,
      twoFactorSecretEnc: encSecret,
      twoFactorBackupCodesHash: [],
      role: { name: "ADMIN" },
    }));
    mocks.userUpdate.mockImplementation(
      async (args: { data?: { failedAttempts?: unknown; lockedUntil?: Date | null } }) => {
        const data = args?.data ?? {};
        if (typeof data.failedAttempts === "number") {
          failCount = data.failedAttempts;
        } else if (
          data.failedAttempts &&
          typeof data.failedAttempts === "object" &&
          "increment" in data.failedAttempts
        ) {
          failCount += Number((data.failedAttempts as { increment: number }).increment);
        }
        if ("lockedUntil" in data) {
          lockedUntil = data.lockedUntil ?? null;
        }
        return { failedAttempts: failCount };
      },
    );

    const ch1Res = await adminLoginPOST(
      new Request("http://localhost/api/auth/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@krinnt.local", password: "Password@123" }),
      }),
    );
    const { challengeToken: ch1 } = (await ch1Res.json()) as { challengeToken: string };

    for (let i = 1; i <= 4; i += 1) {
      const bad = await verifyPOST(
        new Request("http://localhost/api/auth/2fa/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ challengeToken: ch1, code: "000000" }),
        }),
      );
      expect(bad.status).toBe(401);
      expect(failCount).toBe(i);
    }

    // Re-issuing a challengeToken must NOT reset failedAttempts
    const ch2Res = await adminLoginPOST(
      new Request("http://localhost/api/auth/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@krinnt.local", password: "Password@123" }),
      }),
    );
    expect(ch2Res.status).toBe(200);
    const { challengeToken: ch2 } = (await ch2Res.json()) as { challengeToken: string };
    expect(failCount).toBe(4);
    expect(lockedUntil).toBeNull();

    // 5th failed attempt on the new challenge triggers lockout
    const fifthBad = await verifyPOST(
      new Request("http://localhost/api/auth/2fa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challengeToken: ch2, code: "000000" }),
      }),
    );
    expect(fifthBad.status).toBe(401);
    expect(failCount).toBe(5);
    expect(lockedUntil).toBeInstanceOf(Date);

    // Subsequent attempt returns 423 Locked
    const lockedRes = await verifyPOST(
      new Request("http://localhost/api/auth/2fa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challengeToken: ch2, code: generateTotp(KNOWN_SECRET) }),
      }),
    );
    expect(lockedRes.status).toBe(423);
  });
});
