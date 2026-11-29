import { AttendanceMethod, AttendanceStatus, WorkScheduleStatus } from "@prisma/client";
import QRCode from "qrcode";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { DUMMY_BCRYPT_HASH, verifyPassword } from "@/lib/auth/password";
import { getVnDateKey, toNumber } from "@/lib/format";
import {
  createRotatingAttendanceQrToken,
  evaluateAttendanceRecord,
  verifyRotatingAttendanceQrToken,
} from "@/lib/hr/attendance";
import { mapPrismaError, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const KioskPunchSchema = z.object({
  branchId: z.string().uuid().optional(),
  method: z.nativeEnum(AttendanceMethod).default(AttendanceMethod.QR),
  qrToken: z.string().trim().max(128).optional(),
  attendanceCode: z.string().trim().max(40).optional(),
  phone: z.string().trim().max(30).optional(),
  pin: z.string().trim().max(20).optional(),
  action: z.enum(["CHECK_IN", "CHECK_OUT", "HALF_DAY"]).default("CHECK_IN"),
  deviceRef: z.string().trim().max(80).optional(),
  note: z.string().trim().max(250).optional(),
});

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const requestedBranchId = url.searchParams.get("branchId")?.trim();

    const branch = requestedBranchId
      ? await prisma.branch.findUnique({
          where: { id: requestedBranchId },
          select: { id: true, name: true, isActive: true },
        })
      : await prisma.branch.findFirst({
          where: { isActive: true },
          orderBy: { createdAt: "asc" },
          select: { id: true, name: true, isActive: true },
        });

    if (!branch || !branch.isActive) {
      return Response.json({ error: "Không tìm thấy chi nhánh hoạt động" }, { status: 404 });
    }

    const { token, expiresInSeconds } = createRotatingAttendanceQrToken(branch.id);
    const qrPayloadText = `POSATTEND:${branch.id}:${token}`;
    const qrDataUrl = await QRCode.toDataURL(qrPayloadText, {
      width: 280,
      margin: 2,
    });

    const todayKey = getVnDateKey();
    const todayLogs = await prisma.attendanceLog.findMany({
      where: {
        branchId: branch.id,
        workDate: new Date(`${todayKey}T00:00:00.000Z`),
      },
      include: {
        user: { select: { id: true, name: true, phone: true, attendanceCode: true, jobTitle: true } },
      },
      orderBy: { updatedAt: "desc" },
      take: 30,
    });

    const branches = await prisma.branch.findMany({
      where: { isActive: true },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true },
    });

    return Response.json({
      branch: { id: branch.id, name: branch.name },
      branches,
      todayKey,
      qrToken: token,
      qrPayloadText,
      qrDataUrl,
      expiresInSeconds,
      recentLogs: todayLogs.map((l) => ({
        id: l.id,
        userName: l.user.name || l.user.phone,
        attendanceCode: l.user.attendanceCode,
        jobTitle: l.user.jobTitle,
        method: l.method,
        status: l.status,
        workUnits: toNumber(l.workUnits, 1),
        checkInAt: l.checkInAt ? l.checkInAt.toISOString() : null,
        checkOutAt: l.checkOutAt ? l.checkOutAt.toISOString() : null,
        lateMinutes: l.lateMinutes,
        overtimeMinutes: l.overtimeMinutes,
      })),
    });
  } catch (error) {
    return mapPrismaError(error, "GET /api/hr/attendance/kiosk");
  }
}

export async function POST(request: Request) {
  try {
    const parsed = await parseJsonBody(request, KioskPunchSchema);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;

    const branch = body.branchId
      ? await prisma.branch.findUnique({
          where: { id: body.branchId },
          select: { id: true, name: true, isActive: true },
        })
      : await prisma.branch.findFirst({
          where: { isActive: true },
          orderBy: { createdAt: "asc" },
          select: { id: true, name: true, isActive: true },
        });

    if (!branch || !branch.isActive) {
      return Response.json({ error: "Chi nhánh không hợp lệ" }, { status: 404 });
    }

    if (body.method === AttendanceMethod.QR) {
      const tokenRaw = body.qrToken?.trim() ?? "";
      const extractedToken = tokenRaw.startsWith("POSATTEND:")
        ? (tokenRaw.split(":")[2] ?? "")
        : tokenRaw;
      if (!verifyRotatingAttendanceQrToken(branch.id, extractedToken)) {
        return Response.json(
          { error: "Mã QR chấm công đã hết hạn hoặc không hợp lệ (xoay vòng 30 giây)." },
          { status: 401 },
        );
      }
    }

    let user = null;
    if (body.attendanceCode && body.attendanceCode.trim()) {
      user = await prisma.user.findFirst({
        where: {
          attendanceCode: body.attendanceCode.trim(),
          isActive: true,
        },
        select: {
          id: true,
          name: true,
          phone: true,
          passcode: true,
          branchId: true,
          baseSalary: true,
          salaryType: true,
        },
      });
    } else if (body.phone && body.phone.trim()) {
      user = await prisma.user.findUnique({
        where: { phone: body.phone.trim() },
        select: {
          id: true,
          name: true,
          phone: true,
          passcode: true,
          branchId: true,
          isActive: true,
          baseSalary: true,
          salaryType: true,
        },
      });
      if (user && !user.isActive) user = null;
    }

    if (!user) {
      await verifyPassword(body.pin ?? "000000", DUMMY_BCRYPT_HASH);
      return Response.json(
        { error: "Không tìm thấy nhân viên với mã chấm công / số điện thoại này." },
        { status: 404 },
      );
    }

    // If PIN provided or PIN method selected, verify passcode
    if (body.method === AttendanceMethod.PIN || (body.pin && body.pin.trim().length > 0)) {
      const okPin = user.passcode
        ? await verifyPassword(body.pin ?? "", user.passcode)
        : false;
      if (!okPin) {
        return Response.json({ error: "Mã PIN chấm công không đúng." }, { status: 401 });
      }
    }

    if (user.branchId && user.branchId !== branch.id) {
      return Response.json(
        { error: "Nhân viên không thuộc chi nhánh này." },
        { status: 403 },
      );
    }

    const todayKey = getVnDateKey();
    const workDate = new Date(`${todayKey}T00:00:00.000Z`);
    const now = new Date();

    const [schedule, existingLog] = await Promise.all([
      prisma.workSchedule.findFirst({
        where: {
          branchId: branch.id,
          userId: user.id,
          workDate,
          status: { not: WorkScheduleStatus.CANCELLED },
        },
        include: { shiftTemplate: true },
        orderBy: { startTime: "asc" },
      }),
      prisma.attendanceLog.findFirst({
        where: {
          branchId: branch.id,
          userId: user.id,
          workDate,
        },
        orderBy: { createdAt: "desc" },
      }),
    ]);

    const shiftStart = schedule?.startTime ?? "08:00";
    const shiftEnd = schedule?.endTime ?? "16:00";
    const graceLate = schedule?.shiftTemplate?.graceLateMinutes ?? 5;
    const breakMins = schedule?.shiftTemplate?.breakMinutes ?? 0;
    const standardUnits = schedule?.shiftTemplate
      ? toNumber(schedule.shiftTemplate.standardWorkUnits, 1)
      : 1;

    const hourlyRate =
      user.salaryType === "HOURLY"
        ? user.baseSalary
        : Math.round(user.baseSalary / (user.salaryType === "MONTHLY" ? 208 : 8));

    const checkInAt =
      body.action === "CHECK_OUT" && existingLog?.checkInAt
        ? existingLog.checkInAt
        : existingLog?.checkInAt ?? now;
    const checkOutAt =
      body.action === "CHECK_OUT" ? now : existingLog?.checkOutAt ?? null;
    const forceHalfDay =
      body.action === "HALF_DAY" || existingLog?.status === AttendanceStatus.HALF_DAY;

    const evaluated = evaluateAttendanceRecord({
      workDate: todayKey,
      shiftStartTime: shiftStart,
      shiftEndTime: shiftEnd,
      breakMinutes: breakMins,
      standardWorkUnits: standardUnits,
      graceLateMinutes: graceLate,
      latePenaltyPerMinute: 2000,
      overtimeHourlyRate: hourlyRate,
      overtimeMultiplier: 1.5,
      checkInAt,
      checkOutAt,
      forceHalfDay,
    });

    const saved = existingLog
      ? await prisma.attendanceLog.update({
          where: { id: existingLog.id },
          data: {
            checkInAt,
            checkOutAt,
            method: body.method,
            status: evaluated.status as AttendanceStatus,
            lateMinutes: evaluated.lateMinutes,
            earlyLeaveMinutes: evaluated.earlyLeaveMinutes,
            overtimeMinutes: evaluated.overtimeMinutes,
            workUnits: evaluated.workUnits,
            penaltyAmount: evaluated.penaltyAmount,
            overtimePay: evaluated.overtimePay,
            deviceRef: body.deviceRef ?? existingLog.deviceRef,
            note: body.note ?? existingLog.note,
          },
        })
      : await prisma.attendanceLog.create({
          data: {
            branchId: branch.id,
            userId: user.id,
            scheduleId: schedule?.id ?? null,
            workDate,
            checkInAt,
            checkOutAt,
            method: body.method,
            status: evaluated.status as AttendanceStatus,
            lateMinutes: evaluated.lateMinutes,
            earlyLeaveMinutes: evaluated.earlyLeaveMinutes,
            overtimeMinutes: evaluated.overtimeMinutes,
            workUnits: evaluated.workUnits,
            penaltyAmount: evaluated.penaltyAmount,
            overtimePay: evaluated.overtimePay,
            deviceRef: body.deviceRef ?? null,
            note: body.note ?? null,
          },
        });

    if (schedule && body.action === "CHECK_OUT") {
      await prisma.workSchedule.update({
        where: { id: schedule.id },
        data: { status: WorkScheduleStatus.COMPLETED },
      });
    }

    return Response.json({
      ok: true,
      userName: user.name || user.phone,
      action: body.action,
      log: {
        id: saved.id,
        status: saved.status,
        workUnits: toNumber(saved.workUnits, 1),
        lateMinutes: saved.lateMinutes,
        earlyLeaveMinutes: saved.earlyLeaveMinutes,
        overtimeMinutes: saved.overtimeMinutes,
        checkInAt: saved.checkInAt ? saved.checkInAt.toISOString() : null,
        checkOutAt: saved.checkOutAt ? saved.checkOutAt.toISOString() : null,
      },
    });
  } catch (error) {
    return mapPrismaError(error, "POST /api/hr/attendance/kiosk");
  }
}
