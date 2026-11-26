import { Prisma, Role, TransactionType } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { withSerializableRetry } from "@/lib/db-retry";
import {
  ensureAndLockInventoryBalances,
  syncInventoryBatchDeltaInTx,
} from "@/lib/enterprise/inventory";
import { toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseTake,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const DEFAULT_NEAR_EXPIRY_DAYS = 7;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const UpsertInventorySchema = z.object({
  branchId: z.string().uuid().optional(),
  ingredient: z.string().trim().min(1, "Tên nguyên liệu không được trống").max(120),
  stockQuantity: z.number().finite().min(0, "Số lượng tồn không được âm"),
  unit: z.string().trim().min(1, "Đơn vị tính không được trống").max(30),
  minThreshold: z.number().finite().min(0, "Ngưỡng tối thiểu không được âm").optional(),
  unitCost: z.number().finite().min(0, "Đơn giá không được âm").optional(),
  expiryDate: z.string().trim().max(40).nullable().optional(),
  updateGlobalUnit: z.boolean().optional(),
});

const PatchInventorySchema = z.object({
  branchId: z.string().uuid().optional(),
  id: z.string().trim().min(1),
  stockQuantity: z.number().finite().min(0, "Số lượng tồn không được âm").optional(),
  minThreshold: z.number().finite().min(0, "Ngưỡng tối thiểu không được âm").optional(),
  unit: z.string().trim().min(1).max(30).optional(),
  unitCost: z.number().finite().min(0, "Đơn giá không được âm").optional(),
  expiryDate: z.string().trim().max(40).nullable().optional(),
  updateGlobalUnit: z.boolean().optional(),
});

type RawStockBatch = {
  id: string;
  materialId: string;
  initialQty: unknown;
  remainingQty: unknown;
  unitCost: unknown;
  expiryDate: Date | null;
  receivedDate: Date;
};

function parseOptionalExpiryDate(raw: string | null | undefined): Date | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new ApiHttpError(400, `Ngày hết hạn (expiryDate) không hợp lệ: ${trimmed}`);
  }
  return parsed;
}

function parseNearExpiryDays(raw: string | null): number {
  if (!raw) return DEFAULT_NEAR_EXPIRY_DAYS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_NEAR_EXPIRY_DAYS;
  return Math.min(90, parsed);
}

function serializeInventoryItem(
  material: { id: string; name: string; unit: string },
  balance: { quantity: unknown; minThreshold: unknown },
  batches: RawStockBatch[],
  now: Date,
  nearExpiryThreshold: Date,
) {
  const stockQuantity = toNumber(balance.quantity, 0);
  const minThreshold = toNumber(balance.minThreshold, 0);

  let expiredCount = 0;
  let nearExpiryCount = 0;
  let expiredQuantity = 0;

  const serializedBatches = batches.map((batch) => {
    const remainingQty = toNumber(batch.remainingQty, 0);
    const expiryMs = batch.expiryDate ? batch.expiryDate.getTime() : null;
    const isExpired = expiryMs !== null && expiryMs < now.getTime();
    const isNearExpiry =
      !isExpired && expiryMs !== null && expiryMs <= nearExpiryThreshold.getTime();

    if (isExpired) {
      expiredCount += 1;
      expiredQuantity += remainingQty;
    } else if (isNearExpiry) {
      nearExpiryCount += 1;
    }

    return {
      id: batch.id,
      initialQty: toNumber(batch.initialQty, 0),
      remainingQty,
      unitCost: toNumber(batch.unitCost, 0),
      expiryDate: batch.expiryDate ? batch.expiryDate.toISOString() : null,
      receivedDate: batch.receivedDate.toISOString(),
      isExpired,
      isNearExpiry,
    };
  });

  const roundedExpiredQty = Number(expiredQuantity.toFixed(4));
  const usableQuantity = Math.max(0, Number((stockQuantity - roundedExpiredQty).toFixed(4)));

  return {
    id: material.id,
    ingredient: material.name,
    stockQuantity,
    unit: material.unit,
    minThreshold,
    usableQuantity,
    expiredQuantity: roundedExpiredQty,
    nearExpiryCount,
    expiredCount,
    stockBatches: serializedBatches,
  };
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

    const take = parseTake(request);
    const nearExpiryDays = parseNearExpiryDays(url.searchParams.get("nearExpiryDays"));
    const now = new Date();
    const nearExpiryThreshold = new Date(now.getTime() + nearExpiryDays * MS_PER_DAY);

    const balances = await prisma.inventoryBalance.findMany({
      where: { branchId: branchScope.branchId },
      include: { material: { select: { id: true, name: true, unit: true } } },
      orderBy: { material: { name: "asc" } },
      take,
    });

    const materialIds = balances.map((b) => b.materialId);
    const activeBatches =
      materialIds.length > 0
        ? await prisma.stockBatch.findMany({
            where: {
              branchId: branchScope.branchId,
              materialId: { in: materialIds },
              remainingQty: { gt: 0 },
            },
            select: {
              id: true,
              materialId: true,
              initialQty: true,
              remainingQty: true,
              unitCost: true,
              expiryDate: true,
              receivedDate: true,
            },
            orderBy: [
              { expiryDate: { sort: "asc", nulls: "last" } },
              { receivedDate: "asc" },
              { id: "asc" },
            ],
          })
        : [];

    const batchesByMaterial = new Map<string, RawStockBatch[]>();
    for (const batch of activeBatches) {
      const list = batchesByMaterial.get(batch.materialId);
      if (list) {
        list.push(batch);
      } else {
        batchesByMaterial.set(batch.materialId, [batch]);
      }
    }

    let totalNearExpiryCount = 0;
    let totalExpiredCount = 0;
    let lowStockCount = 0;

    const items = balances.map((b) => {
      const serialized = serializeInventoryItem(
        b.material,
        b,
        batchesByMaterial.get(b.materialId) ?? [],
        now,
        nearExpiryThreshold,
      );
      totalNearExpiryCount += serialized.nearExpiryCount;
      totalExpiredCount += serialized.expiredCount;
      if (serialized.stockQuantity <= serialized.minThreshold) {
        lowStockCount += 1;
      }
      return serialized;
    });

    return Response.json({
      items,
      summary: {
        totalMaterials: items.length,
        lowStockCount,
        nearExpiryCount: totalNearExpiryCount,
        expiredCount: totalExpiredCount,
        nearExpiryDays,
      },
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.inventory.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("inventory.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, UpsertInventorySchema);
  if (!parsed.ok) return parsed.response;

  const url = new URL(request.url);
  const branchScope = await resolveScopedBranchId(
    auth,
    parsed.data.branchId ?? url.searchParams.get("branchId"),
  );
  if (!branchScope.ok) return branchScope.response;

  const {
    ingredient,
    stockQuantity,
    unit,
    minThreshold = 0,
    unitCost,
    expiryDate,
    updateGlobalUnit = false,
  } = parsed.data;
  const ipAddress = getClientIp(request);

  try {
    const parsedExpiryDate = parseOptionalExpiryDate(expiryDate);

    const { item, createdNew } = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        let material = await tx.material.findUnique({
          where: { name: ingredient },
          select: { id: true, name: true, unit: true },
        });

        if (!material) {
          material = await tx.material.create({
            data: { name: ingredient, unit },
            select: { id: true, name: true, unit: true },
          });
        } else if (
          auth.role === Role.ADMIN &&
          updateGlobalUnit === true &&
          unit !== material.unit
        ) {
          material = await tx.material.update({
            where: { id: material.id },
            data: { unit },
            select: { id: true, name: true, unit: true },
          });
        }

        const existedBefore = await tx.inventoryBalance.findUnique({
          where: {
            branchId_materialId: {
              branchId: branchScope.branchId,
              materialId: material.id,
            },
          },
          select: { minThreshold: true },
        });

        const lockedBalances = await ensureAndLockInventoryBalances(
          tx,
          branchScope.branchId,
          [material.id],
        );

        const oldQty = lockedBalances.get(material.id) ?? 0;
        const oldMin = existedBefore ? toNumber(existedBefore.minThreshold, 0) : 0;
        const delta = Number((stockQuantity - oldQty).toFixed(4));

        const balance = await tx.inventoryBalance.update({
          where: {
            branchId_materialId: {
              branchId: branchScope.branchId,
              materialId: material.id,
            },
          },
          data: {
            quantity: stockQuantity,
            minThreshold,
          },
          select: { quantity: true, minThreshold: true },
        });

        const batchSync = await syncInventoryBatchDeltaInTx(tx, {
          branchId: branchScope.branchId,
          materialId: material.id,
          delta,
          unitCost,
          expiryDate: parsedExpiryDate,
          allowExpiredDrain: true,
        });

        await tx.inventoryTransaction.create({
          data: {
            branchId: branchScope.branchId,
            materialId: material.id,
            type: TransactionType.ADJUSTMENT,
            quantity: delta,
            cost:
              batchSync.weightedUnitCost ??
              (unitCost !== undefined && unitCost > 0 ? Number(unitCost.toFixed(2)) : null),
            userId: auth.userId,
          },
        });

        const activeBatches = await tx.stockBatch.findMany({
          where: {
            branchId: branchScope.branchId,
            materialId: material.id,
            remainingQty: { gt: 0 },
          },
          select: {
            id: true,
            materialId: true,
            initialQty: true,
            remainingQty: true,
            unitCost: true,
            expiryDate: true,
            receivedDate: true,
          },
          orderBy: [
            { expiryDate: { sort: "asc", nulls: "last" } },
            { receivedDate: "asc" },
            { id: "asc" },
          ],
        });

        const now = new Date();
        const serialized = serializeInventoryItem(
          material,
          balance,
          activeBatches,
          now,
          new Date(now.getTime() + DEFAULT_NEAR_EXPIRY_DAYS * MS_PER_DAY),
        );

        await tx.auditLog.create({
          data: {
            branchId: branchScope.branchId,
            userId: auth.userId,
            action: "inventory.adjust",
            entity: "InventoryBalance",
            entityId: material.id,
            oldValue: existedBefore
              ? toAuditJson({
                  ingredient: material.name,
                  stockQuantity: oldQty,
                  minThreshold: oldMin,
                  unit: material.unit,
                })
              : toAuditJson(null),
            newValue: toAuditJson({
              ...serialized,
              delta,
            }),
            ipAddress,
          },
        });

        return { item: serialized, createdNew: !existedBefore };
      }),
    );

    return Response.json({ item }, { status: createdNew ? 201 : 200 });
  } catch (error) {
    return handleAdminApiError(error, "admin.inventory.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("inventory.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, PatchInventorySchema);
  if (!parsed.ok) return parsed.response;

  const url = new URL(request.url);
  const branchScope = await resolveScopedBranchId(
    auth,
    parsed.data.branchId ?? url.searchParams.get("branchId"),
  );
  if (!branchScope.ok) return branchScope.response;

  const { id, stockQuantity, minThreshold, unit, unitCost, expiryDate, updateGlobalUnit } =
    parsed.data;
  const ipAddress = getClientIp(request);

  try {
    const parsedExpiryDate = parseOptionalExpiryDate(expiryDate);

    const item = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        let material = await tx.material.findUnique({
          where: { id },
          select: { id: true, name: true, unit: true },
        });
        if (!material) {
          throw new ApiHttpError(404, "Không tìm thấy nguyên liệu");
        }

        const lockedBalances = await tx.$queryRaw<
          Array<{ quantity: unknown; minThreshold: unknown }>
        >(
          Prisma.sql`
            SELECT "quantity", "minThreshold"
            FROM "InventoryBalance"
            WHERE "branchId" = ${branchScope.branchId}
              AND "materialId" = ${material.id}
            FOR UPDATE
          `,
        );

        const existingBalance = lockedBalances[0];
        if (!existingBalance) {
          throw new ApiHttpError(404, "Không tìm thấy tồn kho nguyên liệu tại chi nhánh này");
        }

        if (
          unit !== undefined &&
          auth.role === Role.ADMIN &&
          updateGlobalUnit === true &&
          unit !== material.unit
        ) {
          material = await tx.material.update({
            where: { id: material.id },
            data: { unit },
            select: { id: true, name: true, unit: true },
          });
        }

        const oldQty = toNumber(existingBalance.quantity, 0);
        const oldMin = toNumber(existingBalance.minThreshold, 0);
        const nextQty = stockQuantity !== undefined ? stockQuantity : oldQty;
        const nextMin = minThreshold !== undefined ? minThreshold : oldMin;
        const delta = Number((nextQty - oldQty).toFixed(4));

        const updatedBalance = await tx.inventoryBalance.update({
          where: {
            branchId_materialId: {
              branchId: branchScope.branchId,
              materialId: material.id,
            },
          },
          data: {
            quantity: nextQty,
            minThreshold: nextMin,
          },
          select: { quantity: true, minThreshold: true },
        });

        const batchSync = await syncInventoryBatchDeltaInTx(tx, {
          branchId: branchScope.branchId,
          materialId: material.id,
          delta,
          unitCost,
          expiryDate: parsedExpiryDate,
          allowExpiredDrain: true,
        });

        await tx.inventoryTransaction.create({
          data: {
            branchId: branchScope.branchId,
            materialId: material.id,
            type: TransactionType.ADJUSTMENT,
            quantity: delta,
            cost:
              batchSync.weightedUnitCost ??
              (unitCost !== undefined && unitCost > 0 ? Number(unitCost.toFixed(2)) : null),
            userId: auth.userId,
          },
        });

        const activeBatches = await tx.stockBatch.findMany({
          where: {
            branchId: branchScope.branchId,
            materialId: material.id,
            remainingQty: { gt: 0 },
          },
          select: {
            id: true,
            materialId: true,
            initialQty: true,
            remainingQty: true,
            unitCost: true,
            expiryDate: true,
            receivedDate: true,
          },
          orderBy: [
            { expiryDate: { sort: "asc", nulls: "last" } },
            { receivedDate: "asc" },
            { id: "asc" },
          ],
        });

        const now = new Date();
        const serialized = serializeInventoryItem(
          material,
          updatedBalance,
          activeBatches,
          now,
          new Date(now.getTime() + DEFAULT_NEAR_EXPIRY_DAYS * MS_PER_DAY),
        );

        await tx.auditLog.create({
          data: {
            branchId: branchScope.branchId,
            userId: auth.userId,
            action: "inventory.update",
            entity: "InventoryBalance",
            entityId: material.id,
            oldValue: toAuditJson({
              ingredient: material.name,
              stockQuantity: oldQty,
              minThreshold: oldMin,
              unit: material.unit,
            }),
            newValue: toAuditJson({
              ...serialized,
              delta,
            }),
            ipAddress,
          },
        });

        return serialized;
      }),
    );

    return Response.json({ item });
  } catch (error) {
    return handleAdminApiError(error, "admin.inventory.PATCH");
  }
}
