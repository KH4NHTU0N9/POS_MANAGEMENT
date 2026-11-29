import { WorkScheduleStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const HmSchema = z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Giờ phải có định dạng HH:mm");

const CreateTemplateSchema = z.object({
  kind: z.literal("template"),
  branchId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(2).max(80),
  startTime: HmSchema,
  endTime: HmSchema,
  breakMinutes: z.number().int().min(0).max(240).default(0),
  standardWorkUnits: z.number().min(0.5).max(2).default(1),
  graceLateMinutes: z.number().int().min(0).max(60).default(5),
  latePenaltyPerUnit: z.number().int().min(0).default(0),
  color: z.string().trim().max(32).optional(),
});

const ScheduleRowInputSchema = z.object({
  userId: z.string().uuid().optional(),
  phone: z.string().trim().optional(),
  attendanceCode: z.string().trim().optional(),
  shiftTemplateId: z.string().uuid().nullable().optional(),
  workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày làm việc YYYY-MM-DD"),
  shiftName: z.string().trim().min(1).max(80),
  startTime: HmSchema,
  endTime: HmSchema,
  note: z.string().trim().max(250).nullable().optional(),
});

const CreateScheduleSchema = z.object({
  kind: z.literal("schedule").optional().default("schedule"),
  branchId: z.string().uuid().optional(),
  userId: z.string().uuid(),
  shiftTemplateId: z.string().uuid().nullable().optional(),
  workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  shiftName: z.string().trim().min(1).max(80),
  startTime: HmSchema,
  endTime: HmSchema,
  note: z.string().trim().max(250).nullable().optional(),
});

const ImportSchedulesSchema = z.object({
  kind: z.literal("import_schedules"),
  branchId: z.string().uuid().optional(),
  rows: z.array(ScheduleRowInputSchema).min(1).max(500),
});

const PostSchema = z.union([CreateTemplateSchema, ImportSchedulesSchema, CreateScheduleSchema]);

const PatchScheduleSchema = z.object({
  kind: z.enum(["template", "schedule"]).default("schedule"),
  id: z.string().uuid(),
  status: z.nativeEnum(WorkScheduleStatus).optional(),
  shiftName: z.string().trim().min(1).max(80).optional(),
  startTime: HmSchema.optional(),
  endTime: HmSchema.optional(),
  note: z.string().trim().max(250).nullable().optional(),
  isActive: z.boolean().optional(),
});

const DeleteSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(["template", "schedule"]).default("schedule"),
});

function parseDateOnly(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00.000Z`);
}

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

    const fromStr = url.searchParams.get("from")?.trim() || new Date().toISOString().slice(0, 10);
    const toStr = url.searchParams.get("to")?.trim();
    const fromDate = parseDateOnly(fromStr);
    const toDate = toStr
      ? parseDateOnly(toStr)
      : new Date(fromDate.getTime() + 6 * 86400_000);

    const [templates, schedules, staff] = await Promise.all([
      prisma.workShiftTemplate.findMany({
        where: {
          isActive: true,
          OR: [{ branchId: branchScope.branchId }, { branchId: null }],
        },
        orderBy: [{ startTime: "asc" }, { name: "asc" }],
      }),
      prisma.workSchedule.findMany({
        where: {
          branchId: branchScope.branchId,
          workDate: { gte: fromDate, lte: toDate },
        },
        include: {
          user: { select: { id: true, name: true, phone: true, department: true, jobTitle: true } },
          shiftTemplate: { select: { id: true, name: true, color: true } },
        },
        orderBy: [{ workDate: "asc" }, { startTime: "asc" }],
      }),
      prisma.user.findMany({
        where: {
          isActive: true,
          OR: [{ branchId: branchScope.branchId }, { branchId: null }],
        },
        select: {
          id: true,
          name: true,
          phone: true,
          attendanceCode: true,
          department: true,
          jobTitle: true,
          role: { select: { name: true } },
        },
        orderBy: { name: "asc" },
      }),
    ]);

    return Response.json({
      templates: templates.map((t) => ({
        ...t,
        standardWorkUnits: toNumber(t.standardWorkUnits, 1),
      })),
      schedules: schedules.map((s) => ({
        id: s.id,
        branchId: s.branchId,
        userId: s.userId,
        userName: s.user.name || s.user.phone,
        userPhone: s.user.phone,
        shiftTemplateId: s.shiftTemplateId,
        color: s.shiftTemplate?.color ?? "#0066cc",
        workDate: s.workDate.toISOString().slice(0, 10),
        shiftName: s.shiftName,
        startTime: s.startTime,
        endTime: s.endTime,
        status: s.status,
        note: s.note,
      })),
      staff: staff.map((u) => ({
        id: u.id,
        name: u.name || u.phone,
        phone: u.phone,
        attendanceCode: u.attendanceCode,
        department: u.department,
        jobTitle: u.jobTitle,
        role: u.role.name,
      })),
      fromDate: fromDate.toISOString().slice(0, 10),
      toDate: toDate.toISOString().slice(0, 10),
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.hr.schedules.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("staff.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, PostSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const url = new URL(request.url);
  const requestedBranch = "branchId" in body ? body.branchId : undefined;
  const branchScope = await resolveScopedBranchId(
    guard.auth,
    requestedBranch ?? url.searchParams.get("branchId"),
    request,
  );
  if (!branchScope.ok) return branchScope.response;

  const ipAddress = getClientIp(request);

  try {
    if (body.kind === "template") {
      const tpl = await prisma.workShiftTemplate.create({
        data: {
          branchId: branchScope.branchId,
          name: body.name,
          startTime: body.startTime,
          endTime: body.endTime,
          breakMinutes: body.breakMinutes,
          standardWorkUnits: body.standardWorkUnits,
          graceLateMinutes: body.graceLateMinutes,
          latePenaltyPerUnit: body.latePenaltyPerUnit,
          color: body.color ?? "#0066cc",
        },
      });
      return Response.json({ template: tpl }, { status: 201 });
    }

    if (body.kind === "import_schedules") {
      const users = await prisma.user.findMany({
        where: { isActive: true },
        select: { id: true, phone: true, attendanceCode: true },
      });
      const byId = new Map(users.map((u) => [u.id, u.id]));
      const byPhone = new Map(users.map((u) => [u.phone.trim(), u.id]));
      const byCode = new Map(
        users
          .filter((u) => u.attendanceCode)
          .map((u) => [u.attendanceCode!.trim().toUpperCase(), u.id]),
      );

      let createdCount = 0;
      await prisma.$transaction(async (tx) => {
        for (const row of body.rows) {
          const uid =
            (row.userId && byId.get(row.userId)) ||
            (row.phone && byPhone.get(row.phone.trim())) ||
            (row.attendanceCode && byCode.get(row.attendanceCode.trim().toUpperCase()));
          if (!uid) continue;

          await tx.workSchedule.create({
            data: {
              branchId: branchScope.branchId,
              userId: uid,
              shiftTemplateId: row.shiftTemplateId ?? null,
              workDate: parseDateOnly(row.workDate),
              shiftName: row.shiftName,
              startTime: row.startTime,
              endTime: row.endTime,
              note: row.note ?? null,
              status: WorkScheduleStatus.SCHEDULED,
            },
          });
          createdCount += 1;
        }
        await tx.auditLog.create({
          data: {
            branchId: branchScope.branchId,
            userId: guard.auth.userId,
            action: "hr.schedule_import",
            entity: "WorkSchedule",
            newValue: toAuditJson({ total: body.rows.length, createdCount }),
            ipAddress,
          },
        });
      });

      return Response.json({ ok: true, createdCount }, { status: 201 });
    }

    const user = await prisma.user.findUnique({
      where: { id: body.userId },
      select: { id: true, branchId: true },
    });
    if (!user) throw new ApiHttpError(404, "Không tìm thấy nhân viên");

    const schedule = await prisma.workSchedule.create({
      data: {
        branchId: branchScope.branchId,
        userId: body.userId,
        shiftTemplateId: body.shiftTemplateId ?? null,
        workDate: parseDateOnly(body.workDate),
        shiftName: body.shiftName,
        startTime: body.startTime,
        endTime: body.endTime,
        note: body.note ?? null,
        status: WorkScheduleStatus.SCHEDULED,
      },
    });

    return Response.json({ schedule }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.hr.schedules.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("staff.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, PatchScheduleSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  try {
    if (body.kind === "template") {
      const updated = await prisma.workShiftTemplate.update({
        where: { id: body.id },
        data: {
          ...(body.shiftName !== undefined ? { name: body.shiftName } : {}),
          ...(body.startTime !== undefined ? { startTime: body.startTime } : {}),
          ...(body.endTime !== undefined ? { endTime: body.endTime } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        },
      });
      return Response.json({ template: updated });
    }

    const existing = await prisma.workSchedule.findUnique({ where: { id: body.id } });
    if (!existing) throw new ApiHttpError(404, "Không tìm thấy lịch phân ca");
    if (guard.auth.branchId && existing.branchId !== guard.auth.branchId) {
      throw new ApiHttpError(403, "Không có quyền sửa lịch của chi nhánh khác");
    }

    const updated = await prisma.workSchedule.update({
      where: { id: body.id },
      data: {
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.shiftName !== undefined ? { shiftName: body.shiftName } : {}),
        ...(body.startTime !== undefined ? { startTime: body.startTime } : {}),
        ...(body.endTime !== undefined ? { endTime: body.endTime } : {}),
        ...(body.note !== undefined ? { note: body.note } : {}),
      },
    });
    return Response.json({ schedule: updated });
  } catch (error) {
    return handleAdminApiError(error, "admin.hr.schedules.PATCH");
  }
}

export async function DELETE(request: Request) {
  const guard = await requirePermission("staff.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseDeleteJsonOrQuery(request, DeleteSchema, (u) => ({
    id: u.searchParams.get("id") ?? "",
    kind: (u.searchParams.get("kind") as "template" | "schedule") || "schedule",
  }));
  if (!parsed.ok) return parsed.response;

  try {
    if (parsed.data.kind === "template") {
      await prisma.workShiftTemplate.update({
        where: { id: parsed.data.id },
        data: { isActive: false },
      });
      return Response.json({ ok: true });
    }

    const existing = await prisma.workSchedule.findUnique({ where: { id: parsed.data.id } });
    if (!existing) throw new ApiHttpError(404, "Không tìm thấy lịch phân ca");
    if (guard.auth.branchId && existing.branchId !== guard.auth.branchId) {
      throw new ApiHttpError(403, "Không có quyền xóa lịch chi nhánh khác");
    }
    await prisma.workSchedule.delete({ where: { id: existing.id } });
    return Response.json({ ok: true });
  } catch (error) {
    return handleAdminApiError(error, "admin.hr.schedules.DELETE");
  }
}
