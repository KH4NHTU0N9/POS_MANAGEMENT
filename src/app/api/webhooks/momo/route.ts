import {
  OrderStatus,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  PayStatus,
  Prisma,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { withSerializableRetry } from "@/lib/db-retry";
import { getClientIp } from "@/lib/auth/rate-limit";
import { toNumber } from "@/lib/format";
import {
  readRawBodyWithLimit,
  verifyMomoSignature,
  WEBHOOK_MAX_BODY_BYTES,
} from "@/lib/payments/signature";
import { emitBranchEvent, emitOrderEvent, emitTableEvent } from "@/lib/realtime";
import {
  emitOrderRealtime,
  extractPricingRecord,
  freeTableIfSafe,
  ORDER_FULL_INCLUDE,
  recordPaidOrderLedger,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const UuidSchema = z.string().uuid();

const SAFE_HEADER_ALLOWLIST = [
  "content-type",
  "content-length",
  "user-agent",
  "x-request-id",
  "x-forwarded-for",
  "x-momo-signature",
] as const;

class DuplicatePaymentEventError extends Error {
  constructor() {
    super("Duplicate provider payment event");
  }
}

function isPrismaUniqueViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === "P2002";
  }
  if (error && typeof error === "object" && "code" in error) {
    return (error as { code?: unknown }).code === "P2002";
  }
  return false;
}

function pickSafeHeaders(headers: Headers): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const name of SAFE_HEADER_ALLOWLIST) {
    const val = headers.get(name);
    if (val !== null) safe[name] = val;
  }
  return safe;
}

function parseMomoSuccess(payload: Record<string, unknown>): boolean | null {
  if (typeof payload.success === "boolean") return payload.success;
  if (typeof payload.resultCode === "number" && Number.isFinite(payload.resultCode)) {
    return payload.resultCode === 0;
  }
  if (typeof payload.resultCode === "string" && /^\d+$/.test(payload.resultCode.trim())) {
    return Number(payload.resultCode.trim()) === 0;
  }
  return null;
}

function parseStrictPositiveAmount(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function extractMomoEventRef(payload: Record<string, unknown>): string | null {
  const candidates = [payload["transId"], payload["requestId"], payload["providerEventRef"]];
  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate !== 0) {
      return String(candidate);
    }
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed.length > 0 && trimmed !== "0") {
        return trimmed.slice(0, 128);
      }
    }
  }
  return null;
}

export async function POST(request: Request) {
  const secret = process.env["MOMO_WEBHOOK_SECRET"]?.trim();
  if (!secret) {
    console.error("[webhook:momo] MOMO_WEBHOOK_SECRET is not configured");
    return Response.json({ ok: false, error: "Webhook secret is not configured" }, { status: 500 });
  }

  // Enforce strict 64 KB raw body cap BEFORE buffering/JSON.parse
  const bodyResult = await readRawBodyWithLimit(request, WEBHOOK_MAX_BODY_BYTES);
  if (!bodyResult.ok) {
    return Response.json({ ok: false, error: bodyResult.error }, { status: bodyResult.status });
  }
  const { rawBody } = bodyResult;

  const headerSignature = request.headers.get("x-momo-signature")?.trim() || undefined;

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON payload" }, { status: 400 });
  }

  if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
    return Response.json({ ok: false, error: "Invalid payload" }, { status: 400 });
  }
  const payload = parsedJson as Record<string, unknown>;

  // Verify canonical MoMo HMAC-SHA256 signature BEFORE any DB write
  if (!verifyMomoSignature(payload, secret, headerSignature)) {
    return Response.json({ ok: false, error: "Invalid signature" }, { status: 400 });
  }

  const paymentId = typeof payload.paymentId === "string" ? payload.paymentId.trim() : "";
  if (!UuidSchema.safeParse(paymentId).success) {
    return Response.json({ ok: false, error: "Invalid or missing paymentId" }, { status: 400 });
  }

  const isSuccess = parseMomoSuccess(payload);
  if (isSuccess === null) {
    return Response.json(
      { ok: false, error: "Missing boolean success or numeric resultCode" },
      { status: 400 },
    );
  }

  // Mandatory exact amount validation
  const payloadAmount = parseStrictPositiveAmount(payload.amount);
  if (payloadAmount === null) {
    return Response.json({ ok: false, error: "Missing or invalid amount" }, { status: 400 });
  }

  const providerRef =
    typeof payload.providerRef === "string"
      ? payload.providerRef.trim() || undefined
      : typeof payload.transId === "string" || typeof payload.transId === "number"
        ? String(payload.transId).trim() || undefined
        : undefined;

  const providerEventRef = extractMomoEventRef(payload);
  const safeHeaders = pickSafeHeaders(request.headers);
  const clientIp = getClientIp(request);

  try {
    const txResult = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw(
          Prisma.sql`SELECT "id" FROM "Payment" WHERE "id" = ${paymentId} FOR UPDATE`,
        );

        const existing = await tx.payment.findUnique({
          where: { id: paymentId },
          select: {
            id: true,
            orderId: true,
            provider: true,
            status: true,
            amount: true,
          },
        });

        if (!existing) {
          return { kind: "error" as const, status: 404, error: "Payment not found" };
        }

        if (existing.provider !== PaymentProvider.MOMO) {
          return { kind: "error" as const, status: 400, error: "Payment provider mismatch" };
        }

        const expectedAmount = Math.round(toNumber(existing.amount, 0));
        if (
          Math.round(payloadAmount) !== expectedAmount ||
          Math.abs(payloadAmount - expectedAmount) >= 0.01
        ) {
          return { kind: "error" as const, status: 400, error: "Payment amount mismatch" };
        }

        await tx.$queryRaw(
          Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${existing.orderId} FOR UPDATE`,
        );

        const order = await tx.order.findUnique({
          where: { id: existing.orderId },
          include: {
            customer: { select: { name: true } },
            table: { select: { id: true, qrVersion: true } },
          },
        });

        if (!order) {
          return { kind: "error" as const, status: 404, error: "Order not found" };
        }

        // Deduplicate by (provider, providerEventRef) via unique index
        try {
          await tx.paymentEvent.create({
            data: {
              paymentId: existing.id,
              provider: PaymentProvider.MOMO,
              providerEventRef,
              signatureOk: true,
              rawBody,
              headers: safeHeaders,
            },
          });
        } catch (err) {
          if (isPrismaUniqueViolation(err)) {
            throw new DuplicatePaymentEventError();
          }
          throw err;
        }

        // Idempotent guard: already SUCCEEDED -> 200 alreadyProcessed
        if (existing.status === PaymentStatus.SUCCEEDED) {
          return { kind: "alreadyProcessed" as const };
        }

        // Terminal-state guard: NEVER resurrect REFUNDED or FAILED payments
        if (
          existing.status === PaymentStatus.REFUNDED ||
          existing.status === PaymentStatus.FAILED
        ) {
          await tx.auditLog.create({
            data: {
              branchId: order.branchId,
              action: "webhook.rejected_terminal_state",
              entity: "Payment",
              entityId: existing.id,
              oldValue: {
                paymentStatus: existing.status,
                orderPaymentStatus: order.paymentStatus,
              },
              newValue: {
                provider: PaymentProvider.MOMO,
                attemptedSuccess: isSuccess,
                amount: expectedAmount,
                providerRef: providerRef ?? null,
                providerEventRef,
              },
              ipAddress: clientIp,
            },
          });
          return {
            kind: "error" as const,
            status: 409,
            error: `Payment is already in terminal state (${existing.status})`,
          };
        }

        if (order.status === OrderStatus.CANCELLED) {
          await tx.auditLog.create({
            data: {
              branchId: order.branchId,
              action: "webhook.rejected_cancelled_order",
              entity: "Order",
              entityId: order.id,
              oldValue: { orderStatus: order.status, paymentStatus: existing.status },
              newValue: {
                paymentId: existing.id,
                provider: PaymentProvider.MOMO,
                amount: expectedAmount,
                providerEventRef,
              },
              ipAddress: clientIp,
            },
          });
          return { kind: "error" as const, status: 409, error: "Order is cancelled" };
        }

        // Overpayment guard: NEVER overwrite order.paymentMethod if already PAID
        if (order.paymentStatus === PayStatus.PAID) {
          await tx.auditLog.create({
            data: {
              branchId: order.branchId,
              action: "OVERPAYMENT_REVIEW",
              entity: "Order",
              entityId: order.id,
              oldValue: {
                orderPaymentStatus: order.paymentStatus,
                orderPaymentMethod: order.paymentMethod,
                paymentStatus: existing.status,
              },
              newValue: {
                paymentId: existing.id,
                provider: PaymentProvider.MOMO,
                attemptedSuccess: isSuccess,
                amount: expectedAmount,
                providerRef: providerRef ?? null,
                providerEventRef,
              },
              ipAddress: clientIp,
            },
          });
          return {
            kind: "error" as const,
            status: 409,
            error: "Order is already paid; flagged for overpayment review",
          };
        }

        const updatedPayment = await tx.payment.update({
          where: { id: existing.id },
          data: {
            status: isSuccess ? PaymentStatus.SUCCEEDED : PaymentStatus.FAILED,
            ...(providerRef ? { providerRef } : {}),
          },
        });

        if (isSuccess) {
          const succeededAgg = await tx.payment.aggregate({
            where: {
              orderId: order.id,
              status: PaymentStatus.SUCCEEDED,
            },
            _sum: { amount: true },
          });

          const totalSucceeded = Math.round(toNumber(succeededAgg._sum.amount, 0));
          const orderTotal = Math.round(toNumber(order.totalAmount, 0));

          if (totalSucceeded >= orderTotal) {
            const autoCloseSetting = await tx.branchSetting.findFirst({
              where: {
                branchId: order.branchId,
                key: { in: ["pos.auto_close_on_qr_paid", "auto_close_on_qr_paid"] },
              },
              select: { enabled: true, value: true },
            });
            const autoClose =
              Boolean(autoCloseSetting?.enabled) &&
              autoCloseSetting?.value.trim().toLowerCase() === "true";

            const nextOrderStatus = autoClose ? OrderStatus.COMPLETED : order.status;
            const isCompleting = nextOrderStatus === OrderStatus.COMPLETED;

            await tx.order.update({
              where: { id: order.id },
              data: {
                status: nextOrderStatus,
                paymentStatus: PayStatus.PAID,
                paymentMethod: PaymentMethod.MOMO,
                debtAmount: 0,
                version: { increment: 1 },
              },
            });

            const pricingRecord = extractPricingRecord(order.pricing);
            const taxTotal = toNumber(pricingRecord.taxTotal ?? pricingRecord.totalTax, 0);

            await recordPaidOrderLedger(tx, {
              orderId: order.id,
              branchId: order.branchId,
              grandTotal: orderTotal,
              taxTotal,
              paymentMethod: PaymentMethod.MOMO,
              partnerName: order.customer?.name ?? "Khách lẻ",
            });

            if (isCompleting && order.tableId) {
              await tx.table.update({
                where: { id: order.tableId },
                data: { qrVersion: { increment: 1 } },
              });
              await freeTableIfSafe(tx, order.tableId, order.id);
            }

            await tx.auditLog.create({
              data: {
                branchId: order.branchId,
                action: "payment.webhook_succeeded",
                entity: "Payment",
                entityId: existing.id,
                oldValue: {
                  paymentStatus: existing.status,
                  orderPaymentStatus: order.paymentStatus,
                },
                newValue: {
                  provider: PaymentProvider.MOMO,
                  amount: expectedAmount,
                  totalSucceeded,
                  orderTotal,
                  orderPaymentStatus: PayStatus.PAID,
                  orderStatus: nextOrderStatus,
                  providerRef: providerRef ?? null,
                  providerEventRef,
                },
                ipAddress: clientIp,
              },
            });
          } else {
            await tx.order.update({
              where: { id: order.id },
              data: {
                paymentStatus: PayStatus.PARTIAL,
                debtAmount: Math.max(0, orderTotal - totalSucceeded),
                version: { increment: 1 },
              },
            });

            await tx.auditLog.create({
              data: {
                branchId: order.branchId,
                action: "payment.webhook_succeeded",
                entity: "Payment",
                entityId: existing.id,
                oldValue: {
                  paymentStatus: existing.status,
                  orderPaymentStatus: order.paymentStatus,
                },
                newValue: {
                  provider: PaymentProvider.MOMO,
                  partial: true,
                  amount: expectedAmount,
                  totalSucceeded,
                  orderTotal,
                  orderPaymentStatus: PayStatus.PARTIAL,
                  providerRef: providerRef ?? null,
                  providerEventRef,
                },
                ipAddress: clientIp,
              },
            });
          }
        } else {
          await tx.auditLog.create({
            data: {
              branchId: order.branchId,
              action: "payment.webhook_failed",
              entity: "Payment",
              entityId: existing.id,
              oldValue: { paymentStatus: existing.status },
              newValue: {
                provider: PaymentProvider.MOMO,
                amount: expectedAmount,
                providerRef: providerRef ?? null,
                providerEventRef,
              },
              ipAddress: clientIp,
            },
          });
        }

        const updatedOrder = await tx.order.findUniqueOrThrow({
          where: { id: order.id },
          include: ORDER_FULL_INCLUDE,
        });

        return {
          kind: "updated" as const,
          payment: updatedPayment,
          order: updatedOrder,
        };
      }),
    );

    if (txResult.kind === "error") {
      return Response.json({ ok: false, error: txResult.error }, { status: txResult.status });
    }

    if (txResult.kind === "alreadyProcessed") {
      return Response.json({ ok: true, alreadyProcessed: true });
    }

    const serializedPayment = {
      ...txResult.payment,
      amount: toNumber(txResult.payment.amount, 0),
    };
    const serializedOrder = serializeOrder(txResult.order);

    emitBranchEvent(serializedOrder.branchId, "payment:updated", serializedPayment);
    emitOrderEvent(serializedOrder.id, "payment:updated", serializedPayment);
    if (serializedOrder.tableId) {
      emitTableEvent(serializedOrder.tableId, "payment:updated", serializedPayment);
    }
    emitOrderRealtime("order:updated", serializedOrder);

    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof DuplicatePaymentEventError) {
      return Response.json({ ok: true, deduplicated: true });
    }
    // Do NOT swallow DB errors: return 500 so MoMo retries delivery
    console.error("[webhook:momo] Failed processing webhook:", error);
    return Response.json({ ok: false, error: "Internal server error" }, { status: 500 });
  }
}
