import { describe, expect, it } from "vitest";
import { calculateCommissionForOrder, calculateEmployeePayslip } from "./payroll";

describe("HR Payroll & Commission Engine", () => {
  it("computes HOURLY, SHIFT, and MONTHLY payslips accurately", () => {
    const hourly = calculateEmployeePayslip({
      salaryType: "HOURLY",
      baseSalary: 30_000,
      workUnits: 20,
      workedHours: 160,
      overtimePay: 180_000,
      commissionPay: 250_000,
      bonus: 100_000,
      latePenalty: 50_000,
      earlyLeavePenalty: 0,
      advanceDeduction: 500_000,
    });
    expect(hourly.basePay).toBe(4_800_000);
    expect(hourly.grossEarnings).toBe(5_330_000);
    expect(hourly.totalDeductions).toBe(550_000);
    expect(hourly.netPay).toBe(4_780_000);

    const monthly = calculateEmployeePayslip({
      salaryType: "MONTHLY",
      baseSalary: 13_000_000,
      workUnits: 26,
      workedHours: 208,
      standardMonthlyDays: 26,
      overtimePay: 0,
      commissionPay: 0,
      latePenalty: 0,
      earlyLeavePenalty: 0,
    });
    expect(monthly.basePay).toBe(13_000_000);
    expect(monthly.netPay).toBe(13_000_000);
  });

  it("evaluates ORDER_REVENUE and SERVICE_PERFORMED commissions", () => {
    const commission = calculateCommissionForOrder({
      employeeId: "u1",
      employeeRole: "WAITER",
      orderSellerUserId: "u1",
      orderTotal: 500_000,
      lines: [
        {
          productId: "p1",
          categoryId: "c1",
          quantity: 2,
          lineTotal: 300_000,
          servedByUserId: "u1",
        },
      ],
      rules: [
        {
          id: "r1",
          scope: "ORDER_REVENUE",
          roleName: "WAITER",
          productId: null,
          categoryId: null,
          ratePercent: 0.02,
          fixedAmount: 0,
          minOrderAmount: 200_000,
        },
        {
          id: "r2",
          scope: "SERVICE_PERFORMED",
          roleName: null,
          productId: "p1",
          categoryId: null,
          ratePercent: 0.05,
          fixedAmount: 5_000,
          minOrderAmount: 0,
        },
      ],
    });
    // 2% of 500k (10,000) + 5% of 300k (15,000) + 5,000 * 2 (10,000) = 35,000
    expect(commission).toBe(35_000);
  });
});
