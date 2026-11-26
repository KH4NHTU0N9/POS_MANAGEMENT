import {
  BillPrintType,
  CashDrawerEventType,
  ItemStatus,
  OrderStatus,
  Prisma,
  Role,
  ShiftStatus,
} from "@prisma/client";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { toNumber } from "@/lib/format";
import {
  handleAdminApiError,
  parsePagination,
  resolveScopedBranchId,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

type AuditTab = "overview" | "print_anomalies" | "voids" | "drawer" | "shifts" | "logs";

const VALID_TABS = new Set<AuditTab>([
  "overview",
  "print_anomalies",
  "voids",
  "drawer",
  "shifts",
  "logs",
]);

const RISK_DRAWER_TYPES: CashDrawerEventType[] = [
  CashDrawerEventType.NO_SALE,
  CashDrawerEventType.PAY_OUT,
  CashDrawerEventType.CASH_DROP,
];

const USER_SELECT = {
  id: true,
  name: true,
  email: true,
  phone: true,
} as const;

type UserSnippet = {
  id: string;
  name: string;
  email: string | null;
  phone: string;
};

function formatActor(user: UserSnippet | null | undefined) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name.trim() || user.email || user.phone,
    email: user.email,
    phone: user.phone,
  };
}

function parseTab(raw: string | null): AuditTab {
  if (raw && VALID_TABS.has(raw as AuditTab)) {
    return raw as AuditTab;
  }
  return "overview";
}

function parseDateBoundary(
  raw: string | null,
  boundary: "start" | "end",
): Date | null | "INVALID" {
  if (!raw || raw.trim().length === 0) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const iso =
      boundary === "start"
        ? `${trimmed}T00:00:00.000+07:00`
        : `${trimmed}T23:59:59.999+07:00`;
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "INVALID" : date;
  }
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? "INVALID" : date;
}

export async function GET(request: Request) {
  const guard = await requirePermission("audit.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const rawBranchId = url.searchParams.get("branchId")?.trim() ?? null;
    const tab = parseTab(url.searchParams.get("tab"));
    const actionQuery = url.searchParams.get("action")?.trim() ?? "";
    const pagination = parsePagination(request, 25, 200);

    const fromDate = parseDateBoundary(url.searchParams.get("from"), "start");
    const toDate = parseDateBoundary(url.searchParams.get("to"), "end");
    if (fromDate === "INVALID" || toDate === "INVALID") {
      return Response.json(
        { error: "Định dạng ngày lọc không hợp lệ (dùng YYYY-MM-DD hoặc ISO-8601)." },
        { status: 400 },
      );
    }
    if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
      return Response.json(
        { error: "Ngày bắt đầu không được lớn hơn ngày kết thúc." },
        { status: 400 },
      );
    }

    // Resolve branch scope: HQ ADMIN may query branchId=ALL across all active branches,
    // otherwise resolve strictly to a validated single branch.
    let scopedBranchId: string | null = null;
    const isHqAllRequest =
      guard.auth.role === Role.ADMIN &&
      !guard.auth.branchId &&
      rawBranchId?.toUpperCase() === "ALL";

    if (!isHqAllRequest) {
      const branchScope = await resolveScopedBranchId(
        guard.auth,
        rawBranchId,
        request,
      );
      if (!branchScope.ok) return branchScope.response;
      scopedBranchId = branchScope.branchId;
    }

    const hasDateFilter = Boolean(fromDate || toDate);
    const dateFilter: Prisma.DateTimeFilter | undefined = hasDateFilter
      ? {
          ...(fromDate ? { gte: fromDate } : {}),
          ...(toDate ? { lte: toDate } : {}),
        }
      : undefined;

    const branchWhere = scopedBranchId ? { branchId: scopedBranchId } : {};

    const printWhere: Prisma.BillPrintLogWhereInput = {
      ...branchWhere,
      printType: BillPrintType.PRE_BILL,
      ...(dateFilter ? { createdAt: dateFilter } : {}),
    };

    const voidWhere: Prisma.OrderItemWhereInput = {
      status: ItemStatus.CANCELLED,
      voidedAt: {
        not: null,
        ...(fromDate ? { gte: fromDate } : {}),
        ...(toDate ? { lte: toDate } : {}),
      },
      ...(scopedBranchId ? { order: { branchId: scopedBranchId } } : {}),
    };

    const drawerWhere: Prisma.CashDrawerEventWhereInput = {
      ...branchWhere,
      ...(dateFilter ? { createdAt: dateFilter } : {}),
    };

    const shiftWhere: Prisma.ShiftWhereInput = {
      ...branchWhere,
      status: { in: [ShiftStatus.CLOSED, ShiftStatus.REVIEWED] },
      ...(dateFilter
        ? {
            OR: [
              { closedAt: dateFilter },
              { AND: [{ closedAt: null }, { openedAt: dateFilter }] },
            ],
          }
        : {}),
    };

    const auditLogWhere: Prisma.AuditLogWhereInput = {
      ...branchWhere,
      ...(actionQuery
        ? {
            OR: [
              { action: { contains: actionQuery, mode: "insensitive" } },
              { entity: { contains: actionQuery, mode: "insensitive" } },
            ],
          }
        : {}),
      ...(dateFilter ? { createdAt: dateFilter } : {}),
    };

    const overrideWhere: Prisma.OverrideApprovalWhereInput = {
      ...branchWhere,
      ...(dateFilter ? { createdAt: dateFilter } : {}),
    };

    const overviewLimit = 15;

    // Run summary counts and primary data queries in parallel.
    const [
      preBillLogs,
      postSendVoidCount,
      voidAmountRows,
      noSaleDrawerCount,
      riskDrawerEventCount,
      drawerTotalCount,
      shiftAgg,
      nonZeroVarianceShiftCount,
      overrideCount,
      auditLogTotal,
      rawPostSendVoids,
      rawDrawerEvents,
      rawShiftVariances,
      rawAuditLogs,
      rawOverrideApprovals,
    ] = await Promise.all([
      prisma.billPrintLog.findMany({
        where: printWhere,
        include: {
          order: {
            select: {
              id: true,
              totalAmount: true,
              status: true,
              paymentStatus: true,
              channel: true,
              createdAt: true,
              table: { select: { name: true } },
            },
          },
          branch: { select: { id: true, name: true } },
          user: { select: USER_SELECT },
          approvedBy: { select: USER_SELECT },
        },
        orderBy: { createdAt: "desc" },
        take: 500,
      }),
      prisma.orderItem.count({ where: voidWhere }),
      prisma.orderItem.findMany({
        where: voidWhere,
        select: { unitPrice: true, quantity: true },
        take: 2000,
      }),
      prisma.cashDrawerEvent.count({
        where: { ...drawerWhere, type: CashDrawerEventType.NO_SALE },
      }),
      prisma.cashDrawerEvent.count({
        where: { ...drawerWhere, type: { in: RISK_DRAWER_TYPES } },
      }),
      prisma.cashDrawerEvent.count({ where: drawerWhere }),
      prisma.shift.aggregate({
        where: shiftWhere,
        _sum: { cashVariance: true },
        _count: { _all: true },
      }),
      prisma.shift.count({
        where: {
          ...shiftWhere,
          AND: [{ cashVariance: { not: null } }, { cashVariance: { not: 0 } }],
        },
      }),
      prisma.overrideApproval.count({ where: overrideWhere }),
      prisma.auditLog.count({ where: auditLogWhere }),
      prisma.orderItem.findMany({
        where: voidWhere,
        include: {
          order: {
            select: {
              id: true,
              status: true,
              paymentStatus: true,
              totalAmount: true,
              createdAt: true,
              table: { select: { name: true } },
              branch: { select: { id: true, name: true } },
            },
          },
          variant: {
            select: {
              id: true,
              sku: true,
              name: true,
              product: { select: { id: true, name: true } },
            },
          },
          voidReason: {
            select: {
              id: true,
              code: true,
              label: true,
              restoresInventory: true,
              requiresManagerPin: true,
            },
          },
          voidedBy: { select: USER_SELECT },
        },
        orderBy: { voidedAt: "desc" },
        skip: tab === "voids" ? pagination.skip : 0,
        take: tab === "voids" ? pagination.take : overviewLimit,
      }),
      prisma.cashDrawerEvent.findMany({
        where: drawerWhere,
        include: {
          user: { select: USER_SELECT },
          approvedBy: { select: USER_SELECT },
          branch: { select: { id: true, name: true } },
          shift: { select: { id: true, status: true, openedAt: true } },
        },
        orderBy: { createdAt: "desc" },
        skip: tab === "drawer" ? pagination.skip : 0,
        take: tab === "drawer" ? pagination.take : overviewLimit,
      }),
      prisma.shift.findMany({
        where: shiftWhere,
        include: {
          openedBy: { select: USER_SELECT },
          closedBy: { select: USER_SELECT },
          branch: { select: { id: true, name: true } },
        },
        orderBy: [{ closedAt: "desc" }, { openedAt: "desc" }],
        skip: tab === "shifts" ? pagination.skip : 0,
        take: tab === "shifts" ? pagination.take : overviewLimit,
      }),
      prisma.auditLog.findMany({
        where: auditLogWhere,
        include: {
          user: { select: USER_SELECT },
          branch: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: "desc" },
        skip: tab === "logs" ? pagination.skip : 0,
        take: tab === "logs" ? pagination.take : overviewLimit,
      }),
      prisma.overrideApproval.findMany({
        where: overrideWhere,
        include: {
          requestedBy: { select: USER_SELECT },
          approvedBy: { select: USER_SELECT },
          branch: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 30,
      }),
    ]);

    // Flag Draft-vs-Paid print anomalies (Lightspeed / Sapo anti-fraud pattern):
    // PRE_BILL with printSeq >= 2 OR total drift after printing OR order cancelled post-print.
    const allPrintAnomalies = preBillLogs
      .map((log) => {
        const orderTotalAtPrint = toNumber(log.orderTotalAtPrint, 0);
        const currentOrderTotal = toNumber(log.order.totalAmount, 0);
        const varianceAmount = Math.round(currentOrderTotal - orderTotalAtPrint);

        const isMultiPreBill = log.printSeq >= 2;
        const hasTotalVariance = Math.abs(currentOrderTotal - orderTotalAtPrint) > 0.009;
        const isCancelledAfterPrint = log.order.status === OrderStatus.CANCELLED;

        if (!isMultiPreBill && !hasTotalVariance && !isCancelledAfterPrint) {
          return null;
        }

        const reasons: string[] = [];
        if (isMultiPreBill) {
          reasons.push(`In tạm tính nhiều lần (lần ${log.printSeq})`);
        }
        if (hasTotalVariance) {
          reasons.push("Tổng tiền thay đổi sau khi in tạm tính");
        }
        if (isCancelledAfterPrint) {
          reasons.push("Đơn hàng bị hủy sau khi in tạm tính");
        }

        return {
          id: log.id,
          orderId: log.orderId,
          orderCode: log.orderId.slice(0, 8).toUpperCase(),
          branchId: log.branchId,
          branchName: log.branch.name,
          tableName: log.order.table?.name ?? "Mang đi / Giao hàng",
          printType: log.printType,
          printSeq: log.printSeq,
          orderTotalAtPrint,
          currentOrderTotal,
          varianceAmount,
          orderStatus: log.order.status,
          paymentStatus: log.order.paymentStatus,
          channel: log.order.channel,
          isMultiPreBill,
          hasTotalVariance,
          isCancelledAfterPrint,
          reasons,
          user: formatActor(log.user),
          approvedBy: formatActor(log.approvedBy),
          createdAt: log.createdAt.toISOString(),
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

    const printAnomalyCount = allPrintAnomalies.length;
    const pagedPrintAnomalies =
      tab === "print_anomalies"
        ? allPrintAnomalies.slice(pagination.skip, pagination.skip + pagination.take)
        : allPrintAnomalies.slice(0, overviewLimit);

    const postSendVoidTotalAmount = voidAmountRows.reduce(
      (sum, row) => sum + Math.round(toNumber(row.unitPrice, 0) * toNumber(row.quantity, 0)),
      0,
    );

    const postSendVoids = rawPostSendVoids.map((item) => {
      const unitPrice = toNumber(item.unitPrice, 0);
      const qty = toNumber(item.quantity, 0);
      return {
        id: item.id,
        orderId: item.orderId,
        orderCode: item.orderId.slice(0, 8).toUpperCase(),
        branchId: item.order.branch.id,
        branchName: item.order.branch.name,
        tableName: item.order.table?.name ?? "Mang đi / Giao hàng",
        productName: item.variant.product.name,
        variantName: item.variant.name,
        sku: item.variant.sku,
        quantity: qty,
        unitPrice,
        voidedAmount: Math.round(unitPrice * qty),
        note: item.note,
        voidReason: item.voidReason
          ? {
              id: item.voidReason.id,
              code: item.voidReason.code,
              label: item.voidReason.label,
              restoresInventory: item.voidReason.restoresInventory,
              requiresManagerPin: item.voidReason.requiresManagerPin,
            }
          : null,
        voidedBy: formatActor(item.voidedBy),
        voidedAt: item.voidedAt ? item.voidedAt.toISOString() : item.createdAt.toISOString(),
        createdAt: item.createdAt.toISOString(),
      };
    });

    const drawerEvents = rawDrawerEvents.map((ev) => ({
      id: ev.id,
      shiftId: ev.shiftId,
      branchId: ev.branchId,
      branchName: ev.branch.name,
      type: ev.type,
      isRiskEvent: RISK_DRAWER_TYPES.includes(ev.type),
      reason: ev.reason,
      amount: ev.amount !== null ? toNumber(ev.amount, 0) : null,
      user: formatActor(ev.user),
      approvedBy: formatActor(ev.approvedBy),
      createdAt: ev.createdAt.toISOString(),
    }));

    const shiftVariances = rawShiftVariances.map((shift) => ({
      id: shift.id,
      branchId: shift.branchId,
      branchName: shift.branch.name,
      status: shift.status,
      openingFloat: toNumber(shift.openingFloat, 0),
      expectedCash: shift.expectedCash !== null ? toNumber(shift.expectedCash, 0) : null,
      countedCash: shift.countedCash !== null ? toNumber(shift.countedCash, 0) : null,
      cashVariance: shift.cashVariance !== null ? toNumber(shift.cashVariance, 0) : null,
      notes: shift.notes,
      openedBy: formatActor(shift.openedBy),
      closedBy: formatActor(shift.closedBy),
      openedAt: shift.openedAt.toISOString(),
      closedAt: shift.closedAt ? shift.closedAt.toISOString() : null,
    }));

    const auditLogs = rawAuditLogs.map((log) => ({
      id: log.id,
      branchId: log.branchId,
      branchName: log.branch?.name ?? "Toàn hệ thống (HQ)",
      action: log.action,
      entity: log.entity,
      entityId: log.entityId,
      oldValue: log.oldValue,
      newValue: log.newValue,
      ipAddress: log.ipAddress,
      user: formatActor(log.user),
      createdAt: log.createdAt.toISOString(),
    }));

    const overrideApprovals = rawOverrideApprovals.map((ov) => ({
      id: ov.id,
      branchId: ov.branchId,
      branchName: ov.branch.name,
      action: ov.action,
      resourceType: ov.resourceType,
      resourceId: ov.resourceId,
      reason: ov.reason,
      requestedBy: formatActor(ov.requestedBy),
      approvedBy: formatActor(ov.approvedBy),
      expiresAt: ov.expiresAt.toISOString(),
      usedAt: ov.usedAt ? ov.usedAt.toISOString() : null,
      createdAt: ov.createdAt.toISOString(),
    }));

    const totalByTab: Record<AuditTab, number> = {
      overview: auditLogTotal,
      print_anomalies: printAnomalyCount,
      voids: postSendVoidCount,
      drawer: drawerTotalCount,
      shifts: shiftAgg._count._all,
      logs: auditLogTotal,
    };
    const activeTotal = totalByTab[tab];

    return Response.json({
      tab,
      branchId: scopedBranchId ?? "ALL",
      summary: {
        printAnomalyCount,
        postSendVoidCount,
        postSendVoidTotalAmount,
        noSaleDrawerCount,
        riskDrawerEventCount,
        totalShiftVariance: toNumber(shiftAgg._sum.cashVariance, 0),
        closedShiftCount: shiftAgg._count._all,
        nonZeroVarianceShiftCount,
        overrideCount,
        auditLogTotal,
      },
      printAnomalies: pagedPrintAnomalies,
      postSendVoids,
      drawerEvents,
      shiftVariances,
      overrideApprovals,
      auditLogs,
      total: activeTotal,
      page: pagination.page,
      pageSize: pagination.pageSize,
      pagination: {
        page: pagination.page,
        pageSize: pagination.pageSize,
        total: activeTotal,
        totalPages: Math.max(1, Math.ceil(activeTotal / pagination.pageSize)),
      },
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.audit.GET");
  }
}
