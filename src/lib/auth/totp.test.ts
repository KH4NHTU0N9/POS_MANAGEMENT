import { describe, expect, it } from "vitest";
import {
  buildOtpAuthUri,
  computeHotp,
  consumeBackupCode,
  consumeChallengeJti,
  decodeBase32,
  encodeBase32,
  encryptTotpSecret,
  decryptTotpSecret,
  generateBackupCodes,
  generateTotp,
  generateTotpQrDataUrl,
  generateTotpSecret,
  hashBackupCode,
  hashBackupCodes,
  isChallengeJtiConsumed,
  resetUsedChallengeJtis,
  signTwoFactorChallengeToken,
  verifyTotp,
  verifyTwoFactorChallengeToken,
} from "@/lib/auth/totp";
import { verifySessionToken } from "@/lib/auth/jwt";

describe("2FA TOTP & Crypto Library (totp.ts)", () => {
  it("encodes and decodes RFC 4648 Base32 vectors accurately", () => {
    expect(encodeBase32(Buffer.from("12345678901234567890", "ascii"))).toBe(
      "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
    );
    expect(decodeBase32("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ").toString("ascii")).toBe(
      "12345678901234567890",
    );
    expect(decodeBase32("gezd-gnbv gy3t qojq====").toString("ascii")).toBe("1234567890");
    expect(() => decodeBase32("INVALID!10")).toThrow(/Invalid Base32/i);
  });

  it("matches RFC 6238 SHA-1 TOTP test vectors", () => {
    const rfcSecret = encodeBase32(Buffer.from("12345678901234567890", "ascii"));
    // RFC 6238 Appendix B: SHA-1 8-digit vectors at t=59 (step=1) and t=1111111109 (step=37037036)
    expect(computeHotp(rfcSecret, 1, 8)).toBe("94287082");
    expect(generateTotp(rfcSecret, 59_000, 30, 8)).toBe("94287082");
    expect(generateTotp(rfcSecret, 59_000, 30, 6)).toBe("287082");

    expect(computeHotp(rfcSecret, 37037036, 8)).toBe("07081804");
    expect(generateTotp(rfcSecret, 1111111109_000, 30, 6)).toBe("081804");
  });

  it("verifies TOTP codes within ±1 step window and rejects ±2 steps or malformed codes", () => {
    const secret = generateTotpSecret();
    const baseTime = 1_750_000_000_000;
    const currentCode = generateTotp(secret, baseTime);
    const prevStepCode = generateTotp(secret, baseTime - 30_000);
    const nextStepCode = generateTotp(secret, baseTime + 30_000);
    const twoStepsBackCode = generateTotp(secret, baseTime - 60_000);
    const twoStepsForwardCode = generateTotp(secret, baseTime + 60_000);

    expect(verifyTotp(secret, currentCode, { timestampMs: baseTime })).toBe(true);
    expect(verifyTotp(secret, prevStepCode, { timestampMs: baseTime })).toBe(true);
    expect(verifyTotp(secret, nextStepCode, { timestampMs: baseTime })).toBe(true);

    expect(verifyTotp(secret, twoStepsBackCode, { timestampMs: baseTime })).toBe(false);
    expect(verifyTotp(secret, twoStepsForwardCode, { timestampMs: baseTime })).toBe(false);
    expect(verifyTotp(secret, "abcdef", { timestampMs: baseTime })).toBe(false);
    expect(verifyTotp(secret, "12345", { timestampMs: baseTime })).toBe(false);
  });

  it("builds otpauth:// URI and generates PNG QR data URL", async () => {
    const secret = "JBSWY3DPEHPK3PXP";
    const uri = buildOtpAuthUri({
      secret,
      accountName: "admin@krinnt.local",
      issuer: "POSmangement",
    });
    expect(uri).toContain("otpauth://totp/");
    expect(uri).toContain(`secret=${secret}`);
    expect(uri).toContain("issuer=POSmangement");

    const dataUrl = await generateTotpQrDataUrl(uri);
    expect(dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(dataUrl.length).toBeGreaterThan(100);
  });

  it("encrypts and decrypts TOTP secrets with AES-256-GCM and AAD verification", () => {
    const secret = generateTotpSecret();
    const enc1 = encryptTotpSecret(secret, "user-1");
    const enc2 = encryptTotpSecret(secret, "user-1");

    expect(enc1).not.toBe(enc2); // unique random IVs
    expect(decryptTotpSecret(enc1, "user-1")).toBe(secret);

    // Wrong AAD (e.g., transplanted to another user) must fail authentication
    expect(() => decryptTotpSecret(enc1, "user-2")).toThrow();

    // Tampered ciphertext/tag must fail authentication
    const parts = enc1.split(":");
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3]}x`;
    expect(() => decryptTotpSecret(tampered, "user-1")).toThrow();
  });

  it("generates, hashes, and consumes one-time backup codes securely", () => {
    const codes = generateBackupCodes(8);
    expect(codes).toHaveLength(8);
    for (const c of codes) {
      expect(c).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    }

    const hashes = hashBackupCodes(codes);
    expect(hashes).toHaveLength(8);
    expect(hashBackupCode(codes[0]!.toLowerCase().replace("-", " "))).toBe(hashes[0]);

    const firstUse = consumeBackupCode(codes[2]!, hashes);
    expect(firstUse.matched).toBe(true);
    expect(firstUse.remainingHashes).toHaveLength(7);

    // Replay of consumed backup code fails
    const secondUse = consumeBackupCode(codes[2]!, firstUse.remainingHashes);
    expect(secondUse.matched).toBe(false);
    expect(secondUse.remainingHashes).toHaveLength(7);

    const wrongUse = consumeBackupCode("XXXX-YYYY", hashes);
    expect(wrongUse.matched).toBe(false);
  });

  it("signs 2FA challenge tokens rejected by session verifier and tracks single-use JTI", async () => {
    resetUsedChallengeJtis();
    const challengeToken = await signTwoFactorChallengeToken(
      {
        sub: "user-123",
        jti: "challenge-jti-1",
        branchId: null,
        role: "ADMIN",
      },
      300,
    );

    const verified = await verifyTwoFactorChallengeToken(challengeToken);
    expect(verified.sub).toBe("user-123");
    expect(verified.jti).toBe("challenge-jti-1");

    // Distinct audience prevents challengeToken from being accepted as a session JWT
    await expect(verifySessionToken(challengeToken)).rejects.toThrow();

    expect(isChallengeJtiConsumed("challenge-jti-1")).toBe(false);
    expect(consumeChallengeJti("challenge-jti-1")).toBe(true);
    expect(isChallengeJtiConsumed("challenge-jti-1")).toBe(true);
    expect(consumeChallengeJti("challenge-jti-1")).toBe(false);
  });
});
