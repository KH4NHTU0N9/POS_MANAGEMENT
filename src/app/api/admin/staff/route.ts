import { Role } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { hashPassword } from "@/lib/auth/password";
import {
  canAssignRole,
  isBranchScopeAllowed,
  validatePasswordPolicy,
  validatePinPolicy,
} from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { parseRole } from "@/lib/auth/roles";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  parseTake,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const NullableEmailSchema = z
  .union([z.literal(""), z.string().trim().email("Email không hợp lệ").max(120)])
  .nullable()
  .optional();

const OptionalPinSchema = z.union([z.literal(""), z.string().trim().min(1).max(32)]).optional();

const OptionalPasswordSchema = z.union([z.literal(""), z.string().min(1).max(128)]).optional();

const NullableBranchIdSchema = z
  .union([z.literal(""), z.string().trim().min(1)])
  .nullable()
  .optional();

const CreateStaffSchema = z
  .object({
    name: z.string().trim().max(120).optional(),
    phone: z.string().trim().min(6, "Số điện thoại tối thiểu 6 ký tự").max(20),
    email: NullableEmailSchema,
    roleName: z.string().trim().min(1).optional(),
    role: z.string().trim().min(1).optional(),
    pin: OptionalPinSchema,
    password: OptionalPasswordSchema,
    branchId: NullableBranchIdSchema,
    isActive: z.boolean().optional(),
  })
  .refine((d) => Boolean(d.roleName || d.role), {
    message: "Vai trò (roleName hoặc role) là bắt buộc",
    path: ["roleName"],
  })
  .refine((d) => Boolean((d.pin && d.pin.length > 0) || (d.password && d.password.length > 0)), {
    message: "Cần cung cấp mã PIN hoặc mật khẩu",
    path: ["pin"],
  });

const UpdateStaffSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().max(120).optional(),
  phone: z.string().trim().min(6, "Số điện thoại tối thiểu 6 ký tự").max(20).optional(),
  email: NullableEmailSchema,
  roleName: z.string().trim().min(1).optional(),
  role: z.string().trim().min(1).optional(),
  pin: OptionalPinSchema,
  password: OptionalPasswordSchema,
  isActive: z.boolean().optional(),
  unlock: z.boolean().optional(),
  branchId: NullableBranchIdSchema,
});

const DeleteStaffSchema = z.object({
  id: z.string().trim().min(1),
});

const STAFF_SELECT = {
  id: true,
  name: true,
  phone: true,
  email: true,
  roleId: true,
  branchId: true,
  isActive: true,
  lockedUntil: true,
  passcode: true,
  passwordHash: true,
  role: { select: { name: true } },
} as const;

function serializeStaff(u: {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  roleId: string;
  branchId: string | null;
  isActive: boolean;
  lockedUntil: Date | null;
  passcode: string | null;
  passwordHash: string | null;
  role: { name: string };
}) {
  return {
    id: u.id,
    name: u.name,
    phone: u.phone,
    email: u.email,
    role: u.role.name,
    roleId: u.roleId,
    branchId: u.branchId,
    isActive: u.isActive,
    lockedUntil: u.lockedUntil ? u.lockedUntil.toISOString() : null,
    hasPassword: Boolean(u.passwordHash),
    hasPin: Boolean(u.passcode),
  };
}

export async function GET(request: Request) {
  const guard = await requirePermission("staff.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  try {
    const take = parseTake(request);
    const url = new URL(request.url);
    const requestedBranchId = url.searchParams.get("branchId")?.trim() || null;

    if (
      requestedBranchId &&
      !isBranchScopeAllowed({
        role: auth.role,
        userBranchId: auth.branchId,
        requestedBranchId,
      })
    ) {
      return Response.json({ error: "Branch access denied" }, { status: 403 });
    }

    if (!auth.branchId && auth.role !== Role.ADMIN) {
      return Response.json({ error: "Branch not selected" }, { status: 400 });
    }

    const effectiveBranchId = auth.branchId ?? requestedBranchId;
    const where = effectiveBranchId ? { branchId: effectiveBranchId } : {};

    const users = await prisma.user.findMany({
      where,
      select: STAFF_SELECT,
      orderBy: { phone: "asc" },
      take,
    });

    return Response.json({
      users: users.map(serializeStaff),
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.staff.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("staff.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, CreateStaffSchema);
  if (!parsed.ok) return parsed.response;

  const rawRole = (parsed.data.roleName ?? parsed.data.role ?? "").toUpperCase();
  const targetRole = parseRole(rawRole);
  if (!targetRole) {
    return Response.json({ error: "Vai trò không hợp lệ" }, { status: 400 });
  }

  if (!canAssignRole(auth.role, targetRole)) {
    return Response.json(
      { error: "Bạn không có quyền tạo nhân viên với vai trò này" },
      { status: 403 },
    );
  }

  const requestedBranchId =
    parsed.data.branchId && parsed.data.branchId.length > 0 ? parsed.data.branchId : null;
  if (
    requestedBranchId &&
    !isBranchScopeAllowed({
      role: auth.role,
      userBranchId: auth.branchId,
      requestedBranchId,
    })
  ) {
    return Response.json({ error: "Branch access denied" }, { status: 403 });
  }

  const targetBranchId = auth.branchId ?? requestedBranchId;
  if (!targetBranchId && targetRole !== Role.ADMIN) {
    return Response.json({ error: "Branch not selected" }, { status: 400 });
  }

  const cleanPin = parsed.data.pin && parsed.data.pin.length > 0 ? parsed.data.pin : undefined;
  const cleanPassword =
    parsed.data.password && parsed.data.password.length > 0 ? parsed.data.password : undefined;

  if ((targetRole === Role.ADMIN || targetRole === Role.MANAGER) && !cleanPassword) {
    return Response.json(
      { error: "Tài khoản Quản trị/Quản lý bắt buộc phải có mật khẩu đăng nhập" },
      { status: 400 },
    );
  }

  if (cleanPin !== undefined) {
    const pinCheck = validatePinPolicy(cleanPin);
    if (!pinCheck.ok) {
      return Response.json({ error: pinCheck.error }, { status: 400 });
    }
  }

  if (cleanPassword !== undefined) {
    const pwCheck = validatePasswordPolicy(cleanPassword, targetRole);
    if (!pwCheck.ok) {
      return Response.json({ error: pwCheck.error }, { status: 400 });
    }
  }

  const ipAddress = getClientIp(request);

  try {
    // Perform CPU-bound bcrypt hashing outside the DB transaction
    const [passcodeHash, passwordHash] = await Promise.all([
      cleanPin ? hashPassword(cleanPin) : Promise.resolve(null),
      cleanPassword ? hashPassword(cleanPassword) : Promise.resolve(null),
    ]);

    const normalizedEmail =
      parsed.data.email && parsed.data.email.length > 0
        ? parsed.data.email.toLowerCase()
        : null;

    const user = await prisma.$transaction(async (tx) => {
      if (targetBranchId) {
        const branch = await tx.branch.findUnique({
          where: { id: targetBranchId },
          select: { id: true, isActive: true },
        });
        if (!branch) {
          throw new ApiHttpError(404, "Không tìm thấy chi nhánh");
        }
        if (!branch.isActive) {
          throw new ApiHttpError(400, "Không thể thêm nhân viên vào chi nhánh đã ngừng hoạt động");
        }
      }

      const roleRecord = await tx.userRole.findUnique({
        where: { name: targetRole },
        select: { id: true, name: true },
      });
      if (!roleRecord) {
        throw new ApiHttpError(400, "Vai trò chưa được khởi tạo trong hệ thống");
      }

      const created = await tx.user.create({
        data: {
          name: parsed.data.name ?? "",
          phone: parsed.data.phone,
          email: normalizedEmail,
          roleId: roleRecord.id,
          passcode: passcodeHash,
          passwordHash,
          branchId: targetBranchId,
          isActive: parsed.data.isActive ?? true,
          pinChangedAt: passcodeHash ? new Date() : null,
        },
        select: STAFF_SELECT,
      });

      const flattened = serializeStaff(created);

      await tx.auditLog.create({
        data: {
          branchId: targetBranchId,
          userId: auth.userId,
          action: "staff.create",
          entity: "User",
          entityId: created.id,
          newValue: toAuditJson(flattened),
          ipAddress,
        },
      });

      return flattened;
    });

    return Response.json({ user }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.staff.POST");
  }
}

