import { describe, expect, it, vi } from "vitest";
import { DocumentType, TransactionType } from "@prisma/client";
import {
  ExpiredInventoryError,
  InsufficientInventoryError,
  InventoryDocumentError,
  applyInventoryDocumentStockInTx,
  deductInventory,
  getFlattenedBOM,
  postInventoryConsumptionLedgerInTx,
  restoreInventory,
  type InventoryTx,
} from "@/lib/enterprise/inventory";

function flattenSqlStrings(sqlObj: unknown): string {
  if (sqlObj && typeof sqlObj === "object" && "strings" in sqlObj) {
    const strings = (sqlObj as { strings?: unknown }).strings;
    if (Array.isArray(strings)) {
      return strings.join("?");
    }
  }
  return String(sqlObj ?? "");
}

describe("enterprise inventory", () => {
  it("flattens BOM handling both materialId and childVariantId on same row and detects cycles", async () => {
    const bomByVariant: Record<
      string,
      Array<{ materialId: string | null; childVariantId: string | null; quantity: number }>
    > = {
      combo: [{ materialId: "cup", childVariantId: "coffee", quantity: 1 }],
      coffee: [{ materialId: "beans", childVariantId: null, quantity: 20 }],
      cycleA: [{ materialId: null, childVariantId: "cycleB", quantity: 1 }],
      cycleB: [{ materialId: null, childVariantId: "cycleA", quantity: 1 }],
    };

    const tx = {
      bOM: {
        findMany: vi.fn(async ({ where }: { where: { variantId: string } }) => {
          return bomByVariant[where.variantId] ?? [];
        }),
      },
    } as unknown as InventoryTx;

    const flattened = await getFlattenedBOM(tx, "combo", 2);
    expect(flattened).toEqual([
      { materialId: "cup", totalQuantity: 2 },
      { materialId: "beans", totalQuantity: 40 },
    ]);

    await expect(getFlattenedBOM(tx, "cycleA", 1)).rejects.toThrow(/Cyclic BOM/);
  });

  it("pre-inserts missing InventoryBalance rows ON CONFLICT DO NOTHING, enforces negative stock guard, and computes FEFO weighted cost", async () => {
    const stockBatchUpdate = vi.fn(async () => ({}));
    const balanceUpsert = vi.fn(async () => ({}));
    const txnCreate = vi.fn(async () => ({}));

    const makeTx = (opts: { existingSale?: boolean; balanceQty?: number }) => {
      const executeRaw = vi.fn<(query: unknown) => Promise<number>>(async () => 2);
      const queryRaw = vi
        .fn<(query: unknown) => Promise<unknown>>()
        .mockResolvedValueOnce([
          { materialId: "mat-a", quantity: opts.balanceQty ?? 100 },
          { materialId: "mat-b", quantity: opts.balanceQty ?? 100 },
        ])
        .mockResolvedValueOnce([{ id: "batch-a1", remainingQty: 10, unitCost: 200 }])
        .mockResolvedValueOnce([
          { id: "batch-b1", remainingQty: 10, unitCost: 100 },
          { id: "batch-b2", remainingQty: 20, unitCost: 200 },
        ]);

      return {
        tx: {
          inventoryTransaction: {
            findFirst: vi.fn(async () => (opts.existingSale ? { id: "tx-1" } : null)),
            create: txnCreate,
          },
          bOM: {
            findMany: vi.fn(async () => [
              { materialId: "mat-b", childVariantId: null, quantity: 10 },
            ]),
          },
          modifierOption: {
            findMany: vi.fn(async () => [
              { id: "mod-1", materialId: "mat-a", materialAmount: 5 },
            ]),
          },
          $executeRaw: executeRaw,
          $queryRaw: queryRaw,
          stockBatch: { update: stockBatchUpdate },
          inventoryBalance: { upsert: balanceUpsert },
        } as unknown as InventoryTx,
        executeRaw,
        queryRaw,
      };
    };

    // 1. Idempotency skips duplicate SALE for same orderId
    const skipped = await deductInventory(makeTx({ existingSale: true }).tx, {
      branchId: "b1",
      orderId: "ord-1",
      items: [{ variantId: "v1", quantity: 2 }],
    });
    expect(skipped).toEqual({ skipped: true, deductions: [] });

    // 2. Throws InsufficientInventoryError (status 409) when allowNegative is false
    const lowStock = makeTx({ balanceQty: 5 });
    await expect(
      deductInventory(lowStock.tx, {
        branchId: "b1",
        orderId: "ord-2",
        items: [{ variantId: "v1", quantity: 2, modifierOptionIds: ["mod-1"] }],
        allowNegative: false,
      }),
    ).rejects.toMatchObject({
      name: "InsufficientInventoryError",
      status: 409,
    });
    expect(lowStock.executeRaw).toHaveBeenCalledTimes(1);
    const insertSql = flattenSqlStrings(lowStock.executeRaw.mock.calls[0]?.[0]);
    expect(insertSql).toContain('INSERT INTO "InventoryBalance"');
    expect(insertSql).toContain('ON CONFLICT ("branchId", "materialId") DO NOTHING');

    // 3. Deducts sorted materials (mat-a, mat-b) with FEFO/FIFO weighted cost and expiry filter
    const okRun = makeTx({ balanceQty: 100 });
    const res = await deductInventory(okRun.tx, {
      branchId: "b1",
      orderId: "ord-3",
      items: [
        {
          variantId: "v1",
          quantity: 2,
          modifierOptionIds: [{ modifierOptionId: "mod-1", qty: 1 }],
        },
      ],
      userId: "u1",
    });

    expect(okRun.executeRaw).toHaveBeenCalledTimes(1);
    expect(okRun.executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      okRun.queryRaw.mock.invocationCallOrder[0],
    );
    const batchSelectSql = flattenSqlStrings(okRun.queryRaw.mock.calls[1]?.[0]);
    expect(batchSelectSql).toContain('("expiryDate" IS NULL OR "expiryDate" >= NOW())');

    expect(res.skipped).toBe(false);
    expect(res.deductions).toEqual([
      { materialId: "mat-a", quantity: 10, cost: 200 },
      { materialId: "mat-b", quantity: 20, cost: 150 }, // (10*100 + 10*200) / 20
    ]);
    expect(txnCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          branchId: "b1",
          materialId: "mat-b",
          type: TransactionType.SALE,
          quantity: -20,
          documentId: "ord-3",
          cost: 150,
          userId: "u1",
        }),
      }),
    );
  });

  it("throws ExpiredInventoryError (409) when expired batches block usable non-expired stock and leaves DB untouched", async () => {
    const stockBatchUpdate = vi.fn(async () => ({}));
    const balanceUpsert = vi.fn(async () => ({}));
    const txnCreate = vi.fn(async () => ({}));
    const executeRaw = vi.fn(async () => 1);
    const queryRaw = vi
      .fn()
      // 1. Locked InventoryBalance shows 20 total (>= required 10)
      .mockResolvedValueOnce([{ materialId: "mat-milk", quantity: 20 }])
      // 2. Non-expired FEFO batches only have 4 remaining (< required 10)
      .mockResolvedValueOnce([{ id: "batch-valid", remainingQty: 4, unitCost: 30000 }])
      // 3. Expired batches hold the remaining 16 (4 + 16 = 20 >= 10)
      .mockResolvedValueOnce([{ expiredQty: 16 }]);

    const tx = {
      inventoryTransaction: {
        findFirst: vi.fn(async () => null),
        create: txnCreate,
      },
      bOM: {
        findMany: vi.fn(async () => [
          { materialId: "mat-milk", childVariantId: null, quantity: 5 },
        ]),
      },
      modifierOption: { findMany: vi.fn(async () => []) },
      $executeRaw: executeRaw,
      $queryRaw: queryRaw,
      stockBatch: { update: stockBatchUpdate },
      inventoryBalance: { upsert: balanceUpsert },
    } as unknown as InventoryTx;

    const err = await deductInventory(tx, {
      branchId: "b1",
      orderId: "ord-exp",
      items: [{ variantId: "v-latte", quantity: 2 }],
      allowNegative: false,
    }).catch((e) => e);

    expect(err).toBeInstanceOf(ExpiredInventoryError);
    expect(err).toMatchObject({
      status: 409,
      materialId: "mat-milk",
      available: 4,
      required: 10,
      expiredQuantity: 16,
    });
    expect(stockBatchUpdate).not.toHaveBeenCalled();
    expect(balanceUpsert).not.toHaveBeenCalled();
    expect(txnCreate).not.toHaveBeenCalled();
  });

  it("allows deduction when material has untracked balance (no batches and no expired batches)", async () => {
    const balanceUpsert = vi.fn(async () => ({}));
    const txnCreate = vi.fn(async () => ({}));
    const tx = {
      inventoryTransaction: {
        findFirst: vi.fn(async () => null),
        create: txnCreate,
      },
      bOM: {
        findMany: vi.fn(async () => [
          { materialId: "mat-legacy", childVariantId: null, quantity: 5 },
        ]),
      },
      modifierOption: { findMany: vi.fn(async () => []) },
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ materialId: "mat-legacy", quantity: 50 }])
        .mockResolvedValueOnce([]) // No non-expired batches
        .mockResolvedValueOnce([{ expiredQty: 0 }]), // No expired batches either
      stockBatch: { update: vi.fn(async () => ({})) },
      inventoryBalance: { upsert: balanceUpsert },
    } as unknown as InventoryTx;

    const res = await deductInventory(tx, {
      branchId: "b1",
      orderId: "ord-legacy",
      items: [{ variantId: "v-1", quantity: 2 }],
      allowNegative: false,
    });

    expect(res).toEqual({
      skipped: false,
      deductions: [{ materialId: "mat-legacy", quantity: 10, cost: null }],
    });
    expect(balanceUpsert).toHaveBeenCalledTimes(1);
    expect(txnCreate).toHaveBeenCalledTimes(1);
  });

  it("restores inventory atomically with pre-insert lock and idempotency on cancel", async () => {
    const balanceUpsert = vi.fn(async () => ({}));
    const txnCreate = vi.fn(async () => ({}));
    const batchUpdate = vi.fn(async () => ({}));
    const executeRaw = vi.fn(async () => 1);
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ materialId: "mat-b", quantity: 80 }])
      .mockResolvedValueOnce([{ id: "batch-b2", initialQty: 20, remainingQty: 10 }]);

    const tx = {
      inventoryTransaction: {
        findFirst: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "already" }),
        findMany: vi.fn(async () => [{ materialId: "mat-b", quantity: -20, cost: 150 }]),
        create: txnCreate,
      },
      $executeRaw: executeRaw,
      $queryRaw: queryRaw,
      inventoryBalance: { upsert: balanceUpsert },
      stockBatch: { update: batchUpdate },
    } as unknown as InventoryTx;

    const first = await restoreInventory(tx, { branchId: "b1", orderId: "ord-3", userId: "u1" });
    expect(first.skipped).toBe(false);
    expect(first.restored).toEqual([{ materialId: "mat-b", quantity: 20, cost: 150 }]);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      queryRaw.mock.invocationCallOrder[0],
    );
    expect(balanceUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { quantity: { increment: 20 } },
      }),
    );
    expect(txnCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: TransactionType.ADJUSTMENT,
          quantity: 20,
          documentId: "RESTORE:ord-3",
          cost: 150,
        }),
      }),
    );

    const second = await restoreInventory(tx, { branchId: "b1", orderId: "ord-3", userId: "u1" });
    expect(second).toEqual({ skipped: true, restored: [] });
  });

  it("executes PO inbound, TRANSFER inter-branch, and STOCKTAKE variance documents atomically", async () => {
    // 1. Legacy 0-line document no-ops cleanly
    const noopRes = await applyInventoryDocumentStockInTx({} as InventoryTx, {
      document: { id: "doc-empty", branchId: "b1", type: DocumentType.PO },
      lines: [],
    });
    expect(noopRes).toEqual({ applied: false, lineVariances: [], totalVariance: 0 });

    // 2. PO Inbound creates StockBatch, increments InventoryBalance, records PURCHASE
    const poBalanceUpsert = vi.fn(async () => ({}));
    const poBatchCreate = vi.fn(async () => ({ id: "sb-1" }));
    const poTxnCreate = vi.fn(async () => ({}));
    const poTx = {
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi.fn(async () => [{ materialId: "mat-1", quantity: 10 }]),
      inventoryBalance: { upsert: poBalanceUpsert },
      stockBatch: { create: poBatchCreate },
      inventoryTransaction: { create: poTxnCreate },
    } as unknown as InventoryTx;

    const poRes = await applyInventoryDocumentStockInTx(poTx, {
      document: { id: "doc-po", branchId: "b1", type: DocumentType.PO },
      lines: [
        {
          materialId: "mat-1",
          quantity: 25,
          unitCost: 40000,
          expiryDate: "2027-06-30T00:00:00.000Z",
        },
      ],
      userId: "u-admin",
    });
    expect(poRes.applied).toBe(true);
    expect(poBalanceUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { quantity: { increment: 25 } } }),
    );
    expect(poBatchCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          branchId: "b1",
          materialId: "mat-1",
          initialQty: 25,
          remainingQty: 25,
          unitCost: 40000,
        }),
      }),
    );
    expect(poTxnCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: TransactionType.PURCHASE,
          quantity: 25,
          cost: 40000,
          documentId: "doc-po",
        }),
      }),
    );

    // 3. TRANSFER rejects identical fromBranchId and toBranchId
    await expect(
      applyInventoryDocumentStockInTx({} as InventoryTx, {
        document: {
          id: "doc-tr-bad",
          branchId: "b1",
          type: DocumentType.TRANSFER,
          fromBranchId: "b1",
          toBranchId: "b1",
        },
        lines: [{ materialId: "mat-1", quantity: 5 }],
      }),
    ).rejects.toBeInstanceOf(InventoryDocumentError);

    // 4. TRANSFER debits source branch FEFO and credits destination branch preserving cost/expiry
    const trBalanceUpsert = vi.fn(async () => ({}));
    const trBatchUpdate = vi.fn(async () => ({}));
    const trBatchCreate = vi.fn(async () => ({ id: "sb-dest" }));
    const trTxnCreate = vi.fn(async () => ({}));
    const srcExpiry = new Date("2027-03-15T00:00:00.000Z");
    const trTx = {
      branch: {
        findMany: vi.fn(async () => [{ id: "b1" }, { id: "b2" }]),
      },
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ materialId: "mat-1", quantity: 30 }]) // b1 lock
        .mockResolvedValueOnce([{ materialId: "mat-1", quantity: 5 }]) // b2 lock
        .mockResolvedValueOnce([
          { id: "sb-src", remainingQty: 30, unitCost: 12000, expiryDate: srcExpiry },
        ]), // FEFO batches on b1
      inventoryBalance: { upsert: trBalanceUpsert },
      stockBatch: { update: trBatchUpdate, create: trBatchCreate },
      inventoryTransaction: { create: trTxnCreate },
    } as unknown as InventoryTx;

    const trRes = await applyInventoryDocumentStockInTx(trTx, {
      document: {
        id: "doc-tr",
        branchId: "b1",
        type: DocumentType.TRANSFER,
        fromBranchId: "b1",
        toBranchId: "b2",
      },
      lines: [{ materialId: "mat-1", quantity: 10 }],
      allowNegative: false,
      userId: "u-mgr",
    });
    expect(trRes.applied).toBe(true);
    expect(trBatchCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          branchId: "b2",
          materialId: "mat-1",
          initialQty: 10,
          remainingQty: 10,
          unitCost: 12000,
          expiryDate: srcExpiry,
        }),
      }),
    );
    expect(trTxnCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          branchId: "b1",
          type: TransactionType.TRANSFER_OUT,
          quantity: -10,
          cost: 12000,
        }),
      }),
    );
    expect(trTxnCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          branchId: "b2",
          type: TransactionType.TRANSFER_IN,
          quantity: 10,
          cost: 12000,
        }),
      }),
    );

    // 5. STOCKTAKE computes delta = countedQty - currentBalance and persists varianceQty
    const stLineUpdate = vi.fn(async () => ({}));
    const stBalanceUpsert = vi.fn(async () => ({}));
    const stBatchUpdate = vi.fn(async () => ({}));
    const stTxnCreate = vi.fn(async () => ({}));
    const stTx = {
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ materialId: "mat-1", quantity: 50 }]) // locked balance
        .mockResolvedValueOnce([{ id: "sb-1", remainingQty: 50, unitCost: 2000 }]), // FEFO drain
      inventoryDocumentLine: { update: stLineUpdate },
      inventoryBalance: { upsert: stBalanceUpsert },
      stockBatch: { update: stBatchUpdate, create: vi.fn() },
      inventoryTransaction: { create: stTxnCreate },
    } as unknown as InventoryTx;

    const stRes = await applyInventoryDocumentStockInTx(stTx, {
      document: { id: "doc-st", branchId: "b1", type: DocumentType.STOCKTAKE },
      lines: [{ id: "line-1", materialId: "mat-1", quantity: 0, countedQty: 45, unitCost: 2000 }],
      allowNegative: false,
      userId: "u-mgr",
    });

    expect(stRes).toEqual({
      applied: true,
      lineVariances: [{ lineId: "line-1", materialId: "mat-1", varianceQty: -5 }],
      totalVariance: -10000,
    });
    expect(stLineUpdate).toHaveBeenCalledWith({
      where: { id: "line-1" },
      data: { varianceQty: -5 },
    });
    expect(stBalanceUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { quantity: 45 } }),
    );
    expect(stTxnCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: TransactionType.ADJUSTMENT,
          quantity: -5,
          cost: 2000,
        }),
      }),
    );
  });

  it("throws InsufficientInventoryError (409) on WASTE outbound when balance is insufficient and allowNegative is false", async () => {
    const tx = {
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi.fn().mockResolvedValueOnce([{ materialId: "mat-1", quantity: 3 }]),
      inventoryBalance: { upsert: vi.fn() },
      stockBatch: { update: vi.fn() },
      inventoryTransaction: { create: vi.fn() },
    } as unknown as InventoryTx;

    await expect(
      applyInventoryDocumentStockInTx(tx, {
        document: { id: "doc-waste", branchId: "b1", type: DocumentType.WASTE },
        lines: [{ materialId: "mat-1", quantity: 8 }],
        allowNegative: false,
      }),
    ).rejects.toBeInstanceOf(InsufficientInventoryError);
  });

  it("handles INTERNAL_USE FEFO outbound with enforceExpiry=true, TransactionType.INTERNAL_USE, and separate 642/641 vs 811 INSERT-only ledger", async () => {
    const balanceUpsert = vi.fn(async () => ({}));
    const batchUpdate = vi.fn(async () => ({}));
    const txnCreate = vi.fn(async () => ({}));
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ materialId: "mat-coffee", quantity: 10 }])
      .mockResolvedValueOnce([{ id: "sb-fresh", remainingQty: 10, unitCost: 25000 }]);

    const iuTx = {
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: queryRaw,
      inventoryBalance: { upsert: balanceUpsert },
      stockBatch: { update: batchUpdate },
      inventoryTransaction: { create: txnCreate },
    } as unknown as InventoryTx;

    const res = await applyInventoryDocumentStockInTx(iuTx, {
      document: { id: "doc-iu-1", branchId: "b1", type: DocumentType.INTERNAL_USE },
      lines: [{ id: "line-iu-1", materialId: "mat-coffee", quantity: 4 }],
      allowNegative: false,
      userId: "u-mgr",
    });

    // Verify expiry filter was applied in FEFO query (enforceExpiry: true)
    const batchSql = flattenSqlStrings(queryRaw.mock.calls[1]?.[0]);
    expect(batchSql).toContain('("expiryDate" IS NULL OR "expiryDate" >= NOW())');

    expect(res).toEqual({
      applied: true,
      lineVariances: [],
      totalVariance: 0,
      consumedLines: [
        { lineId: "line-iu-1", materialId: "mat-coffee", quantity: 4, unitCost: 25000 },
      ],
    });
    expect(txnCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: TransactionType.INTERNAL_USE,
          quantity: -4,
          cost: 25000,
        }),
      }),
    );

    // Throws ExpiredInventoryError (409) when expired batches hold the remaining stock
    const expTx = {
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ materialId: "mat-milk", quantity: 10 }])
        .mockResolvedValueOnce([{ id: "sb-ok", remainingQty: 2, unitCost: 30000 }])
        .mockResolvedValueOnce([{ expiredQty: 8 }]),
      inventoryBalance: { upsert: vi.fn() },
      stockBatch: { update: vi.fn() },
      inventoryTransaction: { create: vi.fn() },
    } as unknown as InventoryTx;

    await expect(
      applyInventoryDocumentStockInTx(expTx, {
        document: { id: "doc-iu-exp", branchId: "b1", type: DocumentType.INTERNAL_USE },
        lines: [{ materialId: "mat-milk", quantity: 5 }],
        allowNegative: false,
      }),
    ).rejects.toBeInstanceOf(ExpiredInventoryError);

    // Ledger posting: strictly INSERT-only separation between INTERNAL_USE (642/641 -> 152) and WASTE (811 -> 152)
    const accCreate = vi.fn(async () => ({ id: "ae-1" }));
    const accFindFirst = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "ae-existing" });
    const ledgerTx = {
      accountingEntry: {
        findFirst: accFindFirst,
        create: accCreate,
      },
    } as unknown as InventoryTx;

    const r1 = await postInventoryConsumptionLedgerInTx(ledgerTx, {
      branchId: "b1",
      documentId: "doc-iu-1",
      code: "XDNB-260615-0001",
      type: "INTERNAL_USE",
      amount: 100000,
      reason: "Cơm nhân viên",
      purpose: "STAFF_MEAL",
    });
    expect(r1).toEqual({
      posted: true,
      debit: "642",
      credit: "152",
      amount: 100000,
      doc: "XDNB-260615-0001",
    });

    const r2 = await postInventoryConsumptionLedgerInTx(ledgerTx, {
      branchId: "b1",
      documentId: "doc-iu-2",
      code: "XDNB-260615-0002",
      type: "INTERNAL_USE",
      amount: 50000,
      reason: "Mời khách dùng thử",
      purpose: "TASTING_SAMPLE",
    });
    expect(r2.debit).toBe("641");

    const r3 = await postInventoryConsumptionLedgerInTx(ledgerTx, {
      branchId: "b1",
      documentId: "doc-w-1",
      code: "XH-260615-0001",
      type: "WASTE",
      amount: 75000,
      reason: "Hỏng nguyên liệu",
    });
    expect(r3.debit).toBe("811");

    // Duplicate doc -> idempotently skipped
    const r4 = await postInventoryConsumptionLedgerInTx(ledgerTx, {
      branchId: "b1",
      documentId: "doc-iu-1",
      code: "XDNB-260615-0001",
      type: "INTERNAL_USE",
      amount: 100000,
    });
    expect(r4.posted).toBe(false);
    expect(accCreate).toHaveBeenCalledTimes(3);
  });
});
