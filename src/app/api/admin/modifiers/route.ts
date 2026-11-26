import { Role } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  parseTake,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const HQ_ADMIN_ONLY_ERROR =
  "Chỉ Quản trị HQ (ADMIN) mới được thay đổi cấu hình nhóm topping / modifiers toàn hệ thống.";

function requireHqAdmin(role: Role): Response | null {
  if (role !== Role.ADMIN) {
    return Response.json(
      { error: HQ_ADMIN_ONLY_ERROR, code: "HQ_ADMIN_ONLY" },
      { status: 403 },
    );
  }
  return null;
}

const OptionInlineSchema = z.object({
  name: z.string().trim().min(1, "Tên tùy chọn không được trống").max(100),
  extraPrice: z.number().finite().min(0, "Phụ thu không được âm").optional(),
  isDefault: z.boolean().optional(),
  isAvailable: z.boolean().optional(),
  materialId: z.string().uuid("Mã nguyên liệu không hợp lệ").nullable().optional(),
  materialAmount: z.number().finite().positive("Định lượng nguyên liệu phải > 0").nullable().optional(),
});

const CreateGroupSchema = z.object({
  entity: z.literal("group").optional(),
  productId: z.string().uuid("Mã sản phẩm không hợp lệ"),
  name: z.string().trim().min(1, "Tên nhóm topping không được trống").max(100),
  minSelect: z.number().int().min(0, "Chọn tối thiểu không được âm").max(50).optional(),
  maxSelect: z.number().int().min(1, "Chọn tối đa phải >= 1").max(50).optional(),
  options: z.array(OptionInlineSchema).max(50).optional(),
});

const CreateOptionSchema = z.object({
  entity: z.literal("option"),
  modifierGroupId: z.string().uuid("Mã nhóm topping không hợp lệ"),
  name: z.string().trim().min(1, "Tên tùy chọn không được trống").max(100),
  extraPrice: z.number().finite().min(0, "Phụ thu không được âm").optional(),
  isDefault: z.boolean().optional(),
  isAvailable: z.boolean().optional(),
  materialId: z.string().uuid("Mã nguyên liệu không hợp lệ").nullable().optional(),
  materialAmount: z.number().finite().positive("Định lượng nguyên liệu phải > 0").nullable().optional(),
});

const CreateModifierSchema = z.union([CreateOptionSchema, CreateGroupSchema]);

const UpdateGroupSchema = z.object({
  entity: z.literal("group"),
  id: z.string().uuid("Mã nhóm topping không hợp lệ"),
  name: z.string().trim().min(1, "Tên nhóm topping không được trống").max(100).optional(),
  minSelect: z.number().int().min(0).max(50).optional(),
  maxSelect: z.number().int().min(1).max(50).optional(),
});

const UpdateOptionSchema = z.object({
  entity: z.literal("option"),
  id: z.string().uuid("Mã tùy chọn không hợp lệ"),
  name: z.string().trim().min(1, "Tên tùy chọn không được trống").max(100).optional(),
  extraPrice: z.number().finite().min(0, "Phụ thu không được âm").optional(),
  isDefault: z.boolean().optional(),
  isAvailable: z.boolean().optional(),
  materialId: z.string().uuid("Mã nguyên liệu không hợp lệ").nullable().optional(),
  materialAmount: z.number().finite().positive("Định lượng nguyên liệu phải > 0").nullable().optional(),
});

const UpdateModifierSchema = z.union([UpdateGroupSchema, UpdateOptionSchema]);

const DeleteModifierSchema = z.object({
  entity: z.enum(["group", "option"]),
  id: z.string().uuid("Mã đối tượng không hợp lệ"),
});

function serializeOption(o: {
  id: string;
  modifierGroupId: string;
  name: string;
  extraPrice: unknown;
  isDefault: boolean;
  isAvailable: boolean;
  materialId: string | null;
  materialAmount: unknown;
  material?: { id: string; name: string; unit: string } | null;
}) {
  return {
    id: o.id,
    modifierGroupId: o.modifierGroupId,
    name: o.name,
    extraPrice: toNumber(o.extraPrice, 0),
    isDefault: o.isDefault,
    isAvailable: o.isAvailable,
    materialId: o.materialId,
    materialAmount:
      o.materialAmount !== null && o.materialAmount !== undefined
        ? toNumber(o.materialAmount, 0)
        : null,
    material: o.material ?? null,
  };
}

export async function GET(request: Request) {
  const guard = await requirePermission("menu.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const productId = url.searchParams.get("productId")?.trim() || undefined;
    const take = parseTake(request, 200, 500);

    const [groups, materials] = await Promise.all([
      prisma.modifierGroup.findMany({
        where: productId ? { productId } : undefined,
        include: {
          product: { select: { id: true, name: true } },
          options: {
            orderBy: { name: "asc" },
            include: {
              material: { select: { id: true, name: true, unit: true } },
            },
          },
        },
        orderBy: [{ product: { name: "asc" } }, { name: "asc" }],
        take,
      }),
      prisma.material.findMany({
        orderBy: { name: "asc" },
        select: { id: true, name: true, unit: true },
        take: 500,
      }),
    ]);

    return Response.json({
      groups: groups.map((g) => ({
        id: g.id,
        productId: g.productId,
        name: g.name,
        minSelect: g.minSelect,
        maxSelect: g.maxSelect,
        product: g.product,
        options: g.options.map(serializeOption),
      })),
      materials,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.modifiers.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("menu.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const hqError = requireHqAdmin(auth.role);
  if (hqError) return hqError;

  const parsed = await parseJsonBody(request, CreateModifierSchema);
  if (!parsed.ok) return parsed.response;

  const ipAddress = getClientIp(request);
  const body = parsed.data;

  try {
    if (body.entity === "option") {
      const materialId = body.materialId ?? null;
      const materialAmount = materialId ? (body.materialAmount ?? null) : null;
      if (materialId && (!materialAmount || materialAmount <= 0)) {
        return Response.json(
          { error: "Khi liên kết nguyên liệu, định lượng trừ kho (materialAmount) phải lớn hơn 0." },
          { status: 400 },
        );
      }

      const createdOption = await prisma.$transaction(async (tx) => {
        const group = await tx.modifierGroup.findUnique({
          where: { id: body.modifierGroupId },
          select: { id: true, name: true, productId: true },
        });
        if (!group) {
          throw new ApiHttpError(404, "Không tìm thấy nhóm topping (ModifierGroup)");
        }

        if (materialId) {
          const mat = await tx.material.findUnique({
            where: { id: materialId },
            select: { id: true },
          });
          if (!mat) {
            throw new ApiHttpError(404, "Không tìm thấy nguyên liệu liên kết");
          }
        }

        const option = await tx.modifierOption.create({
          data: {
            modifierGroupId: body.modifierGroupId,
            name: body.name,
            extraPrice: body.extraPrice ?? 0,
            isDefault: body.isDefault ?? false,
            isAvailable: body.isAvailable ?? true,
            materialId,
            materialAmount,
          },
          include: {
            material: { select: { id: true, name: true, unit: true } },
          },
        });

        const serialized = serializeOption(option);

        await tx.auditLog.create({
          data: {
            branchId: auth.branchId,
            userId: auth.userId,
            action: "modifier_option.create",
            entity: "ModifierOption",
            entityId: option.id,
            newValue: toAuditJson({
              ...serialized,
              groupName: group.name,
              productId: group.productId,
            }),
            ipAddress,
          },
        });

        return serialized;
      });

      return Response.json({ option: createdOption }, { status: 201 });
    }

    // Create ModifierGroup (with optional initial options)
    const minSelect = body.minSelect ?? 0;
    const maxSelect = body.maxSelect ?? Math.max(1, minSelect);
    if (minSelect > maxSelect) {
      return Response.json(
        { error: "Số lượng chọn tối thiểu (minSelect) không được lớn hơn chọn tối đa (maxSelect)." },
        { status: 400 },
      );
    }

    const initialOptions = body.options ?? [];
    for (const opt of initialOptions) {
      if (opt.materialId && (!opt.materialAmount || opt.materialAmount <= 0)) {
        return Response.json(
          { error: `Tùy chọn "${opt.name}" liên kết nguyên liệu nhưng thiếu định lượng > 0.` },
          { status: 400 },
        );
      }
    }

    const createdGroup = await prisma.$transaction(async (tx) => {
      const product = await tx.product.findUnique({
        where: { id: body.productId },
        select: { id: true, name: true },
      });
      if (!product) {
        throw new ApiHttpError(404, "Không tìm thấy sản phẩm");
      }

      const materialIds = [
        ...new Set(initialOptions.map((o) => o.materialId).filter((id): id is string => Boolean(id))),
      ];
      if (materialIds.length > 0) {
        const foundMats = await tx.material.findMany({
          where: { id: { in: materialIds } },
          select: { id: true },
        });
        if (foundMats.length !== materialIds.length) {
          throw new ApiHttpError(404, "Một hoặc nhiều nguyên liệu liên kết không tồn tại");
        }
      }

      const group = await tx.modifierGroup.create({
        data: {
          productId: body.productId,
          name: body.name,
          minSelect,
          maxSelect,
          ...(initialOptions.length > 0
            ? {
                options: {
                  create: initialOptions.map((o) => ({
                    name: o.name,
                    extraPrice: o.extraPrice ?? 0,
                    isDefault: o.isDefault ?? false,
                    isAvailable: o.isAvailable ?? true,
                    materialId: o.materialId ?? null,
                    materialAmount: o.materialId ? (o.materialAmount ?? null) : null,
                  })),
                },
              }
            : {}),
        },
        include: {
          product: { select: { id: true, name: true } },
          options: {
            orderBy: { name: "asc" },
            include: {
              material: { select: { id: true, name: true, unit: true } },
            },
          },
        },
      });

      const serialized = {
        id: group.id,
        productId: group.productId,
        name: group.name,
        minSelect: group.minSelect,
        maxSelect: group.maxSelect,
        product: group.product,
        options: group.options.map(serializeOption),
      };

      await tx.auditLog.create({
        data: {
          branchId: auth.branchId,
          userId: auth.userId,
          action: "modifier_group.create",
          entity: "ModifierGroup",
          entityId: group.id,
          newValue: toAuditJson(serialized),
          ipAddress,
        },
      });

      return serialized;
    });

    return Response.json({ group: createdGroup }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.modifiers.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("menu.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const hqError = requireHqAdmin(auth.role);
  if (hqError) return hqError;

  const parsed = await parseJsonBody(request, UpdateModifierSchema);
  if (!parsed.ok) return parsed.response;

  const ipAddress = getClientIp(request);
  const body = parsed.data;

  try {
    if (body.entity === "group") {
      const updatedGroup = await prisma.$transaction(async (tx) => {
        const existing = await tx.modifierGroup.findUnique({
          where: { id: body.id },
          include: {
            product: { select: { id: true, name: true } },
            options: {
              orderBy: { name: "asc" },
              include: { material: { select: { id: true, name: true, unit: true } } },
            },
          },
        });
        if (!existing) {
          throw new ApiHttpError(404, "Không tìm thấy nhóm topping (ModifierGroup)");
        }

        const nextMin = body.minSelect !== undefined ? body.minSelect : existing.minSelect;
        const nextMax = body.maxSelect !== undefined ? body.maxSelect : existing.maxSelect;
        if (nextMin > nextMax) {
          throw new ApiHttpError(
            400,
            "Số lượng chọn tối thiểu (minSelect) không được lớn hơn chọn tối đa (maxSelect).",
          );
        }

        const updated = await tx.modifierGroup.update({
          where: { id: existing.id },
          data: {
            ...(body.name !== undefined ? { name: body.name } : {}),
            minSelect: nextMin,
            maxSelect: nextMax,
          },
          include: {
            product: { select: { id: true, name: true } },
            options: {
              orderBy: { name: "asc" },
              include: { material: { select: { id: true, name: true, unit: true } } },
            },
          },
        });

        const serialized = {
          id: updated.id,
          productId: updated.productId,
          name: updated.name,
          minSelect: updated.minSelect,
          maxSelect: updated.maxSelect,
          product: updated.product,
          options: updated.options.map(serializeOption),
        };

        await tx.auditLog.create({
          data: {
            branchId: auth.branchId,
            userId: auth.userId,
            action: "modifier_group.update",
            entity: "ModifierGroup",
            entityId: updated.id,
            oldValue: toAuditJson({
              name: existing.name,
              minSelect: existing.minSelect,
              maxSelect: existing.maxSelect,
            }),
            newValue: toAuditJson({
              name: updated.name,
              minSelect: updated.minSelect,
              maxSelect: updated.maxSelect,
            }),
            ipAddress,
          },
        });

        return serialized;
      });

      return Response.json({ group: updatedGroup });
    }

    // Update ModifierOption
    const updatedOption = await prisma.$transaction(async (tx) => {
      const existing = await tx.modifierOption.findUnique({
        where: { id: body.id },
        include: {
          material: { select: { id: true, name: true, unit: true } },
        },
      });
      if (!existing) {
        throw new ApiHttpError(404, "Không tìm thấy tùy chọn topping (ModifierOption)");
      }

      const nextMaterialId =
        body.materialId !== undefined ? body.materialId : existing.materialId;
      let nextMaterialAmount =
        body.materialAmount !== undefined
          ? body.materialAmount
          : existing.materialAmount !== null
            ? toNumber(existing.materialAmount, 0)
            : null;

      if (!nextMaterialId) {
        nextMaterialAmount = null;
      } else {
        if (!nextMaterialAmount || nextMaterialAmount <= 0) {
          throw new ApiHttpError(
            400,
            "Khi liên kết nguyên liệu, định lượng trừ kho (materialAmount) phải lớn hơn 0.",
          );
        }
        const mat = await tx.material.findUnique({
          where: { id: nextMaterialId },
          select: { id: true },
        });
        if (!mat) {
          throw new ApiHttpError(404, "Không tìm thấy nguyên liệu liên kết");
        }
      }

      const updated = await tx.modifierOption.update({
        where: { id: existing.id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.extraPrice !== undefined ? { extraPrice: body.extraPrice } : {}),
          ...(body.isDefault !== undefined ? { isDefault: body.isDefault } : {}),
          ...(body.isAvailable !== undefined ? { isAvailable: body.isAvailable } : {}),
          materialId: nextMaterialId,
          materialAmount: nextMaterialAmount,
        },
        include: {
          material: { select: { id: true, name: true, unit: true } },
        },
      });

      const oldSerialized = serializeOption(existing);
      const newSerialized = serializeOption(updated);

      await tx.auditLog.create({
        data: {
          branchId: auth.branchId,
          userId: auth.userId,
          action: "modifier_option.update",
          entity: "ModifierOption",
          entityId: updated.id,
          oldValue: toAuditJson(oldSerialized),
          newValue: toAuditJson(newSerialized),
          ipAddress,
        },
      });

      return newSerialized;
    });

    return Response.json({ option: updatedOption });
  } catch (error) {
    return handleAdminApiError(error, "admin.modifiers.PATCH");
  }
}

export async function DELETE(request: Request) {
  const guard = await requirePermission("menu.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const hqError = requireHqAdmin(auth.role);
  if (hqError) return hqError;

  const parsed = await parseDeleteJsonOrQuery(request, DeleteModifierSchema, (url) => {
    const id = url.searchParams.get("id");
    const entity = url.searchParams.get("entity");
    if (!id || !entity) return undefined;
    return { entity, id };
  });
  if (!parsed.ok) return parsed.response;

  const ipAddress = getClientIp(request);
  const { entity, id } = parsed.data;

  try {
    await prisma.$transaction(async (tx) => {
      if (entity === "group") {
        const existing = await tx.modifierGroup.findUnique({
          where: { id },
          include: { options: { select: { id: true, name: true } } },
        });
        if (!existing) {
          throw new ApiHttpError(404, "Không tìm thấy nhóm topping cần xóa");
        }

        await tx.modifierOption.deleteMany({ where: { modifierGroupId: existing.id } });
        await tx.modifierGroup.delete({ where: { id: existing.id } });

        await tx.auditLog.create({
          data: {
            branchId: auth.branchId,
            userId: auth.userId,
            action: "modifier_group.delete",
            entity: "ModifierGroup",
            entityId: existing.id,
            oldValue: toAuditJson({
              id: existing.id,
              productId: existing.productId,
              name: existing.name,
              optionsCount: existing.options.length,
            }),
            ipAddress,
          },
        });
        return;
      }

      const existing = await tx.modifierOption.findUnique({
        where: { id },
        include: { material: { select: { id: true, name: true, unit: true } } },
      });
      if (!existing) {
        throw new ApiHttpError(404, "Không tìm thấy tùy chọn topping cần xóa");
      }

      await tx.modifierOption.delete({ where: { id: existing.id } });

      await tx.auditLog.create({
        data: {
          branchId: auth.branchId,
          userId: auth.userId,
          action: "modifier_option.delete",
          entity: "ModifierOption",
          entityId: existing.id,
          oldValue: toAuditJson(serializeOption(existing)),
          ipAddress,
        },
      });
    });

    return Response.json({ ok: true, entity, id });
  } catch (error) {
    return handleAdminApiError(error, "admin.modifiers.DELETE");
  }
}
