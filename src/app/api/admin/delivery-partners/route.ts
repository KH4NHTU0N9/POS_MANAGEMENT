import crypto from "node:crypto";
import {
  CashEntryStatus,
  CashEntryType,
  ItemStatus,
  OrderStatus,
  PayStatus,
  Prisma,
  SaleChannel,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { withSerializableRetry } from "@/lib/db-retry";
import { getVnDateKey, toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import { calculatePartnerCommission } from "@/lib/integrations/delivery";
import { emitBranchEvent } from "@/lib/realtime";
import {
  ApiHttpError,
  handleAdminApiError,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";
import { ORDER_FULL_INCLUDE, resolvePricesMapInTx, serializeOrder } from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const CreatePartnerSchema = z.object({
  branchId: z.string().uuid().nullable().optional(),
  code: z.string().trim().min(2).max(40),
  name: z.string().trim().min(2).max(120),
  commissionRate: z.number().min(0).max(1),
  webhookSecret: z.string().trim().max(120).nullable().optional(),
  isActive: z.boolean().optional().default(true),
  isGlobal: z.boolean().optional(),
});

const PatchPartnerSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update"),
    id: z.string().uuid(),
    name: z.string().trim().min(2).max(120).optional(),
    commissionRate: z.number().min(0).max(1).optional(),
    webhookSecret: z.string().trim().max(120).nullable().optional(),
    isActive: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("settle_debt"),
    id: z.string().uuid(),
    branchId: z.string().uuid().optional(),
    amount: z.number().int().positive("Số tiền đối soát phải lớn hơn 0"),
    paymentMethod: z.enum(["CASH", "TRANSFER"]).default("TRANSFER"),
    note: z.string().trim().max(300).optional(),
  }),
  z.object({
    action: z.literal("simulate_order"),
    id: z.string().uuid(),
    branchId: z.string().uuid().optional(),
    customerName: z.string().trim().max(100).optional(),
    customerPhone: z.string().trim().max(25).optional(),
    customerAddress: z.string().trim().max(250).optional(),
  }),
]);

export async function GET(request: Request) {
  const guard = await requirePermission("order.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const reqBranch = url.searchParams.get("branchId");
    const isAllHq = !guard.auth.branchId && (!reqBranch || reqBranch.toUpperCase() === "ALL");
    let scopedBranchId: string | null = null;
    if (!isAllHq) {
      const branchScope = await resolveScopedBranchId(guard.auth, reqBranch, request);
      if (!branchScope.ok) return branchScope.response;
      scopedBranchId = branchScope.branchId;
    }

    const where: Prisma.DeliveryPartnerWhereInput = scopedBranchId
      ? { OR: [{ branchId: scopedBranchId }, { branchId: null }] }
      : {};

    const partners = await prisma.deliveryPartner.findMany({
      where,
      include: {
        branch: { select: { name: true } },
        orders: {
          orderBy: { createdAt: "desc" },
          take: 10,
          select: {
            id: true,
            externalOrderCode: true,
            totalAmount: true,
            commissionAmount: true,
            status: true,
            createdAt: true,
          },
        },
        _count: { select: { orders: true } },
      },
      orderBy: [{ isActive: "desc" }, { name: "asc" }],
    });

    return Response.json({
      rows: partners.map((p) => {
        const recentGross = p.orders.reduce(
          (s, o) => s + Math.round(toNumber(o.totalAmount, 0)),
          0,
        );
        const recentCommission = p.orders.reduce((s, o) => s + o.commissionAmount, 0);
        return {
          id: p.id,
          branchId: p.branchId,
          branchName: p.branch?.name ?? "Toàn chuỗi HQ",
          code: p.code,
          name: p.name,
          commissionRate: toNumber(p.commissionRate, 0),
          debt: Math.round(toNumber(p.debt, 0)),
          hasWebhookSecret: Boolean(p.webhookSecret),
          isActive: p.isActive,
          orderCount: p._count.orders,
          recentGross,
          recentCommission,
          recentOrders: p.orders.map((o) => ({
            id: o.id,
            externalOrderCode: o.externalOrderCode ?? `HD-${o.id.slice(0, 8).toUpperCase()}`,
            totalAmount: Math.round(toNumber(o.totalAmount, 0)),
            commissionAmount: o.commissionAmount,
            status: o.status,
            createdAt: o.createdAt.toISOString(),
          })),
        };
      }),
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.delivery-partners.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("order.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, CreatePartnerSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  try {
    let targetBranchId: string | null = null;
    if (!body.isGlobal) {
      const scope = await resolveScopedBranchId(guard.auth, body.branchId ?? null, request);
      if (!scope.ok) return scope.response;
      targetBranchId = scope.branchId;
    } else if (guard.auth.branchId) {
      return Response.json(
        { error: "Chỉ HQ Admin mới tạo được đối tác giao hàng toàn chuỗi" },
        { status: 403 },
      );
    }

    const secret =
      body.webhookSecret?.trim() || crypto.randomBytes(16).toString("hex");
    const created = await prisma.deliveryPartner.create({
      data: {
        branchId: targetBranchId,
        code: body.code.toUpperCase(),
        name: body.name,
        commissionRate: body.commissionRate,
        webhookSecret: secret,
        isActive: body.isActive,
      },
    });

    return Response.json(
      {
        row: {
          ...created,
          commissionRate: toNumber(created.commissionRate, 0),
          debt: Math.round(toNumber(created.debt, 0)),
          webhookSecret: secret,
        },
      },
      { status: 201 },
    );
  } catch (error) {
    return handleAdminApiError(error, "admin.delivery-partners.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("order.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, PatchPartnerSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const ipAddress = getClientIp(request);

  try {
    if (body.action === "update") {
      const existing = await prisma.deliveryPartner.findUnique({ where: { id: body.id } });
      if (!existing) throw new ApiHttpError(404, "Không tìm thấy đối tác giao hàng");
      if (guard.auth.branchId && existing.branchId !== guard.auth.branchId) {
        throw new ApiHttpError(403, "Không có quyền chỉnh sửa đối tác của chi nhánh khác");
      }
      const updated = await prisma.deliveryPartner.update({
        where: { id: body.id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.commissionRate !== undefined ? { commissionRate: body.commissionRate } : {}),
          ...(body.webhookSecret !== undefined ? { webhookSecret: body.webhookSecret } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        },
      });
      return Response.json({
        row: {
          ...updated,
          commissionRate: toNumber(updated.commissionRate, 0),
          debt: Math.round(toNumber(updated.debt, 0)),
        },
      });
    }

    if (body.action === "settle_debt") {
      const scope = await resolveScopedBranchId(guard.auth, body.branchId ?? null, request);
      if (!scope.ok) return scope.response;

      const settled = await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const partner = await tx.deliveryPartner.findUnique({ where: { id: body.id } });
          if (!partner) throw new ApiHttpError(404, "Không tìm thấy đối tác giao hàng");
          const curDebt = Math.max(0, Math.round(toNumber(partner.debt, 0)));
          const settleAmt = Math.min(curDebt, body.amount);
          if (settleAmt <= 0) {
            throw new ApiHttpError(400, "Đối tác không có dư nợ cần đối soát");
          }
          const cashCode = `DT-${partner.code.slice(0, 6)}-${Date.now().toString(36).slice(-4).toUpperCase()}`;
          await tx.cashEntry.create({
            data: {
              branchId: scope.branchId,
              code: cashCode,
              type: CashEntryType.INCOME,
              category: "Đối soát đối tác giao hàng",
              partner: partner.name,
              amount: settleAmt,
              createdDate: getVnDateKey(),
              note: body.note || `Thu tiền đối soát đối tác ${partner.name}`,
              status: CashEntryStatus.ACTIVE,
              userId: guard.auth.userId,
            },
          });
          await tx.accountingEntry.create({
            data: {
              branchId: scope.branchId,
              doc: cashCode,
              debit: body.paymentMethod === "CASH" ? "1111" : "1121",
              credit: "131",
              amount: settleAmt,
              note: `Đối soát công nợ đối tác ${partner.name}`,
            },
          });
          const updated = await tx.deliveryPartner.update({
            where: { id: partner.id },
            data: { debt: curDebt - settleAmt },
          });
          await tx.auditLog.create({
            data: {
              branchId: scope.branchId,
              userId: guard.auth.userId,
              action: "delivery_partner.settle_debt",
              entity: "DeliveryPartner",
              entityId: partner.id,
              newValue: toAuditJson({ settleAmt, remainingDebt: curDebt - settleAmt, cashCode }),
              ipAddress,
            },
          });
          return updated;
        }),
      );
      return Response.json({
        ok: true,
        debt: Math.round(toNumber(settled.debt, 0)),
      });
    }

    // simulate_order (Sandbox End-to-End Test)
    const scope = await resolveScopedBranchId(guard.auth, body.branchId ?? null, request);
    if (!scope.ok) return scope.response;

    const simResult = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const partner = await tx.deliveryPartner.findUnique({ where: { id: body.id } });
        if (!partner) throw new ApiHttpError(404, "Không tìm thấy đối tác giao hàng");

        const sampleVariants = await tx.productVariant.findMany({
          where: { isActive: true, isAvailable: true, product: { isActive: true } },
          include: { product: { select: { name: true } } },
          take: 2,
        });
        if (sampleVariants.length === 0) {
          throw new ApiHttpError(400, "Chi nhánh chưa có món đang bán để tạo đơn mô phỏng");
        }
        const priceMap = await resolvePricesMapInTx(
          tx,
          scope.branchId,
          sampleVariants.map((v) => v.id),
          null,
        );

        let gross = 0;
        const lines = sampleVariants.map((v) => {
          const price = Math.max(25000, Math.round(toNumber(priceMap.get(v.id), 35000)));
          gross += price;
          return {
            variantId: v.id,
            quantity: 1,
            unitPrice: price,
            status: ItemStatus.PENDING,
          };
        });

        const commissionRate = toNumber(partner.commissionRate, 0.2);
        const commissionAmount = calculatePartnerCommission(gross, commissionRate);
        const extCode = `${partner.code}-${Date.now().toString(36).toUpperCase().slice(-6)}`;

        const order = await tx.order.create({
          data: {
            branchId: scope.branchId,
            channel: SaleChannel.DELIVERY,
            deliveryPartnerId: partner.id,
            externalOrderCode: extCode,
            orderSource: partner.code,
            commissionAmount,
            customerPhone: body.customerPhone || "0909888777",
            customerAddress: body.customerAddress || "123 Nguyễn Huệ, Q1 (Sandbox)",
            status: OrderStatus.PENDING,
            paymentStatus: PayStatus.UNPAID,
            totalAmount: gross,
            note: `[${partner.name} Sandbox] ${body.customerName || "Khách đặt app"} · Mã app: ${extCode}`,
            items: { create: lines },
          },
          include: ORDER_FULL_INCLUDE,
        });

        const netReceivable = Math.max(0, gross - commissionAmount);
        await tx.deliveryPartner.update({
          where: { id: partner.id },
          data: { debt: Math.round(toNumber(partner.debt, 0)) + netReceivable },
        });

        return { order, partner, extCode, gross, commissionAmount };
      }),
    );

    emitBranchEvent(scope.branchId, "qr:order_pending", {
      orderId: simResult.order.id,
      order: serializeOrder(simResult.order),
      source: simResult.partner.code,
    });
    emitBranchEvent(scope.branchId, "notification:new", {
      type: "DELIVERY_ORDER",
      title: `Đơn ${simResult.partner.name} mới #${simResult.extCode}`,
      message: `Tổng ${simResult.gross.toLocaleString("vi-VN")}đ · Chiết khấu đối tác ${simResult.commissionAmount.toLocaleString("vi-VN")}đ`,
      orderId: simResult.order.id,
      createdAt: new Date().toISOString(),
    });

    return Response.json({
      ok: true,
      orderId: simResult.order.id,
      externalOrderCode: simResult.extCode,
      totalAmount: simResult.gross,
      commissionAmount: simResult.commissionAmount,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.delivery-partners.PATCH");
  }
}
