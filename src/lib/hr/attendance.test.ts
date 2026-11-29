import { describe, expect, it } from "vitest";
import {
  createRotatingAttendanceQrToken,
  evaluateAttendanceRecord,
  verifyRotatingAttendanceQrToken,
} from "./attendance";

describe("HR Attendance Engine & Rotating Kiosk QR", () => {
  it("detects on-time full shift attendance", () => {
    const res = evaluateAttendanceRecord({
      workDate: "2026-11-28",
      shiftStartTime: "08:00",
      shiftEndTime: "16:00",
      checkInAt: new Date("2026-11-28T07:58:00+07:00"),
      checkOutAt: new Date("2026-11-28T16:02:00+07:00"),
    });
    expect(res.status).toBe("PRESENT");
    expect(res.lateMinutes).toBe(0);
    expect(res.earlyLeaveMinutes).toBe(0);
    expect(res.workUnits).toBe(1);
  });

  it("calculates late penalty, overtime pay, and half-day work units", () => {
    const lateAndOt = evaluateAttendanceRecord({
      workDate: "2026-11-28",
      shiftStartTime: "08:00",
      shiftEndTime: "16:00",
      graceLateMinutes: 5,
      latePenaltyPerMinute: 2000,
      overtimeHourlyRate: 30000,
      overtimeMultiplier: 1.5,
      checkInAt: new Date("2026-11-28T08:20:00+07:00"),
      checkOutAt: new Date("2026-11-28T17:00:00+07:00"),
    });
    expect(lateAndOt.status).toBe("LATE");
    expect(lateAndOt.lateMinutes).toBe(20);
    expect(lateAndOt.penaltyAmount).toBe(40_000);
    expect(lateAndOt.overtimeMinutes).toBe(60);
    expect(lateAndOt.overtimePay).toBe(45_000);

    const halfDay = evaluateAttendanceRecord({
      workDate: "2026-11-28",
      shiftStartTime: "08:00",
      shiftEndTime: "16:00",
      checkInAt: new Date("2026-11-28T08:00:00+07:00"),
      checkOutAt: new Date("2026-11-28T12:00:00+07:00"),
    });
    expect(halfDay.status).toBe("HALF_DAY");
    expect(halfDay.workUnits).toBe(0.5);
  });

  it("validates 30s rotating QR tokens and rejects stale tokens", () => {
    const branchId = "branch-001";
    const now = 1_795_800_000_000;
    const { token } = createRotatingAttendanceQrToken(branchId, now, 30);

    expect(verifyRotatingAttendanceQrToken(branchId, token, now + 5_000, 30)).toBe(true);
    expect(verifyRotatingAttendanceQrToken(branchId, token, now + 90_000, 30)).toBe(false);
    expect(verifyRotatingAttendanceQrToken("other-branch", token, now, 30)).toBe(false);
  });
});
