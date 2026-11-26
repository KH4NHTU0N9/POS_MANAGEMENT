import { CashEntryStatus, CashEntryType } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { getVnDateKey, toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseTake,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

function parseCashType(input: string): CashEntryType | null {
  const trimmed = input.trim();
  if (trimmed === "Thu" || trimmed.toUpperCase() === "INCOME") return CashEntryType.INCOME;
  if (trimmed === "Chi" || trimmed.toUpperCase() === "EXPENSE") return CashEntryType.EXPENSE;
  return null;
}

const CreateCashEntrySchema = z.object({
  code: z.string().trim().min(1, "Mã phiếu không được trống").max(40),
  type: z
    .string()
    .trim()
    .refine((v) => parseCashType(v) !== null, {
      message: "Loại phiếu phải là Thu (INCOME) hoặc Chi (EXPENSE)",
    }),
  category: z.string().trim().min(1).max(80).optional(),
  partner: z.string().trim().min(1, "Đối tượng không được trống").max(120),
  amount: z.number().finite().positive("Số tiền phải lớn hơn 0"),
  createdDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày phải có định dạng YYYY-MM-DD")
    .optional(),
  note: z.string().trim().max(500).nullable().optional(),
});

const PatchCashEntrySchema = z.object({
  id: z.string().trim().min(1),
  action: z.literal("cancel"),
});

function serializeCashEntry(e: {
  id: string;
  branchId: string;
  code: string;
  type: CashEntryType;
  category: string;
  partner: string;
  amount: unknown;
  createdDate: string;
  note: string | null;
  status: CashEntryStatus;
  orderId: string | null;
  userId: string | null;
  reversesEntryId: string | null;
  reversedBy?: { id: string; code: string } | null;
  createdAt: Date;
}) {
  const isReversed = Boolean(e.reversedBy);
  const isReversal = Boolean(e.reversesEntryId);
  const effectiveStatus =
    isReversed || e.status === CashEntryStatus.CANCELLED
      ? CashEntryStatus.CANCELLED
      : CashEntryStatus.ACTIVE;

  return {
    id: e.id,
    branchId: e.branchId,
    code: e.code,
    type: e.type === CashEntryType.INCOME ? ("Thu" as const) : ("Chi" as const),
    rawType: e.type,
    category: e.category,
    partner: e.partner,
    amount: Math.round(toNumber(e.amount, 0)),
    createdDate: e.createdDate,
    note: e.note ?? "",
    status: effectiveStatus === CashEntryStatus.ACTIVE ? ("Hiệu lực" as const) : ("Đã hủy" as const),
    rawStatus: effectiveStatus,
    isReversed,
    isReversal,
    reversesEntryId: e.reversesEntryId,
    reversedById: e.reversedBy?.id ?? null,
    reversedByCode: e.reversedBy?.code ?? null,
    orderId: e.orderId,
    userId: e.userId,
    createdAt: e.createdAt.toISOString(),
  };
}

export async function GET(request: Request) {
  const guard = await requirePermission("cashflow.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      guard.auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;

    const branchId = branchScope.branchId;
    const take = parseTake(request);
    const typeParam = url.searchParams.get("type")?.trim();
    const statusParam = url.searchParams.get("status")?.trim();
    const q = url.searchParams.get("q")?.trim();

    let typeFilter: CashEntryType | undefined;
    if (typeParam && typeParam !== "Tất cả" && typeParam.toUpperCase() !== "ALL") {
      const parsedType = parseCashType(typeParam);
      if (!parsedType) {
        return Response.json({ error: "Loại phiếu lọc không hợp lệ" }, { status: 400 });
      }
      typeFilter = parsedType;
    }

    let statusFilter: CashEntryStatus | undefined;
    if (statusParam && statusParam !== "Tất cả" && statusParam.toUpperCase() !== "ALL") {
      if (statusParam === "Hiệu lực" || statusParam.toUpperCase() === "ACTIVE") {
        statusFilter = CashEntryStatus.ACTIVE;
      } else if (statusParam === "Đã hủy" || statusParam.toUpperCase() === "CANCELLED") {
        statusFilter = CashEntryStatus.CANCELLED;
      } else {
        return Response.json({ error: "Trạng thái lọc không hợp lệ" }, { status: 400 });
      }
    }

    const statusWhere =
      statusFilter === CashEntryStatus.ACTIVE
        ? { status: CashEntryStatus.ACTIVE, reversedBy: { is: null } }
        : statusFilter === CashEntryStatus.CANCELLED
          ? {
              OR: [
                { status: CashEntryStatus.CANCELLED },
                { reversedBy: { isNot: null } },
              ],
            }
          : {};

    const searchWhere = q
      ? {
          OR: [
            { code: { contains: q, mode: "insensitive" as const } },
            { partner: { contains: q, mode: "insensitive" as const } },
            { category: { contains: q, mode: "insensitive" as const } },
            { note: { contains: q, mode: "insensitive" as const } },
          ],
        }
      : {};

    const [entries, activeTotals] = await Promise.all([
      prisma.cashEntry.findMany({
        where: {
          AND: [
            { branchId },
            ...(typeFilter ? [{ type: typeFilter }] : []),
            statusWhere,
            searchWhere,
          ],
        },
        include: {
          reversedBy: { select: { id: true, code: true } },
        },
        orderBy: [{ createdDate: "desc" }, { createdAt: "desc" }],
        take,
      }),
      // Summary is ALWAYS computed across effective active (non-reversed, non-reversal) entries of the branch.
      // Because every reversal entry posts the exact original amount on the opposite side, excluding both
      // reversed originals and their compensating reversals produces exact net income, expense, and balance.
      prisma.cashEntry.groupBy({
        by: ["type"],
        where: {
          branchId,
          status: CashEntryStatus.ACTIVE,
          reversedBy: { is: null },
          reversesEntryId: null,
        },
        _sum: { amount: true },
      }),
    ]);

    let totalIncome = 0;
    let totalExpense = 0;
    for (const row of activeTotals) {
      const amount = Math.round(toNumber(row._sum.amount, 0));
      if (row.type === CashEntryType.INCOME) totalIncome = amount;
      if (row.type === CashEntryType.EXPENSE) totalExpense = amount;
    }

    return Response.json({
      entries: entries.map(serializeCashEntry),
      summary: {
        totalIncome,
        totalExpense,
        balance: totalIncome - totalExpense,
      },
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.cashflow.GET");
  }
}

