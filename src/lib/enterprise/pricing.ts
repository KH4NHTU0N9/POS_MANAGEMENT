import { prisma } from "@/lib/db";
import { toNumber } from "@/lib/format";

export type PriceResolutionContext = {
  branchId: string;
  variantId: string;
};

/**
 * Resolves the price for a product variant at a specific branch.
 * Deterministic precedence: active branch PriceBook (lowest id) -> active global HQ PriceBook (lowest id) -> 0.
 */
export async function resolvePrice(ctx: PriceResolutionContext): Promise<number> {
  const priceBookEntry = await prisma.priceBookEntry.findFirst({
    where: {
      variantId: ctx.variantId,
      priceBook: {
        branchId: ctx.branchId,
        isActive: true,
      },
    },
    orderBy: { priceBook: { id: "asc" } },
    select: { price: true },
  });

  if (priceBookEntry) return toNumber(priceBookEntry.price, 0);

  const fallbackEntry = await prisma.priceBookEntry.findFirst({
    where: {
      variantId: ctx.variantId,
      priceBook: {
        branchId: null,
        isActive: true,
      },
    },
    orderBy: { priceBook: { id: "asc" } },
    select: { price: true },
  });

  return toNumber(fallbackEntry?.price, 0);
}

/**
 * Bulk resolves prices for a list of variant IDs at a branch using at most 2 queries (eliminating N+1).
 */
export async function resolvePricesMap(
  branchId: string | null,
  variantIds: string[],
): Promise<Map<string, number>> {
  const uniqueIds = [...new Set(variantIds.filter(Boolean))];
  const result = new Map<string, number>();
  if (uniqueIds.length === 0) return result;

  const [globalEntries, branchEntries] = await Promise.all([
    prisma.priceBookEntry.findMany({
      where: {
        variantId: { in: uniqueIds },
        priceBook: { branchId: null, isActive: true },
      },
      orderBy: { priceBook: { id: "asc" } },
      select: { variantId: true, price: true },
    }),
    branchId
      ? prisma.priceBookEntry.findMany({
          where: {
            variantId: { in: uniqueIds },
            priceBook: { branchId, isActive: true },
          },
          orderBy: { priceBook: { id: "asc" } },
          select: { variantId: true, price: true },
        })
      : Promise.resolve([]),
  ]);

  const globalMap = new Map<string, number>();
  for (const entry of globalEntries) {
    if (!globalMap.has(entry.variantId)) {
      globalMap.set(entry.variantId, toNumber(entry.price, 0));
    }
  }

  const branchMap = new Map<string, number>();
  for (const entry of branchEntries) {
    if (!branchMap.has(entry.variantId)) {
      branchMap.set(entry.variantId, toNumber(entry.price, 0));
    }
  }

  for (const variantId of uniqueIds) {
    result.set(variantId, branchMap.get(variantId) ?? globalMap.get(variantId) ?? 0);
  }

  return result;
}

/**
 * Bulk loads all tax rates (taxCategoryId -> Decimal rate as number) for a branch's region.
 */
export async function getTaxRateMap(branchId: string): Promise<Map<string, number>> {
  const branch = await prisma.branch.findUnique({
    where: { id: branchId },
    select: { regionId: true },
  });
  if (!branch) return new Map();

  const taxRules = await prisma.taxRule.findMany({
    where: { regionId: branch.regionId },
    select: { taxCategoryId: true, rate: true },
  });

  const rateMap = new Map<string, number>();
  for (const rule of taxRules) {
    rateMap.set(rule.taxCategoryId, toNumber(rule.rate, 0));
  }
  return rateMap;
}

/**
 * Calculates tax for an item based on region and tax category.
 */
export async function calculateTax(branchId: string, taxCategoryId: string, amount: number): Promise<number> {
  const branch = await prisma.branch.findUnique({
    where: { id: branchId },
    select: { regionId: true },
  });

  if (!branch) return 0;

  const taxRule = await prisma.taxRule.findUnique({
    where: {
      regionId_taxCategoryId: {
        regionId: branch.regionId,
        taxCategoryId,
      },
    },
    select: { rate: true },
  });

  return Math.round(amount * toNumber(taxRule?.rate, 0));
}
