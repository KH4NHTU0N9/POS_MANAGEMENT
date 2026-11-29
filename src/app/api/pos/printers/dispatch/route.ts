import { ItemStatus, PrinterMode, PrinterStation } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import {
  getPrintAdapter,
  splitKitchenTicketByStation,
  type PaperWidth,
  type PrintDispatchResult,
  type PrintDocumentInput,
  type PrinterTargetConfig,
  type PrintStation,
  type PrintTicketLine,
} from "@/lib/print/escpos";
import { ORDER_FULL_INCLUDE } from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const DispatchItemSchema = z.object({
  name: z.string().trim().min(1).max(200),
  quantity: z.number().finite().positive(),
  price: z.number().finite().min(0),
  note: z.string().max(300).nullable().optional(),
  course: z.number().int().min(1).max(20).optional(),
  holdState: z.enum(["NONE", "HELD", "FIRED"]).optional(),
  seatLabel: z.string().max(50).nullable().optional(),
  station: z.string().max(30).nullable().optional(),
});

const DispatchPrintSchema = z.object({
  orderId: z.string().uuid(),
  branchId: z.string().uuid().optional(),
  mode: z.enum(["BILL", "KITCHEN_DOCKET", "KITCHEN_VOID", "TABLE_TRANSFER"]),
  printType: z.enum(["PRE_BILL", "RECEIPT", "REPRINT", "KITCHEN_VOID"]).optional(),
  stationFilter: z.enum(["ALL", "HOT", "COLD", "BAR", "CASHIER"]).default("ALL"),
  printerId: z.string().uuid().optional(),
  tableName: z.string().max(120).optional(),
  fromTableName: z.string().max(120).optional(),
  toTableName: z.string().max(120).optional(),
  voidReasonLabel: z.string().max(300).optional(),
  printSeq: z.number().int().min(1).nullable().optional(),
  items: z.array(DispatchItemSchema).max(200).optional(),
  subtotal: z.number().finite().min(0).optional(),
  discount: z.number().finite().min(0).optional(),
  serviceCharge: z.number().finite().min(0).optional(),
  surcharge: z.number().finite().min(0).optional(),
  tax: z.number().finite().min(0).optional(),
  taxInclusive: z.boolean().optional(),
  paidAmount: z.number().finite().min(0).optional(),
  changeAmount: z.number().finite().min(0).optional(),
  sandbox: z.boolean().optional(),
});

function toTargetConfig(
  row: {
    id: string;
    name: string;
    station: PrinterStation;
    mode: PrinterMode;
    bridgeUrl: string | null;
    ipAddress: string | null;
    port: number;
    paperWidth: number;
    copies: number;
  } | null,
  fallbackStation: PrintStation,
): PrinterTargetConfig {
  if (!row) {
    return {
      name: `Máy in ${fallbackStation} (Sandbox)`,
      station: fallbackStation,
      mode: "ESCPOS_BRIDGE",
      bridgeUrl: "sandbox://thermal-relay",
      paperWidth: 80,
      copies: 1,
    };
  }
  return {
    id: row.id,
    name: row.name,
    station: row.station,
    mode: row.mode,
    bridgeUrl: row.bridgeUrl,
    ipAddress: row.ipAddress,
    port: row.port,
    paperWidth: (row.paperWidth === 58 ? 58 : 80) as PaperWidth,
    copies: row.copies,
  };
}

export async function POST(request: Request) {
  try {
    const guard = await requirePermission("order.read");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const parsed = await parseJsonBody(request, DispatchPrintSchema);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;

    const order = await prisma.order.findUnique({
      where: { id: body.orderId },
      include: {
        ...ORDER_FULL_INCLUDE,
        branch: { select: { id: true, name: true } },
      },
    });
    if (!order) {
      return Response.json({ error: "Order not found", code: "NOT_FOUND" }, { status: 404 });
    }

    if (
      !isBranchScopeAllowed({
        role: auth.role,
        userBranchId: auth.branchId,
        requestedBranchId: order.branchId,
      })
    ) {
      return Response.json({ error: "Forbidden", code: "FORBIDDEN" }, { status: 403 });
    }

    const activePrinters = await prisma.printerConfig.findMany({
      where: { branchId: order.branchId, isActive: true },
      orderBy: [{ station: "asc" }, { name: "asc" }],
    });

    const printerByStation = new Map<PrinterStation, (typeof activePrinters)[number]>();
    for (const p of activePrinters) {
      if (!printerByStation.has(p.station)) {
        printerByStation.set(p.station, p);
      }
    }

    const explicitPrinter = body.printerId
      ? activePrinters.find((p) => p.id === body.printerId) ?? null
      : null;

    const lines: PrintTicketLine[] =
      body.items && body.items.length > 0
        ? body.items.map((item) => ({
            name: item.name,
            quantity: item.quantity,
            price: item.price,
            note: item.note ?? null,
            course: item.course,
            holdState: item.holdState,
            seatLabel: item.seatLabel ?? null,
            station: item.station ?? "HOT",
          }))
        : (order.items ?? [])
            .filter((item) => item.status !== ItemStatus.CANCELLED)
            .map((item) => ({
              name:
                (item.variant?.product?.name ?? "Món") +
                (item.variant?.name ? ` (${item.variant.name})` : ""),
              quantity: toNumber(item.quantity, 0),
              price: toNumber(item.unitPrice, 0),
              note:
                [
                  item.itemModifiers?.length
                    ? item.itemModifiers.map((m) => m.nameSnapshot).join(", ")
                    : "",
                  item.note ?? "",
                ]
                  .filter(Boolean)
                  .join(" | ") || null,
              course: item.course,
              holdState: item.holdState,
              seatLabel: item.seatLabel,
              station: item.variant?.product?.kitchenStation ?? "HOT",
            }));

    const pricingSnap =
      order.pricing && typeof order.pricing === "object" && !Array.isArray(order.pricing)
        ? (order.pricing as Record<string, unknown>)
        : {};

    const baseDoc: PrintDocumentInput = {
      orderId: order.id,
      mode: body.mode,
      printType: body.printType,
      branchName: order.branch?.name ?? "POSmangement",
      tableName: body.tableName ?? order.table?.name ?? "Tại quầy",
      customerName: order.customer?.name ?? undefined,
      printSeq: body.printSeq ?? null,
      createdAt: order.createdAt.toISOString(),
      fromTableName: body.fromTableName,
      toTableName: body.toTableName,
      voidReasonLabel: body.voidReasonLabel,
      items: lines,
      subtotal: body.subtotal ?? toNumber(pricingSnap.subtotal, toNumber(order.totalAmount, 0)),
      discount:
        body.discount ??
        toNumber(pricingSnap.orderDiscountAmount, 0) + toNumber(pricingSnap.lineDiscountTotal, 0),
      serviceCharge: body.serviceCharge ?? toNumber(pricingSnap.serviceChargeAmount, 0),
      surcharge: body.surcharge ?? toNumber(pricingSnap.surcharge, 0),
      tax: body.tax ?? toNumber(pricingSnap.taxTotal, 0),
      taxInclusive: body.taxInclusive ?? Boolean(pricingSnap.taxInclusive),
      totalAmount: toNumber(order.totalAmount, 0),
      paidAmount: body.paidAmount,
      changeAmount: body.changeAmount,
      paymentStatus: order.paymentStatus,
    };

    const results: PrintDispatchResult[] = [];

    if (body.mode === "KITCHEN_DOCKET") {
      const stationGroups = splitKitchenTicketByStation(baseDoc).filter((g) =>
        body.stationFilter === "ALL" ? true : g.station === body.stationFilter,
      );
      for (const group of stationGroups) {
        const target = toTargetConfig(
          explicitPrinter ?? printerByStation.get(group.station) ?? null,
          group.station,
        );
        const adapter = getPrintAdapter(target.mode === "BROWSER" && body.sandbox ? "ESCPOS_BRIDGE" : target.mode);
        results.push(await adapter.dispatch(group.doc, target, { sandbox: body.sandbox }));
      }
    } else if (body.mode === "KITCHEN_VOID") {
      const stationGroups = splitKitchenTicketByStation(baseDoc);
      const targets =
        stationGroups.length > 0
          ? stationGroups
          : [{ station: "HOT" as const, doc: { ...baseDoc, station: "HOT" as const } }];
      for (const group of targets) {
        const target = toTargetConfig(
          explicitPrinter ?? printerByStation.get(group.station) ?? null,
          group.station,
        );
        const adapter = getPrintAdapter(target.mode === "BROWSER" && body.sandbox ? "ESCPOS_BRIDGE" : target.mode);
        results.push(await adapter.dispatch(group.doc, target, { sandbox: body.sandbox }));
      }
    } else {
      const targetStation: PrintStation =
        body.mode === "BILL" ? "CASHIER" : "HOT";
      const target = toTargetConfig(
        explicitPrinter ?? printerByStation.get(targetStation) ?? null,
        targetStation,
      );
      const adapter = getPrintAdapter(target.mode === "BROWSER" && body.sandbox ? "ESCPOS_BRIDGE" : target.mode);
      results.push(
        await adapter.dispatch({ ...baseDoc, station: targetStation }, target, {
          sandbox: body.sandbox,
        }),
      );
    }

    const hasBridgeFailure = results.some((r) => !r.ok);

    await prisma.auditLog.create({
      data: {
        branchId: order.branchId,
        userId: auth.userId,
        action: "print.bridge_dispatch",
        entity: "Order",
        entityId: order.id,
        newValue: {
          mode: body.mode,
          stationFilter: body.stationFilter,
          hasBridgeFailure,
          jobs: results.map((r) => ({
            jobId: r.jobId,
            station: r.station,
            driver: r.driver,
            ok: r.ok,
            simulated: r.simulated,
            byteLength: r.byteLength,
          })),
        },
        ipAddress: getClientIp(request),
      },
    });

    return Response.json({
      ok: !hasBridgeFailure,
      hasBridgeFailure,
      results,
    });
  } catch (error) {
    return mapPrismaError(error, "POST /api/pos/printers/dispatch");
  }
}
