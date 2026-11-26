import { OrderStatus, PayStatus, type Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { signQrSession, verifyQrSession } from "@/lib/auth/qr-token";
import { mapPrismaError } from "@/lib/http";
import {
  loadMenuProducts,
  ORDER_FULL_INCLUDE,
  resolveBranchPricingSettings,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const RECENT_PAID_WINDOW_MS = 2 * 60 * 60 * 1000; // 2 hours
const UuidSchema = z.string().uuid();

type FullOrderRow = Prisma.OrderGetPayload<{ include: typeof ORDER_FULL_INCLUDE }>;

function isQrStaffApprovalEnabled(
  setting: { value: string; enabled: boolean } | undefined,
): boolean {
  if (!setting || !setting.enabled) return false;
  const val = setting.value.trim().toLowerCase();
  return val === "true" || val === "1" || val === "yes" || val === "bật";
}

function serializePublicOrder(order: FullOrderRow) {
  const serialized = serializeOrder({ ...order, customer: null });
  return {
    ...serialized,
    userId: null,
    customerId: null,
    customer: null,
  };
}

