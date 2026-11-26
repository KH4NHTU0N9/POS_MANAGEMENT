import { beforeEach, describe, expect, it, vi } from "vitest";
import { IdempotencyState, OverrideAction, type Prisma } from "@prisma/client";
import {
  computeOverrideConstraintHash,
  consumeOverrideApproval,
  OverrideError,
} from "@/lib/auth/override";
import { isRetryableDbError, withSerializableRetry } from "@/lib/db-retry";

const mockIdempotencyRecord = {
  create: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
  deleteMany: vi.fn(),
};

vi.mock("@/lib/db", () => ({
  prisma: {
    idempotencyRecord: mockIdempotencyRecord,
  },
}));

const { hashRequestPayload, withIdempotency } = await import("@/lib/idempotency");

describe("computeOverrideConstraintHash & consumeOverrideApproval", () => {
  it("produces deterministic SHA-256 hex digest independent of nested key order", () => {
    const hashA = computeOverrideConstraintHash({
      action: OverrideAction.DISCOUNT_OVERRIDE,
      resourceType: "Order",
      resourceId: "order-123",
      params: {
        discountPercent: 20,
        meta: { b: 2, a: 1, ignored: undefined },
        items: [{ z: true, a: "x" }],
      },
    });

    const hashB = computeOverrideConstraintHash({
      action: OverrideAction.DISCOUNT_OVERRIDE,
      resourceType: "Order",
      resourceId: "order-123",
      params: {
        items: [{ a: "x", z: true }],
        meta: { a: 1, b: 2 },
        discountPercent: 20,
      },
    });

    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA).toBe(hashB);
  });

  it("normalizes undefined, null, and empty object params to the same constraint hash", () => {
    const hUndefined = computeOverrideConstraintHash({
      action: OverrideAction.NO_SALE_DRAWER,
      resourceType: "Shift",
      resourceId: "shift-1",
    });
    const hNull = computeOverrideConstraintHash({
      action: OverrideAction.NO_SALE_DRAWER,
      resourceType: "Shift",
      resourceId: "shift-1",
      params: null,
    });
    const hEmpty = computeOverrideConstraintHash({
      action: OverrideAction.NO_SALE_DRAWER,
      resourceType: "Shift",
      resourceId: "shift-1",
      params: {},
    });

    expect(hUndefined).toBe(hNull);
    expect(hNull).toBe(hEmpty);
  });

  it("changes hash when action, resourceId, or params change", () => {
    const base = computeOverrideConstraintHash({
      action: OverrideAction.ITEM_VOID,
      resourceType: "OrderItem",
      resourceId: "item-1",
      params: { qty: 1 },
    });

    const diffAction = computeOverrideConstraintHash({
      action: OverrideAction.CANCEL_ORDER,
      resourceType: "OrderItem",
      resourceId: "item-1",
      params: { qty: 1 },
    });

    const diffResource = computeOverrideConstraintHash({
      action: OverrideAction.ITEM_VOID,
      resourceType: "OrderItem",
      resourceId: "item-2",
      params: { qty: 1 },
    });

    const diffParams = computeOverrideConstraintHash({
      action: OverrideAction.ITEM_VOID,
      resourceType: "OrderItem",
      resourceId: "item-1",
      params: { qty: 2 },
    });

    expect(base).not.toBe(diffAction);
    expect(base).not.toBe(diffResource);
    expect(base).not.toBe(diffParams);
  });

  it("atomically consumes valid single-use OverrideApproval and rejects reuse/mismatch", async () => {
    const usedAt = new Date();
    const txOk = {
      overrideApproval: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue({
          id: "ovr-1",
          approvedByUserId: "mgr-1",
          requestedByUserId: "cashier-1",
          reason: "Customer VIP discount",
          usedAt,
        }),
      },
    } as unknown as Pick<Prisma.TransactionClient, "overrideApproval">;

    const consumed = await consumeOverrideApproval(txOk, {
      overrideToken: "ovr-1",
      branchId: "branch-1",
      action: OverrideAction.DISCOUNT_OVERRIDE,
      resourceType: "Order",
      resourceId: "order-1",
      params: { amount: 50000 },
    });

    expect(consumed).toEqual({
      id: "ovr-1",
      approvedByUserId: "mgr-1",
      requestedByUserId: "cashier-1",
      reason: "Customer VIP discount",
      usedAt,
    });

    const txReject = {
      overrideApproval: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findUnique: vi.fn(),
      },
    } as unknown as Pick<Prisma.TransactionClient, "overrideApproval">;

    await expect(
      consumeOverrideApproval(txReject, {
        overrideToken: "ovr-1",
        branchId: "branch-1",
        action: OverrideAction.DISCOUNT_OVERRIDE,
        resourceType: "Order",
        resourceId: "order-1",
        params: { amount: 50000 },
      }),
    ).rejects.toMatchObject({
      name: "OverrideError",
      status: 403,
    });

    await expect(
      consumeOverrideApproval(txReject, {
        overrideToken: "   ",
        branchId: "branch-1",
        action: OverrideAction.DISCOUNT_OVERRIDE,
        resourceType: "Order",
        resourceId: "order-1",
      }),
    ).rejects.toBeInstanceOf(OverrideError);
  });
});

describe("hashRequestPayload & withIdempotency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("hashes payloads deterministically across key orders, dates, and toJSON objects", () => {
    const date = new Date("2026-11-26T12:00:00.000Z");
    const decimalLike = { toJSON: () => "125000.00" };

    const hash1 = hashRequestPayload({
      method: "CASH",
      amount: decimalLike,
      at: date,
      items: [{ qty: 2, id: "v1" }],
      extra: undefined,
    });
    const hash2 = hashRequestPayload({
      items: [{ id: "v1", qty: 2 }],
      at: "2026-11-26T12:00:00.000Z",
      amount: "125000.00",
      method: "CASH",
    });

    expect(hash1).toMatch(/^[0-9a-f]{64}$/);
    expect(hash1).toBe(hash2);
    expect(hash1).not.toBe(hashRequestPayload({ method: "CARD", amount: "125000.00" }));
  });

  it("executes directly without DB calls when idempotency key is missing", async () => {
    const execute = vi.fn().mockResolvedValue({ status: 201, body: { ok: true } });

    const res = await withIdempotency({
      scope: "orders:pay",
      key: null,
      requestHash: hashRequestPayload({ a: 1 }),
      execute,
    });

    expect(res).toEqual({ status: 201, body: { ok: true }, replayed: false });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(mockIdempotencyRecord.create).not.toHaveBeenCalled();
  });

  it("claims, executes, and completes a fresh idempotency record", async () => {
    mockIdempotencyRecord.create.mockResolvedValue({ id: "idem-1" });
    mockIdempotencyRecord.update.mockResolvedValue({ id: "idem-1" });
    const execute = vi.fn().mockResolvedValue({ status: 200, body: { orderId: "o-1" } });

    const res = await withIdempotency({
      scope: "orders:pay",
      key: "key-1",
      userId: "u-1",
      requestHash: "hash-1",
      execute,
    });

    expect(res).toEqual({ status: 200, body: { orderId: "o-1" }, replayed: false });
    expect(mockIdempotencyRecord.create).toHaveBeenCalledTimes(1);
    expect(mockIdempotencyRecord.update).toHaveBeenCalledWith({
      where: { id: "idem-1" },
      data: {
        state: IdempotencyState.COMPLETED,
        statusCode: 200,
        responseBody: { orderId: "o-1" },
      },
    });
  });

  it("replays completed response on P2002 with matching hash", async () => {
    mockIdempotencyRecord.create.mockRejectedValue({ code: "P2002" });
    mockIdempotencyRecord.findUnique.mockResolvedValue({
      id: "idem-1",
      requestHash: "hash-1",
      state: IdempotencyState.COMPLETED,
      statusCode: 201,
      responseBody: { orderId: "o-1" },
      expiresAt: new Date(Date.now() + 60_000),
    });
    const execute = vi.fn();

    const res = await withIdempotency({
      scope: "orders:pay",
      key: "key-1",
      requestHash: "hash-1",
      execute,
    });

    expect(res).toEqual({ status: 201, body: { orderId: "o-1" }, replayed: true });
    expect(execute).not.toHaveBeenCalled();
  });

  it("returns 422 on payload mismatch and 409 on IN_PROGRESS conflict", async () => {
    mockIdempotencyRecord.create.mockRejectedValue({ code: "P2002" });
    mockIdempotencyRecord.findUnique.mockResolvedValueOnce({
      id: "idem-1",
      requestHash: "different-hash",
      state: IdempotencyState.COMPLETED,
      statusCode: 200,
      responseBody: { ok: true },
      expiresAt: new Date(Date.now() + 60_000),
    });

    const mismatch = await withIdempotency({
      scope: "orders:pay",
      key: "key-1",
      requestHash: "hash-1",
      execute: vi.fn(),
    });
    expect(mismatch.status).toBe(422);
    expect(mismatch.replayed).toBe(false);

    mockIdempotencyRecord.findUnique.mockResolvedValueOnce({
      id: "idem-2",
      requestHash: "hash-1",
      state: IdempotencyState.IN_PROGRESS,
      statusCode: null,
      responseBody: null,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const inFlight = await withIdempotency({
      scope: "orders:pay",
      key: "key-2",
      requestHash: "hash-1",
      execute: vi.fn(),
    });
    expect(inFlight.status).toBe(409);
    expect(inFlight.replayed).toBe(false);
  });

  it("purges expired record and retries claim once, and deletes IN_PROGRESS on execute throw", async () => {
    mockIdempotencyRecord.create
      .mockRejectedValueOnce({ code: "P2002" })
      .mockResolvedValueOnce({ id: "idem-new" });
    mockIdempotencyRecord.findUnique.mockResolvedValueOnce({
      id: "idem-expired",
      requestHash: "old-hash",
      state: IdempotencyState.COMPLETED,
      statusCode: 200,
      responseBody: { old: true },
      expiresAt: new Date(Date.now() - 1000),
    });
    mockIdempotencyRecord.deleteMany.mockResolvedValue({ count: 1 });
    mockIdempotencyRecord.update.mockResolvedValue({ id: "idem-new" });

    const recovered = await withIdempotency({
      scope: "orders:pay",
      key: "key-expired",
      requestHash: "new-hash",
      execute: async () => ({ status: 201, body: { fresh: true } }),
    });

    expect(recovered).toEqual({ status: 201, body: { fresh: true }, replayed: false });
    expect(mockIdempotencyRecord.deleteMany).toHaveBeenCalledTimes(1);

    mockIdempotencyRecord.create.mockResolvedValueOnce({ id: "idem-fail" });
    await expect(
      withIdempotency({
        scope: "orders:pay",
        key: "key-fail",
        requestHash: "hash-fail",
        execute: async () => {
          throw new Error("boom");
        },
      }),
    ).rejects.toThrow("boom");

    expect(mockIdempotencyRecord.deleteMany).toHaveBeenLastCalledWith({
      where: {
        id: "idem-fail",
        state: IdempotencyState.IN_PROGRESS,
      },
    });
  });
});

describe("isRetryableDbError & withSerializableRetry", () => {
  it("recognizes Prisma P2034 and PostgreSQL 40001 / 40P01 codes across direct, meta, and cause shapes", () => {
    expect(isRetryableDbError({ code: "P2034" })).toBe(true);
    expect(isRetryableDbError({ code: "40001" })).toBe(true);
    expect(isRetryableDbError({ code: "40P01" })).toBe(true);
    expect(isRetryableDbError({ meta: { code: "40001" } })).toBe(true);
    expect(isRetryableDbError({ cause: { code: "40P01" } })).toBe(true);
    expect(
      isRetryableDbError({
        meta: { driverAdapterError: { cause: { originalCode: "40001" } } },
      }),
    ).toBe(true);

    expect(isRetryableDbError({ code: "P2002" })).toBe(false);
    expect(isRetryableDbError({ code: "23505" })).toBe(false);
    expect(isRetryableDbError(new Error("Validation error"))).toBe(false);
    expect(isRetryableDbError(null)).toBe(false);

    const cyclic: Record<string, unknown> = { code: "P2025" };
    cyclic.cause = cyclic;
    expect(isRetryableDbError(cyclic)).toBe(false);
  });

  it("retries P2034 and 40P01 errors and succeeds when a subsequent attempt passes", async () => {
    const attempts: number[] = [];
    const result = await withSerializableRetry(
      async (attempt) => {
        attempts.push(attempt);
        if (attempt === 0) {
          throw Object.assign(new Error("Write conflict"), { code: "P2034" });
        }
        if (attempt === 1) {
          throw Object.assign(new Error("Deadlock detected"), { cause: { code: "40P01" } });
        }
        return "committed";
      },
      { maxRetries: 4, baseDelayMs: 1 },
    );

    expect(result).toBe("committed");
    expect(attempts).toEqual([0, 1, 2]);
  });

  it("stops retrying after maxRetries and throws the last retryable error", async () => {
    const fn = vi.fn(async () => {
      throw Object.assign(new Error("Serialization failure"), { meta: { code: "40001" } });
    });

    await expect(
      withSerializableRetry(fn, { maxRetries: 2, baseDelayMs: 1 }),
    ).rejects.toThrow("Serialization failure");
    expect(fn).toHaveBeenCalledTimes(3); // initial + 2 retries
  });

  it("does not retry non-retryable errors", async () => {
    const fn = vi.fn(async () => {
      throw Object.assign(new Error("Unique constraint"), { code: "P2002" });
    });

    await expect(
      withSerializableRetry(fn, { maxRetries: 4, baseDelayMs: 1 }),
    ).rejects.toThrow("Unique constraint");
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
