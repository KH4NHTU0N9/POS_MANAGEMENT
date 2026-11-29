import { describe, expect, it } from "vitest";
import {
  classifyMenuEngineering,
  computeCustomerRfm,
  forecastIngredientConsumption,
  forecastRevenueSeries,
} from "./forecast";

describe("Analytics & Forecasting Engine", () => {
  it("forecasts revenue series with seasonal indices and trend", () => {
    const history = Array.from({ length: 14 }, (_, i) => ({
      date: `2026-11-${String(i + 1).padStart(2, "0")}`,
      revenue: 2_000_000 + i * 100_000,
    }));
    const res = forecastRevenueSeries({
      historyByDate: history,
      horizonDays: 7,
      startDate: "2026-11-14",
    });
    expect(res.points).toHaveLength(7);
    expect(res.dailyBaseline).toBeGreaterThan(2_500_000);
    expect(res.trendPct).toBeGreaterThan(0);
    expect(res.totalExpectedRevenue).toBeGreaterThan(0);
  });

  it("predicts Days of Supply and reorder quantities for BOM materials", () => {
    const forecasts = forecastIngredientConsumption([
      {
        materialId: "m1",
        materialName: "Cà phê hạt",
        unit: "g",
        currentStock: 1000,
        minThreshold: 500,
        consumedInWindow: 7000,
        lookbackDays: 14,
      },
      {
        materialId: "m2",
        materialName: "Đường",
        unit: "g",
        currentStock: 10000,
        minThreshold: 500,
        consumedInWindow: 1400,
        lookbackDays: 14,
      },
    ]);
    const coffee = forecasts.find((f) => f.materialId === "m1")!;
    expect(coffee.dailyConsumption).toBe(500);
    expect(coffee.daysOfSupply).toBe(2);
    expect(coffee.severity).toBe("CRITICAL");
    expect(coffee.suggestedReorderQty).toBe(2500);
  });

  it("classifies Menu Engineering quadrants and RFM customer segments", () => {
    const menu = classifyMenuEngineering([
      { productId: "p1", name: "Steak", categoryName: "Food", qtySold: 100, revenue: 20_000_000, cogs: 8_000_000 },
      { productId: "p2", name: "Nước suối", categoryName: "Drink", qtySold: 120, revenue: 1_800_000, cogs: 1_200_000 },
      { productId: "p3", name: "Rượu vang", categoryName: "Drink", qtySold: 10, revenue: 5_000_000, cogs: 2_000_000 },
      { productId: "p4", name: "Món phụ", categoryName: "Food", qtySold: 5, revenue: 150_000, cogs: 120_000 },
    ]);
    expect(menu.items.find((i) => i.productId === "p1")?.quadrant).toBe("STAR");
    expect(menu.items.find((i) => i.productId === "p2")?.quadrant).toBe("PLOWHORSE");
    expect(menu.items.find((i) => i.productId === "p3")?.quadrant).toBe("PUZZLE");
    expect(menu.items.find((i) => i.productId === "p4")?.quadrant).toBe("DOG");

    const now = new Date("2026-11-29T00:00:00Z");
    const rfm = computeCustomerRfm(
      [
        {
          customerId: "c1",
          name: "VIP",
          phone: "0901",
          group: "VIP",
          orderCount: 15,
          totalSpent: 12_000_000,
          lastOrderAt: new Date("2026-11-27T00:00:00Z"),
        },
        {
          customerId: "c2",
          name: "Lâu chưa quay lại",
          phone: "0902",
          group: "Thường",
          orderCount: 3,
          totalSpent: 900_000,
          lastOrderAt: new Date("2026-08-01T00:00:00Z"),
        },
      ],
      now,
    );
    expect(rfm[0]?.segment).toBe("CHAMPION");
    expect(rfm[1]?.segment).toBe("AT_RISK");
  });
});
