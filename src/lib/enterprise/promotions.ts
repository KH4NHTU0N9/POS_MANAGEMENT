import { z } from "zod";

const PromotionRuleSchema = z.object({
  autoApply: z.boolean().optional(),
  conditions: z
    .object({
      minCartValue: z.number().finite().min(0).optional(),
      categories: z.array(z.string().min(1)).optional(),
      customerTier: z.string().min(1).optional(),
      branchIds: z.array(z.string().min(1)).optional(),
    })
    .default({}),
  action: z.object({
    type: z.enum(["PERCENT_DISCOUNT", "FIXED_DISCOUNT"]),
    value: z.number().finite(),
    targetCategory: z.string().min(1).optional(),
  }),
});

export type PromotionRule = z.infer<typeof PromotionRuleSchema>;

export type CartItem = {
  price: number;
  quantity: number;
  product: {
    categoryId: string;
  };
};

export type PromotionCart = {
  subtotal: number;
  branchId: string;
  customerTier?: string | null;
  items: CartItem[];
};

export type PromotionLike = {
  id?: string;
  code?: string;
  name?: string;
  status?: string;
  rules: unknown;
  stackingRule?: string;
  priority?: number;
  startDate?: Date | string | null;
  endDate?: Date | string | null;
};

export type AppliedPromotion = {
  id?: string;
  code?: string;
  name?: string;
  stackingRule: "EXCLUSIVE" | "STACKABLE";
  priority: number;
  discount: number;
};

export type PromotionEvaluationResult = {
  totalDiscount: number;
  applied: AppliedPromotion[];
};

export const PROMO_INVALID_OR_INELIGIBLE = "PROMO_INVALID_OR_INELIGIBLE" as const;

export const INACTIVE_PROMOTION_STATUSES = [
  "Tạm dừng",
  "Hết hạn",
  "Đã hủy",
  "INACTIVE",
  "EXPIRED",
  "CANCELLED",
  "PAUSED",
] as const;

const INACTIVE_STATUSES = new Set<string>(INACTIVE_PROMOTION_STATUSES);

export class PromotionCodeError extends Error {
  readonly code = PROMO_INVALID_OR_INELIGIBLE;
  readonly status = 400;
  readonly promoCode?: string;

  constructor(message: string, promoCode?: string) {
    super(message);
    this.name = "PromotionCodeError";
    this.promoCode = promoCode;
  }
}

export function normalizePromoCode(code: string | null | undefined): string | null {
  if (typeof code !== "string") return null;
  const trimmed = code.trim().toUpperCase();
  return trimmed.length > 0 ? trimmed : null;
}

export function isPromotionActiveStatus(status?: string): boolean {
  if (!status) return true;
  return !INACTIVE_STATUSES.has(status);
}

export function isPromotionAutoApply(promotion: PromotionLike): boolean {
  const parsed = PromotionRuleSchema.safeParse(promotion.rules);
  return parsed.success && parsed.data.autoApply === true;
}

export function isPromotionEligibleForBranch(promotion: PromotionLike, branchId: string): boolean {
  const parsed = PromotionRuleSchema.safeParse(promotion.rules);
  if (!parsed.success) return false;
  const allowedBranches = parsed.data.conditions.branchIds;
  if (!allowedBranches || allowedBranches.length === 0) return true;
  return allowedBranches.includes(branchId);
}

function isWithinDateWindow(promotion: PromotionLike, now: Date): boolean {
  const nowMs = now.getTime();
  if (promotion.startDate) {
    const start = new Date(promotion.startDate);
    if (Number.isNaN(start.getTime()) || nowMs < start.getTime()) return false;
  }
  if (promotion.endDate) {
    const end = new Date(promotion.endDate);
    if (Number.isNaN(end.getTime()) || nowMs > end.getTime()) return false;
  }
  return true;
}

function normalizeStackingRule(rule?: string): "EXCLUSIVE" | "STACKABLE" {
  return rule?.toUpperCase() === "STACKABLE" ? "STACKABLE" : "EXCLUSIVE";
}

export function evaluatePromotion(
  cart: PromotionCart,
  promotion: PromotionLike,
  now: Date = new Date(),
): number {
  if (!Number.isFinite(cart.subtotal) || cart.subtotal <= 0) return 0;
  if (promotion.status && INACTIVE_STATUSES.has(promotion.status)) return 0;
  if (!isWithinDateWindow(promotion, now)) return 0;

  const parsed = PromotionRuleSchema.safeParse(promotion.rules);
  if (!parsed.success) return 0;

  const { conditions, action } = parsed.data;

  // 1. Check conditions
  if (conditions.minCartValue !== undefined && cart.subtotal < conditions.minCartValue) {
    return 0;
  }
  if (conditions.branchIds && conditions.branchIds.length > 0 && !conditions.branchIds.includes(cart.branchId)) {
    return 0;
  }
  if (conditions.customerTier && cart.customerTier !== conditions.customerTier) {
    return 0;
  }
  if (conditions.categories && conditions.categories.length > 0) {
    const allowedCategories = new Set(conditions.categories);
    const hasMatchingCategory = cart.items.some(
      (item) => item.quantity > 0 && allowedCategories.has(item.product.categoryId),
    );
    if (!hasMatchingCategory) return 0;
  }

  // 2. Compute target subtotal (supports targetCategory for both PERCENT_DISCOUNT and FIXED_DISCOUNT)
  const targetSubtotal = action.targetCategory
    ? cart.items
        .filter((i) => i.product.categoryId === action.targetCategory)
        .reduce((sum, i) => {
          const price = Number.isFinite(i.price) ? Math.max(0, i.price) : 0;
          const qty = Number.isFinite(i.quantity) ? Math.max(0, i.quantity) : 0;
          return sum + price * qty;
        }, 0)
    : Math.max(0, cart.subtotal);

  if (targetSubtotal <= 0) return 0;

  // 3. Apply clamped action
  if (action.type === "PERCENT_DISCOUNT") {
    const pct = Math.max(0, Math.min(100, action.value));
    return Math.min(Math.round(targetSubtotal), Math.round(targetSubtotal * (pct / 100)));
  }

  if (action.type === "FIXED_DISCOUNT") {
    const clamped = Math.max(0, Math.min(targetSubtotal, action.value));
    return Math.round(clamped);
  }

  return 0;
}

/**
 * Evaluates a set of promotions taking priority and EXCLUSIVE/STACKABLE stacking rules into account.
 */
export function evaluatePromotions(
  cart: PromotionCart,
  promotions: PromotionLike[],
  now: Date = new Date(),
): PromotionEvaluationResult {
  const maxCartDiscount = Number.isFinite(cart.subtotal) ? Math.max(0, Math.round(cart.subtotal)) : 0;
  if (maxCartDiscount <= 0 || promotions.length === 0) {
    return { totalDiscount: 0, applied: [] };
  }

  const candidates = promotions
    .map((promo) => ({
      promo,
      stackingRule: normalizeStackingRule(promo.stackingRule),
      priority: typeof promo.priority === "number" && Number.isFinite(promo.priority) ? promo.priority : 0,
      discount: evaluatePromotion(cart, promo, now),
    }))
    .filter((entry) => entry.discount > 0)
    .sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.discount - a.discount;
    });

  if (candidates.length === 0) {
    return { totalDiscount: 0, applied: [] };
  }

  const top = candidates[0]!;
  if (top.stackingRule === "EXCLUSIVE") {
    const discount = Math.min(maxCartDiscount, top.discount);
    return {
      totalDiscount: discount,
      applied: [
        {
          id: top.promo.id,
          code: top.promo.code,
          name: top.promo.name,
          stackingRule: "EXCLUSIVE",
          priority: top.priority,
          discount,
        },
      ],
    };
  }

  // Top priority promotion is STACKABLE: accumulate all STACKABLE candidates up to cart subtotal
  const applied: AppliedPromotion[] = [];
  let remaining = maxCartDiscount;
  let totalDiscount = 0;

  for (const candidate of candidates) {
    if (remaining <= 0) break;
    if (candidate.stackingRule !== "STACKABLE") continue;

    const grant = Math.min(remaining, candidate.discount);
    if (grant <= 0) continue;

    applied.push({
      id: candidate.promo.id,
      code: candidate.promo.code,
      name: candidate.promo.name,
      stackingRule: "STACKABLE",
      priority: candidate.priority,
      discount: grant,
    });
    totalDiscount += grant;
    remaining -= grant;
  }

  return { totalDiscount, applied };
}

export type OrderPromotionResolution = {
  promotionDiscount: number;
  appliedPromotions: AppliedPromotion[];
  promoCode: string | null;
};

/**
 * Resolves promotions for an order against active branch promotions.
 * - Explicit `promoCode` (case-insensitive) is matched and evaluated; when `strictPromoCode`
 *   is true and the code does not match any active/eligible promotion, throws `PromotionCodeError`
 *   with code `PROMO_INVALID_OR_INELIGIBLE`.
 * - Without `promoCode`, evaluates promotions marked `rules.autoApply === true` (or all active
 *   promotions when `autoApplyPromotions === true`).
 */
export function evaluateOrderPromotions(
  cart: PromotionCart,
  activeBranchPromotions: PromotionLike[],
  options?: {
    promoCode?: string | null;
    strictPromoCode?: boolean;
    autoApplyPromotions?: boolean;
    now?: Date;
  },
): OrderPromotionResolution {
  const now = options?.now ?? new Date();
  const normalizedCode = normalizePromoCode(options?.promoCode);
  const strict = Boolean(options?.strictPromoCode);
  const autoApplyAll = Boolean(options?.autoApplyPromotions);

  if (normalizedCode) {
    const matched = activeBranchPromotions.filter(
      (promo) => normalizePromoCode(promo.code) === normalizedCode,
    );
    if (matched.length === 0) {
      if (strict) {
        throw new PromotionCodeError(
          `Mã khuyến mại "${normalizedCode}" không tồn tại, đã hết hạn hoặc không áp dụng tại chi nhánh này.`,
          normalizedCode,
        );
      }
      return { promotionDiscount: 0, appliedPromotions: [], promoCode: null };
    }

    const matchedEval = evaluatePromotions(cart, matched, now);
    if (matchedEval.totalDiscount <= 0) {
      if (strict) {
        throw new PromotionCodeError(
          `Đơn hàng chưa đủ điều kiện áp dụng mã khuyến mại "${normalizedCode}".`,
          normalizedCode,
        );
      }
      return { promotionDiscount: 0, appliedPromotions: [], promoCode: null };
    }

    if (matchedEval.applied[0]?.stackingRule === "STACKABLE") {
      const matchedIds = new Set(matched.map((p) => p.id).filter(Boolean));
      const autoStackable = activeBranchPromotions.filter((promo) => {
        if (promo.id && matchedIds.has(promo.id)) return false;
        if (normalizePromoCode(promo.code) === normalizedCode) return false;
        if (normalizeStackingRule(promo.stackingRule) !== "STACKABLE") return false;
        return autoApplyAll || isPromotionAutoApply(promo);
      });

      if (autoStackable.length > 0) {
        const combinedEval = evaluatePromotions(cart, [...matched, ...autoStackable], now);
        return {
          promotionDiscount: combinedEval.totalDiscount,
          appliedPromotions: combinedEval.applied,
          promoCode: normalizedCode,
        };
      }
    }

    return {
      promotionDiscount: matchedEval.totalDiscount,
      appliedPromotions: matchedEval.applied,
      promoCode: normalizedCode,
    };
  }

  const autoCandidates = autoApplyAll
    ? activeBranchPromotions
    : activeBranchPromotions.filter(isPromotionAutoApply);

  if (autoCandidates.length === 0) {
    return { promotionDiscount: 0, appliedPromotions: [], promoCode: null };
  }

  const autoEval = evaluatePromotions(cart, autoCandidates, now);
  return {
    promotionDiscount: autoEval.totalDiscount,
    appliedPromotions: autoEval.applied,
    promoCode: null,
  };
}
