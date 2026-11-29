import { CommissionScope, OrderStatus, PayStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { toNumber } from "@/lib/format";
import { calculateCommissionForOrder } from "@/lib/hr/payroll";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  resolveScopedBranchId,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const CreateRuleSchema = z.object({
  branchId: z.string().uuid().nullable().optional(),
  isGlobal: z.boolean().optional(),
  name: z.string().trim().min(2).max(120),
  scope: z.nativeEnum(CommissionScope).default(CommissionScope.ORDER_REVENUE),
  roleName: z.string().trim().max(30).nullable().optional(),
  productId: z.string().uuid().nullable().optional(),
  categoryId: z.string().uuid().nullable().optional(),
  ratePercent: z.number().min(0).max(100),
  fixedAmount: z.number().int().min(0).default(0),
  minOrderAmount: z.number().int().min(0).default(0),
  isActive: z.boolean().optional().default(true),
});

const PatchRuleSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(2).max(120).optional(),
  ratePercent: z.number().min(0).max(100).optional(),
  fixedAmount: z.number().int().min(0).optional(),
  minOrderAmount: z.number().int().min(0).optional(),
  isActive: z.boolean().optional(),
});

const DeleteRuleSchema = z.object({ id: z.string().uuid() });

export async function GET(request: Request) {
  const guard = await requirePermission("staff.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      guard.auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;

    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

    const [rules, products, categories, staff, paidOrders] = await Promise.all([
      prisma.commissionRule.findMany({
        where: {
          OR: [{ branchId: branchScope.branchId }, { branchId: null }],
        },
        include: {
          product: { select: { id: true, name: true } },
          category: { select: { id: true, name: true } },
        },
        orderBy: [{ isActive: "desc" }, { createdAt: "desc" }],
      }),
      prisma.product.findMany({
        where: { isActive: true },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
        take: 200,
      }),
      prisma.category.findMany({
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      }),
      prisma.user.findMany({
        where: {
          isActive: true,
          OR: [{ branchId: branchScope.branchId }, { branchId: null }],
        },
        select: {
          id: true,
          name: true,
          phone: true,
          role: { select: { name: true } },
        },
        orderBy: { name: "asc" },
      }),
      prisma.order.findMany({
        where: {
          branchId: branchScope.branchId,
          status: { not: OrderStatus.CANCELLED },
          paymentStatus: PayStatus.PAID,
          createdAt: { gte: monthStart },
        },
        include: {
          items: {
            where: { status: { not: "CANCELLED" } },
            include: {
              variant: {
                select: {
                  productId: true,
                  product: { select: { categoryId: true } },
                },
              },
            },
          },
        },
        take: 500,
      }),
    ]);

    const activeRules = rules
      .filter((r) => r.isActive)
      .map((r) => ({
        id: r.id,
        scope: r.scope,
        roleName: r.roleName,
        productId: r.productId,
        categoryId: r.categoryId,
        ratePercent: toNumber(r.ratePercent, 0),
        fixedAmount: r.fixedAmount,
        minOrderAmount: r.minOrderAmount,
      }));

    const leaderboard = staff
      .map((emp) => {
        let totalCommission = 0;
        let handledOrders = 0;
        for (const order of paidOrders) {
          const actor = order.sellerUserId ?? order.userId;
          const isActor =
            actor === emp.id || order.items.some((i) => i.servedByUserId === emp.id);
          if (!isActor) continue;
          handledOrders += 1;
          totalCommission += calculateCommissionForOrder({
            employeeId: emp.id,
            employeeRole: emp.role.name,
            orderSellerUserId: actor,
            orderTotal: Math.round(toNumber(order.totalAmount, 0)),
            lines: order.items.map((i) => ({
              productId: i.variant.productId,
              categoryId: i.variant.product.categoryId,
              quantity: toNumber(i.quantity, 1),
              lineTotal: Math.round(toNumber(i.unitPrice, 0) * toNumber(i.quantity, 1)),
              servedByUserId: i.servedByUserId,
            })),
            rules: activeRules,
          });
        }
        return {
          userId: emp.id,
          name: emp.name || emp.phone,
          role: emp.role.name,
          handledOrders,
          estimatedCommission: totalCommission,
        };
      })
      .sort((a, b) => b.estimatedCommission - a.estimatedCommission);

    return Response.json({
      rules: rules.map((r) => ({
        id: r.id,
        branchId: r.branchId,
        name: r.name,
        scope: r.scope,
        roleName: r.roleName,
        productId: r.productId,
        productName: r.product?.name ?? null,
        categoryId: r.categoryId,
        categoryName: r.category?.name ?? null,
        ratePercent: toNumber(r.ratePercent, 0),
        fixedAmount: r.fixedAmount,
        minOrderAmount: r.minOrderAmount,
        isActive: r.isActive,
      })),
      products,
      categories,
      leaderboard,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.hr.commissions.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("staff.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, CreateRuleSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  try {
    let targetBranchId: string | null = null;
    if (!body.isGlobal) {
      const scope = await resolveScopedBranchId(guard.auth, body.branchId ?? null, request);
      if (!scope.ok) return scope.response;
      targetBranchId = scope.branchId;
    } else if (guard.auth.branchId) {
      throw new ApiHttpError(403, "Chỉ HQ Admin mới tạo được hoa hồng toàn chuỗi");
    }

    // Store normalized ratio in Decimal(6,4) (e.g. 5% => 0.05)
    const normalizedRatio =
      body.ratePercent > 1 ? Number((body.ratePercent / 100).toFixed(4)) : body.ratePercent;

    const created = await prisma.commissionRule.create({
      data: {
        branchId: targetBranchId,
        name: body.name,
        scope: body.scope,
        roleName: body.roleName || null,
        productId: body.productId || null,
        categoryId: body.categoryId || null,
        ratePercent: normalizedRatio,
        fixedAmount: body.fixedAmount,
        minOrderAmount: body.minOrderAmount,
        isActive: body.isActive,
      },
    });

    return Response.json({ rule: created }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.hr.commissions.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("staff.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, PatchRuleSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  try {
    const existing = await prisma.commissionRule.findUnique({ where: { id: body.id } });
    if (!existing) throw new ApiHttpError(404, "Không tìm thấy quy tắc hoa hồng");
    if (guard.auth.branchId && existing.branchId && existing.branchId !== guard.auth.branchId) {
      throw new ApiHttpError(403, "Không có quyền sửa quy tắc chi nhánh khác");
    }

    const updated = await prisma.commissionRule.update({
      where: { id: body.id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.ratePercent !== undefined
          ? {
              ratePercent:
                body.ratePercent > 1
                  ? Number((body.ratePercent / 100).toFixed(4))
                  : body.ratePercent,
            }
          : {}),
        ...(body.fixedAmount !== undefined ? { fixedAmount: body.fixedAmount } : {}),
        ...(body.minOrderAmount !== undefined ? { minOrderAmount: body.minOrderAmount } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      },
    });
    return Response.json({ rule: updated });
  } catch (error) {
    return handleAdminApiError(error, "admin.hr.commissions.PATCH");
  }
}

export async function DELETE(request: Request) {
  const guard = await requirePermission("staff.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseDeleteJsonOrQuery(request, DeleteRuleSchema, (u) => ({
    id: u.searchParams.get("id") ?? "",
  }));
  if (!parsed.ok) return parsed.response;

  try {
    await prisma.commissionRule.delete({ where: { id: parsed.data.id } });
    return Response.json({ ok: true });
  } catch (error) {
    return handleAdminApiError(error, "admin.hr.commissions.DELETE");
  }
}
