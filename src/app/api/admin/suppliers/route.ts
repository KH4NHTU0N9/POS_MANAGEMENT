import crypto from "node:crypto";
import {
  CashEntryStatus,
  CashEntryType,
  DocumentStatus,
  DocumentType,
  Prisma,
  Role,
} from "@prisma/client";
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
  parseTake,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const OptionalEmailSchema = z
  .string()
  .trim()
  .max(160)
  .refine((v) => v.length === 0 || EMAIL_RE.test(v), "Email không hợp lệ")
  .nullable()
  .optional();

const CreateSupplierSchema = z.object({
  action: z.literal("create").optional(),
  branchId: z.string().uuid().nullable().optional(),
  isGlobal: z.boolean().optional(),
  code: z.string().trim().min(1, "Mã nhà cung cấp không được trống").max(40),
  name: z.string().trim().min(1, "Tên nhà cung cấp không được trống").max(160),
  phone: z.string().trim().max(30).nullable().optional(),
  email: OptionalEmailSchema,
  address: z.string().trim().max(300).nullable().optional(),
  taxCode: z.string().trim().max(40).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
  isActive: z.boolean().optional(),
});

const PaySupplierDebtSchema = z.object({
  action: z.literal("pay"),
  branchId: z.string().uuid().optional(),
  supplierId: z.string().uuid("Mã nhà cung cấp không hợp lệ"),
  amount: z.number().finite("Số tiền thanh toán không hợp lệ").positive("Số tiền trả nợ phải lớn hơn 0"),
  paymentMethod: z.enum(["CASH", "TRANSFER", "CARD", "VIETQR"]).default("CASH"),
  note: z.string().trim().max(500).nullable().optional(),
  createdDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày phải có định dạng YYYY-MM-DD")
    .optional(),
});

const PostSupplierSchema = z.union([PaySupplierDebtSchema, CreateSupplierSchema]);

const UpdateSupplierSchema = z.object({
  id: z.string().uuid("Mã nhà cung cấp không hợp lệ"),
  branchId: z.string().uuid().optional(),
  code: z.string().trim().min(1, "Mã nhà cung cấp không được trống").max(40).optional(),
  name: z.string().trim().min(1, "Tên nhà cung cấp không được trống").max(160).optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  email: OptionalEmailSchema,
  address: z.string().trim().max(300).nullable().optional(),
  taxCode: z.string().trim().max(40).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
  isActive: z.boolean().optional(),
});

const DeleteSupplierSchema = z.object({
  id: z.string().uuid("Mã nhà cung cấp không hợp lệ"),
});

function normalizeNullableText(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function roundMoney(value: number): number {
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? 0 : rounded;
}

async function resolveUniqueCashCode(
  tx: Prisma.TransactionClient,
  branchId: string,
  baseCode: string,
): Promise<string> {
  const safeBase = baseCode.slice(0, 34);
  const taken = await tx.cashEntry.findUnique({
    where: { branchId_code: { branchId, code: safeBase } },
    select: { id: true },
  });
  if (!taken) return safeBase;
  return `${safeBase}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`.slice(0, 40);
}

type PaymentSummaryItem = {
  id: string;
  code: string;
  amount: number;
  category: string;
  createdDate: string;
  note: string;
  createdAt: string;
};

function serializeSupplier(
  s: {
    id: string;
    branchId: string | null;
    code: string;
    name: string;
    phone: string | null;
    email: string | null;
    address: string | null;
    taxCode: string | null;
    note: string | null;
    debt: unknown;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
  },
  stats?: {
    documentCount: number;
    totalPurchased: number;
    totalReturned: number;
    totalPaid: number;
    recentPayments: PaymentSummaryItem[];
  },
) {
  const recentPayments = stats?.recentPayments ?? [];
  return {
    id: s.id,
    branchId: s.branchId,
    code: s.code,
    name: s.name,
    phone: s.phone ?? "",
    email: s.email ?? "",
    address: s.address ?? "",
    taxCode: s.taxCode ?? "",
    note: s.note ?? "",
    debt: toNumber(s.debt, 0),
    isActive: s.isActive,
    documentCount: stats?.documentCount ?? 0,
    totalPurchased: stats?.totalPurchased ?? 0,
    totalReturned: stats?.totalReturned ?? 0,
    totalPaid: stats?.totalPaid ?? 0,
    recentPayments,
    cashEntries: recentPayments,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}

export async function GET(request: Request) {
  const guard = await requirePermission("inventory.read", { channel: "ADMIN" });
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
    const q = url.searchParams.get("q")?.trim() ?? "";
    const statusParam = url.searchParams.get("status")?.trim().toLowerCase() ?? "";
    const hasDebtParam = url.searchParams.get("hasDebt")?.trim().toLowerCase() ?? "";

    const scopeWhere: Prisma.SupplierWhereInput = {
      OR: [{ branchId }, { branchId: null }],
    };

    const filterWhere: Prisma.SupplierWhereInput = {
      AND: [
        scopeWhere,
        ...(statusParam === "active"
          ? [{ isActive: true }]
          : statusParam === "inactive"
            ? [{ isActive: false }]
            : []),
        ...(hasDebtParam === "true" || hasDebtParam === "1" ? [{ debt: { gt: 0 } }] : []),
        ...(q
          ? [
              {
                OR: [
                  { code: { contains: q, mode: "insensitive" as const } },
                  { name: { contains: q, mode: "insensitive" as const } },
                  { phone: { contains: q, mode: "insensitive" as const } },
                  { email: { contains: q, mode: "insensitive" as const } },
                  { taxCode: { contains: q, mode: "insensitive" as const } },
                ],
              },
            ]
          : []),
      ],
    };

    const [suppliers, totalSuppliers, activeSuppliers, debtAgg] = await Promise.all([
      prisma.supplier.findMany({
        where: filterWhere,
        orderBy: [{ isActive: "desc" }, { debt: "desc" }, { name: "asc" }],
        take,
      }),
      prisma.supplier.count({ where: scopeWhere }),
      prisma.supplier.count({ where: { AND: [scopeWhere, { isActive: true }] } }),
      prisma.supplier.aggregate({
        where: scopeWhere,
        _sum: { debt: true },
      }),
    ]);

    const supplierIds = suppliers.map((s) => s.id);
    const [docGroups, paymentRows] =
      supplierIds.length > 0
        ? await Promise.all([
            prisma.inventoryDocument.groupBy({
              by: ["supplierId", "type", "status"],
              where: {
                branchId,
                supplierId: { in: supplierIds },
              },
              _count: { _all: true },
              _sum: { totalAmount: true },
            }),
            prisma.cashEntry.findMany({
              where: {
                branchId,
                supplierId: { in: supplierIds },
                type: CashEntryType.EXPENSE,
                status: CashEntryStatus.ACTIVE,
                reversesEntryId: null,
                reversedBy: { is: null },
              },
              select: {
                id: true,
                supplierId: true,
                code: true,
                amount: true,
                category: true,
                createdDate: true,
                note: true,
                createdAt: true,
              },
              orderBy: [{ createdDate: "desc" }, { createdAt: "desc" }],
            }),
          ])
        : [[], []];

    const statsBySupplier = new Map<
      string,
      {
        documentCount: number;
        totalPurchased: number;
        totalReturned: number;
        totalPaid: number;
        recentPayments: PaymentSummaryItem[];
      }
    >();

    const ensureStats = (supplierId: string) => {
      let entry = statsBySupplier.get(supplierId);
      if (!entry) {
        entry = {
          documentCount: 0,
          totalPurchased: 0,
          totalReturned: 0,
          totalPaid: 0,
          recentPayments: [],
        };
        statsBySupplier.set(supplierId, entry);
      }
      return entry;
    };

    for (const grp of docGroups) {
      if (!grp.supplierId) continue;
      const entry = ensureStats(grp.supplierId);
      entry.documentCount += grp._count._all;
      const sumAmount = toNumber(grp._sum.totalAmount, 0);
      if (
        grp.status === DocumentStatus.COMPLETED &&
        (grp.type === DocumentType.PO || grp.type === DocumentType.GRN)
      ) {
        entry.totalPurchased = roundMoney(entry.totalPurchased + sumAmount);
      } else if (
        grp.status === DocumentStatus.COMPLETED &&
        grp.type === DocumentType.PURCHASE_RETURN
      ) {
        entry.totalReturned = roundMoney(entry.totalReturned + sumAmount);
      }
    }

    for (const pay of paymentRows) {
      if (!pay.supplierId) continue;
      const entry = ensureStats(pay.supplierId);
      const amount = roundMoney(toNumber(pay.amount, 0));
      entry.totalPaid = roundMoney(entry.totalPaid + amount);
      if (entry.recentPayments.length < 10) {
        entry.recentPayments.push({
          id: pay.id,
          code: pay.code,
          amount,
          category: pay.category,
          createdDate: pay.createdDate,
          note: pay.note ?? "",
          createdAt: pay.createdAt.toISOString(),
        });
      }
    }

    const rows = suppliers.map((s) => serializeSupplier(s, statsBySupplier.get(s.id)));
    const totalDebt = roundMoney(toNumber(debtAgg._sum.debt, 0));
    const kpis = {
      totalSuppliers,
      activeSuppliers,
      totalDebt,
    };

    return Response.json({
      rows,
      suppliers: rows,
      kpis,
      summary: kpis,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.suppliers.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("inventory.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, PostSupplierSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const url = new URL(request.url);
  const ipAddress = getClientIp(request);

  // Action 2: Pay supplier accounts payable debt
  if (body.action === "pay") {
    const branchScope = await resolveScopedBranchId(
      auth,
      body.branchId ?? url.searchParams.get("branchId"),
    );
    if (!branchScope.ok) return branchScope.response;
    const branchId = branchScope.branchId;

    try {
      const result = await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const locked = await tx.$queryRaw<Array<{ id: string }>>(
            Prisma.sql`SELECT "id" FROM "Supplier" WHERE "id" = ${body.supplierId} FOR UPDATE`,
          );
          if (locked.length === 0) {
            throw new ApiHttpError(404, "Không tìm thấy nhà cung cấp");
          }

          const supplier = await tx.supplier.findUnique({
            where: { id: body.supplierId },
          });
          if (!supplier || (supplier.branchId !== null && supplier.branchId !== branchId)) {
            throw new ApiHttpError(404, "Không tìm thấy nhà cung cấp trong chi nhánh này");
          }

          const currentDebt = roundMoney(Math.max(0, toNumber(supplier.debt, 0)));
          const payAmount = roundMoney(body.amount);
          if (payAmount <= 0) {
            throw new ApiHttpError(400, "Số tiền trả nợ phải lớn hơn 0");
          }
          if (payAmount > currentDebt) {
            throw new ApiHttpError(
              400,
              "Số tiền trả vượt quá công nợ hiện tại của nhà cung cấp",
              "PAYMENT_EXCEEDS_DEBT",
            );
          }

          const nextDebt = Math.max(0, roundMoney(currentDebt - payAmount));
          const updatedSupplier = await tx.supplier.update({
            where: { id: supplier.id },
            data: { debt: nextDebt },
          });

          const codeSlug =
            supplier.code
              .replace(/[^a-zA-Z0-9]/g, "")
              .slice(0, 10)
              .toUpperCase() || "NCC";
          const baseCashCode = `PC-NCC-${codeSlug}-${Date.now().toString(36).slice(-4).toUpperCase()}`;
          const cashCode = await resolveUniqueCashCode(tx, branchId, baseCashCode);
          const createdDate = body.createdDate ?? getVnDateKey();
          const cleanNote = body.note?.trim() ?? "";

          const cashNote = cleanNote
            ? `Chi trả nợ NCC ${supplier.code} (${supplier.name}) [${body.paymentMethod}]: ${cleanNote}`
            : `Chi trả nợ NCC ${supplier.code} (${supplier.name}) [${body.paymentMethod}]`;

          const cashEntry = await tx.cashEntry.create({
            data: {
              branchId,
              code: cashCode,
              type: CashEntryType.EXPENSE,
              category: "Trả nợ nhà cung cấp",
              partner: supplier.name,
              supplierId: supplier.id,
              amount: payAmount,
              createdDate,
              note: cashNote,
              status: CashEntryStatus.ACTIVE,
              userId: auth.userId,
            },
          });

          const creditAccount = body.paymentMethod === "CASH" ? "1111" : "1121";
          const accountingNote = cleanNote
            ? `Chi trả nợ NCC ${supplier.code} (${supplier.name}): ${cleanNote}`
            : `Chi trả nợ NCC ${supplier.code} (${supplier.name})`;

          const accountingEntry = await tx.accountingEntry.create({
            data: {
              branchId,
              doc: cashCode,
              debit: "331",
              credit: creditAccount,
              amount: payAmount,
              note: accountingNote,
            },
          });

          await tx.auditLog.create({
            data: {
              branchId,
              userId: auth.userId,
              action: "supplier.pay_debt",
              entity: "Supplier",
              entityId: supplier.id,
              oldValue: toAuditJson({ debt: currentDebt }),
              newValue: toAuditJson({
                debt: nextDebt,
                paidAmount: payAmount,
                paymentMethod: body.paymentMethod,
                cashEntryId: cashEntry.id,
                cashCode,
                accountingEntryId: accountingEntry.id,
                debit: "331",
                credit: creditAccount,
                note: cleanNote || null,
              }),
              ipAddress,
            },
          });

          return {
            row: serializeSupplier(updatedSupplier),
            cashEntry: {
              id: cashEntry.id,
              code: cashEntry.code,
              type: cashEntry.type,
              category: cashEntry.category,
              partner: cashEntry.partner,
              supplierId: cashEntry.supplierId,
              amount: toNumber(cashEntry.amount, 0),
              createdDate: cashEntry.createdDate,
              note: cashEntry.note ?? "",
              createdAt: cashEntry.createdAt.toISOString(),
            },
            accountingEntry: {
              id: accountingEntry.id,
              doc: accountingEntry.doc,
              debit: accountingEntry.debit,
              credit: accountingEntry.credit,
              amount: toNumber(accountingEntry.amount, 0),
              note: accountingEntry.note,
            },
          };
        }),
      );

      return Response.json(
        {
          ok: true,
          row: result.row,
          supplier: result.row,
          cashEntry: result.cashEntry,
          accountingEntry: result.accountingEntry,
        },
        { status: 201 },
      );
    } catch (error) {
      return handleAdminApiError(error, "admin.suppliers.POST.pay");
    }
  }

  // Action 1: Default create supplier
  const isGlobal = Boolean(body.isGlobal) && auth.role === Role.ADMIN;
  const branchScope = await resolveScopedBranchId(
    auth,
    body.branchId ?? url.searchParams.get("branchId"),
  );
  if (!branchScope.ok) return branchScope.response;

  const targetBranchId = isGlobal ? null : branchScope.branchId;

  try {
    const row = await prisma.$transaction(async (tx) => {
      if (targetBranchId === null) {
        const duplicateGlobal = await tx.supplier.findFirst({
          where: { branchId: null, code: body.code },
          select: { id: true },
        });
        if (duplicateGlobal) {
          throw new ApiHttpError(409, `Mã nhà cung cấp "${body.code}" đã tồn tại`);
        }
      }

      const created = await tx.supplier.create({
        data: {
          branchId: targetBranchId,
          code: body.code,
          name: body.name,
          phone: normalizeNullableText(body.phone) ?? null,
          email: normalizeNullableText(body.email) ?? null,
          address: normalizeNullableText(body.address) ?? null,
          taxCode: normalizeNullableText(body.taxCode) ?? null,
          note: normalizeNullableText(body.note) ?? null,
          debt: 0,
          isActive: body.isActive ?? true,
        },
      });

      const serialized = serializeSupplier(created);

      await tx.auditLog.create({
        data: {
          branchId: branchScope.branchId,
          userId: auth.userId,
          action: "supplier.create",
          entity: "Supplier",
          entityId: created.id,
          newValue: toAuditJson(serialized),
          ipAddress,
        },
      });

      return serialized;
    });

    return Response.json({ row, supplier: row }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.suppliers.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("inventory.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  let rawJson: unknown;
  try {
    rawJson = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  // Strictly forbid direct arbitrary mutation of accounts payable debt via PATCH
  if (
    rawJson &&
    typeof rawJson === "object" &&
    !Array.isArray(rawJson) &&
    Object.prototype.hasOwnProperty.call(rawJson, "debt")
  ) {
    return Response.json(
      {
        error:
          "Không thể chỉnh sửa trực tiếp công nợ nhà cung cấp qua PATCH; vui lòng dùng chức năng Trả nợ nhà cung cấp hoặc chứng từ nhập/trả hàng.",
        code: "DEBT_UPDATE_FORBIDDEN",
      },
      { status: 400 },
    );
  }

  const parsed = UpdateSupplierSchema.safeParse(rawJson);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid payload", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const data = parsed.data;

  const url = new URL(request.url);
  const branchScope = await resolveScopedBranchId(
    auth,
    data.branchId ?? url.searchParams.get("branchId"),
  );
  if (!branchScope.ok) return branchScope.response;
  const branchId = branchScope.branchId;
  const ipAddress = getClientIp(request);

  try {
    const row = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT "id" FROM "Supplier" WHERE "id" = ${data.id} FOR UPDATE`,
        );
        if (locked.length === 0) {
          throw new ApiHttpError(404, "Không tìm thấy nhà cung cấp");
        }

        const existing = await tx.supplier.findUnique({ where: { id: data.id } });
        if (!existing) {
          throw new ApiHttpError(404, "Không tìm thấy nhà cung cấp");
        }
        if (existing.branchId === null && auth.role !== Role.ADMIN) {
          throw new ApiHttpError(
            403,
            "Chỉ Quản trị HQ mới được chỉnh sửa nhà cung cấp dùng chung toàn hệ thống",
          );
        }
        if (existing.branchId !== null && existing.branchId !== branchId) {
          throw new ApiHttpError(404, "Không tìm thấy nhà cung cấp trong chi nhánh này");
        }

        if (existing.branchId === null && data.code !== undefined && data.code !== existing.code) {
          const dup = await tx.supplier.findFirst({
            where: { branchId: null, code: data.code, id: { not: existing.id } },
            select: { id: true },
          });
          if (dup) {
            throw new ApiHttpError(409, `Mã nhà cung cấp "${data.code}" đã tồn tại`);
          }
        }

        const nextPhone = normalizeNullableText(data.phone);
        const nextEmail = normalizeNullableText(data.email);
        const nextAddress = normalizeNullableText(data.address);
        const nextTaxCode = normalizeNullableText(data.taxCode);
        const nextNote = normalizeNullableText(data.note);

        const updated = await tx.supplier.update({
          where: { id: existing.id },
          data: {
            ...(data.code !== undefined ? { code: data.code } : {}),
            ...(data.name !== undefined ? { name: data.name } : {}),
            ...(nextPhone !== undefined ? { phone: nextPhone } : {}),
            ...(nextEmail !== undefined ? { email: nextEmail } : {}),
            ...(nextAddress !== undefined ? { address: nextAddress } : {}),
            ...(nextTaxCode !== undefined ? { taxCode: nextTaxCode } : {}),
            ...(nextNote !== undefined ? { note: nextNote } : {}),
            ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
          },
        });

        const oldSerialized = serializeSupplier(existing);
        const newSerialized = serializeSupplier(updated);

        await tx.auditLog.create({
          data: {
            branchId,
            userId: auth.userId,
            action: "supplier.update",
            entity: "Supplier",
            entityId: updated.id,
            oldValue: toAuditJson(oldSerialized),
            newValue: toAuditJson(newSerialized),
            ipAddress,
          },
        });

        return newSerialized;
      }),
    );

    return Response.json({ row, supplier: row });
  } catch (error) {
    return handleAdminApiError(error, "admin.suppliers.PATCH");
  }
}

export async function DELETE(request: Request) {
  const guard = await requirePermission("inventory.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const url = new URL(request.url);
  const branchScope = await resolveScopedBranchId(auth, url.searchParams.get("branchId"));
  if (!branchScope.ok) return branchScope.response;
  const branchId = branchScope.branchId;

  const parsed = await parseDeleteJsonOrQuery(request, DeleteSupplierSchema, (u) => {
    const id = u.searchParams.get("id");
    return id ? { id } : undefined;
  });
  if (!parsed.ok) return parsed.response;

  const { id } = parsed.data;
  const ipAddress = getClientIp(request);

  try {
    const outcome = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT "id" FROM "Supplier" WHERE "id" = ${id} FOR UPDATE`,
        );
        if (locked.length === 0) {
          throw new ApiHttpError(404, "Không tìm thấy nhà cung cấp");
        }

        const existing = await tx.supplier.findUnique({ where: { id } });
        if (!existing) {
          throw new ApiHttpError(404, "Không tìm thấy nhà cung cấp");
        }
        if (existing.branchId === null && auth.role !== Role.ADMIN) {
          throw new ApiHttpError(
            403,
            "Chỉ Quản trị HQ mới được xóa nhà cung cấp dùng chung toàn hệ thống",
          );
        }
        if (existing.branchId !== null && existing.branchId !== branchId) {
          throw new ApiHttpError(404, "Không tìm thấy nhà cung cấp trong chi nhánh này");
        }

        const currentDebt = roundMoney(toNumber(existing.debt, 0));
        if (currentDebt > 0) {
          throw new ApiHttpError(
            409,
            "Nhà cung cấp vẫn còn công nợ chưa thanh toán, không thể xóa",
            "SUPPLIER_HAS_DEBT",
          );
        }

        const [docCount, cashCount] = await Promise.all([
          tx.inventoryDocument.count({ where: { supplierId: existing.id } }),
          tx.cashEntry.count({ where: { supplierId: existing.id } }),
        ]);

        if (docCount > 0 || cashCount > 0) {
          const deactivated = await tx.supplier.update({
            where: { id: existing.id },
            data: { isActive: false },
          });
          const serialized = serializeSupplier(deactivated);

          await tx.auditLog.create({
            data: {
              branchId,
              userId: auth.userId,
              action: "supplier.deactivate",
              entity: "Supplier",
              entityId: existing.id,
              oldValue: toAuditJson(serializeSupplier(existing)),
              newValue: toAuditJson(serialized),
              ipAddress,
            },
          });

          return {
            ok: true as const,
            id: existing.id,
            deleted: false,
            deactivated: true,
            row: serialized,
            message:
              "Nhà cung cấp đã phát sinh chứng từ/thanh toán nên được tự động chuyển sang ngừng giao dịch.",
          };
        }

        await tx.supplier.delete({ where: { id: existing.id } });

        await tx.auditLog.create({
          data: {
            branchId,
            userId: auth.userId,
            action: "supplier.delete",
            entity: "Supplier",
            entityId: existing.id,
            oldValue: toAuditJson(serializeSupplier(existing)),
            ipAddress,
          },
        });

        return {
          ok: true as const,
          id: existing.id,
          deleted: true,
          deactivated: false,
          message: "Đã xóa nhà cung cấp thành công.",
        };
      }),
    );

    return Response.json(outcome);
  } catch (error) {
    return handleAdminApiError(error, "admin.suppliers.DELETE");
  }
}
