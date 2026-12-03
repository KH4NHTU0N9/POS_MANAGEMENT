import { Role } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { resolvePricesMap } from "@/lib/enterprise/pricing";
import { toNumber } from "@/lib/format";
import { mapPrismaError } from "@/lib/http";
import {
  DisplayStateSchema,
  getBranchDisplaySnapshot,
  verifyDisplayToken,
  type DisplayStatePayload,
} from "@/lib/pos/display-token";
import { emitDisplayState } from "@/lib/realtime";
import { resolveScopedBranchId } from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

async function loadFeaturedProductsForDisplay(branchId: string) {
  const products = await prisma.product.findMany({
    where: {
      isActive: true,
      imageUrl: { not: null },
      variants: {
        some: {
          isActive: true,
          isAvailable: true,
        },
      },
    },
    select: {
      id: true,
      name: true,
      description: true,
      imageUrl: true,
      unit: true,
      category: {
        select: { name: true },
      },
      variants: {
        where: { isActive: true, isAvailable: true },
        select: { id: true, name: true },
        orderBy: { id: "asc" },
      },
    },
    orderBy: [{ name: "asc" }],
    take: 16,
  });

  const variantIds = products.flatMap((p) => p.variants.map((v) => v.id));
  const priceMap = await resolvePricesMap(branchId, variantIds);

  return products
    .filter((p) => typeof p.imageUrl === "string" && p.imageUrl.trim().length > 0)
    .map((p) => {
      const prices = p.variants
        .map((v) => toNumber(priceMap.get(v.id), 0))
        .filter((price) => price > 0);
      const minPrice = prices.length > 0 ? Math.min(...prices) : 0;

      return {
        id: p.id,
        name: p.name,
        description: p.description ?? null,
        imageUrl: p.imageUrl!,
        unit: p.unit ?? "Phần",
        categoryName: p.category.name,
        minPrice,
        price: minPrice,
      };
    });
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const rawToken = url.searchParams.get("token")?.trim() || null;

    let branchId: string;

    if (rawToken) {
      const verified = verifyDisplayToken(rawToken);
      if (!verified) {
        return Response.json(
          { error: "Mã kết nối màn hình khách không hợp lệ hoặc đã hết hạn", code: "UNAUTHORIZED" },
          { status: 401 },
        );
      }
      branchId = verified.branchId;
    } else {
      const guard = await requirePermission("order.read");
      if (!guard.ok) return guard.response;

      const branchScope = await resolveScopedBranchId(
        guard.auth,
        url.searchParams.get("branchId"),
        request,
      );
      if (!branchScope.ok) return branchScope.response;
      branchId = branchScope.branchId;
    }

    const now = new Date();
    const [branch, storeNameSetting, slidesSetting, promotions, featuredProducts] = await Promise.all([
      prisma.branch.findUnique({
        where: { id: branchId },
        select: { id: true, name: true, isActive: true },
      }),
      prisma.branchSetting.findUnique({
        where: { branchId_key: { branchId, key: "store.name" } },
        select: { value: true, enabled: true },
      }),
      prisma.branchSetting.findUnique({
        where: { branchId_key: { branchId, key: "display.slides" } },
        select: { value: true, enabled: true },
      }),
      prisma.promotion.findMany({
        where: {
          status: "Đang chạy",
          startDate: { lte: now },
          OR: [{ endDate: null }, { endDate: { gte: now } }],
          AND: [
            {
              OR: [
                { branchId },
                { branchId: null },
                { branches: { some: { branchId } } },
              ],
            },
          ],
        },
        select: {
          id: true,
          code: true,
          name: true,
          scope: true,
          discountType: true,
          discountValue: true,
        },
        orderBy: [{ priority: "desc" }, { startDate: "desc" }],
        take: 4,
      }),
      loadFeaturedProductsForDisplay(branchId),
    ]);

    if (!branch || !branch.isActive) {
      return Response.json(
        { error: "Chi nhánh không tồn tại hoặc đã ngừng hoạt động", code: "UNAUTHORIZED" },
        { status: rawToken ? 401 : 404 },
      );
    }

    const storeName =
      storeNameSetting && storeNameSetting.enabled && storeNameSetting.value.trim().length > 0
        ? storeNameSetting.value.trim()
        : branch.name;

    let slides: Array<{ title: string; subtitle?: string; imageUrl?: string; badge?: string }> = [];
    if (slidesSetting?.enabled && slidesSetting.value.trim()) {
      try {
        const parsed = JSON.parse(slidesSetting.value) as unknown;
        if (Array.isArray(parsed)) {
          slides = parsed.filter(
            (s): s is { title: string; subtitle?: string; imageUrl?: string; badge?: string } =>
              Boolean(s && typeof s === "object" && "title" in s && typeof s.title === "string"),
          );
        }
      } catch {
        slides = [];
      }
    }

    return Response.json({
      branchId: branch.id,
      branchName: branch.name,
      storeName,
      state: getBranchDisplaySnapshot(branch.id),
      featuredProducts,
      promotions: promotions.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        scope: p.scope,
        discountType: p.discountType,
        discountValue: toNumber(p.discountValue, 0),
      })),
      slides,
    });
  } catch (error) {
    return mapPrismaError(error, "GET /api/pos/display/state");
  }
}

export async function POST(request: Request) {
  try {
    const guard = await requirePermission("order.write");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON payload", code: "VALIDATION_ERROR" }, { status: 400 });
    }
    const parsed = DisplayStateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return Response.json(
        { error: "Invalid payload", code: "VALIDATION_ERROR", details: parsed.error.flatten() },
        { status: 400 },
      );
    }
    const payload: DisplayStatePayload = parsed.data;

    const url = new URL(request.url);
    const requestedBranchId = url.searchParams.get("branchId")?.trim() || null;

    let branchId: string | null = null;
    if (
      requestedBranchId &&
      !isBranchScopeAllowed({
        role: auth.role,
        userBranchId: auth.branchId,
        requestedBranchId,
      })
    ) {
      return Response.json({ error: "Branch access denied", code: "FORBIDDEN" }, { status: 403 });
    }

    if (auth.branchId) {
      branchId = auth.branchId;
    } else if (auth.role === Role.ADMIN) {
      if (requestedBranchId && requestedBranchId.toUpperCase() !== "ALL") {
        const branch = await prisma.branch.findUnique({
          where: { id: requestedBranchId },
          select: { id: true, isActive: true },
        });
        if (!branch || !branch.isActive) {
          return Response.json({ error: "Branch not found", code: "NOT_FOUND" }, { status: 404 });
        }
        branchId = branch.id;
      } else {
        const firstActive = await prisma.branch.findFirst({
          where: { isActive: true },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        });
        branchId = firstActive?.id ?? null;
      }
    }

    if (!branchId) {
      return Response.json({ error: "Branch not selected", code: "VALIDATION_ERROR" }, { status: 400 });
    }

    let effectiveBranchName = payload.branchName;
    if (!effectiveBranchName) {
      const [branch, storeNameSetting] = await Promise.all([
        prisma.branch.findUnique({
          where: { id: branchId },
          select: { name: true },
        }),
        prisma.branchSetting.findUnique({
          where: { branchId_key: { branchId, key: "store.name" } },
          select: { value: true, enabled: true },
        }),
      ]);
      effectiveBranchName =
        storeNameSetting && storeNameSetting.enabled && storeNameSetting.value.trim().length > 0
          ? storeNameSetting.value.trim()
          : (branch?.name ?? undefined);
    }

    const state = emitDisplayState(branchId, {
      ...payload,
      ...(effectiveBranchName ? { branchName: effectiveBranchName } : {}),
    });

    return Response.json({
      ok: true,
      state,
    });
  } catch (error) {
    return mapPrismaError(error, "POST /api/pos/display/state");
  }
}
