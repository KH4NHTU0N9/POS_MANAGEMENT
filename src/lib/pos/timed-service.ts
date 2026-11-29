export type TimedServiceState = "NOT_STARTED" | "RUNNING" | "PAUSED" | "STOPPED";

export type TimedServiceChargeInput = {
  startedAt: Date | string | null | undefined;
  endedAt?: Date | string | null;
  pausedAt?: Date | string | null;
  pausedSeconds?: number | null;
  hourlyRate: number | null | undefined;
  billingUnitMinutes?: number | null;
  minChargeMinutes?: number | null;
  roundingMinutes?: number | null;
  now?: Date | string | number;
};

export type TimedServiceChargeResult = {
  elapsedSeconds: number;
  billableMinutes: number;
  blocks: number;
  totalAmount: number;
  state: TimedServiceState;
};

function parseTimestampMs(value: Date | string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function finiteOrZero(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function finitePositiveInt(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.floor(value);
  return rounded > 0 ? rounded : null;
}

/**
 * Pure, browser-safe timed-service charge calculator (Billiards, Karaoke, VIP room, block hours).
 * Zero Node/Prisma imports so client previews and server transactions compute identical VND.
 */
export function calculateTimedServiceCharge(
  input: TimedServiceChargeInput,
): TimedServiceChargeResult {
  const startMs = parseTimestampMs(input.startedAt);
  if (startMs === null) {
    return {
      elapsedSeconds: 0,
      billableMinutes: 0,
      blocks: 0,
      totalAmount: 0,
      state: "NOT_STARTED",
    };
  }

  const parsedNow = parseTimestampMs(input.now);
  const nowMs = parsedNow !== null ? parsedNow : Date.now();

  const endMs = parseTimestampMs(input.endedAt);
  const pausedMs = parseTimestampMs(input.pausedAt);

  let state: TimedServiceState;
  let effectiveEndMs: number;

  if (endMs !== null) {
    state = "STOPPED";
    effectiveEndMs = Math.max(startMs, endMs);
  } else if (pausedMs !== null) {
    state = "PAUSED";
    effectiveEndMs = Math.max(startMs, pausedMs);
  } else {
    state = "RUNNING";
    effectiveEndMs = Math.max(startMs, nowMs);
  }

  const safePausedSeconds = Math.max(0, Math.floor(finiteOrZero(input.pausedSeconds)));
  const rawSpanSeconds = Math.max(0, Math.floor((effectiveEndMs - startMs) / 1000));
  const elapsedSeconds = Math.max(0, rawSpanSeconds - safePausedSeconds);

  const safeHourlyRate = Math.max(0, Math.round(finiteOrZero(input.hourlyRate)));
  const unitMinutes = finitePositiveInt(input.billingUnitMinutes) ?? 15;
  const roundingStep = finitePositiveInt(input.roundingMinutes) ?? unitMinutes;
  const minMinutes = Math.max(0, Math.floor(finiteOrZero(input.minChargeMinutes)));

  // Use integer-second denominators to avoid floating-point boundary drift (e.g., 900s / 15m).
  const roundedMinutes =
    elapsedSeconds === 0
      ? 0
      : Math.ceil(elapsedSeconds / (roundingStep * 60)) * roundingStep;

  const effectiveMinutes = Math.max(minMinutes, roundedMinutes);
  const blocks = effectiveMinutes > 0 ? Math.ceil(effectiveMinutes / unitMinutes) : 0;
  const billableMinutes = blocks * unitMinutes;
  const totalAmount = Math.round((safeHourlyRate * billableMinutes) / 60);

  return {
    elapsedSeconds,
    billableMinutes,
    blocks,
    totalAmount,
    state,
  };
}

export function formatDurationHms(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}
