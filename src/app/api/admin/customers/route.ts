import crypto from "node:crypto";
import { CashEntryStatus, CashEntryType, Prisma, Role } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { withSerializableRetry } from "@/lib/db-retry";
import { getVnDateKey, toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  parsePagination,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const CreateCustomerSchema = z.object({
  branchId: z.string().trim().optional(),
  code: z.string().trim().min(1, "Mã khách hàng không được trống").max(40),
  name: z.string().trim().min(1, "Tên khách hàng không được trống").max(120),
  phone: z.string().trim().max(30).optional(),
  group: z.string().trim().min(1).max(50).optional(),
  points: z.number().int("Điểm phải là số nguyên").min(0, "Điểm không được âm").optional(),
  debt: z.number().finite().min(0, "Công nợ không được âm").optional(),
  status: z.string().trim().min(1).max(50).optional(),
});

const UpdateCustomerSchema = z.object({
  id: z.string().trim().min(1),
  branchId: z.string().trim().optional(),
  code: z.string().trim().min(1).max(40).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().max(30).optional(),
  group: z.string().trim().min(1).max(50).optional(),
  points: z.number().int("Điểm phải là số nguyên").min(0, "Điểm không được âm").optional(),
  debt: z.number().finite().min(0, "Công nợ không được âm").optional(),
  settleDebtAmount: z.number().finite().positive("Số tiền thu nợ phải lớn hơn 0").optional(),
  paymentMethod: z.enum(["CASH", "TRANSFER", "CARD", "VIETQR"]).optional(),
  adjustmentReason: z.string().trim().max(300).optional(),
  status: z.string().trim().min(1).max(50).optional(),
});

const DeleteCustomerSchema = z.object({
  id: z.string().trim().min(1),
});

function serializeCustomer(c: {
  id: string;
  branchId: string;
  code: string;
  name: string;
  phone: string;
  group: string;
  points: number;
  debt: unknown;
  status: string;
}) {
  return {
    id: c.id,
    branchId: c.branchId,
    code: c.code,
    name: c.name,
    phone: c.phone,
    group: c.group,
    points: c.points,
    debt: Math.round(toNumber(c.debt, 0)),
    status: c.status,
  };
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

export async function GET(request: Request) {
  // Allow both POS & ADMIN sessions that hold `customer.read` so POS cashier can load real customers.
  const guard = await requirePermission("customer.read");
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      guard.auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;

    const { page, pageSize, skip, take } = parsePagination(request, 50, 200);
    const q = url.searchParams.get("q")?.trim();
    const status = url.searchParams.get("status")?.trim();
    const hasDebtParam = url.searchParams.get("hasDebt")?.trim().toLowerCase();

    const where: Prisma.CustomerWhereInput = {
      branchId: branchScope.branchId,
      ...(status && status !== "Tất cả" && status.toUpperCase() !== "ALL" ? { status } : {}),
      ...(hasDebtParam === "true" || hasDebtParam === "1" ? { debt: { gt: 0 } } : {}),
      ...(q
        ? {
            OR: [
              { code: { contains: q, mode: "insensitive" } },
              { name: { contains: q, mode: "insensitive" } },
              { phone: { contains: q, mode: "insensitive" } },
              { group: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    const [total, agg, customers] = await Promise.all([
      prisma.customer.count({ where }),
      prisma.customer.aggregate({
        where,
        _sum: { points: true, debt: true },
      }),
      prisma.customer.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
    ]);

    const rows = customers.map(serializeCustomer);
    return Response.json({
      rows,
      customers: rows,
      page,
      pageSize,
      total,
      summary: {
        totalCount: total,
        totalPoints: Math.round(toNumber(agg._sum.points, 0)),
        totalDebt: Math.round(toNumber(agg._sum.debt, 0)),
      },
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.customers.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("customer.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, CreateCustomerSchema);
  if (!parsed.ok) return parsed.response;

  const url = new URL(request.url);
  const requestedBranchId = parsed.data.branchId ?? url.searchParams.get("branchId");
  const branchScope = await resolveScopedBranchId(auth, requestedBranchId);
  if (!branchScope.ok) return branchScope.response;

  const ipAddress = getClientIp(request);

  try {
    const row = await prisma.$transaction(async (tx) => {
      const created = await tx.customer.create({
        data: {
          branchId: branchScope.branchId,
          code: parsed.data.code,
          name: parsed.data.name,
          phone: parsed.data.phone ?? "",
          group: parsed.data.group ?? "Thường",
          points: parsed.data.points ?? 0,
          debt: Math.round(parsed.data.debt ?? 0),
          status: parsed.data.status ?? "Đang phục vụ",
        },
      });

      const serialized = serializeCustomer(created);

      await tx.auditLog.create({
        data: {
          branchId: branchScope.branchId,
          userId: auth.userId,
          action: "customer.create",
          entity: "Customer",
          entityId: created.id,
          newValue: toAuditJson(serialized),
          ipAddress,
        },
      });

      return serialized;
    });

    return Response.json({ row }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.customers.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("customer.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, UpdateCustomerSchema);
  if (!parsed.ok) return parsed.response;

  const url = new URL(request.url);
  const requestedBranchId = parsed.data.branchId ?? url.searchParams.get("branchId");
  const branchScope = await resolveScopedBranchId(auth, requestedBranchId);
  if (!branchScope.ok) return branchScope.response;

  const ipAddress = getClientIp(request);
  const {
    id,
    code,
    name,
    phone,
    group,
    points,
    debt,
    settleDebtAmount,
    paymentMethod,
    adjustmentReason,
    status,
  } = parsed.data;

  try {
    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT "id" FROM "Customer" WHERE "id" = ${id} AND "branchId" = ${branchScope.branchId} FOR UPDATE`,
        );
        if (lockedRows.length === 0) {
          throw new ApiHttpError(404, "Không tìm thấy khách hàng trong chi nhánh này");
        }

        const existing = await tx.customer.findFirst({
          where: { id, branchId: branchScope.branchId },
        });
        if (!existing) {
          throw new ApiHttpError(404, "Không tìm thấy khách hàng trong chi nhánh này");
        }

        const currentDebt = Math.max(0, Math.round(toNumber(existing.debt, 0)));
        const currentPoints = existing.points;

        let nextDebt: number | undefined;
        let debtDecreaseForLedger = 0;

        if (settleDebtAmount !== undefined) {
          const roundedSettle = Math.round(settleDebtAmount);
          if (roundedSettle <= 0) {
            throw new ApiHttpError(400, "Số tiền thu công nợ phải lớn hơn 0");
          }
          if (roundedSettle > currentDebt) {
            throw new ApiHttpError(
              400,
              `Số tiền thu (${roundedSettle.toLocaleString("vi-VN")} đ) vượt quá công nợ hiện tại (${currentDebt.toLocaleString("vi-VN")} đ)`,
            );
          }
          nextDebt = currentDebt - roundedSettle;
          debtDecreaseForLedger = roundedSettle;
        } else if (debt !== undefined) {
          const roundedTarget = Math.max(0, Math.round(debt));
          if (roundedTarget !== currentDebt) {
            nextDebt = roundedTarget;
            debtDecreaseForLedger = Math.max(0, currentDebt - roundedTarget);
          }
        }

        const pointsChanged = points !== undefined && points !== currentPoints;
        const debtChanged = nextDebt !== undefined && nextDebt !== currentDebt;

        // Anti-fraud guard: block ledgerless direct points/debt mutations
        if (pointsChanged || debtChanged) {
          if (auth.role !== Role.ADMIN && auth.role !== Role.MANAGER) {
            throw new ApiHttpError(
              403,
              "Chỉ Quản trị viên hoặc Quản lý chi nhánh mới có quyền điều chỉnh điểm tích lũy hoặc công nợ",
            );
          }
          const cleanReason = (adjustmentReason ?? "").trim();
          if (cleanReason.length < 3) {
            throw new ApiHttpError(
              400,
              "Không được chỉnh sửa trực tiếp điểm tích lũy hoặc công nợ mà thiếu lý do điều chỉnh (tối thiểu 3 ký tự)",
            );
          }
        }

        const cleanReason = (adjustmentReason ?? "").trim();
        let cashEntryCode: string | null = null;

        // Whenever customer debt decreases, post append-only CashEntry(INCOME) + AccountingEntry(1111/1121 vs 131)
        if (debtDecreaseForLedger > 0) {
          const codeSlug = existing.code.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toUpperCase() || "KH";
          const baseCode = `TCN-${codeSlug}-${Date.now().toString(36).slice(-4).toUpperCase()}`;
          cashEntryCode = await resolveUniqueCashCode(tx, branchScope.branchId, baseCode);

          const debitAccount =
            !paymentMethod || paymentMethod === "CASH" ? "1111" : "1121";

          await tx.cashEntry.create({
            data: {
              branchId: branchScope.branchId,
              code: cashEntryCode,
              type: CashEntryType.INCOME,
              category: "Thu hồi công nợ",
              partner: existing.name,
              amount: debtDecreaseForLedger,
              createdDate: getVnDateKey(),
              note: `Thu công nợ khách hàng ${existing.code} (${existing.name}): ${cleanReason}`,
              status: CashEntryStatus.ACTIVE,
              userId: auth.userId,
            },
          });

          await tx.accountingEntry.create({
            data: {
              branchId: branchScope.branchId,
              doc: cashEntryCode,
              debit: debitAccount,
              credit: "131",
              amount: debtDecreaseForLedger,
              note: `Thu hồi công nợ khách hàng ${existing.code} (${existing.name}): ${cleanReason}`,
            },
          });
        }

        const updated = await tx.customer.update({
          where: { id: existing.id },
          data: {
            ...(code !== undefined ? { code } : {}),
            ...(name !== undefined ? { name } : {}),
            ...(phone !== undefined ? { phone } : {}),
            ...(group !== undefined ? { group } : {}),
            ...(pointsChanged ? { points } : {}),
            ...(debtChanged ? { debt: nextDebt } : {}),
            ...(status !== undefined ? { status } : {}),
          },
        });

        const oldSerialized = serializeCustomer(existing);
        const newSerialized = serializeCustomer(updated);

        if (debtChanged) {
          await tx.auditLog.create({
            data: {
              branchId: branchScope.branchId,
              userId: auth.userId,
              action: "customer.debt_adjust",
              entity: "Customer",
              entityId: updated.id,
              oldValue: toAuditJson({ debt: currentDebt }),
              newValue: toAuditJson({
                debt: newSerialized.debt,
                debtDelta: newSerialized.debt - currentDebt,
                settleDebtAmount: settleDebtAmount ?? null,
                paymentMethod: paymentMethod ?? "CASH",
                cashEntryCode,
                adjustmentReason: cleanReason,
              }),
              ipAddress,
            },
          });
        }

        if (pointsChanged) {
          await tx.auditLog.create({
            data: {
              branchId: branchScope.branchId,
              userId: auth.userId,
              action: "customer.points_adjust",
              entity: "Customer",
              entityId: updated.id,
              oldValue: toAuditJson({ points: currentPoints }),
              newValue: toAuditJson({
                points: newSerialized.points,
                pointsDelta: newSerialized.points - currentPoints,
                adjustmentReason: cleanReason,
              }),
              ipAddress,
            },
          });
        }

        const profileChanged =
          (code !== undefined && code !== existing.code) ||
          (name !== undefined && name !== existing.name) ||
          (phone !== undefined && phone !== existing.phone) ||
          (group !== undefined && group !== existing.group) ||
          (status !== undefined && status !== existing.status);

        if (profileChanged || (!debtChanged && !pointsChanged)) {
          await tx.auditLog.create({
            data: {
              branchId: branchScope.branchId,
              userId: auth.userId,
              action: "customer.update",
              entity: "Customer",
              entityId: updated.id,
              oldValue: toAuditJson(oldSerialized),
              newValue: toAuditJson(newSerialized),
              ipAddress,
            },
          });
        }

        return { row: newSerialized, cashEntryCode };
      }),
    );

    return Response.json(result);
  } catch (error) {
    return handleAdminApiError(error, "admin.customers.PATCH");
  }
}

export async function DELETE(request: Request) {
  const guard = await requirePermission("customer.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const url = new URL(request.url);
  const branchScope = await resolveScopedBranchId(auth, url.searchParams.get("branchId"));
  if (!branchScope.ok) return branchScope.response;

  const parsed = await parseDeleteJsonOrQuery(request, DeleteCustomerSchema, (u) => {
    const id = u.searchParams.get("id");
    return id ? { id } : undefined;
  });
  if (!parsed.ok) return parsed.response;

  const ipAddress = getClientIp(request);
  const { id } = parsed.data;

  try {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.customer.findFirst({
        where: { id, branchId: branchScope.branchId },
      });
      if (!existing) {
        throw new ApiHttpError(404, "Không tìm thấy khách hàng trong chi nhánh này");
      }

      const linkedOrders = await tx.order.count({ where: { customerId: existing.id } });
      if (linkedOrders > 0) {
        throw new ApiHttpError(
          409,
          "Khách hàng đã có lịch sử hóa đơn, không thể xóa. Vui lòng chuyển trạng thái sang Tạm ngừng.",
        );
      }

      await tx.customer.delete({ where: { id: existing.id } });

      await tx.auditLog.create({
        data: {
          branchId: branchScope.branchId,
          userId: auth.userId,
          action: "customer.delete",
          entity: "Customer",
          entityId: existing.id,
          oldValue: toAuditJson(serializeCustomer(existing)),
          ipAddress,
        },
      });
    });

    return Response.json({ ok: true, id });
  } catch (error) {
    return handleAdminApiError(error, "admin.customers.DELETE");
  }
}
