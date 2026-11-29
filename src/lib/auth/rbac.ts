import type { Role } from "@prisma/client";
import {
  ALL_PERMISSIONS,
  ALL_PERMISSION_SET,
  DEFAULT_ROLE_PERMISSIONS,
  LOCKED_ADMIN_PERMISSIONS,
  PERMISSION_CATALOG,
  PERMISSION_GROUPS,
  ROLE_DISPLAY_NAMES,
  ROLE_NAMES,
  isValidPermissionCode,
  type Permission,
  type PermissionCatalogItem,
  type PermissionGroup,
  type RoleName,
} from "@/lib/auth/rbac-catalog";

export {
  ALL_PERMISSIONS,
  ALL_PERMISSION_SET,
  DEFAULT_ROLE_PERMISSIONS,
  LOCKED_ADMIN_PERMISSIONS,
  PERMISSION_CATALOG,
  PERMISSION_GROUPS,
  ROLE_DISPLAY_NAMES,
  ROLE_NAMES,
  isValidPermissionCode,
  type Permission,
  type PermissionCatalogItem,
  type PermissionGroup,
  type RoleName,
};

export type RolePermissionMatrix = Record<Role, ReadonlySet<Permission>>;

const RBAC_CACHE_TTL_MS = 15_000;
const RBAC_FALLBACK_TTL_MS = 5_000;

type RbacCacheEntry = {
  matrix: RolePermissionMatrix;
  expiresAt: number;
  source: "db" | "fallback";
};

const globalRbac = globalThis as typeof globalThis & {
  __posRbacCache?: RbacCacheEntry;
  __posRbacInFlight?: Promise<RolePermissionMatrix>;
  __posRbacEpoch?: number;
};

function buildDefaultMatrix(): RolePermissionMatrix {
  return {
    ADMIN: new Set<Permission>(DEFAULT_ROLE_PERMISSIONS.ADMIN),
    MANAGER: new Set<Permission>(DEFAULT_ROLE_PERMISSIONS.MANAGER),
    CASHIER: new Set<Permission>(DEFAULT_ROLE_PERMISSIONS.CASHIER),
    WAITER: new Set<Permission>(DEFAULT_ROLE_PERMISSIONS.WAITER),
    CHEF: new Set<Permission>(DEFAULT_ROLE_PERMISSIONS.CHEF),
  };
}

const defaultRolePermissionSets: RolePermissionMatrix = buildDefaultMatrix();

function isValidRoleName(name: string): name is Role {
  return name === "ADMIN" || name === "MANAGER" || name === "CASHIER" || name === "WAITER" || name === "CHEF";
}

/**
 * Synchronous RBAC check against canonical defaults (kept for existing sync callers & unit tests).
 */
export function can(role: Role, permission: Permission): boolean {
  return defaultRolePermissionSets[role]?.has(permission) ?? false;
}

/**
 * Synchronous RBAC listing against canonical defaults (kept for existing sync callers & unit tests).
 */
export function listPermissions(role: Role): Permission[] {
  const set = defaultRolePermissionSets[role];
  return set ? [...set] : [];
}

export function canWithMatrix(
  role: Role,
  permission: Permission,
  matrix?: RolePermissionMatrix,
): boolean {
  const source = matrix ?? defaultRolePermissionSets;
  return source[role]?.has(permission) ?? false;
}

export function invalidateRbacCache(): void {
  globalRbac.__posRbacEpoch = (globalRbac.__posRbacEpoch ?? 0) + 1;
  delete globalRbac.__posRbacCache;
  delete globalRbac.__posRbacInFlight;
}

export async function resolveRolePermissionsMatrix(): Promise<RolePermissionMatrix> {
  const cached = globalRbac.__posRbacCache;
  if (cached && Date.now() < cached.expiresAt) {
    return cached.matrix;
  }

  if (globalRbac.__posRbacInFlight) {
    return globalRbac.__posRbacInFlight;
  }

  const startEpoch = globalRbac.__posRbacEpoch ?? 0;
  let promise: Promise<RolePermissionMatrix> | null = null;
  promise = (async (): Promise<RolePermissionMatrix> => {
    try {
      const { prisma } = await import("@/lib/db");
      const permCount = await prisma.permission.count();
      if (permCount === 0) {
        const fallback = buildDefaultMatrix();
        if ((globalRbac.__posRbacEpoch ?? 0) === startEpoch) {
          globalRbac.__posRbacCache = {
            matrix: fallback,
            expiresAt: Date.now() + RBAC_FALLBACK_TTL_MS,
            source: "fallback",
          };
        }
        return fallback;
      }

      const userRoles = await prisma.userRole.findMany({
        select: {
          name: true,
          permissions: {
            select: {
              permission: {
                select: { code: true },
              },
            },
          },
        },
      });

      const matrix = buildDefaultMatrix();
      for (const ur of userRoles) {
        if (!isValidRoleName(ur.name)) continue;
        const roleSet = new Set<Permission>();
        for (const link of ur.permissions) {
          const code = link.permission?.code;
          if (typeof code === "string" && isValidPermissionCode(code)) {
            roleSet.add(code);
          }
        }
        if (ur.name === "ADMIN") {
          for (const locked of LOCKED_ADMIN_PERMISSIONS) {
            roleSet.add(locked);
          }
        }
        matrix[ur.name] = roleSet;
      }

      if ((globalRbac.__posRbacEpoch ?? 0) === startEpoch) {
        globalRbac.__posRbacCache = {
          matrix,
          expiresAt: Date.now() + RBAC_CACHE_TTL_MS,
          source: "db",
        };
      }
      return matrix;
    } catch {
      const fallback = buildDefaultMatrix();
      if ((globalRbac.__posRbacEpoch ?? 0) === startEpoch) {
        globalRbac.__posRbacCache = {
          matrix: fallback,
          expiresAt: Date.now() + RBAC_FALLBACK_TTL_MS,
          source: "fallback",
        };
      }
      return fallback;
    } finally {
      if (globalRbac.__posRbacInFlight === promise) {
        delete globalRbac.__posRbacInFlight;
      }
    }
  })();

  globalRbac.__posRbacInFlight = promise;
  return promise;
}

export async function canAsync(role: Role, permission: Permission): Promise<boolean> {
  const matrix = await resolveRolePermissionsMatrix();
  return canWithMatrix(role, permission, matrix);
}

export async function listPermissionsAsync(role: Role): Promise<Permission[]> {
  const matrix = await resolveRolePermissionsMatrix();
  const set = matrix[role];
  return set ? [...set] : [];
}

export async function resolvePermissionsForRole(role: Role): Promise<Permission[]> {
  return listPermissionsAsync(role);
}
