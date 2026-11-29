import crypto from "node:crypto";
import { Prisma, VoucherCodeStatus, type PrismaClient } from "@prisma/client";
import { PromotionCodeError, normalizePromoCode } from "@/lib/enterprise/promotions";

export type VoucherDb = Prisma.TransactionClient | PrismaClient;

export type VoucherDiscountEvaluation = {
  valid: boolean;
  discountAmount: number;
  reason?: string;
};

export function evaluateVoucherDiscount(params: {
  subtotal: number;
  discountType: string;
  discountValue: number;
  maxDiscount?: number | null;
  minOrderAmount?: number | null;
}): VoucherDiscountEvaluation {
  const subtotal = Math.max(0, Math.round(params.subtotal));
  const minOrder = Math.max(0, Math.round(params.minOrderAmount ?? 0));

  if (subtotal < minOrder) {
    return {
      valid: false,
      discountAmount: 0,
      reason: `Đơn hàng cần tối thiểu ${minOrder.toLocaleString("vi-VN")}đ để áp dụng voucher`,
    };
  }

  if (subtotal === 0) {
    return { valid: true, discountAmount: 0 };
  }

  const normalizedType = params.discountType.trim().toUpperCase();
  const value = Math.max(0, params.discountValue);
  let discountAmount = 0;

  if (normalizedType === "PERCENT") {
    const pct = Math.min(100, value);
    discountAmount = Math.round((subtotal * pct) / 100);
    if (params.maxDiscount !== null && params.maxDiscount !== undefined && params.maxDiscount > 0) {
      discountAmount = Math.min(discountAmount, Math.round(params.maxDiscount));
    }
  } else {
    discountAmount = Math.round(value);
  }

  discountAmount = Math.max(0, Math.min(subtotal, discountAmount));
  return { valid: true, discountAmount };
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function sanitizeVoucherPrefix(raw: string): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "");
  return cleaned.slice(0, 12) || "VC";
}

export function generateVoucherCodeStrings(params: {
  prefix: string;
  count: number;
  suffixLength?: number;
  existingCodes?: ReadonlySet<string>;
}): string[] {
  const safePrefix = sanitizeVoucherPrefix(params.prefix);
  const count = Math.max(1, Math.min(500, Math.trunc(params.count)));
  const suffixLength = Math.max(4, Math.min(12, Math.trunc(params.suffixLength ?? 6)));
  const seen = new Set<string>(params.existingCodes ?? []);
  const generated: string[] = [];

  let attempts = 0;
  const maxAttempts = count * 20 + 100;

  while (generated.length < count && attempts < maxAttempts) {
    attempts += 1;
    const bytes = crypto.randomBytes(suffixLength);
    let suffix = "";
    for (let i = 0; i < suffixLength; i += 1) {
      suffix += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length]!;
    }
    const candidate = `${safePrefix}-${suffix}`;
    if (!seen.has(candidate)) {
      seen.add(candidate);
      generated.push(candidate);
    }
  }

  if (generated.length < count) {
    throw new Error("Không thể sinh đủ mã voucher duy nhất, vui lòng thử prefix hoặc độ dài khác");
  }

  return generated;
}

export type ResolvedVoucher = {
  voucherCodeId: string;
  batchId: string;
  batchName: string;
  code: string;
  discountType: string;
  discountValue: number;
  discountAmount: number;
  usageLimitPerCode: number;
  usedCount: number;
};

export async function resolveVoucherInTx(
  tx: VoucherDb,
  params: {
    code: string;
    branchId: string;
    customerTier?: string | null;
    subtotal: number;
    now?: Date;
    strict?: boolean;
  },
): Promise<ResolvedVoucher | null> {
  const normalizedCode = normalizePromoCode(params.code);
  if (!normalizedCode) return null;
  if (!tx?.voucherCode?.findUnique) return null;
  const now = params.now ?? new Date();

  const row = await tx.voucherCode.findUnique({
    where: { code: normalizedCode },
    include: {
      batch: {
        select: {
          id: true,
          name: true,
          branchId: true,
          discountType: true,
          discountValue: true,
          maxDiscount: true,
          minOrderAmount: true,
          usageLimitPerCode: true,
          targetGroup: true,
          startAt: true,
          endAt: true,
          isActive: true,
        },
      },
    },
  });

  if (!row) {
    return null;
  }

  const reject = (message: string): null => {
    if (params.strict) {
      throw new PromotionCodeError(message, normalizedCode);
    }
    return null;
  };

  if (row.status === VoucherCodeStatus.DISABLED) {
    return reject(`Mã voucher "${normalizedCode}" đã bị vô hiệu hóa`);
  }
  if (row.status === VoucherCodeStatus.EXPIRED) {
    return reject(`Mã voucher "${normalizedCode}" đã hết hạn`);
  }
  if (!row.batch.isActive) {
    return reject(`Đợt phát hành voucher "${row.batch.name}" đang tạm dừng`);
  }
  if (row.batch.branchId && row.batch.branchId !== params.branchId) {
    return reject(`Mã voucher "${normalizedCode}" không áp dụng tại chi nhánh này`);
  }
  if (row.batch.startAt.getTime() > now.getTime()) {
    return reject(`Mã voucher "${normalizedCode}" chưa đến thời gian hiệu lực`);
  }
  if (row.batch.endAt && row.batch.endAt.getTime() < now.getTime()) {
    return reject(`Mã voucher "${normalizedCode}" đã hết hạn sử dụng`);
  }
  if (row.usedCount >= row.batch.usageLimitPerCode || row.status === VoucherCodeStatus.REDEEMED) {
    return reject(`Mã voucher "${normalizedCode}" đã được sử dụng hết lượt`);
  }
  if (row.batch.targetGroup && row.batch.targetGroup.trim().length > 0) {
    const reqGroup = row.batch.targetGroup.trim().toLowerCase();
    const curGroup = (params.customerTier ?? "").trim().toLowerCase();
    if (!curGroup || curGroup !== reqGroup) {
      return reject(
        `Mã voucher "${normalizedCode}" chỉ áp dụng cho nhóm khách "${row.batch.targetGroup}"`,
      );
    }
  }

  const evalResult = evaluateVoucherDiscount({
    subtotal: params.subtotal,
    discountType: row.batch.discountType,
    discountValue: row.batch.discountValue,
    maxDiscount: row.batch.maxDiscount,
    minOrderAmount: row.batch.minOrderAmount,
  });

  if (!evalResult.valid) {
    return reject(evalResult.reason ?? `Mã voucher "${normalizedCode}" chưa đủ điều kiện áp dụng`);
  }

  return {
    voucherCodeId: row.id,
    batchId: row.batch.id,
    batchName: row.batch.name,
    code: row.code,
    discountType: row.batch.discountType,
    discountValue: row.batch.discountValue,
    discountAmount: evalResult.discountAmount,
    usageLimitPerCode: row.batch.usageLimitPerCode,
    usedCount: row.usedCount,
  };
}

export async function redeemVoucherCodeInTx(
  tx: Prisma.TransactionClient,
  params: {
    code: string;
    branchId: string;
    orderId: string;
    customerId?: string | null;
    customerTier?: string | null;
    subtotal: number;
    now?: Date;
  },
): Promise<ResolvedVoucher | null> {
  const normalizedCode = normalizePromoCode(params.code);
  if (!normalizedCode) return null;

  // Lock row FOR UPDATE to guarantee atomic single-use / capped-use redemption under concurrency
  const locked = await tx.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT "id" FROM "VoucherCode" WHERE "code" = ${normalizedCode} FOR UPDATE`,
  );
  if (locked.length === 0) {
    return null;
  }

  const resolved = await resolveVoucherInTx(tx, {
    code: normalizedCode,
    branchId: params.branchId,
    customerTier: params.customerTier,
    subtotal: params.subtotal,
    now: params.now,
    strict: true,
  });
  if (!resolved) {
    return null;
  }

  const nextUsedCount = resolved.usedCount + 1;
  const nextStatus =
    nextUsedCount >= resolved.usageLimitPerCode
      ? VoucherCodeStatus.REDEEMED
      : VoucherCodeStatus.AVAILABLE;

  await tx.voucherCode.update({
    where: { id: resolved.voucherCodeId },
    data: {
      usedCount: nextUsedCount,
      status: nextStatus,
      redeemedAt: params.now ?? new Date(),
      orderId: params.orderId,
      customerId: params.customerId ?? null,
    },
  });

  return {
    ...resolved,
    usedCount: nextUsedCount,
  };
}
