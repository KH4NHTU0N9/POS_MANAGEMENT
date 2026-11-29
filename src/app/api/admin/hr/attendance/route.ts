import { AttendanceMethod, AttendanceStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { getVnDateKey, toNumber } from "@/lib/format";
import { evaluateAttendanceRecord } from "@/lib/hr/attendance";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const CreateAttendanceSchema = z.object({
  branchId: z.string().uuid().optional(),
  userId: z.string().uuid(),
  workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  checkInAt: z.string().datetime().nullable().optional(),
  checkOutAt: z.string().datetime().nullable().optional(),
  shiftStartTime: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).default("08:00"),
  shiftEndTime: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).default("16:00"),
  forceHalfDay: z.boolean().optional(),
  onLeave: z.boolean().optional(),
  method: z.nativeEnum(AttendanceMethod).default(AttendanceMethod.MANUAL),
  deviceRef: z.string().trim().max(80).nullable().optional(),
  note: z.string().trim().max(250).nullable().optional(),
});

const PatchAttendanceSchema = z.object({
  id: z.string().uuid(),
  status: z.nativeEnum(AttendanceStatus).optional(),
  workUnits: z.number().min(0).max(2).optional(),
  lateMinutes: z.number().int().min(0).optional(),
  earlyLeaveMinutes: z.number().int().min(0).optional(),
  overtimeMinutes: z.number().int().min(0).optional(),
  penaltyAmount: z.number().int().min(0).optional(),
  overtimePay: z.number().int().min(0).optional(),
  note: z.string().trim().max(250).nullable().optional(),
});

export async function GET(request: Request) {
  const guard = await requirePermission("staff.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      guard.auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;

    const fromStr = url.searchParams.get("from")?.trim() || `${getVnDateKey().slice(0, 7)}-01`;
    const toStr = url.searchParams.get("to")?.trim() || getVnDateKey();
    const statusFilter = url.searchParams.get("status")?.trim() || "ALL";
    const userIdFilter = url.searchParams.get("userId")?.trim() || "";

    const where: Prisma.AttendanceLogWhereInput = {
      branchId: branchScope.branchId,
      workDate: {
        gte: new Date(`${fromStr}T00:00:00.000Z`),
        lte: new Date(`${toStr}T00:00:00.000Z`),
      },
      ...(statusFilter !== "ALL" && statusFilter in AttendanceStatus
        ? { status: statusFilter as AttendanceStatus }
        : {}),
      ...(userIdFilter ? { userId: userIdFilter } : {}),
    };

    const [logs, staff] = await Promise.all([
      prisma.attendanceLog.findMany({
        where,
        include: {
          user: {
            select: {
              id: true,
              name: true,
              phone: true,
              attendanceCode: true,
              department: true,
            },
          },
          schedule: {
            select: {
              shiftName: true,
              startTime: true,
              endTime: true,
            },
          },
        },
        orderBy: [{ workDate: "desc" }, { createdAt: "desc" }],
        take: 300,
      }),
      prisma.user.findMany({
        where: {
          isActive: true,
          OR: [{ branchId: branchScope.branchId }, { branchId: null }],
        },
        select: { id: true, name: true, phone: true, attendanceCode: true },
        orderBy: { name: "asc" },
      }),
    ]);

    let presentCount = 0;
    let lateCount = 0;
    let halfDayCount = 0;
    let totalOvertimeMinutes = 0;
    let totalPenaltyAmount = 0;

    const rows = logs.map((l) => {
      if (l.status === AttendanceStatus.PRESENT) presentCount += 1;
      if (l.lateMinutes > 0 || l.status === AttendanceStatus.LATE || l.status === AttendanceStatus.LATE_AND_EARLY) {
        lateCount += 1;
      }
      if (l.status === AttendanceStatus.HALF_DAY || toNumber(l.workUnits, 1) === 0.5) {
        halfDayCount += 1;
      }
      totalOvertimeMinutes += l.overtimeMinutes;
      totalPenaltyAmount += l.penaltyAmount;

      return {
        id: l.id,
        branchId: l.branchId,
        userId: l.userId,
        userName: l.user.name || l.user.phone,
        userPhone: l.user.phone,
        attendanceCode: l.user.attendanceCode,
        department: l.user.department,
        shiftName: l.schedule?.shiftName ?? "Ca hành chính",
        workDate: l.workDate.toISOString().slice(0, 10),
        checkInAt: l.checkInAt ? l.checkInAt.toISOString() : null,
        checkOutAt: l.checkOutAt ? l.checkOutAt.toISOString() : null,
        method: l.method,
        status: l.status,
        lateMinutes: l.lateMinutes,
        earlyLeaveMinutes: l.earlyLeaveMinutes,
        overtimeMinutes: l.overtimeMinutes,
        workUnits: toNumber(l.workUnits, 1),
        penaltyAmount: l.penaltyAmount,
        overtimePay: l.overtimePay,
        deviceRef: l.deviceRef,
        note: l.note,
      };
    });

    return Response.json({
      rows,
      staff: staff.map((u) => ({
        id: u.id,
        name: u.name || u.phone,
        phone: u.phone,
        attendanceCode: u.attendanceCode,
      })),
      summary: {
        totalLogs: rows.length,
        presentCount,
        lateCount,
        halfDayCount,
        totalOvertimeMinutes,
        totalPenaltyAmount,
      },
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.hr.attendance.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("staff.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, CreateAttendanceSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const branchScope = await resolveScopedBranchId(guard.auth, body.branchId ?? null, request);
  if (!branchScope.ok) return branchScope.response;

  try {
    const user = await prisma.user.findUnique({
      where: { id: body.userId },
      select: { id: true, baseSalary: true, salaryType: true },
    });
    if (!user) throw new ApiHttpError(404, "Không tìm thấy nhân viên");

    const checkInAt = body.checkInAt ? new Date(body.checkInAt) : null;
    const checkOutAt = body.checkOutAt ? new Date(body.checkOutAt) : null;
    const hourlyRate =
      user.salaryType === "HOURLY"
        ? user.baseSalary
        : Math.round(user.baseSalary / (user.salaryType === "MONTHLY" ? 208 : 8));

    const evalRes = evaluateAttendanceRecord({
      workDate: body.workDate,
      shiftStartTime: body.shiftStartTime ?? "08:00",
      shiftEndTime: body.shiftEndTime ?? "16:00",
      checkInAt,
      checkOutAt,
      forceHalfDay: body.forceHalfDay,
      onLeave: body.onLeave,
      latePenaltyPerMinute: 2000,
      overtimeHourlyRate: hourlyRate,
      overtimeMultiplier: 1.5,
    });

    const created = await prisma.attendanceLog.create({
      data: {
        branchId: branchScope.branchId,
        userId: body.userId,
        workDate: new Date(`${body.workDate}T00:00:00.000Z`),
        checkInAt,
        checkOutAt,
        method: body.method,
        status: evalRes.status as AttendanceStatus,
        lateMinutes: evalRes.lateMinutes,
        earlyLeaveMinutes: evalRes.earlyLeaveMinutes,
        overtimeMinutes: evalRes.overtimeMinutes,
        workUnits: evalRes.workUnits,
        penaltyAmount: evalRes.penaltyAmount,
        overtimePay: evalRes.overtimePay,
        deviceRef: body.deviceRef ?? null,
        note: body.note ?? null,
      },
    });

    return Response.json({ row: created }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.hr.attendance.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("staff.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, PatchAttendanceSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  try {
    const existing = await prisma.attendanceLog.findUnique({ where: { id: body.id } });
    if (!existing) throw new ApiHttpError(404, "Không tìm thấy bản ghi chấm công");
    if (guard.auth.branchId && existing.branchId !== guard.auth.branchId) {
      throw new ApiHttpError(403, "Không có quyền sửa chấm công chi nhánh khác");
    }

    const updated = await prisma.attendanceLog.update({
      where: { id: body.id },
      data: {
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.workUnits !== undefined ? { workUnits: body.workUnits } : {}),
        ...(body.lateMinutes !== undefined ? { lateMinutes: body.lateMinutes } : {}),
        ...(body.earlyLeaveMinutes !== undefined
          ? { earlyLeaveMinutes: body.earlyLeaveMinutes }
          : {}),
        ...(body.overtimeMinutes !== undefined ? { overtimeMinutes: body.overtimeMinutes } : {}),
        ...(body.penaltyAmount !== undefined ? { penaltyAmount: body.penaltyAmount } : {}),
        ...(body.overtimePay !== undefined ? { overtimePay: body.overtimePay } : {}),
        ...(body.note !== undefined ? { note: body.note } : {}),
      },
    });

    await prisma.auditLog.create({
      data: {
        branchId: existing.branchId,
        userId: guard.auth.userId,
        action: "hr.attendance_adjust",
        entity: "AttendanceLog",
        entityId: existing.id,
        newValue: toAuditJson(body),
        ipAddress: getClientIp(request),
      },
    });

    return Response.json({ row: updated });
  } catch (error) {
    return handleAdminApiError(error, "admin.hr.attendance.PATCH");
  }
}
