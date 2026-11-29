import { PrinterMode, PrinterStation } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { parseJsonBody } from "@/lib/http";
import {
  getPrintAdapter,
  type PaperWidth,
  type PrintDocumentInput,
  type PrinterTargetConfig,
} from "@/lib/print/escpos";
import { handleAdminApiError, resolveScopedBranchId, toAuditJson } from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const TestPrinterBodySchema = z.object({
  printerId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(100).optional(),
  station: z.nativeEnum(PrinterStation).optional(),
  mode: z.nativeEnum(PrinterMode).optional(),
  bridgeUrl: z.string().trim().max(255).nullable().optional(),
  ipAddress: z.string().trim().max(64).nullable().optional(),
  port: z.number().int().min(1).max(65535).optional(),
  paperWidth: z.union([z.literal(58), z.literal(80)]).optional(),
  copies: z.number().int().min(1).max(10).optional(),
  sandbox: z.boolean().optional(),
});

export async function POST(request: Request) {
  try {
    const guard = await requirePermission("settings.write", { channel: "ADMIN" });
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const parsed = await parseJsonBody(request, TestPrinterBodySchema);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;

    let branchId: string;
    let targetConfig: PrinterTargetConfig;

    if (body.printerId) {
      const existing = await prisma.printerConfig.findUnique({
        where: { id: body.printerId },
      });
      if (!existing) {
        return Response.json({ error: "Không tìm thấy máy in", code: "NOT_FOUND" }, { status: 404 });
      }
      if (
        !isBranchScopeAllowed({
          role: auth.role,
          userBranchId: auth.branchId,
          requestedBranchId: existing.branchId,
        })
      ) {
        return Response.json({ error: "Forbidden", code: "FORBIDDEN" }, { status: 403 });
      }
      branchId = existing.branchId;
      targetConfig = {
        id: existing.id,
        name: body.name ?? existing.name,
        station: body.station ?? existing.station,
        mode: body.mode ?? existing.mode,
        bridgeUrl: body.bridgeUrl !== undefined ? body.bridgeUrl : existing.bridgeUrl,
        ipAddress: body.ipAddress !== undefined ? body.ipAddress : existing.ipAddress,
        port: body.port ?? existing.port,
        paperWidth: (body.paperWidth ?? (existing.paperWidth === 58 ? 58 : 80)) as PaperWidth,
        copies: body.copies ?? existing.copies,
      };
    } else {
      const scoped = await resolveScopedBranchId(auth, body.branchId, request);
      if (!scoped.ok) return scoped.response;
      branchId = scoped.branchId;
      const station = body.station ?? PrinterStation.HOT;
      targetConfig = {
        name: body.name ?? `Máy in thử ${station}`,
        station,
        mode: body.mode ?? PrinterMode.ESCPOS_BRIDGE,
        bridgeUrl: body.bridgeUrl ?? "sandbox://thermal-relay",
        ipAddress: body.ipAddress ?? null,
        port: body.port ?? 9100,
        paperWidth: (body.paperWidth ?? 80) as PaperWidth,
        copies: body.copies ?? 1,
      };
    }

    const branch = await prisma.branch.findUnique({
      where: { id: branchId },
      select: { name: true },
    });

    const sampleDoc: PrintDocumentInput = {
      orderId: "TESTPRINT-0001",
      mode: targetConfig.station === "CASHIER" ? "BILL" : "KITCHEN_DOCKET",
      printType: targetConfig.station === "CASHIER" ? "RECEIPT" : undefined,
      station: targetConfig.station,
      branchName: branch?.name ?? "POSmangement",
      tableName: `IN THỬ — ${targetConfig.station}`,
      cashierName: "Kiểm tra kết nối",
      createdAt: new Date().toISOString(),
      items: [
        {
          name:
            targetConfig.station === "BAR"
              ? "Trà Đào Cam Sả (Size L)"
              : targetConfig.station === "COLD"
                ? "Gỏi Cuốn Tôm Thịt"
                : "Phở Bò Đặc Biệt",
          quantity: 1,
          price: 65000,
          note: `Khổ ${targetConfig.paperWidth ?? 80}mm · ${targetConfig.name}`,
          station: targetConfig.station,
        },
      ],
      subtotal: 65000,
      totalAmount: 65000,
      paymentStatus: "PAID",
    };

    const adapter = getPrintAdapter(targetConfig.mode);
    const result = await adapter.dispatch(sampleDoc, targetConfig, {
      sandbox: body.sandbox,
    });

    await prisma.auditLog.create({
      data: {
        branchId,
        userId: auth.userId,
        action: "printer.test",
        entity: "PrinterConfig",
        entityId: targetConfig.id ?? null,
        newValue: toAuditJson({
          station: targetConfig.station,
          mode: targetConfig.mode,
          simulated: result.simulated,
          ok: result.ok,
          driver: result.driver,
          jobId: result.jobId,
          byteLength: result.byteLength,
          error: result.error ?? null,
        }),
        ipAddress: getClientIp(request),
      },
    });

    return Response.json({ result }, { status: result.ok ? 200 : 502 });
  } catch (error) {
    return handleAdminApiError(error, "POST /api/admin/printers/test");
  }
}
