import { ItemStatus } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildMergedOrderPricing } from "@/app/api/orders/_serialize";
import {
  calculateOrderTotals,
  calculateOrderTotalsInTx,
  PROMO_INVALID_OR_INELIGIBLE,
  PromotionCodeError,
} from "@/lib/pos/order-pricing";
import { computeOrderPricing } from "@/lib/pos/pricing";

const mocks = vi.hoisted(() => ({
  orderFindUnique: vi.fn(),
  priceBookEntryFindMany: vi.fn(),
  branchFindUnique: vi.fn(),
  branchSettingFindMany: vi.fn(),
  taxRuleFindMany: vi.fn(),
  modifierOptionFindMany: vi.fn(),
  promotionFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    order: { findUnique: mocks.orderFindUnique },
    priceBookEntry: { findMany: mocks.priceBookEntryFindMany },
    branch: { findUnique: mocks.branchFindUnique },
    branchSetting: { findMany: mocks.branchSettingFindMany },
    taxRule: { findMany: mocks.taxRuleFindMany },
    modifierOption: { findMany: mocks.modifierOptionFindMany },
    promotion: { findMany: mocks.promotionFindMany },
  },
}));

function setupDefaultBranchMocks(options?: {
  regionId?: string;
  taxRate?: number;
  serviceChargeRate?: number;
  settings?: Array<{ key: string; value: string; enabled: boolean }>;
  taxRules?: Array<{ taxCategoryId: string; rate: number }>;
  promotions?: Array<Record<string, unknown>>;
}) {
  mocks.branchFindUnique.mockResolvedValue({
    regionId: options?.regionId ?? "reg-1",
    taxRate: options?.taxRate ?? 0.08,
    serviceChargeRate: options?.serviceChargeRate ?? 0,
  });
  mocks.branchSettingFindMany.mockResolvedValue(options?.settings ?? []);
  mocks.taxRuleFindMany.mockResolvedValue(
    options?.taxRules ?? [{ taxCategoryId: "tc-food", rate: 0.08 }],
  );
  mocks.promotionFindMany.mockResolvedValue(options?.promotions ?? []);
}

