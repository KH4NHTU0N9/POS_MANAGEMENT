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

