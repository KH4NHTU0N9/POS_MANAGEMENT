import { Role } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import {
  ALL_PERMISSIONS,
  DEFAULT_ROLE_PERMISSIONS,
  LOCKED_ADMIN_PERMISSIONS,
  PERMISSION_CATALOG,
  ROLE_NAMES,
  invalidateRbacCache,
  isValidPermissionCode,
  resolveRolePermissionsMatrix,
  type Permission,
  type RoleName,
} from "@/lib/auth/rbac";
import { parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const RoleEnum = z.enum(ROLE_NAMES);
const PermissionSchema = z.string().refine((code) => isValidPermissionCode(code), {
  message: "Mã quyền không hợp lệ",
});

const PatchSchema = z.union([
  z.object({
    resetToDefault: z.literal(true),
    role: RoleEnum.optional(),
  }),
  z.object({
    role: RoleEnum,
    permissions: z.array(PermissionSchema),
  }),
  z.object({
    matrix: z.record(RoleEnum, z.array(PermissionSchema)),
  }),
]);

function serializeMatrix(
  matrix: Record<Role, ReadonlySet<Permission>>,
): Record<RoleName, Permission[]> {
  return {
    ADMIN: [...matrix.ADMIN],
    MANAGER: [...matrix.MANAGER],
    CASHIER: [...matrix.CASHIER],
    WAITER: [...matrix.WAITER],
    CHEF: [...matrix.CHEF],
  };
}

export async function GET() {
  const guard = await requirePermission("admin.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  if (guard.auth.role !== Role.ADMIN) {
    return Response.json(
      {
        error: "Chỉ Quản trị viên HQ (ADMIN) mới được xem ma trận phân quyền.",
        code: "HQ_ADMIN_ONLY",
      },
      { status: 403 },
    );
  }

  const matrix = await resolveRolePermissionsMatrix();

  return Response.json({
    roles: ROLE_NAMES,
    permissions: PERMISSION_CATALOG,
    matrix: serializeMatrix(matrix),
    lockedAdminPermissions: LOCKED_ADMIN_PERMISSIONS,
    defaultMatrix: DEFAULT_ROLE_PERMISSIONS,
  });
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("admin.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  if (guard.auth.role !== Role.ADMIN) {
    return Response.json(
      {
        error: "Chỉ Quản trị viên HQ (ADMIN) mới được chỉnh sửa ma trận phân quyền.",
        code: "HQ_ADMIN_ONLY",
      },
      { status: 403 },
    );
  }

  const parsed = await parseJsonBody(request, PatchSchema);
  if (!parsed.ok) return parsed.response;

  const updates = new Map<RoleName, Permission[]>();
  const data = parsed.data;

  if ("resetToDefault" in data) {
    const targetRoles: readonly RoleName[] = data.role ? [data.role] : ROLE_NAMES;
    for (const r of targetRoles) {
      updates.set(r, [...DEFAULT_ROLE_PERMISSIONS[r]]);
    }
  } else if ("role" in data) {
    const uniquePerms = [...new Set(data.permissions)] as Permission[];
    updates.set(data.role, uniquePerms);
  } else {
    for (const [roleKey, perms] of Object.entries(data.matrix)) {
      if (ROLE_NAMES.includes(roleKey as RoleName) && Array.isArray(perms)) {
        updates.set(roleKey as RoleName, [...new Set(perms)] as Permission[]);
      }
    }
  }

  if (updates.size === 0) {
    return Response.json({ error: "Không có thay đổi phân quyền hợp lệ." }, { status: 400 });
  }

  const adminNextPerms = updates.get("ADMIN");
  if (adminNextPerms) {
    const adminSet = new Set<string>(adminNextPerms);
    const missingLocked = LOCKED_ADMIN_PERMISSIONS.filter((p) => !adminSet.has(p));
    if (missingLocked.length > 0) {
      return Response.json(
        {
          error:
            "Không thể gỡ bỏ quyền quản trị cốt lõi khỏi vai trò ADMIN để tránh tự khóa hệ thống.",
          code: "ADMIN_CORE_PERMISSION_LOCKED",
          lockedPermissions: missingLocked,
        },
        { status: 400 },
      );
    }
  }

  const ip = getClientIp(request);
  const oldMatrix = serializeMatrix(await resolveRolePermissionsMatrix());

  await prisma.$transaction(async (tx) => {
    const permissionIdByCode = new Map<string, string>();
    for (const code of ALL_PERMISSIONS) {
      const perm = await tx.permission.upsert({
        where: { code },
        update: {},
        create: { code },
      });
      permissionIdByCode.set(code, perm.id);
    }

    for (const [roleName, perms] of updates.entries()) {
      const userRole = await tx.userRole.upsert({
        where: { name: roleName },
        update: {},
        create: { name: roleName },
      });

      await tx.rolePermission.deleteMany({
        where: { roleId: userRole.id },
      });

      const links = perms
        .map((code) => permissionIdByCode.get(code))
        .filter((permissionId): permissionId is string => Boolean(permissionId))
        .map((permissionId) => ({
          roleId: userRole.id,
          permissionId,
        }));

      if (links.length > 0) {
        await tx.rolePermission.createMany({
          data: links,
          skipDuplicates: true,
        });
      }
    }

    const newSnapshot: Record<string, Permission[]> = { ...oldMatrix };
    for (const [roleName, perms] of updates.entries()) {
      newSnapshot[roleName] = perms;
    }

    await tx.auditLog.create({
      data: {
        branchId: guard.auth.branchId ?? undefined,
        userId: guard.auth.userId,
        action: "rbac.roles.update",
        entity: "UserRole",
        entityId: [...updates.keys()].join(","),
        oldValue: oldMatrix,
        newValue: newSnapshot,
        ipAddress: ip,
      },
    });
  });

  invalidateRbacCache();
  const refreshedMatrix = await resolveRolePermissionsMatrix();

  return Response.json({
    ok: true,
    matrix: serializeMatrix(refreshedMatrix),
  });
}
