import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  calculateTimedServiceCharge,
  formatDurationHms,
} from "@/lib/pos/timed-service";

describe("timed-service pricing & duration helpers", () => {
  it("is strictly browser-safe (zero prisma or node built-in imports)", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/lib/pos/timed-service.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/@prisma\/client|node:|from\s+["']fs["']|from\s+["']crypto["']/);
  });

  it("returns NOT_STARTED and zero charge when startedAt is missing or invalid", () => {
    expect(
      calculateTimedServiceCharge({
        startedAt: null,
        hourlyRate: 120000,
        minChargeMinutes: 60,
      }),
    ).toEqual({
      elapsedSeconds: 0,
      billableMinutes: 0,
      blocks: 0,
      totalAmount: 0,
      state: "NOT_STARTED",
    });

    expect(
      calculateTimedServiceCharge({
        startedAt: "not-a-date",
        hourlyRate: 120000,
      }),
    ).toEqual({
      elapsedSeconds: 0,
      billableMinutes: 0,
      blocks: 0,
      totalAmount: 0,
      state: "NOT_STARTED",
    });
  });

  it("rounds exact block boundaries without floating-point drift", () => {
    const start = new Date("2026-06-15T10:00:00.000Z");

    // Exactly 15m00s (900s) -> 1 block (15 min) -> 25,000 VND
    expect(
      calculateTimedServiceCharge({
        startedAt: start,
        hourlyRate: 100000,
        billingUnitMinutes: 15,
        now: new Date("2026-06-15T10:15:00.000Z"),
      }),
    ).toEqual({
      elapsedSeconds: 900,
      billableMinutes: 15,
      blocks: 1,
      totalAmount: 25000,
      state: "RUNNING",
    });

    // 15m01s (901s) -> 2 blocks (30 min) -> 50,000 VND
    expect(
      calculateTimedServiceCharge({
        startedAt: start,
        hourlyRate: 100000,
        billingUnitMinutes: 15,
        now: new Date("2026-06-15T10:15:01.000Z"),
      }),
    ).toEqual({
      elapsedSeconds: 901,
      billableMinutes: 30,
      blocks: 2,
      totalAmount: 50000,
      state: "RUNNING",
    });

    // 3 x 20m = 60m at 100,000 VND/h -> exact 100,000 VND (no per-block truncation drift)
    expect(
      calculateTimedServiceCharge({
        startedAt: start,
        hourlyRate: 100000,
        billingUnitMinutes: 20,
        now: new Date("2026-06-15T11:00:00.000Z"),
      }),
    ).toEqual({
      elapsedSeconds: 3600,
      billableMinutes: 60,
      blocks: 3,
      totalAmount: 100000,
      state: "RUNNING",
    });
  });

  it("enforces minChargeMinutes only once started and respects roundingMinutes", () => {
    const start = new Date("2026-06-15T10:00:00.000Z");

    // 5 minutes played with minChargeMinutes 60 -> 60m billed
    expect(
      calculateTimedServiceCharge({
        startedAt: start,
        hourlyRate: 100000,
        billingUnitMinutes: 15,
        minChargeMinutes: 60,
        now: new Date("2026-06-15T10:05:00.000Z"),
      }),
    ).toEqual({
      elapsedSeconds: 300,
      billableMinutes: 60,
      blocks: 4,
      totalAmount: 100000,
      state: "RUNNING",
    });

    // roundingMinutes: 15, billingUnitMinutes: 1, played 16m -> rounds to 30m -> 30 blocks -> 30,000 VND
    expect(
      calculateTimedServiceCharge({
        startedAt: start,
        hourlyRate: 60000,
        billingUnitMinutes: 1,
        roundingMinutes: 15,
        now: new Date("2026-06-15T10:16:00.000Z"),
      }),
    ).toEqual({
      elapsedSeconds: 960,
      billableMinutes: 30,
      blocks: 30,
      totalAmount: 30000,
      state: "RUNNING",
    });
  });

  it("freezes elapsed time while PAUSED and after STOPPED, subtracting pausedSeconds", () => {
    const start = new Date("2026-06-15T10:00:00.000Z");
    const pausedAt = new Date("2026-06-15T10:25:00.000Z");

    // PAUSED: advancing `now` must NOT advance elapsedSeconds; prior 300s pause subtracted -> 20m (1200s)
    expect(
      calculateTimedServiceCharge({
        startedAt: start,
        pausedAt,
        pausedSeconds: 300,
        hourlyRate: 120000,
        billingUnitMinutes: 15,
        now: new Date("2026-06-15T12:00:00.000Z"),
      }),
    ).toEqual({
      elapsedSeconds: 1200,
      billableMinutes: 30,
      blocks: 2,
      totalAmount: 60000,
      state: "PAUSED",
    });

    // STOPPED: endedAt takes precedence and freezes regardless of later `now`
    expect(
      calculateTimedServiceCharge({
        startedAt: start,
        endedAt: new Date("2026-06-15T10:45:00.000Z"),
        pausedAt,
        pausedSeconds: 900,
        hourlyRate: 120000,
        billingUnitMinutes: 15,
        now: new Date("2026-06-15T15:00:00.000Z"),
      }),
    ).toEqual({
      elapsedSeconds: 1800,
      billableMinutes: 30,
      blocks: 2,
      totalAmount: 60000,
      state: "STOPPED",
    });
  });

  it("clamps negative inputs, excessive pausedSeconds, NaN/Infinity safely", () => {
    const start = new Date("2026-06-15T10:00:00.000Z");

    expect(
      calculateTimedServiceCharge({
        startedAt: start,
        pausedSeconds: 99999,
        hourlyRate: -50000,
        billingUnitMinutes: -5,
        roundingMinutes: 0,
        minChargeMinutes: -10,
        now: new Date("2026-06-15T10:10:00.000Z"),
      }),
    ).toEqual({
      elapsedSeconds: 0,
      billableMinutes: 0,
      blocks: 0,
      totalAmount: 0,
      state: "RUNNING",
    });

    expect(
      calculateTimedServiceCharge({
        startedAt: start,
        hourlyRate: Number.NaN,
        pausedSeconds: Number.POSITIVE_INFINITY,
        now: new Date("2026-06-15T10:01:00.000Z"),
      }),
    ).toEqual({
      elapsedSeconds: 60,
      billableMinutes: 15,
      blocks: 1,
      totalAmount: 0,
      state: "RUNNING",
    });
  });

  it("formats durations cleanly as HH:MM:SS", () => {
    expect(formatDurationHms(0)).toBe("00:00:00");
    expect(formatDurationHms(65)).toBe("00:01:05");
    expect(formatDurationHms(3661)).toBe("01:01:01");
    expect(formatDurationHms(-12)).toBe("00:00:00");
    expect(formatDurationHms(Number.NaN)).toBe("00:00:00");
  });
});
