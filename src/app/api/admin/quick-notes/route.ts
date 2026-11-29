import { Prisma, Role } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { canAsync } from "@/lib/auth/rbac";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const CreateQuickNoteSchema = z.object({
  branchId: z.string().uuid("Mã chi nhánh không hợp lệ").nullable().optional(),
  categoryId: z.string().uuid("Mã danh mục không hợp lệ").nullable().optional(),
  label: z.string().trim().min(1, "Nội dung ghi chú không được trống").max(120),
  sortOrder: z.number().int().min(0).max(10000).optional().default(0),
  isActive: z.boolean().optional().default(true),
});

const UpdateQuickNoteSchema = z.object({
  id: z.string().uuid("Mã ghi chú nhanh không hợp lệ"),
  categoryId: z.string().uuid("Mã danh mục không hợp lệ").nullable().optional(),
  label: z.string().trim().min(1, "Nội dung ghi chú không được trống").max(120).optional(),
  sortOrder: z.number().int().min(0).max(10000).optional(),
  isActive: z.boolean().optional(),
});

const DeleteQuickNoteSchema = z.object({
  id: z.string().uuid("Mã ghi chú nhanh không hợp lệ"),
});

const QUICK_NOTE_INCLUDE = {
  category: {
    select: {
      id: true,
      name: true,
    },
  },
  branch: {
    select: {
      id: true,
      name: true,
    },
  },
} satisfies Prisma.QuickNoteInclude;

type QuickNoteRow = Prisma.QuickNoteGetPayload<{ include: typeof QUICK_NOTE_INCLUDE }>;

function serializeQuickNote(row: QuickNoteRow) {
  return {
    id: row.id,
    branchId: row.branchId,
    categoryId: row.categoryId,
    label: row.label,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    category: row.category ?? null,
    branch: row.branch ?? null,
  };
}

export async function GET(request: Request) {
  const guard = await requirePermission("order.read");
  if (!guard.ok) return guard.response;
  const { auth } = guard;

  try {
    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;
    const { branchId } = branchScope;

    const categoryIdParam = url.searchParams.get("categoryId")?.trim() || null;
    const exactCategory = url.searchParams.get("exactCategory") === "true";
    const includeInactiveParam = url.searchParams.get("includeInactive") === "true";
    const includeInactive = includeInactiveParam && (await canAsync(auth.role, "menu.write"));
    const q = url.searchParams.get("q")?.trim() || null;

    let categoryFilter: Prisma.QuickNoteWhereInput | undefined;
    if (
      categoryIdParam &&
      categoryIdParam.toUpperCase() !== "ALL" &&
      categoryIdParam !== "Tất cả"
    ) {
      if (categoryIdParam.toUpperCase() === "GLOBAL") {
        categoryFilter = { categoryId: null };
      } else {
        if (!z.string().uuid().safeParse(categoryIdParam).success) {
          return Response.json(
            { error: "categoryId không hợp lệ", code: "VALIDATION_ERROR" },
            { status: 400 },
          );
        }
        categoryFilter = exactCategory
          ? { categoryId: categoryIdParam }
          : { OR: [{ categoryId: null }, { categoryId: categoryIdParam }] };
      }
    }

    const andConditions: Prisma.QuickNoteWhereInput[] = [
      { OR: [{ branchId: null }, { branchId }] },
    ];
    if (!includeInactive) {
      andConditions.push({ isActive: true });
    }
    if (categoryFilter) {
      andConditions.push(categoryFilter);
    }
    if (q) {
      andConditions.push({ label: { contains: q, mode: "insensitive" } });
    }

    const rows = await prisma.quickNote.findMany({
      where: { AND: andConditions },
      include: QUICK_NOTE_INCLUDE,
      orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
      take: 300,
    });

    const quickNotes = rows.map(serializeQuickNote);

    return Response.json({
      quickNotes,
      total: quickNotes.length,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.quick-notes.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("menu.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const { auth } = guard;

  const parsed = await parseJsonBody(request, CreateQuickNoteSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;
  const ipAddress = getClientIp(request);

  try {
    // Resolve target branchId: ADMIN may create global (null) or branch-specific; MANAGER is locked to own branch
    let targetBranchId: string | null;
    if (body.branchId === null) {
      if (auth.role !== Role.ADMIN) {
        throw new ApiHttpError(
          403,
          "Chỉ Quản trị viên (ADMIN) mới có thể tạo ghi chú nhanh áp dụng toàn hệ thống",
          "FORBIDDEN",
        );
      }
      targetBranchId = null;
    } else if (body.branchId !== undefined) {
      if (
        !isBranchScopeAllowed({
          role: auth.role,
          userBranchId: auth.branchId,
          requestedBranchId: body.branchId,
        })
      ) {
        throw new ApiHttpError(403, "Branch access denied", "FORBIDDEN");
      }
      targetBranchId = body.branchId;
    } else {
      targetBranchId = auth.branchId ?? null;
    }

    const created = await prisma.$transaction(async (tx) => {
      if (targetBranchId) {
        const branch = await tx.branch.findUnique({
          where: { id: targetBranchId },
          select: { id: true, isActive: true },
        });
        if (!branch || !branch.isActive) {
          throw new ApiHttpError(404, "Không tìm thấy chi nhánh đang hoạt động", "NOT_FOUND");
        }
      }

      if (body.categoryId) {
        const category = await tx.category.findUnique({
          where: { id: body.categoryId },
          select: { id: true },
        });
        if (!category) {
          throw new ApiHttpError(404, "Không tìm thấy danh mục món", "NOT_FOUND");
        }
      }

      const duplicate = await tx.quickNote.findFirst({
        where: {
          branchId: targetBranchId,
          categoryId: body.categoryId ?? null,
          label: { equals: body.label, mode: "insensitive" },
        },
        select: { id: true },
      });
      if (duplicate) {
        throw new ApiHttpError(
          409,
          `Ghi chú nhanh "${body.label}" đã tồn tại trong phạm vi này`,
          "CONFLICT",
        );
      }

      const row = await tx.quickNote.create({
        data: {
          branchId: targetBranchId,
          categoryId: body.categoryId ?? null,
          label: body.label,
          sortOrder: body.sortOrder,
          isActive: body.isActive,
        },
        include: QUICK_NOTE_INCLUDE,
      });

      const serialized = serializeQuickNote(row);

      await tx.auditLog.create({
        data: {
          branchId: targetBranchId ?? auth.branchId,
          userId: auth.userId,
          action: "quick_note.create",
          entity: "QuickNote",
          entityId: row.id,
          newValue: toAuditJson(serialized),
          ipAddress,
        },
      });

      return serialized;
    });

    return Response.json({ quickNote: created }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.quick-notes.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("menu.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const { auth } = guard;

  const parsed = await parseJsonBody(request, UpdateQuickNoteSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;
  const ipAddress = getClientIp(request);

  try {
    const updated = await prisma.$transaction(async (tx) => {
      const existing = await tx.quickNote.findUnique({
        where: { id: body.id },
        include: QUICK_NOTE_INCLUDE,
      });
      if (!existing) {
        throw new ApiHttpError(404, "Không tìm thấy ghi chú nhanh", "NOT_FOUND");
      }

      if (existing.branchId === null) {
        if (auth.role !== Role.ADMIN) {
          throw new ApiHttpError(
            403,
            "Chỉ Quản trị viên (ADMIN) mới có quyền chỉnh sửa ghi chú nhanh toàn hệ thống",
            "FORBIDDEN",
          );
        }
      } else if (
        !isBranchScopeAllowed({
          role: auth.role,
          userBranchId: auth.branchId,
          requestedBranchId: existing.branchId,
        })
      ) {
        throw new ApiHttpError(403, "Branch access denied", "FORBIDDEN");
      }

      if (body.categoryId) {
        const category = await tx.category.findUnique({
          where: { id: body.categoryId },
          select: { id: true },
        });
        if (!category) {
          throw new ApiHttpError(404, "Không tìm thấy danh mục món", "NOT_FOUND");
        }
      }

      const nextCategoryId =
        body.categoryId !== undefined ? body.categoryId : existing.categoryId;
      const nextLabel = body.label !== undefined ? body.label : existing.label;

      if (body.label !== undefined || body.categoryId !== undefined) {
        const duplicate = await tx.quickNote.findFirst({
          where: {
            id: { not: existing.id },
            branchId: existing.branchId,
            categoryId: nextCategoryId,
            label: { equals: nextLabel, mode: "insensitive" },
          },
          select: { id: true },
        });
        if (duplicate) {
          throw new ApiHttpError(
            409,
            `Ghi chú nhanh "${nextLabel}" đã tồn tại trong phạm vi này`,
            "CONFLICT",
          );
        }
      }

      const row = await tx.quickNote.update({
        where: { id: existing.id },
        data: {
          ...(body.categoryId !== undefined ? { categoryId: body.categoryId } : {}),
          ...(body.label !== undefined ? { label: body.label } : {}),
          ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        },
        include: QUICK_NOTE_INCLUDE,
      });

      const oldSerialized = serializeQuickNote(existing);
      const newSerialized = serializeQuickNote(row);

      await tx.auditLog.create({
        data: {
          branchId: existing.branchId ?? auth.branchId,
          userId: auth.userId,
          action: "quick_note.update",
          entity: "QuickNote",
          entityId: row.id,
          oldValue: toAuditJson(oldSerialized),
          newValue: toAuditJson(newSerialized),
          ipAddress,
        },
      });

      return newSerialized;
    });

    return Response.json({ quickNote: updated });
  } catch (error) {
    return handleAdminApiError(error, "admin.quick-notes.PATCH");
  }
}

export async function DELETE(request: Request) {
  const guard = await requirePermission("menu.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const { auth } = guard;

  const parsed = await parseDeleteJsonOrQuery(request, DeleteQuickNoteSchema, (url) => {
    const id = url.searchParams.get("id");
    return id ? { id } : undefined;
  });
  if (!parsed.ok) return parsed.response;
  const { id } = parsed.data;
  const ipAddress = getClientIp(request);

  try {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.quickNote.findUnique({
        where: { id },
        include: QUICK_NOTE_INCLUDE,
      });
      if (!existing) {
        throw new ApiHttpError(404, "Không tìm thấy ghi chú nhanh cần xóa", "NOT_FOUND");
      }

      if (existing.branchId === null) {
        if (auth.role !== Role.ADMIN) {
          throw new ApiHttpError(
            403,
            "Chỉ Quản trị viên (ADMIN) mới có quyền xóa ghi chú nhanh toàn hệ thống",
            "FORBIDDEN",
          );
        }
      } else if (
        !isBranchScopeAllowed({
          role: auth.role,
          userBranchId: auth.branchId,
          requestedBranchId: existing.branchId,
        })
      ) {
        throw new ApiHttpError(403, "Branch access denied", "FORBIDDEN");
      }

      await tx.quickNote.delete({ where: { id: existing.id } });

      await tx.auditLog.create({
        data: {
          branchId: existing.branchId ?? auth.branchId,
          userId: auth.userId,
          action: "quick_note.delete",
          entity: "QuickNote",
          entityId: existing.id,
          oldValue: toAuditJson(serializeQuickNote(existing)),
          ipAddress,
        },
      });
    });

    return Response.json({ ok: true, id });
  } catch (error) {
    return handleAdminApiError(error, "admin.quick-notes.DELETE");
  }
}
