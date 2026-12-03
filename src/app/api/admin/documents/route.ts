import crypto from "node:crypto";
import {
  CashEntryStatus,
  CashEntryType,
  DocumentStatus,
  DocumentType,
  Prisma,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { withSerializableRetry } from "@/lib/db-retry";
import {
  ExpiredInventoryError,
  InsufficientInventoryError,
  InventoryDocumentError,
  applyInventoryDocumentStockInTx,
  dispatchTransferDocumentInTx,
  postInventoryConsumptionLedgerInTx,
  receiveTransferDocumentInTx,
  type InternalUsePurpose,
} from "@/lib/enterprise/inventory";
import { getVnDateKey, toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  parseTake,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const VALID_DOC_TYPES = new Set<string>(Object.values(DocumentType));

const DOCUMENT_INCLUDE = {
  supplierRef: {
    select: {
      id: true,
      code: true,
      name: true,
      phone: true,
      email: true,
    },
  },
  lines: {
    include: {
      material: {
        select: {
          id: true,
          name: true,
          unit: true,
        },
      },
    },
    orderBy: { id: "asc" as const },
  },
} satisfies Prisma.InventoryDocumentInclude;

type DocumentWithRelations = Prisma.InventoryDocumentGetPayload<{
  include: typeof DOCUMENT_INCLUDE;
}>;

function roundMoney(value: number): number {
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function extractMetadataRecord(metadata: unknown): Record<string, unknown> {
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    return { ...(metadata as Record<string, unknown>) };
  }
  return {};
}

function parseDocumentType(raw: string | null | undefined): DocumentType | null {
  if (!raw) return null;
  const upper = raw.trim().toUpperCase();
  if (!VALID_DOC_TYPES.has(upper)) return null;
  return upper as DocumentType;
}

function formatDocumentStatus(type: DocumentType, status: DocumentStatus): string {
  if (status === DocumentStatus.CANCELLED) return "Đã hủy";

  if (type === DocumentType.PO) {
    if (status === DocumentStatus.DRAFT) return "Phiếu tạm";
    if (status === DocumentStatus.COMPLETED) return "Hoàn thành";
    return "Đang nhập";
  }

  if (type === DocumentType.PURCHASE_RETURN) {
    if (status === DocumentStatus.COMPLETED) return "Đã trả";
    return "Chờ xử lý";
  }

  if (type === DocumentType.STOCKTAKE) {
    if (status === DocumentStatus.COMPLETED) return "Đã cân bằng";
    return "Đang kiểm";
  }

  if (type === DocumentType.INTERNAL_USE) {
    if (status === DocumentStatus.COMPLETED) return "Đã xuất dùng";
    if (status === DocumentStatus.DRAFT) return "Phiếu tạm";
    return "Chờ duyệt";
  }

  if (type === DocumentType.PRODUCTION) {
    if (status === DocumentStatus.COMPLETED) return "Đã hoàn thành SX";
    if (status === DocumentStatus.DRAFT) return "Phiếu tạm";
    return "Đang chế biến";
  }

  if (status === DocumentStatus.DRAFT) return "Phiếu tạm";
  if (status === DocumentStatus.IN_TRANSIT) return "Đang vận chuyển";
  if (status === DocumentStatus.COMPLETED) return "Hoàn thành";
  return "Chờ xử lý";
}

function parseDocumentStatus(raw: string | undefined, type: DocumentType): DocumentStatus | null {
  if (!raw) {
    return type === DocumentType.PO ? DocumentStatus.DRAFT : DocumentStatus.PENDING;
  }
  const trimmed = raw.trim();
  const upper = trimmed.toUpperCase();

  if (upper === DocumentStatus.DRAFT) return DocumentStatus.DRAFT;
  if (upper === DocumentStatus.PENDING) return DocumentStatus.PENDING;
  if (upper === DocumentStatus.IN_TRANSIT) return DocumentStatus.IN_TRANSIT;
  if (upper === DocumentStatus.COMPLETED) return DocumentStatus.COMPLETED;
  if (upper === DocumentStatus.CANCELLED) return DocumentStatus.CANCELLED;

  switch (trimmed) {
    case "Phiếu tạm":
      return DocumentStatus.DRAFT;
    case "Đang nhập":
    case "Chờ xử lý":
    case "Đang kiểm":
      return DocumentStatus.PENDING;
    case "Đang vận chuyển":
      return DocumentStatus.IN_TRANSIT;
    case "Hoàn thành":
    case "Đã trả":
    case "Đã cân bằng":
      return DocumentStatus.COMPLETED;
    case "Đã hủy":
      return DocumentStatus.CANCELLED;
    default:
      return null;
  }
}

function normalizeNullableText(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v.length === 0) return null;
  return v;
}

function parseLineExpiryDate(raw: string | null | undefined): Date | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new ApiHttpError(400, `Ngày hết hạn (expiryDate) không hợp lệ: ${trimmed}`);
  }
  return parsed;
}

const DocumentLineInputSchema = z
  .object({
    id: z.string().uuid().optional(),
    materialId: z.string().uuid("Mã nguyên liệu không hợp lệ"),
    quantity: z.number().finite("Số lượng không hợp lệ").optional(),
    unitCost: z.number().finite().min(0, "Đơn giá không được âm").optional(),
    batchCode: z.string().trim().max(80).nullable().optional(),
    expiryDate: z.string().trim().max(40).nullable().optional(),
    countedQty: z.number().finite().min(0, "Số lượng kiểm đếm không được âm").nullable().optional(),
  })
  .refine(
    (line) =>
      line.quantity !== undefined ||
      (line.countedQty !== undefined && line.countedQty !== null),
    { message: "Cần cung cấp số lượng (quantity) hoặc số lượng kiểm đếm (countedQty)" },
  );

type DocumentLineInput = z.infer<typeof DocumentLineInputSchema>;

const InternalUsePurposeSchema = z.enum([
  "STAFF_MEAL",
  "TASTING_SAMPLE",
  "OPERATIONAL",
  "OTHER",
]);

const CreateDocumentSchema = z.object({
  type: z.nativeEnum(DocumentType).optional(),
  code: z.string().trim().min(1, "Mã chứng từ không được trống").max(40),
  branchId: z.string().uuid().optional(),
  fromBranchId: z.string().uuid().nullable().optional(),
  toBranchId: z.string().uuid().nullable().optional(),
  supplierId: z.string().uuid().nullable().optional(),
  supplier: z.string().trim().max(120).nullable().optional(),
  warehouse: z.string().trim().max(80).nullable().optional(),
  reason: z.string().trim().max(160).nullable().optional(),
  auditor: z.string().trim().max(120).nullable().optional(),
  purpose: InternalUsePurposeSchema.nullable().optional(),
  recipient: z.string().trim().max(120).nullable().optional(),
  department: z.string().trim().max(120).nullable().optional(),
  targetVariantId: z.string().uuid().nullable().optional(),
  targetProductName: z.string().trim().max(160).nullable().optional(),
  targetQuantity: z.number().finite().min(0).nullable().optional(),
  invoiceNo: z.string().trim().max(60).nullable().optional(),
  invoiceSerial: z.string().trim().max(40).nullable().optional(),
  vatRate: z.number().finite().min(0).max(100).nullable().optional(),
  items: z.number().int("Số mặt hàng phải là số nguyên").min(0).optional(),
  itemCount: z.number().int("Số mặt hàng phải là số nguyên").min(0).optional(),
  total: z.number().finite().min(0, "Tổng giá trị không được âm").optional(),
  refund: z.number().finite().min(0, "Tiền hoàn không được âm").optional(),
  totalAmount: z.number().finite().min(0, "Tổng giá trị không được âm").optional(),
  paidAmount: z.number().finite().min(0, "Số tiền đã thanh toán không được âm").optional(),
  variance: z.number().finite().optional(),
  createdDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày phải có định dạng YYYY-MM-DD")
    .optional(),
  status: z.string().trim().min(1).max(40).optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  lines: z.array(DocumentLineInputSchema).max(500).optional(),
});

const UpdateDocumentSchema = z.object({
  id: z.string().trim().min(1),
  type: z.nativeEnum(DocumentType).optional(),
  code: z.string().trim().min(1).max(40).optional(),
  branchId: z.string().uuid().optional(),
  fromBranchId: z.string().uuid().nullable().optional(),
  toBranchId: z.string().uuid().nullable().optional(),
  supplierId: z.string().uuid().nullable().optional(),
  supplier: z.string().trim().max(120).nullable().optional(),
  warehouse: z.string().trim().max(80).nullable().optional(),
  reason: z.string().trim().max(160).nullable().optional(),
  auditor: z.string().trim().max(120).nullable().optional(),
  purpose: InternalUsePurposeSchema.nullable().optional(),
  recipient: z.string().trim().max(120).nullable().optional(),
  department: z.string().trim().max(120).nullable().optional(),
  targetVariantId: z.string().uuid().nullable().optional(),
  targetProductName: z.string().trim().max(160).nullable().optional(),
  targetQuantity: z.number().finite().min(0).nullable().optional(),
  invoiceNo: z.string().trim().max(60).nullable().optional(),
  invoiceSerial: z.string().trim().max(40).nullable().optional(),
  vatRate: z.number().finite().min(0).max(100).nullable().optional(),
  items: z.number().int().min(0).optional(),
  itemCount: z.number().int().min(0).optional(),
  total: z.number().finite().min(0).optional(),
  refund: z.number().finite().min(0).optional(),
  totalAmount: z.number().finite().min(0).optional(),
  paidAmount: z.number().finite().min(0, "Số tiền đã thanh toán không được âm").optional(),
  variance: z.number().finite().optional(),
  createdDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày phải có định dạng YYYY-MM-DD")
    .optional(),
  status: z.string().trim().min(1).max(40).optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  lines: z.array(DocumentLineInputSchema).max(500).optional(),
});

const DeleteDocumentSchema = z.object({
  id: z.string().trim().min(1),
  type: z.nativeEnum(DocumentType).optional(),
});

function computeLineAggregates(lines: DocumentLineInput[]): {
  itemCount: number;
  totalAmount: number;
} {
  let totalAmount = 0;
  for (const line of lines) {
    const unitCost = Math.max(0, line.unitCost ?? 0);
    const qty = line.quantity ?? 0;
    const basisQty =
      Math.abs(qty) > 0
        ? Math.abs(qty)
        : line.countedQty !== null && line.countedQty !== undefined
          ? Math.max(0, line.countedQty)
          : 0;
    totalAmount += basisQty * unitCost;
  }
  return {
    itemCount: lines.length,
    totalAmount: Number(totalAmount.toFixed(2)),
  };
}

async function loadBranchNameMap(
  db: Prisma.TransactionClient | typeof prisma,
  docs: ReadonlyArray<{
    branchId: string;
    fromBranchId?: string | null;
    toBranchId?: string | null;
  }>,
): Promise<Map<string, string>> {
  const ids = new Set<string>();
  for (const doc of docs) {
    if (doc.branchId) ids.add(doc.branchId);
    if (doc.fromBranchId) ids.add(doc.fromBranchId);
    if (doc.toBranchId) ids.add(doc.toBranchId);
  }
  if (ids.size === 0) return new Map();

  const branches = await db.branch.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, name: true },
  });
  return new Map(branches.map((b) => [b.id, b.name]));
}

async function resolveUniqueCashCode(
  tx: Prisma.TransactionClient,
  branchId: string,
  baseCode: string,
): Promise<string> {
  const safeBase = baseCode.slice(0, 34);
  const taken = await tx.cashEntry.findUnique({
    where: { branchId_code: { branchId, code: safeBase } },
    select: { id: true },
  });
  if (!taken) return safeBase;
  return `${safeBase}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`.slice(0, 40);
}

/**
 * G6: Atomically updates Supplier accounts payable (`Supplier.debt`) and posts append-only
 * `CashEntry` / balanced `AccountingEntry` ledger rows when a `PO`, `GRN`, or `PURCHASE_RETURN`
 * transitions to `COMPLETED` with a linked `supplierId`.
 */
async function settleSupplierPayableOnCompleteInTx(
  tx: Prisma.TransactionClient,
  params: {
    doc: DocumentWithRelations;
    userId: string;
  },
): Promise<{
  settled: boolean;
  effectivePaid: number;
  unpaidDebt: number;
  debtReduced: number;
  cashCode: string | null;
}> {
  const { doc, userId } = params;
  if (!doc.supplierId) {
    return { settled: false, effectivePaid: 0, unpaidDebt: 0, debtReduced: 0, cashCode: null };
  }

  const isPurchaseInbound = doc.type === DocumentType.PO || doc.type === DocumentType.GRN;
  const isPurchaseReturn = doc.type === DocumentType.PURCHASE_RETURN;
  if (!isPurchaseInbound && !isPurchaseReturn) {
    return { settled: false, effectivePaid: 0, unpaidDebt: 0, debtReduced: 0, cashCode: null };
  }

  const lockedSuppliers = await tx.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT "id" FROM "Supplier" WHERE "id" = ${doc.supplierId} FOR UPDATE`,
  );
  if (lockedSuppliers.length === 0) {
    throw new ApiHttpError(404, "Không tìm thấy nhà cung cấp liên kết với chứng từ");
  }

  const supplier = await tx.supplier.findUnique({
    where: { id: doc.supplierId },
    select: { id: true, code: true, name: true, debt: true },
  });
  if (!supplier) {
    throw new ApiHttpError(404, "Không tìm thấy nhà cung cấp liên kết với chứng từ");
  }

  const totalAmount = roundMoney(Math.max(0, toNumber(doc.totalAmount, 0)));

  if (isPurchaseInbound) {
    const rawPaid = roundMoney(Math.max(0, toNumber(doc.paidAmount, 0)));
    const effectivePaid = roundMoney(Math.min(totalAmount, rawPaid));
    const unpaidDebt = Math.max(0, roundMoney(totalAmount - effectivePaid));
    let cashCode: string | null = null;

    if (Math.abs(effectivePaid - rawPaid) >= 0.01) {
      await tx.inventoryDocument.update({
        where: { id: doc.id },
        data: { paidAmount: effectivePaid },
      });
    }

    if (unpaidDebt > 0) {
      await tx.supplier.update({
        where: { id: supplier.id },
        data: { debt: { increment: unpaidDebt } },
      });

      await tx.accountingEntry.create({
        data: {
          branchId: doc.branchId,
          doc: doc.code,
          debit: "152",
          credit: "331",
          amount: unpaidDebt,
          note: `Công nợ nhập hàng ${doc.code} - NCC ${supplier.name}`,
        },
      });
    }

    if (effectivePaid > 0) {
      const codeSlug =
        doc.code
          .replace(/[^a-zA-Z0-9-]/g, "")
          .slice(0, 20)
          .toUpperCase() || "DOC";
      cashCode = await resolveUniqueCashCode(tx, doc.branchId, `PC-NH-${codeSlug}`);

      await tx.cashEntry.create({
        data: {
          branchId: doc.branchId,
          code: cashCode,
          type: CashEntryType.EXPENSE,
          category: "Thanh toán nhập hàng",
          partner: supplier.name,
          supplierId: supplier.id,
          amount: effectivePaid,
          createdDate: doc.createdDate ?? getVnDateKey(),
          note: `Thanh toán phiếu nhập ${doc.code} - NCC ${supplier.name}`,
          status: CashEntryStatus.ACTIVE,
          userId,
        },
      });

      await tx.accountingEntry.create({
        data: {
          branchId: doc.branchId,
          doc: doc.code,
          debit: "152",
          credit: "1111",
          amount: effectivePaid,
          note: `Thanh toán nhập hàng ${doc.code} - NCC ${supplier.name}`,
        },
      });
    }

    return {
      settled: effectivePaid > 0 || unpaidDebt > 0,
      effectivePaid,
      unpaidDebt,
      debtReduced: 0,
      cashCode,
    };
  }

  // PURCHASE_RETURN: reduce supplier accounts payable clamped >= 0
  const currentDebt = roundMoney(Math.max(0, toNumber(supplier.debt, 0)));
  const debtReduced = roundMoney(Math.min(currentDebt, totalAmount));
  if (debtReduced > 0) {
    const nextDebt = Math.max(0, roundMoney(currentDebt - debtReduced));
    await tx.supplier.update({
      where: { id: supplier.id },
      data: { debt: nextDebt },
    });

    await tx.accountingEntry.create({
      data: {
        branchId: doc.branchId,
        doc: doc.code,
        debit: "331",
        credit: "152",
        amount: debtReduced,
        note: `Trả hàng NCC ${supplier.name} (${doc.code}) — giảm trừ công nợ`,
      },
    });
  }

  return {
    settled: debtReduced > 0,
    effectivePaid: 0,
    unpaidDebt: 0,
    debtReduced,
    cashCode: null,
  };
}

function serializeDocument(
  doc: DocumentWithRelations,
  branchNameMap: Map<string, string> = new Map(),
) {
  const totalAmount = toNumber(doc.totalAmount, 0);
  const paidAmount = toNumber(doc.paidAmount, 0);
  const debtAmount = Math.max(0, roundMoney(totalAmount - paidAmount));
  const amount = Math.round(totalAmount);
  const fromBranchName = doc.fromBranchId ? (branchNameMap.get(doc.fromBranchId) ?? null) : null;
  const toBranchName = doc.toBranchId ? (branchNameMap.get(doc.toBranchId) ?? null) : null;

  const metaRec = extractMetadataRecord(doc.metadata);

  return {
    id: doc.id,
    branchId: doc.branchId,
    type: doc.type,
    code: doc.code,
    purpose: typeof metaRec.purpose === "string" ? metaRec.purpose : null,
    recipient: typeof metaRec.recipient === "string" ? metaRec.recipient : null,
    department: typeof metaRec.department === "string" ? metaRec.department : null,
    targetVariantId: typeof metaRec.targetVariantId === "string" ? metaRec.targetVariantId : null,
    targetProductName:
      typeof metaRec.targetProductName === "string" ? metaRec.targetProductName : null,
    targetQuantity:
      typeof metaRec.targetQuantity === "number" ? metaRec.targetQuantity : null,
    invoiceNo: typeof metaRec.invoiceNo === "string" ? metaRec.invoiceNo : null,
    invoiceSerial: typeof metaRec.invoiceSerial === "string" ? metaRec.invoiceSerial : null,
    vatRate: typeof metaRec.vatRate === "number" ? metaRec.vatRate : null,
    fromBranchId: doc.fromBranchId ?? null,
    toBranchId: doc.toBranchId ?? null,
    fromBranch: doc.fromBranchId
      ? { id: doc.fromBranchId, name: fromBranchName ?? "" }
      : null,
    toBranch: doc.toBranchId ? { id: doc.toBranchId, name: toBranchName ?? "" } : null,
    fromBranchName,
    toBranchName,
    supplierId: doc.supplierId ?? null,
    supplierRef: doc.supplierRef ?? null,
    supplier: doc.supplier ?? doc.supplierRef?.name ?? "",
    warehouse: doc.warehouse ?? "",
    reason: doc.reason ?? "",
    auditor: doc.auditor ?? "",
    items: doc.itemCount,
    itemCount: doc.itemCount,
    total: amount,
    totalAmount,
    paidAmount,
    debtAmount,
    refund: amount,
    variance: toNumber(doc.variance, 0),
    createdDate: doc.createdDate ?? getVnDateKey(doc.createdAt),
    status: formatDocumentStatus(doc.type, doc.status),
    rawStatus: doc.status,
    metadata: doc.metadata ?? null,
    lines: doc.lines.map((line) => ({
      id: line.id,
      materialId: line.materialId,
      material: line.material,
      quantity: toNumber(line.quantity, 0),
      unitCost: toNumber(line.unitCost, 0),
      batchCode: line.batchCode ?? null,
      expiryDate: line.expiryDate ? line.expiryDate.toISOString() : null,
      countedQty:
        line.countedQty !== null && line.countedQty !== undefined
          ? toNumber(line.countedQty, 0)
          : null,
      varianceQty:
        line.varianceQty !== null && line.varianceQty !== undefined
          ? toNumber(line.varianceQty, 0)
          : null,
    })),
  };
}

function handleDocumentRouteError(error: unknown, context: string): Response {
  if (error instanceof InsufficientInventoryError) {
    return Response.json(
      {
        error: `Không đủ tồn kho nguyên liệu (${error.materialId}): còn ${error.available}, cần ${error.required}`,
        code: "INSUFFICIENT_INVENTORY",
        materialId: error.materialId,
        available: error.available,
        required: error.required,
      },
      { status: 409 },
    );
  }
  if (error instanceof ExpiredInventoryError) {
    return Response.json(
      {
        error: `Lô nguyên liệu đã hết hạn chặn xuất kho (${error.materialId}): khả dụng chưa hết hạn ${error.available}, cần ${error.required}`,
        code: "EXPIRED_INVENTORY",
        materialId: error.materialId,
        available: error.available,
        required: error.required,
        expiredQuantity: error.expiredQuantity,
      },
      { status: 409 },
    );
  }
  if (error instanceof InventoryDocumentError) {
    return Response.json(
      { error: error.message, code: error.code },
      { status: error.status },
    );
  }
  return handleAdminApiError(error, context);
}

async function validateAndPrepareLines(
  tx: Prisma.TransactionClient,
  branchId: string,
  docType: DocumentType,
  lines: DocumentLineInput[],
) {
  const uniqueMaterialIds = [...new Set(lines.map((l) => l.materialId))];
  if (uniqueMaterialIds.length > 0) {
    const foundMaterials = await tx.material.findMany({
      where: { id: { in: uniqueMaterialIds } },
      select: { id: true },
    });
    if (foundMaterials.length !== uniqueMaterialIds.length) {
      throw new ApiHttpError(400, "Một hoặc nhiều nguyên liệu trong chứng từ không tồn tại");
    }
  }

  let balanceMap: Map<string, number> | null = null;
  if (
    (docType === DocumentType.STOCKTAKE || docType === DocumentType.ADJUSTMENT) &&
    uniqueMaterialIds.length > 0
  ) {
    const balances = await tx.inventoryBalance.findMany({
      where: { branchId, materialId: { in: uniqueMaterialIds } },
      select: { materialId: true, quantity: true },
    });
    balanceMap = new Map(balances.map((b) => [b.materialId, toNumber(b.quantity, 0)]));
  }

  let previewVarianceSum = 0;
  let previewMonetaryVarianceSum = 0;
  let hasCostForVariance = false;

  const preparedLines = lines.map((line) => {
    const expiryDate = parseLineExpiryDate(line.expiryDate);
    const unitCost = Number(Math.max(0, line.unitCost ?? 0).toFixed(2));
    const lineQty = line.quantity ?? 0;

    let previewVarianceQty: number | null = null;
    if (docType === DocumentType.STOCKTAKE || docType === DocumentType.ADJUSTMENT) {
      const currentBal = balanceMap?.get(line.materialId) ?? 0;
      const delta =
        line.countedQty !== null && line.countedQty !== undefined
          ? Number((line.countedQty - currentBal).toFixed(4))
          : Number(lineQty.toFixed(4));
      previewVarianceQty = delta;
      previewVarianceSum += delta;
      if (unitCost > 0) hasCostForVariance = true;
      previewMonetaryVarianceSum += delta * unitCost;
    }

    return {
      materialId: line.materialId,
      quantity: Number(lineQty.toFixed(4)),
      unitCost,
      batchCode: normalizeNullableText(line.batchCode) ?? null,
      expiryDate,
      countedQty:
        line.countedQty !== null && line.countedQty !== undefined
          ? Number(line.countedQty.toFixed(4))
          : null,
      varianceQty: previewVarianceQty,
    };
  });

  const aggregates = computeLineAggregates(lines);
  const previewVariance = Number(
    (hasCostForVariance ? previewMonetaryVarianceSum : previewVarianceSum).toFixed(2),
  );

  return {
    preparedLines,
    itemCount: aggregates.itemCount,
    totalAmount: aggregates.totalAmount,
    previewVariance,
  };
}

async function resolveSupplierInTx(
  tx: Prisma.TransactionClient,
  branchId: string,
  supplierId: string | null | undefined,
): Promise<{ id: string; name: string } | null> {
  if (!supplierId) return null;
  const supplier = await tx.supplier.findFirst({
    where: {
      id: supplierId,
      OR: [{ branchId }, { branchId: null }],
    },
    select: { id: true, name: true },
  });
  if (!supplier) {
    throw new ApiHttpError(404, "Không tìm thấy nhà cung cấp trong chi nhánh này");
  }
  return supplier;
}

export async function GET(request: Request) {
  const guard = await requirePermission("inventory.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      guard.auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;

    const rawType = url.searchParams.get("type");
    let docType: DocumentType | undefined;
    if (rawType) {
      const parsedType = parseDocumentType(rawType);
      if (!parsedType) {
        return Response.json(
          { error: "Loại chứng từ (type) không hợp lệ" },
          { status: 400 },
        );
      }
      docType = parsedType;
    }

    const take = parseTake(request);
    const where: Prisma.InventoryDocumentWhereInput =
      !docType || docType === DocumentType.TRANSFER
        ? {
            ...(docType ? { type: docType } : {}),
            OR: [
              { branchId: branchScope.branchId },
              { fromBranchId: branchScope.branchId },
              { toBranchId: branchScope.branchId },
            ],
          }
        : {
            branchId: branchScope.branchId,
            type: docType,
          };

    const docs = await prisma.inventoryDocument.findMany({
      where,
      include: DOCUMENT_INCLUDE,
      orderBy: [{ createdDate: "desc" }, { createdAt: "desc" }],
      take,
    });

    const branchNameMap = await loadBranchNameMap(prisma, docs);

    return Response.json({
      rows: docs.map((doc) => serializeDocument(doc, branchNameMap)),
    });
  } catch (error) {
    return handleDocumentRouteError(error, "admin.documents.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("inventory.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, CreateDocumentSchema);
  if (!parsed.ok) return parsed.response;

  const url = new URL(request.url);
  const branchScope = await resolveScopedBranchId(
    auth,
    parsed.data.branchId ?? url.searchParams.get("branchId"),
  );
  if (!branchScope.ok) return branchScope.response;

  const queryType = parseDocumentType(url.searchParams.get("type"));
  const docType = parsed.data.type ?? queryType;
  if (!docType) {
    return Response.json(
      {
        error:
          "Thiếu loại chứng từ (type: PO, GRN, TRANSFER, ADJUSTMENT, PURCHASE_RETURN, STOCKTAKE, WASTE, INTERNAL_USE hoặc PRODUCTION)",
      },
      { status: 400 },
    );
  }

  const parsedStatus = parseDocumentStatus(parsed.data.status, docType);
  if (!parsedStatus) {
    return Response.json({ error: "Trạng thái chứng từ không hợp lệ" }, { status: 400 });
  }

  if (parsedStatus === DocumentStatus.IN_TRANSIT && docType !== DocumentType.TRANSFER) {
    return Response.json(
      { error: "Trạng thái Đang vận chuyển (IN_TRANSIT) chỉ áp dụng cho phiếu chuyển kho" },
      { status: 400 },
    );
  }

  const effectiveFromBranchId =
    docType === DocumentType.TRANSFER
      ? (parsed.data.fromBranchId ?? branchScope.branchId)
      : (parsed.data.fromBranchId ?? null);
  const effectiveToBranchId = parsed.data.toBranchId ?? null;

  if (docType === DocumentType.TRANSFER) {
    if (auth.branchId && effectiveFromBranchId !== auth.branchId) {
      return Response.json(
        { error: "Không có quyền xuất chuyển kho từ chi nhánh khác" },
        { status: 403 },
      );
    }
    if (
      effectiveFromBranchId &&
      effectiveToBranchId &&
      effectiveFromBranchId === effectiveToBranchId
    ) {
      return Response.json(
        { error: "Chi nhánh xuất và chi nhánh nhận phải khác nhau" },
        { status: 400 },
      );
    }
  }

  const ipAddress = getClientIp(request);

  try {
    const row = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const supplierRecord = await resolveSupplierInTx(
          tx,
          branchScope.branchId,
          parsed.data.supplierId,
        );

        const hasLinesInput = Array.isArray(parsed.data.lines);
        const prepared = hasLinesInput
          ? await validateAndPrepareLines(tx, branchScope.branchId, docType, parsed.data.lines!)
          : null;

        const itemCount =
          prepared && prepared.preparedLines.length > 0
            ? prepared.itemCount
            : (parsed.data.itemCount ?? parsed.data.items ?? 0);
        const totalAmount =
          prepared && prepared.preparedLines.length > 0
            ? prepared.totalAmount
            : (parsed.data.totalAmount ?? parsed.data.total ?? parsed.data.refund ?? 0);
        const paidAmount = roundMoney(Math.max(0, parsed.data.paidAmount ?? 0));
        const initialVariance =
          prepared &&
          prepared.preparedLines.length > 0 &&
          (docType === DocumentType.STOCKTAKE || docType === DocumentType.ADJUSTMENT)
            ? prepared.previewVariance
            : (parsed.data.variance ?? 0);

        const supplierText =
          normalizeNullableText(parsed.data.supplier) ?? supplierRecord?.name ?? null;
        const createMeta: Record<string, unknown> =
          parsed.data.metadata && typeof parsed.data.metadata === "object"
            ? { ...parsed.data.metadata }
            : {};
        if (parsed.data.purpose) createMeta.purpose = parsed.data.purpose;
        if (parsed.data.recipient) createMeta.recipient = parsed.data.recipient;
        if (parsed.data.department) createMeta.department = parsed.data.department;
        if (parsed.data.targetVariantId) createMeta.targetVariantId = parsed.data.targetVariantId;
        if (parsed.data.targetProductName) {
          createMeta.targetProductName = parsed.data.targetProductName;
        }
        if (parsed.data.targetQuantity !== undefined && parsed.data.targetQuantity !== null) {
          createMeta.targetQuantity = parsed.data.targetQuantity;
        }
        if (parsed.data.invoiceNo) createMeta.invoiceNo = parsed.data.invoiceNo;
        if (parsed.data.invoiceSerial) createMeta.invoiceSerial = parsed.data.invoiceSerial;
        if (parsed.data.vatRate !== undefined && parsed.data.vatRate !== null) {
          createMeta.vatRate = parsed.data.vatRate;
        }

        let created = await tx.inventoryDocument.create({
          data: {
            branchId: branchScope.branchId,
            type: docType,
            code: parsed.data.code,
            status: parsedStatus,
            fromBranchId: effectiveFromBranchId,
            toBranchId: effectiveToBranchId,
            supplierId: supplierRecord?.id ?? null,
            supplier: supplierText,
            warehouse: normalizeNullableText(parsed.data.warehouse) ?? null,
            reason: normalizeNullableText(parsed.data.reason) ?? null,
            auditor: normalizeNullableText(parsed.data.auditor) ?? null,
            itemCount,
            totalAmount,
            paidAmount,
            variance: initialVariance,
            createdDate: parsed.data.createdDate ?? getVnDateKey(),
            ...(Object.keys(createMeta).length > 0
              ? { metadata: createMeta as Prisma.InputJsonValue }
              : {}),
            ...(prepared && prepared.preparedLines.length > 0
              ? {
                  lines: {
                    create: prepared.preparedLines,
                  },
                }
              : {}),
          },
          include: DOCUMENT_INCLUDE,
        });

        let stockExecuted = false;
        let transferDispatched = false;

        if (docType === DocumentType.TRANSFER && parsedStatus === DocumentStatus.IN_TRANSIT) {
          await tx.$queryRaw(
            Prisma.sql`SELECT "id" FROM "InventoryDocument" WHERE "id" = ${created.id} FOR UPDATE`,
          );

          const dispatchResult = await dispatchTransferDocumentInTx(tx, {
            document: {
              id: created.id,
              branchId: created.branchId,
              fromBranchId: created.fromBranchId,
              toBranchId: created.toBranchId,
            },
            lines: created.lines,
            userId: auth.userId,
          });
          transferDispatched = dispatchResult.applied;

          if (dispatchResult.applied) {
            let dispatchedTotal = 0;
            for (const dLine of dispatchResult.dispatchedLines) {
              dispatchedTotal += dLine.quantity * dLine.unitCost;
              if (dLine.lineId) {
                await tx.inventoryDocumentLine.update({
                  where: { id: dLine.lineId },
                  data: {
                    unitCost: dLine.unitCost,
                    expiryDate: dLine.expiryDate,
                  },
                });
              }
            }
            const nextMeta = {
              ...extractMetadataRecord(created.metadata),
              dispatchedAt: new Date().toISOString(),
              dispatchedByUserId: auth.userId,
            };
            const roundedDispatchedTotal = roundMoney(dispatchedTotal);
            created = await tx.inventoryDocument.update({
              where: { id: created.id },
              data: {
                ...(roundedDispatchedTotal > 0 ? { totalAmount: roundedDispatchedTotal } : {}),
                metadata: nextMeta as Prisma.InputJsonValue,
              },
              include: DOCUMENT_INCLUDE,
            });
          }
        } else if (parsedStatus === DocumentStatus.COMPLETED) {
          await tx.$queryRaw(
            Prisma.sql`SELECT "id" FROM "InventoryDocument" WHERE "id" = ${created.id} FOR UPDATE`,
          );

          if (created.lines.length > 0) {
            const stockResult = await applyInventoryDocumentStockInTx(tx, {
              document: {
                id: created.id,
                branchId: created.branchId,
                type: created.type,
                fromBranchId: created.fromBranchId,
                toBranchId: created.toBranchId,
              },
              lines: created.lines,
              userId: auth.userId,
            });
            stockExecuted = stockResult.applied;

            if (
              stockResult.applied &&
              (created.type === DocumentType.STOCKTAKE || created.type === DocumentType.ADJUSTMENT)
            ) {
              created = await tx.inventoryDocument.update({
                where: { id: created.id },
                data: { variance: stockResult.totalVariance },
                include: DOCUMENT_INCLUDE,
              });
            }

            const createdConsumptionType = created.type;
            if (
              stockResult.applied &&
              (createdConsumptionType === DocumentType.WASTE ||
                createdConsumptionType === DocumentType.INTERNAL_USE ||
                createdConsumptionType === DocumentType.PRODUCTION)
            ) {
              const consumedTotal = roundMoney(
                (stockResult.consumedLines ?? []).reduce(
                  (sum, l) => sum + l.quantity * l.unitCost,
                  0,
                ),
              );
              const effectiveTotal =
                consumedTotal > 0 ? consumedTotal : roundMoney(toNumber(created.totalAmount, 0));
              if (
                consumedTotal > 0 &&
                Math.abs(consumedTotal - toNumber(created.totalAmount, 0)) >= 0.01
              ) {
                created = await tx.inventoryDocument.update({
                  where: { id: created.id },
                  data: { totalAmount: consumedTotal },
                  include: DOCUMENT_INCLUDE,
                });
              }
              const metaRec = extractMetadataRecord(created.metadata);
              await postInventoryConsumptionLedgerInTx(tx, {
                branchId: created.branchId,
                documentId: created.id,
                code: created.code,
                type: createdConsumptionType,
                amount: effectiveTotal,
                reason: created.reason,
                purpose: (metaRec.purpose as InternalUsePurpose | undefined) ?? null,
              });
            }
          }

          await settleSupplierPayableOnCompleteInTx(tx, {
            doc: created,
            userId: auth.userId,
          });

          const reloaded = await tx.inventoryDocument.findUnique({
            where: { id: created.id },
            include: DOCUMENT_INCLUDE,
          });
          if (reloaded) created = reloaded;
        }

        const branchNameMap = await loadBranchNameMap(tx, [created]);
        const serialized = serializeDocument(created, branchNameMap);

        await tx.auditLog.create({
          data: {
            branchId: branchScope.branchId,
            userId: auth.userId,
            action: transferDispatched
              ? "document.create_and_dispatch"
              : stockExecuted
                ? "document.create_and_complete"
                : "document.create",
            entity: "InventoryDocument",
            entityId: created.id,
            newValue: toAuditJson(serialized),
            ipAddress,
          },
        });

        return serialized;
      }),
    );

    return Response.json({ row }, { status: 201 });
  } catch (error) {
    return handleDocumentRouteError(error, "admin.documents.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("inventory.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, UpdateDocumentSchema);
  if (!parsed.ok) return parsed.response;

  const url = new URL(request.url);
  const branchScope = await resolveScopedBranchId(
    auth,
    parsed.data.branchId ?? url.searchParams.get("branchId"),
  );
  if (!branchScope.ok) return branchScope.response;

  const queryType = parseDocumentType(url.searchParams.get("type"));
  const expectedType = parsed.data.type ?? queryType ?? undefined;
  const ipAddress = getClientIp(request);
  const data = parsed.data;

  try {
    const row = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        // Lock InventoryDocument row FOR UPDATE before checking status to prevent double-execution
        const locked = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT "id" FROM "InventoryDocument" WHERE "id" = ${data.id} FOR UPDATE`,
        );
        if (locked.length === 0) {
          throw new ApiHttpError(404, "Không tìm thấy chứng từ kho trong chi nhánh này");
        }

        const existing = await tx.inventoryDocument.findFirst({
          where: {
            id: data.id,
            ...(expectedType ? { type: expectedType } : {}),
            OR: [
              { branchId: branchScope.branchId },
              { type: DocumentType.TRANSFER, toBranchId: branchScope.branchId },
            ],
          },
          include: DOCUMENT_INCLUDE,
        });
        if (!existing) {
          throw new ApiHttpError(404, "Không tìm thấy chứng từ kho trong chi nhánh này");
        }

        let nextStatus: DocumentStatus | undefined;
        if (data.status !== undefined) {
          const mapped = parseDocumentStatus(data.status, existing.type);
          if (!mapped) {
            throw new ApiHttpError(400, "Trạng thái chứng từ không hợp lệ");
          }
          if (mapped === DocumentStatus.IN_TRANSIT && existing.type !== DocumentType.TRANSFER) {
            throw new ApiHttpError(
              400,
              "Trạng thái Đang vận chuyển (IN_TRANSIT) chỉ áp dụng cho phiếu chuyển kho",
            );
          }
          nextStatus = mapped;
        }

        const alreadyCompleted = existing.status === DocumentStatus.COMPLETED;
        const alreadyInTransit = existing.status === DocumentStatus.IN_TRANSIT;

        if (alreadyCompleted) {
          if (nextStatus !== undefined && nextStatus !== DocumentStatus.COMPLETED) {
            throw new ApiHttpError(
              409,
              "Chứng từ đã hoàn thành, không thể thay đổi trạng thái",
              "DOCUMENT_ALREADY_COMPLETED",
            );
          }
          if (data.lines !== undefined) {
            throw new ApiHttpError(
              409,
              "Chứng từ đã hoàn thành, không thể chỉnh sửa chi tiết dòng",
              "DOCUMENT_ALREADY_COMPLETED",
            );
          }
          if (
            data.paidAmount !== undefined &&
            Math.abs(data.paidAmount - toNumber(existing.paidAmount, 0)) >= 0.01
          ) {
            throw new ApiHttpError(
              409,
              "Chứng từ đã hoàn thành, không thể sửa số tiền đã thanh toán; vui lòng dùng chức năng Trả nợ nhà cung cấp",
              "DOCUMENT_ALREADY_COMPLETED",
            );
          }
        }

        if (
          existing.status === DocumentStatus.CANCELLED &&
          (nextStatus === DocumentStatus.COMPLETED || nextStatus === DocumentStatus.IN_TRANSIT)
        ) {
          throw new ApiHttpError(
            409,
            "Không thể hoàn thành hoặc xuất vận chuyển chứng từ đã hủy",
            "DOCUMENT_CANCELLED",
          );
        }

        // G7: Strict state machine & line-immutability guards once IN_TRANSIT
        if (alreadyInTransit) {
          if (
            nextStatus !== undefined &&
            nextStatus !== DocumentStatus.IN_TRANSIT &&
            nextStatus !== DocumentStatus.COMPLETED
          ) {
            throw new ApiHttpError(
              409,
              "Phiếu chuyển kho đang vận chuyển không thể chuyển ngược trạng thái",
              "TRANSFER_IN_TRANSIT_LOCKED",
            );
          }
          if (
            (data.fromBranchId !== undefined && data.fromBranchId !== existing.fromBranchId) ||
            (data.toBranchId !== undefined && data.toBranchId !== existing.toBranchId)
          ) {
            throw new ApiHttpError(
              409,
              "Phiếu đang vận chuyển không thể thay đổi chi nhánh xuất/nhận",
              "TRANSFER_IN_TRANSIT_LOCKED",
            );
          }
          if (data.lines !== undefined && nextStatus !== DocumentStatus.COMPLETED) {
            throw new ApiHttpError(
              409,
              "Phiếu đang vận chuyển không thể chỉnh sửa chi tiết dòng; chỉ được nhập số lượng thực nhận (countedQty) khi xác nhận nhận hàng",
              "TRANSFER_IN_TRANSIT_LOCKED",
            );
          }
        }

        const isReceivingInTransitTransfer =
          existing.type === DocumentType.TRANSFER &&
          alreadyInTransit &&
          nextStatus === DocumentStatus.COMPLETED;

        const isDispatchingTransfer =
          existing.type === DocumentType.TRANSFER &&
          !alreadyInTransit &&
          !alreadyCompleted &&
          nextStatus === DocumentStatus.IN_TRANSIT;

        // G7: 2-Step IN_TRANSIT -> COMPLETED (Destination branch OR HQ admin receives goods)
        if (isReceivingInTransitTransfer) {
          if (auth.branchId && existing.toBranchId !== auth.branchId) {
            throw new ApiHttpError(
              403,
              "Chỉ chi nhánh nhận hàng hoặc Quản trị HQ mới được xác nhận nhập kho phiếu đang vận chuyển",
            );
          }

          if (data.lines !== undefined) {
            const existingById = new Map(existing.lines.map((l) => [l.id, l]));
            const remainingByMaterial = new Map<string, typeof existing.lines>();
            for (const line of existing.lines) {
              const bucket = remainingByMaterial.get(line.materialId) ?? [];
              bucket.push(line);
              remainingByMaterial.set(line.materialId, bucket);
            }

            if (data.lines.length > existing.lines.length) {
              throw new ApiHttpError(
                409,
                "Không thể thêm dòng hàng vào phiếu chuyển kho đang vận chuyển",
                "TRANSFER_IN_TRANSIT_LOCKED",
              );
            }

            const matchedLineIds = new Set<string>();
            for (const lineInput of data.lines) {
              let targetLine = lineInput.id ? existingById.get(lineInput.id) : undefined;
              if (!targetLine) {
                const bucket = remainingByMaterial.get(lineInput.materialId);
                targetLine = bucket?.find((l) => !matchedLineIds.has(l.id));
              }
              if (!targetLine || targetLine.materialId !== lineInput.materialId) {
                throw new ApiHttpError(
                  409,
                  "Phiếu đang vận chuyển không thể thay đổi nguyên liệu; chỉ được cập nhật số lượng thực nhận (countedQty)",
                  "TRANSFER_IN_TRANSIT_LOCKED",
                );
              }
              if (matchedLineIds.has(targetLine.id)) {
                throw new ApiHttpError(400, "Trùng dòng nguyên liệu khi xác nhận nhận hàng");
              }

              const dispatchedQty = toNumber(targetLine.quantity, 0);
              if (
                lineInput.countedQty === undefined &&
                lineInput.quantity !== undefined &&
                Math.abs(lineInput.quantity - dispatchedQty) > 1e-4
              ) {
                throw new ApiHttpError(
                  409,
                  "Không thể sửa số lượng xuất của phiếu đang vận chuyển; hãy truyền số lượng thực nhận qua trường countedQty",
                  "TRANSFER_IN_TRANSIT_LOCKED",
                );
              }

              matchedLineIds.add(targetLine.id);

              if (lineInput.countedQty !== undefined && lineInput.countedQty !== null) {
                await tx.inventoryDocumentLine.update({
                  where: { id: targetLine.id },
                  data: { countedQty: Number(lineInput.countedQty.toFixed(4)) },
                });
              }
            }
          }

          const linesForReceive = await tx.inventoryDocumentLine.findMany({
            where: { documentId: existing.id },
            orderBy: { id: "asc" },
          });

          const receiveResult = await receiveTransferDocumentInTx(tx, {
            document: {
              id: existing.id,
              branchId: existing.branchId,
              fromBranchId: existing.fromBranchId,
              toBranchId: existing.toBranchId,
            },
            lines: linesForReceive,
            userId: auth.userId,
          });

          const nextMeta = {
            ...extractMetadataRecord(existing.metadata),
            receivedAt: new Date().toISOString(),
            receivedByUserId: auth.userId,
          };

          const updated = await tx.inventoryDocument.update({
            where: { id: existing.id },
            data: {
              status: DocumentStatus.COMPLETED,
              variance: receiveResult.totalVariance,
              ...(data.auditor !== undefined ? { auditor: normalizeNullableText(data.auditor) } : {}),
              ...(data.reason !== undefined ? { reason: normalizeNullableText(data.reason) } : {}),
              metadata: nextMeta as Prisma.InputJsonValue,
            },
            include: DOCUMENT_INCLUDE,
          });

          const branchNameMap = await loadBranchNameMap(tx, [existing, updated]);
          const oldSerialized = serializeDocument(existing, branchNameMap);
          const newSerialized = serializeDocument(updated, branchNameMap);

          await tx.auditLog.create({
            data: {
              branchId: updated.toBranchId ?? branchScope.branchId,
              userId: auth.userId,
              action: "document.receive_transfer",
              entity: "InventoryDocument",
              entityId: updated.id,
              oldValue: toAuditJson(oldSerialized),
              newValue: toAuditJson(newSerialized),
              ipAddress,
            },
          });

          return newSerialized;
        }

        // Non-receive updates on TRANSFER must belong to the sender branch (or HQ admin)
        const nextFromBranchId =
          data.fromBranchId !== undefined ? data.fromBranchId : existing.fromBranchId;
        const nextToBranchId =
          data.toBranchId !== undefined ? data.toBranchId : existing.toBranchId;

        if (existing.type === DocumentType.TRANSFER) {
          if (auth.branchId && existing.branchId !== auth.branchId) {
            throw new ApiHttpError(
              403,
              "Chỉ chi nhánh xuất hàng hoặc Quản trị HQ mới được chỉnh sửa phiếu chuyển kho này",
            );
          }
          if (auth.branchId && nextFromBranchId && nextFromBranchId !== auth.branchId) {
            throw new ApiHttpError(403, "Không có quyền xuất chuyển kho từ chi nhánh khác");
          }
          if (nextFromBranchId && nextToBranchId && nextFromBranchId === nextToBranchId) {
            throw new ApiHttpError(400, "Chi nhánh xuất và chi nhánh nhận phải khác nhau");
          }
        }

        let nextSupplierId: string | null | undefined = undefined;
        let resolvedSupplierName: string | null | undefined = undefined;
        if (data.supplierId !== undefined) {
          if (data.supplierId === null) {
            nextSupplierId = null;
          } else {
            const supplierRecord = await resolveSupplierInTx(
              tx,
              branchScope.branchId,
              data.supplierId,
            );
            nextSupplierId = supplierRecord?.id ?? null;
            resolvedSupplierName = supplierRecord?.name;
          }
        }

        const prepared =
          data.lines !== undefined
            ? await validateAndPrepareLines(tx, branchScope.branchId, existing.type, data.lines)
            : null;

        if (prepared) {
          await tx.inventoryDocumentLine.deleteMany({
            where: { documentId: existing.id },
          });
        }

        const nextItemCount =
          prepared !== null ? prepared.itemCount : (data.itemCount ?? data.items);
        const nextTotalAmount =
          prepared !== null ? prepared.totalAmount : (data.totalAmount ?? data.total ?? data.refund);
        const nextPaidAmount =
          data.paidAmount !== undefined ? roundMoney(Math.max(0, data.paidAmount)) : undefined;
        const nextVariance =
          prepared !== null &&
          (existing.type === DocumentType.STOCKTAKE || existing.type === DocumentType.ADJUSTMENT)
            ? prepared.previewVariance
            : data.variance;

        const nextSupplier =
          data.supplier !== undefined
            ? normalizeNullableText(data.supplier)
            : resolvedSupplierName;
        const nextWarehouse = normalizeNullableText(data.warehouse);
        const nextReason = normalizeNullableText(data.reason);
        const nextAuditor = normalizeNullableText(data.auditor);
        const mergedMeta = extractMetadataRecord(existing.metadata);
        let metaChanged = false;
        if (data.metadata !== undefined && data.metadata !== null) {
          Object.assign(mergedMeta, data.metadata);
          metaChanged = true;
        }
        if (data.purpose !== undefined) {
          if (data.purpose === null) delete mergedMeta.purpose;
          else mergedMeta.purpose = data.purpose;
          metaChanged = true;
        }
        if (data.recipient !== undefined) {
          if (data.recipient === null) delete mergedMeta.recipient;
          else mergedMeta.recipient = data.recipient;
          metaChanged = true;
        }
        if (data.department !== undefined) {
          if (data.department === null) delete mergedMeta.department;
          else mergedMeta.department = data.department;
          metaChanged = true;
        }
        for (const field of [
          "targetVariantId",
          "targetProductName",
          "targetQuantity",
          "invoiceNo",
          "invoiceSerial",
          "vatRate",
        ] as const) {
          const val = data[field];
          if (val !== undefined) {
            if (val === null) delete mergedMeta[field];
            else mergedMeta[field] = val;
            metaChanged = true;
          }
        }

        let updated = await tx.inventoryDocument.update({
          where: { id: existing.id },
          data: {
            ...(data.code !== undefined ? { code: data.code } : {}),
            ...(nextStatus !== undefined ? { status: nextStatus } : {}),
            ...(data.fromBranchId !== undefined ? { fromBranchId: data.fromBranchId } : {}),
            ...(data.toBranchId !== undefined ? { toBranchId: data.toBranchId } : {}),
            ...(nextSupplierId !== undefined ? { supplierId: nextSupplierId } : {}),
            ...(nextSupplier !== undefined ? { supplier: nextSupplier } : {}),
            ...(nextWarehouse !== undefined ? { warehouse: nextWarehouse } : {}),
            ...(nextReason !== undefined ? { reason: nextReason } : {}),
            ...(nextAuditor !== undefined ? { auditor: nextAuditor } : {}),
            ...(metaChanged ? { metadata: mergedMeta as Prisma.InputJsonValue } : {}),
            ...(nextItemCount !== undefined ? { itemCount: nextItemCount } : {}),
            ...(nextTotalAmount !== undefined ? { totalAmount: nextTotalAmount } : {}),
            ...(nextPaidAmount !== undefined ? { paidAmount: nextPaidAmount } : {}),
            ...(nextVariance !== undefined ? { variance: nextVariance } : {}),
            ...(data.createdDate !== undefined ? { createdDate: data.createdDate } : {}),
            ...(prepared && prepared.preparedLines.length > 0
              ? {
                  lines: {
                    create: prepared.preparedLines,
                  },
                }
              : {}),
          },
          include: DOCUMENT_INCLUDE,
        });

        let stockExecuted = false;
        let transferDispatched = false;

        if (isDispatchingTransfer) {
          const dispatchResult = await dispatchTransferDocumentInTx(tx, {
            document: {
              id: updated.id,
              branchId: updated.branchId,
              fromBranchId: updated.fromBranchId,
              toBranchId: updated.toBranchId,
            },
            lines: updated.lines,
            userId: auth.userId,
          });
          transferDispatched = dispatchResult.applied;

          if (dispatchResult.applied) {
            let dispatchedTotal = 0;
            for (const dLine of dispatchResult.dispatchedLines) {
              dispatchedTotal += dLine.quantity * dLine.unitCost;
              if (dLine.lineId) {
                await tx.inventoryDocumentLine.update({
                  where: { id: dLine.lineId },
                  data: {
                    unitCost: dLine.unitCost,
                    expiryDate: dLine.expiryDate,
                  },
                });
              }
            }
            const nextMeta = {
              ...extractMetadataRecord(updated.metadata),
              dispatchedAt: new Date().toISOString(),
              dispatchedByUserId: auth.userId,
            };
            const roundedDispatchedTotal = roundMoney(dispatchedTotal);
            updated = await tx.inventoryDocument.update({
              where: { id: updated.id },
              data: {
                ...(roundedDispatchedTotal > 0 ? { totalAmount: roundedDispatchedTotal } : {}),
                metadata: nextMeta as Prisma.InputJsonValue,
              },
              include: DOCUMENT_INCLUDE,
            });
          }
        } else {
          const isTransitioningToCompleted =
            !alreadyCompleted && nextStatus === DocumentStatus.COMPLETED;

          if (isTransitioningToCompleted) {
            if (updated.lines.length > 0) {
              const stockResult = await applyInventoryDocumentStockInTx(tx, {
                document: {
                  id: updated.id,
                  branchId: updated.branchId,
                  type: updated.type,
                  fromBranchId: updated.fromBranchId,
                  toBranchId: updated.toBranchId,
                },
                lines: updated.lines,
                userId: auth.userId,
              });
              stockExecuted = stockResult.applied;

              if (
                stockResult.applied &&
                (updated.type === DocumentType.STOCKTAKE || updated.type === DocumentType.ADJUSTMENT)
              ) {
                updated = await tx.inventoryDocument.update({
                  where: { id: updated.id },
                  data: { variance: stockResult.totalVariance },
                  include: DOCUMENT_INCLUDE,
                });
              }

              const updatedConsumptionType = updated.type;
              if (
                stockResult.applied &&
                (updatedConsumptionType === DocumentType.WASTE ||
                  updatedConsumptionType === DocumentType.INTERNAL_USE ||
                  updatedConsumptionType === DocumentType.PRODUCTION)
              ) {
                const consumedTotal = roundMoney(
                  (stockResult.consumedLines ?? []).reduce(
                    (sum, l) => sum + l.quantity * l.unitCost,
                    0,
                  ),
                );
                const effectiveTotal =
                  consumedTotal > 0 ? consumedTotal : roundMoney(toNumber(updated.totalAmount, 0));
                if (
                  consumedTotal > 0 &&
                  Math.abs(consumedTotal - toNumber(updated.totalAmount, 0)) >= 0.01
                ) {
                  updated = await tx.inventoryDocument.update({
                    where: { id: updated.id },
                    data: { totalAmount: consumedTotal },
                    include: DOCUMENT_INCLUDE,
                  });
                }
                const metaRec = extractMetadataRecord(updated.metadata);
                await postInventoryConsumptionLedgerInTx(tx, {
                  branchId: updated.branchId,
                  documentId: updated.id,
                  code: updated.code,
                  type: updatedConsumptionType,
                  amount: effectiveTotal,
                  reason: updated.reason,
                  purpose: (metaRec.purpose as InternalUsePurpose | undefined) ?? null,
                });
              }
            }

            await settleSupplierPayableOnCompleteInTx(tx, {
              doc: updated,
              userId: auth.userId,
            });

            const reloaded = await tx.inventoryDocument.findUnique({
              where: { id: updated.id },
              include: DOCUMENT_INCLUDE,
            });
            if (reloaded) updated = reloaded;
          }
        }

        const branchNameMap = await loadBranchNameMap(tx, [existing, updated]);
        const oldSerialized = serializeDocument(existing, branchNameMap);
        const newSerialized = serializeDocument(updated, branchNameMap);

        await tx.auditLog.create({
          data: {
            branchId: branchScope.branchId,
            userId: auth.userId,
            action: transferDispatched
              ? "document.dispatch_transfer"
              : stockExecuted
                ? "document.complete"
                : "document.update",
            entity: "InventoryDocument",
            entityId: updated.id,
            oldValue: toAuditJson(oldSerialized),
            newValue: toAuditJson(newSerialized),
            ipAddress,
          },
        });

        return newSerialized;
      }),
    );

    return Response.json({ row });
  } catch (error) {
    return handleDocumentRouteError(error, "admin.documents.PATCH");
  }
}

export async function DELETE(request: Request) {
  const guard = await requirePermission("inventory.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const url = new URL(request.url);
  const branchScope = await resolveScopedBranchId(auth, url.searchParams.get("branchId"));
  if (!branchScope.ok) return branchScope.response;

  const parsed = await parseDeleteJsonOrQuery(request, DeleteDocumentSchema, (u) => {
    const id = u.searchParams.get("id");
    const type = parseDocumentType(u.searchParams.get("type"));
    if (!id) return undefined;
    return type ? { id, type } : { id };
  });
  if (!parsed.ok) return parsed.response;

  const queryType = parseDocumentType(url.searchParams.get("type"));
  const expectedType = parsed.data.type ?? queryType ?? undefined;
  const ipAddress = getClientIp(request);
  const { id } = parsed.data;

  try {
    await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>(
        Prisma.sql`SELECT "id" FROM "InventoryDocument" WHERE "id" = ${id} FOR UPDATE`,
      );
      if (locked.length === 0) {
        throw new ApiHttpError(404, "Không tìm thấy chứng từ kho trong chi nhánh này");
      }

      const existing = await tx.inventoryDocument.findFirst({
        where: {
          id,
          branchId: branchScope.branchId,
          ...(expectedType ? { type: expectedType } : {}),
        },
        include: DOCUMENT_INCLUDE,
      });
      if (!existing) {
        throw new ApiHttpError(404, "Không tìm thấy chứng từ kho trong chi nhánh này");
      }

      if (existing.status === DocumentStatus.IN_TRANSIT) {
        throw new ApiHttpError(
          409,
          "Không thể xóa phiếu chuyển kho đang vận chuyển đã xuất kho",
          "DOCUMENT_IN_TRANSIT_IMMUTABLE",
        );
      }

      if (existing.status === DocumentStatus.COMPLETED && existing.lines.length > 0) {
        throw new ApiHttpError(
          409,
          "Không thể xóa chứng từ đã hoàn thành và đã ghi sổ tồn kho",
          "DOCUMENT_COMPLETED_IMMUTABLE",
        );
      }

      await tx.inventoryDocument.delete({ where: { id: existing.id } });

      const branchNameMap = await loadBranchNameMap(tx, [existing]);

      await tx.auditLog.create({
        data: {
          branchId: branchScope.branchId,
          userId: auth.userId,
          action: "document.delete",
          entity: "InventoryDocument",
          entityId: existing.id,
          oldValue: toAuditJson(serializeDocument(existing, branchNameMap)),
          ipAddress,
        },
      });
    });

    return Response.json({ ok: true, id });
  } catch (error) {
    return handleDocumentRouteError(error, "admin.documents.DELETE");
  }
}
