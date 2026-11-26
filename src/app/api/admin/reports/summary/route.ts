import { Prisma, Role, SaleChannel } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getVnDateKey, getVnRangeStart, toNumber } from "@/lib/format";
import {
  handleAdminApiError,
  parseRangeParam,
  parseTake,
  resolveScopedBranchId,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const VN_TIMEZONE = "Asia/Ho_Chi_Minh";
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const NEAR_EXPIRY_DAYS = 14;

function parseChannelFilter(raw: string | null): SaleChannel | "ALL" | null {
  if (!raw) return "ALL";
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "Tất cả") return "ALL";
  if (trimmed === "Tại quán") return SaleChannel.DINE_IN;
  if (trimmed === "Mang đi") return SaleChannel.TAKE_AWAY;
  if (trimmed === "Giao hàng") return SaleChannel.DELIVERY;

  const upper = trimmed.toUpperCase();
  if (upper === "ALL") return "ALL";
  if (upper === SaleChannel.DINE_IN) return SaleChannel.DINE_IN;
  if (upper === SaleChannel.TAKE_AWAY) return SaleChannel.TAKE_AWAY;
  if (upper === SaleChannel.DELIVERY) return SaleChannel.DELIVERY;
  return null;
}

type SummaryOrderRow = {
  totalOrders: number;
  paidOrders: number;
  unpaidOrders: number;
  partialOrders: number;
  revenue: number;
  totalDebt: number;
};

type TopItemRow = {
  productId: string;
  name: string;
  qty: number;
  amount: number;
};

type PaymentMixRow = {
  method: string;
  count: number;
  amount: number;
};

type ChannelMixRow = {
  channel: string;
  orders: number;
  revenue: number;
};

type DayBucketRow = {
  dateKey: string;
  orders: number;
  revenue: number;
};

type CogsRow = {
  cogs: number;
};

type ShiftVarianceRow = {
  totalVariance: number;
  varianceShiftCount: number;
  closedShiftCount: number;
};

type CountRow = {
  cnt: number;
};

type FraudCountRow = {
  printAnomalies: number;
  postSendVoids: number;
  noSaleDrawer: number;
};

