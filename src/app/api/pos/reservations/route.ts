import crypto from "node:crypto";
import {
  CashEntryStatus,
  CashEntryType,
  PaymentMethod,
  Prisma,
  ReservationStatus,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { withSerializableRetry } from "@/lib/db-retry";
import { getVnDateKey, toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { emitBranchEvent } from "@/lib/realtime";
import { resolveScopedBranchId, toAuditJson } from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_ALERT_MINUTES = 60;

const PreOrderItemInputSchema = z
  .object({
    variantId: z.string().uuid("Mã biến thể món không hợp lệ"),
    qty: z.number().finite().min(0.01).max(500).optional(),
    quantity: z.number().finite().min(0.01).max(500).optional(),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .refine((item) => (item.qty ?? item.quantity) !== undefined, {
    message: "qty hoặc quantity là bắt buộc cho món đặt trước",
  });

const CreateReservationSchema = z.object({
  branchId: z.string().uuid().optional(),
  customerName: z.string().trim().min(1, "Tên khách hàng không được trống").max(120),
  customerPhone: z.string().trim().min(1, "Số điện thoại không được trống").max(30),
  customerId: z.string().uuid().nullable().optional(),
  guestCount: z.number().int().min(1).max(200).optional(),
  adultsCount: z.number().int().min(0).max(200).optional(),
  childrenCount: z.number().int().min(0).max(200).optional(),
  reservedAt: z.string().trim().min(1, "Thời gian đặt bàn là bắt buộc"),
  durationMinutes: z.number().int().min(15).max(720).optional(),
  tableId: z.string().uuid().nullable().optional(),
  depositAmount: z.number().finite().min(0).optional(),
  depositMethod: z.nativeEnum(PaymentMethod).nullable().optional(),
  preOrderItems: z.array(PreOrderItemInputSchema).max(100).optional(),
  note: z.string().trim().max(500).nullable().optional(),
  status: z.enum([ReservationStatus.PENDING, ReservationStatus.CONFIRMED]).optional(),
});

const UpdateReservationSchema = z.object({
  id: z.string().uuid("Mã đặt bàn không hợp lệ"),
  customerName: z.string().trim().min(1).max(120).optional(),
  customerPhone: z.string().trim().min(1).max(30).optional(),
  customerId: z.string().uuid().nullable().optional(),
  tableId: z.string().uuid().nullable().optional(),
  reservedAt: z.string().trim().min(1).optional(),
  durationMinutes: z.number().int().min(15).max(720).optional(),
  guestCount: z.number().int().min(1).max(200).optional(),
  adultsCount: z.number().int().min(0).max(200).optional(),
  childrenCount: z.number().int().min(0).max(200).optional(),
  status: z.nativeEnum(ReservationStatus).optional(),
  note: z.string().trim().max(500).nullable().optional(),
  preOrderItems: z.array(PreOrderItemInputSchema).max(100).nullable().optional(),
  refundDeposit: z.boolean().optional(),
});

class ReservationError extends Error {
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
    this.name = "ReservationError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const RESERVATION_INCLUDE = {
  table: {
    select: {
      id: true,
      name: true,
      group: true,
      capacity: true,
      status: true,
    },
  },
  customer: {
    select: {
      id: true,
      code: true,
      name: true,
      phone: true,
      group: true,
      points: true,
    },
  },
  order: {
    select: {
      id: true,
      status: true,
      paymentStatus: true,
      totalAmount: true,
      tableId: true,
      createdAt: true,
    },
  },
  createdBy: {
    select: {
      id: true,
      name: true,
    },
  },
} satisfies Prisma.ReservationInclude;

type ReservationWithRelations = Prisma.ReservationGetPayload<{
  include: typeof RESERVATION_INCLUDE;
}>;

function parseIsoDateStrict(raw: string, fieldName: string): Date {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new ReservationError(400, "VALIDATION_ERROR", `${fieldName} không đúng định dạng ngày giờ`);
  }
  return parsed;
}

function parseRangeBound(raw: string, bound: "start" | "end"): Date | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (DATE_KEY_RE.test(trimmed)) {
    const suffix = bound === "start" ? "T00:00:00.000+07:00" : "T23:59:59.999+07:00";
    const parsed = new Date(`${trimmed}${suffix}`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function normalizePreOrderItems(
  raw: unknown,
): Array<{ variantId: string; qty: number; note: string | null }> {
  if (!Array.isArray(raw)) return [];
  const items: Array<{ variantId: string; qty: number; note: string | null }> = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as { variantId?: unknown; qty?: unknown; quantity?: unknown; note?: unknown };
    if (typeof candidate.variantId !== "string" || candidate.variantId.trim().length === 0) {
      continue;
    }
    const qty = toNumber(candidate.qty ?? candidate.quantity, 0);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    items.push({
      variantId: candidate.variantId.trim(),
      qty: Number(qty.toFixed(3)),
      note: typeof candidate.note === "string" && candidate.note.trim().length > 0 ? candidate.note.trim() : null,
    });
  }
  return items;
}

function serializeReservation(
  row: ReservationWithRelations,
  options?: { nowMs?: number; alertMinutes?: number },
) {
  const nowMs = options?.nowMs ?? Date.now();
  const alertMinutes = options?.alertMinutes ?? DEFAULT_ALERT_MINUTES;
  const reservedMs = row.reservedAt.getTime();
  const endsAt = new Date(reservedMs + row.durationMinutes * 60_000);
  const isActiveBooking =
    row.status === ReservationStatus.PENDING || row.status === ReservationStatus.CONFIRMED;
  const isOverdue = isActiveBooking && reservedMs < nowMs;
  const isAlerting = isActiveBooking && reservedMs <= nowMs + alertMinutes * 60_000;

  return {
    id: row.id,
    branchId: row.branchId,
    code: row.code,
    customerId: row.customerId,
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    guestCount: row.guestCount,
    adultsCount: row.adultsCount,
    childrenCount: row.childrenCount,
    reservedAt: row.reservedAt.toISOString(),
    endsAt: endsAt.toISOString(),
    durationMinutes: row.durationMinutes,
    tableId: row.tableId,
    status: row.status,
    depositAmount: toNumber(row.depositAmount, 0),
    depositMethod: row.depositMethod,
    preOrderItems: normalizePreOrderItems(row.preOrderItems),
    note: row.note,
    orderId: row.orderId,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    isOverdue,
    isAlerting,
    table: row.table ?? null,
    customer: row.customer ?? null,
    order: row.order
      ? {
          id: row.order.id,
          status: row.order.status,
          paymentStatus: row.order.paymentStatus,
          totalAmount: toNumber(row.order.totalAmount, 0),
          tableId: row.order.tableId,
          createdAt: row.order.createdAt.toISOString(),
        }
      : null,
    createdBy: row.createdBy ?? null,
  };
}

async function resolveReservationAlertMinutes(branchId: string): Promise<number> {
  const setting = await prisma.branchSetting.findUnique({
    where: { branchId_key: { branchId, key: "reservation.alert_minutes" } },
    select: { value: true, enabled: true },
  });
  if (!setting || !setting.enabled) return DEFAULT_ALERT_MINUTES;
  const parsed = Number.parseInt(setting.value.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_ALERT_MINUTES;
  return Math.min(1440, parsed);
}

async function generateUniqueReservationCode(
  tx: Prisma.TransactionClient,
  branchId: string,
  reservedAt: Date,
): Promise<string> {
  const datePart = getVnDateKey(reservedAt).replace(/-/g, "").slice(2); // YYMMDD
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const suffix = crypto.randomBytes(2).toString("hex").toUpperCase();
    const code = `DB-${datePart}-${suffix}`;
    const existing = await tx.reservation.findUnique({
      where: { branchId_code: { branchId, code } },
      select: { id: true },
    });
    if (!existing) return code;
  }
  return `DB-${datePart}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

async function resolveUniqueCashCode(
  tx: Prisma.TransactionClient,
  branchId: string,
  baseCode: string,
): Promise<string> {
  const taken = await tx.cashEntry.findUnique({
    where: { branchId_code: { branchId, code: baseCode } },
    select: { id: true },
  });
  if (!taken) return baseCode;
  return `${baseCode}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
}

async function assertNoTableOverlapInTx(
  tx: Prisma.TransactionClient,
  params: {
    branchId: string;
    tableId: string;
    reservedAt: Date;
    durationMinutes: number;
    excludeReservationId?: string;
  },
) {
  const lockedTables = await tx.$queryRaw<
    Array<{ id: string; branchId: string; name: string }>
  >(
    Prisma.sql`
      SELECT "id", "branchId", "name"
      FROM "Table"
      WHERE "id" = ${params.tableId}
      FOR UPDATE
    `,
  );
  const table = lockedTables[0];
  if (!table || table.branchId !== params.branchId) {
    throw new ReservationError(404, "TABLE_NOT_FOUND", "Không tìm thấy bàn trong chi nhánh này");
  }

  const newStart = params.reservedAt;
  const newEnd = new Date(newStart.getTime() + params.durationMinutes * 60_000);

  const candidates = await tx.reservation.findMany({
    where: {
      tableId: params.tableId,
      status: { in: [ReservationStatus.PENDING, ReservationStatus.CONFIRMED] },
      reservedAt: { lt: newEnd },
      ...(params.excludeReservationId ? { id: { not: params.excludeReservationId } } : {}),
    },
    select: {
      id: true,
      code: true,
      customerName: true,
      reservedAt: true,
      durationMinutes: true,
    },
    orderBy: { reservedAt: "asc" },
  });

  const newStartMs = newStart.getTime();
  const newEndMs = newEnd.getTime();

  for (const existing of candidates) {
    const existingStartMs = existing.reservedAt.getTime();
    const existingEndMs = existingStartMs + existing.durationMinutes * 60_000;
    if (existingStartMs < newEndMs && existingEndMs > newStartMs) {
      throw new ReservationError(
        409,
        "RESERVATION_CONFLICT",
        `Bàn ${table.name} đã có lịch đặt (${existing.code} - ${existing.customerName}) trùng khung giờ này`,
        {
          tableId: table.id,
          tableName: table.name,
          conflictReservationId: existing.id,
          conflictCode: existing.code,
          conflictReservedAt: existing.reservedAt.toISOString(),
          conflictEndsAt: new Date(existingEndMs).toISOString(),
        },
      );
    }
  }
}

export async function GET(request: Request) {
  try {
    const guard = await requirePermission("order.read");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;
    const { branchId } = branchScope;

    const dateParam = url.searchParams.get("date")?.trim() || null;
    const fromParam = url.searchParams.get("from")?.trim() || null;
    const toParam = url.searchParams.get("to")?.trim() || null;
    const statusParam = url.searchParams.get("status")?.trim() || null;
    const tableIdParam = url.searchParams.get("tableId")?.trim() || null;
    const q = url.searchParams.get("q")?.trim() || null;

    let reservedAtFilter: Prisma.DateTimeFilter | undefined;
    if (dateParam) {
      if (!DATE_KEY_RE.test(dateParam)) {
        return Response.json(
          { error: "date phải có định dạng YYYY-MM-DD", code: "VALIDATION_ERROR" },
          { status: 400 },
        );
      }
      const start = new Date(`${dateParam}T00:00:00.000+07:00`);
      const end = new Date(`${dateParam}T23:59:59.999+07:00`);
      reservedAtFilter = { gte: start, lte: end };
    } else if (fromParam || toParam) {
      const filter: Prisma.DateTimeFilter = {};
      if (fromParam) {
        const start = parseRangeBound(fromParam, "start");
        if (!start) {
          return Response.json(
            { error: "Tham số from không hợp lệ", code: "VALIDATION_ERROR" },
            { status: 400 },
          );
        }
        filter.gte = start;
      }
      if (toParam) {
        const end = parseRangeBound(toParam, "end");
        if (!end) {
          return Response.json(
            { error: "Tham số to không hợp lệ", code: "VALIDATION_ERROR" },
            { status: 400 },
          );
        }
        filter.lte = end;
      }
      reservedAtFilter = filter;
    }

    let statusFilter: ReservationStatus | undefined;
    if (statusParam && statusParam.toUpperCase() !== "ALL" && statusParam !== "Tất cả") {
      const upper = statusParam.toUpperCase();
      if (!(upper in ReservationStatus)) {
        return Response.json(
          { error: "Trạng thái đặt bàn không hợp lệ", code: "VALIDATION_ERROR" },
          { status: 400 },
        );
      }
      statusFilter = upper as ReservationStatus;
    }

    if (tableIdParam && !z.string().uuid().safeParse(tableIdParam).success) {
      return Response.json(
        { error: "tableId không hợp lệ", code: "VALIDATION_ERROR" },
        { status: 400 },
      );
    }

    const where: Prisma.ReservationWhereInput = {
      branchId,
      ...(reservedAtFilter ? { reservedAt: reservedAtFilter } : {}),
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(tableIdParam ? { tableId: tableIdParam } : {}),
      ...(q
        ? {
            OR: [
              { code: { contains: q, mode: "insensitive" } },
              { customerName: { contains: q, mode: "insensitive" } },
              { customerPhone: { contains: q, mode: "insensitive" } },
              { note: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    const [rows, alertMinutes] = await Promise.all([
      prisma.reservation.findMany({
        where,
        include: RESERVATION_INCLUDE,
        orderBy: [{ reservedAt: "asc" }, { createdAt: "asc" }],
        take: 300,
      }),
      resolveReservationAlertMinutes(branchId),
    ]);

    const nowMs = Date.now();
    const reservations = rows.map((row) => serializeReservation(row, { nowMs, alertMinutes }));

    let upcomingCount = 0;
    let overdueCount = 0;
    let seatedCount = 0;
    let totalDeposit = 0;

    for (const r of reservations) {
      if (r.status === ReservationStatus.PENDING || r.status === ReservationStatus.CONFIRMED) {
        if (r.isOverdue) {
          overdueCount += 1;
        } else {
          upcomingCount += 1;
        }
      } else if (r.status === ReservationStatus.SEATED) {
        seatedCount += 1;
      }

      if (r.status !== ReservationStatus.CANCELLED) {
        totalDeposit += r.depositAmount;
      }
    }

    return Response.json({
      reservations,
      summary: {
        total: reservations.length,
        upcomingCount,
        overdueCount,
        seatedCount,
        totalDeposit: Math.round(totalDeposit),
      },
      alertMinutes,
    });
  } catch (error) {
    if (error instanceof ReservationError) {
      return Response.json(
        { error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "GET /api/pos/reservations");
  }
}

export async function POST(request: Request) {
  try {
    const guard = await requirePermission("order.write");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const parsed = await parseJsonBody(request, CreateReservationSchema);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;

    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      auth,
      body.branchId ?? url.searchParams.get("branchId"),
    );
    if (!branchScope.ok) return branchScope.response;
    const { branchId } = branchScope;

    const reservedAtDate = parseIsoDateStrict(body.reservedAt, "reservedAt");
    const adultsCount = body.adultsCount ?? body.guestCount ?? 2;
    const childrenCount = body.childrenCount ?? 0;
    const guestCount = body.guestCount ?? Math.max(1, adultsCount + childrenCount);
    const durationMinutes = body.durationMinutes ?? 120;
    const initialStatus = body.status ?? ReservationStatus.CONFIRMED;
    const depositAmount = Math.max(0, Math.round(body.depositAmount ?? 0));
    const effectiveDepositMethod =
      depositAmount > 0 ? (body.depositMethod ?? PaymentMethod.CASH) : (body.depositMethod ?? null);
    const preOrderItems = (body.preOrderItems ?? []).map((item) => ({
      variantId: item.variantId,
      qty: Number((item.qty ?? item.quantity ?? 1).toFixed(3)),
      note: item.note?.trim() || null,
    }));
    const ipAddress = getClientIp(request);

    const created = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        if (body.customerId) {
          const customer = await tx.customer.findFirst({
            where: { id: body.customerId, branchId },
            select: { id: true },
          });
          if (!customer) {
            throw new ReservationError(
              404,
              "CUSTOMER_NOT_FOUND",
              "Không tìm thấy khách hàng trong chi nhánh này",
            );
          }
        }

        if (preOrderItems.length > 0) {
          const uniqueVariantIds = [...new Set(preOrderItems.map((i) => i.variantId))];
          const variants = await tx.productVariant.findMany({
            where: { id: { in: uniqueVariantIds }, isActive: true, product: { isActive: true } },
            select: { id: true },
          });
          if (variants.length !== uniqueVariantIds.length) {
            throw new ReservationError(
              400,
              "INVALID_PREORDER_ITEM",
              "Một hoặc nhiều món đặt trước không tồn tại hoặc đã ngừng kinh doanh",
            );
          }
        }

        if (body.tableId) {
          await assertNoTableOverlapInTx(tx, {
            branchId,
            tableId: body.tableId,
            reservedAt: reservedAtDate,
            durationMinutes,
          });
        }

        const code = await generateUniqueReservationCode(tx, branchId, reservedAtDate);

        const reservation = await tx.reservation.create({
          data: {
            branchId,
            code,
            customerId: body.customerId ?? null,
            customerName: body.customerName,
            customerPhone: body.customerPhone,
            guestCount,
            adultsCount,
            childrenCount,
            reservedAt: reservedAtDate,
            durationMinutes,
            tableId: body.tableId ?? null,
            status: initialStatus,
            depositAmount,
            depositMethod: effectiveDepositMethod,
            preOrderItems:
              preOrderItems.length > 0
                ? (preOrderItems as Prisma.InputJsonValue)
                : ([] as Prisma.InputJsonValue),
            note: body.note ?? null,
            createdByUserId: auth.userId,
          },
          include: RESERVATION_INCLUDE,
        });

        if (depositAmount > 0 && effectiveDepositMethod) {
          const cashCode = await resolveUniqueCashCode(tx, branchId, `PT-COC-${code}`);
          const debitAccount = effectiveDepositMethod === PaymentMethod.CASH ? "1111" : "1121";

          await tx.cashEntry.create({
            data: {
              branchId,
              code: cashCode,
              type: CashEntryType.INCOME,
              category: "Đặt cọc đặt bàn",
              partner: body.customerName,
              amount: depositAmount,
              createdDate: getVnDateKey(),
              note: `Thu tiền cọc đặt bàn ${code} (${effectiveDepositMethod})`,
              status: CashEntryStatus.ACTIVE,
              userId: auth.userId,
            },
          });

          await tx.accountingEntry.create({
            data: {
              branchId,
              doc: code,
              debit: debitAccount,
              credit: "131_DEPOSIT",
              amount: depositAmount,
              note: `Thu tiền đặt cọc đặt bàn ${code} - ${body.customerName}`,
            },
          });
        }

        const serialized = serializeReservation(reservation);

        await tx.auditLog.create({
          data: {
            branchId,
            userId: auth.userId,
            action: "reservation.create",
            entity: "Reservation",
            entityId: reservation.id,
            newValue: toAuditJson(serialized),
            ipAddress,
          },
        });

        return serialized;
      }),
    );

    emitBranchEvent(branchId, "reservation:updated", created);

    return Response.json({ reservation: created }, { status: 201 });
  } catch (error) {
    if (error instanceof ReservationError) {
      return Response.json(
        { error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "POST /api/pos/reservations");
  }
}

export async function PATCH(request: Request) {
  try {
    const guard = await requirePermission("order.write");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const parsed = await parseJsonBody(request, UpdateReservationSchema);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;
    const ipAddress = getClientIp(request);

    const parsedReservedAt =
      body.reservedAt !== undefined ? parseIsoDateStrict(body.reservedAt, "reservedAt") : undefined;

    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT "id" FROM "Reservation" WHERE "id" = ${body.id} FOR UPDATE`,
        );
        if (lockedRows.length === 0) {
          throw new ReservationError(404, "NOT_FOUND", "Không tìm thấy phiếu đặt bàn");
        }

        const existing = await tx.reservation.findUnique({
          where: { id: body.id },
          include: RESERVATION_INCLUDE,
        });
        if (!existing) {
          throw new ReservationError(404, "NOT_FOUND", "Không tìm thấy phiếu đặt bàn");
        }

        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: existing.branchId,
          })
        ) {
          throw new ReservationError(403, "FORBIDDEN", "Forbidden");
        }

        const nextStatus = body.status ?? existing.status;

        if (existing.status === ReservationStatus.SEATED) {
          if (body.status !== undefined && body.status !== ReservationStatus.SEATED) {
            throw new ReservationError(
              409,
              "INVALID_STATUS_TRANSITION",
              "Đặt bàn đã nhận bàn, không thể chuyển về trạng thái khác",
            );
          }
          if (
            (body.tableId !== undefined && body.tableId !== existing.tableId) ||
            parsedReservedAt !== undefined
          ) {
            throw new ReservationError(
              409,
              "RESERVATION_ALREADY_SEATED",
              "Đặt bàn đã nhận bàn, không thể thay đổi bàn hoặc giờ hẹn tại đây",
            );
          }
        } else if (nextStatus === ReservationStatus.SEATED) {
          throw new ReservationError(
            400,
            "USE_SEAT_ENDPOINT",
            "Vui lòng sử dụng thao tác Nhận bàn (/seat) để xếp khách vào bàn",
          );
        }

        if (body.customerId) {
          const customer = await tx.customer.findFirst({
            where: { id: body.customerId, branchId: existing.branchId },
            select: { id: true },
          });
          if (!customer) {
            throw new ReservationError(
              404,
              "CUSTOMER_NOT_FOUND",
              "Không tìm thấy khách hàng trong chi nhánh này",
            );
          }
        }

        if (body.preOrderItems && body.preOrderItems.length > 0) {
          const uniqueVariantIds = [...new Set(body.preOrderItems.map((i) => i.variantId))];
          const variants = await tx.productVariant.findMany({
            where: { id: { in: uniqueVariantIds }, isActive: true, product: { isActive: true } },
            select: { id: true },
          });
          if (variants.length !== uniqueVariantIds.length) {
            throw new ReservationError(
              400,
              "INVALID_PREORDER_ITEM",
              "Một hoặc nhiều món đặt trước không tồn tại hoặc đã ngừng kinh doanh",
            );
          }
        }

        const nextTableId = body.tableId !== undefined ? body.tableId : existing.tableId;
        const nextReservedAt = parsedReservedAt ?? existing.reservedAt;
        const nextDurationMinutes = body.durationMinutes ?? existing.durationMinutes;
        const nextCustomerName = body.customerName ?? existing.customerName;

        const isNextActive =
          nextStatus === ReservationStatus.PENDING || nextStatus === ReservationStatus.CONFIRMED;
        const scheduleOrTableChanged =
          body.tableId !== undefined ||
          parsedReservedAt !== undefined ||
          body.durationMinutes !== undefined ||
          (existing.status !== nextStatus && isNextActive);

        if (nextTableId && isNextActive && scheduleOrTableChanged) {
          await assertNoTableOverlapInTx(tx, {
            branchId: existing.branchId,
            tableId: nextTableId,
            reservedAt: nextReservedAt,
            durationMinutes: nextDurationMinutes,
            excludeReservationId: existing.id,
          });
        }

        // Compensating deposit refund ledger entries when cancelling with refundDeposit === true
        const existingDeposit = Math.max(0, Math.round(toNumber(existing.depositAmount, 0)));
        let depositRefunded = false;
        if (
          existing.status !== ReservationStatus.CANCELLED &&
          nextStatus === ReservationStatus.CANCELLED &&
          body.refundDeposit === true &&
          existingDeposit > 0
        ) {
          const refundMethod = existing.depositMethod ?? PaymentMethod.CASH;
          const creditAccount = refundMethod === PaymentMethod.CASH ? "1111" : "1121";
          const refundCashCode = await resolveUniqueCashCode(
            tx,
            existing.branchId,
            `PC-HC-${existing.code}`,
          );

          const originalDepositCash = await tx.cashEntry.findFirst({
            where: {
              branchId: existing.branchId,
              code: `PT-COC-${existing.code}`,
              type: CashEntryType.INCOME,
              status: CashEntryStatus.ACTIVE,
              reversedBy: { is: null },
            },
            select: { id: true },
          });

          await tx.cashEntry.create({
            data: {
              branchId: existing.branchId,
              code: refundCashCode,
              type: CashEntryType.EXPENSE,
              category: "Hoàn cọc đặt bàn",
              partner: nextCustomerName,
              amount: existingDeposit,
              createdDate: getVnDateKey(),
              note: `Hoàn tiền đặt cọc đặt bàn ${existing.code} (${refundMethod})`,
              status: CashEntryStatus.ACTIVE,
              userId: auth.userId,
              reversesEntryId: originalDepositCash?.id ?? null,
            },
          });

          await tx.accountingEntry.create({
            data: {
              branchId: existing.branchId,
              doc: `HC-${existing.code}`,
              debit: "131_DEPOSIT",
              credit: creditAccount,
              amount: existingDeposit,
              note: `Hoàn tiền đặt cọc đặt bàn ${existing.code} - ${nextCustomerName}`,
            },
          });

          depositRefunded = true;
        }

        const updated = await tx.reservation.update({
          where: { id: existing.id },
          data: {
            ...(body.customerName !== undefined ? { customerName: body.customerName } : {}),
            ...(body.customerPhone !== undefined ? { customerPhone: body.customerPhone } : {}),
            ...(body.customerId !== undefined ? { customerId: body.customerId } : {}),
            ...(body.tableId !== undefined ? { tableId: body.tableId } : {}),
            ...(parsedReservedAt !== undefined ? { reservedAt: parsedReservedAt } : {}),
            ...(body.durationMinutes !== undefined ? { durationMinutes: body.durationMinutes } : {}),
            ...(body.adultsCount !== undefined ? { adultsCount: body.adultsCount } : {}),
            ...(body.childrenCount !== undefined ? { childrenCount: body.childrenCount } : {}),
            ...(body.guestCount !== undefined
              ? { guestCount: body.guestCount }
              : body.adultsCount !== undefined || body.childrenCount !== undefined
                ? {
                    guestCount: Math.max(
                      1,
                      (body.adultsCount ?? existing.adultsCount) +
                        (body.childrenCount ?? existing.childrenCount),
                    ),
                  }
                : {}),
            ...(body.status !== undefined ? { status: body.status } : {}),
            ...(body.note !== undefined ? { note: body.note } : {}),
            ...(body.preOrderItems !== undefined
              ? {
                  preOrderItems:
                    body.preOrderItems === null
                      ? ([] as Prisma.InputJsonValue)
                      : (body.preOrderItems.map((item) => ({
                          variantId: item.variantId,
                          qty: Number((item.qty ?? item.quantity ?? 1).toFixed(3)),
                          note: item.note?.trim() || null,
                        })) as Prisma.InputJsonValue),
                }
              : {}),
          },
          include: RESERVATION_INCLUDE,
        });

        const oldSerialized = serializeReservation(existing);
        const newSerialized = serializeReservation(updated);

        await tx.auditLog.create({
          data: {
            branchId: existing.branchId,
            userId: auth.userId,
            action: "reservation.update",
            entity: "Reservation",
            entityId: updated.id,
            oldValue: toAuditJson(oldSerialized),
            newValue: toAuditJson({
              ...newSerialized,
              depositRefunded,
            }),
            ipAddress,
          },
        });

        return { reservation: newSerialized, branchId: updated.branchId, depositRefunded };
      }),
    );

    emitBranchEvent(result.branchId, "reservation:updated", result.reservation);

    return Response.json({
      reservation: result.reservation,
      depositRefunded: result.depositRefunded,
    });
  } catch (error) {
    if (error instanceof ReservationError) {
      return Response.json(
        { error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "PATCH /api/pos/reservations");
  }
}
