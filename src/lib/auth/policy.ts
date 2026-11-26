import type { Role } from "@prisma/client";
export { sanitizeNextPath } from "@/lib/auth/redirect";

const ADMIN_CHANNEL_ROLES = new Set<Role>(["ADMIN", "MANAGER"]);
const POS_CHANNEL_ROLES = new Set<Role>(["CASHIER", "WAITER", "CHEF"]);
const OVERRIDE_APPROVER_ROLES = new Set<Role>(["ADMIN", "MANAGER"]);
const MANAGER_ASSIGNABLE_ROLES = new Set<Role>(["CASHIER", "WAITER", "CHEF"]);

const COMMON_WEAK_PINS = new Set<string>([
  "0000",
  "1111",
  "2222",
  "3333",
  "4444",
  "5555",
  "6666",
  "7777",
  "8888",
  "9999",
  "1234",
  "4321",
  "1212",
  "1122",
  "2020",
  "2024",
  "2025",
  "2026",
  "000000",
  "111111",
  "222222",
  "333333",
  "444444",
  "555555",
  "666666",
  "777777",
  "888888",
  "999999",
  "012345",
  "123456",
  "234567",
  "345678",
  "456789",
  "543210",
  "654321",
  "765432",
  "876543",
  "987654",
  "123123",
  "112233",
  "121212",
  "111222",
  "000111",
  "123321",
  "102030",
  "159753",
  "258000",
]);

export type PolicyValidationResult = { ok: true } | { ok: false; error: string };

export function canLoginAdminChannel(role: Role): boolean {
  return ADMIN_CHANNEL_ROLES.has(role);
}

/**
 * Only operational front-of-house / kitchen roles may authenticate via PIN on POS channel.
 * Privileged ADMIN and MANAGER accounts must use password-authenticated Admin channel.
 */
export function canLoginPosChannel(role: Role): boolean {
  return POS_CHANNEL_ROLES.has(role);
}

export function canApproveOverride(role: Role): boolean {
  return OVERRIDE_APPROVER_ROLES.has(role);
}

export function isBranchScopeAllowed(input: {
  role?: Role;
  userBranchId: string | null;
  requestedBranchId: string | null;
}): boolean {
  if (!input.requestedBranchId) return true;
  if (input.userBranchId === null) {
    return input.role === "ADMIN";
  }
  return input.userBranchId === input.requestedBranchId;
}

export function canAssignRole(actorRole: Role, targetRole: Role): boolean {
  if (actorRole === "ADMIN") return true;
  if (actorRole === "MANAGER") return MANAGER_ASSIGNABLE_ROLES.has(targetRole);
  return false;
}

function hasSequentialDigitRun(digits: string, minRunLength = 4): boolean {
  if (digits.length < minRunLength) return false;
  let ascRun = 1;
  let descRun = 1;
  for (let i = 1; i < digits.length; i += 1) {
    const prev = digits.charCodeAt(i - 1);
    const curr = digits.charCodeAt(i);
    if (curr === prev + 1) {
      ascRun += 1;
      descRun = 1;
    } else if (curr === prev - 1) {
      descRun += 1;
      ascRun = 1;
    } else {
      ascRun = 1;
      descRun = 1;
    }
    if (ascRun >= minRunLength || descRun >= minRunLength) {
      return true;
    }
  }
  return false;
}

/**
 * Detects trivially guessable POS PINs (blocklist, all-identical digits, repeated 2-3 digit
 * blocks, or strictly ascending/descending consecutive digit sequences of length >= 4).
 */
export function isWeakPin(pin: string): boolean {
  const trimmed = pin.trim();
  if (trimmed.length === 0) return true;
  if (COMMON_WEAK_PINS.has(trimmed)) return true;
  if (/^(\d)\1+$/.test(trimmed)) return true;
  if (/^(\d{2,3})\1+$/.test(trimmed)) return true;
  if (/^\d+$/.test(trimmed) && hasSequentialDigitRun(trimmed, 4)) return true;
  return false;
}

export function validatePinPolicy(pin: string): PolicyValidationResult {
  if (typeof pin !== "string" || !/^\d{6,16}$/.test(pin)) {
    return {
      ok: false,
      error: "Mã PIN phải gồm từ 6 đến 16 chữ số (0-9).",
    };
  }
  if (isWeakPin(pin)) {
    return {
      ok: false,
      error: "Mã PIN quá yếu (không dùng số lặp lại, mẫu lặp hoặc dãy số liên tiếp).",
    };
  }
  return { ok: true };
}

export function validatePasswordPolicy(password: string, role?: Role): PolicyValidationResult {
  const isPrivileged = role === "ADMIN" || role === "MANAGER";
  const minLength = isPrivileged ? 12 : 8;

  if (typeof password !== "string" || password.trim().length === 0 || password.length < minLength) {
    return {
      ok: false,
      error: isPrivileged
        ? "Mật khẩu Quản trị/Quản lý phải có ít nhất 12 ký tự."
        : "Mật khẩu phải có ít nhất 8 ký tự.",
    };
  }
  if (password.length > 128) {
    return {
      ok: false,
      error: "Mật khẩu tối đa 128 ký tự.",
    };
  }
  return { ok: true };
}
