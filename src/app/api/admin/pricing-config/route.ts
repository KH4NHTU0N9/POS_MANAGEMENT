import { Role } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const TAX_ADMIN_ONLY_ERROR =
  "Chỉ Quản trị HQ (ADMIN) mới được cấu hình nhóm thuế và biểu thuế suất (TaxRule).";

const CreateTaxCategorySchema = z.object({
  entity: z.literal("tax_category"),
  name: z.string().trim().min(1, "Tên nhóm thuế không được trống").max(80),
});

const UpsertTaxRuleSchema = z.object({
  entity: z.literal("tax_rule"),
  id: z.string().uuid().optional(),
  regionId: z.string().uuid("Mã khu vực không hợp lệ"),
  taxCategoryId: z.string().uuid("Mã nhóm thuế không hợp lệ"),
  rate: z
    .number()
    .finite("Thuế suất không hợp lệ")
    .min(0, "Thuế suất phải >= 0 (0%)")
    .max(1, "Thuế suất phải <= 1 (100%)"),
});

const CreatePriceBookSchema = z.object({
  entity: z.literal("price_book"),
  name: z.string().trim().min(2, "Tên bảng giá tối thiểu 2 ký tự").max(100),
  branchId: z.string().uuid("Mã chi nhánh không hợp lệ").nullable().optional(),
  isActive: z.boolean().optional(),
});

const UpsertPriceBookEntrySchema = z.object({
  entity: z.literal("price_book_entry"),
  priceBookId: z.string().uuid("Mã bảng giá không hợp lệ"),
  variantId: z.string().uuid("Mã biến thể không hợp lệ"),
  price: z.number().finite("Giá bán không hợp lệ").min(0, "Giá bán không được âm"),
});

const PostPricingConfigSchema = z.union([
  CreateTaxCategorySchema,
  UpsertTaxRuleSchema,
  CreatePriceBookSchema,
  UpsertPriceBookEntrySchema,
]);

const PatchTaxCategorySchema = z.object({
  entity: z.literal("tax_category"),
  id: z.string().uuid("Mã nhóm thuế không hợp lệ"),
  name: z.string().trim().min(1, "Tên nhóm thuế không được trống").max(80),
});

const PatchTaxRuleSchema = z.object({
  entity: z.literal("tax_rule"),
  id: z.string().uuid().optional(),
  regionId: z.string().uuid().optional(),
  taxCategoryId: z.string().uuid().optional(),
  rate: z
    .number()
    .finite("Thuế suất không hợp lệ")
    .min(0, "Thuế suất phải >= 0")
    .max(1, "Thuế suất phải <= 1"),
});

const PatchPriceBookSchema = z.object({
  entity: z.literal("price_book"),
  id: z.string().uuid("Mã bảng giá không hợp lệ"),
  name: z.string().trim().min(2, "Tên bảng giá tối thiểu 2 ký tự").max(100).optional(),
  isActive: z.boolean().optional(),
});

const PatchPriceBookEntrySchema = z.object({
  entity: z.literal("price_book_entry"),
  id: z.string().uuid().optional(),
  priceBookId: z.string().uuid().optional(),
  variantId: z.string().uuid().optional(),
  price: z.number().finite("Giá bán không hợp lệ").min(0, "Giá bán không được âm"),
});

const PatchPricingConfigSchema = z.union([
  PatchTaxCategorySchema,
  PatchTaxRuleSchema,
  PatchPriceBookSchema,
  PatchPriceBookEntrySchema,
]);

const DeletePricingConfigSchema = z.object({
  entity: z.enum(["tax_category", "tax_rule", "price_book", "price_book_entry"]),
  id: z.string().uuid("Mã đối tượng không hợp lệ").optional(),
  priceBookId: z.string().uuid().optional(),
  variantId: z.string().uuid().optional(),
});

function assertPriceBookWritePermission(
  auth: { role: Role; branchId: string | null },
  targetBranchId: string | null,
): void {
  if (auth.role === Role.ADMIN) return;
  if (!targetBranchId) {
    throw new ApiHttpError(
      403,
      "Chỉ Quản trị HQ (ADMIN) mới được chỉnh sửa Bảng giá chung toàn hệ thống.",
      "HQ_ADMIN_ONLY",
    );
  }
  if (!auth.branchId || auth.branchId !== targetBranchId) {
    throw new ApiHttpError(
      403,
      "Bạn chỉ được phép chỉnh sửa Bảng giá của chi nhánh đang quản lý.",
      "BRANCH_SCOPE_DENIED",
    );
  }
}

export async function GET(request: Request) {
  const guard = await requirePermission("admin.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  try {
    const url = new URL(request.url);
    const rawBranchId = url.searchParams.get("branchId")?.trim() || null;
    const requestedBranchId = rawBranchId && rawBranchId !== "ALL" ? rawBranchId : null;

    if (
      requestedBranchId &&
      !isBranchScopeAllowed({
        role: auth.role,
        userBranchId: auth.branchId,
        requestedBranchId,
      })
    ) {
      return Response.json({ error: "Branch access denied" }, { status: 403 });
    }

    const scopedBranchId = auth.role === Role.ADMIN ? requestedBranchId : auth.branchId;

    const priceBookWhere =
      auth.role === Role.ADMIN
        ? scopedBranchId
          ? { OR: [{ branchId: null }, { branchId: scopedBranchId }] }
          : undefined
        : scopedBranchId
          ? { OR: [{ branchId: null }, { branchId: scopedBranchId }] }
          : { branchId: null };

    const [regions, taxCategories, taxRules, priceBooks, branches, variants] = await Promise.all([
      prisma.region.findMany({
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true, hqId: true },
        take: 100,
      }),
      prisma.taxCategory.findMany({
        orderBy: { name: "asc" },
        include: { _count: { select: { products: true } } },
        take: 100,
      }),
      prisma.taxRule.findMany({
        include: {
          region: { select: { id: true, name: true } },
          taxCategory: { select: { id: true, name: true } },
        },
        orderBy: [{ region: { name: "asc" } }, { taxCategory: { name: "asc" } }],
        take: 500,
      }),
      prisma.priceBook.findMany({
        where: priceBookWhere,
        include: {
          branch: { select: { id: true, name: true } },
          _count: { select: { entries: true } },
          entries: {
            include: {
              variant: {
                select: {
                  id: true,
                  sku: true,
                  name: true,
                  isActive: true,
                  product: { select: { id: true, name: true } },
                },
              },
            },
            orderBy: { variant: { sku: "asc" } },
          },
        },
        orderBy: [{ branchId: "asc" }, { name: "asc" }],
        take: 200,
      }),
      prisma.branch.findMany({
        where: {
          isActive: true,
          ...(auth.role !== Role.ADMIN && auth.branchId ? { id: auth.branchId } : {}),
        },
        select: { id: true, name: true, regionId: true },
        orderBy: { createdAt: "asc" },
        take: 200,
      }),
      prisma.productVariant.findMany({
        select: {
          id: true,
          sku: true,
          name: true,
          isActive: true,
          product: { select: { id: true, name: true } },
        },
        orderBy: [{ product: { name: "asc" } }, { sku: "asc" }],
        take: 500,
      }),
    ]);

    return Response.json({
      regions,
      taxCategories: taxCategories.map((tc) => ({
        id: tc.id,
        name: tc.name,
        productsCount: tc._count.products,
      })),
      taxRules: taxRules.map((rule) => ({
        id: rule.id,
        regionId: rule.regionId,
        taxCategoryId: rule.taxCategoryId,
        rate: toNumber(rule.rate, 0),
        region: rule.region,
        taxCategory: rule.taxCategory,
      })),
      priceBooks: priceBooks.map((pb) => ({
        id: pb.id,
        name: pb.name,
        branchId: pb.branchId,
        branch: pb.branch,
        isActive: pb.isActive,
        entriesCount: pb._count.entries,
        entries: pb.entries.map((entry) => ({
          id: entry.id,
          priceBookId: entry.priceBookId,
          variantId: entry.variantId,
          price: toNumber(entry.price, 0),
          variant: entry.variant,
        })),
      })),
      branches,
      variants,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.pricing-config.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("menu.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, PostPricingConfigSchema);
  if (!parsed.ok) return parsed.response;

  const ipAddress = getClientIp(request);
  const body = parsed.data;

  try {
    if (body.entity === "tax_category") {
      if (auth.role !== Role.ADMIN) {
        return Response.json({ error: TAX_ADMIN_ONLY_ERROR, code: "HQ_ADMIN_ONLY" }, { status: 403 });
      }

      const taxCategory = await prisma.$transaction(async (tx) => {
        const created = await tx.taxCategory.create({
          data: { name: body.name },
        });
        await tx.auditLog.create({
          data: {
            branchId: auth.branchId,
            userId: auth.userId,
            action: "tax_category.create",
            entity: "TaxCategory",
            entityId: created.id,
            newValue: toAuditJson(created),
            ipAddress,
          },
        });
        return { id: created.id, name: created.name, productsCount: 0 };
      });

      return Response.json({ taxCategory }, { status: 201 });
    }

    if (body.entity === "tax_rule") {
      if (auth.role !== Role.ADMIN) {
        return Response.json({ error: TAX_ADMIN_ONLY_ERROR, code: "HQ_ADMIN_ONLY" }, { status: 403 });
      }

      const normalizedRate = Number(body.rate.toFixed(4));
      const taxRule = await prisma.$transaction(async (tx) => {
        const [region, taxCat] = await Promise.all([
          tx.region.findUnique({ where: { id: body.regionId }, select: { id: true, name: true } }),
          tx.taxCategory.findUnique({
            where: { id: body.taxCategoryId },
            select: { id: true, name: true },
          }),
        ]);
        if (!region) throw new ApiHttpError(404, "Không tìm thấy khu vực (Region)");
        if (!taxCat) throw new ApiHttpError(404, "Không tìm thấy nhóm thuế (TaxCategory)");

        const existing = await tx.taxRule.findUnique({
          where: {
            regionId_taxCategoryId: {
              regionId: body.regionId,
              taxCategoryId: body.taxCategoryId,
            },
          },
        });

        const upserted = await tx.taxRule.upsert({
          where: {
            regionId_taxCategoryId: {
              regionId: body.regionId,
              taxCategoryId: body.taxCategoryId,
            },
          },
          update: { rate: normalizedRate },
          create: {
            regionId: body.regionId,
            taxCategoryId: body.taxCategoryId,
            rate: normalizedRate,
          },
          include: {
            region: { select: { id: true, name: true } },
            taxCategory: { select: { id: true, name: true } },
          },
        });

        const serialized = {
          id: upserted.id,
          regionId: upserted.regionId,
          taxCategoryId: upserted.taxCategoryId,
          rate: toNumber(upserted.rate, 0),
          region: upserted.region,
          taxCategory: upserted.taxCategory,
        };

        await tx.auditLog.create({
          data: {
            branchId: auth.branchId,
            userId: auth.userId,
            action: existing ? "tax_rule.update" : "tax_rule.create",
            entity: "TaxRule",
            entityId: upserted.id,
            oldValue: existing ? toAuditJson({ rate: toNumber(existing.rate, 0) }) : toAuditJson(null),
            newValue: toAuditJson(serialized),
            ipAddress,
          },
        });

        return serialized;
      });

      return Response.json({ taxRule }, { status: 201 });
    }

    if (body.entity === "price_book") {
      const targetBranchId =
        body.branchId !== undefined ? body.branchId : auth.role === Role.ADMIN ? null : auth.branchId;
      assertPriceBookWritePermission(auth, targetBranchId);

      const priceBook = await prisma.$transaction(async (tx) => {
        if (targetBranchId) {
          const branch = await tx.branch.findUnique({
            where: { id: targetBranchId },
            select: { id: true },
          });
          if (!branch) throw new ApiHttpError(404, "Không tìm thấy chi nhánh");
        }

        const created = await tx.priceBook.create({
          data: {
            name: body.name,
            branchId: targetBranchId,
            isActive: body.isActive ?? true,
          },
          include: {
            branch: { select: { id: true, name: true } },
          },
        });

        const serialized = {
          id: created.id,
          name: created.name,
          branchId: created.branchId,
          branch: created.branch,
          isActive: created.isActive,
          entriesCount: 0,
          entries: [],
        };

        await tx.auditLog.create({
          data: {
            branchId: created.branchId,
            userId: auth.userId,
            action: "price_book.create",
            entity: "PriceBook",
            entityId: created.id,
            newValue: toAuditJson(serialized),
            ipAddress,
          },
        });

        return serialized;
      });

      return Response.json({ priceBook }, { status: 201 });
    }

    // entity === "price_book_entry"
    const normalizedPrice = Number(body.price.toFixed(2));
    const entry = await prisma.$transaction(async (tx) => {
      const [priceBook, variant] = await Promise.all([
        tx.priceBook.findUnique({
          where: { id: body.priceBookId },
          select: { id: true, name: true, branchId: true },
        }),
        tx.productVariant.findUnique({
          where: { id: body.variantId },
          select: {
            id: true,
            sku: true,
            name: true,
            isActive: true,
            product: { select: { id: true, name: true } },
          },
        }),
      ]);

      if (!priceBook) throw new ApiHttpError(404, "Không tìm thấy bảng giá (PriceBook)");
      if (!variant) throw new ApiHttpError(404, "Không tìm thấy biến thể sản phẩm");

      assertPriceBookWritePermission(auth, priceBook.branchId);

      const existing = await tx.priceBookEntry.findUnique({
        where: {
          priceBookId_variantId: {
            priceBookId: priceBook.id,
            variantId: variant.id,
          },
        },
      });

      const upserted = await tx.priceBookEntry.upsert({
        where: {
          priceBookId_variantId: {
            priceBookId: priceBook.id,
            variantId: variant.id,
          },
        },
        update: { price: normalizedPrice },
        create: {
          priceBookId: priceBook.id,
          variantId: variant.id,
          price: normalizedPrice,
        },
      });

      const serialized = {
        id: upserted.id,
        priceBookId: upserted.priceBookId,
        variantId: upserted.variantId,
        price: toNumber(upserted.price, 0),
        variant,
      };

      await tx.auditLog.create({
        data: {
          branchId: priceBook.branchId,
          userId: auth.userId,
          action: existing ? "price_book_entry.update" : "price_book_entry.create",
          entity: "PriceBookEntry",
          entityId: upserted.id,
          oldValue: existing ? toAuditJson({ price: toNumber(existing.price, 0) }) : toAuditJson(null),
          newValue: toAuditJson({
            priceBookId: priceBook.id,
            priceBookName: priceBook.name,
            variantId: variant.id,
            sku: variant.sku,
            price: serialized.price,
          }),
          ipAddress,
        },
      });

      return serialized;
    });

    return Response.json({ entry }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.pricing-config.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("menu.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, PatchPricingConfigSchema);
  if (!parsed.ok) return parsed.response;

  const ipAddress = getClientIp(request);
  const body = parsed.data;

  try {
    if (body.entity === "tax_category") {
      if (auth.role !== Role.ADMIN) {
        return Response.json({ error: TAX_ADMIN_ONLY_ERROR, code: "HQ_ADMIN_ONLY" }, { status: 403 });
      }

      const taxCategory = await prisma.$transaction(async (tx) => {
        const existing = await tx.taxCategory.findUnique({ where: { id: body.id } });
        if (!existing) throw new ApiHttpError(404, "Không tìm thấy nhóm thuế");

        const updated = await tx.taxCategory.update({
          where: { id: existing.id },
          data: { name: body.name },
          include: { _count: { select: { products: true } } },
        });

        await tx.auditLog.create({
          data: {
            branchId: auth.branchId,
            userId: auth.userId,
            action: "tax_category.update",
            entity: "TaxCategory",
            entityId: updated.id,
            oldValue: toAuditJson({ name: existing.name }),
            newValue: toAuditJson({ name: updated.name }),
            ipAddress,
          },
        });

        return { id: updated.id, name: updated.name, productsCount: updated._count.products };
      });

      return Response.json({ taxCategory });
    }

    if (body.entity === "tax_rule") {
      if (auth.role !== Role.ADMIN) {
        return Response.json({ error: TAX_ADMIN_ONLY_ERROR, code: "HQ_ADMIN_ONLY" }, { status: 403 });
      }

      const normalizedRate = Number(body.rate.toFixed(4));
      const taxRule = await prisma.$transaction(async (tx) => {
        const existing = body.id
          ? await tx.taxRule.findUnique({ where: { id: body.id } })
          : body.regionId && body.taxCategoryId
            ? await tx.taxRule.findUnique({
                where: {
                  regionId_taxCategoryId: {
                    regionId: body.regionId,
                    taxCategoryId: body.taxCategoryId,
                  },
                },
              })
            : null;

        if (!existing && !(body.regionId && body.taxCategoryId)) {
          throw new ApiHttpError(404, "Không tìm thấy quy tắc thuế (TaxRule)");
        }

        const updated = existing
          ? await tx.taxRule.update({
              where: { id: existing.id },
              data: { rate: normalizedRate },
              include: {
                region: { select: { id: true, name: true } },
                taxCategory: { select: { id: true, name: true } },
              },
            })
          : await tx.taxRule.create({
              data: {
                regionId: body.regionId!,
                taxCategoryId: body.taxCategoryId!,
                rate: normalizedRate,
              },
              include: {
                region: { select: { id: true, name: true } },
                taxCategory: { select: { id: true, name: true } },
              },
            });

        const serialized = {
          id: updated.id,
          regionId: updated.regionId,
          taxCategoryId: updated.taxCategoryId,
          rate: toNumber(updated.rate, 0),
          region: updated.region,
          taxCategory: updated.taxCategory,
        };

        await tx.auditLog.create({
          data: {
            branchId: auth.branchId,
            userId: auth.userId,
            action: "tax_rule.update",
            entity: "TaxRule",
            entityId: updated.id,
            oldValue: existing ? toAuditJson({ rate: toNumber(existing.rate, 0) }) : toAuditJson(null),
            newValue: toAuditJson(serialized),
            ipAddress,
          },
        });

        return serialized;
      });

      return Response.json({ taxRule });
    }

    if (body.entity === "price_book") {
      const priceBook = await prisma.$transaction(async (tx) => {
        const existing = await tx.priceBook.findUnique({
          where: { id: body.id },
          include: { branch: { select: { id: true, name: true } } },
        });
        if (!existing) throw new ApiHttpError(404, "Không tìm thấy bảng giá");

        assertPriceBookWritePermission(auth, existing.branchId);

        const updated = await tx.priceBook.update({
          where: { id: existing.id },
          data: {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
          },
          include: {
            branch: { select: { id: true, name: true } },
            _count: { select: { entries: true } },
          },
        });

        await tx.auditLog.create({
          data: {
            branchId: updated.branchId,
            userId: auth.userId,
            action: "price_book.update",
            entity: "PriceBook",
            entityId: updated.id,
            oldValue: toAuditJson({ name: existing.name, isActive: existing.isActive }),
            newValue: toAuditJson({ name: updated.name, isActive: updated.isActive }),
            ipAddress,
          },
        });

        return {
          id: updated.id,
          name: updated.name,
          branchId: updated.branchId,
          branch: updated.branch,
          isActive: updated.isActive,
          entriesCount: updated._count.entries,
        };
      });

      return Response.json({ priceBook });
    }

    // entity === "price_book_entry"
    const normalizedPrice = Number(body.price.toFixed(2));
    const entry = await prisma.$transaction(async (tx) => {
      let existing = body.id
        ? await tx.priceBookEntry.findUnique({
            where: { id: body.id },
            include: { priceBook: { select: { id: true, name: true, branchId: true } } },
          })
        : null;

      if (!existing && body.priceBookId && body.variantId) {
        existing = await tx.priceBookEntry.findUnique({
          where: {
            priceBookId_variantId: {
              priceBookId: body.priceBookId,
              variantId: body.variantId,
            },
          },
          include: { priceBook: { select: { id: true, name: true, branchId: true } } },
        });
      }

      if (existing) {
        assertPriceBookWritePermission(auth, existing.priceBook.branchId);
        const updated = await tx.priceBookEntry.update({
          where: { id: existing.id },
          data: { price: normalizedPrice },
          include: {
            variant: {
              select: {
                id: true,
                sku: true,
                name: true,
                isActive: true,
                product: { select: { id: true, name: true } },
              },
            },
          },
        });

        const serialized = {
          id: updated.id,
          priceBookId: updated.priceBookId,
          variantId: updated.variantId,
          price: toNumber(updated.price, 0),
          variant: updated.variant,
        };

        await tx.auditLog.create({
          data: {
            branchId: existing.priceBook.branchId,
            userId: auth.userId,
            action: "price_book_entry.update",
            entity: "PriceBookEntry",
            entityId: updated.id,
            oldValue: toAuditJson({ price: toNumber(existing.price, 0) }),
            newValue: toAuditJson({
              priceBookId: existing.priceBookId,
              variantId: updated.variantId,
              sku: updated.variant.sku,
              price: serialized.price,
            }),
            ipAddress,
          },
        });

        return serialized;
      }

      if (!body.priceBookId || !body.variantId) {
        throw new ApiHttpError(400, "Thiếu priceBookId và variantId để cập nhật giá bán");
      }

      const [priceBook, variant] = await Promise.all([
        tx.priceBook.findUnique({
          where: { id: body.priceBookId },
          select: { id: true, name: true, branchId: true },
        }),
        tx.productVariant.findUnique({
          where: { id: body.variantId },
          select: {
            id: true,
            sku: true,
            name: true,
            isActive: true,
            product: { select: { id: true, name: true } },
          },
        }),
      ]);
      if (!priceBook) throw new ApiHttpError(404, "Không tìm thấy bảng giá");
      if (!variant) throw new ApiHttpError(404, "Không tìm thấy biến thể sản phẩm");

      assertPriceBookWritePermission(auth, priceBook.branchId);

      const created = await tx.priceBookEntry.create({
        data: {
          priceBookId: priceBook.id,
          variantId: variant.id,
          price: normalizedPrice,
        },
      });

      const serialized = {
        id: created.id,
        priceBookId: created.priceBookId,
        variantId: created.variantId,
        price: toNumber(created.price, 0),
        variant,
      };

      await tx.auditLog.create({
        data: {
          branchId: priceBook.branchId,
          userId: auth.userId,
          action: "price_book_entry.create",
          entity: "PriceBookEntry",
          entityId: created.id,
          newValue: toAuditJson({
            priceBookId: priceBook.id,
            priceBookName: priceBook.name,
            variantId: variant.id,
            sku: variant.sku,
            price: serialized.price,
          }),
          ipAddress,
        },
      });

      return serialized;
    });

    return Response.json({ entry });
  } catch (error) {
    return handleAdminApiError(error, "admin.pricing-config.PATCH");
  }
}

export async function DELETE(request: Request) {
  const guard = await requirePermission("menu.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseDeleteJsonOrQuery(request, DeletePricingConfigSchema, (url) => {
    const entity = url.searchParams.get("entity");
    if (!entity) return undefined;
    const id = url.searchParams.get("id") ?? undefined;
    const priceBookId = url.searchParams.get("priceBookId") ?? undefined;
    const variantId = url.searchParams.get("variantId") ?? undefined;
    return { entity, id, priceBookId, variantId };
  });
  if (!parsed.ok) return parsed.response;

  const ipAddress = getClientIp(request);
  const { entity, id, priceBookId, variantId } = parsed.data;

  try {
    await prisma.$transaction(async (tx) => {
      if (entity === "tax_category") {
        if (auth.role !== Role.ADMIN) {
          throw new ApiHttpError(403, TAX_ADMIN_ONLY_ERROR, "HQ_ADMIN_ONLY");
        }
        if (!id) throw new ApiHttpError(400, "Thiếu mã nhóm thuế (id)");

        const existing = await tx.taxCategory.findUnique({
          where: { id },
          include: { _count: { select: { products: true } } },
        });
        if (!existing) throw new ApiHttpError(404, "Không tìm thấy nhóm thuế");
        if (existing._count.products > 0) {
          throw new ApiHttpError(
            409,
            `Nhóm thuế "${existing.name}" đang gắn với ${existing._count.products} sản phẩm, không thể xóa.`,
          );
        }

        await tx.taxRule.deleteMany({ where: { taxCategoryId: existing.id } });
        await tx.taxCategory.delete({ where: { id: existing.id } });

        await tx.auditLog.create({
          data: {
            branchId: auth.branchId,
            userId: auth.userId,
            action: "tax_category.delete",
            entity: "TaxCategory",
            entityId: existing.id,
            oldValue: toAuditJson({ id: existing.id, name: existing.name }),
            ipAddress,
          },
        });
        return;
      }

      if (entity === "tax_rule") {
        if (auth.role !== Role.ADMIN) {
          throw new ApiHttpError(403, TAX_ADMIN_ONLY_ERROR, "HQ_ADMIN_ONLY");
        }
        if (!id) throw new ApiHttpError(400, "Thiếu mã quy tắc thuế (id)");

        const existing = await tx.taxRule.findUnique({ where: { id } });
        if (!existing) throw new ApiHttpError(404, "Không tìm thấy quy tắc thuế");

        await tx.taxRule.delete({ where: { id } });

        await tx.auditLog.create({
          data: {
            branchId: auth.branchId,
            userId: auth.userId,
            action: "tax_rule.delete",
            entity: "TaxRule",
            entityId: existing.id,
            oldValue: toAuditJson({
              regionId: existing.regionId,
              taxCategoryId: existing.taxCategoryId,
              rate: toNumber(existing.rate, 0),
            }),
            ipAddress,
          },
        });
        return;
      }

      if (entity === "price_book") {
        if (!id) throw new ApiHttpError(400, "Thiếu mã bảng giá (id)");
        const existing = await tx.priceBook.findUnique({
          where: { id },
          include: { _count: { select: { entries: true } } },
        });
        if (!existing) throw new ApiHttpError(404, "Không tìm thấy bảng giá");

        assertPriceBookWritePermission(auth, existing.branchId);

        await tx.priceBookEntry.deleteMany({ where: { priceBookId: existing.id } });
        await tx.priceBook.delete({ where: { id: existing.id } });

        await tx.auditLog.create({
          data: {
            branchId: existing.branchId,
            userId: auth.userId,
            action: "price_book.delete",
            entity: "PriceBook",
            entityId: existing.id,
            oldValue: toAuditJson({
              name: existing.name,
              branchId: existing.branchId,
              entriesCount: existing._count.entries,
            }),
            ipAddress,
          },
        });
        return;
      }

      // entity === "price_book_entry"
      const existing = id
        ? await tx.priceBookEntry.findUnique({
            where: { id },
            include: { priceBook: { select: { id: true, branchId: true } } },
          })
        : priceBookId && variantId
          ? await tx.priceBookEntry.findUnique({
              where: { priceBookId_variantId: { priceBookId, variantId } },
              include: { priceBook: { select: { id: true, branchId: true } } },
            })
          : null;

      if (!existing) throw new ApiHttpError(404, "Không tìm thấy dòng giá trong bảng giá");
      assertPriceBookWritePermission(auth, existing.priceBook.branchId);

      await tx.priceBookEntry.delete({ where: { id: existing.id } });

      await tx.auditLog.create({
        data: {
          branchId: existing.priceBook.branchId,
          userId: auth.userId,
          action: "price_book_entry.delete",
          entity: "PriceBookEntry",
          entityId: existing.id,
          oldValue: toAuditJson({
            priceBookId: existing.priceBookId,
            variantId: existing.variantId,
            price: toNumber(existing.price, 0),
          }),
          ipAddress,
        },
      });
    });

    return Response.json({ ok: true, entity, id: id ?? null });
  } catch (error) {
    return handleAdminApiError(error, "admin.pricing-config.DELETE");
  }
}
