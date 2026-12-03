import crypto from "node:crypto";
import { CustomerType } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  handleAdminApiError,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const QuickCustomerSchema = z.object({
  branchId: z.string().uuid().optional(),
  name: z.string().trim().min(1, "Tên khách hàng không được trống").max(120),
  phone: z.string().trim().max(30).optional().default(""),
  customerType: z.nativeEnum(CustomerType).optional().default(CustomerType.INDIVIDUAL),
  taxCode: z.string().trim().max(40).nullable().optional(),
  address: z.string().trim().max(255).nullable().optional(),
  email: z.string().trim().max(120).nullable().optional(),
  birthday: z.string().trim().max(32).nullable().optional(),
  group: z.string().trim().max(50).optional().default("Thường"),
});

export async function GET(request: Request) {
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

    const q = url.searchParams.get("q")?.trim();
    const customers = await prisma.customer.findMany({
      where: {
        branchId: branchScope.branchId,
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: "insensitive" } },
                { phone: { contains: q, mode: "insensitive" } },
                { code: { contains: q, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }],
      take: 150,
    });

    return Response.json({
      customers: customers.map((c) => ({
        id: c.id,
        branchId: c.branchId,
        code: c.code,
        name: c.name,
        phone: c.phone,
        customerType: c.customerType,
        taxCode: c.taxCode,
        address: c.address,
        group: c.group,
        points: c.points,
        debt: Math.round(toNumber(c.debt, 0)),
      })),
    });
  } catch (error) {
    return handleAdminApiError(error, "pos.customers.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("customer.write");
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, QuickCustomerSchema);
  if (!parsed.ok) return parsed.response;

  const url = new URL(request.url);
  const requestedBranchId = parsed.data.branchId ?? url.searchParams.get("branchId");
  const branchScope = await resolveScopedBranchId(auth, requestedBranchId);
  if (!branchScope.ok) return branchScope.response;

  const ipAddress = getClientIp(request);

  try {
    const birthdayDate =
      parsed.data.birthday && /^\d{4}-\d{2}-\d{2}$/.test(parsed.data.birthday.trim())
        ? new Date(`${parsed.data.birthday.trim()}T00:00:00.000+07:00`)
        : null;

    const code = `KH-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

    const created = await prisma.$transaction(async (tx) => {
      const customer = await tx.customer.create({
        data: {
          branchId: branchScope.branchId,
          code,
          name: parsed.data.name,
          phone: parsed.data.phone ?? "",
          customerType: parsed.data.customerType,
          taxCode: parsed.data.taxCode || null,
          address: parsed.data.address || null,
          email: parsed.data.email || null,
          birthday: birthdayDate,
          group: parsed.data.group || "Thường",
        },
      });

      await tx.auditLog.create({
        data: {
          branchId: branchScope.branchId,
          userId: auth.userId,
          action: "pos.customer.create",
          entity: "Customer",
          entityId: customer.id,
          newValue: toAuditJson({
            code: customer.code,
            name: customer.name,
            phone: customer.phone,
            customerType: customer.customerType,
          }),
          ipAddress,
        },
      });

      return customer;
    });

    return Response.json(
      {
        customer: {
          id: created.id,
          branchId: created.branchId,
          code: created.code,
          name: created.name,
          phone: created.phone,
          customerType: created.customerType,
          taxCode: created.taxCode,
          address: created.address,
          group: created.group,
          points: created.points,
          debt: Math.round(toNumber(created.debt, 0)),
        },
      },
      { status: 201 },
    );
  } catch (error) {
    return handleAdminApiError(error, "pos.customers.POST");
  }
}
