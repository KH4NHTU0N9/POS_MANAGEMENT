const VN_TIMEZONE = "Asia/Ho_Chi_Minh";
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export type DateRangeKey = "today" | "7d" | "30d";

/**
 * Safely converts Prisma.Decimal, numeric strings, bigints, or numbers to a finite JS number.
 */
export function toNumber(v: unknown, fallback = 0): number {
  if (typeof v === "number") {
    return Number.isFinite(v) ? v : fallback;
  }
  if (typeof v === "bigint") {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed.length === 0) return fallback;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : fallback;
  }
  if (v && typeof v === "object") {
    if ("toNumber" in v && typeof (v as { toNumber?: unknown }).toNumber === "function") {
      try {
        const n = (v as { toNumber: () => number }).toNumber();
        return Number.isFinite(n) ? n : fallback;
      } catch {
        return fallback;
      }
    }
    if ("toString" in v && typeof v.toString === "function") {
      const str = v.toString();
      if (str !== "[object Object]") {
        const n = Number(str);
        return Number.isFinite(n) ? n : fallback;
      }
    }
  }
  return fallback;
}

/**
 * Formats an amount as integer VND (vi-VN locale + " đ"), preserving negative sign cleanly.
 */
export function formatVnd(amount: unknown): string {
  const rounded = Math.round(toNumber(amount, 0));
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return `${normalized.toLocaleString("vi-VN")} đ`;
}

/**
 * Returns YYYY-MM-DD in Asia/Ho_Chi_Minh (UTC+7).
 */
export function getVnDateKey(date: Date | string | number = new Date()): string {
  const d = date instanceof Date ? date : new Date(date);
  const safeDate = Number.isNaN(d.getTime()) ? new Date() : d;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: VN_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(safeDate);
}

/**
 * Returns the UTC Date corresponding to 00:00:00.000+07:00 for the start of the requested VN range:
 * - "today": today 00:00:00+07:00
 * - "7d": 6 days prior 00:00:00+07:00 (7 inclusive calendar days ending today)
 * - "30d": 29 days prior 00:00:00+07:00 (30 inclusive calendar days ending today)
 */
export function getVnRangeStart(range: DateRangeKey, now: Date = new Date()): Date {
  const dateKey = getVnDateKey(now);
  const todayStart = new Date(`${dateKey}T00:00:00.000+07:00`);
  if (range === "7d") {
    return new Date(todayStart.getTime() - 6 * MS_PER_DAY);
  }
  if (range === "30d") {
    return new Date(todayStart.getTime() - 29 * MS_PER_DAY);
  }
  return todayStart;
}
