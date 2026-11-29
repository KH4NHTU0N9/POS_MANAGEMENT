export type DailyRevenueHistoryPoint = {
  date: string; // YYYY-MM-DD
  revenue: number;
};

export type ForecastPoint = {
  date: string;
  dayOfWeekLabel: string;
  expectedRevenue: number;
  lowRevenue: number;
  highRevenue: number;
  seasonalFactor: number;
};

const DOW_LABELS = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"] as const;

export function forecastRevenueSeries(params: {
  historyByDate: readonly DailyRevenueHistoryPoint[];
  horizonDays: number;
  startDate?: string;
}): {
  points: ForecastPoint[];
  totalExpectedRevenue: number;
  dailyBaseline: number;
  trendPct: number;
} {
  const horizon = Math.max(1, Math.min(60, Math.trunc(params.horizonDays)));
  const sorted = [...params.historyByDate].sort((a, b) => a.date.localeCompare(b.date));

  const overallAvg =
    sorted.length > 0
      ? sorted.reduce((s, p) => s + Math.max(0, p.revenue), 0) / sorted.length
      : 0;

  // Weighted moving average giving recent days higher weight
  let weightedSum = 0;
  let weightTotal = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    const weight = i + 1;
    weightedSum += Math.max(0, sorted[i]!.revenue) * weight;
    weightTotal += weight;
  }
  const wmaBaseline = weightTotal > 0 ? weightedSum / weightTotal : 0;

  // Compute day-of-week seasonal indices
  const dowTotals = new Array<number>(7).fill(0);
  const dowCounts = new Array<number>(7).fill(0);
  for (const pt of sorted) {
    const d = new Date(`${pt.date}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) continue;
    const dow = d.getUTCDay();
    dowTotals[dow] = (dowTotals[dow] ?? 0) + Math.max(0, pt.revenue);
    dowCounts[dow] = (dowCounts[dow] ?? 0) + 1;
  }

  const seasonalByDow = dowTotals.map((sum, dow) => {
    const cnt = dowCounts[dow] ?? 0;
    if (cnt === 0 || overallAvg <= 0) return 1;
    const rawRatio = sum / cnt / overallAvg;
    // Clamp seasonal multiplier to [0.65, 1.5] so sparse days do not explode
    return Math.max(0.65, Math.min(1.5, Number(rawRatio.toFixed(3))));
  });

  // Trend: compare second half vs first half of history
  let trendPct = 0;
  if (sorted.length >= 6) {
    const mid = Math.floor(sorted.length / 2);
    const firstAvg =
      sorted.slice(0, mid).reduce((s, p) => s + Math.max(0, p.revenue), 0) / mid;
    const secondAvg =
      sorted.slice(mid).reduce((s, p) => s + Math.max(0, p.revenue), 0) /
      (sorted.length - mid);
    if (firstAvg > 0) {
      trendPct = Number((((secondAvg - firstAvg) / firstAvg) * 100).toFixed(1));
    }
  }

  const lastDateStr =
    params.startDate ??
    (sorted.length > 0
      ? sorted[sorted.length - 1]!.date
      : new Date().toISOString().slice(0, 10));
  const anchor = new Date(`${lastDateStr}T00:00:00Z`);

  const points: ForecastPoint[] = [];
  let totalExpectedRevenue = 0;

  for (let i = 1; i <= horizon; i += 1) {
    const target = new Date(anchor.getTime() + i * 86400_000);
    const dateStr = target.toISOString().slice(0, 10);
    const dow = target.getUTCDay();
    const factor = seasonalByDow[dow] ?? 1;
    const expectedRevenue = Math.max(0, Math.round(wmaBaseline * factor));
    totalExpectedRevenue += expectedRevenue;

    points.push({
      date: dateStr,
      dayOfWeekLabel: DOW_LABELS[dow] ?? "",
      expectedRevenue,
      lowRevenue: Math.round(expectedRevenue * 0.85),
      highRevenue: Math.round(expectedRevenue * 1.15),
      seasonalFactor: factor,
    });
  }

  return {
    points,
    totalExpectedRevenue,
    dailyBaseline: Math.round(wmaBaseline),
    trendPct,
  };
}

export type IngredientConsumptionInput = {
  materialId: string;
  materialName: string;
  unit: string;
  currentStock: number;
  minThreshold: number;
  consumedInWindow: number;
  lookbackDays: number;
};

export type IngredientForecastResult = {
  materialId: string;
  materialName: string;
  unit: string;
  currentStock: number;
  minThreshold: number;
  dailyConsumption: number;
  daysOfSupply: number | null;
  projected7dUsage: number;
  suggestedReorderQty: number;
  severity: "CRITICAL" | "WARNING" | "OK";
};

export function forecastIngredientConsumption(
  items: readonly IngredientConsumptionInput[],
): IngredientForecastResult[] {
  return items
    .map((item) => {
      const days = Math.max(1, item.lookbackDays);
      const current = Math.max(0, item.currentStock);
      const consumed = Math.max(0, item.consumedInWindow);
      const dailyConsumption = Number((consumed / days).toFixed(3));
      const daysOfSupply =
        dailyConsumption > 0 ? Number((current / dailyConsumption).toFixed(1)) : null;
      const projected7dUsage = Number((dailyConsumption * 7).toFixed(2));
      const targetBuffer = Math.max(item.minThreshold, dailyConsumption * 7);
      const suggestedReorderQty =
        current < targetBuffer ? Number((targetBuffer - current).toFixed(2)) : 0;

      let severity: "CRITICAL" | "WARNING" | "OK" = "OK";
      if (
        current <= item.minThreshold ||
        (daysOfSupply !== null && daysOfSupply <= 3)
      ) {
        severity = "CRITICAL";
      } else if (daysOfSupply !== null && daysOfSupply <= 7) {
        severity = "WARNING";
      }

      return {
        materialId: item.materialId,
        materialName: item.materialName,
        unit: item.unit,
        currentStock: current,
        minThreshold: item.minThreshold,
        dailyConsumption,
        daysOfSupply,
        projected7dUsage,
        suggestedReorderQty,
        severity,
      };
    })
    .sort((a, b) => {
      const rank = { CRITICAL: 0, WARNING: 1, OK: 2 } as const;
      return rank[a.severity] - rank[b.severity];
    });
}

export type MenuEngineeringInput = {
  productId: string;
  name: string;
  categoryName: string;
  qtySold: number;
  revenue: number;
  cogs: number;
};

export type MenuQuadrant = "STAR" | "PLOWHORSE" | "PUZZLE" | "DOG";

export type MenuEngineeringItem = MenuEngineeringInput & {
  grossProfit: number;
  unitMargin: number;
  marginPct: number;
  popularityPct: number;
  quadrant: MenuQuadrant;
};

export function classifyMenuEngineering(
  items: readonly MenuEngineeringInput[],
): {
  items: MenuEngineeringItem[];
  avgPopularityPct: number;
  avgUnitMargin: number;
} {
  if (items.length === 0) {
    return { items: [], avgPopularityPct: 0, avgUnitMargin: 0 };
  }

  const totalQty = items.reduce((s, i) => s + Math.max(0, i.qtySold), 0);
  const totalProfit = items.reduce((s, i) => s + (i.revenue - i.cogs), 0);

  // Standard Kasavana-Smith Menu Engineering thresholds:
  // Popularity benchmark = 70% of equal share (100% / N * 0.7)
  const avgPopularityPct = Number(((100 / items.length) * 0.7).toFixed(2));
  const avgUnitMargin = totalQty > 0 ? Math.round(totalProfit / totalQty) : 0;

  const classified: MenuEngineeringItem[] = items.map((item) => {
    const qty = Math.max(0, item.qtySold);
    const grossProfit = Math.round(item.revenue - item.cogs);
    const unitMargin = qty > 0 ? Math.round(grossProfit / qty) : 0;
    const marginPct =
      item.revenue > 0 ? Number(((grossProfit / item.revenue) * 100).toFixed(1)) : 0;
    const popularityPct =
      totalQty > 0 ? Number(((qty / totalQty) * 100).toFixed(2)) : 0;

    const highPop = popularityPct >= avgPopularityPct;
    const highMargin = unitMargin >= avgUnitMargin;

    let quadrant: MenuQuadrant;
    if (highPop && highMargin) quadrant = "STAR";
    else if (highPop && !highMargin) quadrant = "PLOWHORSE";
    else if (!highPop && highMargin) quadrant = "PUZZLE";
    else quadrant = "DOG";

    return {
      ...item,
      grossProfit,
      unitMargin,
      marginPct,
      popularityPct,
      quadrant,
    };
  });

  return { items: classified, avgPopularityPct, avgUnitMargin };
}

export type RfmCustomerInput = {
  customerId: string;
  name: string;
  phone: string;
  group: string;
  orderCount: number;
  totalSpent: number;
  lastOrderAt: Date | null;
};

export type RfmSegment = "CHAMPION" | "LOYAL" | "PROMISING" | "AT_RISK" | "NEW";

export type RfmCustomerResult = RfmCustomerInput & {
  recencyDays: number | null;
  rScore: number;
  fScore: number;
  mScore: number;
  segment: RfmSegment;
};

export function computeCustomerRfm(
  customers: readonly RfmCustomerInput[],
  now: Date = new Date(),
): RfmCustomerResult[] {
  return customers.map((c) => {
    const recencyDays = c.lastOrderAt
      ? Math.max(0, Math.floor((now.getTime() - c.lastOrderAt.getTime()) / 86400_000))
      : null;

    const rScore =
      recencyDays === null
        ? 1
        : recencyDays <= 7
          ? 5
          : recencyDays <= 21
            ? 4
            : recencyDays <= 45
              ? 3
              : recencyDays <= 90
                ? 2
                : 1;

    const fScore =
      c.orderCount >= 12
        ? 5
        : c.orderCount >= 7
          ? 4
          : c.orderCount >= 4
            ? 3
            : c.orderCount >= 2
              ? 2
              : 1;

    const mScore =
      c.totalSpent >= 10_000_000
        ? 5
        : c.totalSpent >= 4_000_000
          ? 4
          : c.totalSpent >= 1_500_000
            ? 3
            : c.totalSpent >= 500_000
              ? 2
              : 1;

    let segment: RfmSegment = "NEW";
    if (rScore >= 4 && fScore >= 4 && mScore >= 4) segment = "CHAMPION";
    else if (fScore >= 3 && rScore >= 3) segment = "LOYAL";
    else if (rScore <= 2 && c.orderCount >= 2) segment = "AT_RISK";
    else if (rScore >= 4 && c.orderCount <= 2) segment = "PROMISING";

    return {
      ...c,
      recencyDays,
      rScore,
      fScore,
      mScore,
      segment,
    };
  });
}
