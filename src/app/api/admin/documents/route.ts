import { DocumentStatus, DocumentType, Prisma } from "@prisma/client";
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

const DocumentLineInputSchema = z.object({
  materialId: z.string().uuid("Mã nguyên liệu không hợp lệ"),
  quantity: z.number().finite("Số lượng không hợp lệ"),
  unitCost: z.number().finite().min(0, "Đơn giá không được âm").optional(),
  batchCode: z.string().trim().max(80).nullable().optional(),
  expiryDate: z.string().trim().max(40).nullable().optional(),
  countedQty: z.number().finite().min(0, "Số lượng kiểm đếm không được âm").nullable().optional(),
});

type DocumentLineInput = z.infer<typeof DocumentLineInputSchema>;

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
  items: z.number().int("Số mặt hàng phải là số nguyên").min(0).optional(),
  itemCount: z.number().int("Số mặt hàng phải là số nguyên").min(0).optional(),
  total: z.number().finite().min(0, "Tổng giá trị không được âm").optional(),
  refund: z.number().finite().min(0, "Tiền hoàn không được âm").optional(),
  totalAmount: z.number().finite().min(0, "Tổng giá trị không được âm").optional(),
  variance: z.number().finite().optional(),
  createdDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày phải có định dạng YYYY-MM-DD")
    .optional(),
  status: z.string().trim().min(1).max(40).optional(),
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
  items: z.number().int().min(0).optional(),
  itemCount: z.number().int().min(0).optional(),
  total: z.number().finite().min(0).optional(),
  refund: z.number().finite().min(0).optional(),
  totalAmount: z.number().finite().min(0).optional(),
  variance: z.number().finite().optional(),
  createdDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày phải có định dạng YYYY-MM-DD")
    .optional(),
  status: z.string().trim().min(1).max(40).optional(),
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
    const basisQty =
      Math.abs(line.quantity) > 0
        ? Math.abs(line.quantity)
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

function serializeDocument(doc: DocumentWithRelations) {
  const amount = Math.round(toNumber(doc.totalAmount, 0));
  return {
    id: doc.id,
    branchId: doc.branchId,
    type: doc.type,
    code: doc.code,
    fromBranchId: doc.fromBranchId ?? null,
    toBranchId: doc.toBranchId ?? null,
    supplierId: doc.supplierId ?? null,
    supplierRef: doc.supplierRef ?? null,
    supplier: doc.supplier ?? doc.supplierRef?.name ?? "",
    warehouse: doc.warehouse ?? "",
    reason: doc.reason ?? "",
    auditor: doc.auditor ?? "",
    items: doc.itemCount,
    itemCount: doc.itemCount,
    total: amount,
    totalAmount: toNumber(doc.totalAmount, 0),
    refund: amount,
    variance: toNumber(doc.variance, 0),
    createdDate: doc.createdDate ?? getVnDateKey(doc.createdAt),
    status: formatDocumentStatus(doc.type, doc.status),
    rawStatus: doc.status,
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

    let previewVarianceQty: number | null = null;
    if (docType === DocumentType.STOCKTAKE || docType === DocumentType.ADJUSTMENT) {
      const currentBal = balanceMap?.get(line.materialId) ?? 0;
      const delta =
        line.countedQty !== null && line.countedQty !== undefined
          ? Number((line.countedQty - currentBal).toFixed(4))
          : Number(line.quantity.toFixed(4));
      previewVarianceQty = delta;
      previewVarianceSum += delta;
      if (unitCost > 0) hasCostForVariance = true;
      previewMonetaryVarianceSum += delta * unitCost;
    }

    return {
      materialId: line.materialId,
      quantity: Number(line.quantity.toFixed(4)),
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
    const docs = await prisma.inventoryDocument.findMany({
      where: {
        branchId: branchScope.branchId,
        ...(docType ? { type: docType } : {}),
      },
      include: DOCUMENT_INCLUDE,
      orderBy: [{ createdDate: "desc" }, { createdAt: "desc" }],
      take,
    });

    return Response.json({
      rows: docs.map(serializeDocument),
    });
  } catch (error) {
    return handleDocumentRouteError(error, "admin.documents.GET");
  }
}

