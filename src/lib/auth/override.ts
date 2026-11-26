import crypto from "node:crypto";
import type { OverrideAction, Prisma } from "@prisma/client";

export class OverrideError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, status = 403, code = "OVERRIDE_INVALID") {
    super(message);
    this.name = "OverrideError";
    this.status = status;
    this.code = code;
  }
}

export type OverrideConstraintInput = {
  action: OverrideAction;
  resourceType: string;
  resourceId: string;
  params?: Record<string, unknown> | null;
};

export type ConsumeOverrideInput = OverrideConstraintInput & {
  overrideToken: string;
  branchId: string;
};

export type ConsumedOverrideApproval = {
  id: string;
  approvedByUserId: string;
  requestedByUserId: string;
  reason: string;
  usedAt: Date;
};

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
 * Computes a deterministic SHA-256 hex digest binding a supervisor override approval
 * to the exact action, target resource, and canonicalized parameters.
 */
export function computeOverrideConstraintHash(input: OverrideConstraintInput): string {
  const canonical = canonicalizeValue({
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    params: input.params ?? {},
  });

  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Atomically consumes a single-use `OverrideApproval` inside a database transaction.
 * Guarantees single-use execution via conditional `updateMany` with `usedAt: null` and `expiresAt > now`.
 */
export async function consumeOverrideApproval(
  tx: Pick<Prisma.TransactionClient, "overrideApproval">,
  input: ConsumeOverrideInput,
): Promise<ConsumedOverrideApproval> {
  const token = input.overrideToken?.trim();
  if (!token) {
    throw new OverrideError("Supervisor override token is required", 403, "OVERRIDE_REQUIRED");
  }

  const constraintHash = computeOverrideConstraintHash({
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    params: input.params,
  });

  const now = new Date();
  const updated = await tx.overrideApproval.updateMany({
    where: {
      id: token,
      branchId: input.branchId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      constraintHash,
      usedAt: null,
      expiresAt: { gt: now },
    },
    data: {
      usedAt: now,
    },
  });

  if (updated.count !== 1) {
    throw new OverrideError(
      "Supervisor override approval is invalid, expired, already used, or does not match this action",
      403,
      "OVERRIDE_INVALID",
    );
  }

  const approval = await tx.overrideApproval.findUnique({
    where: { id: token },
    select: {
      id: true,
      approvedByUserId: true,
      requestedByUserId: true,
      reason: true,
      usedAt: true,
    },
  });

  if (!approval || !approval.usedAt) {
    throw new OverrideError(
      "Supervisor override approval could not be verified",
      403,
      "OVERRIDE_INVALID",
    );
  }

  return {
    id: approval.id,
    approvedByUserId: approval.approvedByUserId,
    requestedByUserId: approval.requestedByUserId,
    reason: approval.reason,
    usedAt: approval.usedAt,
  };
}
