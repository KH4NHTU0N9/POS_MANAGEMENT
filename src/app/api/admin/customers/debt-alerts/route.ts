import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { formatVnd, toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const RemindDebtSchema = z.object({
  customerId: z.string().uuid(),
  channel: z.enum(["ZALO_ZNS", "SMS", "EMAIL"]).default("ZALO_ZNS"),
  customMessage: z.string().trim().max(500).optional(),
});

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

    const nowMs = Date.now();
    const soonThresholdMs = nowMs + 7 * 86400_000;

    const debtors = await prisma.customer.findMany({
      where: {
        branchId: branchScope.branchId,
        debt: { gt: 0 },
      },
      orderBy: [{ debt: "desc" }],
      take: 200,
    });

    const alerts = debtors.map((c) => {
      const debt = Math.round(toNumber(c.debt, 0));
      const dueMs = c.debtDueDate ? c.debtDueDate.getTime() : null;
      const isOverLimit = Boolean(c.creditLimit && c.creditLimit > 0 && debt > c.creditLimit);
      const isOverdue = Boolean(dueMs !== null && dueMs < nowMs);
      const isDueSoon = Boolean(dueMs !== null && dueMs >= nowMs && dueMs <= soonThresholdMs);

      const severity: "CRITICAL" | "WARNING" | "INFO" =
        isOverLimit || isOverdue ? "CRITICAL" : isDueSoon ? "WARNING" : "INFO";

      return {
        id: c.id,
        code: c.code,
        name: c.name,
        phone: c.phone,
        email: c.email,
        group: c.group,
        debt,
        creditLimit: c.creditLimit,
        debtDueDate: c.debtDueDate ? c.debtDueDate.toISOString().slice(0, 10) : null,
        isOverLimit,
        isOverdue,
        isDueSoon,
        severity,
      };
    });

    return Response.json({
      alerts,
      summary: {
        totalDebtors: alerts.length,
        totalDebtAmount: alerts.reduce((s, a) => s + a.debt, 0),
        overLimitCount: alerts.filter((a) => a.isOverLimit).length,
        overdueCount: alerts.filter((a) => a.isOverdue).length,
        dueSoonCount: alerts.filter((a) => a.isDueSoon).length,
      },
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.customers.debt-alerts.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("customer.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, RemindDebtSchema);
  if (!parsed.ok) return parsed.response;

  const url = new URL(request.url);
  const branchScope = await resolveScopedBranchId(guard.auth, url.searchParams.get("branchId"));
  if (!branchScope.ok) return branchScope.response;

  try {
    const customer = await prisma.customer.findFirst({
      where: {
        id: parsed.data.customerId,
        branchId: branchScope.branchId,
      },
    });
    if (!customer) {
      throw new ApiHttpError(404, "Không tìm thấy khách hàng trong chi nhánh");
    }

    const debt = Math.round(toNumber(customer.debt, 0));
    const dueStr = customer.debtDueDate
      ? customer.debtDueDate.toLocaleDateString("vi-VN")
      : "sớm nhất có thể";
    const messagePreview =
      parsed.data.customMessage?.trim() ||
      `Kính gửi ${customer.name}, công nợ hiện tại của Quý khách là ${formatVnd(debt)} (hạn thanh toán: ${dueStr}). Xin cảm ơn Quý khách!`;

    const ipAddress = getClientIp(request);
    await prisma.auditLog.create({
      data: {
        branchId: branchScope.branchId,
        userId: guard.auth.userId,
        action: "customer.debt_reminder",
        entity: "Customer",
        entityId: customer.id,
        newValue: toAuditJson({
          channel: parsed.data.channel,
          recipient:
            parsed.data.channel === "EMAIL" ? (customer.email ?? customer.phone) : customer.phone,
          debt,
          messagePreview,
          mode: "SANDBOX",
        }),
        ipAddress,
      },
    });

    return Response.json({
      ok: true,
      channel: parsed.data.channel,
      customerName: customer.name,
      messagePreview,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.customers.debt-alerts.POST");
  }
}
