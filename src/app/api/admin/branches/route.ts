import { OrderStatus, Role, ShiftStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  parseTake,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const CreateBranchSchema = z.object({
  name: z.string().trim().min(2, "Tên chi nhánh tối thiểu 2 ký tự").max(100),
  address: z.string().trim().max(255).nullable().optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  currency: z.string().trim().min(3).max(10).optional(),
  taxRate: z.number().finite().min(0).max(1).optional(),
  serviceChargeRate: z.number().finite().min(0).max(1).optional(),
  regionId: z.string().trim().nullable().optional(),
});

const UpdateBranchSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(2, "Tên chi nhánh tối thiểu 2 ký tự").max(100).optional(),
  address: z.string().trim().max(255).nullable().optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  currency: z.string().trim().min(3).max(10).optional(),
  taxRate: z.number().finite().min(0).max(1).optional(),
  serviceChargeRate: z.number().finite().min(0).max(1).optional(),
  regionId: z.string().trim().nullable().optional(),
  isActive: z.boolean().optional(),
});

const DeleteBranchSchema = z.object({
  id: z.string().trim().min(1),
});

function serializeBranch(b: {
  id: string;
  regionId: string;
  name: string;
  slug?: string | null;
  address: string | null;
  timezone: string;
  currency: string;
  taxRate: unknown;
  serviceChargeRate: unknown;
  isActive: boolean;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  region?: { id: string; name: string } | null;
}) {
  return {
    id: b.id,
    regionId: b.regionId,
    regionName: b.region?.name ?? null,
    name: b.name,
    slug: b.slug ?? null,
    address: b.address,
    timezone: b.timezone,
    currency: b.currency,
    taxRate: toNumber(b.taxRate, 0),
    serviceChargeRate: toNumber(b.serviceChargeRate, 0),
    isActive: b.isActive,
    archivedAt: b.archivedAt ? b.archivedAt.toISOString() : null,
    createdAt: b.createdAt.toISOString(),
    updatedAt: b.updatedAt.toISOString(),
  };
}

export async function GET(request: Request) {
  const guard = await requirePermission("admin.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  try {
    const url = new URL(request.url);
    const take = parseTake(request);
    const includeArchived = url.searchParams.get("includeArchived") === "true";

    if (auth.role !== Role.ADMIN && !auth.branchId) {
      return Response.json({ branches: [], regions: [] });
    }

    const branchWhere = {
      ...(auth.role !== Role.ADMIN && auth.branchId ? { id: auth.branchId } : {}),
      ...(!includeArchived ? { isActive: true } : {}),
    };

    const [branches, regions] = await Promise.all([
      prisma.branch.findMany({
        where: branchWhere,
        include: { region: { select: { id: true, name: true } } },
        orderBy: { createdAt: "asc" },
        take,
      }),
      prisma.region.findMany({
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true, hqId: true },
        take: 200,
      }),
    ]);

    return Response.json({
      branches: branches.map(serializeBranch),
      regions,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.branches.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("admin.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, CreateBranchSchema);
  if (!parsed.ok) return parsed.response;

  const ipAddress = getClientIp(request);
  const requestedRegionId =
    parsed.data.regionId && parsed.data.regionId.length > 0 ? parsed.data.regionId : undefined;
  const normalizedAddress =
    parsed.data.address && parsed.data.address.length > 0 ? parsed.data.address : null;
  const normalizedCurrency = parsed.data.currency ? parsed.data.currency.toUpperCase() : "VND";

  try {
    const branch = await prisma.$transaction(async (tx) => {
      const region = requestedRegionId
        ? await tx.region.findUnique({ where: { id: requestedRegionId } })
        : await tx.region.findFirst({ orderBy: { createdAt: "asc" } });

      if (!region) {
        throw new ApiHttpError(
          requestedRegionId ? 404 : 400,
          requestedRegionId
            ? "Không tìm thấy khu vực (Region)"
            : "Chưa có khu vực (Region). Vui lòng tạo khu vực trước.",
        );
      }

      const created = await tx.branch.create({
        data: {
          name: parsed.data.name,
          address: normalizedAddress,
          timezone: parsed.data.timezone ?? "Asia/Ho_Chi_Minh",
          currency: normalizedCurrency,
          taxRate: parsed.data.taxRate ?? 0.08,
          serviceChargeRate: parsed.data.serviceChargeRate ?? 0,
          regionId: region.id,
          isActive: true,
          archivedAt: null,
        },
        include: { region: { select: { id: true, name: true } } },
      });

      const serialized = serializeBranch(created);

      await tx.auditLog.create({
        data: {
          branchId: created.id,
          userId: auth.userId,
          action: "branch.create",
          entity: "Branch",
          entityId: created.id,
          newValue: toAuditJson(serialized),
          ipAddress,
        },
      });

      return serialized;
    });

    return Response.json({ branch }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.branches.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("admin.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, UpdateBranchSchema);
  if (!parsed.ok) return parsed.response;

  const ipAddress = getClientIp(request);
  const { id, regionId, name, address, timezone, currency, taxRate, serviceChargeRate, isActive } =
    parsed.data;
  const normalizedRegionId = regionId && regionId.length > 0 ? regionId : undefined;
  const normalizedAddress =
    address === undefined ? undefined : address && address.length > 0 ? address : null;
  const normalizedCurrency = currency !== undefined ? currency.toUpperCase() : undefined;

  try {
    const branch = await prisma.$transaction(async (tx) => {
      const existing = await tx.branch.findUnique({
        where: { id },
        include: { region: { select: { id: true, name: true } } },
      });
      if (!existing) {
        throw new ApiHttpError(404, "Không tìm thấy chi nhánh");
      }

      if (normalizedRegionId) {
        const region = await tx.region.findUnique({
          where: { id: normalizedRegionId },
          select: { id: true },
        });
        if (!region) {
          throw new ApiHttpError(404, "Không tìm thấy khu vực (Region)");
        }
      }

      const updated = await tx.branch.update({
        where: { id },
        data: {
          ...(name !== undefined ? { name } : {}),
          ...(normalizedAddress !== undefined ? { address: normalizedAddress } : {}),
          ...(timezone !== undefined ? { timezone } : {}),
          ...(normalizedCurrency !== undefined ? { currency: normalizedCurrency } : {}),
          ...(taxRate !== undefined ? { taxRate } : {}),
          ...(serviceChargeRate !== undefined ? { serviceChargeRate } : {}),
          ...(normalizedRegionId !== undefined ? { regionId: normalizedRegionId } : {}),
          ...(isActive !== undefined
            ? {
                isActive,
                archivedAt: isActive ? null : (existing.archivedAt ?? new Date()),
              }
            : {}),
        },
        include: { region: { select: { id: true, name: true } } },
      });

      const oldSerialized = serializeBranch(existing);
      const newSerialized = serializeBranch(updated);

      await tx.auditLog.create({
        data: {
          branchId: updated.id,
          userId: auth.userId,
          action: "branch.update",
          entity: "Branch",
          entityId: updated.id,
          oldValue: toAuditJson(oldSerialized),
          newValue: toAuditJson(newSerialized),
          ipAddress,
        },
      });

      return newSerialized;
    });

    return Response.json({ branch });
  } catch (error) {
    return handleAdminApiError(error, "admin.branches.PATCH");
  }
}

export async function DELETE(request: Request) {
  const guard = await requirePermission("admin.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseDeleteJsonOrQuery(request, DeleteBranchSchema, (url) => {
    const id = url.searchParams.get("id");
    return id ? { id } : undefined;
  });
  if (!parsed.ok) return parsed.response;

  const ipAddress = getClientIp(request);
  const { id } = parsed.data;

  try {
    const archivedBranch = await prisma.$transaction(async (tx) => {
      const existing = await tx.branch.findUnique({
        where: { id },
        include: { region: { select: { id: true, name: true } } },
      });
      if (!existing) {
        throw new ApiHttpError(404, "Không tìm thấy chi nhánh");
      }

      if (auth.branchId && existing.id === auth.branchId) {
        throw new ApiHttpError(
          409,
          "Không thể lưu trữ chi nhánh đang hoạt động trong phiên hiện tại",
        );
      }

      if (!existing.isActive) {
        throw new ApiHttpError(409, "Chi nhánh đã được lưu trữ trước đó");
      }

      const [openOrderCount, openShiftCount] = await Promise.all([
        tx.order.count({
          where: {
            branchId: id,
            status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
          },
        }),
        tx.shift.count({
          where: {
            branchId: id,
            status: ShiftStatus.OPEN,
          },
        }),
      ]);

      if (openOrderCount > 0 || openShiftCount > 0) {
        throw new ApiHttpError(
          409,
          "Chi nhánh đang có đơn hàng hoặc ca làm việc chưa đóng, không thể lưu trữ",
        );
      }

      // Soft-archive to preserve append-only AuditLog, CashEntry, AccountingEntry & BillPrintLog integrity.
      const updated = await tx.branch.update({
        where: { id },
        data: {
          isActive: false,
          archivedAt: new Date(),
        },
        include: { region: { select: { id: true, name: true } } },
      });

      const oldSerialized = serializeBranch(existing);
      const newSerialized = serializeBranch(updated);

      await tx.auditLog.create({
        data: {
          branchId: updated.id,
          userId: auth.userId,
          action: "branch.archive",
          entity: "Branch",
          entityId: id,
          oldValue: toAuditJson(oldSerialized),
          newValue: toAuditJson(newSerialized),
          ipAddress,
        },
      });

      return newSerialized;
    });

    return Response.json({ ok: true, id, archived: true, branch: archivedBranch });
  } catch (error) {
    return handleAdminApiError(error, "admin.branches.DELETE");
  }
}
