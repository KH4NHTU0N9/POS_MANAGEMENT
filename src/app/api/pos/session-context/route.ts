import { ShiftStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { listPermissionsAsync } from "@/lib/auth/rbac";
import { isPromotionAutoApply } from "@/lib/enterprise/promotions";
import { toNumber } from "@/lib/format";
import { mapPrismaError } from "@/lib/http";
import { requirePosPermission } from "@/lib/pos/auth";
import { posError, posSuccess } from "@/lib/pos/http";
import {
  loadActiveBranchPromotionsInTx,
  resolveBranchPricingSettings,
} from "@/lib/pos/order-pricing";

export const runtime = "nodejs";

function parseBoolSetting(
  map: Map<string, { value: string; enabled: boolean }>,
  keys: string[],
  fallback: boolean,
): boolean {
  for (const key of keys) {
    const entry = map.get(key);
    if (!entry) continue;
    if (!entry.enabled) return false;
    const val = entry.value.trim().toLowerCase();
    if (val === "true" || val === "1" || val === "yes" || val === "bật") return true;
    if (val === "false" || val === "0" || val === "no" || val === "tắt") return false;
  }
  return fallback;
}

function parseStringSetting(
  map: Map<string, { value: string; enabled: boolean }>,
  keys: string[],
  fallback: string,
): string {
  for (const key of keys) {
    const entry = map.get(key);
    if (entry && entry.enabled && entry.value.trim().length > 0) {
      return entry.value.trim();
    }
  }
  return fallback;
}

function parseNumberSetting(
  map: Map<string, { value: string; enabled: boolean }>,
  keys: string[],
  fallback: number,
): number {
  for (const key of keys) {
    const entry = map.get(key);
    if (entry && entry.enabled) {
      const n = toNumber(entry.value, Number.NaN);
      if (Number.isFinite(n)) return n;
    }
  }
  return fallback;
}

export async function GET() {
  try {
    const authResult = await requirePosPermission("order.read");
    if (!authResult.ok) return authResult.response;
    const auth = authResult.auth;

    const [branch, branchSettings, promotions, rawVoidReasons, activeShiftRow] = await Promise.all([
      prisma.branch.findUnique({
        where: { id: auth.branchId },
        select: {
          id: true,
          regionId: true,
          name: true,
          timezone: true,
          currency: true,
          taxRate: true,
          serviceChargeRate: true,
        },
      }),
      prisma.branchSetting.findMany({
        where: { branchId: auth.branchId },
        select: { key: true, group: true, name: true, value: true, enabled: true },
      }),
      loadActiveBranchPromotionsInTx(prisma, auth.branchId),
      prisma.voidReason.findMany({
        where: {
          isActive: true,
          OR: [{ branchId: auth.branchId }, { branchId: null }],
        },
        orderBy: [{ code: "asc" }],
        select: {
          id: true,
          branchId: true,
          code: true,
          label: true,
          restoresInventory: true,
          requiresManagerPin: true,
        },
      }),
      // Blind-close rule: NEVER select expectedCash on OPEN shifts
      prisma.shift.findFirst({
        where: {
          branchId: auth.branchId,
          status: ShiftStatus.OPEN,
        },
        orderBy: { openedAt: "desc" },
        select: {
          id: true,
          status: true,
          openingFloat: true,
          openedAt: true,
          openedByUserId: true,
          notes: true,
          openedBy: {
            select: {
              id: true,
              name: true,
              phone: true,
            },
          },
        },
      }),
    ]);

    if (!branch) return posError("NOT_FOUND", "Branch not found", 404);

    const taxRuleRows = await prisma.taxRule.findMany({
      where: { regionId: branch.regionId },
      select: { taxCategoryId: true, rate: true },
    });

    const taxRules: Record<string, number> = {};
    for (const row of taxRuleRows) {
      taxRules[row.taxCategoryId] = toNumber(row.rate, 0);
    }

    const settingMap = new Map(
      branchSettings.map((s) => [s.key, { value: s.value, enabled: s.enabled }]),
    );

    const pricingSettings = resolveBranchPricingSettings(branch, branchSettings);
    const rawVatPct = parseNumberSetting(
      settingMap,
      ["tax.vat_rate", "vat_rate"],
      pricingSettings.branchTaxRate * 100,
    );
    const vatRate = rawVatPct > 1 ? rawVatPct / 100 : rawVatPct;

    // Deduplicate void reasons by code (branch-specific overrides global)
    const voidReasonByCode = new Map<string, (typeof rawVoidReasons)[number]>();
    for (const reason of rawVoidReasons) {
      const existing = voidReasonByCode.get(reason.code);
      if (!existing || (existing.branchId === null && reason.branchId === auth.branchId)) {
        voidReasonByCode.set(reason.code, reason);
      }
    }
    const voidReasons = [...voidReasonByCode.values()].sort((a, b) => a.code.localeCompare(b.code));

    const activePromotions = promotions.map((promo) => ({
      id: promo.id,
      code: promo.code,
      name: promo.name,
      scope: promo.scope,
      discountType: promo.discountType,
      discountValue: toNumber(promo.discountValue, 0),
      stackingRule: promo.stackingRule,
      priority: promo.priority,
      startDate: promo.startDate,
      endDate: promo.endDate,
      autoApply: isPromotionAutoApply(promo),
      rules: promo.rules,
    }));

    const activeShift = activeShiftRow
      ? {
          id: activeShiftRow.id,
          status: activeShiftRow.status,
          openingFloat: toNumber(activeShiftRow.openingFloat, 0),
          openedAt: activeShiftRow.openedAt,
          openedByUserId: activeShiftRow.openedByUserId,
          openedBy: activeShiftRow.openedBy,
          notes: activeShiftRow.notes ?? null,
        }
      : null;

    const userPermissions = await listPermissionsAsync(auth.role);

    return posSuccess({
      branch: {
        id: branch.id,
        name: branch.name,
        timezone: branch.timezone,
        currency: branch.currency,
        taxRate: pricingSettings.branchTaxRate,
        serviceChargeRate: pricingSettings.serviceChargeRate,
      },
      user: {
        id: auth.userId,
        role: auth.role,
        permissions: userPermissions,
      },
      settings: {
        taxInclusive: pricingSettings.taxInclusive,
        vatMode: pricingSettings.taxInclusive
          ? "INCLUSIVE"
          : parseStringSetting(settingMap, ["tax.vat_mode", "vat_mode"], "EXCLUSIVE"),
        vatRate,
        serviceChargeRate: pricingSettings.serviceChargeRate,
        serviceChargeTaxRate: pricingSettings.serviceChargeTaxRate,
        qrRequireStaffApproval: parseBoolSetting(settingMap, ["qr.require_staff_approval"], true),
        maxPreBillPrints: Math.max(
          1,
          Math.round(parseNumberSetting(settingMap, ["bill.max_pre_bill_prints"], 2)),
        ),
        discountOverrideThresholdPct: pricingSettings.discountOverrideThresholdPct,
        roundingMode: parseStringSetting(
          settingMap,
          ["pos.rounding_mode", "rounding_mode"],
          "HALF_UP",
        ),
        roundingUnit: Math.max(
          1,
          Math.round(parseNumberSetting(settingMap, ["pos.rounding_unit", "rounding_unit"], 1)),
        ),
        allowMixedPayment: parseBoolSetting(
          settingMap,
          ["pos.allow_mixed_payment", "allow_mixed_payment"],
          true,
        ),
        autoCloseOnQrPaid: parseBoolSetting(
          settingMap,
          ["pos.auto_close_on_qr_paid", "auto_close_on_qr_paid"],
          false,
        ),
        autoKds: parseBoolSetting(settingMap, ["printer.auto_kds", "auto_kds"], true),
        allowNegativeStock: parseBoolSetting(
          settingMap,
          ["allow_negative_stock", "inventory.allow_negative"],
          false,
        ),
      },
      taxRules,
      activePromotions,
      voidReasons,
      activeShift,
    });
  } catch (error) {
    return mapPrismaError(error, "GET /api/pos/session-context");
  }
}
