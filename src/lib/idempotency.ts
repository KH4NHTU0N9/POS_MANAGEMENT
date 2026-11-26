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

/**
 * Executes a mutating operation with database-backed idempotency protection.
 * - Claims `(scope, idempotencyKey)` as `IN_PROGRESS` before executing.
 * - Replays stored responses for matching completed keys (`replayed: true`).
 * - Returns `422` when a key is reused with a different payload hash, and `409` while in-flight.
 * - Cleans up the `IN_PROGRESS` lock if `execute()` throws so retries can recover cleanly.
 */
export async function withIdempotency<T>(
  opts: WithIdempotencyOptions<T>,
): Promise<IdempotencyResult<T>> {
  const normalizedKey = opts.key?.trim();
  if (!normalizedKey) {
    const result = await opts.execute();
    return { ...result, replayed: false };
  }

  const ttlMs = Math.max(1000, Math.floor(opts.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS));
  let claimedRecordId: string | null = null;

  for (let claimAttempt = 0; claimAttempt < 2; claimAttempt += 1) {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs);

    try {
      const created = await prisma.idempotencyRecord.create({
        data: {
          scope: opts.scope,
          idempotencyKey: normalizedKey,
          userId: opts.userId ?? null,
          requestHash: opts.requestHash,
          state: IdempotencyState.IN_PROGRESS,
          expiresAt,
        },
        select: { id: true },
      });
      claimedRecordId = created.id;
      break;
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        throw error;
      }

      const existing = await prisma.idempotencyRecord.findUnique({
        where: {
          scope_idempotencyKey: {
            scope: opts.scope,
            idempotencyKey: normalizedKey,
          },
        },
      });

      if (!existing) {
        // Record was deleted concurrently between our P2002 and lookup; retry claim once.
        continue;
      }

      if (existing.expiresAt.getTime() <= Date.now()) {
        // Atomically purge expired record and retry claim once.
        await prisma.idempotencyRecord.deleteMany({
          where: {
            id: existing.id,
            expiresAt: { lte: new Date() },
          },
        });
        continue;
      }

      if (existing.requestHash !== opts.requestHash) {
        return {
          status: 422,
          body: {
            error: "Idempotency-Key reused with different request payload",
          } as T,
          replayed: false,
        };
      }

      if (existing.state === IdempotencyState.IN_PROGRESS) {
        return {
          status: 409,
          body: {
            error: "Request with this Idempotency-Key is already in progress",
          } as T,
          replayed: false,
        };
      }

      return {
        status: existing.statusCode ?? 200,
        body: existing.responseBody as T,
        replayed: true,
      };
    }
  }

  if (!claimedRecordId) {
    return {
      status: 409,
      body: {
        error: "Request with this Idempotency-Key is already in progress",
      } as T,
      replayed: false,
    };
  }

  try {
    const result = await opts.execute();

    await prisma.idempotencyRecord.update({
      where: { id: claimedRecordId },
      data: {
        state: IdempotencyState.COMPLETED,
        statusCode: result.status,
        responseBody: toPrismaJsonValue(result.body),
      },
    });

    return {
      status: result.status,
      body: result.body,
      replayed: false,
    };
  } catch (error) {
    await prisma.idempotencyRecord
      .deleteMany({
        where: {
          id: claimedRecordId,
          state: IdempotencyState.IN_PROGRESS,
        },
      })
      .catch(() => undefined);
    throw error;
  }
}
