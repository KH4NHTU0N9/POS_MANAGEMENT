const RETRYABLE_DB_ERROR_CODES = new Set(["P2034", "40001", "40P01"]);

function extractCode(obj: Record<string, unknown>, key: string): string | null {
  const value = obj[key];
  return typeof value === "string" ? value : null;
}

/**
 * Identifies transient Prisma/PostgreSQL concurrency conflicts eligible for retry:
 * - Prisma `P2034` (Transaction failed due to write conflict or deadlock)
 * - PostgreSQL SQLSTATE `40001` (`serialization_failure`)
 * - PostgreSQL SQLSTATE `40P01` (`deadlock_detected`)
 */
export function isRetryableDbError(error: unknown): boolean {
  const visited = new Set<unknown>();
  const queue: Array<{ value: unknown; depth: number }> = [{ value: error, depth: 0 }];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const { value, depth } = current;
    if (!value || typeof value !== "object" || visited.has(value) || depth > 5) {
      continue;
    }
    visited.add(value);

    const record = value as Record<string, unknown>;
    const directCode = extractCode(record, "code") ?? extractCode(record, "originalCode");
    if (directCode && RETRYABLE_DB_ERROR_CODES.has(directCode)) {
      return true;
    }

    const meta = record["meta"];
    if (meta && typeof meta === "object") {
      const metaRecord = meta as Record<string, unknown>;
      const metaCode =
        extractCode(metaRecord, "code") ?? extractCode(metaRecord, "originalCode");
      if (metaCode && RETRYABLE_DB_ERROR_CODES.has(metaCode)) {
        return true;
      }
      if ("driverAdapterError" in metaRecord) {
        queue.push({ value: metaRecord["driverAdapterError"], depth: depth + 1 });
      }
      if ("cause" in metaRecord) {
        queue.push({ value: metaRecord["cause"], depth: depth + 1 });
      }
    }

    if ("cause" in record && record["cause"] !== undefined) {
      queue.push({ value: record["cause"], depth: depth + 1 });
    }
  }

  return false;
}

export type SerializableRetryOptions = {
  maxRetries?: number;
  baseDelayMs?: number;
};

function sleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Retries a transactional unit of work on Prisma `P2034` or PostgreSQL `40001`/`40P01`
 * serialization/deadlock errors using bounded exponential jittered backoff.
 */
export async function withSerializableRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options?: SerializableRetryOptions,
): Promise<T> {
  const maxRetries = Math.max(0, Math.floor(options?.maxRetries ?? 4));
  const baseDelayMs = Math.max(0, options?.baseDelayMs ?? 25);

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error) {
      if (!isRetryableDbError(error) || attempt >= maxRetries) {
        throw error;
      }

      const maxDelay = baseDelayMs * 2 ** attempt;
      const jitteredDelay = Math.floor(maxDelay * (0.5 + Math.random() * 0.5));
      await sleep(jitteredDelay);
    }
  }
}
