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
