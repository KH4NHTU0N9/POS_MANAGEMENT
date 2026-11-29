import crypto from "node:crypto";
import {
  CashEntryStatus,
  CashEntryType,
  ItemStatus,
  OrderStatus,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  PayStatus,
  Prisma,
  SaleChannel,
  ShiftStatus,
  TableStatus,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { canAsync } from "@/lib/auth/rbac";
import { withSerializableRetry } from "@/lib/db-retry";
import { getVnDateKey, toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  disconnectTableQrSockets,
  emitBranchEvent,
  emitOrderBroadcast,
  emitTableEvent,
} from "@/lib/realtime";
import {
  extractPricingRecord,
  ORDER_FULL_INCLUDE,
  restoreOrderInventoryAll,
  serializeOrder,
} from "@/app/api/orders/_serialize";
import {
  ApiHttpError,
  handleAdminApiError,
  parsePagination,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const PatchInvoiceSchema = z.object({
  id: z.string().trim().min(1),
  action: z.enum(["mark_paid", "cancel", "post_ledger"]),
  branchId: z.string().trim().optional(),
  paymentMethod: z.nativeEnum(PaymentMethod).optional(),
  reason: z.string().trim().max(300).optional(),
  restoreInventory: z.boolean().optional(),
});

type AccountLeg = {
  account: string;
  amount: number;
  label: string;
};

function mapPaymentMethodToProvider(method: PaymentMethod): PaymentProvider {
  switch (method) {
    case PaymentMethod.CASH:
      return PaymentProvider.CASH;
    case PaymentMethod.CARD:
    case PaymentMethod.APPLE_PAY:
      return PaymentProvider.CARD;
    case PaymentMethod.TRANSFER:
    case PaymentMethod.OTHER:
      return PaymentProvider.TRANSFER;
    case PaymentMethod.VIETQR:
      return PaymentProvider.VIETQR;
    case PaymentMethod.MOMO:
      return PaymentProvider.MOMO;
    case PaymentMethod.VNPAY:
      return PaymentProvider.VNPAY;
    case PaymentMethod.DEBT:
      return PaymentProvider.DEBT;
  }
}

function buildBalancedJournalEntries(
  debitLegs: AccountLeg[],
  creditLegs: AccountLeg[],
  buildNote: (debit: AccountLeg, credit: AccountLeg) => string,
): Array<{ debit: string; credit: string; amount: number; note: string }> {
  const debits = debitLegs
    .map((l) => ({ ...l, remaining: Math.max(0, Math.round(l.amount)) }))
    .filter((l) => l.remaining > 0);
  const credits = creditLegs
    .map((l) => ({ ...l, remaining: Math.max(0, Math.round(l.amount)) }))
    .filter((l) => l.remaining > 0);

  const entries: Array<{ debit: string; credit: string; amount: number; note: string }> = [];
  let di = 0;
  let ci = 0;

  while (di < debits.length && ci < credits.length) {
    const d = debits[di]!;
    const c = credits[ci]!;
    const matched = Math.min(d.remaining, c.remaining);
    if (matched > 0) {
      entries.push({
        debit: d.account,
        credit: c.account,
        amount: matched,
        note: buildNote(d, c),
      });
      d.remaining -= matched;
      c.remaining -= matched;
    }
    if (d.remaining === 0) di += 1;
    if (c.remaining === 0) ci += 1;
  }

  return entries;
}

async function resolveUniqueCashCode(
  tx: Prisma.TransactionClient,
  branchId: string,
  baseCode: string,
): Promise<string> {
  const taken = await tx.cashEntry.findUnique({
    where: { branchId_code: { branchId, code: baseCode } },
    select: { id: true },
  });
  if (!taken) return baseCode;
  return `${baseCode}-${Date.now().toString(36).slice(-4).toUpperCase()}-${crypto
    .randomBytes(2)
    .toString("hex")
    .toUpperCase()}`;
}

async function releaseTableIfEmptyInTx(
  tx: Prisma.TransactionClient,
  tableId: string | null | undefined,
  excludeOrderId: string,
) {
  if (!tableId) return null;

  const remainingActive = await tx.order.count({
    where: {
      tableId,
      id: { not: excludeOrderId },
      status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
      paymentStatus: { not: PayStatus.PAID },
    },
  });

  if (remainingActive > 0) {
    return null;
  }

  return tx.table.update({
    where: { id: tableId },
    data: {
      status: TableStatus.AVAILABLE,
      qrVersion: { increment: 1 },
    },
    select: {
      id: true,
      branchId: true,
      name: true,
      group: true,
      capacity: true,
      status: true,
      qrVersion: true,
    },
  });
}

function formatInvoiceCode(orderId: string): string {
  return `HD-${orderId.slice(0, 8).toUpperCase()}`;
}

function formatSaleChannel(channel: SaleChannel): "Tại quán" | "Mang đi" | "Giao hàng" {
  switch (channel) {
    case SaleChannel.TAKE_AWAY:
      return "Mang đi";
    case SaleChannel.DELIVERY:
      return "Giao hàng";
    case SaleChannel.DINE_IN:
    default:
      return "Tại quán";
  }
}

function formatInvoiceStatus(
  orderStatus: OrderStatus,
  paymentStatus: PayStatus,
): "Đã thanh toán" | "Trả một phần" | "Chưa thanh toán" | "Đã hủy" {
  if (orderStatus === OrderStatus.CANCELLED) return "Đã hủy";
  if (paymentStatus === PayStatus.PAID) return "Đã thanh toán";
  if (paymentStatus === PayStatus.PARTIAL) return "Trả một phần";
  return "Chưa thanh toán";
}

function extractInvoiceAmounts(
  totalAmount: unknown,
  pricing: unknown,
  fallbackTaxRate: number,
): { total: number; net: number; tax: number } {
  const total = Math.max(0, Math.round(toNumber(totalAmount, 0)));

  if (pricing && typeof pricing === "object" && !Array.isArray(pricing)) {
    const obj = pricing as Record<string, unknown>;
    const rawTax = obj["taxTotal"] ?? obj["totalTax"] ?? obj["tax"];
    if (rawTax !== undefined && rawTax !== null) {
      const parsedTax = Math.max(0, Math.min(total, Math.round(toNumber(rawTax, 0))));
      return {
        total,
        tax: parsedTax,
        net: Math.max(0, total - parsedTax),
      };
    }
  }

  const safeRate = Number.isFinite(fallbackTaxRate) && fallbackTaxRate > 0 ? fallbackTaxRate : 0;
  const net = safeRate > 0 ? Math.round(total / (1 + safeRate)) : total;
  const tax = Math.max(0, total - net);
  return { total, net, tax };
}

function parseDateBound(raw: string | null, boundary: "start" | "end"): Date | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? boundary === "start"
      ? `${trimmed}T00:00:00.000+07:00`
      : `${trimmed}T23:59:59.999+07:00`
    : trimmed;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function serializeLedgerEntry(e: {
  id: string;
  doc: string;
  debit: string;
  credit: string;
  amount: unknown;
  note: string;
  orderId: string | null;
  createdAt: Date;
}) {
  return {
    id: e.id,
    doc: e.doc,
    debit: e.debit,
    credit: e.credit,
    amount: Math.round(toNumber(e.amount, 0)),
    note: e.note,
    orderId: e.orderId,
    createdAt: e.createdAt.toISOString(),
  };
}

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

    const branchId = branchScope.branchId;
    const { page, pageSize, skip, take } = parsePagination(request, 50, 200);

    const paymentStatusParam = url.searchParams.get("paymentStatus")?.trim() ?? "";
    const paymentMethodParam = url.searchParams.get("paymentMethod")?.trim() ?? "";
    const fromDate = parseDateBound(url.searchParams.get("from"), "start");
    const toDate = parseDateBound(url.searchParams.get("to"), "end");
    const q = url.searchParams.get("q")?.trim() ?? "";

    const branch = await prisma.branch.findUnique({
      where: { id: branchId },
      select: { id: true, name: true, regionId: true, taxRate: true },
    });
    if (!branch) {
      return Response.json({ error: "Branch not found" }, { status: 404 });
    }
    const defaultTaxRate = toNumber(branch.taxRate, 0.08);

    const andWhere: Prisma.OrderWhereInput[] = [{ branchId }];

    if (paymentStatusParam && paymentStatusParam !== "Tất cả" && paymentStatusParam.toUpperCase() !== "ALL") {
      const upper = paymentStatusParam.toUpperCase();
      if (upper === "CANCELLED" || paymentStatusParam === "Đã hủy") {
        andWhere.push({ status: OrderStatus.CANCELLED });
      } else if (upper === PayStatus.PAID || paymentStatusParam === "Đã thanh toán") {
        andWhere.push({ status: { not: OrderStatus.CANCELLED }, paymentStatus: PayStatus.PAID });
      } else if (upper === PayStatus.PARTIAL || paymentStatusParam === "Trả một phần") {
        andWhere.push({ status: { not: OrderStatus.CANCELLED }, paymentStatus: PayStatus.PARTIAL });
      } else if (upper === PayStatus.UNPAID || paymentStatusParam === "Chưa thanh toán") {
        andWhere.push({ status: { not: OrderStatus.CANCELLED }, paymentStatus: PayStatus.UNPAID });
      } else {
        return Response.json({ error: "Trạng thái thanh toán lọc không hợp lệ" }, { status: 400 });
      }
    }

    if (paymentMethodParam && paymentMethodParam !== "Tất cả" && paymentMethodParam.toUpperCase() !== "ALL") {
      const upper = paymentMethodParam.toUpperCase();
      if (!(upper in PaymentMethod)) {
        return Response.json({ error: "Phương thức thanh toán lọc không hợp lệ" }, { status: 400 });
      }
      andWhere.push({ paymentMethod: upper as PaymentMethod });
    }

    if (fromDate || toDate) {
      andWhere.push({
        createdAt: {
          ...(fromDate ? { gte: fromDate } : {}),
          ...(toDate ? { lte: toDate } : {}),
        },
      });
    }

    if (q) {
      const normalizedCodePrefix = q.replace(/^(HD-|#)/i, "").trim();
      andWhere.push({
        OR: [
          ...(normalizedCodePrefix
            ? [{ id: { startsWith: normalizedCodePrefix.toLowerCase(), mode: "insensitive" as const } }]
            : []),
          { table: { name: { contains: q, mode: "insensitive" } } },
          { customer: { name: { contains: q, mode: "insensitive" } } },
          { customer: { phone: { contains: q, mode: "insensitive" } } },
        ],
      });
    }

    const orderWhere: Prisma.OrderWhereInput = { AND: andWhere };

    const [total, orders, taxRules, ledgerRows, postedOrderRefs] = await Promise.all([
      prisma.order.count({ where: orderWhere }),
      prisma.order.findMany({
        where: orderWhere,
        include: {
          customer: { select: { id: true, name: true, code: true, phone: true } },
          table: { select: { id: true, name: true } },
          payments: {
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              provider: true,
              status: true,
              amount: true,
              createdAt: true,
            },
          },
          items: {
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              quantity: true,
              unitPrice: true,
              status: true,
              note: true,
              variant: {
                select: {
                  name: true,
                  product: { select: { name: true, taxCategoryId: true } },
                },
              },
            },
          },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
      prisma.taxRule.findMany({
        where: { regionId: branch.regionId },
        include: { taxCategory: { select: { id: true, name: true } } },
        orderBy: { rate: "asc" },
        take: 100,
      }),
      prisma.accountingEntry.findMany({
        where: { branchId },
        orderBy: { createdAt: "desc" },
        take: Math.max(take, 100),
      }),
      prisma.accountingEntry.findMany({
        where: { branchId, orderId: { not: null } },
        select: { orderId: true },
        distinct: ["orderId"],
      }),
    ]);

    const postedOrderIds = new Set(
      postedOrderRefs.map((r) => r.orderId).filter((x): x is string => Boolean(x)),
    );

    const invoices = orders.map((order) => {
      const { total: invTotal, net, tax } = extractInvoiceAmounts(
        order.totalAmount,
        order.pricing,
        defaultTaxRate,
      );
      const debtAmount = Math.max(0, Math.round(toNumber(order.debtAmount, 0)));
      const succeededPaid = order.payments
        .filter((p) => p.status === PaymentStatus.SUCCEEDED && p.provider !== PaymentProvider.DEBT)
        .reduce((sum, p) => sum + Math.max(0, Math.round(toNumber(p.amount, 0))), 0);
      const paidAmount =
        succeededPaid > 0
          ? succeededPaid
          : order.paymentStatus === PayStatus.PAID
            ? invTotal
            : order.paymentStatus === PayStatus.PARTIAL
              ? Math.max(0, invTotal - debtAmount)
              : 0;

      return {
        id: order.id,
        code: formatInvoiceCode(order.id),
        customer:
          order.customer?.name ??
          (order.table ? `Khách bàn ${order.table.name}` : "Khách lẻ"),
        customerPhone: order.customer?.phone ?? null,
        tableName: order.table?.name ?? null,
        branchName: branch.name,
        channel: formatSaleChannel(order.channel),
        rawChannel: order.channel,
        total: invTotal,
        net,
        tax,
        debtAmount,
        paidAmount,
        status: formatInvoiceStatus(order.status, order.paymentStatus),
        orderStatus: order.status,
        paymentStatus: order.paymentStatus,
        paymentMethod: order.paymentMethod,
        version: order.version,
        pricing: order.pricing ?? null,
        isPosted: postedOrderIds.has(order.id),
        createdDate: getVnDateKey(order.createdAt),
        createdAt: order.createdAt.toISOString(),
        payments: order.payments.map((p) => ({
          id: p.id,
          provider: p.provider,
          status: p.status,
          amount: Math.round(toNumber(p.amount, 0)),
          createdAt: p.createdAt.toISOString(),
        })),
        items: order.items.map((item) => {
          const unitPrice = Math.round(toNumber(item.unitPrice, 0));
          const qty = toNumber(item.quantity, 0);
          const variantLabel = item.variant.name ? ` (${item.variant.name})` : "";
          return {
            id: item.id,
            name: `${item.variant.product.name}${variantLabel}`,
            quantity: qty,
            unitPrice,
            lineTotal: Math.round(unitPrice * qty),
            status: item.status,
            note: item.note ?? null,
          };
        }),
      };
    });

    // Aggregate taxProfiles from real TaxRules + non-cancelled items
    const statsByTaxCategory = new Map<string, { applied: number; revenue: number }>();
    for (const order of orders) {
      if (order.status === OrderStatus.CANCELLED) continue;
      const seenInOrder = new Set<string>();
      for (const item of order.items) {
        if (item.status === ItemStatus.CANCELLED) continue;
        const taxCatId = item.variant.product.taxCategoryId;
        const entry = statsByTaxCategory.get(taxCatId) ?? { applied: 0, revenue: 0 };
        entry.revenue += Math.round(toNumber(item.unitPrice, 0) * toNumber(item.quantity, 0));
        if (!seenInOrder.has(taxCatId)) {
          entry.applied += 1;
          seenInOrder.add(taxCatId);
        }
        statsByTaxCategory.set(taxCatId, entry);
      }
    }

    const usedCodes = new Set<string>();
    const taxProfiles =
      taxRules.length > 0
        ? taxRules.map((rule) => {
            const ratePct = Number((toNumber(rule.rate, 0) * 100).toFixed(2));
            const baseCode = ratePct === 0 ? "EXEMPT" : `VAT${ratePct}`;
            const catTag = rule.taxCategory.name
              .replace(/[^a-zA-Z0-9]/g, "")
              .toUpperCase()
              .slice(0, 6);
            const code = usedCodes.has(baseCode)
              ? `${baseCode}-${catTag || rule.id.slice(0, 4)}`
              : baseCode;
            usedCodes.add(code);

            const agg = statsByTaxCategory.get(rule.taxCategoryId) ?? { applied: 0, revenue: 0 };
            return {
              id: rule.id,
              code,
              name:
                ratePct === 0
                  ? `Không chịu thuế (${rule.taxCategory.name})`
                  : `Thuế GTGT ${ratePct}% (${rule.taxCategory.name})`,
              rate: ratePct,
              applied: agg.applied,
              revenue: Math.round(agg.revenue),
            };
          })
        : [
            {
              id: "branch-default-tax",
              code:
                defaultTaxRate === 0
                  ? "EXEMPT"
                  : `VAT${Number((defaultTaxRate * 100).toFixed(2))}`,
              name:
                defaultTaxRate === 0
                  ? "Không chịu thuế"
                  : `Thuế GTGT mặc định chi nhánh (${Number((defaultTaxRate * 100).toFixed(2))}%)`,
              rate: Number((defaultTaxRate * 100).toFixed(2)),
              applied: orders.filter((o) => o.status !== OrderStatus.CANCELLED).length,
              revenue: Math.round(
                orders
                  .filter((o) => o.status !== OrderStatus.CANCELLED)
                  .reduce((sum, o) => sum + toNumber(o.totalAmount, 0), 0),
              ),
            },
          ];

    return Response.json({
      invoices,
      page,
      pageSize,
      total,
      taxProfiles,
      ledger: ledgerRows.map(serializeLedgerEntry),
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.invoices.GET");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("order.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, PatchInvoiceSchema);
  if (!parsed.ok) return parsed.response;

  const url = new URL(request.url);
  const requestedBranchId = parsed.data.branchId ?? url.searchParams.get("branchId");
  const branchScope = await resolveScopedBranchId(auth, requestedBranchId);
  if (!branchScope.ok) return branchScope.response;

  const { id, action, paymentMethod: requestedMethod, reason, restoreInventory } = parsed.data;
  const branchId = branchScope.branchId;
  const ipAddress = getClientIp(request);

  try {
    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lockedOrders = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${id} AND "branchId" = ${branchId} FOR UPDATE`,
        );
        if (lockedOrders.length === 0) {
          throw new ApiHttpError(404, "Không tìm thấy hóa đơn trong chi nhánh này");
        }

        const order = await tx.order.findFirst({
          where: { id, branchId },
          include: {
            customer: { select: { id: true, name: true, debt: true, points: true } },
            table: { select: { id: true, name: true } },
            branch: { select: { name: true, taxRate: true } },
          },
        });
        if (!order) {
          throw new ApiHttpError(404, "Không tìm thấy hóa đơn trong chi nhánh này");
        }

        // Lock Customer row FOR UPDATE if attached so debt/points updates are strictly serialized
        let lockedCustomer: { id: string; name: string; debt: Prisma.Decimal; points: number } | null = null;
        if (order.customerId) {
          await tx.$queryRaw(
            Prisma.sql`SELECT "id" FROM "Customer" WHERE "id" = ${order.customerId} FOR UPDATE`,
          );
          lockedCustomer = await tx.customer.findUnique({
            where: { id: order.customerId },
            select: { id: true, name: true, debt: true, points: true },
          });
        }

        const shortId = order.id.slice(0, 8).toUpperCase();
        const code = formatInvoiceCode(order.id);
        const partnerName = lockedCustomer?.name ?? order.customer?.name ?? "Khách lẻ";
        const vnDate = getVnDateKey();
        const { total, net, tax } = extractInvoiceAmounts(
          order.totalAmount,
          order.pricing,
          toNumber(order.branch.taxRate, 0.08),
        );
        const previousOrderDebt = Math.max(0, Math.round(toNumber(order.debtAmount, 0)));
        const pricingRecord = extractPricingRecord(order.pricing);

        let releasedTable: {
          id: string;
          branchId: string;
          name: string;
          group: string;
          capacity: number;
          status: TableStatus;
          qrVersion: number;
        } | null = null;
        let createdLedgerEntries: ReturnType<typeof serializeLedgerEntry>[] = [];

        if (action === "mark_paid") {
          if (order.status === OrderStatus.CANCELLED) {
            throw new ApiHttpError(409, "Không thể thu tiền cho hóa đơn đã hủy");
          }
          if (order.paymentStatus === PayStatus.PAID) {
            throw new ApiHttpError(409, "Hóa đơn này đã được thanh toán trước đó");
          }

          const existingPayments = await tx.payment.findMany({
            where: { orderId: order.id, status: PaymentStatus.SUCCEEDED },
            select: { id: true, provider: true, amount: true },
          });
          let alreadyPaidCash = 0;
          let alreadyPaidBank = 0;
          for (const p of existingPayments) {
            const amt = Math.max(0, Math.round(toNumber(p.amount, 0)));
            if (amt <= 0) continue;
            if (p.provider === PaymentProvider.CASH) alreadyPaidCash += amt;
            else if (p.provider !== PaymentProvider.DEBT) alreadyPaidBank += amt;
          }
          const alreadyPaid = alreadyPaidCash + alreadyPaidBank;

          const remainingDebt =
            previousOrderDebt > 0
              ? previousOrderDebt
              : Math.max(0, total - alreadyPaid);

          const effectiveMethod: PaymentMethod =
            requestedMethod ??
            (order.paymentMethod && order.paymentMethod !== PaymentMethod.DEBT
              ? order.paymentMethod
              : PaymentMethod.CASH);
          const provider = mapPaymentMethodToProvider(effectiveMethod);
          const isCashPayment = effectiveMethod === PaymentMethod.CASH;

          const activeShift = await tx.shift.findFirst({
            where: { branchId, status: ShiftStatus.OPEN },
            orderBy: { openedAt: "desc" },
            select: { id: true },
          });
          const effectiveShiftId = activeShift?.id ?? order.shiftId ?? null;

          // 1. Create normalized Payment row for collected amount
          if (remainingDebt > 0) {
            await tx.payment.create({
              data: {
                orderId: order.id,
                shiftId: effectiveShiftId,
                recordedByUserId: auth.userId,
                provider,
                status: PaymentStatus.SUCCEEDED,
                amount: remainingDebt,
                currency: "VND",
                idempotencyKey: `admin-invoice-paid:${order.id}:${crypto.randomUUID()}`,
              },
            });

            // 2. Post strictly append-only CashEntry(INCOME)
            const cashCode = await resolveUniqueCashCode(tx, branchId, `PT-${shortId}`);
            await tx.cashEntry.create({
              data: {
                branchId,
                code: cashCode,
                type: CashEntryType.INCOME,
                category: order.paymentStatus === PayStatus.PARTIAL ? "Thu hồi công nợ" : "Bán hàng",
                partner: partnerName,
                amount: remainingDebt,
                createdDate: vnDate,
                note:
                  order.paymentStatus === PayStatus.PARTIAL
                    ? `Thu phần công nợ còn lại hóa đơn ${code} (${effectiveMethod})`
                    : `Thu tiền hóa đơn ${code} (${effectiveMethod})`,
                status: CashEntryStatus.ACTIVE,
                orderId: order.id,
                userId: auth.userId,
              },
            });
          }

          // 3. Post balanced AccountingEntry rows
          const recognizedAgg = await tx.accountingEntry.aggregate({
            where: {
              branchId,
              orderId: order.id,
              credit: { in: ["5111", "33311"] },
            },
            _sum: { amount: true },
          });
          const alreadyRecognized = Math.max(0, Math.round(toNumber(recognizedAgg._sum.amount, 0)));
          const debitAccount = isCashPayment ? "1111" : "1121";

          if (alreadyRecognized > 0 && remainingDebt > 0) {
            const settlement = await tx.accountingEntry.create({
              data: {
                branchId,
                doc: `TT-${shortId}`,
                debit: debitAccount,
                credit: "131",
                amount: remainingDebt,
                note: `Thu công nợ hóa đơn ${code} (${effectiveMethod})`,
                orderId: order.id,
              },
            });
            createdLedgerEntries = [serializeLedgerEntry(settlement)];
          } else if (alreadyRecognized === 0 && total > 0) {
            const totalCashLeg = alreadyPaidCash + (isCashPayment ? remainingDebt : 0);
            const totalBankLeg = alreadyPaidBank + (isCashPayment ? 0 : remainingDebt);
            const journalRows = buildBalancedJournalEntries(
              [
                { account: "1111", amount: totalCashLeg, label: "tiền mặt" },
                { account: "1121", amount: totalBankLeg, label: "chuyển khoản/thẻ/QR" },
              ],
              [
                { account: "5111", amount: net, label: "doanh thu thuần" },
                { account: "33311", amount: tax, label: "thuế GTGT đầu ra" },
              ],
              (debitLeg, creditLeg) =>
                `Hạch toán thu tiền ${code} (${debitLeg.label} -> ${creditLeg.label})`,
            );
            const created: ReturnType<typeof serializeLedgerEntry>[] = [];
            for (const row of journalRows) {
              const entry = await tx.accountingEntry.create({
                data: {
                  branchId,
                  doc: code,
                  debit: row.debit,
                  credit: row.credit,
                  amount: row.amount,
                  note: row.note,
                  orderId: order.id,
                },
              });
              created.push(serializeLedgerEntry(entry));
            }
            createdLedgerEntries = created;
          }

          // 4. Update locked Customer debt & loyalty points
          const pointsDelta = Math.floor(remainingDebt / 10000);
          if (lockedCustomer) {
            const currentCustomerDebt = Math.max(0, Math.round(toNumber(lockedCustomer.debt, 0)));
            const debtDecrement = Math.min(currentCustomerDebt, previousOrderDebt);
            if (debtDecrement > 0 || pointsDelta > 0) {
              await tx.customer.update({
                where: { id: lockedCustomer.id },
                data: {
                  ...(debtDecrement > 0 ? { debt: currentCustomerDebt - debtDecrement } : {}),
                  ...(pointsDelta > 0 ? { points: { increment: pointsDelta } } : {}),
                },
              });
            }
          }

          const prevPointsEarned =
            typeof pricingRecord.pointsEarned === "number" && Number.isFinite(pricingRecord.pointsEarned)
              ? Math.max(0, Math.floor(pricingRecord.pointsEarned))
              : 0;
          const nextPricing: Prisma.InputJsonValue = {
            ...pricingRecord,
            pointsEarned: prevPointsEarned + pointsDelta,
          } as Prisma.InputJsonValue;

          // 5. Update Order + Release table with qrVersion++
          await tx.order.update({
            where: { id: order.id },
            data: {
              paymentStatus: PayStatus.PAID,
              status: OrderStatus.COMPLETED,
              paymentMethod: effectiveMethod,
              debtAmount: 0,
              shiftId: effectiveShiftId,
              version: { increment: 1 },
              pricing: nextPricing,
            },
          });

          releasedTable = await releaseTableIfEmptyInTx(tx, order.tableId, order.id);

          await tx.auditLog.create({
            data: {
              branchId,
              userId: auth.userId,
              action: "invoice.mark_paid",
              entity: "Order",
              entityId: order.id,
              oldValue: toAuditJson({
                status: order.status,
                paymentStatus: order.paymentStatus,
                debtAmount: previousOrderDebt,
              }),
              newValue: toAuditJson({
                code,
                status: OrderStatus.COMPLETED,
                paymentStatus: PayStatus.PAID,
                paymentMethod: effectiveMethod,
                collected: remainingDebt,
                pointsDelta,
                releasedTableId: releasedTable?.id ?? null,
              }),
              ipAddress,
            },
          });
        } else if (action === "cancel") {
          if (order.status === OrderStatus.CANCELLED) {
            throw new ApiHttpError(409, "Hóa đơn này đã bị hủy trước đó");
          }

          const isPaidOrPartial =
            order.paymentStatus === PayStatus.PAID || order.paymentStatus === PayStatus.PARTIAL;
          const cleanReason = (reason ?? "").trim() || "Hủy hóa đơn từ trang Quản trị";

          if (isPaidOrPartial) {
            if (!(await canAsync(auth.role, "payment.refund"))) {
              throw new ApiHttpError(
                403,
                "Bạn không có quyền hoàn tiền/hủy hóa đơn đã thanh toán (yêu cầu quyền payment.refund)",
              );
            }

            const succeededPayments = await tx.payment.findMany({
              where: { orderId: order.id, status: PaymentStatus.SUCCEEDED },
              select: { id: true, provider: true, amount: true },
            });

            let cashCollected = 0;
            let bankCollected = 0;

            if (succeededPayments.length > 0) {
              for (const p of succeededPayments) {
                const amt = Math.max(0, Math.round(toNumber(p.amount, 0)));
                if (amt <= 0) continue;
                if (p.provider === PaymentProvider.CASH) cashCollected += amt;
                else if (p.provider !== PaymentProvider.DEBT) bankCollected += amt;
              }
              await tx.payment.updateMany({
                where: {
                  id: { in: succeededPayments.map((p) => p.id) },
                  status: PaymentStatus.SUCCEEDED,
                },
                data: { status: PaymentStatus.REFUNDED },
              });
            } else {
              const legacyCollected =
                order.paymentStatus === PayStatus.PAID
                  ? total
                  : Math.max(0, total - previousOrderDebt);
              if (
                !order.paymentMethod ||
                order.paymentMethod === PaymentMethod.CASH ||
                order.paymentMethod === PaymentMethod.DEBT
              ) {
                cashCollected = legacyCollected;
              } else {
                bankCollected = legacyCollected;
              }
            }

            const rawTotalCollected = cashCollected + bankCollected;
            const priorRefundAgg = await tx.cashEntry.aggregate({
              where: {
                branchId,
                orderId: order.id,
                type: CashEntryType.EXPENSE,
                status: CashEntryStatus.ACTIVE,
                category: "Hoàn tiền đơn hàng",
              },
              _sum: { amount: true },
            });
            const alreadyRefunded = Math.max(
              0,
              Math.round(toNumber(priorRefundAgg._sum.amount, 0)),
            );
            const remainingRefundable = Math.max(0, rawTotalCollected - alreadyRefunded);
            if (rawTotalCollected > 0 && alreadyRefunded > 0) {
              const ratio = remainingRefundable / rawTotalCollected;
              cashCollected = Math.round(cashCollected * ratio);
              bankCollected = Math.max(0, remainingRefundable - cashCollected);
            }

            const totalCollected = cashCollected + bankCollected;

            // Append-only compensating reversal CashEntry(EXPENSE) rows
            if (totalCollected > 0) {
              const activeIncomeEntries =
                alreadyRefunded === 0
                  ? await tx.cashEntry.findMany({
                      where: {
                        branchId,
                        orderId: order.id,
                        type: CashEntryType.INCOME,
                        status: CashEntryStatus.ACTIVE,
                        reversesEntryId: null,
                        reversedBy: { is: null },
                      },
                      orderBy: { createdAt: "asc" },
                      select: { id: true, code: true, amount: true, partner: true },
                    })
                  : [];

              let reversedSum = 0;
              for (let i = 0; i < activeIncomeEntries.length; i += 1) {
                const orig = activeIncomeEntries[i]!;
                const origAmt = Math.max(0, Math.round(toNumber(orig.amount, 0)));
                if (origAmt <= 0) continue;
                const revCode = await resolveUniqueCashCode(tx, branchId, `REV-${orig.code}`);
                await tx.cashEntry.create({
                  data: {
                    branchId,
                    code: revCode,
                    type: CashEntryType.EXPENSE,
                    category: "Hoàn tiền đơn hàng",
                    partner: orig.partner || partnerName,
                    amount: origAmt,
                    createdDate: vnDate,
                    note: `Hoàn tiền hủy hóa đơn ${code} (đảo ${orig.code}): ${cleanReason}`,
                    status: CashEntryStatus.ACTIVE,
                    orderId: order.id,
                    userId: auth.userId,
                    reversesEntryId: orig.id,
                  },
                });
                reversedSum += origAmt;
              }

              const remainderToReverse = Math.max(0, totalCollected - reversedSum);
              if (remainderToReverse > 0) {
                const revCode = await resolveUniqueCashCode(tx, branchId, `REF-${shortId}`);
                await tx.cashEntry.create({
                  data: {
                    branchId,
                    code: revCode,
                    type: CashEntryType.EXPENSE,
                    category: "Hoàn tiền đơn hàng",
                    partner: partnerName,
                    amount: remainderToReverse,
                    createdDate: vnDate,
                    note: `Hoàn tiền hủy hóa đơn ${code}: ${cleanReason}`,
                    status: CashEntryStatus.ACTIVE,
                    orderId: order.id,
                    userId: auth.userId,
                  },
                });
              }
            }

            // Balanced reversal AccountingEntry rows (5212/33311 vs 1111/1121/131)
            const creditBaseTotal = cashCollected + bankCollected + previousOrderDebt;
            const accountingTotal = Math.max(0, Math.max(total, creditBaseTotal) - alreadyRefunded);
            const fullTaxToReverse = Math.min(Math.max(total, creditBaseTotal), tax);
            const fullRevenueToReverse = Math.max(0, Math.max(total, creditBaseTotal) - fullTaxToReverse);

            const priorReversedEntries =
              alreadyRefunded > 0
                ? await tx.accountingEntry.findMany({
                    where: {
                      branchId,
                      orderId: order.id,
                      debit: { in: ["5212", "33311"] },
                    },
                    select: { debit: true, amount: true },
                  })
                : [];
            let priorRev5212 = 0;
            let priorRev33311 = 0;
            for (const pe of priorReversedEntries) {
              const amt = Math.max(0, Math.round(toNumber(pe.amount, 0)));
              if (pe.debit === "5212") priorRev5212 += amt;
              else if (pe.debit === "33311") priorRev33311 += amt;
            }

            const taxToReverse = Math.max(0, fullTaxToReverse - priorRev33311);
            const revenueToReverse = Math.max(0, fullRevenueToReverse - priorRev5212);
            const receivableToReverse =
              creditBaseTotal + alreadyRefunded < accountingTotal + alreadyRefunded
                ? previousOrderDebt
                : previousOrderDebt;

            const reversalRows = buildBalancedJournalEntries(
              [
                { account: "5212", amount: revenueToReverse, label: "giảm trừ doanh thu" },
                { account: "33311", amount: taxToReverse, label: "đảo thuế GTGT đầu ra" },
              ],
              [
                { account: "1111", amount: cashCollected, label: "hoàn tiền mặt" },
                { account: "1121", amount: bankCollected, label: "hoàn chuyển khoản/thẻ/QR" },
                { account: "131", amount: receivableToReverse, label: "hủy công nợ phải thu" },
              ],
              (debitLeg, creditLeg) =>
                `Hoàn tiền hóa đơn ${code} (${debitLeg.label} / ${creditLeg.label}): ${cleanReason}`,
            );

            const created: ReturnType<typeof serializeLedgerEntry>[] = [];
            for (const row of reversalRows) {
              const entry = await tx.accountingEntry.create({
                data: {
                  branchId,
                  doc: `REF-${shortId}`,
                  debit: row.debit,
                  credit: row.credit,
                  amount: row.amount,
                  note: row.note,
                  orderId: order.id,
                },
              });
              created.push(serializeLedgerEntry(entry));
            }
            createdLedgerEntries = created;

            // Customer debt & points reversal
            if (lockedCustomer) {
              const currentCustomerDebt = Math.max(0, Math.round(toNumber(lockedCustomer.debt, 0)));
              const debtDecrement = Math.min(currentCustomerDebt, previousOrderDebt);
              const recordedPointsRaw = pricingRecord.pointsEarned;
              const targetClawback =
                typeof recordedPointsRaw === "number" && Number.isFinite(recordedPointsRaw)
                  ? Math.max(0, Math.floor(recordedPointsRaw))
                  : Math.floor(totalCollected / 10000);
              const pointsClawback = Math.min(Math.max(0, lockedCustomer.points), targetClawback);

              if (debtDecrement > 0 || pointsClawback > 0) {
                await tx.customer.update({
                  where: { id: lockedCustomer.id },
                  data: {
                    ...(debtDecrement > 0 ? { debt: currentCustomerDebt - debtDecrement } : {}),
                    ...(pointsClawback > 0 ? { points: lockedCustomer.points - pointsClawback } : {}),
                  },
                });
              }
            }
          } else if (lockedCustomer && previousOrderDebt > 0) {
            const currentCustomerDebt = Math.max(0, Math.round(toNumber(lockedCustomer.debt, 0)));
            await tx.customer.update({
              where: { id: lockedCustomer.id },
              data: { debt: Math.max(0, currentCustomerDebt - previousOrderDebt) },
            });
          }

          // Optional inventory restore: defaults to true for UNPAID, explicit boolean for PAID/PARTIAL
          const shouldRestoreInventory =
            restoreInventory !== undefined ? restoreInventory : !isPaidOrPartial;
          if (shouldRestoreInventory) {
            await restoreOrderInventoryAll(tx, {
              branchId,
              orderId: order.id,
              userId: auth.userId,
            });
          }

          await tx.orderItem.updateMany({
            where: {
              orderId: order.id,
              status: { not: ItemStatus.CANCELLED },
            },
            data: {
              status: ItemStatus.CANCELLED,
              voidedByUserId: auth.userId,
              voidedAt: new Date(),
            },
          });

          const nextCancelPricing: Prisma.InputJsonValue | undefined = isPaidOrPartial
            ? ({
                ...pricingRecord,
                refund: {
                  refundedAt: new Date().toISOString(),
                  refundedByUserId: auth.userId,
                  reason: cleanReason,
                  restoreInventory: shouldRestoreInventory,
                  previousStatus: order.status,
                  previousPaymentStatus: order.paymentStatus,
                  totalRefunded: total,
                  debtReversed: previousOrderDebt,
                },
              } as Prisma.InputJsonValue)
            : undefined;

          await tx.order.update({
            where: { id: order.id },
            data: {
              status: OrderStatus.CANCELLED,
              debtAmount: 0,
              version: { increment: 1 },
              ...(nextCancelPricing ? { pricing: nextCancelPricing } : {}),
            },
          });

          releasedTable = await releaseTableIfEmptyInTx(tx, order.tableId, order.id);

          await tx.auditLog.create({
            data: {
              branchId,
              userId: auth.userId,
              action: isPaidOrPartial ? "invoice.refund_cancel" : "invoice.cancel",
              entity: "Order",
              entityId: order.id,
              oldValue: toAuditJson({
                status: order.status,
                paymentStatus: order.paymentStatus,
                total,
                debtAmount: previousOrderDebt,
              }),
              newValue: toAuditJson({
                code,
                status: OrderStatus.CANCELLED,
                reason: cleanReason,
                restoredInventory: shouldRestoreInventory,
                releasedTableId: releasedTable?.id ?? null,
              }),
              ipAddress,
            },
          });
        } else if (action === "post_ledger") {
          if (order.status === OrderStatus.CANCELLED) {
            throw new ApiHttpError(409, "Không thể hạch toán cho hóa đơn đã hủy");
          }

          const existingEntry = await tx.accountingEntry.findFirst({
            where: { branchId, orderId: order.id, credit: { in: ["5111", "33311"] } },
            select: { id: true },
          });
          if (existingEntry) {
            throw new ApiHttpError(409, `Hóa đơn ${code} đã được hạch toán trước đó`);
          }

          const debitAccount =
            order.paymentStatus === PayStatus.PAID
              ? order.paymentMethod === PaymentMethod.CASH || !order.paymentMethod
                ? "1111"
                : "1121"
              : "131";

          const revenueEntry = await tx.accountingEntry.create({
            data: {
              branchId,
              doc: code,
              debit: debitAccount,
              credit: "5111",
              amount: net,
              note:
                order.paymentStatus === PayStatus.PAID
                  ? "Ghi nhận doanh thu thuần"
                  : "Công nợ phải thu khách hàng (doanh thu thuần)",
              orderId: order.id,
            },
          });

          const entries = [revenueEntry];

          if (tax > 0) {
            const taxEntry = await tx.accountingEntry.create({
              data: {
                branchId,
                doc: code,
                debit: debitAccount,
                credit: "33311",
                amount: tax,
                note: "Ghi nhận thuế GTGT đầu ra",
                orderId: order.id,
              },
            });
            entries.push(taxEntry);
          }

          createdLedgerEntries = entries.map(serializeLedgerEntry);

          await tx.auditLog.create({
            data: {
              branchId,
              userId: auth.userId,
              action: "invoice.post_ledger",
              entity: "AccountingEntry",
              entityId: order.id,
              newValue: toAuditJson({
                doc: code,
                debit: debitAccount,
                net,
                tax,
                entryCount: entries.length,
              }),
              ipAddress,
            },
          });
        }

        const fullOrder = await tx.order.findUniqueOrThrow({
          where: { id: order.id },
          include: ORDER_FULL_INCLUDE,
        });

        const isPosted =
          action === "post_ledger"
            ? true
            : Boolean(
                await tx.accountingEntry.findFirst({
                  where: { branchId, orderId: order.id },
                  select: { id: true },
                }),
              );

        return {
          fullOrder,
          releasedTable,
          invoice: {
            id: fullOrder.id,
            code,
            customer:
              fullOrder.customer?.name ??
              (fullOrder.table ? `Khách bàn ${fullOrder.table.name}` : "Khách lẻ"),
            channel: formatSaleChannel(fullOrder.channel),
            rawChannel: fullOrder.channel,
            total,
            net,
            tax,
            debtAmount: Math.max(0, Math.round(toNumber(fullOrder.debtAmount, 0))),
            status: formatInvoiceStatus(fullOrder.status, fullOrder.paymentStatus),
            orderStatus: fullOrder.status,
            paymentStatus: fullOrder.paymentStatus,
            paymentMethod: fullOrder.paymentMethod,
            isPosted,
            createdDate: getVnDateKey(fullOrder.createdAt),
          },
          ledgerEntries: createdLedgerEntries,
        };
      }),
    );

    if (action === "mark_paid" || action === "cancel") {
      const serializedOrder = serializeOrder(result.fullOrder);
      emitOrderBroadcast({
        branchId,
        tableId: serializedOrder.tableId,
        orderId: serializedOrder.id,
        event: "order:updated",
        payload: serializedOrder,
        includeKds: true,
      });

      if (result.releasedTable) {
        emitBranchEvent(result.releasedTable.branchId, "table:updated", result.releasedTable);
        emitTableEvent(result.releasedTable.id, "table:updated", result.releasedTable);
        void disconnectTableQrSockets(result.releasedTable.id);
      }
    }

    return Response.json({
      ok: true,
      invoice: result.invoice,
      order: serializeOrder(result.fullOrder),
      ledgerEntries: result.ledgerEntries,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.invoices.PATCH");
  }
}
