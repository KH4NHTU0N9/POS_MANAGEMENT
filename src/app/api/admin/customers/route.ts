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

