import {
  CashDrawerEventType,
  CashEntryStatus,
  CashEntryType,
  OrderStatus,
  OverrideAction,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  PayStatus,
  Prisma,
  Role,
  ShiftStatus,
  type PrismaClient,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getSessionCookie } from "@/lib/auth/cookies";
import { OverrideError, consumeOverrideApproval } from "@/lib/auth/override";
import { getClientIp } from "@/lib/auth/rate-limit";
import { can } from "@/lib/auth/rbac";
import { AuthError, requireAuth, type AuthContext } from "@/lib/auth/session";
import { withSerializableRetry } from "@/lib/db-retry";
import { getVnDateKey, toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { parseTake, resolveScopedBranchId, toAuditJson } from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

type ShiftDbClient = Prisma.TransactionClient | PrismaClient;

const SHIFT_INCLUDE = {
  openedBy: {
    select: {
      id: true,
      name: true,
      phone: true,
    },
  },
  closedBy: {
    select: {
      id: true,
      name: true,
      phone: true,
    },
  },
  cashDrawerEvents: {
    orderBy: { createdAt: "desc" as const },
    include: {
      user: {
        select: {
          id: true,
          name: true,
        },
      },
      approvedBy: {
        select: {
          id: true,
          name: true,
        },
      },
    },
  },
} satisfies Prisma.ShiftInclude;

type ShiftWithRelations = Prisma.ShiftGetPayload<{
  include: typeof SHIFT_INCLUDE;
}>;

type DrawerEventWithUsers = ShiftWithRelations["cashDrawerEvents"][number];

type TenderSummary = {
  openingFloat: number;
  cashSalesTotal: number;
  nonCashSalesTotal: number;
  totalSales: number;
  cashRefundTotal: number;
  nonCashRefundTotal: number;
  payInTotal: number;
  payOutTotal: number;
  cashDropTotal: number;
  noSaleCount: number;
  paymentCount: number;
  legacyOrderCount: number;
  expectedCash: number;
  byTender: Record<string, number>;
  refundsByTender: Record<string, number>;
  computedAt: string;
};

class ShiftRouteError extends Error {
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
    this.name = "ShiftRouteError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function roundMoney(value: number): number {
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? 0 : rounded;
}

const OpenShiftSchema = z.object({
  action: z.literal("OPEN"),
  openingFloat: z.number().finite().min(0, "Tiền quỹ đầu ca không được âm"),
  notes: z.string().trim().max(1000).nullable().optional(),
  branchId: z.string().uuid().optional(),
});

const DrawerEventSchema = z.object({
  action: z.literal("DRAWER_EVENT"),
  type: z.enum([
    CashDrawerEventType.PAY_IN,
    CashDrawerEventType.PAY_OUT,
    CashDrawerEventType.CASH_DROP,
    CashDrawerEventType.NO_SALE,
  ]),
  shiftId: z.string().uuid().optional(),
  amount: z.number().finite().positive("Số tiền phải lớn hơn 0").optional(),
  reason: z.string().trim().max(300).optional(),
  overrideToken: z.string().trim().min(1).optional(),
  branchId: z.string().uuid().optional(),
});

const PostShiftSchema = z.discriminatedUnion("action", [
  OpenShiftSchema,
  DrawerEventSchema,
]);

const CloseShiftSchema = z.object({
  action: z.literal("CLOSE"),
  shiftId: z.string().uuid("Mã ca làm việc không hợp lệ"),
  countedCash: z.number().finite().min(0, "Tiền mặt thực đếm không được âm"),
  notes: z.string().trim().max(1000).nullable().optional(),
  branchId: z.string().uuid().optional(),
});

const ReviewShiftSchema = z.object({
  action: z.literal("REVIEW"),
  shiftId: z.string().uuid("Mã ca làm việc không hợp lệ"),
  notes: z.string().trim().max(1000).nullable().optional(),
  branchId: z.string().uuid().optional(),
});

const PatchShiftSchema = z.discriminatedUnion("action", [
  CloseShiftSchema,
  ReviewShiftSchema,
]);

async function authenticateShiftUser(): Promise<
  { ok: true; auth: AuthContext } | { ok: false; response: Response }
> {
  const token = await getSessionCookie();
  if (!token) {
    return {
      ok: false,
      response: Response.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  try {
    const auth = await requireAuth(token);
    return { ok: true, auth };
  } catch (error) {
    if (error instanceof AuthError) {
      return {
        ok: false,
        response: Response.json({ error: "Unauthorized" }, { status: 401 }),
      };
    }
    console.error("[pos.shifts] Unexpected auth error:", error);
    return {
      ok: false,
      response: Response.json({ error: "Internal server error" }, { status: 500 }),
    };
  }
}

function serializeDrawerEvent(event: DrawerEventWithUsers) {
  return {
    id: event.id,
    shiftId: event.shiftId,
    branchId: event.branchId,
    userId: event.userId,
    user: event.user,
    type: event.type,
    reason: event.reason ?? null,
    approvedByUserId: event.approvedByUserId ?? null,
    approvedBy: event.approvedBy ?? null,
    amount:
      event.amount !== null && event.amount !== undefined
        ? toNumber(event.amount, 0)
        : null,
    createdAt: event.createdAt.toISOString(),
  };
}

function serializeShift(
  shift: ShiftWithRelations,
  options: {
    revealExpected: boolean;
    liveExpected?: { expectedCash: number; tenderSummary: TenderSummary } | null;
  },
) {
  const isOpen = shift.status === ShiftStatus.OPEN;
  const base = {
    id: shift.id,
    branchId: shift.branchId,
    status: shift.status,
    openingFloat: toNumber(shift.openingFloat, 0),
    notes: shift.notes ?? null,
    openedAt: shift.openedAt.toISOString(),
    closedAt: shift.closedAt ? shift.closedAt.toISOString() : null,
    openedByUserId: shift.openedByUserId,
    closedByUserId: shift.closedByUserId ?? null,
    openedBy: shift.openedBy,
    closedBy: shift.closedBy ?? null,
    drawerEvents: shift.cashDrawerEvents.map(serializeDrawerEvent),
  };

  // BLIND CLOSE RULE: while OPEN, never expose expectedCash or tenderSummary unless
  // caller is ADMIN/MANAGER with explicit ?revealExpected=true
  if (isOpen) {
    if (options.revealExpected && options.liveExpected) {
      return {
        ...base,
        expectedCash: options.liveExpected.expectedCash,
        tenderSummary: options.liveExpected.tenderSummary,
      };
    }
    return base;
  }

  return {
    ...base,
    expectedCash:
      shift.expectedCash !== null && shift.expectedCash !== undefined
        ? toNumber(shift.expectedCash, 0)
        : null,
    countedCash:
      shift.countedCash !== null && shift.countedCash !== undefined
        ? toNumber(shift.countedCash, 0)
        : null,
    cashVariance:
      shift.cashVariance !== null && shift.cashVariance !== undefined
        ? toNumber(shift.cashVariance, 0)
        : null,
    tenderSummary: shift.tenderSummary ?? null,
  };
}

async function computeShiftTenderSummary(
  db: ShiftDbClient,
  shift: { id: string; branchId: string; openingFloat: unknown; openedAt: Date },
  windowEnd: Date,
): Promise<{ expectedCash: number; tenderSummary: TenderSummary }> {
  const [succeededPayments, refundedPayments, legacyPaidOrders, drawerEvents] =
    await Promise.all([
      db.payment.findMany({
        where: {
          status: PaymentStatus.SUCCEEDED,
          order: { branchId: shift.branchId },
          OR: [
            { shiftId: shift.id },
            {
              shiftId: null,
              createdAt: { gte: shift.openedAt, lte: windowEnd },
            },
          ],
        },
        select: {
          id: true,
          orderId: true,
          provider: true,
          amount: true,
        },
      }),
      db.payment.findMany({
        where: {
          status: PaymentStatus.REFUNDED,
          order: { branchId: shift.branchId },
          OR: [
            { shiftId: shift.id },
            {
              updatedAt: { gte: shift.openedAt, lte: windowEnd },
            },
          ],
        },
        select: {
          id: true,
          orderId: true,
          shiftId: true,
          provider: true,
          amount: true,
          createdAt: true,
        },
      }),
      db.order.findMany({
        where: {
          branchId: shift.branchId,
          paymentStatus: PayStatus.PAID,
          status: { not: OrderStatus.CANCELLED },
          payments: { none: {} },
          OR: [
            { shiftId: shift.id },
            {
              shiftId: null,
              updatedAt: { gte: shift.openedAt, lte: windowEnd },
            },
          ],
        },
        select: {
          id: true,
          paymentMethod: true,
          totalAmount: true,
        },
      }),
      db.cashDrawerEvent.findMany({
        where: { shiftId: shift.id },
        select: {
          type: true,
          amount: true,
        },
      }),
    ]);

  const byTender: Record<string, number> = {};
  const refundsByTender: Record<string, number> = {};
  const succeededOrderIds = new Set<string>();

  let cashSalesTotal = 0;
  let nonCashSalesTotal = 0;
  let cashRefundTotal = 0;
  let nonCashRefundTotal = 0;

  for (const p of succeededPayments) {
    const amount = roundMoney(toNumber(p.amount, 0));
    if (amount <= 0) continue;
    succeededOrderIds.add(p.orderId);
    byTender[p.provider] = roundMoney((byTender[p.provider] ?? 0) + amount);
    if (p.provider === PaymentProvider.CASH) {
      cashSalesTotal = roundMoney(cashSalesTotal + amount);
    } else {
      nonCashSalesTotal = roundMoney(nonCashSalesTotal + amount);
    }
  }

  for (const rp of refundedPayments) {
    const amount = roundMoney(toNumber(rp.amount, 0));
    if (amount <= 0) continue;

    refundsByTender[rp.provider] = roundMoney((refundsByTender[rp.provider] ?? 0) + amount);
    if (rp.provider === PaymentProvider.CASH) {
      cashRefundTotal = roundMoney(cashRefundTotal + amount);
    } else {
      nonCashRefundTotal = roundMoney(nonCashRefundTotal + amount);
    }

    // If a payment was created and updated in-place from SUCCEEDED -> REFUNDED within this shift
    // (no separate SUCCEEDED payment row remains for that order), include it in gross sales as well
    // so gross sales - refund accurately nets to 0 on drawer expectedCash.
    const createdInThisShift =
      rp.shiftId === shift.id ||
      (rp.shiftId === null && rp.createdAt.getTime() >= shift.openedAt.getTime());

    if (createdInThisShift && !succeededOrderIds.has(rp.orderId)) {
      byTender[rp.provider] = roundMoney((byTender[rp.provider] ?? 0) + amount);
      if (rp.provider === PaymentProvider.CASH) {
        cashSalesTotal = roundMoney(cashSalesTotal + amount);
      } else {
        nonCashSalesTotal = roundMoney(nonCashSalesTotal + amount);
      }
    }
  }

  for (const order of legacyPaidOrders) {
    const amount = roundMoney(toNumber(order.totalAmount, 0));
    if (amount <= 0) continue;
    const method = order.paymentMethod ?? PaymentMethod.CASH;
    byTender[method] = roundMoney((byTender[method] ?? 0) + amount);
    if (method === PaymentMethod.CASH) {
      cashSalesTotal = roundMoney(cashSalesTotal + amount);
    } else {
      nonCashSalesTotal = roundMoney(nonCashSalesTotal + amount);
    }
  }

  let payInTotal = 0;
  let payOutTotal = 0;
  let cashDropTotal = 0;
  let noSaleCount = 0;

  for (const evt of drawerEvents) {
    const amount = roundMoney(toNumber(evt.amount, 0));
    if (evt.type === CashDrawerEventType.PAY_IN) {
      payInTotal = roundMoney(payInTotal + amount);
    } else if (evt.type === CashDrawerEventType.PAY_OUT) {
      payOutTotal = roundMoney(payOutTotal + amount);
    } else if (evt.type === CashDrawerEventType.CASH_DROP) {
      cashDropTotal = roundMoney(cashDropTotal + amount);
    } else if (evt.type === CashDrawerEventType.NO_SALE) {
      noSaleCount += 1;
    }
  }

  const openingFloat = roundMoney(toNumber(shift.openingFloat, 0));
  const expectedCash = roundMoney(
    openingFloat + cashSalesTotal + payInTotal - payOutTotal - cashDropTotal - cashRefundTotal,
  );

  const tenderSummary: TenderSummary = {
    openingFloat,
    cashSalesTotal,
    nonCashSalesTotal,
    totalSales: roundMoney(cashSalesTotal + nonCashSalesTotal),
    cashRefundTotal,
    nonCashRefundTotal,
    payInTotal,
    payOutTotal,
    cashDropTotal,
    noSaleCount,
    paymentCount: succeededPayments.length,
    legacyOrderCount: legacyPaidOrders.length,
    expectedCash,
    byTender,
    refundsByTender,
    computedAt: windowEnd.toISOString(),
  };

  return { expectedCash, tenderSummary };
}

function handleShiftError(error: unknown, context: string): Response {
  if (error instanceof OverrideError) {
    return Response.json(
      { error: error.message, code: error.code },
      { status: error.status },
    );
  }
  if (error instanceof ShiftRouteError) {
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

export async function GET(request: Request) {
  const authResult = await authenticateShiftUser();
  if (!authResult.ok) return authResult.response;
  const auth = authResult.auth;

  if (!can(auth.role, "order.read") && !can(auth.role, "shift.manage")) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      auth,
      url.searchParams.get("branchId"),
    );
    if (!branchScope.ok) return branchScope.response;

    const take = parseTake(request, 20, 100);
    const isSupervisor = auth.role === Role.ADMIN || auth.role === Role.MANAGER;
    const revealExpected =
      isSupervisor && url.searchParams.get("revealExpected") === "true";

    const [activeShift, recentClosedShifts] = await Promise.all([
      prisma.shift.findFirst({
        where: {
          branchId: branchScope.branchId,
          status: ShiftStatus.OPEN,
        },
        include: SHIFT_INCLUDE,
        orderBy: { openedAt: "desc" },
      }),
      prisma.shift.findMany({
        where: {
          branchId: branchScope.branchId,
          status: { in: [ShiftStatus.CLOSED, ShiftStatus.REVIEWED] },
        },
        include: SHIFT_INCLUDE,
        orderBy: [{ closedAt: "desc" }, { openedAt: "desc" }],
        take,
      }),
    ]);

    let liveExpected: { expectedCash: number; tenderSummary: TenderSummary } | null = null;
    if (activeShift && revealExpected) {
      liveExpected = await computeShiftTenderSummary(prisma, activeShift, new Date());
    }

    return Response.json({
      activeShift: activeShift
        ? serializeShift(activeShift, { revealExpected, liveExpected })
        : null,
      recentShifts: recentClosedShifts.map((s) =>
        serializeShift(s, { revealExpected: true }),
      ),
    });
  } catch (error) {
    return handleShiftError(error, "pos.shifts.GET");
  }
}

