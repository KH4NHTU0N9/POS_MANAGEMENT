import { Prisma, VoucherCodeStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { withSerializableRetry } from "@/lib/db-retry";
import {
  generateVoucherCodeStrings,
  sanitizeVoucherPrefix,
} from "@/lib/enterprise/vouchers";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const CreateBatchSchema = z.object({
  branchId: z.string().uuid().nullable().optional(),
  isGlobal: z.boolean().optional(),
  name: z.string().trim().min(2, "Tên đợt phát hành tối thiểu 2 ký tự").max(120),
  prefix: z.string().trim().min(1, "Prefix mã không được trống").max(20),
  count: z.number().int().min(1, "Số lượng tối thiểu 1").max(500, "Tối đa 500 mã mỗi đợt"),
  suffixLength: z.number().int().min(4).max(10).optional().default(6),
  discountType: z.enum(["PERCENT", "FIXED"]).default("PERCENT"),
  discountValue: z.number().int().min(1, "Giá trị giảm phải lớn hơn 0"),
  maxDiscount: z.number().int().min(0).nullable().optional(),
  minOrderAmount: z.number().int().min(0).optional().default(0),
  usageLimitPerCode: z.number().int().min(1).max(1000).optional().default(1),
  targetGroup: z.string().trim().max(50).nullable().optional(),
  startAt: z.string().trim().min(1),
  endAt: z.string().trim().nullable().optional(),
  isActive: z.boolean().optional().default(true),
});

const PatchVoucherSchema = z.object({
  action: z.enum(["toggle_batch", "void_code"]),
  batchId: z.string().uuid().optional(),
  codeId: z.string().uuid().optional(),
  isActive: z.boolean().optional(),
});

function parseDateSafe(raw: string | null | undefined, label: string): Date | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00.000+07:00` : trimmed;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    throw new ApiHttpError(400, `${label} không hợp lệ`);
  }
  return d;
}

export async function GET(request: Request) {
  const guard = await requirePermission("promotion.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const reqBranch = url.searchParams.get("branchId");
    const isAllHq = !guard.auth.branchId && (!reqBranch || reqBranch.toUpperCase() === "ALL");
    let scopedBranchId: string | null = null;
    if (!isAllHq) {
      const branchScope = await resolveScopedBranchId(guard.auth, reqBranch, request);
      if (!branchScope.ok) return branchScope.response;
      scopedBranchId = branchScope.branchId;
    }

    const selectedBatchId = url.searchParams.get("batchId")?.trim() || null;

    const where: Prisma.VoucherBatchWhereInput = scopedBranchId
      ? {
          OR: [{ branchId: scopedBranchId }, { branchId: null }],
        }
      : {};

    const batches = await prisma.voucherBatch.findMany({
      where,
      include: {
        branch: { select: { id: true, name: true } },
        codes: {
          select: {
            id: true,
            code: true,
            status: true,
            usedCount: true,
            redeemedAt: true,
            orderId: true,
            customer: { select: { name: true, phone: true } },
          },
          orderBy: { code: "asc" },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });

    const serializedBatches = batches.map((b) => {
      let availableCount = 0;
      let redeemedCount = 0;
      let voidedCount = 0;
      for (const c of b.codes) {
        if (c.status === VoucherCodeStatus.REDEEMED || c.usedCount >= b.usageLimitPerCode) {
          redeemedCount += 1;
        } else if (c.status === VoucherCodeStatus.DISABLED || c.status === VoucherCodeStatus.EXPIRED) {
          voidedCount += 1;
        } else {
          availableCount += 1;
        }
      }

      return {
        id: b.id,
        branchId: b.branchId,
        branchName: b.branch?.name ?? "Toàn chuỗi HQ",
        name: b.name,
        prefix: b.prefix,
        discountType: b.discountType,
        discountValue: b.discountValue,
        maxDiscount: b.maxDiscount,
        minOrderAmount: b.minOrderAmount,
        usageLimitPerCode: b.usageLimitPerCode,
        targetGroup: b.targetGroup,
        totalCodes: b.totalCodes,
        availableCount,
        redeemedCount,
        voidedCount,
        startAt: b.startAt.toISOString(),
        endAt: b.endAt ? b.endAt.toISOString() : null,
        isActive: b.isActive,
        createdAt: b.createdAt.toISOString(),
        codes:
          selectedBatchId === b.id || batches[0]?.id === b.id
            ? b.codes.map((c) => ({
                id: c.id,
                code: c.code,
                status: c.status,
                usedCount: c.usedCount,
                redeemedAt: c.redeemedAt ? c.redeemedAt.toISOString() : null,
                orderId: c.orderId,
                customerName: c.customer?.name ?? null,
              }))
            : [],
      };
    });

    return Response.json({
      batches: serializedBatches,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.vouchers.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("promotion.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, CreateBatchSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  if (body.discountType === "PERCENT" && body.discountValue > 100) {
    return Response.json({ error: "Giảm phần trăm tối đa 100%" }, { status: 400 });
  }

  try {
    const startAt = parseDateSafe(body.startAt, "Ngày bắt đầu") ?? new Date();
    const endAt = parseDateSafe(body.endAt, "Ngày kết thúc");
    if (endAt && endAt.getTime() < startAt.getTime()) {
      return Response.json({ error: "Ngày kết thúc phải sau ngày bắt đầu" }, { status: 400 });
    }

    let targetBranchId: string | null = null;
    if (!body.isGlobal) {
      const scope = await resolveScopedBranchId(guard.auth, body.branchId ?? null, request);
      if (!scope.ok) return scope.response;
      targetBranchId = scope.branchId;
    } else if (guard.auth.branchId) {
      return Response.json(
        { error: "Chỉ HQ Admin mới có quyền phát hành voucher toàn chuỗi" },
        { status: 403 },
      );
    }

    const safePrefix = sanitizeVoucherPrefix(body.prefix);
    const ipAddress = getClientIp(request);

    const created = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const existingPrefixed = await tx.voucherCode.findMany({
          where: { code: { startsWith: `${safePrefix}-` } },
          select: { code: true },
        });
        const existingSet = new Set(existingPrefixed.map((r) => r.code));
        const generatedCodes = generateVoucherCodeStrings({
          prefix: safePrefix,
          count: body.count,
          suffixLength: body.suffixLength,
          existingCodes: existingSet,
        });

        const batch = await tx.voucherBatch.create({
          data: {
            branchId: targetBranchId,
            name: body.name,
            prefix: safePrefix,
            discountType: body.discountType,
            discountValue: body.discountValue,
            maxDiscount: body.maxDiscount ?? null,
            minOrderAmount: body.minOrderAmount,
            usageLimitPerCode: body.usageLimitPerCode,
            targetGroup: body.targetGroup || null,
            totalCodes: generatedCodes.length,
            startAt,
            endAt,
            isActive: body.isActive,
            createdByUserId: guard.auth.userId,
          },
        });

        await tx.voucherCode.createMany({
          data: generatedCodes.map((code) => ({
            batchId: batch.id,
            code,
            status: VoucherCodeStatus.AVAILABLE,
          })),
        });

        await tx.auditLog.create({
          data: {
            branchId: targetBranchId,
            userId: guard.auth.userId,
            action: "VOUCHER_BATCH_CREATE",
            entity: "VoucherBatch",
            entityId: batch.id,
            newValue: toAuditJson({
              name: batch.name,
              prefix: batch.prefix,
              totalCodes: batch.totalCodes,
              discountType: batch.discountType,
              discountValue: batch.discountValue,
            }),
            ipAddress,
          },
        });

        return { batch, generatedCodes };
      }),
    );

    return Response.json(
      {
        batch: {
          id: created.batch.id,
          name: created.batch.name,
          prefix: created.batch.prefix,
          totalCodes: created.batch.totalCodes,
        },
        codes: created.generatedCodes,
      },
      { status: 201 },
    );
  } catch (error) {
    return handleAdminApiError(error, "admin.vouchers.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("promotion.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, PatchVoucherSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  try {
    if (body.action === "toggle_batch" && body.batchId) {
      const batch = await prisma.voucherBatch.findUnique({
        where: { id: body.batchId },
        select: { id: true, branchId: true, isActive: true },
      });
      if (!batch) {
        return Response.json({ error: "Không tìm thấy đợt voucher" }, { status: 404 });
      }
      if (guard.auth.branchId && batch.branchId !== guard.auth.branchId) {
        return Response.json({ error: "Không có quyền chỉnh sửa đợt voucher này" }, { status: 403 });
      }
      const updated = await prisma.voucherBatch.update({
        where: { id: batch.id },
        data: { isActive: body.isActive ?? !batch.isActive },
      });
      return Response.json({ batch: updated });
    }

    if (body.action === "void_code" && body.codeId) {
      const code = await prisma.voucherCode.findUnique({
        where: { id: body.codeId },
        include: { batch: { select: { branchId: true } } },
      });
      if (!code) {
        return Response.json({ error: "Không tìm thấy mã voucher" }, { status: 404 });
      }
      if (guard.auth.branchId && code.batch.branchId !== guard.auth.branchId) {
        return Response.json({ error: "Không có quyền hủy mã voucher này" }, { status: 403 });
      }
      const updated = await prisma.voucherCode.update({
        where: { id: code.id },
        data: { status: VoucherCodeStatus.DISABLED },
      });
      return Response.json({ code: updated });
    }

    return Response.json({ error: "Yêu cầu không hợp lệ" }, { status: 400 });
  } catch (error) {
    return handleAdminApiError(error, "admin.vouchers.PATCH");
  }
}
