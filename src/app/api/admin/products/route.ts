import crypto from "node:crypto";
import { KitchenStation, ProductType, Role, type Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { resolvePricesMap } from "@/lib/enterprise/pricing";
import { toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import { normalizeSafeMenuImageUrl } from "@/lib/uploads/menu-image";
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
  imageUrl: z.string().trim().max(300).nullable().optional(),
  unit: z.string().trim().min(1, "Đơn vị tính không được trống").max(30).optional(),
  allowDecimalQty: z.boolean().optional(),
  isOpenPrice: z.boolean().optional(),
  productType: z.nativeEnum(ProductType).optional(),
  billingUnitMinutes: z.number().int().min(1, "Block tính giờ phải >= 1 phút").max(1440).nullable().optional(),
  hourlyRate: z.number().finite().min(0, "Đơn giá giờ không được âm").nullable().optional(),
  minChargeMinutes: z.number().int().min(0, "Thời gian tối thiểu không được âm").max(1440).nullable().optional(),
  roundingMinutes: z.number().int().min(1, "Bước làm tròn phải >= 1 phút").max(1440).nullable().optional(),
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
  imageUrl: z.string().trim().max(300).nullable().optional(),
  unit: z.string().trim().min(1, "Đơn vị tính không được trống").max(30).optional(),
  allowDecimalQty: z.boolean().optional(),
  isOpenPrice: z.boolean().optional(),
  productType: z.nativeEnum(ProductType).optional(),
  billingUnitMinutes: z.number().int().min(1, "Block tính giờ phải >= 1 phút").max(1440).nullable().optional(),
  hourlyRate: z.number().finite().min(0, "Đơn giá giờ không được âm").nullable().optional(),
  minChargeMinutes: z.number().int().min(0, "Thời gian tối thiểu không được âm").max(1440).nullable().optional(),
  roundingMinutes: z.number().int().min(1, "Bước làm tròn phải >= 1 phút").max(1440).nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
  variants: z.array(VariantInputSchema).max(50).optional(),
});

const PatchCreateCategorySchema = z.object({
  action: z.literal("create_category"),
  name: z.string().trim().min(1, "Tên nhóm hàng không được trống").max(80),
});

const PatchProductSchema = z.union([
  PatchCreateCategorySchema,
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

function buildTimedServicePatchFields(
  single: z.infer<typeof PatchSingleSchema>,
  existing: {
    productType: ProductType;
    billingUnitMinutes: number | null;
    hourlyRate: number | null;
    minChargeMinutes: number | null;
    roundingMinutes: number | null;
  },
): Prisma.ProductUncheckedUpdateInput {
  const nextType = single.productType ?? existing.productType;
  if (single.productType === undefined && single.billingUnitMinutes === undefined && single.hourlyRate === undefined && single.minChargeMinutes === undefined && single.roundingMinutes === undefined) {
    return {};
  }
  if (nextType !== ProductType.TIMED_SERVICE) {
    return {
      ...(single.productType !== undefined ? { productType: single.productType } : {}),
      ...(single.billingUnitMinutes !== undefined ? { billingUnitMinutes: single.billingUnitMinutes } : single.productType !== undefined ? { billingUnitMinutes: null } : {}),
      ...(single.hourlyRate !== undefined ? { hourlyRate: single.hourlyRate !== null ? Math.round(single.hourlyRate) : null } : single.productType !== undefined ? { hourlyRate: null } : {}),
      ...(single.minChargeMinutes !== undefined ? { minChargeMinutes: single.minChargeMinutes } : single.productType !== undefined ? { minChargeMinutes: null } : {}),
      ...(single.roundingMinutes !== undefined ? { roundingMinutes: single.roundingMinutes } : single.productType !== undefined ? { roundingMinutes: null } : {}),
    };
  }
  const billingUnit = single.billingUnitMinutes !== undefined ? single.billingUnitMinutes : (existing.billingUnitMinutes ?? 15);
  return {
    ...(single.productType !== undefined ? { productType: single.productType } : {}),
    billingUnitMinutes: billingUnit ?? 15,
    hourlyRate:
      single.hourlyRate !== undefined
        ? single.hourlyRate !== null
          ? Math.round(single.hourlyRate)
          : 0
        : (existing.hourlyRate ?? Math.round(single.price ?? 0)),
    minChargeMinutes:
      single.minChargeMinutes !== undefined ? (single.minChargeMinutes ?? 0) : (existing.minChargeMinutes ?? 0),
    roundingMinutes:
      single.roundingMinutes !== undefined ? (single.roundingMinutes ?? billingUnit ?? 15) : (existing.roundingMinutes ?? billingUnit ?? 15),
  };
}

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
        imageUrl: p.imageUrl ?? null,
        unit: p.unit ?? "Phần",
        allowDecimalQty: Boolean(p.allowDecimalQty),
        isOpenPrice: Boolean(p.isOpenPrice),
        productType: p.productType,
        billingUnitMinutes: p.billingUnitMinutes ?? null,
        hourlyRate: p.hourlyRate ?? null,
        minChargeMinutes: p.minChargeMinutes ?? null,
        roundingMinutes: p.roundingMinutes ?? null,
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

export async function POST(request: Request) {
  const guard = await requirePermission("menu.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const hqError = requireHqAdmin(auth.role);
  if (hqError) return hqError;

  const parsed = await parseJsonBody(request, CreateProductSchema);
  if (!parsed.ok) return parsed.response;

  const ipAddress = getClientIp(request);
  const data = parsed.data;
  const kitchenStation = data.station ?? data.kitchenStation ?? KitchenStation.HOT;
  const initialPrice = data.price ?? 0;
  const initialActive = data.isActive ?? true;
  const initialAvailable = data.isAvailable ?? true;
  const targetPriceBookBranchId = data.branchId ?? auth.branchId ?? null;

  const variantSpecs =
    data.variants && data.variants.length > 0
      ? data.variants.map((v) => ({
          sku: v.sku?.trim() || generateSku(data.name, v.name),
          name: v.name !== undefined ? (v.name && v.name.length > 0 ? v.name : null) : null,
          price: v.price ?? initialPrice,
          isActive: v.isActive ?? initialActive,
          isAvailable: v.isAvailable ?? initialAvailable,
        }))
      : [
          {
            sku: data.sku ?? generateSku(data.name),
            name:
              data.variantName === undefined
                ? "Standard"
                : data.variantName && data.variantName.length > 0
                  ? data.variantName
                  : null,
            price: initialPrice,
            isActive: initialActive,
            isAvailable: initialAvailable,
          },
        ];

  const seenSkus = new Set<string>();
  for (const spec of variantSpecs) {
    const normalizedSku = spec.sku.toUpperCase();
    if (seenSkus.has(normalizedSku)) {
      return Response.json(
        { error: `Mã SKU bị trùng trong danh sách biến thể: ${spec.sku}` },
        { status: 400 },
      );
    }
    seenSkus.add(normalizedSku);
  }

  const safeCreateImageUrl = normalizeSafeMenuImageUrl(data.imageUrl);
  if (safeCreateImageUrl === "INVALID") {
    return Response.json(
      { error: "Đường dẫn ảnh không hợp lệ. Vui lòng tải ảnh qua chức năng Upload." },
      { status: 400 },
    );
  }

  try {
    const created = await prisma.$transaction(async (tx) => {
      const categoryId = await resolveCategoryId(tx, data.categoryId, data.categoryName);
      const taxCategoryId = await resolveTaxCategoryId(tx, data.taxCategoryId);

      const productType = data.productType ?? ProductType.STANDARD;
      const isTimed = productType === ProductType.TIMED_SERVICE;
      const effectiveBillingUnit = isTimed ? (data.billingUnitMinutes ?? 15) : null;
      const effectiveHourlyRate = isTimed
        ? Math.round(data.hourlyRate ?? variantSpecs[0]?.price ?? initialPrice ?? 0)
        : null;
      const effectiveMinCharge = isTimed ? (data.minChargeMinutes ?? 0) : null;
      const effectiveRounding = isTimed ? (data.roundingMinutes ?? effectiveBillingUnit ?? 15) : null;

      const product = await tx.product.create({
        data: {
          name: data.name,
          description: data.description ?? null,
          imageUrl: safeCreateImageUrl,
          unit: data.unit ?? (isTimed ? "Giờ" : "Phần"),
          allowDecimalQty: data.allowDecimalQty ?? false,
          isOpenPrice: data.isOpenPrice ?? false,
          productType,
          billingUnitMinutes: effectiveBillingUnit,
          hourlyRate: effectiveHourlyRate,
          minChargeMinutes: effectiveMinCharge,
          roundingMinutes: effectiveRounding,
          categoryId,
          taxCategoryId,
          kitchenStation,
          isActive: initialActive,
        },
        include: {
          category: { select: { id: true, name: true } },
          taxCategory: { select: { id: true, name: true } },
        },
      });

      const priceBook = await getOrCreateActivePriceBook(tx, targetPriceBookBranchId);
      const createdVariants = [];

      for (const spec of variantSpecs) {
        const variant = await tx.productVariant.create({
          data: {
            productId: product.id,
            sku: spec.sku,
            name: spec.name,
            isActive: spec.isActive,
            isAvailable: spec.isAvailable,
          },
        });

        const priceEntry = await tx.priceBookEntry.upsert({
          where: { priceBookId_variantId: { priceBookId: priceBook.id, variantId: variant.id } },
          update: { price: spec.price },
          create: { priceBookId: priceBook.id, variantId: variant.id, price: spec.price },
        });

        createdVariants.push({
          id: variant.id,
          productId: variant.productId,
          sku: variant.sku,
          name: variant.name,
          isActive: variant.isActive,
          isAvailable: variant.isAvailable,
          price: toNumber(priceEntry.price, 0),
          bomItems: [],
        });
      }

      await tx.auditLog.create({
        data: {
          branchId: targetPriceBookBranchId,
          userId: auth.userId,
          action: "product.create",
          entity: "Product",
          entityId: product.id,
          newValue: toAuditJson({
            productId: product.id,
            name: product.name,
            unit: product.unit,
            allowDecimalQty: product.allowDecimalQty,
            isOpenPrice: product.isOpenPrice,
            productType: product.productType,
            billingUnitMinutes: product.billingUnitMinutes,
            hourlyRate: product.hourlyRate,
            minChargeMinutes: product.minChargeMinutes,
            roundingMinutes: product.roundingMinutes,
            isActive: product.isActive,
            variants: createdVariants.map((v) => ({
              id: v.id,
              sku: v.sku,
              name: v.name,
              price: v.price,
              isActive: v.isActive,
              isAvailable: v.isAvailable,
            })),
          }),
          ipAddress,
        },
      });

      return {
        id: product.id,
        name: product.name,
        description: product.description,
        imageUrl: product.imageUrl ?? null,
        unit: product.unit ?? "Phần",
        allowDecimalQty: Boolean(product.allowDecimalQty),
        isOpenPrice: Boolean(product.isOpenPrice),
        productType: product.productType,
        billingUnitMinutes: product.billingUnitMinutes ?? null,
        hourlyRate: product.hourlyRate ?? null,
        minChargeMinutes: product.minChargeMinutes ?? null,
        roundingMinutes: product.roundingMinutes ?? null,
        categoryId: product.categoryId,
        category: product.category,
        taxCategoryId: product.taxCategoryId,
        taxCategory: product.taxCategory,
        kitchenStation: product.kitchenStation,
        isActive: product.isActive,
        variants: createdVariants,
        modifierGroups: [],
      };
    });

    return Response.json({ product: created }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.products.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("menu.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const hqError = requireHqAdmin(auth.role);
  if (hqError) return hqError;

  const parsed = await parseJsonBody(request, PatchProductSchema);
  if (!parsed.ok) return parsed.response;

  const ipAddress = getClientIp(request);
  const body = parsed.data;

  try {
    // Mode 0: Create or upsert Category
    if ("action" in body && body.action === "create_category") {
      const category = await prisma.category.upsert({
        where: { name: body.name.trim() },
        update: {},
        create: { name: body.name.trim() },
        select: { id: true, name: true },
      });
      return Response.json({ ok: true, category });
    }

    // Mode 1: Add a new ProductVariant under an existing Product
    if ("action" in body && body.action === "add_variant") {
      const targetPriceBookBranchId = body.branchId ?? auth.branchId ?? null;
      const createdVariant = await prisma.$transaction(async (tx) => {
        const product = await tx.product.findUnique({
          where: { id: body.productId },
          select: { id: true, name: true, isActive: true },
        });
        if (!product) {
          throw new ApiHttpError(404, "Không tìm thấy sản phẩm");
        }

        const rawName = body.name !== undefined ? body.name : body.variantName;
        const normalizedName = rawName && rawName.trim().length > 0 ? rawName.trim() : null;
        const sku = body.sku?.trim() || generateSku(product.name, normalizedName);
        const isActive = body.isActive ?? true;
        const isAvailable = body.isAvailable ?? true;
        const price = body.price ?? 0;

        const variant = await tx.productVariant.create({
          data: {
            productId: product.id,
            sku,
            name: normalizedName,
            isActive,
            isAvailable,
          },
        });

        if (isActive && !product.isActive) {
          await tx.product.update({
            where: { id: product.id },
            data: { isActive: true },
          });
        }

        const priceBook = await getOrCreateActivePriceBook(tx, targetPriceBookBranchId);
        const priceEntry = await tx.priceBookEntry.upsert({
          where: { priceBookId_variantId: { priceBookId: priceBook.id, variantId: variant.id } },
          update: { price },
          create: { priceBookId: priceBook.id, variantId: variant.id, price },
        });
        const resolvedPrice = toNumber(priceEntry.price, 0);

        await tx.auditLog.create({
          data: {
            branchId: targetPriceBookBranchId,
            userId: auth.userId,
            action: "product.add_variant",
            entity: "ProductVariant",
            entityId: variant.id,
            newValue: toAuditJson({
              productId: product.id,
              productName: product.name,
              variantId: variant.id,
              sku: variant.sku,
              name: variant.name,
              price: resolvedPrice,
              isActive: variant.isActive,
              isAvailable: variant.isAvailable,
            }),
            ipAddress,
          },
        });

        return {
          id: variant.id,
          productId: variant.productId,
          sku: variant.sku,
          name: variant.name,
          isActive: variant.isActive,
          isAvailable: variant.isAvailable,
          price: resolvedPrice,
          bomItems: [],
        };
      });

      return Response.json({ ok: true, variant: createdVariant }, { status: 201 });
    }

    // Mode 2: Update a specific ProductVariant
    if ("action" in body && body.action === "update_variant") {
      const targetVariantId = body.variantId ?? body.id;
      if (!targetVariantId) {
        return Response.json({ error: "Thiếu mã biến thể (variantId)" }, { status: 400 });
      }
      const targetPriceBookBranchId = body.branchId ?? auth.branchId ?? null;

      const updatedVariant = await prisma.$transaction(async (tx) => {
        const existing = await tx.productVariant.findUnique({
          where: { id: targetVariantId },
          include: { product: { select: { id: true, name: true, isActive: true } } },
        });
        if (!existing) {
          throw new ApiHttpError(404, "Không tìm thấy biến thể sản phẩm");
        }

        const rawName = body.name !== undefined ? body.name : body.variantName;
        const normalizedName =
          rawName === undefined ? undefined : rawName && rawName.trim().length > 0 ? rawName.trim() : null;

        const nextVariant = await tx.productVariant.update({
          where: { id: existing.id },
          data: {
            ...(body.sku !== undefined ? { sku: body.sku } : {}),
            ...(normalizedName !== undefined ? { name: normalizedName } : {}),
            ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
            ...(body.isAvailable !== undefined ? { isAvailable: body.isAvailable } : {}),
          },
        });

        if (body.isActive === true && !existing.product.isActive) {
          await tx.product.update({
            where: { id: existing.productId },
            data: { isActive: true },
          });
        } else if (body.isActive === false) {
          await syncParentProductsActiveState(tx, [existing.productId]);
        }

        let resolvedPrice: number | undefined;
        if (body.price !== undefined) {
          const priceBook = await getOrCreateActivePriceBook(tx, targetPriceBookBranchId);
          const entry = await tx.priceBookEntry.upsert({
            where: {
              priceBookId_variantId: { priceBookId: priceBook.id, variantId: existing.id },
            },
            update: { price: body.price },
            create: { priceBookId: priceBook.id, variantId: existing.id, price: body.price },
          });
          resolvedPrice = toNumber(entry.price, 0);
        }

        await tx.auditLog.create({
          data: {
            branchId: targetPriceBookBranchId,
            userId: auth.userId,
            action: "product.update_variant",
            entity: "ProductVariant",
            entityId: existing.id,
            oldValue: toAuditJson({
              sku: existing.sku,
              name: existing.name,
              isActive: existing.isActive,
              isAvailable: existing.isAvailable,
            }),
            newValue: toAuditJson({
              sku: nextVariant.sku,
              name: nextVariant.name,
              isActive: nextVariant.isActive,
              isAvailable: nextVariant.isAvailable,
              ...(resolvedPrice !== undefined ? { price: resolvedPrice } : {}),
            }),
            ipAddress,
          },
        });

        return {
          id: nextVariant.id,
          productId: nextVariant.productId,
          sku: nextVariant.sku,
          name: nextVariant.name,
          isActive: nextVariant.isActive,
          isAvailable: nextVariant.isAvailable,
          ...(resolvedPrice !== undefined ? { price: resolvedPrice } : {}),
        };
      });

      return Response.json({ ok: true, variant: updatedVariant });
    }

    // Mode 3: Delete (or soft-deactivate) a specific ProductVariant
    if ("action" in body && body.action === "delete_variant") {
      const targetVariantId = body.variantId ?? body.id;
      if (!targetVariantId) {
        return Response.json({ error: "Thiếu mã biến thể (variantId)" }, { status: 400 });
      }

      const outcome = await prisma.$transaction(async (tx) => {
        const existing = await tx.productVariant.findUnique({
          where: { id: targetVariantId },
          select: { id: true, productId: true, sku: true, name: true, isActive: true },
        });
        if (!existing) {
          throw new ApiHttpError(404, "Không tìm thấy biến thể sản phẩm");
        }

        const siblingCount = await tx.productVariant.count({
          where: { productId: existing.productId },
        });
        if (siblingCount <= 1) {
          throw new ApiHttpError(
            400,
            "Sản phẩm phải có ít nhất 1 biến thể. Hãy xóa toàn bộ sản phẩm nếu muốn gỡ bỏ.",
          );
        }

        const [orderRef, bomChildRef] = await Promise.all([
          tx.orderItem.findFirst({ where: { variantId: existing.id }, select: { id: true } }),
          tx.bOM.findFirst({ where: { childVariantId: existing.id }, select: { id: true } }),
        ]);

        const isProtected = Boolean(orderRef || bomChildRef);
        if (isProtected) {
          await tx.productVariant.update({
            where: { id: existing.id },
            data: { isActive: false },
          });
        } else {
          await tx.priceBookEntry.deleteMany({ where: { variantId: existing.id } });
          await tx.bOM.deleteMany({ where: { variantId: existing.id } });
          await tx.productVariant.delete({ where: { id: existing.id } });
        }

        await syncParentProductsActiveState(tx, [existing.productId]);

        await tx.auditLog.create({
          data: {
            branchId: auth.branchId,
            userId: auth.userId,
            action: "product.delete_variant",
            entity: "ProductVariant",
            entityId: existing.id,
            oldValue: toAuditJson(existing),
            newValue: toAuditJson({
              deleted: !isProtected,
              deactivated: isProtected,
            }),
            ipAddress,
          },
        });

        return {
          variantId: existing.id,
          deleted: !isProtected,
          deactivated: isProtected,
          message: isProtected
            ? `Biến thể "${existing.sku}" đã có lịch sử đơn hàng/combo nên được tự động tạm dừng.`
            : `Đã xóa biến thể "${existing.sku}" khỏi sản phẩm.`,
        };
      });

      return Response.json({ ok: true, ...outcome });
    }

    // Mode 4: Clone product/variant(s)
    if ("action" in body && body.action === "clone") {
      const targetIds = body.ids?.length ? body.ids : body.id ? [body.id] : [];
      if (targetIds.length === 0) {
        return Response.json({ error: "Thiếu danh sách sản phẩm cần sao chép" }, { status: 400 });
      }

      const cloned = await prisma.$transaction(async (tx) => {
        const directVariants = await tx.productVariant.findMany({
          where: { id: { in: targetIds } },
          include: {
            product: {
              include: {
                category: { select: { id: true, name: true } },
                taxCategory: { select: { id: true, name: true } },
              },
            },
          },
        });

        const foundIds = new Set(directVariants.map((v) => v.id));
        const remainingIds = targetIds.filter((tid) => !foundIds.has(tid));

        const fallbackProducts =
          remainingIds.length > 0
            ? await tx.product.findMany({
                where: { id: { in: remainingIds } },
                include: {
                  category: { select: { id: true, name: true } },
                  taxCategory: { select: { id: true, name: true } },
                  variants: { orderBy: { sku: "asc" }, take: 1 },
                },
              })
            : [];

        const sourceVariants = [
          ...directVariants,
          ...fallbackProducts
            .filter((p) => p.variants.length > 0)
            .map((p) => ({
              ...p.variants[0]!,
              product: p,
            })),
        ];

        if (sourceVariants.length === 0) {
          throw new ApiHttpError(404, "Không tìm thấy hàng hóa cần sao chép");
        }

        const sourceVariantIds = sourceVariants.map((v) => v.id);
        const [branchEntries, globalEntries] = await Promise.all([
          auth.branchId
            ? tx.priceBookEntry.findMany({
                where: {
                  variantId: { in: sourceVariantIds },
                  priceBook: { branchId: auth.branchId, isActive: true },
                },
                orderBy: { priceBook: { id: "asc" } },
                select: { variantId: true, price: true },
              })
            : Promise.resolve([]),
          tx.priceBookEntry.findMany({
            where: {
              variantId: { in: sourceVariantIds },
              priceBook: { branchId: null, isActive: true },
            },
            orderBy: { priceBook: { id: "asc" } },
            select: { variantId: true, price: true },
          }),
        ]);

        const priceLookup = new Map<string, number>();
        for (const e of globalEntries) {
          if (!priceLookup.has(e.variantId)) priceLookup.set(e.variantId, toNumber(e.price, 0));
        }
        for (const e of branchEntries) {
          priceLookup.set(e.variantId, toNumber(e.price, 0));
        }

        const priceBook = await getOrCreateActivePriceBook(tx, auth.branchId);
        const results = [];

        for (const src of sourceVariants) {
          const copyName = await resolveUniqueCopyName(tx, src.product.name);
          const copySku = await resolveUniqueCopySku(tx, src.sku);
          const copyPrice = priceLookup.get(src.id) ?? 0;

          const newProduct = await tx.product.create({
            data: {
              name: copyName,
              description: src.product.description,
              imageUrl: src.product.imageUrl ?? null,
              unit: src.product.unit ?? "Phần",
              allowDecimalQty: Boolean(src.product.allowDecimalQty),
              isOpenPrice: Boolean(src.product.isOpenPrice),
              productType: src.product.productType,
              billingUnitMinutes: src.product.billingUnitMinutes ?? null,
              hourlyRate: src.product.hourlyRate ?? null,
              minChargeMinutes: src.product.minChargeMinutes ?? null,
              roundingMinutes: src.product.roundingMinutes ?? null,
              categoryId: src.product.categoryId,
              taxCategoryId: src.product.taxCategoryId,
              kitchenStation: src.product.kitchenStation,
              isActive: false,
            },
          });

          const newVariant = await tx.productVariant.create({
            data: {
              productId: newProduct.id,
              sku: copySku,
              name: src.name,
              isActive: false,
              isAvailable: true,
            },
          });

          await tx.priceBookEntry.upsert({
            where: { priceBookId_variantId: { priceBookId: priceBook.id, variantId: newVariant.id } },
            update: { price: copyPrice },
            create: { priceBookId: priceBook.id, variantId: newVariant.id, price: copyPrice },
          });

          results.push({
            id: newVariant.id,
            productId: newProduct.id,
            name: newProduct.name,
            variantName: newVariant.name,
            sku: newVariant.sku,
            price: copyPrice,
            isActive: false,
          });
        }

        await tx.auditLog.create({
          data: {
            branchId: auth.branchId,
            userId: auth.userId,
            action: "product.clone",
            entity: "Product",
            entityId: results[0]?.productId ?? null,
            newValue: toAuditJson({ clonedCount: results.length, items: results }),
            ipAddress,
          },
        });

        return results;
      });

      return Response.json({ ok: true, cloned, count: cloned.length }, { status: 201 });
    }

    // Mode 5: Bulk status update
    if ("ids" in body) {
      const bulkIds = body.ids;
      const bulkActive = body.isActive;
      const result = await prisma.$transaction(async (tx) => {
        const variantsById = await tx.productVariant.findMany({
          where: { id: { in: bulkIds } },
          select: { id: true, productId: true },
        });
        const variantsByProduct = await tx.productVariant.findMany({
          where: { productId: { in: bulkIds } },
          select: { id: true, productId: true },
        });

        const variantIds = [...new Set([...variantsById, ...variantsByProduct].map((v) => v.id))];
        const productIds = [
          ...new Set([...variantsById, ...variantsByProduct].map((v) => v.productId)),
        ];

        if (variantIds.length === 0) {
          throw new ApiHttpError(404, "Không tìm thấy hàng hóa cần cập nhật trạng thái");
        }

        await tx.productVariant.updateMany({
          where: { id: { in: variantIds } },
          data: { isActive: bulkActive },
        });

        if (bulkActive) {
          await tx.product.updateMany({
            where: { id: { in: productIds } },
            data: { isActive: true },
          });
        } else {
          await syncParentProductsActiveState(tx, productIds);
        }

        await tx.auditLog.create({
          data: {
            branchId: auth.branchId,
            userId: auth.userId,
            action: "product.bulk_status",
            entity: "ProductVariant",
            entityId: variantIds[0] ?? null,
            newValue: toAuditJson({ variantIds, isActive: bulkActive }),
            ipAddress,
          },
        });

        return { updatedCount: variantIds.length, isActive: bulkActive };
      });

      return Response.json({ ok: true, ...result });
    }

    // Mode 6: Single item update (by variantId or productId, with optional multi-variant upsert)
    const single = body;
    const targetPriceBookBranchId = single.branchId ?? auth.branchId ?? null;
    const updatedResult = await prisma.$transaction(async (tx) => {
      const variant = await tx.productVariant.findUnique({
        where: { id: single.id },
        include: { product: true },
      });

      const kitchenStation = single.station ?? single.kitchenStation;
      const nextCategoryId =
        single.categoryId || single.categoryName
          ? await resolveCategoryId(tx, single.categoryId, single.categoryName)
          : undefined;
      const nextTaxCategoryId = single.taxCategoryId
        ? await resolveTaxCategoryId(tx, single.taxCategoryId)
        : undefined;

      if (variant) {
        let nextProductName = single.productName;
        let nextVariantName = single.variantName;

        if (single.name !== undefined && nextProductName === undefined && nextVariantName === undefined) {
          const siblingCount = await tx.productVariant.count({
            where: { productId: variant.productId },
          });
          if (siblingCount <= 1) {
            nextProductName = single.name;
          } else {
            const match = single.name.match(/^(.+?)\s*\(([^()]+)\)$/);
            if (match) {
              const parsedProd = match[1]!.trim();
              const parsedVar = match[2]!.trim();
              if (parsedProd && parsedProd !== variant.product.name) {
                nextProductName = parsedProd;
              }
              nextVariantName = parsedVar;
            } else {
              nextProductName = single.name;
            }
          }
        }

        let safePatchImageUrl: string | null | undefined;
        if (single.imageUrl !== undefined) {
          const normalizedImg = normalizeSafeMenuImageUrl(single.imageUrl);
          if (normalizedImg === "INVALID") {
            throw new ApiHttpError(
              400,
              "Đường dẫn ảnh không hợp lệ. Vui lòng tải ảnh qua chức năng Upload.",
            );
          }
          safePatchImageUrl = normalizedImg;
        }

        const productUpdateData: Prisma.ProductUpdateInput = {
          ...(nextProductName !== undefined ? { name: nextProductName } : {}),
          ...(single.description !== undefined ? { description: single.description } : {}),
          ...(safePatchImageUrl !== undefined ? { imageUrl: safePatchImageUrl } : {}),
          ...(single.unit !== undefined ? { unit: single.unit } : {}),
          ...(single.allowDecimalQty !== undefined
            ? { allowDecimalQty: single.allowDecimalQty }
            : {}),
          ...(single.isOpenPrice !== undefined ? { isOpenPrice: single.isOpenPrice } : {}),
          ...buildTimedServicePatchFields(single, variant.product),
          ...(nextCategoryId !== undefined ? { category: { connect: { id: nextCategoryId } } } : {}),
          ...(nextTaxCategoryId !== undefined
            ? { taxCategory: { connect: { id: nextTaxCategoryId } } }
            : {}),
          ...(kitchenStation !== undefined ? { kitchenStation } : {}),
          ...(single.isActive === true ? { isActive: true } : {}),
        };

        const updatedProduct =
          Object.keys(productUpdateData).length > 0
            ? await tx.product.update({
                where: { id: variant.productId },
                data: productUpdateData,
              })
            : variant.product;

        const updatedVariant = await tx.productVariant.update({
          where: { id: variant.id },
          data: {
            ...(single.sku !== undefined ? { sku: single.sku } : {}),
            ...(nextVariantName !== undefined ? { name: nextVariantName } : {}),
            ...(single.isActive !== undefined ? { isActive: single.isActive } : {}),
            ...(single.isAvailable !== undefined ? { isAvailable: single.isAvailable } : {}),
          },
        });

        if (single.isActive === false) {
          await syncParentProductsActiveState(tx, [variant.productId]);
        }

        let updatedPrice: number | undefined;
        if (single.price !== undefined) {
          const priceBook = await getOrCreateActivePriceBook(tx, targetPriceBookBranchId);
          const entry = await tx.priceBookEntry.upsert({
            where: {
              priceBookId_variantId: { priceBookId: priceBook.id, variantId: variant.id },
            },
            update: { price: single.price },
            create: { priceBookId: priceBook.id, variantId: variant.id, price: single.price },
          });
          updatedPrice = toNumber(entry.price, 0);
        }

        await tx.auditLog.create({
          data: {
            branchId: targetPriceBookBranchId,
            userId: auth.userId,
            action: "product.update",
            entity: "ProductVariant",
            entityId: variant.id,
            oldValue: toAuditJson({
              productName: variant.product.name,
              variantName: variant.name,
              sku: variant.sku,
              unit: variant.product.unit,
              allowDecimalQty: variant.product.allowDecimalQty,
              isOpenPrice: variant.product.isOpenPrice,
              productType: variant.product.productType,
              billingUnitMinutes: variant.product.billingUnitMinutes,
              hourlyRate: variant.product.hourlyRate,
              minChargeMinutes: variant.product.minChargeMinutes,
              roundingMinutes: variant.product.roundingMinutes,
              isActive: variant.isActive,
              isAvailable: variant.isAvailable,
            }),
            newValue: toAuditJson({
              productName: updatedProduct.name,
              variantName: updatedVariant.name,
              sku: updatedVariant.sku,
              unit: updatedProduct.unit,
              allowDecimalQty: updatedProduct.allowDecimalQty,
              isOpenPrice: updatedProduct.isOpenPrice,
              productType: updatedProduct.productType,
              billingUnitMinutes: updatedProduct.billingUnitMinutes,
              hourlyRate: updatedProduct.hourlyRate,
              minChargeMinutes: updatedProduct.minChargeMinutes,
              roundingMinutes: updatedProduct.roundingMinutes,
              isActive: updatedVariant.isActive,
              isAvailable: updatedVariant.isAvailable,
              ...(updatedPrice !== undefined ? { price: updatedPrice } : {}),
            }),
            ipAddress,
          },
        });

        return {
          productId: updatedProduct.id,
          variantId: updatedVariant.id,
          name: updatedProduct.name,
          variantName: updatedVariant.name,
          sku: updatedVariant.sku,
          unit: updatedProduct.unit ?? "Phần",
          allowDecimalQty: Boolean(updatedProduct.allowDecimalQty),
          isOpenPrice: Boolean(updatedProduct.isOpenPrice),
          productType: updatedProduct.productType,
          billingUnitMinutes: updatedProduct.billingUnitMinutes ?? null,
          hourlyRate: updatedProduct.hourlyRate ?? null,
          minChargeMinutes: updatedProduct.minChargeMinutes ?? null,
          roundingMinutes: updatedProduct.roundingMinutes ?? null,
          isActive: updatedVariant.isActive,
          isAvailable: updatedVariant.isAvailable,
          ...(updatedPrice !== undefined ? { price: updatedPrice } : {}),
        };
      }

      // Fallback: single.id is a productId
      const existingProduct = await tx.product.findUnique({
        where: { id: single.id },
        include: { variants: { orderBy: { sku: "asc" } } },
      });
      if (!existingProduct) {
        throw new ApiHttpError(404, "Không tìm thấy hàng hóa");
      }

      let safeDirectImageUrl: string | null | undefined;
      if (single.imageUrl !== undefined) {
        const normalizedImg = normalizeSafeMenuImageUrl(single.imageUrl);
        if (normalizedImg === "INVALID") {
          throw new ApiHttpError(
            400,
            "Đường dẫn ảnh không hợp lệ. Vui lòng tải ảnh qua chức năng Upload.",
          );
        }
        safeDirectImageUrl = normalizedImg;
      }

      const updatedProduct = await tx.product.update({
        where: { id: existingProduct.id },
        data: {
          ...(single.productName ?? single.name
            ? { name: single.productName ?? single.name }
            : {}),
          ...(single.description !== undefined ? { description: single.description } : {}),
          ...(safeDirectImageUrl !== undefined ? { imageUrl: safeDirectImageUrl } : {}),
          ...(single.unit !== undefined ? { unit: single.unit } : {}),
          ...(single.allowDecimalQty !== undefined
            ? { allowDecimalQty: single.allowDecimalQty }
            : {}),
          ...(single.isOpenPrice !== undefined ? { isOpenPrice: single.isOpenPrice } : {}),
          ...buildTimedServicePatchFields(single, existingProduct),
          ...(nextCategoryId !== undefined ? { categoryId: nextCategoryId } : {}),
          ...(nextTaxCategoryId !== undefined ? { taxCategoryId: nextTaxCategoryId } : {}),
          ...(kitchenStation !== undefined ? { kitchenStation } : {}),
          ...(single.isActive !== undefined ? { isActive: single.isActive } : {}),
        },
      });

      if (single.variants && single.variants.length > 0) {
        const priceBook = await getOrCreateActivePriceBook(tx, targetPriceBookBranchId);
        const existingVariantIdSet = new Set(existingProduct.variants.map((v) => v.id));

        for (const vInput of single.variants) {
          if (vInput.id && existingVariantIdSet.has(vInput.id)) {
            await tx.productVariant.update({
              where: { id: vInput.id },
              data: {
                ...(vInput.sku !== undefined ? { sku: vInput.sku } : {}),
                ...(vInput.name !== undefined
                  ? { name: vInput.name && vInput.name.length > 0 ? vInput.name : null }
                  : {}),
                ...(vInput.isActive !== undefined ? { isActive: vInput.isActive } : {}),
                ...(vInput.isAvailable !== undefined ? { isAvailable: vInput.isAvailable } : {}),
              },
            });
            if (vInput.price !== undefined) {
              await tx.priceBookEntry.upsert({
                where: {
                  priceBookId_variantId: { priceBookId: priceBook.id, variantId: vInput.id },
                },
                update: { price: vInput.price },
                create: { priceBookId: priceBook.id, variantId: vInput.id, price: vInput.price },
              });
            }
          } else {
            const newVariant = await tx.productVariant.create({
              data: {
                productId: existingProduct.id,
                sku: vInput.sku?.trim() || generateSku(updatedProduct.name, vInput.name),
                name: vInput.name && vInput.name.length > 0 ? vInput.name : null,
                isActive: vInput.isActive ?? updatedProduct.isActive,
                isAvailable: vInput.isAvailable ?? true,
              },
            });
            await tx.priceBookEntry.upsert({
              where: {
                priceBookId_variantId: { priceBookId: priceBook.id, variantId: newVariant.id },
              },
              update: { price: vInput.price ?? 0 },
              create: {
                priceBookId: priceBook.id,
                variantId: newVariant.id,
                price: vInput.price ?? 0,
              },
            });
          }
        }
        await syncParentProductsActiveState(tx, [existingProduct.id]);
      } else {
        if (single.isActive !== undefined) {
          await tx.productVariant.updateMany({
            where: { productId: existingProduct.id },
            data: { isActive: single.isActive },
          });
        }

        const primaryVariant = existingProduct.variants[0];
        if (primaryVariant) {
          if (
            single.sku !== undefined ||
            single.variantName !== undefined ||
            single.isAvailable !== undefined
          ) {
            await tx.productVariant.update({
              where: { id: primaryVariant.id },
              data: {
                ...(single.sku !== undefined ? { sku: single.sku } : {}),
                ...(single.variantName !== undefined ? { name: single.variantName } : {}),
                ...(single.isAvailable !== undefined ? { isAvailable: single.isAvailable } : {}),
              },
            });
          }
          if (single.price !== undefined) {
            const priceBook = await getOrCreateActivePriceBook(tx, targetPriceBookBranchId);
            await tx.priceBookEntry.upsert({
              where: {
                priceBookId_variantId: { priceBookId: priceBook.id, variantId: primaryVariant.id },
              },
              update: { price: single.price },
              create: {
                priceBookId: priceBook.id,
                variantId: primaryVariant.id,
                price: single.price,
              },
            });
          }
        }
      }

      await tx.auditLog.create({
        data: {
          branchId: targetPriceBookBranchId,
          userId: auth.userId,
          action: "product.update",
          entity: "Product",
          entityId: updatedProduct.id,
          oldValue: toAuditJson({
            name: existingProduct.name,
            unit: existingProduct.unit,
            allowDecimalQty: existingProduct.allowDecimalQty,
            isOpenPrice: existingProduct.isOpenPrice,
            productType: existingProduct.productType,
            billingUnitMinutes: existingProduct.billingUnitMinutes,
            hourlyRate: existingProduct.hourlyRate,
            minChargeMinutes: existingProduct.minChargeMinutes,
            roundingMinutes: existingProduct.roundingMinutes,
            isActive: existingProduct.isActive,
          }),
          newValue: toAuditJson({
            name: updatedProduct.name,
            unit: updatedProduct.unit,
            allowDecimalQty: updatedProduct.allowDecimalQty,
            isOpenPrice: updatedProduct.isOpenPrice,
            productType: updatedProduct.productType,
            billingUnitMinutes: updatedProduct.billingUnitMinutes,
            hourlyRate: updatedProduct.hourlyRate,
            minChargeMinutes: updatedProduct.minChargeMinutes,
            roundingMinutes: updatedProduct.roundingMinutes,
            isActive: updatedProduct.isActive,
            variantsUpdated: single.variants?.length ?? 0,
          }),
          ipAddress,
        },
      });

      return {
        productId: updatedProduct.id,
        variantId: existingProduct.variants[0]?.id ?? null,
        name: updatedProduct.name,
        unit: updatedProduct.unit ?? "Phần",
        allowDecimalQty: Boolean(updatedProduct.allowDecimalQty),
        isOpenPrice: Boolean(updatedProduct.isOpenPrice),
        productType: updatedProduct.productType,
        billingUnitMinutes: updatedProduct.billingUnitMinutes ?? null,
        hourlyRate: updatedProduct.hourlyRate ?? null,
        minChargeMinutes: updatedProduct.minChargeMinutes ?? null,
        roundingMinutes: updatedProduct.roundingMinutes ?? null,
        isActive: updatedProduct.isActive,
      };
    });

    return Response.json({ ok: true, item: updatedResult });
  } catch (error) {
    return handleAdminApiError(error, "admin.products.PATCH");
  }
}

export async function DELETE(request: Request) {
  const guard = await requirePermission("menu.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const hqError = requireHqAdmin(auth.role);
  if (hqError) return hqError;

  const parsed = await parseDeleteJsonOrQuery(request, DeleteProductSchema, (url) => {
    const id = url.searchParams.get("id");
    return id ? { id } : undefined;
  });
  if (!parsed.ok) return parsed.response;

  const rawIds = "ids" in parsed.data ? parsed.data.ids : [parsed.data.id];
  const ipAddress = getClientIp(request);

  try {
    const outcome = await prisma.$transaction(async (tx) => {
      const [directVariants, productVariants] = await Promise.all([
        tx.productVariant.findMany({
          where: { id: { in: rawIds } },
          select: { id: true, productId: true, sku: true },
        }),
        tx.productVariant.findMany({
          where: { productId: { in: rawIds } },
          select: { id: true, productId: true, sku: true },
        }),
      ]);

      const variantMap = new Map<string, { id: string; productId: string; sku: string }>();
      for (const v of [...directVariants, ...productVariants]) {
        variantMap.set(v.id, v);
      }

      const targetVariants = [...variantMap.values()];
      if (targetVariants.length === 0) {
        throw new ApiHttpError(404, "Không tìm thấy hàng hóa cần xóa");
      }

      const variantIds = targetVariants.map((v) => v.id);
      const affectedProductIds = [...new Set(targetVariants.map((v) => v.productId))];

      const [orderedRefs, bomChildRefs] = await Promise.all([
        tx.orderItem.findMany({
          where: { variantId: { in: variantIds } },
          select: { variantId: true },
          distinct: ["variantId"],
        }),
        tx.bOM.findMany({
          where: { childVariantId: { in: variantIds } },
          select: { childVariantId: true },
          distinct: ["childVariantId"],
        }),
      ]);

      const protectedVariantIds = new Set<string>([
        ...orderedRefs.map((r) => r.variantId),
        ...bomChildRefs.map((r) => r.childVariantId).filter((x): x is string => Boolean(x)),
      ]);

      const deactivatedIds = variantIds.filter((vid) => protectedVariantIds.has(vid));
      const deletedIds = variantIds.filter((vid) => !protectedVariantIds.has(vid));

      if (deactivatedIds.length > 0) {
        await tx.productVariant.updateMany({
          where: { id: { in: deactivatedIds } },
          data: { isActive: false },
        });
      }

      if (deletedIds.length > 0) {
        await tx.priceBookEntry.deleteMany({ where: { variantId: { in: deletedIds } } });
        await tx.bOM.deleteMany({ where: { variantId: { in: deletedIds } } });
        await tx.productVariant.deleteMany({ where: { id: { in: deletedIds } } });
      }

      for (const productId of affectedProductIds) {
        const remainingVariants = await tx.productVariant.findMany({
          where: { productId },
          select: { id: true, isActive: true },
        });

        if (remainingVariants.length === 0) {
          const groups = await tx.modifierGroup.findMany({
            where: { productId },
            select: { id: true },
          });
          if (groups.length > 0) {
            await tx.modifierOption.deleteMany({
              where: { modifierGroupId: { in: groups.map((g) => g.id) } },
            });
            await tx.modifierGroup.deleteMany({ where: { productId } });
          }
          await tx.product.delete({ where: { id: productId } });
        } else if (remainingVariants.every((v) => !v.isActive)) {
          await tx.product.update({
            where: { id: productId },
            data: { isActive: false },
          });
        }
      }

      await tx.auditLog.create({
        data: {
          branchId: auth.branchId,
          userId: auth.userId,
          action: "product.delete",
          entity: "ProductVariant",
          entityId: variantIds[0] ?? null,
          newValue: toAuditJson({ deletedIds, deactivatedIds }),
          ipAddress,
        },
      });

      return { deletedIds, deactivatedIds };
    });

    const deletedCount = outcome.deletedIds.length;
    const deactivatedCount = outcome.deactivatedIds.length;
    const message =
      deactivatedCount > 0 && deletedCount > 0
        ? `Đã xóa ${deletedCount} mặt hàng và tự động tạm dừng ${deactivatedCount} mặt hàng đã phát sinh đơn hàng.`
        : deactivatedCount > 0
          ? `Đã tự động tạm dừng ${deactivatedCount} mặt hàng vì đã phát sinh lịch sử đơn hàng.`
          : `Đã xóa ${deletedCount} mặt hàng khỏi danh mục.`;

    return Response.json({
      ok: true,
      ...outcome,
      deletedCount,
      deactivatedCount,
      message,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.products.DELETE");
  }
}
