export type SalaryTypeValue = "HOURLY" | "SHIFT" | "DAILY" | "MONTHLY";

export type PayslipCalculationInput = {
  salaryType: SalaryTypeValue;
  baseSalary: number;
  workUnits: number;
  workedHours: number;
  standardMonthlyDays?: number;
  overtimePay: number;
  commissionPay: number;
  bonus?: number;
  latePenalty: number;
  earlyLeavePenalty: number;
  advanceDeduction?: number;
  otherDeductions?: number;
};

export type PayslipCalculationResult = {
  basePay: number;
  grossEarnings: number;
  totalDeductions: number;
  netPay: number;
};

export function calculateEmployeePayslip(
  input: PayslipCalculationInput,
): PayslipCalculationResult {
  const baseSalary = Math.max(0, Math.round(input.baseSalary));
  const workUnits = Math.max(0, input.workUnits);
  const workedHours = Math.max(0, input.workedHours);
  const standardDays = Math.max(1, input.standardMonthlyDays ?? 26);

  let basePay = 0;
  switch (input.salaryType) {
    case "HOURLY":
      basePay = Math.round(workedHours * baseSalary);
      break;
    case "SHIFT":
    case "DAILY":
      basePay = Math.round(workUnits * baseSalary);
      break;
    case "MONTHLY":
    default:
      basePay = workUnits > 0 ? Math.round((workUnits / standardDays) * baseSalary) : 0;
      break;
  }

  const grossEarnings =
    basePay +
    Math.max(0, Math.round(input.overtimePay)) +
    Math.max(0, Math.round(input.commissionPay)) +
    Math.max(0, Math.round(input.bonus ?? 0));

  const totalDeductions =
    Math.max(0, Math.round(input.latePenalty)) +
    Math.max(0, Math.round(input.earlyLeavePenalty)) +
    Math.max(0, Math.round(input.advanceDeduction ?? 0)) +
    Math.max(0, Math.round(input.otherDeductions ?? 0));

  const netPay = Math.max(0, grossEarnings - totalDeductions);
  return {
    basePay,
    grossEarnings,
    totalDeductions,
    netPay,
  };
}

export type CommissionRuleInput = {
  id: string;
  scope: "ORDER_REVENUE" | "PRODUCT_ITEM" | "SERVICE_PERFORMED";
  roleName: string | null;
  productId: string | null;
  categoryId: string | null;
  ratePercent: number; // 0..100 or 0..1? stored as Decimal(6,4) -> handle <= 1 vs > 1 safely
  fixedAmount: number;
  minOrderAmount: number;
};

export type CommissionOrderLineInput = {
  productId: string;
  categoryId: string;
  quantity: number;
  lineTotal: number;
  servedByUserId: string | null;
};

export function normalizeCommissionRate(rawRate: number): number {
  if (!Number.isFinite(rawRate) || rawRate <= 0) return 0;
  // Values > 1 are treated as percentage (e.g. 5 => 5%), <= 1 as ratio (0.05 => 5%)
  return rawRate > 1 ? Math.min(1, rawRate / 100) : rawRate;
}

export function calculateCommissionForOrder(params: {
  employeeId: string;
  employeeRole: string;
  orderSellerUserId: string | null;
  orderTotal: number;
  lines: readonly CommissionOrderLineInput[];
  rules: readonly CommissionRuleInput[];
}): number {
  let totalCommission = 0;

  for (const rule of params.rules) {
    if (rule.roleName && rule.roleName !== params.employeeRole) {
      continue;
    }
    const rate = normalizeCommissionRate(rule.ratePercent);

    if (rule.scope === "ORDER_REVENUE") {
      if (params.orderSellerUserId === params.employeeId && params.orderTotal >= rule.minOrderAmount) {
        totalCommission += Math.round(params.orderTotal * rate) + Math.max(0, rule.fixedAmount);
      }
      continue;
    }

    for (const line of params.lines) {
      const matchedActor =
        rule.scope === "SERVICE_PERFORMED"
          ? line.servedByUserId === params.employeeId
          : params.orderSellerUserId === params.employeeId || line.servedByUserId === params.employeeId;
      if (!matchedActor) continue;
      if (rule.productId && rule.productId !== line.productId) continue;
      if (rule.categoryId && rule.categoryId !== line.categoryId) continue;

      totalCommission +=
        Math.round(line.lineTotal * rate) +
        Math.round(Math.max(0, rule.fixedAmount) * Math.max(1, line.quantity));
    }
  }

  return Math.max(0, Math.round(totalCommission));
}
