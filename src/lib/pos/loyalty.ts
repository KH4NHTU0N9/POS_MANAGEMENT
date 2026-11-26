export type LoyaltyTierRule = {
  name: string;
  minSpent: number;
};

export type LoyaltyConfig = {
  earnVndPerPoint: number;
  redeemVndPerPoint: number;
  maxRedeemPct: number;
  tierRules: LoyaltyTierRule[];
};

export const DEFAULT_LOYALTY_TIER_RULES: readonly LoyaltyTierRule[] = [
  { name: "Thường", minSpent: 0 },
  { name: "Bạc", minSpent: 2_000_000 },
  { name: "Vàng", minSpent: 10_000_000 },
  { name: "VIP", minSpent: 30_000_000 },
];

export const DEFAULT_LOYALTY_CONFIG: LoyaltyConfig = {
  earnVndPerPoint: 10_000,
  redeemVndPerPoint: 1_000,
  maxRedeemPct: 50,
  tierRules: [...DEFAULT_LOYALTY_TIER_RULES],
};

export type LoyaltyRedemptionResult = {
  ok: true;
  pointsRedeemed: number;
  pointsDiscount: number;
  maxRedeemablePoints: number;
  maxRedeemableAmount: number;
  payableAfterPoints: number;
} | {
  ok: false;
  code: "INSUFFICIENT_POINTS" | "POINTS_EXCEED_LIMIT" | "INVALID_POINTS";
  error: string;
  maxRedeemablePoints: number;
  maxRedeemableAmount: number;
};

export function parseLoyaltyTierThresholds(raw: string | undefined | null): LoyaltyTierRule[] {
  if (!raw || raw.trim().length === 0) {
    return [...DEFAULT_LOYALTY_TIER_RULES];
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rules: LoyaltyTierRule[] = [];
      for (const [name, minRaw] of Object.entries(parsed as Record<string, unknown>)) {
        const minSpent = Number(minRaw);
        if (name.trim().length > 0 && Number.isFinite(minSpent) && minSpent >= 0) {
          rules.push({ name: name.trim(), minSpent: Math.round(minSpent) });
        }
      }
      if (rules.length > 0) {
        return rules.sort((a, b) => a.minSpent - b.minSpent);
      }
    }
  } catch {
    // fallback to defaults
  }
  return [...DEFAULT_LOYALTY_TIER_RULES];
}

export function resolveLoyaltyConfigFromSettings(
  settings: ReadonlyArray<{ key: string; value: string; enabled: boolean }>,
): LoyaltyConfig {
  const byKey = new Map(settings.map((s) => [s.key, s]));

  const readPositiveNum = (key: string, fallback: number, max?: number): number => {
    const entry = byKey.get(key);
    if (!entry || !entry.enabled) return fallback;
    const parsed = Number(entry.value);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return max !== undefined ? Math.min(parsed, max) : parsed;
  };

  const earnVndPerPoint = Math.max(1000, Math.round(readPositiveNum("loyalty.earn_vnd_per_point", DEFAULT_LOYALTY_CONFIG.earnVndPerPoint)));
  const redeemVndPerPoint = Math.max(100, Math.round(readPositiveNum("loyalty.redeem_vnd_per_point", DEFAULT_LOYALTY_CONFIG.redeemVndPerPoint)));
  const maxRedeemPct = readPositiveNum("loyalty.max_redeem_pct", DEFAULT_LOYALTY_CONFIG.maxRedeemPct, 100);
  const tierEntry = byKey.get("loyalty.tier_thresholds");
  const tierRules =
    tierEntry && tierEntry.enabled
      ? parseLoyaltyTierThresholds(tierEntry.value)
      : [...DEFAULT_LOYALTY_TIER_RULES];

  return {
    earnVndPerPoint,
    redeemVndPerPoint,
    maxRedeemPct,
    tierRules,
  };
}

export function computeMaxRedeemablePoints(params: {
  orderTotal: number;
  customerPoints: number;
  config?: LoyaltyConfig;
}): { maxRedeemablePoints: number; maxRedeemableAmount: number } {
  const cfg = params.config ?? DEFAULT_LOYALTY_CONFIG;
  const safeTotal = Math.max(0, Math.round(params.orderTotal));
  const safePoints = Math.max(0, Math.floor(params.customerPoints));
  const redeemRate = Math.max(1, Math.round(cfg.redeemVndPerPoint));
  const maxPct = Math.max(0, Math.min(100, cfg.maxRedeemPct));

  const maxAllowedByBill = Math.floor(safeTotal * (maxPct / 100));
  const maxPointsByBill = Math.floor(maxAllowedByBill / redeemRate);
  const maxRedeemablePoints = Math.min(safePoints, maxPointsByBill);
  const maxRedeemableAmount = Math.min(safeTotal, maxRedeemablePoints * redeemRate);

  return { maxRedeemablePoints, maxRedeemableAmount };
}

export function calculateLoyaltyRedemption(params: {
  orderTotal: number;
  customerPoints: number;
  pointsToRedeem: number;
  config?: LoyaltyConfig;
}): LoyaltyRedemptionResult {
  const cfg = params.config ?? DEFAULT_LOYALTY_CONFIG;
  const safeTotal = Math.max(0, Math.round(params.orderTotal));
  const safeCustomerPoints = Math.max(0, Math.floor(params.customerPoints));
  const { maxRedeemablePoints, maxRedeemableAmount } = computeMaxRedeemablePoints({
    orderTotal: safeTotal,
    customerPoints: safeCustomerPoints,
    config: cfg,
  });

  if (!Number.isFinite(params.pointsToRedeem) || !Number.isInteger(params.pointsToRedeem) || params.pointsToRedeem < 0) {
    return {
      ok: false,
      code: "INVALID_POINTS",
      error: "Số điểm quy đổi phải là số nguyên không âm",
      maxRedeemablePoints,
      maxRedeemableAmount,
    };
  }

  if (params.pointsToRedeem === 0) {
    return {
      ok: true,
      pointsRedeemed: 0,
      pointsDiscount: 0,
      maxRedeemablePoints,
      maxRedeemableAmount,
      payableAfterPoints: safeTotal,
    };
  }

  if (params.pointsToRedeem > safeCustomerPoints) {
    return {
      ok: false,
      code: "INSUFFICIENT_POINTS",
      error: `Khách hàng chỉ có ${safeCustomerPoints} điểm, không đủ để đổi ${params.pointsToRedeem} điểm`,
      maxRedeemablePoints,
      maxRedeemableAmount,
    };
  }

  if (params.pointsToRedeem > maxRedeemablePoints) {
    return {
      ok: false,
      code: "POINTS_EXCEED_LIMIT",
      error: `Tối đa chỉ được đổi ${maxRedeemablePoints} điểm (${maxRedeemableAmount.toLocaleString("vi-VN")} đ — ${cfg.maxRedeemPct}% hóa đơn)`,
      maxRedeemablePoints,
      maxRedeemableAmount,
    };
  }

  const pointsDiscount = Math.min(safeTotal, params.pointsToRedeem * Math.round(cfg.redeemVndPerPoint));
  return {
    ok: true,
    pointsRedeemed: params.pointsToRedeem,
    pointsDiscount,
    maxRedeemablePoints,
    maxRedeemableAmount,
    payableAfterPoints: Math.max(0, safeTotal - pointsDiscount),
  };
}

export function calculateEarnedPoints(collectedVnd: number, config?: LoyaltyConfig): number {
  const cfg = config ?? DEFAULT_LOYALTY_CONFIG;
  const safeCollected = Math.max(0, Math.round(collectedVnd));
  const earnRate = Math.max(1000, Math.round(cfg.earnVndPerPoint));
  return Math.floor(safeCollected / earnRate);
}

/**
 * Evaluates customer tier based on cumulative spent VND, preserving manually assigned higher tiers.
 */
export function resolveCustomerTier(params: {
  totalSpent: number;
  currentGroup?: string | null;
  config?: LoyaltyConfig;
}): string {
  const cfg = params.config ?? DEFAULT_LOYALTY_CONFIG;
  const rules = [...cfg.tierRules].sort((a, b) => a.minSpent - b.minSpent);
  if (rules.length === 0) return params.currentGroup?.trim() || "Thường";

  const safeSpent = Math.max(0, Math.round(params.totalSpent));
  let earnedIndex = 0;
  for (let i = 0; i < rules.length; i += 1) {
    if (safeSpent >= rules[i]!.minSpent) {
      earnedIndex = i;
    }
  }

  const currentIdx = params.currentGroup
    ? rules.findIndex((r) => r.name.toLowerCase() === params.currentGroup!.trim().toLowerCase())
    : -1;

  // Auto-upgrade only; preserve manually elevated VIP/higher tier
  const finalIdx = currentIdx > earnedIndex ? currentIdx : earnedIndex;
  return rules[finalIdx]?.name ?? "Thường";
}
