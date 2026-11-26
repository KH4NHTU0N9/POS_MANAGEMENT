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

