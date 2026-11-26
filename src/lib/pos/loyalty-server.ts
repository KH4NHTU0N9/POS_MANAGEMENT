import { OrderStatus, PayStatus, type Prisma, type PrismaClient } from "@prisma/client";
import { toNumber } from "@/lib/format";
import {
  resolveCustomerTier,
  resolveLoyaltyConfigFromSettings,
  type LoyaltyConfig,
} from "@/lib/pos/loyalty";

type DbTx = Prisma.TransactionClient | PrismaClient;

export const LOYALTY_SETTING_KEYS = [
  "loyalty.earn_vnd_per_point",
  "loyalty.redeem_vnd_per_point",
  "loyalty.max_redeem_pct",
  "loyalty.tier_thresholds",
] as const;

export async function loadBranchLoyaltyConfigInTx(
  tx: DbTx,
  branchId: string,
): Promise<LoyaltyConfig> {
  const settings = await tx.branchSetting.findMany({
    where: {
      branchId,
      key: { in: [...LOYALTY_SETTING_KEYS] },
    },
    select: { key: true, value: true, enabled: true },
  });
  return resolveLoyaltyConfigFromSettings(settings);
}

export async function computeCustomerLifetimeSpentInTx(
  tx: DbTx,
  branchId: string,
  customerId: string,
): Promise<number> {
  const agg = await tx.order.aggregate({
    where: {
      branchId,
      customerId,
      status: { not: OrderStatus.CANCELLED },
      paymentStatus: { in: [PayStatus.PAID, PayStatus.PARTIAL] },
    },
    _sum: {
      totalAmount: true,
      debtAmount: true,
    },
  });
  const total = toNumber(agg._sum.totalAmount, 0);
  const debt = toNumber(agg._sum.debtAmount, 0);
  return Math.max(0, Math.round(total - debt));
}

export async function computeNextCustomerTierInTx(
  tx: DbTx,
  params: {
    branchId: string;
    customerId: string;
    currentGroup?: string | null;
    additionalSpent?: number;
    config?: LoyaltyConfig;
  },
): Promise<{ nextGroup: string; lifetimeSpent: number }> {
  const config = params.config ?? (await loadBranchLoyaltyConfigInTx(tx, params.branchId));
  const baseSpent = await computeCustomerLifetimeSpentInTx(tx, params.branchId, params.customerId);
  const lifetimeSpent = Math.max(0, baseSpent + Math.max(0, Math.round(params.additionalSpent ?? 0)));
  const nextGroup = resolveCustomerTier({
    totalSpent: lifetimeSpent,
    currentGroup: params.currentGroup,
    config,
  });
  return { nextGroup, lifetimeSpent };
}
