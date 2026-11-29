import { OrderStatus, PayStatus, TransactionType } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getVnDateKey, toNumber } from "@/lib/format";
import {
  forecastIngredientConsumption,
  forecastRevenueSeries,
} from "@/lib/analytics/forecast";
import { handleAdminApiError, resolveScopedBranchId } from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const guard = await requirePermission("report.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      guard.auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;

    const horizonParam = Number.parseInt(url.searchParams.get("horizon") ?? "14", 10);
    const horizonDays = [7, 14, 30].includes(horizonParam) ? horizonParam : 14;

    const now = new Date();
    const lookback45 = new Date(now.getTime() - 45 * 86400_000);
    const lookback14 = new Date(now.getTime() - 14 * 86400_000);
    const nearExpiryCutoff = new Date(now.getTime() + 14 * 86400_000);

    const [paidOrders, balances, saleTxns, expiringBatches, debtorCustomers] = await Promise.all([
      prisma.order.findMany({
        where: {
          branchId: branchScope.branchId,
          status: { not: OrderStatus.CANCELLED },
          paymentStatus: { in: [PayStatus.PAID, PayStatus.PARTIAL] },
          createdAt: { gte: lookback45 },
        },
        select: { totalAmount: true, createdAt: true },
      }),
      prisma.inventoryBalance.findMany({
        where: { branchId: branchScope.branchId },
        include: { material: { select: { id: true, name: true, unit: true } } },
      }),
      prisma.inventoryTransaction.findMany({
        where: {
          branchId: branchScope.branchId,
          type: TransactionType.SALE,
          createdAt: { gte: lookback14 },
        },
        select: { materialId: true, quantity: true },
      }),
      prisma.stockBatch.findMany({
        where: {
          branchId: branchScope.branchId,
          remainingQty: { gt: 0 },
          expiryDate: { lte: nearExpiryCutoff },
        },
        include: { material: { select: { name: true, unit: true } } },
        orderBy: { expiryDate: "asc" },
        take: 30,
      }),
      prisma.customer.findMany({
        where: {
          branchId: branchScope.branchId,
          debt: { gt: 0 },
        },
        select: { id: true, code: true, name: true, phone: true, debt: true, creditLimit: true, debtDueDate: true },
      }),
    ]);

    // Group revenue by VN date key
    const revByDayMap = new Map<string, number>();
    for (const o of paidOrders) {
      const key = getVnDateKey(o.createdAt);
      revByDayMap.set(key, (revByDayMap.get(key) ?? 0) + Math.round(toNumber(o.totalAmount, 0)));
    }
    const historyByDate = Array.from(revByDayMap.entries()).map(([date, revenue]) => ({
      date,
      revenue,
    }));

    const revenueForecast = forecastRevenueSeries({
      historyByDate,
      horizonDays,
      startDate: getVnDateKey(now),
    });

    // Aggregate 14-day consumption per material
    const consumedByMat = new Map<string, number>();
    for (const txn of saleTxns) {
      const qty = Math.abs(toNumber(txn.quantity, 0));
      consumedByMat.set(txn.materialId, (consumedByMat.get(txn.materialId) ?? 0) + qty);
    }

    const materialForecasts = forecastIngredientConsumption(
      balances.map((b) => ({
        materialId: b.materialId,
        materialName: b.material.name,
        unit: b.material.unit,
        currentStock: toNumber(b.quantity, 0),
        minThreshold: toNumber(b.minThreshold, 0),
        consumedInWindow: consumedByMat.get(b.materialId) ?? 0,
        lookbackDays: 14,
      })),
    );

    const alerts: Array<{
      id: string;
      category: "STOCK_CRITICAL" | "STOCK_WARNING" | "EXPIRY" | "DEBT";
      severity: "CRITICAL" | "WARNING";
      title: string;
      detail: string;
    }> = [];

    for (const mat of materialForecasts) {
      if (mat.severity === "CRITICAL") {
        alerts.push({
          id: `stock-${mat.materialId}`,
          category: "STOCK_CRITICAL",
          severity: "CRITICAL",
          title: `Nguyên liệu sắp hết: ${mat.materialName}`,
          detail: `Tồn ${mat.currentStock} ${mat.unit}${
            mat.daysOfSupply !== null ? ` (dự kiến đủ ${mat.daysOfSupply} ngày)` : " (chạm định mức)"
          }. Gợi ý nhập thêm ${mat.suggestedReorderQty} ${mat.unit}.`,
        });
      } else if (mat.severity === "WARNING") {
        alerts.push({
          id: `stock-${mat.materialId}`,
          category: "STOCK_WARNING",
          severity: "WARNING",
          title: `Cảnh báo tồn kho: ${mat.materialName}`,
          detail: `Tồn ${mat.currentStock} ${mat.unit} (dự kiến đủ ${mat.daysOfSupply} ngày).`,
        });
      }
    }

    for (const batch of expiringBatches) {
      const expStr = batch.expiryDate ? batch.expiryDate.toISOString().slice(0, 10) : "";
      const isExpired = Boolean(batch.expiryDate && batch.expiryDate.getTime() < now.getTime());
      alerts.push({
        id: `exp-${batch.id}`,
        category: "EXPIRY",
        severity: isExpired ? "CRITICAL" : "WARNING",
        title: `${isExpired ? "Lô đã hết hạn" : "Lô sắp hết hạn"}: ${batch.material.name}`,
        detail: `Còn ${toNumber(batch.remainingQty, 0)} ${batch.material.unit} · HSD: ${expStr}`,
      });
    }

    for (const c of debtorCustomers) {
      const debt = Math.round(toNumber(c.debt, 0));
      const overLimit = Boolean(c.creditLimit && c.creditLimit > 0 && debt > c.creditLimit);
      const overdue = Boolean(c.debtDueDate && c.debtDueDate.getTime() < now.getTime());
      if (overLimit || overdue) {
        alerts.push({
          id: `debt-${c.id}`,
          category: "DEBT",
          severity: "CRITICAL",
          title: `Công nợ cần thu: ${c.name} (${c.code})`,
          detail: `Dư nợ ${debt.toLocaleString("vi-VN")}đ${overLimit ? " · Vượt hạn mức" : ""}${
            overdue ? " · Quá hạn trả" : ""
          }`,
        });
      }
    }

    return Response.json({
      horizonDays,
      revenueForecast,
      historyByDate: historyByDate.slice(-14),
      materialForecasts,
      alerts,
      summary: {
        criticalAlerts: alerts.filter((a) => a.severity === "CRITICAL").length,
        warningAlerts: alerts.filter((a) => a.severity === "WARNING").length,
        materialsAtRisk: materialForecasts.filter((m) => m.severity !== "OK").length,
      },
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.forecasts.GET");
  }
}
