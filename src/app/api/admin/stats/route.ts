import { Prisma, Role } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getVnDateKey, getVnRangeStart, toNumber } from "@/lib/format";
import {
  handleAdminApiError,
  parseRangeParam,
  resolveScopedBranchId,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const VN_TIMEZONE = "Asia/Ho_Chi_Minh";
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const NEAR_EXPIRY_DAYS = 14;

type OrderAggRow = {
  orderCount: number;
  paidOrderCount: number;
  unpaidOrderCount: number;
  partialOrderCount: number;
  totalRevenue: number;
  totalDebt: number;
};

type DayBucketRow = {
  dateKey: string;
  orders: number;
  revenue: number;
};

type HourBucketRow = {
  hour: number;
  orders: number;
  revenue: number;
};

type TableCountRow = {
  totalTables: number;
  occupiedTables: number;
};

type PaymentMixRow = {
  method: string;
  count: number;
  amount: number;
};

type TopProductRow = {
  productId: string;
  name: string;
  qty: number;
  amount: number;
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

