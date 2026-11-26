import crypto from "node:crypto";
import { KitchenStation, Role, type Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { resolvePricesMap } from "@/lib/enterprise/pricing";
import { toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  parsePagination,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const HQ_ADMIN_ONLY_ERROR =
  "Chỉ Quản trị HQ (ADMIN) mới được thay đổi danh mục sản phẩm toàn hệ thống; Quản lý chi nhánh có thể dùng Báo hết món (86) hoặc Bảng giá chi nhánh.";

function requireHqAdmin(role: Role): Response | null {
  if (role !== Role.ADMIN) {
    return Response.json(
      { error: HQ_ADMIN_ONLY_ERROR, code: "HQ_ADMIN_ONLY" },
      { status: 403 },
    );
  }
  return null;
}

const VariantInputSchema = z.object({
  id: z.string().trim().min(1).optional(),
  sku: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().max(80).nullable().optional(),
  price: z.number().finite().min(0, "Giá bán không được âm").optional(),
  isActive: z.boolean().optional(),
  isAvailable: z.boolean().optional(),
});

const CreateProductSchema = z.object({
  name: z.string().trim().min(2, "Tên sản phẩm tối thiểu 2 ký tự").max(120),
  description: z.string().trim().max(500).nullable().optional(),
  categoryId: z.string().trim().min(1).optional(),
  categoryName: z.string().trim().min(1).max(80).optional(),
  taxCategoryId: z.string().trim().min(1).optional(),
  station: z.nativeEnum(KitchenStation).optional(),
  kitchenStation: z.nativeEnum(KitchenStation).optional(),
  sku: z.string().trim().min(1).max(64).optional(),
  variantName: z.string().trim().max(80).nullable().optional(),
  price: z.number().finite().min(0, "Giá bán không được âm").optional(),
  isActive: z.boolean().optional(),
  isAvailable: z.boolean().optional(),
  branchId: z.string().uuid().nullable().optional(),
  variants: z.array(VariantInputSchema).max(50).optional(),
});

const PatchAddVariantSchema = z.object({
  action: z.literal("add_variant"),
  productId: z.string().trim().min(1, "Thiếu mã sản phẩm (productId)"),
  sku: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().max(80).nullable().optional(),
  variantName: z.string().trim().max(80).nullable().optional(),
  price: z.number().finite().min(0, "Giá bán không được âm").optional(),
  isActive: z.boolean().optional(),
  isAvailable: z.boolean().optional(),
  branchId: z.string().uuid().nullable().optional(),
});

const PatchUpdateVariantSchema = z.object({
  action: z.literal("update_variant"),
  variantId: z.string().trim().min(1).optional(),
  id: z.string().trim().min(1).optional(),
  sku: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().max(80).nullable().optional(),
  variantName: z.string().trim().max(80).nullable().optional(),
  price: z.number().finite().min(0, "Giá bán không được âm").optional(),
  isActive: z.boolean().optional(),
  isAvailable: z.boolean().optional(),
  branchId: z.string().uuid().nullable().optional(),
});

const PatchDeleteVariantSchema = z.object({
  action: z.literal("delete_variant"),
  variantId: z.string().trim().min(1).optional(),
  id: z.string().trim().min(1).optional(),
});

const PatchCloneSchema = z.object({
  action: z.literal("clone"),
  ids: z.array(z.string().trim().min(1)).optional(),
  id: z.string().trim().min(1).optional(),
});

const PatchBulkStatusSchema = z.object({
  action: z.enum(["status", "toggle_status"]).optional(),
  ids: z.array(z.string().trim().min(1)).min(1),
  isActive: z.boolean(),
});

const PatchSingleSchema = z.object({
  action: z.literal("update").optional(),
  id: z.string().trim().min(1),
  name: z.string().trim().min(1).max(160).optional(),
  productName: z.string().trim().min(2).max(120).optional(),
  variantName: z.string().trim().max(80).nullable().optional(),
  sku: z.string().trim().min(1).max(64).optional(),
  price: z.number().finite().min(0, "Giá bán không được âm").optional(),
  isActive: z.boolean().optional(),
  isAvailable: z.boolean().optional(),
  categoryId: z.string().trim().min(1).optional(),
  categoryName: z.string().trim().min(1).max(80).optional(),
  taxCategoryId: z.string().trim().min(1).optional(),
  station: z.nativeEnum(KitchenStation).optional(),
  kitchenStation: z.nativeEnum(KitchenStation).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
  variants: z.array(VariantInputSchema).max(50).optional(),
});

const PatchProductSchema = z.union([
  PatchAddVariantSchema,
  PatchUpdateVariantSchema,
  PatchDeleteVariantSchema,
  PatchCloneSchema,
  PatchBulkStatusSchema,
  PatchSingleSchema,
]);

const DeleteProductSchema = z.union([
  z.object({ ids: z.array(z.string().trim().min(1)).min(1) }),
  z.object({ id: z.string().trim().min(1) }),
]);

function generateSku(name: string, suffix?: string | null): string {
  const baseSource = suffix ? `${name}-${suffix}` : name;
  const slug = baseSource
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "")
    .toUpperCase()
    .slice(0, 10);
  const rand = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `SKU-${slug || "ITEM"}-${rand}`;
}

async function getOrCreateActivePriceBook(
  tx: Prisma.TransactionClient,
  branchId: string | null,
) {
  if (branchId) {
    const branchExists = await tx.branch.findUnique({
      where: { id: branchId },
      select: { id: true, name: true },
    });
    if (!branchExists) {
      throw new ApiHttpError(404, "Không tìm thấy chi nhánh");
    }
    const existingBranchBook = await tx.priceBook.findFirst({
      where: { branchId, isActive: true },
      orderBy: { id: "asc" },
    });
    if (existingBranchBook) return existingBranchBook;

    return tx.priceBook.create({
      data: {
        name: `Bảng giá ${branchExists.name}`,
        branchId,
        isActive: true,
      },
    });
  }

  const existing = await tx.priceBook.findFirst({
    where: { branchId: null, isActive: true },
    orderBy: { id: "asc" },
  });
  if (existing) return existing;

  return tx.priceBook.create({
    data: {
      name: "Standard Price Book",
      branchId: null,
      isActive: true,
    },
  });
}

async function resolveCategoryId(
  tx: Prisma.TransactionClient,
  categoryId?: string,
  categoryName?: string,
): Promise<string> {
  if (categoryId) {
    const found = await tx.category.findUnique({ where: { id: categoryId }, select: { id: true } });
    if (!found) throw new ApiHttpError(404, "Không tìm thấy nhóm hàng");
    return found.id;
  }
  if (categoryName) {
    const upserted = await tx.category.upsert({
      where: { name: categoryName },
      update: {},
      create: { name: categoryName },
      select: { id: true },
    });
    return upserted.id;
  }
  const first = await tx.category.findFirst({ orderBy: { name: "asc" }, select: { id: true } });
  if (first) return first.id;
  const fallback = await tx.category.create({ data: { name: "Khác" }, select: { id: true } });
  return fallback.id;
}

async function resolveTaxCategoryId(
  tx: Prisma.TransactionClient,
  taxCategoryId?: string,
): Promise<string> {
  if (taxCategoryId) {
    const found = await tx.taxCategory.findUnique({
      where: { id: taxCategoryId },
      select: { id: true },
    });
    if (!found) throw new ApiHttpError(404, "Không tìm thấy nhóm thuế");
    return found.id;
  }
  const first = await tx.taxCategory.findFirst({ orderBy: { name: "asc" }, select: { id: true } });
  if (!first) {
    throw new ApiHttpError(400, "Chưa có nhóm thuế (TaxCategory) nào trong hệ thống");
  }
  return first.id;
}

async function resolveUniqueCopyName(tx: Prisma.TransactionClient, baseName: string): Promise<string> {
  const cleanBase = baseName.replace(/\s*\(Bản sao(?:\s+\d+)?\)$/i, "").trim();
  for (let i = 1; i <= 50; i++) {
    const candidate = i === 1 ? `${cleanBase} (Bản sao)` : `${cleanBase} (Bản sao ${i})`;
    const exists = await tx.product.findUnique({ where: { name: candidate }, select: { id: true } });
    if (!exists) return candidate;
  }
  return `${cleanBase} (Bản sao ${crypto.randomBytes(2).toString("hex").toUpperCase()})`;
}

async function resolveUniqueCopySku(tx: Prisma.TransactionClient, baseSku: string): Promise<string> {
  for (let i = 1; i <= 50; i++) {
    const candidate = `${baseSku}-C${i}`;
    const exists = await tx.productVariant.findUnique({
      where: { sku: candidate },
      select: { id: true },
    });
    if (!exists) return candidate;
  }
  return `${baseSku}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
}

async function syncParentProductsActiveState(
  tx: Prisma.TransactionClient,
  productIds: string[],
) {
  const uniqueProductIds = [...new Set(productIds)];
  for (const productId of uniqueProductIds) {
    const activeVariantCount = await tx.productVariant.count({
      where: { productId, isActive: true },
    });
    await tx.product.update({
      where: { id: productId },
      data: { isActive: activeVariantCount > 0 },
    });
  }
}

export async function GET(request: Request) {
  const guard = await requirePermission("menu.read", { channel: "ADMIN" });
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

    const priceBranchId = auth.branchId ?? requestedBranchId ?? null;
    const { page, pageSize, skip, take } = parsePagination(request, 50, 200);

    const search = url.searchParams.get("search")?.trim() ?? "";
    const categoryId = url.searchParams.get("categoryId")?.trim() ?? "";
    const status = url.searchParams.get("status")?.trim().toLowerCase() ?? "";

    const where: Prisma.ProductWhereInput = {
      ...(categoryId ? { categoryId } : {}),
      ...(status === "active"
        ? { isActive: true }
        : status === "inactive"
          ? { isActive: false }
          : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: "insensitive" } },
              { description: { contains: search, mode: "insensitive" } },
              { category: { name: { contains: search, mode: "insensitive" } } },
              { variants: { some: { sku: { contains: search, mode: "insensitive" } } } },
              { variants: { some: { name: { contains: search, mode: "insensitive" } } } },
            ],
          }
        : {}),
    };

    const [products, total, categories, taxCategories] = await Promise.all([
      prisma.product.findMany({
        where,
        include: {
          category: { select: { id: true, name: true } },
          taxCategory: { select: { id: true, name: true } },
          variants: {
            orderBy: { sku: "asc" },
            include: {
              bomItems: {
                include: {
                  material: { select: { id: true, name: true, unit: true } },
                  childVariant: {
                    select: {
                      id: true,
                      sku: true,
                      name: true,
                      product: { select: { id: true, name: true } },
                    },
                  },
                },
                orderBy: { id: "asc" },
              },
            },
          },
          modifierGroups: {
            orderBy: { name: "asc" },
            include: {
              options: {
                orderBy: { name: "asc" },
                include: {
                  material: { select: { id: true, name: true, unit: true } },
                },
              },
            },
          },
        },
        orderBy: { name: "asc" },
        skip,
        take,
      }),
      prisma.product.count({ where }),
      prisma.category.findMany({
        orderBy: { name: "asc" },
        select: { id: true, name: true },
        take: 200,
      }),
      prisma.taxCategory.findMany({
        orderBy: { name: "asc" },
        select: { id: true, name: true },
        take: 200,
      }),
    ]);

    const variantIds = products.flatMap((p) => p.variants.map((v) => v.id));
    const priceMap = await resolvePricesMap(priceBranchId, variantIds);

    return Response.json({
      products: products.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        categoryId: p.categoryId,
        category: p.category,
        taxCategoryId: p.taxCategoryId,
        taxCategory: p.taxCategory,
        kitchenStation: p.kitchenStation,
        isActive: p.isActive,
        variants: p.variants.map((v) => ({
          id: v.id,
          productId: v.productId,
          sku: v.sku,
          name: v.name,
          isActive: p.isActive && v.isActive,
          variantIsActive: v.isActive,
          isAvailable: v.isAvailable,
          price: priceMap.get(v.id) ?? 0,
          bomItems: v.bomItems.map((b) => ({
            id: b.id,
            variantId: b.variantId,
            materialId: b.materialId,
            childVariantId: b.childVariantId,
            quantity: toNumber(b.quantity, 0),
            material: b.material,
            childVariant: b.childVariant,
          })),
        })),
        modifierGroups: p.modifierGroups.map((g) => ({
          id: g.id,
          productId: g.productId,
          name: g.name,
          minSelect: g.minSelect,
          maxSelect: g.maxSelect,
          options: g.options.map((o) => ({
            id: o.id,
            modifierGroupId: o.modifierGroupId,
            name: o.name,
            extraPrice: toNumber(o.extraPrice, 0),
            isDefault: o.isDefault,
            isAvailable: o.isAvailable,
            materialId: o.materialId,
            materialAmount: o.materialAmount !== null ? toNumber(o.materialAmount, 0) : null,
            material: o.material,
          })),
        })),
      })),
      categories,
      taxCategories,
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.products.GET");
  }
}

