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

