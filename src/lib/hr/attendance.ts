import crypto from "node:crypto";
import { getAuthSecretString } from "@/lib/auth/jwt";

export type AttendanceStatusValue =
  | "PRESENT"
  | "LATE"
  | "EARLY_LEAVE"
  | "LATE_AND_EARLY"
  | "HALF_DAY"
  | "ABSENT"
  | "ON_LEAVE";

export type EvaluateAttendanceInput = {
  workDate: string; // YYYY-MM-DD in Asia/Ho_Chi_Minh
  shiftStartTime: string; // HH:mm
  shiftEndTime: string; // HH:mm
  breakMinutes?: number;
  standardWorkUnits?: number;
  graceLateMinutes?: number;
  latePenaltyPerMinute?: number;
  latePenaltyFixed?: number;
  overtimeHourlyRate?: number;
  overtimeMultiplier?: number;
  checkInAt: Date | null;
  checkOutAt: Date | null;
  forceHalfDay?: boolean;
  onLeave?: boolean;
};

export type EvaluatedAttendanceResult = {
  status: AttendanceStatusValue;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  overtimeMinutes: number;
  workedMinutes: number;
  workUnits: number;
  penaltyAmount: number;
  overtimePay: number;
};

function parseHm(hm: string): { hour: number; minute: number } {
  const [hStr, mStr] = hm.split(":");
  const hour = Math.max(0, Math.min(23, Number.parseInt(hStr ?? "8", 10) || 0));
  const minute = Math.max(0, Math.min(59, Number.parseInt(mStr ?? "0", 10) || 0));
  return { hour, minute };
}

export function buildVnShiftBounds(
  workDate: string,
  startTime: string,
  endTime: string,
): { startAt: Date; endAt: Date } {
  const s = parseHm(startTime);
  const e = parseHm(endTime);
  const startIso = `${workDate}T${String(s.hour).padStart(2, "0")}:${String(s.minute).padStart(2, "0")}:00+07:00`;
  const startAt = new Date(startIso);
  const endIso = `${workDate}T${String(e.hour).padStart(2, "0")}:${String(e.minute).padStart(2, "0")}:00+07:00`;
  const endAt = new Date(endIso);
  // Handle overnight shifts crossing midnight
  if (endAt.getTime() <= startAt.getTime()) {
    endAt.setDate(endAt.getDate() + 1);
  }
  return { startAt, endAt };
}

export function evaluateAttendanceRecord(
  input: EvaluateAttendanceInput,
): EvaluatedAttendanceResult {
  if (input.onLeave) {
    return {
      status: "ON_LEAVE",
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      overtimeMinutes: 0,
      workedMinutes: 0,
      workUnits: 0,
      penaltyAmount: 0,
      overtimePay: 0,
    };
  }

  if (!input.checkInAt) {
    return {
      status: "ABSENT",
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      overtimeMinutes: 0,
      workedMinutes: 0,
      workUnits: 0,
      penaltyAmount: 0,
      overtimePay: 0,
    };
  }

  const { startAt, endAt } = buildVnShiftBounds(
    input.workDate,
    input.shiftStartTime,
    input.shiftEndTime,
  );
  const breakMins = Math.max(0, input.breakMinutes ?? 0);
  const scheduledMins = Math.max(
    60,
    Math.round((endAt.getTime() - startAt.getTime()) / 60_000) - breakMins,
  );
  const standardUnits = Math.max(0.5, input.standardWorkUnits ?? 1);
  const graceLate = Math.max(0, input.graceLateMinutes ?? 5);

  const rawLateMins = Math.max(
    0,
    Math.floor((input.checkInAt.getTime() - startAt.getTime()) / 60_000),
  );
  const lateMinutes = rawLateMins > graceLate ? rawLateMins : 0;

  let earlyLeaveMinutes = 0;
  let overtimeMinutes = 0;
  let workedMinutes = 0;

  if (input.checkOutAt) {
    const grossWorked = Math.max(
      0,
      Math.round((input.checkOutAt.getTime() - input.checkInAt.getTime()) / 60_000) - breakMins,
    );
    workedMinutes = grossWorked;

    const diffEndMins = Math.round(
      (input.checkOutAt.getTime() - endAt.getTime()) / 60_000,
    );
    if (diffEndMins < -5) {
      earlyLeaveMinutes = Math.abs(diffEndMins);
    } else if (diffEndMins >= 15) {
      overtimeMinutes = diffEndMins;
    }
  } else {
    workedMinutes = scheduledMins;
  }

  let workUnits = standardUnits;
  if (input.forceHalfDay) {
    workUnits = 0.5;
  } else if (input.checkOutAt) {
    const ratio = workedMinutes / scheduledMins;
    if (ratio < 0.25) {
      workUnits = 0;
    } else if (ratio < 0.65) {
      workUnits = 0.5;
    }
  }

  let status: AttendanceStatusValue = "PRESENT";
  if (workUnits === 0) {
    status = "ABSENT";
  } else if (input.forceHalfDay || workUnits === 0.5) {
    status = "HALF_DAY";
  } else if (lateMinutes > 0 && earlyLeaveMinutes > 0) {
    status = "LATE_AND_EARLY";
  } else if (lateMinutes > 0) {
    status = "LATE";
  } else if (earlyLeaveMinutes > 0) {
    status = "EARLY_LEAVE";
  }

  const penaltyPerMin = Math.max(0, input.latePenaltyPerMinute ?? 0);
  const penaltyFixed = Math.max(0, input.latePenaltyFixed ?? 0);
  const penaltyMinutesTotal = lateMinutes + earlyLeaveMinutes;
  const penaltyAmount =
    penaltyMinutesTotal > 0
      ? Math.round(penaltyFixed + penaltyMinutesTotal * penaltyPerMin)
      : 0;

  const otRate = Math.max(0, input.overtimeHourlyRate ?? 0);
  const otMult = Math.max(1, input.overtimeMultiplier ?? 1.5);
  const overtimePay =
    overtimeMinutes > 0 && otRate > 0
      ? Math.round((overtimeMinutes / 60) * otRate * otMult)
      : 0;

  return {
    status,
    lateMinutes,
    earlyLeaveMinutes,
    overtimeMinutes,
    workedMinutes,
    workUnits,
    penaltyAmount,
    overtimePay,
  };
}

const KIOSK_DOMAIN = "attendance-kiosk:v1:";

export function createRotatingAttendanceQrToken(
  branchId: string,
  nowMs: number = Date.now(),
  windowSeconds: number = 30,
): { token: string; expiresInSeconds: number; bucket: number } {
  const stepMs = windowSeconds * 1000;
  const bucket = Math.floor(nowMs / stepMs);
  const expiresInSeconds = Math.max(1, Math.ceil(((bucket + 1) * stepMs - nowMs) / 1000));
  const payload = `${branchId}:${bucket}`;
  const sig = crypto
    .createHmac("sha256", `${KIOSK_DOMAIN}${getAuthSecretString()}`)
    .update(payload)
    .digest("hex")
    .slice(0, 24);
  return {
    token: `${bucket}.${sig}`,
    expiresInSeconds,
    bucket,
  };
}

export function verifyRotatingAttendanceQrToken(
  branchId: string,
  token: string,
  nowMs: number = Date.now(),
  windowSeconds: number = 30,
): boolean {
  const parts = token.trim().split(".");
  if (parts.length !== 2) return false;
  const bucket = Number.parseInt(parts[0] ?? "", 10);
  const providedSig = parts[1] ?? "";
  if (!Number.isFinite(bucket) || !providedSig) return false;

  const currentBucket = Math.floor(nowMs / (windowSeconds * 1000));
  if (Math.abs(currentBucket - bucket) > 1) {
    return false;
  }

  const expectedSig = crypto
    .createHmac("sha256", `${KIOSK_DOMAIN}${getAuthSecretString()}`)
    .update(`${branchId}:${bucket}`)
    .digest("hex")
    .slice(0, 24);

  if (providedSig.length !== expectedSig.length) return false;
  return crypto.timingSafeEqual(
    Buffer.from(providedSig, "utf8"),
    Buffer.from(expectedSig, "utf8"),
  );
}
