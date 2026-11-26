import crypto from "node:crypto";
import { IdempotencyState, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function canonicalizeValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }

  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }

  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  }

  if (typeof value === "bigint") {
    return JSON.stringify(value.toString());
  }

  if (typeof value === "string") {
    return JSON.stringify(value);
  }

  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }

  if (Array.isArray(value)) {
    const items = value.map((item) =>
      item === undefined || typeof item === "function" || typeof item === "symbol"
        ? "null"
        : canonicalizeValue(item),
    );
    return `[${items.join(",")}]`;
  }

  if (typeof value === "object") {
    const candidate = value as { toJSON?: unknown };
    if (typeof candidate.toJSON === "function") {
      const converted = (candidate.toJSON as () => unknown)();
      if (converted !== value) {
        return canonicalizeValue(converted);
      }
    }

    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const entries: string[] = [];
    for (const key of keys) {
      const entryValue = record[key];
      if (
        entryValue === undefined ||
        typeof entryValue === "function" ||
        typeof entryValue === "symbol"
      ) {
        continue;
      }
      entries.push(`${JSON.stringify(key)}:${canonicalizeValue(entryValue)}`);
    }
    return `{${entries.join(",")}}`;
  }

  return "null";
}

/**
 * Produces a deterministic SHA-256 hex digest of any JSON-serializable payload
 * using recursive lexicographical key sorting.
 */
export function hashRequestPayload(value: unknown): string {
  const canonical = canonicalizeValue(value);
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

function isUniqueConstraintError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === "P2002";
  }
  if (error && typeof error === "object" && "code" in error) {
    return (error as { code?: unknown }).code === "P2002";
  }
  return false;
}

function toPrismaJsonValue(body: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (body === null || body === undefined) {
    return Prisma.JsonNull;
  }
  return JSON.parse(JSON.stringify(body)) as Prisma.InputJsonValue;
}

export type WithIdempotencyOptions<T> = {
  scope: string;
  key: string | null | undefined;
  userId?: string | null;
  requestHash: string;
  ttlMs?: number;
  execute: () => Promise<{ status: number; body: T }>;
};

export type IdempotencyResult<T> = {
  status: number;
  body: T;
  replayed: boolean;
};

