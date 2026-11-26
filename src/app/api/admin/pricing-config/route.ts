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

