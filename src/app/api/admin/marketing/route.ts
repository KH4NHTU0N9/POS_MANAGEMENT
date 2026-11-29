import {
  CampaignStatus,
  DeliveryLogStatus,
  MarketingChannel,
  MarketingSegment,
  OrderStatus,
  Prisma,
  VoucherCodeStatus,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import {
  getMarketingChannelAdapter,
  renderMarketingTemplate,
} from "@/lib/marketing/channels";
import {
  ApiHttpError,
  handleAdminApiError,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const CreateCampaignSchema = z.object({
  branchId: z.string().uuid().nullable().optional(),
  isGlobal: z.boolean().optional(),
  name: z.string().trim().min(2).max(120),
  channel: z.nativeEnum(MarketingChannel).default(MarketingChannel.ZALO_ZNS),
  segment: z.nativeEnum(MarketingSegment).default(MarketingSegment.ALL_CUSTOMERS),
  subject: z.string().trim().max(150).nullable().optional(),
  templateContent: z.string().trim().min(5).max(1000),
  voucherBatchId: z.string().uuid().nullable().optional(),
  sendNow: z.boolean().optional().default(false),
});

const DispatchCampaignSchema = z.object({
  action: z.literal("send"),
  campaignId: z.string().uuid(),
});

async function resolveSegmentCustomers(params: {
  branchId: string | null;
  segment: MarketingSegment;
}) {
  const now = new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 86400_000);
  const currentMonth = now.getUTCMonth() + 1;

  const baseWhere: Prisma.CustomerWhereInput = {
    ...(params.branchId ? { branchId: params.branchId } : {}),
    status: "Đang phục vụ",
  };

  const customers = await prisma.customer.findMany({
    where: baseWhere,
    include: {
      branch: { select: { name: true } },
      orders: {
        where: { status: { not: OrderStatus.CANCELLED } },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { createdAt: true },
      },
    },
    take: 300,
  });

  return customers.filter((c) => {
    switch (params.segment) {
      case MarketingSegment.VIP:
        return ["vip", "vàng", "vang"].includes(c.group.trim().toLowerCase());
      case MarketingSegment.BIRTHDAY:
        return Boolean(c.birthday && c.birthday.getUTCMonth() + 1 === currentMonth);
      case MarketingSegment.INACTIVE_30D: {
        const lastAt = c.orders[0]?.createdAt ?? c.createdAt;
        return lastAt.getTime() < thirtyDaysAgo.getTime();
      }
      case MarketingSegment.EXPIRING_POINTS:
        return c.points >= 50;
      case MarketingSegment.ALL_CUSTOMERS:
      case MarketingSegment.CUSTOM:
      default:
        return true;
    }
  });
}

async function executeCampaignDispatch(params: {
  campaignId: string;
  userId: string;
  ipAddress: string;
}) {
  const campaign = await prisma.marketingCampaign.findUnique({
    where: { id: params.campaignId },
    include: { branch: { select: { name: true } } },
  });
  if (!campaign) throw new ApiHttpError(404, "Không tìm thấy chiến dịch Marketing");

  const audience = await resolveSegmentCustomers({
    branchId: campaign.branchId,
    segment: campaign.segment,
  });

  let availableVouchers: Array<{ id: string; code: string }> = [];
  if (campaign.voucherBatchId) {
    availableVouchers = await prisma.voucherCode.findMany({
      where: {
        batchId: campaign.voucherBatchId,
        status: VoucherCodeStatus.AVAILABLE,
      },
      select: { id: true, code: true },
      take: audience.length,
    });
  }

  const adapter = getMarketingChannelAdapter(campaign.channel);
  let sentCount = 0;
  let failedCount = 0;

  const logsToCreate: Prisma.MarketingDeliveryLogCreateManyInput[] = [];

  for (let i = 0; i < audience.length; i += 1) {
    const cust = audience[i]!;
    const recipient =
      campaign.channel === MarketingChannel.EMAIL ? (cust.email ?? "") : cust.phone;
    const assignedVoucher = availableVouchers[i]?.code ?? "";

    const renderedBody = renderMarketingTemplate(campaign.templateContent, {
      customerName: cust.name,
      points: cust.points,
      voucherCode: assignedVoucher,
      branchName: cust.branch?.name ?? campaign.branch?.name ?? "Cửa hàng",
    });

    const result = await adapter.send({
      channel: campaign.channel,
      recipient,
      subject: campaign.subject,
      content: renderedBody,
      metadata: {
        campaignId: campaign.id,
        customerId: cust.id,
        voucherCode: assignedVoucher || undefined,
      },
    });

    if (result.ok) sentCount += 1;
    else failedCount += 1;

    logsToCreate.push({
      campaignId: campaign.id,
      customerId: cust.id,
      channel: campaign.channel,
      recipient: recipient || "—",
      renderedBody,
      status: result.status as DeliveryLogStatus,
      providerRef: result.providerRef || null,
      errorMessage: result.errorMessage ?? null,
      sentAt: result.ok ? new Date() : null,
    });
  }

  if (logsToCreate.length > 0) {
    await prisma.marketingDeliveryLog.createMany({ data: logsToCreate });
  }

  const updated = await prisma.marketingCampaign.update({
    where: { id: campaign.id },
    data: {
      status:
        sentCount > 0 || audience.length === 0
          ? CampaignStatus.SENT
          : CampaignStatus.FAILED,
      targetCount: audience.length,
      sentCount,
      failedCount,
      sentAt: new Date(),
    },
  });

  await prisma.auditLog.create({
    data: {
      branchId: campaign.branchId,
      userId: params.userId,
      action: "marketing.campaign_send",
      entity: "MarketingCampaign",
      entityId: campaign.id,
      newValue: toAuditJson({
        channel: campaign.channel,
        segment: campaign.segment,
        targetCount: audience.length,
        sentCount,
        failedCount,
      }),
      ipAddress: params.ipAddress,
    },
  });

  return updated;
}

export async function GET(request: Request) {
  const guard = await requirePermission("customer.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      guard.auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;

    const [campaigns, voucherBatches, customers] = await Promise.all([
      prisma.marketingCampaign.findMany({
        where: {
          OR: [{ branchId: branchScope.branchId }, { branchId: null }],
        },
        include: {
          voucherBatch: { select: { id: true, name: true, prefix: true } },
          logs: {
            orderBy: { createdAt: "desc" },
            take: 15,
            include: { customer: { select: { name: true, phone: true } } },
          },
        },
        orderBy: { createdAt: "desc" },
        take: 40,
      }),
      prisma.voucherBatch.findMany({
        where: {
          isActive: true,
          OR: [{ branchId: branchScope.branchId }, { branchId: null }],
        },
        select: { id: true, name: true, prefix: true, totalCodes: true },
        orderBy: { createdAt: "desc" },
        take: 30,
      }),
      prisma.customer.findMany({
        where: { branchId: branchScope.branchId, status: "Đang phục vụ" },
        select: { id: true, group: true, birthday: true, points: true, createdAt: true },
      }),
    ]);

    const currentMonth = new Date().getUTCMonth() + 1;
    const segmentCounts = {
      ALL_CUSTOMERS: customers.length,
      VIP: customers.filter((c) => ["vip", "vàng", "vang"].includes(c.group.trim().toLowerCase())).length,
      BIRTHDAY: customers.filter((c) => c.birthday && c.birthday.getUTCMonth() + 1 === currentMonth).length,
      EXPIRING_POINTS: customers.filter((c) => c.points >= 50).length,
      INACTIVE_30D: customers.filter(
        (c) => c.createdAt.getTime() < Date.now() - 30 * 86400_000,
      ).length,
    };

    return Response.json({
      campaigns: campaigns.map((c) => ({
        id: c.id,
        branchId: c.branchId,
        name: c.name,
        channel: c.channel,
        segment: c.segment,
        status: c.status,
        subject: c.subject,
        templateContent: c.templateContent,
        voucherBatch: c.voucherBatch,
        targetCount: c.targetCount,
        sentCount: c.sentCount,
        failedCount: c.failedCount,
        sentAt: c.sentAt ? c.sentAt.toISOString() : null,
        createdAt: c.createdAt.toISOString(),
        logs: c.logs.map((l) => ({
          id: l.id,
          customerName: l.customer?.name ?? "Khách hàng",
          recipient: l.recipient,
          renderedBody: l.renderedBody,
          status: l.status,
          providerRef: l.providerRef,
          errorMessage: l.errorMessage,
          createdAt: l.createdAt.toISOString(),
        })),
      })),
      voucherBatches,
      segmentCounts,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.marketing.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("customer.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const ipAddress = getClientIp(request);

  try {
    const raw = await request.json();
    if (raw && typeof raw === "object" && "action" in raw && raw.action === "send") {
      const parsedDispatch = DispatchCampaignSchema.safeParse(raw);
      if (!parsedDispatch.success) {
        return Response.json({ error: "Dữ liệu gửi chiến dịch không hợp lệ" }, { status: 400 });
      }
      const sent = await executeCampaignDispatch({
        campaignId: parsedDispatch.data.campaignId,
        userId: guard.auth.userId,
        ipAddress,
      });
      return Response.json({ campaign: sent });
    }

    const parsed = CreateCampaignSchema.safeParse(raw);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message || "Dữ liệu chiến dịch không hợp lệ" },
        { status: 400 },
      );
    }
    const body = parsed.data;

    let targetBranchId: string | null = null;
    if (!body.isGlobal) {
      const scope = await resolveScopedBranchId(guard.auth, body.branchId ?? null, request);
      if (!scope.ok) return scope.response;
      targetBranchId = scope.branchId;
    } else if (guard.auth.branchId) {
      throw new ApiHttpError(403, "Chỉ HQ Admin mới tạo được chiến dịch toàn chuỗi");
    }

    const audience = await resolveSegmentCustomers({
      branchId: targetBranchId,
      segment: body.segment,
    });

    const created = await prisma.marketingCampaign.create({
      data: {
        branchId: targetBranchId,
        name: body.name,
        channel: body.channel,
        segment: body.segment,
        status: CampaignStatus.DRAFT,
        subject: body.subject ?? null,
        templateContent: body.templateContent,
        voucherBatchId: body.voucherBatchId ?? null,
        targetCount: audience.length,
        createdByUserId: guard.auth.userId,
      },
    });

    if (body.sendNow) {
      const sent = await executeCampaignDispatch({
        campaignId: created.id,
        userId: guard.auth.userId,
        ipAddress,
      });
      return Response.json({ campaign: sent }, { status: 201 });
    }

    return Response.json({ campaign: created }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.marketing.POST");
  }
}
