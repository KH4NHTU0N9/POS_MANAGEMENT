import "dotenv/config";
import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthChannel,
  CashEntryType,
  DocumentStatus,
  DocumentType,
  OrderStatus,
  PaymentMethod,
  PayStatus,
  Role,
  TableStatus,
  TransactionType,
} from "@prisma/client";

const cookieJar = vi.hoisted(() => ({
  token: null as string | null,
}));

vi.mock("@/lib/auth/cookies", () => ({
  setSessionCookie: vi.fn(async (token: string) => {
    cookieJar.token = token;
  }),
  clearSessionCookie: vi.fn(async () => {
    cookieJar.token = null;
  }),
  getSessionCookie: vi.fn(async () => cookieJar.token),
}));

import { prisma } from "@/lib/db";
import { signSessionToken, type SessionChannel } from "@/lib/auth/jwt";
import { resetRateLimit } from "@/lib/auth/rate-limit";
import { toNumber } from "@/lib/format";

import {
  DELETE as suppliersDELETE,
  GET as suppliersGET,
  PATCH as suppliersPATCH,
  POST as suppliersPOST,
} from "@/app/api/admin/suppliers/route";
import {
  PATCH as documentsPATCH,
  POST as documentsPOST,
} from "@/app/api/admin/documents/route";
import { POST as branchesPOST } from "@/app/api/admin/branches/route";
import { POST as productsPOST } from "@/app/api/admin/products/route";
import { POST as posOrdersPOST } from "@/app/api/pos/orders/route";
import { POST as checkoutPOST } from "@/app/api/pos/orders/[orderId]/checkout/route";
import { POST as orderTablesPOST } from "@/app/api/pos/orders/[orderId]/tables/route";
import { GET as reportsSummaryGET } from "@/app/api/admin/reports/summary/route";
import { GET as posEndOfDayGET } from "@/app/api/pos/reports/end-of-day/route";

type SeededActor = {
  id: string;
  role: Role;
  branchId: string | null;
  phone: string;
  email: string | null;
};

function jsonReq(
  url: string,
  method: string,
  body?: unknown,
  headers?: Record<string, string>,
): Request {
  return new Request(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(headers ?? {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe("KiotViet Parity P1 Integration Suite (G6, G7, G8, G9, G10 — Real Route Handlers + PostgreSQL 16)", () => {
  let mainBranchId: string;
  let zeroBomVariantId: string;
  let adminActor: SeededActor;
  let cashierActor: SeededActor;
  let waiterActor: SeededActor;

  const createdSessionJtis: string[] = [];
  const createdOrderIds: string[] = [];
  const createdTableIds: string[] = [];
  const createdDocumentIds: string[] = [];
  const createdProductIds: string[] = [];
  const createdVariantIds: string[] = [];
  const createdMaterialIds: string[] = [];
  const createdSupplierIds: string[] = [];
  const createdBranchIds: string[] = [];
  let qaDestManagerUserId: string | null = null;

  async function issueSession(actor: SeededActor, channel: SessionChannel): Promise<string> {
    const jti = crypto.randomUUID();
    const ttlSeconds = 3600;
    await prisma.session.create({
      data: {
        userId: actor.id,
        jti,
        channel: channel === "ADMIN" ? AuthChannel.ADMIN : AuthChannel.POS,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      },
    });
    createdSessionJtis.push(jti);
    return signSessionToken(
      {
        sub: actor.id,
        jti,
        branchId: actor.branchId,
        role: actor.role,
        channel,
      },
      ttlSeconds,
    );
  }

  async function createTempTable(tag: string) {
    const uniq = crypto.randomBytes(4).toString("hex");
    const table = await prisma.table.create({
      data: {
        branchId: mainBranchId,
        name: `QA-P1-${tag}-${uniq}`,
        qrToken: `qa-p1-qr-${tag}-${uniq}`,
        group: "QA KiotViet P1",
        capacity: 4,
        status: TableStatus.AVAILABLE,
      },
    });
    createdTableIds.push(table.id);
    return table;
  }

  async function createTempMaterial(tag: string, unit = "kg") {
    const uniq = crypto.randomBytes(4).toString("hex").toUpperCase();
    const material = await prisma.material.create({
      data: {
        name: `QA-P1-MAT-${tag}-${uniq}`,
        unit,
      },
    });
    createdMaterialIds.push(material.id);
    return material;
  }

  beforeAll(async () => {
    resetRateLimit();

    const branch = await prisma.branch.findUniqueOrThrow({
      where: { name: "Main Branch" },
      select: { id: true },
    });
    mainBranchId = branch.id;

    // Pick a zero-BOM, non-decimal, non-open-price variant with no required modifiers
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: {
        isActive: true,
        isAvailable: true,
        bomItems: { none: {} },
        product: {
          isActive: true,
          allowDecimalQty: false,
          isOpenPrice: false,
          modifierGroups: { none: { minSelect: { gt: 0 } } },
        },
      },
      orderBy: { sku: "asc" },
      select: { id: true },
    });
    zeroBomVariantId = variant.id;

    const seededUsers = await prisma.user.findMany({
      where: { phone: { in: ["0900000000", "0900000001", "0900000004"] } },
      include: { role: true },
    });
    const byPhone = new Map(seededUsers.map((u) => [u.phone, u]));

    const makeActor = (phone: string, role: Role): SeededActor => {
      const u = byPhone.get(phone);
      if (!u) throw new Error(`Seeded user ${phone} not found; run prisma db seed first`);
      return {
        id: u.id,
        role,
        branchId: u.branchId,
        phone: u.phone,
        email: u.email,
      };
    };

    adminActor = makeActor("0900000000", Role.ADMIN);
    cashierActor = makeActor("0900000001", Role.CASHIER);
    waiterActor = makeActor("0900000004", Role.WAITER);

    await prisma.user.updateMany({
      where: { id: { in: [adminActor.id, cashierActor.id, waiterActor.id] } },
      data: { isActive: true, failedAttempts: 0, lockedUntil: null },
    });
  });

  beforeEach(() => {
    cookieJar.token = null;
    resetRateLimit();
  });

  afterAll(async () => {
    cookieJar.token = null;
    resetRateLimit();

    // 1. Delete test sessions & deactivate reusable destination-branch QA manager (never DELETE users referenced by append-only AuditLog)
    if (createdSessionJtis.length > 0) {
      await prisma.session.deleteMany({ where: { jti: { in: createdSessionJtis } } });
    }
    if (qaDestManagerUserId) {
      await prisma.session.deleteMany({ where: { userId: qaDestManagerUserId } });
      await prisma.user.update({
        where: { id: qaDestManagerUserId },
        data: { branchId: null, isActive: false, failedAttempts: 0, lockedUntil: null },
      });
    }

    // 2. Delete OrderTable rows
    if (createdOrderIds.length > 0 || createdTableIds.length > 0) {
      await prisma.orderTable.deleteMany({
        where: {
          OR: [
            ...(createdOrderIds.length > 0 ? [{ orderId: { in: createdOrderIds } }] : []),
            ...(createdTableIds.length > 0 ? [{ tableId: { in: createdTableIds } }] : []),
          ],
        },
      });
    }

    // 3. Clean up Orders WITHOUT violating append-only triggers on BillPrintLog / CashEntry / AccountingEntry
    if (createdOrderIds.length > 0) {
      const [printRefs, cashRefs, acctRefs] = await Promise.all([
        prisma.billPrintLog.findMany({
          where: { orderId: { in: createdOrderIds } },
          select: { orderId: true },
        }),
        prisma.cashEntry.findMany({
          where: { orderId: { in: createdOrderIds } },
          select: { orderId: true },
        }),
        prisma.accountingEntry.findMany({
          where: { orderId: { in: createdOrderIds } },
          select: { orderId: true },
        }),
      ]);

      const pinnedOrderIds = new Set<string>([
        ...printRefs.map((r) => r.orderId),
        ...cashRefs.map((r) => r.orderId).filter((id): id is string => Boolean(id)),
        ...acctRefs.map((r) => r.orderId).filter((id): id is string => Boolean(id)),
      ]);

      const pinnedList = createdOrderIds.filter((id) => pinnedOrderIds.has(id));
      const deletableList = createdOrderIds.filter((id) => !pinnedOrderIds.has(id));

      const payments = await prisma.payment.findMany({
        where: { orderId: { in: createdOrderIds } },
        select: { id: true },
      });
      const paymentIds = payments.map((p) => p.id);
      if (paymentIds.length > 0) {
        await prisma.paymentEvent.deleteMany({ where: { paymentId: { in: paymentIds } } });
        await prisma.payment.deleteMany({ where: { id: { in: paymentIds } } });
      }
      await prisma.orderItem.deleteMany({ where: { orderId: { in: createdOrderIds } } });

      if (pinnedList.length > 0) {
        await prisma.order.updateMany({
          where: { id: { in: pinnedList } },
          data: {
            tableId: null,
            customerId: null,
            status: OrderStatus.CANCELLED,
            debtAmount: 0,
          },
        });
      }

      if (deletableList.length > 0) {
        await prisma.order.deleteMany({ where: { id: { in: deletableList } } });
      }
    }

    // 4. Delete temp Tables
    if (createdTableIds.length > 0) {
      await prisma.table.deleteMany({ where: { id: { in: createdTableIds } } });
    }

    // 5. Delete InventoryDocumentLine & InventoryDocument in strict reverse-FK order
    if (createdDocumentIds.length > 0) {
      await prisma.inventoryDocumentLine.deleteMany({
        where: { documentId: { in: createdDocumentIds } },
      });
      await prisma.inventoryDocument.deleteMany({
        where: { id: { in: createdDocumentIds } },
      });
    }

    // 6. Delete StockBatch, InventoryTransaction, InventoryBalance for temp materials / branches
    if (createdMaterialIds.length > 0 || createdBranchIds.length > 0) {
      const invOr = [
        ...(createdMaterialIds.length > 0 ? [{ materialId: { in: createdMaterialIds } }] : []),
        ...(createdBranchIds.length > 0 ? [{ branchId: { in: createdBranchIds } }] : []),
      ];
      await prisma.stockBatch.deleteMany({ where: { OR: invOr } });
      await prisma.inventoryTransaction.deleteMany({ where: { OR: invOr } });
      await prisma.inventoryBalance.deleteMany({ where: { OR: invOr } });
    }

    // 7. Delete BOM, PriceBookEntry, ProductVariant, Product
    if (createdVariantIds.length > 0 || createdMaterialIds.length > 0) {
      await prisma.bOM.deleteMany({
        where: {
          OR: [
            ...(createdVariantIds.length > 0 ? [{ variantId: { in: createdVariantIds } }] : []),
            ...(createdMaterialIds.length > 0 ? [{ materialId: { in: createdMaterialIds } }] : []),
          ],
        },
      });
    }
    if (createdVariantIds.length > 0) {
      await prisma.priceBookEntry.deleteMany({
        where: { variantId: { in: createdVariantIds } },
      });
    }
    if (createdProductIds.length > 0) {
      await prisma.productVariant.deleteMany({
        where: { productId: { in: createdProductIds } },
      });
      await prisma.product.deleteMany({
        where: { id: { in: createdProductIds } },
      });
    }

    // 8. Delete temp Materials
    if (createdMaterialIds.length > 0) {
      await prisma.material.deleteMany({ where: { id: { in: createdMaterialIds } } });
    }

    // 9. Clean up Suppliers WITHOUT triggering ON DELETE SET NULL on append-only CashEntry
    if (createdSupplierIds.length > 0) {
      const pinnedSupplierCash = await prisma.cashEntry.findMany({
        where: { supplierId: { in: createdSupplierIds } },
        select: { supplierId: true },
      });
      const pinnedSupSet = new Set(
        pinnedSupplierCash.map((r) => r.supplierId).filter((id): id is string => Boolean(id)),
      );
      const pinnedSuppliers = createdSupplierIds.filter((id) => pinnedSupSet.has(id));
      const deletableSuppliers = createdSupplierIds.filter((id) => !pinnedSupSet.has(id));

      if (pinnedSuppliers.length > 0) {
        await prisma.supplier.updateMany({
          where: { id: { in: pinnedSuppliers } },
          data: { debt: 0, isActive: false },
        });
      }
      if (deletableSuppliers.length > 0) {
        await prisma.supplier.deleteMany({ where: { id: { in: deletableSuppliers } } });
      }
    }

    // 10. Clean up temp Branches WITHOUT triggering ON DELETE SET NULL on append-only AuditLog / CashEntry / AccountingEntry
    if (createdBranchIds.length > 0) {
      const [auditRefs, cashRefs, acctRefs, printRefs] = await Promise.all([
        prisma.auditLog.findMany({
          where: { branchId: { in: createdBranchIds } },
          select: { branchId: true },
        }),
        prisma.cashEntry.findMany({
          where: { branchId: { in: createdBranchIds } },
          select: { branchId: true },
        }),
        prisma.accountingEntry.findMany({
          where: { branchId: { in: createdBranchIds } },
          select: { branchId: true },
        }),
        prisma.billPrintLog.findMany({
          where: { branchId: { in: createdBranchIds } },
          select: { branchId: true },
        }),
      ]);
      const pinnedBranchSet = new Set<string>([
        ...auditRefs.map((r) => r.branchId).filter((id): id is string => Boolean(id)),
        ...cashRefs.map((r) => r.branchId),
        ...acctRefs.map((r) => r.branchId),
        ...printRefs.map((r) => r.branchId),
      ]);

      const pinnedBranches = createdBranchIds.filter((id) => pinnedBranchSet.has(id));
      const deletableBranches = createdBranchIds.filter((id) => !pinnedBranchSet.has(id));

      if (pinnedBranches.length > 0) {
        await prisma.branch.updateMany({
          where: { id: { in: pinnedBranches } },
          data: { isActive: false, archivedAt: new Date() },
        });
      }
      if (deletableBranches.length > 0) {
        await prisma.branch.deleteMany({ where: { id: { in: deletableBranches } } });
      }
    }
  });

  // =========================================================================
  // G6: Suppliers & Accounts Payable (GRN -> PURCHASE_RETURN -> Pay -> Guards)
  // =========================================================================
  describe("G6: Suppliers & Accounts Payable lifecycle and anti-fraud guards", () => {
    it("tracks Supplier.debt across GRN, PURCHASE_RETURN, and pay action with CashEntry+AccountingEntry, and blocks overpayment, PATCH debt, and DELETE with debt", async () => {
      const adminToken = await issueSession(adminActor, "ADMIN");
      const mat = await createTempMaterial("G6", "kg");
      const uniq = crypto.randomBytes(3).toString("hex").toUpperCase();
      const supplierCode = `QANCC-${uniq}`;

      // 1. Create Supplier
      cookieJar.token = adminToken;
      const createSupRes = await suppliersPOST(
        jsonReq("http://localhost/api/admin/suppliers", "POST", {
          branchId: mainBranchId,
          code: supplierCode,
          name: `QA Supplier ${uniq}`,
          phone: "02839998888",
        }),
      );
      const createSupBody = (await createSupRes.json()) as {
        supplier?: { id: string; code: string; debt: number };
      };
      expect(createSupRes.status, `Create supplier failed: ${JSON.stringify(createSupBody)}`).toBe(201);
      const supplier = createSupBody.supplier!;
      expect(supplier.debt).toBe(0);
      createdSupplierIds.push(supplier.id);

      // 2. Complete GRN: totalAmount = 1,000,000, paidAmount = 400,000 -> Supplier.debt === 600,000
      const grnRes = await documentsPOST(
        jsonReq("http://localhost/api/admin/documents", "POST", {
          type: DocumentType.GRN,
          code: `QA-GRN-${uniq}`,
          branchId: mainBranchId,
          supplierId: supplier.id,
          paidAmount: 400_000,
          status: DocumentStatus.COMPLETED,
          lines: [{ materialId: mat.id, quantity: 10, unitCost: 100_000 }],
        }),
      );
      const grnBody = (await grnRes.json()) as {
        row?: { id: string; totalAmount: number; paidAmount: number; debtAmount: number; rawStatus: string };
      };
      expect(grnRes.status, `Complete GRN failed: ${JSON.stringify(grnBody)}`).toBe(201);
      expect(grnBody.row?.rawStatus).toBe(DocumentStatus.COMPLETED);
      expect(grnBody.row?.totalAmount).toBe(1_000_000);
      expect(grnBody.row?.paidAmount).toBe(400_000);
      expect(grnBody.row?.debtAmount).toBe(600_000);
      createdDocumentIds.push(grnBody.row!.id);

      const supAfterGrn = await prisma.supplier.findUniqueOrThrow({
        where: { id: supplier.id },
        select: { debt: true },
      });
      expect(Math.round(toNumber(supAfterGrn.debt, 0))).toBe(600_000);

      // 3. Complete PURCHASE_RETURN: 100,000 -> Supplier.debt === 500,000
      const retRes = await documentsPOST(
        jsonReq("http://localhost/api/admin/documents", "POST", {
          type: DocumentType.PURCHASE_RETURN,
          code: `QA-RET-${uniq}`,
          branchId: mainBranchId,
          supplierId: supplier.id,
          status: DocumentStatus.COMPLETED,
          lines: [{ materialId: mat.id, quantity: 1, unitCost: 100_000 }],
        }),
      );
      const retBody = (await retRes.json()) as {
        row?: { id: string; totalAmount: number; rawStatus: string };
      };
      expect(retRes.status, `Complete PURCHASE_RETURN failed: ${JSON.stringify(retBody)}`).toBe(201);
      expect(retBody.row?.rawStatus).toBe(DocumentStatus.COMPLETED);
      expect(retBody.row?.totalAmount).toBe(100_000);
      createdDocumentIds.push(retBody.row!.id);

      const supAfterReturn = await prisma.supplier.findUniqueOrThrow({
        where: { id: supplier.id },
        select: { debt: true },
      });
      expect(Math.round(toNumber(supAfterReturn.debt, 0))).toBe(500_000);

      // 4. POST /api/admin/suppliers { action: "pay", amount: 300,000 } -> Supplier.debt === 200,000
      //    + CashEntry(EXPENSE, supplierId) + AccountingEntry(331 -> 1111)
      const payRes = await suppliersPOST(
        jsonReq("http://localhost/api/admin/suppliers", "POST", {
          action: "pay",
          branchId: mainBranchId,
          supplierId: supplier.id,
          amount: 300_000,
          paymentMethod: "CASH",
          note: "Thanh toán công nợ đợt 1",
        }),
      );
      const payBody = (await payRes.json()) as {
        ok?: boolean;
        supplier?: { debt: number };
        cashEntry?: { id: string; code: string; type: string; supplierId: string; amount: number };
        accountingEntry?: { id: string; doc: string; debit: string; credit: string; amount: number };
      };
      expect(payRes.status, `Pay supplier debt failed: ${JSON.stringify(payBody)}`).toBe(201);
      expect(payBody.ok).toBe(true);
      expect(payBody.supplier?.debt).toBe(200_000);
      expect(payBody.cashEntry?.type).toBe(CashEntryType.EXPENSE);
      expect(payBody.cashEntry?.supplierId).toBe(supplier.id);
      expect(payBody.cashEntry?.amount).toBe(300_000);
      expect(payBody.accountingEntry?.debit).toBe("331");
      expect(payBody.accountingEntry?.credit).toBe("1111");
      expect(payBody.accountingEntry?.amount).toBe(300_000);

      // Verify DB rows directly
      const [supAfterPay, dbCash, dbAcct] = await Promise.all([
        prisma.supplier.findUniqueOrThrow({ where: { id: supplier.id }, select: { debt: true } }),
        prisma.cashEntry.findUnique({ where: { id: payBody.cashEntry!.id } }),
        prisma.accountingEntry.findUnique({ where: { id: payBody.accountingEntry!.id } }),
      ]);
      expect(Math.round(toNumber(supAfterPay.debt, 0))).toBe(200_000);
      expect(dbCash?.type).toBe(CashEntryType.EXPENSE);
      expect(dbCash?.supplierId).toBe(supplier.id);
      expect(Math.round(toNumber(dbCash?.amount, 0))).toBe(300_000);
      expect(dbAcct?.debit).toBe("331");
      expect(dbAcct?.credit).toBe("1111");
      expect(Math.round(toNumber(dbAcct?.amount, 0))).toBe(300_000);

      // Verify GET /api/admin/suppliers summary reflects debt & history
      const listRes = await suppliersGET(
        new Request(
          `http://localhost/api/admin/suppliers?branchId=${mainBranchId}&q=${encodeURIComponent(supplierCode)}`,
        ),
      );
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as {
        suppliers: Array<{ id: string; debt: number; totalPurchased: number; totalReturned: number }>;
      };
      const listed = listBody.suppliers.find((s) => s.id === supplier.id);
      expect(listed?.debt).toBe(200_000);
      expect(listed?.totalPurchased).toBe(1_000_000);
      expect(listed?.totalReturned).toBe(100_000);

      // 5. Reject overpayment (400 PAYMENT_EXCEEDS_DEBT)
      const overpayRes = await suppliersPOST(
        jsonReq("http://localhost/api/admin/suppliers", "POST", {
          action: "pay",
          branchId: mainBranchId,
          supplierId: supplier.id,
          amount: 250_000,
          paymentMethod: "CASH",
        }),
      );
      const overpayBody = (await overpayRes.json()) as { code?: string };
      expect(overpayRes.status).toBe(400);
      expect(overpayBody.code).toBe("PAYMENT_EXCEEDS_DEBT");

      // 6. Reject direct PATCH debt mutation (400 DEBT_UPDATE_FORBIDDEN)
      const patchDebtRes = await suppliersPATCH(
        jsonReq("http://localhost/api/admin/suppliers", "PATCH", {
          id: supplier.id,
          branchId: mainBranchId,
          debt: 0,
        }),
      );
      const patchDebtBody = (await patchDebtRes.json()) as { code?: string };
      expect(patchDebtRes.status).toBe(400);
      expect(patchDebtBody.code).toBe("DEBT_UPDATE_FORBIDDEN");

      // 7. Reject DELETE while debt > 0 (409 SUPPLIER_HAS_DEBT)
      const deleteDebtRes = await suppliersDELETE(
        new Request(
          `http://localhost/api/admin/suppliers?branchId=${mainBranchId}&id=${supplier.id}`,
          { method: "DELETE" },
        ),
      );
      const deleteDebtBody = (await deleteDebtRes.json()) as { code?: string };
      expect(deleteDebtRes.status).toBe(409);
      expect(deleteDebtBody.code).toBe("SUPPLIER_HAS_DEBT");
    });
  });

  // =========================================================================
  // G7: 2-Step Inter-Branch Transfer (IN_TRANSIT -> COMPLETED with variance)
  // =========================================================================
  describe("G7: 2-Step Inter-Branch Transfer (dispatch IN_TRANSIT -> receive COMPLETED)", () => {
    it("decrements source on IN_TRANSIT while destination stays unchanged, then credits countedQty with preserved cost/expiry and records transit variance on receipt", async () => {
      const adminToken = await issueSession(adminActor, "ADMIN");
      const uniq = crypto.randomBytes(3).toString("hex").toUpperCase();

      // 1. Create temp 2nd branch
      cookieJar.token = adminToken;
      const branchRes = await branchesPOST(
        jsonReq("http://localhost/api/admin/branches", "POST", {
          name: `QA Transfer Dest ${uniq}`,
          address: "99 Test Transfer St",
        }),
      );
      const branchBody = (await branchRes.json()) as { branch?: { id: string; name: string } };
      expect(branchRes.status, `Create dest branch failed: ${JSON.stringify(branchBody)}`).toBe(201);
      const destBranchId = branchBody.branch!.id;
      createdBranchIds.push(destBranchId);

      // Seed isolated material + balance + FEFO StockBatch at Main Branch
      const mat = await createTempMaterial("G7", "kg");
      const batchExpiry = new Date("2027-06-15T00:00:00.000Z");
      const batchUnitCost = 75_000;

      await prisma.inventoryBalance.create({
        data: { branchId: mainBranchId, materialId: mat.id, quantity: 20 },
      });
      await prisma.stockBatch.create({
        data: {
          branchId: mainBranchId,
          materialId: mat.id,
          initialQty: 20,
          remainingQty: 20,
          unitCost: batchUnitCost,
          expiryDate: batchExpiry,
        },
      });

      // 2. Step 1: Dispatch TRANSFER as IN_TRANSIT (quantity: 10)
      const dispatchRes = await documentsPOST(
        jsonReq("http://localhost/api/admin/documents", "POST", {
          type: DocumentType.TRANSFER,
          code: `QA-CK-${uniq}`,
          branchId: mainBranchId,
          fromBranchId: mainBranchId,
          toBranchId: destBranchId,
          status: DocumentStatus.IN_TRANSIT,
          lines: [{ materialId: mat.id, quantity: 10 }],
        }),
      );
      const dispatchBody = (await dispatchRes.json()) as {
        row?: {
          id: string;
          rawStatus: string;
          lines: Array<{ id: string; materialId: string; quantity: number; unitCost: number; expiryDate: string | null }>;
        };
      };
      expect(dispatchRes.status, `Dispatch transfer failed: ${JSON.stringify(dispatchBody)}`).toBe(201);
      const transferDoc = dispatchBody.row!;
      expect(transferDoc.rawStatus).toBe(DocumentStatus.IN_TRANSIT);
      expect(transferDoc.lines).toHaveLength(1);
      expect(transferDoc.lines[0]?.unitCost).toBe(batchUnitCost);
      expect(transferDoc.lines[0]?.expiryDate).toBe(batchExpiry.toISOString());
      createdDocumentIds.push(transferDoc.id);

      // Verify source decremented (20 -> 10) while destination is still untouched
      const [srcBalMid, dstBalMid, dstBatchesMid, outTx] = await Promise.all([
        prisma.inventoryBalance.findUnique({
          where: { branchId_materialId: { branchId: mainBranchId, materialId: mat.id } },
        }),
        prisma.inventoryBalance.findUnique({
          where: { branchId_materialId: { branchId: destBranchId, materialId: mat.id } },
        }),
        prisma.stockBatch.findMany({
          where: { branchId: destBranchId, materialId: mat.id },
        }),
        prisma.inventoryTransaction.findFirst({
          where: {
            branchId: mainBranchId,
            materialId: mat.id,
            type: TransactionType.TRANSFER_OUT,
            documentId: transferDoc.id,
          },
        }),
      ]);
      expect(toNumber(srcBalMid?.quantity, 0)).toBe(10);
      expect(dstBalMid).toBeNull();
      expect(dstBatchesMid).toHaveLength(0);
      expect(outTx).not.toBeNull();
      expect(toNumber(outTx?.quantity, 0)).toBe(-10);

      // 3. Step 2: Source branch user cannot confirm receipt for destination (403);
      //    Destination branch manager confirms receipt (IN_TRANSIT -> COMPLETED) with countedQty = 8 (< 10)
      const sourceSelfReceiveRes = await documentsPATCH(
        jsonReq("http://localhost/api/admin/documents", "PATCH", {
          id: transferDoc.id,
          status: DocumentStatus.COMPLETED,
          lines: [
            {
              id: transferDoc.lines[0]!.id,
              materialId: mat.id,
              countedQty: 8,
            },
          ],
        }),
      );
      expect(sourceSelfReceiveRes.status).toBe(403);

      const managerRole = await prisma.userRole.findUniqueOrThrow({ where: { name: "MANAGER" } });
      const destManager = await prisma.user.upsert({
        where: { phone: "0999000017" },
        update: {
          email: "qa-g7-dest-mgr@krinnt.local",
          name: "QA G7 Destination Manager",
          roleId: managerRole.id,
          branchId: destBranchId,
          isActive: true,
          failedAttempts: 0,
          lockedUntil: null,
        },
        create: {
          phone: "0999000017",
          email: "qa-g7-dest-mgr@krinnt.local",
          name: "QA G7 Destination Manager",
          roleId: managerRole.id,
          branchId: destBranchId,
          isActive: true,
        },
      });
      qaDestManagerUserId = destManager.id;

      const destManagerToken = await issueSession(
        {
          id: destManager.id,
          role: Role.MANAGER,
          branchId: destBranchId,
          phone: destManager.phone,
          email: destManager.email,
        },
        "ADMIN",
      );

      cookieJar.token = destManagerToken;
      const receiveRes = await documentsPATCH(
        jsonReq("http://localhost/api/admin/documents", "PATCH", {
          id: transferDoc.id,
          branchId: destBranchId,
          status: DocumentStatus.COMPLETED,
          lines: [
            {
              id: transferDoc.lines[0]!.id,
              materialId: mat.id,
              countedQty: 8,
            },
          ],
        }),
      );
      const receiveBody = (await receiveRes.json()) as {
        row?: {
          id: string;
          rawStatus: string;
          variance: number;
          lines: Array<{ quantity: number; countedQty: number | null; varianceQty: number | null }>;
        };
      };
      expect(receiveRes.status, `Receive transfer failed: ${JSON.stringify(receiveBody)}`).toBe(200);
      expect(receiveBody.row?.rawStatus).toBe(DocumentStatus.COMPLETED);
      expect(receiveBody.row?.lines[0]?.countedQty).toBe(8);
      expect(receiveBody.row?.lines[0]?.varianceQty).toBe(-2);
      // Transit variance = (8 - 10) * 75,000 = -150,000
      expect(receiveBody.row?.variance).toBe(-150_000);

      // Verify destination stock incremented by countedQty (8) & StockBatch preserves cost + expiryDate
      const [dstBalEnd, dstBatchesEnd, inTx] = await Promise.all([
        prisma.inventoryBalance.findUnique({
          where: { branchId_materialId: { branchId: destBranchId, materialId: mat.id } },
        }),
        prisma.stockBatch.findMany({
          where: { branchId: destBranchId, materialId: mat.id },
        }),
        prisma.inventoryTransaction.findFirst({
          where: {
            branchId: destBranchId,
            materialId: mat.id,
            type: TransactionType.TRANSFER_IN,
            documentId: transferDoc.id,
          },
        }),
      ]);
      expect(toNumber(dstBalEnd?.quantity, 0)).toBe(8);
      expect(dstBatchesEnd).toHaveLength(1);
      expect(toNumber(dstBatchesEnd[0]?.initialQty, 0)).toBe(8);
      expect(toNumber(dstBatchesEnd[0]?.remainingQty, 0)).toBe(8);
      expect(toNumber(dstBatchesEnd[0]?.unitCost, 0)).toBe(batchUnitCost);
      expect(dstBatchesEnd[0]?.expiryDate?.toISOString()).toBe(batchExpiry.toISOString());
      expect(inTx).not.toBeNull();
      expect(toNumber(inTx?.quantity, 0)).toBe(8);
      expect(toNumber(inTx?.cost, 0)).toBe(batchUnitCost);
    });
  });

  // =========================================================================
  // G8: Decimal Weight & Open Price (+ BOM Scaling & Integer Guard)
  // =========================================================================
  describe("G8: Decimal weight & open-price ordering with BOM scaling and integer-qty guard", () => {
    it("allows cashier to order decimal weight at custom market open price without Manager PIN, scales BOM by 1.25, and rejects 1.5 qty on non-decimal product", async () => {
      const adminToken = await issueSession(adminActor, "ADMIN");
      const cashierToken = await issueSession(cashierActor, "POS");
      const uniq = crypto.randomBytes(3).toString("hex").toUpperCase();

      // 1. Seed isolated material & stock for BOM scaling verification
      const mat = await createTempMaterial("G8-SEAFOOD", "kg");
      await prisma.inventoryBalance.create({
        data: { branchId: mainBranchId, materialId: mat.id, quantity: 10 },
      });
      await prisma.stockBatch.create({
        data: {
          branchId: mainBranchId,
          materialId: mat.id,
          initialQty: 10,
          remainingQty: 10,
          unitCost: 160_000,
        },
      });

      // 2. Create temp product (allowDecimalQty: true, isOpenPrice: true, unit: "Kg") via Admin API
      cookieJar.token = adminToken;
      const prodRes = await productsPOST(
        jsonReq("http://localhost/api/admin/products", "POST", {
          name: `QA Hải sản tươi sống ${uniq}`,
          unit: "Kg",
          allowDecimalQty: true,
          isOpenPrice: true,
          price: 200_000,
          branchId: mainBranchId,
        }),
      );
      const prodBody = (await prodRes.json()) as {
        product?: {
          id: string;
          unit: string;
          allowDecimalQty: boolean;
          isOpenPrice: boolean;
          variants: Array<{ id: string }>;
        };
      };
      expect(prodRes.status, `Create decimal/open-price product failed: ${JSON.stringify(prodBody)}`).toBe(201);
      const createdProd = prodBody.product!;
      expect(createdProd.allowDecimalQty).toBe(true);
      expect(createdProd.isOpenPrice).toBe(true);
      expect(createdProd.unit).toBe("Kg");
      const openVariantId = createdProd.variants[0]!.id;
      createdProductIds.push(createdProd.id);
      createdVariantIds.push(openVariantId);

      // Attach BOM: 1.2 kg raw material per 1 Kg sold -> 1.25 Kg order deducts 1.5 kg
      await prisma.bOM.create({
        data: {
          variantId: openVariantId,
          materialId: mat.id,
          quantity: 1.2,
        },
      });

      // 3. Cashier (no price.override, no Manager PIN) orders qty: 1.25 at custom market unitPrice: 240,000
      const table1 = await createTempTable("g8-open");
      cookieJar.token = cashierToken;
      const orderRes = await posOrdersPOST(
        jsonReq("http://localhost/api/pos/orders", "POST", {
          tableId: table1.id,
          channel: "DINE_IN",
          items: [{ variantId: openVariantId, qty: 1.25, unitPrice: 240_000 }],
        }),
      );
      const orderBody = (await orderRes.json()) as {
        success?: boolean;
        data?: {
          order?: {
            id: string;
            pricing?: { subtotal?: number };
            items: Array<{ quantity: number; unitPrice: number }>;
          };
        };
      };
      expect(orderRes.status, `Open-price decimal order failed: ${JSON.stringify(orderBody)}`).toBe(201);
      const order = orderBody.data!.order!;
      createdOrderIds.push(order.id);
      expect(order.items[0]?.quantity).toBe(1.25);
      expect(order.items[0]?.unitPrice).toBe(240_000);
      expect(order.pricing?.subtotal).toBe(300_000);

      // Verify BOM scaled by 1.25 (1.2 * 1.25 = 1.5 deducted -> 10 - 1.5 = 8.5 remaining)
      const [balAfter, saleTx] = await Promise.all([
        prisma.inventoryBalance.findUniqueOrThrow({
          where: { branchId_materialId: { branchId: mainBranchId, materialId: mat.id } },
        }),
        prisma.inventoryTransaction.findFirst({
          where: {
            branchId: mainBranchId,
            materialId: mat.id,
            type: TransactionType.SALE,
            documentId: { startsWith: `${order.id}:item:` },
          },
        }),
      ]);
      expect(toNumber(balAfter.quantity, 0)).toBe(8.5);
      expect(saleTx).not.toBeNull();
      expect(toNumber(saleTx?.quantity, 0)).toBe(-1.5);

      // 4. Non-decimal product rejects qty: 1.5 with 400 INTEGER_QTY_REQUIRED
      const table2 = await createTempTable("g8-int");
      const rejectRes = await posOrdersPOST(
        jsonReq("http://localhost/api/pos/orders", "POST", {
          tableId: table2.id,
          channel: "DINE_IN",
          items: [{ variantId: zeroBomVariantId, qty: 1.5 }],
        }),
      );
      const rejectBody = (await rejectRes.json()) as {
        success?: boolean;
        error?: { code?: string; message?: string };
      };
      expect(rejectRes.status).toBe(400);
      expect(rejectBody.success).toBe(false);
      expect(rejectBody.error?.code).toBe("INTEGER_QTY_REQUIRED");
    });
  });

  // =========================================================================
  // G9: Multi-Table Binding (OrderTable) & Simultaneous Checkout Release
  // =========================================================================
  describe("G9: Multi-Table Binding (OrderTable) & simultaneous release on checkout", () => {
    it("attaches a second table, blocks conflicting attach (409), exposes combined displayTableName, and releases BOTH tables on PAID checkout", async () => {
      const cashierToken = await issueSession(cashierActor, "POS");
      const tableA = await createTempTable("g9-A");
      const tableB = await createTempTable("g9-B");
      const tableC = await createTempTable("g9-C");

      // 1. Create Order 1 on tableA
      cookieJar.token = cashierToken;
      const create1Res = await posOrdersPOST(
        jsonReq("http://localhost/api/pos/orders", "POST", {
          tableId: tableA.id,
          channel: "DINE_IN",
          items: [{ variantId: zeroBomVariantId, qty: 2 }],
        }),
      );
      const create1Body = (await create1Res.json()) as {
        data?: { order?: { id: string; totalAmount: number } };
      };
      expect(create1Res.status).toBe(201);
      const order1 = create1Body.data!.order!;
      createdOrderIds.push(order1.id);

      // 2. Attach tableB to Order 1 via POST /api/pos/orders/[id]/tables
      const attachRes = await orderTablesPOST(
        jsonReq(`http://localhost/api/pos/orders/${order1.id}/tables`, "POST", {
          tableId: tableB.id,
        }),
        { params: Promise.resolve({ orderId: order1.id }) },
      );
      const attachBody = (await attachRes.json()) as {
        ok?: boolean;
        order?: {
          displayTableName: string | null;
          linkedTables: Array<{ id: string; name: string; isPrimary: boolean }>;
        };
        table?: { id: string; status: string };
      };
      expect(attachRes.status, `Attach tableB failed: ${JSON.stringify(attachBody)}`).toBe(201);
      expect(attachBody.ok).toBe(true);
      expect(attachBody.table?.status).toBe(TableStatus.OCCUPIED);
      expect(attachBody.order?.displayTableName).toContain(tableA.name);
      expect(attachBody.order?.displayTableName).toContain(tableB.name);
      expect(attachBody.order?.linkedTables).toHaveLength(2);

      // Verify both tableA & tableB are OCCUPIED in DB
      const [dbAMid, dbBMid] = await Promise.all([
        prisma.table.findUniqueOrThrow({ where: { id: tableA.id }, select: { status: true } }),
        prisma.table.findUniqueOrThrow({ where: { id: tableB.id }, select: { status: true } }),
      ]);
      expect(dbAMid.status).toBe(TableStatus.OCCUPIED);
      expect(dbBMid.status).toBe(TableStatus.OCCUPIED);

      // 3. Another order on tableC CANNOT attach tableB -> 409 TABLE_OCCUPIED
      const create2Res = await posOrdersPOST(
        jsonReq("http://localhost/api/pos/orders", "POST", {
          tableId: tableC.id,
          channel: "DINE_IN",
          items: [{ variantId: zeroBomVariantId, qty: 1 }],
        }),
      );
      const create2Body = (await create2Res.json()) as { data?: { order?: { id: string } } };
      expect(create2Res.status).toBe(201);
      const order2Id = create2Body.data!.order!.id;
      createdOrderIds.push(order2Id);

      const conflictAttachRes = await orderTablesPOST(
        jsonReq(`http://localhost/api/pos/orders/${order2Id}/tables`, "POST", {
          tableId: tableB.id,
        }),
        { params: Promise.resolve({ orderId: order2Id }) },
      );
      const conflictAttachBody = (await conflictAttachRes.json()) as { code?: string };
      expect(conflictAttachRes.status).toBe(409);
      expect(conflictAttachBody.code).toBe("TABLE_OCCUPIED");

      // 4. Checkout Order 1 as PAID -> BOTH tableA and tableB released simultaneously to AVAILABLE
      const checkoutRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order1.id}/checkout`, "POST", {
          paymentMethod: PaymentMethod.CASH,
          amountPaid: order1.totalAmount,
        }),
        { params: Promise.resolve({ orderId: order1.id }) },
      );
      const checkoutBody = (await checkoutRes.json()) as {
        success?: boolean;
        data?: { order?: { paymentStatus: string } };
      };
      expect(checkoutRes.status).toBe(200);
      expect(checkoutBody.data?.order?.paymentStatus).toBe(PayStatus.PAID);

      const [dbAEnd, dbBEnd] = await Promise.all([
        prisma.table.findUniqueOrThrow({ where: { id: tableA.id }, select: { status: true } }),
        prisma.table.findUniqueOrThrow({ where: { id: tableB.id }, select: { status: true } }),
      ]);
      expect(dbAEnd.status).toBe(TableStatus.AVAILABLE);
      expect(dbBEnd.status).toBe(TableStatus.AVAILABLE);
    });
  });

  // =========================================================================
  // G10: End-of-Day 4-Tab, Per-Dish Profitability, P&L & POS RBAC
  // =========================================================================
  describe("G10: End-of-Day 4-Tab, Per-Dish Profit & P&L reporting + POS RBAC", () => {
    it("returns dishProfitability, balanced P&L, and 4-tab endOfDay on admin summary, and allows CASHIER (200) while blocking WAITER (403) on POS end-of-day", async () => {
      const adminToken = await issueSession(adminActor, "ADMIN");
      const cashierToken = await issueSession(cashierActor, "POS");
      const waiterToken = await issueSession(waiterActor, "POS");

      // Ensure at least one paid order exists today so dishProfitability & endOfDay have live sales rows
      const table = await createTempTable("g10-rpt");
      cookieJar.token = cashierToken;
      const createRes = await posOrdersPOST(
        jsonReq("http://localhost/api/pos/orders", "POST", {
          tableId: table.id,
          channel: "DINE_IN",
          items: [{ variantId: zeroBomVariantId, qty: 2 }],
        }),
      );
      const createBody = (await createRes.json()) as {
        data?: { order?: { id: string; totalAmount: number } };
      };
      expect(createRes.status).toBe(201);
      const order = createBody.data!.order!;
      createdOrderIds.push(order.id);

      const payRes = await checkoutPOST(
        jsonReq(`http://localhost/api/pos/orders/${order.id}/checkout`, "POST", {
          paymentMethod: PaymentMethod.CASH,
          amountPaid: order.totalAmount,
        }),
        { params: Promise.resolve({ orderId: order.id }) },
      );
      expect(payRes.status).toBe(200);

      // 1. GET /api/admin/reports/summary?range=today as ADMIN
      cookieJar.token = adminToken;
      const summaryRes = await reportsSummaryGET(
        new Request(
          `http://localhost/api/admin/reports/summary?range=today&branchId=${mainBranchId}`,
        ),
      );
      const summaryBody = (await summaryRes.json()) as {
        summary?: {
          dishProfitability: Array<{
            productId: string;
            name: string;
            categoryName: string;
            unit: string;
            qtySold: number;
            revenue: number;
            estimatedCogs: number;
            grossProfit: number;
            grossMarginPct: number;
          }>;
          pnl: {
            grossSales: number;
            discounts: number;
            pointsDiscount: number;
            refunds: number;
            netRevenue: number;
            cogs: number;
            grossProfit: number;
            grossMarginPct: number;
            operatingExpenses: number;
            wasteCost: number;
            netProfit: number;
            netMarginPct: number;
            expenseBreakdown: Array<{ category: string; amount: number }>;
          };
          endOfDay: {
            sales: {
              revenue: number;
              orders: number;
              paidOrders: number;
              cancelledOrders: number;
              refunds: number;
              avgTicketSize: number;
              totalDiscount: number;
              pointsDiscount: number;
              taxTotal: number;
            };
            cashflow: {
              totalIncome: number;
              totalExpense: number;
              netCashflow: number;
              byCategory: Array<{ type: string; category: string; count: number; amount: number }>;
            };
            products: {
              totalQtySold: number;
              totalRevenue: number;
              items: Array<{ productId: string; name: string; qty: number; revenue: number }>;
            };
            channelsAndTables: {
              channels: Array<{ channel: string; orders: number; revenue: number }>;
              topTables: Array<{ tableName: string; orders: number; revenue: number }>;
            };
          };
        };
      };
      expect(summaryRes.status, `Admin summary report failed: ${JSON.stringify(summaryBody)}`).toBe(200);
      const summary = summaryBody.summary!;

      // Verify dishProfitability
      expect(Array.isArray(summary.dishProfitability)).toBe(true);
      expect(summary.dishProfitability.length).toBeGreaterThanOrEqual(1);
      for (const dish of summary.dishProfitability) {
        expect(dish.grossProfit).toBe(dish.revenue - dish.estimatedCogs);
      }

      // Verify P&L exact identities
      expect(summary.pnl.grossProfit).toBe(summary.pnl.netRevenue - summary.pnl.cogs);
      expect(summary.pnl.netProfit).toBe(
        summary.pnl.grossProfit - summary.pnl.operatingExpenses - summary.pnl.wasteCost,
      );
      expect(Array.isArray(summary.pnl.expenseBreakdown)).toBe(true);

      // Verify 4-tab endOfDay structure
      expect(summary.endOfDay.sales.paidOrders).toBeGreaterThanOrEqual(1);
      expect(summary.endOfDay.sales.revenue).toBeGreaterThan(0);
      expect(summary.endOfDay.cashflow.netCashflow).toBe(
        summary.endOfDay.cashflow.totalIncome - summary.endOfDay.cashflow.totalExpense,
      );
      expect(Array.isArray(summary.endOfDay.cashflow.byCategory)).toBe(true);
      expect(summary.endOfDay.products.items.length).toBeGreaterThanOrEqual(1);
      expect(summary.endOfDay.channelsAndTables.channels.length).toBeGreaterThanOrEqual(1);
      expect(Array.isArray(summary.endOfDay.channelsAndTables.topTables)).toBe(true);

      // 2. GET /api/pos/reports/end-of-day allows CASHIER (200)
      cookieJar.token = cashierToken;
      const cashierEodRes = await posEndOfDayGET(
        new Request("http://localhost/api/pos/reports/end-of-day"),
      );
      const cashierEodBody = (await cashierEodRes.json()) as {
        branchId?: string;
        sales?: { paidOrders: number; revenue: number };
        cashflow?: { totalIncome: number; totalExpense: number; netCashflow: number };
        products?: { items: unknown[] };
        channelsAndTables?: { channels: unknown[]; topTables: unknown[] };
      };
      expect(cashierEodRes.status, `Cashier EOD failed: ${JSON.stringify(cashierEodBody)}`).toBe(200);
      expect(cashierEodBody.branchId).toBe(mainBranchId);
      expect(cashierEodBody.sales?.paidOrders).toBeGreaterThanOrEqual(1);
      expect(cashierEodBody.cashflow?.netCashflow).toBe(
        (cashierEodBody.cashflow?.totalIncome ?? 0) - (cashierEodBody.cashflow?.totalExpense ?? 0),
      );
      expect(Array.isArray(cashierEodBody.products?.items)).toBe(true);
      expect(Array.isArray(cashierEodBody.channelsAndTables?.channels)).toBe(true);
      expect(Array.isArray(cashierEodBody.channelsAndTables?.topTables)).toBe(true);

      // 3. GET /api/pos/reports/end-of-day blocks WAITER (403)
      cookieJar.token = waiterToken;
      const waiterEodRes = await posEndOfDayGET(
        new Request("http://localhost/api/pos/reports/end-of-day"),
      );
      expect(waiterEodRes.status).toBe(403);
    });
  });
});
