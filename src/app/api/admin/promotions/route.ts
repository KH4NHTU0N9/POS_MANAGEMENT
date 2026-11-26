import { Prisma, Role } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { getVnDateKey, toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  parsePagination,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const MAX_FIXED_DISCOUNT_VND = 100_000_000;

function parseDateInput(raw: string | null | undefined, fallbackNow = false): Date | null {
  if (!raw || raw.trim() === "") {
    return fallbackNow ? new Date(`${getVnDateKey()}T00:00:00.000+07:00`) : null;
  }
  const trimmed = raw.trim();
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T00:00:00.000+07:00`
    : trimmed;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

function validateDiscountValue(discountType: string, value: number): string | null {
  if (!Number.isFinite(value) || value < 0) {
    return "Giá trị giảm không được âm";
  }
  if (discountType === "PERCENT") {
    if (value > 100) {
      return "Phần trăm giảm giá không được vượt quá 100%";
    }
    return null;
  }
  if (discountType === "FIXED") {
    if (!Number.isInteger(value)) {
      return "Giá trị giảm cố định (VND) phải là số nguyên";
    }
    if (value > MAX_FIXED_DISCOUNT_VND) {
      return `Giá trị giảm cố định không được vượt quá ${MAX_FIXED_DISCOUNT_VND.toLocaleString("vi-VN")} đ`;
    }
    return null;
  }
  return "Loại giảm giá không hợp lệ (chỉ hỗ trợ PERCENT hoặc FIXED)";
}

function extractRulesMeta(rules: unknown): {
  autoApply: boolean;
  minCartValue: number;
  customerTier: string | null;
  conditions: Record<string, unknown>;
} {
  if (!rules || typeof rules !== "object" || Array.isArray(rules)) {
    return { autoApply: false, minCartValue: 0, customerTier: null, conditions: {} };
  }
  const obj = rules as Record<string, unknown>;
  const autoApply = obj["autoApply"] === true;
  const rawConditions =
    obj["conditions"] && typeof obj["conditions"] === "object" && !Array.isArray(obj["conditions"])
      ? ({ ...(obj["conditions"] as Record<string, unknown>) } as Record<string, unknown>)
      : {};
  const minCartValue = Math.max(0, Math.round(toNumber(rawConditions["minCartValue"], 0)));
  const customerTier =
    typeof rawConditions["customerTier"] === "string" && rawConditions["customerTier"].trim()
      ? rawConditions["customerTier"].trim()
      : null;

  return { autoApply, minCartValue, customerTier, conditions: rawConditions };
}

function buildPromotionRules(params: {
  branchId: string | null;
  discountType: string;
  discountValue: number;
  autoApply: boolean;
  minCartValue?: number;
  customerTier?: string | null;
  baseConditions?: Record<string, unknown>;
}) {
  const conditions: Record<string, unknown> = { ...(params.baseConditions ?? {}) };
  if (params.branchId) {
    conditions["branchIds"] = [params.branchId];
  } else {
    delete conditions["branchIds"];
  }

  if (params.minCartValue !== undefined) {
    if (params.minCartValue > 0) {
      conditions["minCartValue"] = Math.round(params.minCartValue);
    } else {
      delete conditions["minCartValue"];
    }
  }

  if (params.customerTier !== undefined) {
    if (params.customerTier && params.customerTier.trim().length > 0) {
      conditions["customerTier"] = params.customerTier.trim();
    } else {
      delete conditions["customerTier"];
    }
  }

  return {
    autoApply: params.autoApply,
    conditions,
    action: {
      type: params.discountType === "FIXED" ? "FIXED_DISCOUNT" : "PERCENT_DISCOUNT",
      value: params.discountValue,
    },
  };
}

const CreatePromotionSchema = z
  .object({
    code: z.string().trim().min(1, "Mã khuyến mại không được trống").max(40),
    name: z.string().trim().min(1, "Tên chương trình không được trống").max(120),
    scope: z.string().trim().min(1).max(60).optional(),
    discountType: z.enum(["PERCENT", "FIXED"]).optional(),
    discountValue: z.number().finite().min(0, "Giá trị giảm không được âm").optional(),
    discount: z.number().finite().min(0, "Giá trị giảm không được âm").optional(),
    startDate: z.string().trim().optional(),
    endDate: z.string().trim().nullable().optional(),
    status: z.string().trim().min(1).max(40).optional(),
    stackingRule: z.enum(["EXCLUSIVE", "STACKABLE"]).optional(),
    priority: z.number().int().min(0).max(1000).optional(),
    autoApply: z.boolean().optional(),
    minCartValue: z.number().finite().min(0).max(1_000_000_000).optional(),
    customerTier: z.string().trim().max(50).nullable().optional(),
    branchId: z.string().trim().nullable().optional(),
    isGlobal: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    const discountType = data.discountType ?? "PERCENT";
    const value = data.discountValue ?? data.discount ?? 0;
    const err = validateDiscountValue(discountType, value);
    if (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["discountValue"],
        message: err,
      });
    }
  });

const UpdatePromotionSchema = z.object({
  id: z.string().trim().min(1),
  code: z.string().trim().min(1).max(40).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  scope: z.string().trim().min(1).max(60).optional(),
  discountType: z.enum(["PERCENT", "FIXED"]).optional(),
  discountValue: z.number().finite().min(0, "Giá trị giảm không được âm").optional(),
  discount: z.number().finite().min(0, "Giá trị giảm không được âm").optional(),
  startDate: z.string().trim().optional(),
  endDate: z.string().trim().nullable().optional(),
  status: z.string().trim().min(1).max(40).optional(),
  stackingRule: z.enum(["EXCLUSIVE", "STACKABLE"]).optional(),
  priority: z.number().int().min(0).max(1000).optional(),
  autoApply: z.boolean().optional(),
  minCartValue: z.number().finite().min(0).max(1_000_000_000).optional(),
  customerTier: z.string().trim().max(50).nullable().optional(),
  branchId: z.string().trim().nullable().optional(),
  isGlobal: z.boolean().optional(),
});

const DeletePromotionSchema = z.object({
  id: z.string().trim().min(1),
});

function serializePromotion(p: {
  id: string;
  branchId: string | null;
  code: string;
  name: string;
  scope: string;
  discountType: string;
  discountValue: unknown;
  status: string;
  rules: unknown;
  stackingRule: string;
  priority: number;
  startDate: Date;
  endDate: Date | null;
  branches?: Array<{ branchId: string }>;
}) {
  const value = toNumber(p.discountValue, 0);
  const meta = extractRulesMeta(p.rules);
  const linkedBranchIds = Array.isArray(p.branches) ? p.branches.map((b) => b.branchId) : [];
  const isGlobal = p.branchId === null && linkedBranchIds.length === 0;

  return {
    id: p.id,
    branchId: p.branchId ?? linkedBranchIds[0] ?? null,
    isGlobal,
    code: p.code,
    name: p.name,
    scope: p.scope,
    discount: value,
    discountValue: value,
    discountType: p.discountType,
    autoApply: meta.autoApply,
    minCartValue: meta.minCartValue,
    customerTier: meta.customerTier,
    startDate: getVnDateKey(p.startDate),
    endDate: p.endDate ? getVnDateKey(p.endDate) : null,
    status: p.status,
    stackingRule: p.stackingRule,
    priority: p.priority,
  };
}

export async function GET(request: Request) {
  const guard = await requirePermission("promotion.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const requestedBranchId = url.searchParams.get("branchId");
    const isHqAll =
      guard.auth.role === Role.ADMIN &&
      !guard.auth.branchId &&
      requestedBranchId?.trim().toUpperCase() === "ALL";

    let scopedBranchId: string | null = null;
    if (!isHqAll) {
      const branchScope = await resolveScopedBranchId(guard.auth, requestedBranchId, request);
      if (!branchScope.ok) return branchScope.response;
      scopedBranchId = branchScope.branchId;
    }

    const { page, pageSize, skip, take } = parsePagination(request, 50, 200);
    const q = url.searchParams.get("q")?.trim();
    const status = url.searchParams.get("status")?.trim();

    const andConditions: Prisma.PromotionWhereInput[] = [];
    if (scopedBranchId) {
      andConditions.push({
        OR: [
          { branchId: scopedBranchId },
          { branches: { some: { branchId: scopedBranchId } } },
          { AND: [{ branchId: null }, { branches: { none: {} } }] },
        ],
      });
    }
    if (status && status !== "Tất cả" && status.toUpperCase() !== "ALL") {
      andConditions.push({ status });
    }
    if (q) {
      andConditions.push({
        OR: [
          { code: { contains: q, mode: "insensitive" } },
          { name: { contains: q, mode: "insensitive" } },
          { scope: { contains: q, mode: "insensitive" } },
        ],
      });
    }

    const where: Prisma.PromotionWhereInput =
      andConditions.length > 0 ? { AND: andConditions } : {};

    const [total, promotions] = await Promise.all([
      prisma.promotion.count({ where }),
      prisma.promotion.findMany({
        where,
        include: {
          branches: { select: { branchId: true } },
        },
        orderBy: [{ priority: "desc" }, { startDate: "desc" }],
        skip,
        take,
      }),
    ]);

    return Response.json({
      rows: promotions.map(serializePromotion),
      page,
      pageSize,
      total,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.promotions.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("promotion.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, CreatePromotionSchema);
  if (!parsed.ok) return parsed.response;

  const data = parsed.data;
  const url = new URL(request.url);
  const wantsGlobal = data.isGlobal === true || data.branchId === null;

  if (wantsGlobal && auth.role !== Role.ADMIN) {
    return Response.json(
      { error: "Chỉ Quản trị viên HQ (ADMIN) mới được tạo khuyến mại áp dụng toàn hệ thống" },
      { status: 403 },
    );
  }

  let targetBranchId: string | null = null;
  if (!wantsGlobal) {
    const requestedBranchId =
      typeof data.branchId === "string" && data.branchId.trim().length > 0
        ? data.branchId.trim()
        : url.searchParams.get("branchId");
    const branchScope = await resolveScopedBranchId(auth, requestedBranchId);
    if (!branchScope.ok) return branchScope.response;
    targetBranchId = branchScope.branchId;
  }

  const normalizedCode = data.code.toUpperCase();
  const scope = data.scope ?? "Theo hóa đơn";
  const discountType = data.discountType ?? "PERCENT";
  const discountValue = data.discountValue ?? data.discount ?? 0;
  const status = data.status ?? "Đang chạy";
  const stackingRule = data.stackingRule ?? "EXCLUSIVE";
  const priority = data.priority ?? 0;
  const autoApply = Boolean(data.autoApply);
  const minCartValue = data.minCartValue ?? 0;
  const customerTier = data.customerTier ?? null;

  const startDate = parseDateInput(data.startDate, true);
  if (!startDate) {
    return Response.json({ error: "Ngày bắt đầu không hợp lệ" }, { status: 400 });
  }

  let endDate: Date | null = null;
  if (data.endDate !== undefined && data.endDate !== null && data.endDate !== "") {
    endDate = parseDateInput(data.endDate, false);
    if (!endDate) {
      return Response.json({ error: "Ngày kết thúc không hợp lệ" }, { status: 400 });
    }
    if (endDate.getTime() < startDate.getTime()) {
      return Response.json(
        { error: "Ngày kết thúc phải lớn hơn hoặc bằng ngày bắt đầu" },
        { status: 400 },
      );
    }
  }

  const ipAddress = getClientIp(request);

  try {
    const row = await prisma.$transaction(async (tx) => {
      if (targetBranchId === null) {
        const duplicateGlobal = await tx.promotion.findFirst({
          where: { branchId: null, code: normalizedCode },
          select: { id: true },
        });
        if (duplicateGlobal) {
          throw new ApiHttpError(
            409,
            `Mã khuyến mại toàn hệ thống "${normalizedCode}" đã tồn tại`,
          );
        }
      }

      const created = await tx.promotion.create({
        data: {
          branchId: targetBranchId,
          code: normalizedCode,
          name: data.name,
          scope,
          discountType,
          discountValue,
          status,
          stackingRule,
          priority,
          startDate,
          endDate,
          rules: toAuditJson(
            buildPromotionRules({
              branchId: targetBranchId,
              discountType,
              discountValue,
              autoApply,
              minCartValue,
              customerTier,
            }),
          ) as Prisma.InputJsonValue,
          ...(targetBranchId
            ? {
                branches: {
                  create: { branchId: targetBranchId },
                },
              }
            : {}),
        },
        include: {
          branches: { select: { branchId: true } },
        },
      });

      const serialized = serializePromotion(created);

      await tx.auditLog.create({
        data: {
          branchId: targetBranchId,
          userId: auth.userId,
          action: "promotion.create",
          entity: "Promotion",
          entityId: created.id,
          newValue: toAuditJson(serialized),
          ipAddress,
        },
      });

      return serialized;
    });

    return Response.json({ row }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.promotions.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("promotion.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, UpdatePromotionSchema);
  if (!parsed.ok) return parsed.response;

  const data = parsed.data;
  const url = new URL(request.url);
  const requestedBranchId =
    typeof data.branchId === "string" && data.branchId.trim().length > 0
      ? data.branchId.trim()
      : url.searchParams.get("branchId");

  const ipAddress = getClientIp(request);

  try {
    const row = await prisma.$transaction(async (tx) => {
      const existing = await tx.promotion.findUnique({
        where: { id: data.id },
        include: {
          branches: { select: { branchId: true } },
        },
      });
      if (!existing) {
        throw new ApiHttpError(404, "Không tìm thấy chương trình khuyến mại");
      }

      const existingIsGlobal = existing.branchId === null && existing.branches.length === 0;
      const existingBranchIds = new Set<string>([
        ...(existing.branchId ? [existing.branchId] : []),
        ...existing.branches.map((b) => b.branchId),
      ]);

      if (existingIsGlobal) {
        if (auth.role !== Role.ADMIN) {
          throw new ApiHttpError(
            403,
            "Chỉ Quản trị viên HQ (ADMIN) mới có quyền chỉnh sửa khuyến mại toàn hệ thống",
          );
        }
      } else {
        const branchScope = await resolveScopedBranchId(auth, requestedBranchId);
        if (!branchScope.ok) {
          const errBody = (await branchScope.response.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new ApiHttpError(
            branchScope.response.status,
            errBody.error || "Không có quyền truy cập chi nhánh này",
          );
        }
        if (!existingBranchIds.has(branchScope.branchId)) {
          throw new ApiHttpError(404, "Không tìm thấy chương trình khuyến mại trong chi nhánh này");
        }
      }

      // Resolve target scope (branch vs HQ global)
      let nextBranchId: string | null =
        existing.branchId ?? existing.branches[0]?.branchId ?? null;
      if (data.isGlobal === true || data.branchId === null) {
        if (auth.role !== Role.ADMIN) {
          throw new ApiHttpError(
            403,
            "Chỉ Quản trị viên HQ (ADMIN) mới có quyền chuyển sang khuyến mại toàn hệ thống",
          );
        }
        nextBranchId = null;
      } else if (data.isGlobal === false || (typeof data.branchId === "string" && data.branchId.trim())) {
        const branchScope = await resolveScopedBranchId(auth, requestedBranchId);
        if (!branchScope.ok) {
          const errBody = (await branchScope.response.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new ApiHttpError(
            branchScope.response.status,
            errBody.error || "Chi nhánh không hợp lệ",
          );
        }
        nextBranchId = branchScope.branchId;
      }

      const nextDiscountType = data.discountType ?? existing.discountType;
      const nextDiscountValue =
        data.discountValue ?? data.discount ?? toNumber(existing.discountValue, 0);

      const discountErr = validateDiscountValue(nextDiscountType, nextDiscountValue);
      if (discountErr) {
        throw new ApiHttpError(400, discountErr);
      }

      let nextStartDate = existing.startDate;
      if (data.startDate !== undefined) {
        const parsedStart = parseDateInput(data.startDate, false);
        if (!parsedStart) {
          throw new ApiHttpError(400, "Ngày bắt đầu không hợp lệ");
        }
        nextStartDate = parsedStart;
      }

      let nextEndDate: Date | null | undefined = undefined;
      if (data.endDate !== undefined) {
        if (data.endDate === null || data.endDate === "") {
          nextEndDate = null;
        } else {
          const parsedEnd = parseDateInput(data.endDate, false);
          if (!parsedEnd) {
            throw new ApiHttpError(400, "Ngày kết thúc không hợp lệ");
          }
          if (parsedEnd.getTime() < nextStartDate.getTime()) {
            throw new ApiHttpError(400, "Ngày kết thúc phải lớn hơn hoặc bằng ngày bắt đầu");
          }
          nextEndDate = parsedEnd;
        }
      }

      const nextCode = data.code !== undefined ? data.code.toUpperCase() : existing.code;
      if (nextBranchId === null) {
        const duplicateGlobal = await tx.promotion.findFirst({
          where: { branchId: null, code: nextCode, id: { not: existing.id } },
          select: { id: true },
        });
        if (duplicateGlobal) {
          throw new ApiHttpError(409, `Mã khuyến mại toàn hệ thống "${nextCode}" đã tồn tại`);
        }
      }

      const existingMeta = extractRulesMeta(existing.rules);
      const nextAutoApply = data.autoApply ?? existingMeta.autoApply;
      const nextMinCartValue =
        data.minCartValue !== undefined ? data.minCartValue : existingMeta.minCartValue;
      const nextCustomerTier =
        data.customerTier !== undefined ? data.customerTier : existingMeta.customerTier;

      // Keep BranchPromotion join table synchronized with scope changes
      if (nextBranchId === null && existing.branches.length > 0) {
        await tx.branchPromotion.deleteMany({ where: { promotionId: existing.id } });
      } else if (nextBranchId !== null && !existing.branches.some((b) => b.branchId === nextBranchId)) {
        await tx.branchPromotion.deleteMany({ where: { promotionId: existing.id } });
        await tx.branchPromotion.create({
          data: { branchId: nextBranchId, promotionId: existing.id },
        });
      }

      const updated = await tx.promotion.update({
        where: { id: existing.id },
        data: {
          branchId: nextBranchId,
          code: nextCode,
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.scope !== undefined ? { scope: data.scope } : {}),
          discountType: nextDiscountType,
          discountValue: nextDiscountValue,
          ...(data.status !== undefined ? { status: data.status } : {}),
          ...(data.stackingRule !== undefined ? { stackingRule: data.stackingRule } : {}),
          ...(data.priority !== undefined ? { priority: data.priority } : {}),
          startDate: nextStartDate,
          ...(nextEndDate !== undefined ? { endDate: nextEndDate } : {}),
          rules: toAuditJson(
            buildPromotionRules({
              branchId: nextBranchId,
              discountType: nextDiscountType,
              discountValue: nextDiscountValue,
              autoApply: nextAutoApply,
              minCartValue: nextMinCartValue,
              customerTier: nextCustomerTier,
              baseConditions: existingMeta.conditions,
            }),
          ) as object,
        },
        include: {
          branches: { select: { branchId: true } },
        },
      });

      const oldSerialized = serializePromotion(existing);
      const newSerialized = serializePromotion(updated);

      await tx.auditLog.create({
        data: {
          branchId: nextBranchId,
          userId: auth.userId,
          action: "promotion.update",
          entity: "Promotion",
          entityId: updated.id,
          oldValue: toAuditJson(oldSerialized),
          newValue: toAuditJson(newSerialized),
          ipAddress,
        },
      });

      return newSerialized;
    });

    return Response.json({ row });
  } catch (error) {
    return handleAdminApiError(error, "admin.promotions.PATCH");
  }
}

export async function DELETE(request: Request) {
  const guard = await requirePermission("promotion.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseDeleteJsonOrQuery(request, DeletePromotionSchema, (url) => {
    const id = url.searchParams.get("id");
    return id ? { id } : undefined;
  });
  if (!parsed.ok) return parsed.response;

  const url = new URL(request.url);
  const requestedBranchId = url.searchParams.get("branchId");
  const ipAddress = getClientIp(request);
  const { id } = parsed.data;

  try {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.promotion.findUnique({
        where: { id },
        include: {
          branches: { select: { branchId: true } },
        },
      });
      if (!existing) {
        throw new ApiHttpError(404, "Không tìm thấy chương trình khuyến mại");
      }

      const existingIsGlobal = existing.branchId === null && existing.branches.length === 0;
      if (existingIsGlobal) {
        if (auth.role !== Role.ADMIN) {
          throw new ApiHttpError(
            403,
            "Chỉ Quản trị viên HQ (ADMIN) mới có quyền xóa khuyến mại toàn hệ thống",
          );
        }
        await tx.promotion.delete({ where: { id: existing.id } });
        await tx.auditLog.create({
          data: {
            branchId: null,
            userId: auth.userId,
            action: "promotion.delete",
            entity: "Promotion",
            entityId: existing.id,
            oldValue: toAuditJson(serializePromotion(existing)),
            ipAddress,
          },
        });
        return;
      }

      const branchScope = await resolveScopedBranchId(auth, requestedBranchId);
      if (!branchScope.ok) {
        const errBody = (await branchScope.response.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new ApiHttpError(
          branchScope.response.status,
          errBody.error || "Không có quyền truy cập chi nhánh này",
        );
      }

      const belongsToBranch =
        existing.branchId === branchScope.branchId ||
        existing.branches.some((b) => b.branchId === branchScope.branchId);
      if (!belongsToBranch) {
        throw new ApiHttpError(404, "Không tìm thấy chương trình khuyến mại trong chi nhánh này");
      }

      if (existing.branches.some((b) => b.branchId === branchScope.branchId)) {
        await tx.branchPromotion.delete({
          where: {
            branchId_promotionId: {
              branchId: branchScope.branchId,
              promotionId: existing.id,
            },
          },
        });
      }

      const remainingLinks = await tx.branchPromotion.count({
        where: { promotionId: existing.id },
      });
      if (remainingLinks === 0) {
        await tx.promotion.delete({ where: { id: existing.id } });
      }

      await tx.auditLog.create({
        data: {
          branchId: branchScope.branchId,
          userId: auth.userId,
          action: "promotion.delete",
          entity: "Promotion",
          entityId: existing.id,
          oldValue: toAuditJson(serializePromotion(existing)),
          ipAddress,
        },
      });
    });

    return Response.json({ ok: true, id });
  } catch (error) {
    return handleAdminApiError(error, "admin.promotions.DELETE");
  }
}
