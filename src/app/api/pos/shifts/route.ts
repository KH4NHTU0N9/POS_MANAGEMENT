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
import { canWithMatrix, resolveRolePermissionsMatrix } from "@/lib/auth/rbac";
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

  const rbacMatrix = await resolveRolePermissionsMatrix();
  if (!canWithMatrix(auth.role, "order.read", rbacMatrix) && !canWithMatrix(auth.role, "shift.manage", rbacMatrix)) {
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

export async function POST(request: Request) {
  const authResult = await authenticateShiftUser();
  if (!authResult.ok) return authResult.response;
  const auth = authResult.auth;

  const parsed = await parseJsonBody(request, PostShiftSchema);
  if (!parsed.ok) return parsed.response;
  const data = parsed.data;

  const url = new URL(request.url);
  const branchScope = await resolveScopedBranchId(
    auth,
    data.branchId ?? url.searchParams.get("branchId"),
  );
  if (!branchScope.ok) return branchScope.response;

  const branchId = branchScope.branchId;
  const ipAddress = getClientIp(request);

  const rbacMatrix = await resolveRolePermissionsMatrix();

  if (data.action === "OPEN") {
    if (!canWithMatrix(auth.role, "shift.manage", rbacMatrix)) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }

    try {
      const shift = await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          // Serialize shift creation per branch to enforce at most one OPEN shift
          await tx.$queryRaw(
            Prisma.sql`SELECT "id" FROM "Branch" WHERE "id" = ${branchId} FOR UPDATE`,
          );

          const existingOpen = await tx.shift.findFirst({
            where: { branchId, status: ShiftStatus.OPEN },
            select: { id: true },
          });
          if (existingOpen) {
            throw new ShiftRouteError(
              409,
              "SHIFT_ALREADY_OPEN",
              "Chi nhánh đang có ca làm việc đang mở. Vui lòng chốt ca trước khi mở ca mới.",
              { activeShiftId: existingOpen.id },
            );
          }

          const created = await tx.shift.create({
            data: {
              branchId,
              openedByUserId: auth.userId,
              status: ShiftStatus.OPEN,
              openingFloat: roundMoney(data.openingFloat),
              notes: data.notes && data.notes.length > 0 ? data.notes : null,
            },
            include: SHIFT_INCLUDE,
          });

          const serialized = serializeShift(created, { revealExpected: false });

          await tx.auditLog.create({
            data: {
              branchId,
              userId: auth.userId,
              action: "shift.open",
              entity: "Shift",
              entityId: created.id,
              newValue: toAuditJson({
                shiftId: created.id,
                openingFloat: serialized.openingFloat,
                notes: serialized.notes,
              }),
              ipAddress,
            },
          });

          return serialized;
        }),
      );

      return Response.json({ shift }, { status: 201 });
    } catch (error) {
      return handleShiftError(error, "pos.shifts.POST.OPEN");
    }
  }

  // Action === "DRAWER_EVENT"
  const isNoSale = data.type === CashDrawerEventType.NO_SALE;
  if (isNoSale) {
    if (
      !canWithMatrix(auth.role, "drawer.open_no_sale", rbacMatrix) &&
      !canWithMatrix(auth.role, "shift.manage", rbacMatrix) &&
      !canWithMatrix(auth.role, "order.checkout", rbacMatrix)
    ) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }
  } else {
    if (!canWithMatrix(auth.role, "shift.manage", rbacMatrix)) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }
    if (data.amount === undefined || data.amount <= 0) {
      return Response.json(
        { error: "Số tiền thu/chi két phải lớn hơn 0" },
        { status: 400 },
      );
    }
    if (!data.reason || data.reason.trim().length < 2) {
      return Response.json(
        { error: "Vui lòng nhập lý do phát sinh két tiền" },
        { status: 400 },
      );
    }
  }

  try {
    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        let lockedShiftId: string | null = null;
        if (data.shiftId) {
          const rows = await tx.$queryRaw<Array<{ id: string }>>(
            Prisma.sql`
              SELECT "id" FROM "Shift"
              WHERE "id" = ${data.shiftId} AND "branchId" = ${branchId}
              FOR UPDATE
            `,
          );
          lockedShiftId = rows[0]?.id ?? null;
        } else {
          const rows = await tx.$queryRaw<Array<{ id: string }>>(
            Prisma.sql`
              SELECT "id" FROM "Shift"
              WHERE "branchId" = ${branchId} AND "status" = 'OPEN'
              ORDER BY "openedAt" DESC
              LIMIT 1
              FOR UPDATE
            `,
          );
          lockedShiftId = rows[0]?.id ?? null;
        }

        if (!lockedShiftId) {
          throw new ShiftRouteError(
            409,
            "NO_OPEN_SHIFT",
            "Không có ca làm việc đang mở tại chi nhánh này",
          );
        }

        const shift = await tx.shift.findFirst({
          where: { id: lockedShiftId, branchId },
          select: { id: true, status: true },
        });
        if (!shift || shift.status !== ShiftStatus.OPEN) {
          throw new ShiftRouteError(
            409,
            "SHIFT_NOT_OPEN",
            "Ca làm việc đã đóng, không thể ghi nhận sự kiện két tiền",
          );
        }

        let approvedByUserId: string | null = null;

        if (isNoSale) {
          const hasDirectPermission = canWithMatrix(auth.role, "drawer.open_no_sale", rbacMatrix);
          if (data.overrideToken) {
            const consumed = await consumeOverrideApproval(tx, {
              overrideToken: data.overrideToken,
              branchId,
              action: OverrideAction.NO_SALE_DRAWER,
              resourceType: "Shift",
              resourceId: shift.id,
            });
            approvedByUserId = consumed.approvedByUserId;
          } else if (hasDirectPermission) {
            approvedByUserId = auth.userId;
          } else {
            throw new ShiftRouteError(
              403,
              "OVERRIDE_REQUIRED",
              "Mở két không phát sinh giao dịch yêu cầu quyền quản lý hoặc mã PIN phê duyệt.",
              { action: OverrideAction.NO_SALE_DRAWER, shiftId: shift.id },
            );
          }
        }

        const cleanReason =
          data.reason && data.reason.trim().length > 0
            ? data.reason.trim()
            : isNoSale
              ? "Mở két không bán hàng (No Sale)"
              : null;

        const amountValue = isNoSale ? null : roundMoney(data.amount!);

        const drawerEvent = await tx.cashDrawerEvent.create({
          data: {
            shiftId: shift.id,
            branchId,
            userId: auth.userId,
            type: data.type,
            reason: cleanReason,
            approvedByUserId,
            amount: amountValue,
          },
          include: {
            user: { select: { id: true, name: true } },
            approvedBy: { select: { id: true, name: true } },
          },
        });

        let createdCashEntry: {
          id: string;
          code: string;
          type: CashEntryType;
          amount: number;
        } | null = null;

        if (!isNoSale && amountValue !== null && amountValue > 0) {
          const cashEntryType =
            data.type === CashDrawerEventType.PAY_IN
              ? CashEntryType.INCOME
              : CashEntryType.EXPENSE;
          const codePrefix =
            data.type === CashDrawerEventType.PAY_IN
              ? "PT-CA"
              : data.type === CashDrawerEventType.CASH_DROP
                ? "PC-DROP"
                : "PC-CA";
          const cashCode = `${codePrefix}-${drawerEvent.id.slice(0, 8).toUpperCase()}`;
          const category =
            data.type === CashDrawerEventType.PAY_IN
              ? "Nộp tiền két (Pay In)"
              : data.type === CashDrawerEventType.CASH_DROP
                ? "Rút tiền két an toàn (Cash Drop)"
                : "Chi tiền két (Pay Out)";

          const cashEntry = await tx.cashEntry.create({
            data: {
              branchId,
              code: cashCode,
              type: cashEntryType,
              category,
              partner: auth.name && auth.name.trim().length > 0 ? auth.name.trim() : "Thu ngân ca",
              amount: amountValue,
              createdDate: getVnDateKey(),
              note: `[Ca ${shift.id.slice(0, 8).toUpperCase()}] ${cleanReason ?? ""}`.trim(),
              status: CashEntryStatus.ACTIVE,
              userId: auth.userId,
            },
            select: {
              id: true,
              code: true,
              type: true,
              amount: true,
            },
          });

          createdCashEntry = {
            id: cashEntry.id,
            code: cashEntry.code,
            type: cashEntry.type,
            amount: toNumber(cashEntry.amount, 0),
          };
        }

        const serializedEvent = serializeDrawerEvent(drawerEvent);

        await tx.auditLog.create({
          data: {
            branchId,
            userId: auth.userId,
            action: `shift.drawer_${data.type.toLowerCase()}`,
            entity: "CashDrawerEvent",
            entityId: drawerEvent.id,
            newValue: toAuditJson({
              ...serializedEvent,
              cashEntryId: createdCashEntry?.id ?? null,
              cashEntryCode: createdCashEntry?.code ?? null,
            }),
            ipAddress,
          },
        });

        return {
          event: serializedEvent,
          cashEntry: createdCashEntry,
        };
      }),
    );

    return Response.json(result, { status: 201 });
  } catch (error) {
    return handleShiftError(error, "pos.shifts.POST.DRAWER_EVENT");
  }
}

export async function PATCH(request: Request) {
  const authResult = await authenticateShiftUser();
  if (!authResult.ok) return authResult.response;
  const auth = authResult.auth;

  const parsed = await parseJsonBody(request, PatchShiftSchema);
  if (!parsed.ok) return parsed.response;
  const data = parsed.data;

  const url = new URL(request.url);
  const branchScope = await resolveScopedBranchId(
    auth,
    data.branchId ?? url.searchParams.get("branchId"),
  );
  if (!branchScope.ok) return branchScope.response;

  const branchId = branchScope.branchId;
  const ipAddress = getClientIp(request);

  const rbacMatrix = await resolveRolePermissionsMatrix();

  if (data.action === "CLOSE") {
    if (!canWithMatrix(auth.role, "shift.manage", rbacMatrix)) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }

    try {
      const zReportResult = await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const lockedRows = await tx.$queryRaw<Array<{ id: string }>>(
            Prisma.sql`
              SELECT "id" FROM "Shift"
              WHERE "id" = ${data.shiftId} AND "branchId" = ${branchId}
              FOR UPDATE
            `,
          );
          if (lockedRows.length === 0) {
            throw new ShiftRouteError(
              404,
              "NOT_FOUND",
              "Không tìm thấy ca làm việc trong chi nhánh này",
            );
          }

          const shift = await tx.shift.findFirst({
            where: { id: data.shiftId, branchId },
            select: {
              id: true,
              branchId: true,
              status: true,
              openingFloat: true,
              openedAt: true,
              notes: true,
            },
          });
          if (!shift) {
            throw new ShiftRouteError(
              404,
              "NOT_FOUND",
              "Không tìm thấy ca làm việc trong chi nhánh này",
            );
          }
          if (shift.status !== ShiftStatus.OPEN) {
            throw new ShiftRouteError(
              409,
              "SHIFT_ALREADY_CLOSED",
              "Ca làm việc này đã được chốt trước đó",
            );
          }

          const now = new Date();
          const { expectedCash, tenderSummary } = await computeShiftTenderSummary(
            tx,
            shift,
            now,
          );
          const countedCash = roundMoney(data.countedCash);
          const cashVariance = roundMoney(countedCash - expectedCash);

          const nextNotes =
            data.notes !== undefined
              ? data.notes && data.notes.length > 0
                ? data.notes
                : null
              : shift.notes;

          const closedShift = await tx.shift.update({
            where: { id: shift.id },
            data: {
              status: ShiftStatus.CLOSED,
              closedByUserId: auth.userId,
              closedAt: now,
              expectedCash,
              countedCash,
              cashVariance,
              tenderSummary: toAuditJson(tenderSummary),
              notes: nextNotes,
            },
            include: SHIFT_INCLUDE,
          });

          const serialized = serializeShift(closedShift, { revealExpected: true });

          await tx.auditLog.create({
            data: {
              branchId,
              userId: auth.userId,
              action: "shift.close",
              entity: "Shift",
              entityId: closedShift.id,
              newValue: toAuditJson({
                shiftId: closedShift.id,
                expectedCash,
                countedCash,
                cashVariance,
                tenderSummary,
                notes: nextNotes,
              }),
              ipAddress,
            },
          });

          return {
            shift: serialized,
            expectedCash,
            countedCash,
            cashVariance,
            tenderSummary,
          };
        }),
      );

      return Response.json(zReportResult);
    } catch (error) {
      return handleShiftError(error, "pos.shifts.PATCH.CLOSE");
    }
  }

  // Action === "REVIEW"
  const isSupervisor =
    (auth.role === Role.ADMIN || auth.role === Role.MANAGER) &&
    (canWithMatrix(auth.role, "audit.read", rbacMatrix) || canWithMatrix(auth.role, "admin.read", rbacMatrix));
  if (!isSupervisor) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const shift = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`
            SELECT "id" FROM "Shift"
            WHERE "id" = ${data.shiftId} AND "branchId" = ${branchId}
            FOR UPDATE
          `,
        );
        if (lockedRows.length === 0) {
          throw new ShiftRouteError(
            404,
            "NOT_FOUND",
            "Không tìm thấy ca làm việc trong chi nhánh này",
          );
        }

        const existing = await tx.shift.findFirst({
          where: { id: data.shiftId, branchId },
          select: { id: true, status: true, notes: true },
        });
        if (!existing) {
          throw new ShiftRouteError(
            404,
            "NOT_FOUND",
            "Không tìm thấy ca làm việc trong chi nhánh này",
          );
        }
        if (existing.status === ShiftStatus.OPEN) {
          throw new ShiftRouteError(
            409,
            "SHIFT_STILL_OPEN",
            "Không thể duyệt ca làm việc chưa đóng",
          );
        }
        if (existing.status === ShiftStatus.REVIEWED) {
          throw new ShiftRouteError(
            409,
            "SHIFT_ALREADY_REVIEWED",
            "Ca làm việc này đã được duyệt trước đó",
          );
        }

        const nextNotes =
          data.notes !== undefined
            ? data.notes && data.notes.length > 0
              ? data.notes
              : null
            : existing.notes;

        const reviewed = await tx.shift.update({
          where: { id: existing.id },
          data: {
            status: ShiftStatus.REVIEWED,
            notes: nextNotes,
          },
          include: SHIFT_INCLUDE,
        });

        const serialized = serializeShift(reviewed, { revealExpected: true });

        await tx.auditLog.create({
          data: {
            branchId,
            userId: auth.userId,
            action: "shift.review",
            entity: "Shift",
            entityId: reviewed.id,
            oldValue: toAuditJson({ status: existing.status, notes: existing.notes }),
            newValue: toAuditJson({ status: reviewed.status, notes: nextNotes }),
            ipAddress,
          },
        });

        return serialized;
      }),
    );

    return Response.json({ shift });
  } catch (error) {
    return handleShiftError(error, "pos.shifts.PATCH.REVIEW");
  }
}
