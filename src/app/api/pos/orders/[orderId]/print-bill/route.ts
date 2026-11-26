import { BillPrintType, OverrideAction, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { OverrideError, consumeOverrideApproval } from "@/lib/auth/override";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { can } from "@/lib/auth/rbac";
import { withSerializableRetry } from "@/lib/db-retry";
import { toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { toAuditJson } from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const DEFAULT_MAX_PRE_BILL_PRINTS = 2;
const REPRINT_LIMIT = 1;

const OrderIdSchema = z.string().uuid("Mã đơn hàng không hợp lệ");

const PrintBillBodySchema = z.object({
  printType: z.enum([
    BillPrintType.PRE_BILL,
    BillPrintType.RECEIPT,
    BillPrintType.REPRINT,
    BillPrintType.KITCHEN_VOID,
  ]),
  expectedVersion: z.number().int().min(0).optional(),
  hasUnsavedDraftChanges: z.boolean().optional(),
  overrideToken: z.string().trim().min(1).optional(),
  reason: z.string().trim().max(300).optional(),
});

class PrintBillError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "PrintBillError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function resolveMaxPreBillPrints(
  db: Pick<Prisma.TransactionClient, "branchSetting">,
  branchId: string,
): Promise<number> {
  const setting = await db.branchSetting.findUnique({
    where: {
      branchId_key: {
        branchId,
        key: "bill.max_pre_bill_prints",
      },
    },
    select: { value: true, enabled: true },
  });

  if (!setting || !setting.enabled) {
    return DEFAULT_MAX_PRE_BILL_PRINTS;
  }

  const parsed = Number.parseInt(setting.value.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_MAX_PRE_BILL_PRINTS;
  }

  return parsed;
}

function serializePrintLog(log: {
  id: string;
  orderId: string;
  branchId: string;
  userId: string;
  printType: BillPrintType;
  printSeq: number;
  orderTotalAtPrint: unknown;
  approvedByUserId: string | null;
  createdAt: Date;
  user?: { id: string; name: string } | null;
  approvedBy?: { id: string; name: string } | null;
}) {
  return {
    id: log.id,
    orderId: log.orderId,
    branchId: log.branchId,
    userId: log.userId,
    user: log.user ?? null,
    printType: log.printType,
    printSeq: log.printSeq,
    orderTotalAtPrint: toNumber(log.orderTotalAtPrint, 0),
    approvedByUserId: log.approvedByUserId ?? null,
    approvedBy: log.approvedBy ?? null,
    createdAt: log.createdAt.toISOString(),
  };
}

function handlePrintBillError(error: unknown, context: string): Response {
  if (error instanceof OverrideError) {
    return Response.json(
      { error: error.message, code: error.code },
      { status: error.status },
    );
  }
  if (error instanceof PrintBillError) {
    return Response.json(
      {
        error: error.message,
        code: error.code,
        ...(error.details ?? {}),
      },
      { status: error.status },
    );
  }
  return mapPrismaError(error, context);
}

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ orderId: string }> },
) {
  const guard = await requirePermission("order.read");
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const { orderId } = await ctx.params;
  if (!OrderIdSchema.safeParse(orderId).success) {
    return Response.json({ error: "Mã đơn hàng không hợp lệ" }, { status: 400 });
  }

  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, branchId: true, version: true },
    });
    if (!order) {
      return Response.json({ error: "Không tìm thấy đơn hàng" }, { status: 404 });
    }

    if (
      !isBranchScopeAllowed({
        role: auth.role,
        userBranchId: auth.branchId,
        requestedBranchId: order.branchId,
      })
    ) {
      return Response.json({ error: "Branch access denied" }, { status: 403 });
    }

    const [logs, maxPreBillPrints] = await Promise.all([
      prisma.billPrintLog.findMany({
        where: { orderId: order.id },
        include: {
          user: { select: { id: true, name: true } },
          approvedBy: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
      resolveMaxPreBillPrints(prisma, order.branchId),
    ]);

    const countsByType: Record<BillPrintType, number> = {
      PRE_BILL: 0,
      RECEIPT: 0,
      REPRINT: 0,
      KITCHEN_VOID: 0,
    };
    for (const log of logs) {
      countsByType[log.printType] += 1;
    }

    return Response.json({
      printLogs: logs.map(serializePrintLog),
      countsByType,
      maxPreBillPrints,
      orderVersion: order.version,
    });
  } catch (error) {
    return handlePrintBillError(error, "pos.orders.print-bill.GET");
  }
}

