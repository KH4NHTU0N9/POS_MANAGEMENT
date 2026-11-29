import { prisma } from "@/lib/db";
import { toNumber } from "@/lib/format";
import { mapPrismaError } from "@/lib/http";
import {
  loadMenuProducts,
  resolveBranchPricingSettings,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ branchSlug: string }> },
) {
  try {
    const { branchSlug: rawSlug } = await ctx.params;
    const branchSlug = decodeURIComponent(rawSlug ?? "").trim();
    if (!branchSlug) {
      return Response.json({ error: "Thiếu mã chi nhánh" }, { status: 400 });
    }

    const branch = await prisma.branch.findFirst({
      where: {
        isActive: true,
        OR: [{ slug: branchSlug }, { id: branchSlug }],
      },
      select: {
        id: true,
        name: true,
        slug: true,
        address: true,
        currency: true,
        taxRate: true,
        serviceChargeRate: true,
      },
    });

    if (!branch) {
      return Response.json({ error: "Không tìm thấy cửa hàng đang hoạt động" }, { status: 404 });
    }

    const [settingsRows, allProducts] = await Promise.all([
      prisma.branchSetting.findMany({
        where: {
          branchId: branch.id,
          key: {
            in: [
              "tax.inclusive",
              "tax.vat_mode",
              "vat_mode",
              "tax.service_charge_tax_rate",
              "tax.service_charge_taxable",
              "discount.override_threshold_pct",
            ],
          },
        },
        select: { key: true, value: true, enabled: true },
      }),
      loadMenuProducts({
        branchId: branch.id,
        includeInactive: false,
        allowAnyActivePriceBookFallback: true,
      }),
    ]);

    const products = allProducts.filter(
      (p) => (p as { productType?: string }).productType !== "TIMED_SERVICE",
    );
    const pricingConfig = resolveBranchPricingSettings(branch, settingsRows);

    return Response.json({
      branch: {
        id: branch.id,
        name: branch.name,
        slug: branch.slug || branch.id,
        address: branch.address ?? "",
        currency: branch.currency,
        taxRate: toNumber(branch.taxRate, 0.08),
        serviceChargeRate: toNumber(branch.serviceChargeRate, 0),
        taxInclusive: pricingConfig.taxInclusive,
        defaultDeliveryFee: 15000,
      },
      products,
    });
  } catch (error) {
    return mapPrismaError(error, "GET /api/store/[branchSlug]");
  }
}
