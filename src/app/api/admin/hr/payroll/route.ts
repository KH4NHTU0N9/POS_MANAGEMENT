import {
  CashEntryStatus,
  CashEntryType,
  OrderStatus,
  PaysheetStatus,
  PayStatus,
  SalaryType,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { withSerializableRetry } from "@/lib/db-retry";
import { getVnDateKey, toNumber } from "@/lib/format";
import {
  calculateCommissionForOrder,
  calculateEmployeePayslip,
} from "@/lib/hr/payroll";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const GeneratePaysheetSchema = z.object({
  branchId: z.string().uuid().optional(),
  periodMonth: z.number().int().min(1).max(12),
  periodYear: z.number().int().min(2020).max(2100),
  name: z.string().trim().min(2).max(120).optional(),
  note: z.string().trim().max(300).optional(),
});

const PatchPayrollSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update_salary_config"),
    userId: z.string().uuid(),
    baseSalary: z.number().int().min(0),
    salaryType: z.nativeEnum(SalaryType),
    attendanceCode: z.string().trim().max(40).nullable().optional(),
    department: z.string().trim().max(80).nullable().optional(),
    jobTitle: z.string().trim().max(80).nullable().optional(),
  }),
  z.object({
    action: z.literal("update_payslip"),
    payslipId: z.string().uuid(),
    bonus: z.number().int().min(0).optional(),
    advanceDeduction: z.number().int().min(0).optional(),
    otherDeductions: z.number().int().min(0).optional(),
    note: z.string().trim().max(250).nullable().optional(),
  }),
  z.object({
    action: z.literal("finalize"),
    paysheetId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("pay"),
    paysheetId: z.string().uuid(),
    paymentMethod: z.enum(["CASH", "TRANSFER"]).default("TRANSFER"),
  }),
]);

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

    const [paysheets, staff] = await Promise.all([
      prisma.paysheet.findMany({
        where: { branchId: branchScope.branchId },
        include: {
          slips: {
            include: {
              user: {
                select: {
                  id: true,
                  name: true,
                  phone: true,
                  department: true,
                  jobTitle: true,
                  salaryType: true,
                },
              },
            },
            orderBy: { user: { name: "asc" } },
          },
        },
        orderBy: [{ periodYear: "desc" }, { periodMonth: "desc" }, { createdAt: "desc" }],
        take: 24,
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
          baseSalary: true,
          salaryType: true,
          attendanceCode: true,
          department: true,
          jobTitle: true,
          role: { select: { name: true } },
        },
        orderBy: { name: "asc" },
      }),
    ]);

    return Response.json({
      paysheets: paysheets.map((p) => ({
        id: p.id,
        branchId: p.branchId,
        code: p.code,
        name: p.name,
        periodMonth: p.periodMonth,
        periodYear: p.periodYear,
        status: p.status,
        totalAmount: Math.round(toNumber(p.totalAmount, 0)),
        paidAmount: Math.round(toNumber(p.paidAmount, 0)),
        finalizedAt: p.finalizedAt ? p.finalizedAt.toISOString() : null,
        paidAt: p.paidAt ? p.paidAt.toISOString() : null,
        note: p.note,
        slips: p.slips.map((s) => ({
          id: s.id,
          userId: s.userId,
          userName: s.user.name || s.user.phone,
          userPhone: s.user.phone,
          department: s.user.department,
          jobTitle: s.user.jobTitle,
          salaryType: s.user.salaryType,
          baseSalary: s.baseSalary,
          workUnits: toNumber(s.workUnits, 0),
          workedHours: toNumber(s.workedHours, 0),
          basePay: s.basePay,
          overtimeMinutes: s.overtimeMinutes,
          overtimePay: s.overtimePay,
          commissionPay: s.commissionPay,
          bonus: s.bonus,
          latePenalty: s.latePenalty,
          earlyLeavePenalty: s.earlyLeavePenalty,
          advanceDeduction: s.advanceDeduction,
          otherDeductions: s.otherDeductions,
          netPay: s.netPay,
          note: s.note,
        })),
      })),
      staff: staff.map((u) => ({
        id: u.id,
        name: u.name || u.phone,
        phone: u.phone,
        role: u.role.name,
        baseSalary: u.baseSalary,
        salaryType: u.salaryType,
        attendanceCode: u.attendanceCode,
        department: u.department,
        jobTitle: u.jobTitle,
      })),
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.hr.payroll.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("staff.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, GeneratePaysheetSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const branchScope = await resolveScopedBranchId(guard.auth, body.branchId ?? null, request);
  if (!branchScope.ok) return branchScope.response;

  const periodStart = new Date(Date.UTC(body.periodYear, body.periodMonth - 1, 1));
  const periodEnd = new Date(Date.UTC(body.periodYear, body.periodMonth, 0, 23, 59, 59));
  const code = `BL-${body.periodYear}${String(body.periodMonth).padStart(2, "0")}-${Date.now().toString(36).slice(-4).toUpperCase()}`;
  const sheetName =
    body.name?.trim() || `Bảng lương tháng ${String(body.periodMonth).padStart(2, "0")}/${body.periodYear}`;

  try {
    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const [employees, attendanceLogs, commissionRules, paidOrders] = await Promise.all([
          tx.user.findMany({
            where: {
              isActive: true,
              OR: [{ branchId: branchScope.branchId }, { branchId: null }],
            },
            include: { role: { select: { name: true } } },
          }),
          tx.attendanceLog.findMany({
            where: {
              branchId: branchScope.branchId,
              workDate: { gte: periodStart, lte: periodEnd },
            },
          }),
          tx.commissionRule.findMany({
            where: {
              isActive: true,
              OR: [{ branchId: branchScope.branchId }, { branchId: null }],
            },
          }),
          tx.order.findMany({
            where: {
              branchId: branchScope.branchId,
              status: { not: OrderStatus.CANCELLED },
              paymentStatus: PayStatus.PAID,
              createdAt: { gte: periodStart, lte: periodEnd },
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
          }),
        ]);

        const logsByUser = new Map<string, typeof attendanceLogs>();
        for (const l of attendanceLogs) {
          const list = logsByUser.get(l.userId) ?? [];
          list.push(l);
          logsByUser.set(l.userId, list);
        }

        const rulesInput = commissionRules.map((r) => ({
          id: r.id,
          scope: r.scope,
          roleName: r.roleName,
          productId: r.productId,
          categoryId: r.categoryId,
          ratePercent: toNumber(r.ratePercent, 0),
          fixedAmount: r.fixedAmount,
          minOrderAmount: r.minOrderAmount,
        }));

        const slipsData = employees.map((emp) => {
          const empLogs = logsByUser.get(emp.id) ?? [];
          let workUnits = 0;
          let workedMinutes = 0;
          let overtimeMinutes = 0;
          let overtimePay = 0;
          let latePenalty = 0;

          for (const log of empLogs) {
            workUnits += toNumber(log.workUnits, 0);
            overtimeMinutes += log.overtimeMinutes;
            overtimePay += log.overtimePay;
            latePenalty += log.penaltyAmount;
            if (log.checkInAt && log.checkOutAt) {
              workedMinutes += Math.max(
                0,
                Math.round((log.checkOutAt.getTime() - log.checkInAt.getTime()) / 60_000),
              );
            } else if (toNumber(log.workUnits, 0) > 0) {
              workedMinutes += Math.round(toNumber(log.workUnits, 0) * 480);
            }
          }

          const workedHours = Number((workedMinutes / 60).toFixed(2));
          let commissionPay = 0;
          for (const order of paidOrders) {
            const actor = order.sellerUserId ?? order.userId;
            commissionPay += calculateCommissionForOrder({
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
              rules: rulesInput,
            });
          }

          const calc = calculateEmployeePayslip({
            salaryType: emp.salaryType,
            baseSalary: emp.baseSalary,
            workUnits,
            workedHours,
            overtimePay,
            commissionPay,
            latePenalty,
            earlyLeavePenalty: 0,
          });

          return {
            userId: emp.id,
            baseSalary: emp.baseSalary,
            workUnits,
            workedHours,
            basePay: calc.basePay,
            overtimeMinutes,
            overtimePay,
            commissionPay,
            bonus: 0,
            latePenalty,
            earlyLeavePenalty: 0,
            advanceDeduction: 0,
            otherDeductions: 0,
            netPay: calc.netPay,
          };
        });

        const totalAmount = slipsData.reduce((s, x) => s + x.netPay, 0);

        const paysheet = await tx.paysheet.create({
          data: {
            branchId: branchScope.branchId,
            code,
            name: sheetName,
            periodMonth: body.periodMonth,
            periodYear: body.periodYear,
            periodStart,
            periodEnd,
            status: PaysheetStatus.DRAFT,
            totalAmount,
            createdByUserId: guard.auth.userId,
            note: body.note ?? null,
            slips: { create: slipsData },
          },
        });

        return paysheet;
      }),
    );

    return Response.json({ paysheet: result }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.hr.payroll.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("staff.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  const parsed = await parseJsonBody(request, PatchPayrollSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;
  const ipAddress = getClientIp(request);

  try {
    if (body.action === "update_salary_config") {
      const updated = await prisma.user.update({
        where: { id: body.userId },
        data: {
          baseSalary: body.baseSalary,
          salaryType: body.salaryType,
          ...(body.attendanceCode !== undefined ? { attendanceCode: body.attendanceCode || null } : {}),
          ...(body.department !== undefined ? { department: body.department || null } : {}),
          ...(body.jobTitle !== undefined ? { jobTitle: body.jobTitle || null } : {}),
        },
        select: { id: true, baseSalary: true, salaryType: true, attendanceCode: true },
      });
      return Response.json({ user: updated });
    }

    if (body.action === "update_payslip") {
      const result = await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const slip = await tx.payslip.findUnique({
            where: { id: body.payslipId },
            include: { paysheet: true, user: { select: { salaryType: true } } },
          });
          if (!slip) throw new ApiHttpError(404, "Không tìm thấy phiếu lương");
          if (slip.paysheet.status === PaysheetStatus.PAID) {
            throw new ApiHttpError(409, "Bảng lương đã chi trả, không thể sửa");
          }

          const bonus = body.bonus ?? slip.bonus;
          const advanceDeduction = body.advanceDeduction ?? slip.advanceDeduction;
          const otherDeductions = body.otherDeductions ?? slip.otherDeductions;
          const netPay = Math.max(
            0,
            slip.basePay +
              slip.overtimePay +
              slip.commissionPay +
              bonus -
              slip.latePenalty -
              slip.earlyLeavePenalty -
              advanceDeduction -
              otherDeductions,
          );

          const updatedSlip = await tx.payslip.update({
            where: { id: slip.id },
            data: {
              bonus,
              advanceDeduction,
              otherDeductions,
              netPay,
              ...(body.note !== undefined ? { note: body.note } : {}),
            },
          });

          const allSlips = await tx.payslip.findMany({
            where: { paysheetId: slip.paysheetId },
            select: { netPay: true },
          });
          const nextTotal = allSlips.reduce((s, r) => s + r.netPay, 0);
          await tx.paysheet.update({
            where: { id: slip.paysheetId },
            data: { totalAmount: nextTotal },
          });

          return updatedSlip;
        }),
      );
      return Response.json({ slip: result });
    }

    if (body.action === "finalize") {
      const sheet = await prisma.paysheet.findUnique({ where: { id: body.paysheetId } });
      if (!sheet) throw new ApiHttpError(404, "Không tìm thấy bảng lương");
      if (guard.auth.branchId && sheet.branchId !== guard.auth.branchId) {
        throw new ApiHttpError(403, "Không có quyền thao tác chi nhánh khác");
      }
      const updated = await prisma.paysheet.update({
        where: { id: sheet.id },
        data: { status: PaysheetStatus.FINALIZED, finalizedAt: new Date() },
      });
      return Response.json({ paysheet: updated });
    }

    // PAY -> creates CashEntry EXPENSE + AccountingEntry (334 -> 1111/1121)
    const payGuard = await requirePermission("cashflow.write", { channel: "ADMIN" });
    if (!payGuard.ok) return payGuard.response;

    const paidResult = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const sheet = await tx.paysheet.findUnique({ where: { id: body.paysheetId } });
        if (!sheet) throw new ApiHttpError(404, "Không tìm thấy bảng lương");
        if (guard.auth.branchId && sheet.branchId !== guard.auth.branchId) {
          throw new ApiHttpError(403, "Không có quyền chi lương chi nhánh khác");
        }
        if (sheet.status === PaysheetStatus.PAID) {
          throw new ApiHttpError(409, "Bảng lương này đã được chi trả trước đó");
        }
        const total = Math.max(0, Math.round(toNumber(sheet.totalAmount, 0)));
        const cashCode = `PC-${sheet.code}`.slice(0, 40);

        let cashEntryId: string | null = null;
        if (total > 0) {
          const ce = await tx.cashEntry.create({
            data: {
              branchId: sheet.branchId,
              code: cashCode,
              type: CashEntryType.EXPENSE,
              category: "Chi lương nhân viên",
              partner: sheet.name,
              amount: total,
              createdDate: getVnDateKey(),
              note: `Chi trả ${sheet.name}`,
              status: CashEntryStatus.ACTIVE,
              userId: guard.auth.userId,
            },
          });
          cashEntryId = ce.id;

          await tx.accountingEntry.create({
            data: {
              branchId: sheet.branchId,
              doc: cashCode,
              debit: "334",
              credit: body.paymentMethod === "CASH" ? "1111" : "1121",
              amount: total,
              note: `Thanh toán lương ${sheet.name}`,
            },
          });
        }

        const updated = await tx.paysheet.update({
          where: { id: sheet.id },
          data: {
            status: PaysheetStatus.PAID,
            paidAmount: total,
            paidAt: new Date(),
            finalizedAt: sheet.finalizedAt ?? new Date(),
            cashEntryId,
          },
        });

        await tx.auditLog.create({
          data: {
            branchId: sheet.branchId,
            userId: guard.auth.userId,
            action: "hr.payroll_pay",
            entity: "Paysheet",
            entityId: sheet.id,
            newValue: toAuditJson({ code: sheet.code, total, cashCode }),
            ipAddress,
          },
        });

        return updated;
      }),
    );

    return Response.json({ paysheet: paidResult });
  } catch (error) {
    return handleAdminApiError(error, "admin.hr.payroll.PATCH");
  }
}
