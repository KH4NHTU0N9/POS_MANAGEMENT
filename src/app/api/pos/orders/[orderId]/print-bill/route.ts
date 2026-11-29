import { BillPrintType, OverrideAction, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { OverrideError, consumeOverrideApproval } from "@/lib/auth/override";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { canAsync } from "@/lib/auth/rbac";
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

export async function POST(
  request: Request,
  ctx: { params: Promise<{ orderId: string }> },
) {
  const guard = await requirePermission("order.read");
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const { orderId } = await ctx.params;
  if (!OrderIdSchema.safeParse(orderId).success) {
    return Response.json({ error: "Mã đơn hàng không hợp lệ" }, { status: 400 });
  }

  const parsed = await parseJsonBody(request, PrintBillBodySchema);
  if (!parsed.ok) return parsed.response;
  const data = parsed.data;

  // Anti-fraud rule: block pre-bill printing when client still has unsaved/unsent draft items
  if (data.printType === BillPrintType.PRE_BILL && data.hasUnsavedDraftChanges === true) {
    return Response.json(
      {
        error: "Vui lòng gửi bếp / lưu thay đổi trước khi in tạm tính",
        code: "UNSAVED_DRAFT_CHANGES",
      },
      { status: 409 },
    );
  }

  const ipAddress = getClientIp(request);

  try {
    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lockedOrders = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
        );
        if (lockedOrders.length === 0) {
          throw new PrintBillError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }

        const order = await tx.order.findUnique({
          where: { id: orderId },
          select: {
            id: true,
            branchId: true,
            version: true,
            totalAmount: true,
            status: true,
            paymentStatus: true,
          },
        });
        if (!order) {
          throw new PrintBillError(404, "NOT_FOUND", "Không tìm thấy đơn hàng");
        }

        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: order.branchId,
          })
        ) {
          throw new PrintBillError(403, "FORBIDDEN", "Branch access denied");
        }

        if (data.expectedVersion !== undefined && order.version !== data.expectedVersion) {
          throw new PrintBillError(
            409,
            "ORDER_VERSION_CONFLICT",
            "Đơn hàng đã thay đổi, vui lòng tải lại trước khi in",
            {
              currentVersion: order.version,
              expectedVersion: data.expectedVersion,
            },
          );
        }

        const maxPreBillPrints = await resolveMaxPreBillPrints(tx, order.branchId);
        const existingCount = await tx.billPrintLog.count({
          where: {
            orderId: order.id,
            printType: data.printType,
          },
        });
        const nextSeq = existingCount + 1;

        const exceedsPreBillLimit =
          data.printType === BillPrintType.PRE_BILL && nextSeq > maxPreBillPrints;
        const exceedsReprintLimit =
          data.printType === BillPrintType.REPRINT && nextSeq > REPRINT_LIMIT;

        let approvedByUserId: string | null = null;

        if (exceedsPreBillLimit || exceedsReprintLimit) {
          const effectiveLimit =
            data.printType === BillPrintType.REPRINT ? REPRINT_LIMIT : maxPreBillPrints;

          if (data.overrideToken) {
            const consumed = await consumeOverrideApproval(tx, {
              overrideToken: data.overrideToken,
              branchId: order.branchId,
              action: OverrideAction.REPRINT_OVERRIDE,
              resourceType: "Order",
              resourceId: order.id,
            });
            approvedByUserId = consumed.approvedByUserId;
          } else if (await canAsync(auth.role, "override.approve")) {
            approvedByUserId = auth.userId;
          } else {
            throw new PrintBillError(
              403,
              "OVERRIDE_REQUIRED",
              "Đã vượt quá giới hạn in tạm tính/in lại. Cần mã PIN quản lý phê duyệt.",
              {
                printSeq: nextSeq,
                limit: effectiveLimit,
                maxPreBillPrints,
                action: OverrideAction.REPRINT_OVERRIDE,
              },
            );
          }
        }

        const createdLog = await tx.billPrintLog.create({
          data: {
            orderId: order.id,
            branchId: order.branchId,
            userId: auth.userId,
            printType: data.printType,
            printSeq: nextSeq,
            orderTotalAtPrint: order.totalAmount,
            approvedByUserId,
          },
          include: {
            user: { select: { id: true, name: true } },
            approvedBy: { select: { id: true, name: true } },
          },
        });

        const serialized = serializePrintLog(createdLog);

        await tx.auditLog.create({
          data: {
            branchId: order.branchId,
            userId: auth.userId,
            action: "order.print_bill",
            entity: "BillPrintLog",
            entityId: createdLog.id,
            newValue: toAuditJson({
              orderId: order.id,
              printType: data.printType,
              printSeq: nextSeq,
              orderTotalAtPrint: serialized.orderTotalAtPrint,
              orderVersion: order.version,
              approvedByUserId,
              reason: data.reason ?? null,
            }),
            ipAddress,
          },
        });

        return {
          printLog: serialized,
          printSeq: nextSeq,
          maxPreBillPrints,
        };
      }),
    );

    return Response.json(result, { status: 201 });
  } catch (error) {
    return handlePrintBillError(error, "pos.orders.print-bill.POST");
  }
}
