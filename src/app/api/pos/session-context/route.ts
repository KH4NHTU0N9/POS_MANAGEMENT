import { ShiftStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { listPermissions } from "@/lib/auth/rbac";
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

