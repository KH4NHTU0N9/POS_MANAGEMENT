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

