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
      { error: "Thiếu loại chứng từ (type: PO, GRN, TRANSFER, ADJUSTMENT, PURCHASE_RETURN, STOCKTAKE hoặc WASTE)" },
      { status: 400 },
    );
  }

  const parsedStatus = parseDocumentStatus(parsed.data.status, docType);
  if (!parsedStatus) {
    return Response.json({ error: "Trạng thái chứng từ không hợp lệ" }, { status: 400 });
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
    if (effectiveFromBranchId && effectiveToBranchId && effectiveFromBranchId === effectiveToBranchId) {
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
        const initialVariance =
          prepared &&
          prepared.preparedLines.length > 0 &&
          (docType === DocumentType.STOCKTAKE || docType === DocumentType.ADJUSTMENT)
            ? prepared.previewVariance
            : (parsed.data.variance ?? 0);

        const supplierText =
          normalizeNullableText(parsed.data.supplier) ?? supplierRecord?.name ?? null;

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
            variance: initialVariance,
            createdDate: parsed.data.createdDate ?? getVnDateKey(),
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
        if (parsedStatus === DocumentStatus.COMPLETED && created.lines.length > 0) {
          await tx.$queryRaw(
            Prisma.sql`SELECT "id" FROM "InventoryDocument" WHERE "id" = ${created.id} FOR UPDATE`,
          );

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
          } else {
            const reloaded = await tx.inventoryDocument.findUnique({
              where: { id: created.id },
              include: DOCUMENT_INCLUDE,
            });
            if (reloaded) created = reloaded;
          }
        }

        const serialized = serializeDocument(created);

        await tx.auditLog.create({
          data: {
            branchId: branchScope.branchId,
            userId: auth.userId,
            action: stockExecuted ? "document.create_and_complete" : "document.create",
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
            branchId: branchScope.branchId,
            ...(expectedType ? { type: expectedType } : {}),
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
          nextStatus = mapped;
        }

        const alreadyCompleted = existing.status === DocumentStatus.COMPLETED;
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
        }

        if (
          existing.status === DocumentStatus.CANCELLED &&
          nextStatus === DocumentStatus.COMPLETED
        ) {
          throw new ApiHttpError(
            409,
            "Không thể hoàn thành chứng từ đã hủy",
            "DOCUMENT_CANCELLED",
          );
        }

        const nextFromBranchId =
          data.fromBranchId !== undefined ? data.fromBranchId : existing.fromBranchId;
        const nextToBranchId =
          data.toBranchId !== undefined ? data.toBranchId : existing.toBranchId;

        if (existing.type === DocumentType.TRANSFER) {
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
            ...(nextItemCount !== undefined ? { itemCount: nextItemCount } : {}),
            ...(nextTotalAmount !== undefined ? { totalAmount: nextTotalAmount } : {}),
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

        const isTransitioningToCompleted =
          !alreadyCompleted && nextStatus === DocumentStatus.COMPLETED;
        let stockExecuted = false;

        if (isTransitioningToCompleted && updated.lines.length > 0) {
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
          } else {
            const reloaded = await tx.inventoryDocument.findUnique({
              where: { id: updated.id },
              include: DOCUMENT_INCLUDE,
            });
            if (reloaded) updated = reloaded;
          }
        }

        const oldSerialized = serializeDocument(existing);
        const newSerialized = serializeDocument(updated);

        await tx.auditLog.create({
          data: {
            branchId: branchScope.branchId,
            userId: auth.userId,
            action: stockExecuted ? "document.complete" : "document.update",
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

      if (existing.status === DocumentStatus.COMPLETED && existing.lines.length > 0) {
        throw new ApiHttpError(
          409,
          "Không thể xóa chứng từ đã hoàn thành và đã ghi sổ tồn kho",
          "DOCUMENT_COMPLETED_IMMUTABLE",
        );
      }

      await tx.inventoryDocument.delete({ where: { id: existing.id } });

      await tx.auditLog.create({
        data: {
          branchId: branchScope.branchId,
          userId: auth.userId,
          action: "document.delete",
          entity: "InventoryDocument",
          entityId: existing.id,
          oldValue: toAuditJson(serializeDocument(existing)),
          ipAddress,
        },
      });
    });

    return Response.json({ ok: true, id });
  } catch (error) {
    return handleDocumentRouteError(error, "admin.documents.DELETE");
  }
}
