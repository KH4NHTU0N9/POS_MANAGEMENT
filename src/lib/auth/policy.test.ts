import { describe, expect, it } from "vitest";
import { Role } from "@prisma/client";
import {
  canApproveOverride,
  canAssignRole,
  canLoginAdminChannel,
  canLoginPosChannel,
  isBranchScopeAllowed,
  isWeakPin,
  sanitizeNextPath,
  validatePasswordPolicy,
  validatePinPolicy,
} from "@/lib/auth/policy";

describe("auth policy", () => {
  it("allows only admin/manager for admin channel", () => {
    expect(canLoginAdminChannel(Role.ADMIN)).toBe(true);
    expect(canLoginAdminChannel(Role.MANAGER)).toBe(true);
    expect(canLoginAdminChannel(Role.CASHIER)).toBe(false);
    expect(canLoginAdminChannel(Role.WAITER)).toBe(false);
    expect(canLoginAdminChannel(Role.CHEF)).toBe(false);
  });

  it("blocks ADMIN/MANAGER from PIN-only pos channel and allows operational roles only", () => {
    expect(canLoginPosChannel(Role.ADMIN)).toBe(false);
    expect(canLoginPosChannel(Role.MANAGER)).toBe(false);
    expect(canLoginPosChannel(Role.CASHIER)).toBe(true);
    expect(canLoginPosChannel(Role.WAITER)).toBe(true);
    expect(canLoginPosChannel(Role.CHEF)).toBe(true);
  });

  it("allows only ADMIN/MANAGER to approve supervisor overrides", () => {
    expect(canApproveOverride(Role.ADMIN)).toBe(true);
    expect(canApproveOverride(Role.MANAGER)).toBe(true);
    expect(canApproveOverride(Role.CASHIER)).toBe(false);
    expect(canApproveOverride(Role.WAITER)).toBe(false);
    expect(canApproveOverride(Role.CHEF)).toBe(false);
  });

  it("rejects common, repetitive, and sequential weak PINs", () => {
    for (const weak of [
      "0000",
      "1111",
      "1234",
      "000000",
      "111111",
      "777777",
      "123456",
      "654321",
      "012345",
      "987654",
      "234567",
      "121212",
      "123123",
      "001234",
      "998765",
    ]) {
      expect(isWeakPin(weak), `expected ${weak} to be flagged weak`).toBe(true);
    }

    for (const strong of ["246890", "258091", "135790", "468020", "357910", "839204", "49281736"]) {
      expect(isWeakPin(strong), `expected ${strong} to be accepted`).toBe(false);
    }
  });

  it("enforces 6-16 numeric digit non-weak PIN policy", () => {
    expect(validatePinPolicy("1234").ok).toBe(false);
    expect(validatePinPolicy("83920").ok).toBe(false); // 5 digits
    expect(validatePinPolicy("83920a").ok).toBe(false); // non-digit
    expect(validatePinPolicy("12345678901234567").ok).toBe(false); // 17 digits
    expect(validatePinPolicy("123456").ok).toBe(false); // sequential weak
    expect(validatePinPolicy("654321").ok).toBe(false); // descending weak
    expect(validatePinPolicy("111111").ok).toBe(false); // repeated weak
    expect(validatePinPolicy("000000").ok).toBe(false); // all-zero weak

    expect(validatePinPolicy("246890")).toEqual({ ok: true });
    expect(validatePinPolicy("83920419")).toEqual({ ok: true });
  });

  it("enforces 12-char password minimum for ADMIN/MANAGER and 8-char for other roles", () => {
    // Privileged roles require >= 12 characters
    expect(validatePasswordPolicy("Admin@12345", Role.ADMIN).ok).toBe(false); // 11 chars
    expect(validatePasswordPolicy("Manager@123", Role.MANAGER).ok).toBe(false); // 11 chars
    expect(validatePasswordPolicy("            ", Role.ADMIN).ok).toBe(false); // whitespace-only
    expect(validatePasswordPolicy("Admin@123456", Role.ADMIN)).toEqual({ ok: true }); // 12 chars
    expect(validatePasswordPolicy("Manager@1234", Role.MANAGER)).toEqual({ ok: true }); // 12 chars

    // Non-privileged roles / unspecified require >= 8 characters
    expect(validatePasswordPolicy("Pass123", Role.CASHIER).ok).toBe(false); // 7 chars
    expect(validatePasswordPolicy("Pass1234", Role.CASHIER)).toEqual({ ok: true }); // 8 chars
    expect(validatePasswordPolicy("Pass1234")).toEqual({ ok: true });

    // Max 128 characters
    expect(validatePasswordPolicy("a".repeat(129), Role.ADMIN).ok).toBe(false);
    expect(validatePasswordPolicy("a".repeat(128), Role.ADMIN)).toEqual({ ok: true });
  });

  it("enforces branch scope by user binding and admin role", () => {
    expect(isBranchScopeAllowed({ userBranchId: "b1", requestedBranchId: "b1" })).toBe(true);
    expect(isBranchScopeAllowed({ userBranchId: "b1", requestedBranchId: "b2" })).toBe(false);
    expect(isBranchScopeAllowed({ userBranchId: "b1", requestedBranchId: null })).toBe(true);

    // When userBranchId is null, ONLY Role.ADMIN may select an arbitrary requestedBranchId
    expect(
      isBranchScopeAllowed({ role: Role.ADMIN, userBranchId: null, requestedBranchId: "b2" }),
    ).toBe(true);
    expect(
      isBranchScopeAllowed({ role: Role.MANAGER, userBranchId: null, requestedBranchId: "b2" }),
    ).toBe(false);
    expect(
      isBranchScopeAllowed({ role: Role.CASHIER, userBranchId: null, requestedBranchId: "b2" }),
    ).toBe(false);
    expect(isBranchScopeAllowed({ userBranchId: null, requestedBranchId: "b2" })).toBe(false);
  });

  it("enforces role assignment privilege boundaries", () => {
    expect(canAssignRole(Role.ADMIN, Role.ADMIN)).toBe(true);
    expect(canAssignRole(Role.ADMIN, Role.MANAGER)).toBe(true);
    expect(canAssignRole(Role.ADMIN, Role.CASHIER)).toBe(true);
    expect(canAssignRole(Role.ADMIN, Role.WAITER)).toBe(true);
    expect(canAssignRole(Role.ADMIN, Role.CHEF)).toBe(true);

    expect(canAssignRole(Role.MANAGER, Role.ADMIN)).toBe(false);
    expect(canAssignRole(Role.MANAGER, Role.MANAGER)).toBe(false);
    expect(canAssignRole(Role.MANAGER, Role.CASHIER)).toBe(true);
    expect(canAssignRole(Role.MANAGER, Role.WAITER)).toBe(true);
    expect(canAssignRole(Role.MANAGER, Role.CHEF)).toBe(true);

    expect(canAssignRole(Role.CASHIER, Role.WAITER)).toBe(false);
    expect(canAssignRole(Role.WAITER, Role.CHEF)).toBe(false);
    expect(canAssignRole(Role.CHEF, Role.CHEF)).toBe(false);
  });

  it("sanitizes next path and blocks open redirects", () => {
    expect(sanitizeNextPath("/admin/orders")).toBe("/admin/orders");
    expect(sanitizeNextPath("/admin/inventory?tab=low#top")).toBe("/admin/inventory?tab=low#top");
    expect(sanitizeNextPath(null)).toBe("/admin");
    expect(sanitizeNextPath(undefined, "/pos")).toBe("/pos");
    expect(sanitizeNextPath("")).toBe("/admin");
    expect(sanitizeNextPath("https://evil.com/phish")).toBe("/admin");
    expect(sanitizeNextPath("http://evil.com")).toBe("/admin");
    expect(sanitizeNextPath("//evil.com/admin")).toBe("/admin");
    expect(sanitizeNextPath("/\\evil.com/admin")).toBe("/admin");
    expect(sanitizeNextPath("/admin\\evil")).toBe("/admin");
    expect(sanitizeNextPath("javascript:alert(1)")).toBe("/admin");
    expect(sanitizeNextPath("/admin\r\nSet-Cookie: x=1")).toBe("/admin");
  });
});
