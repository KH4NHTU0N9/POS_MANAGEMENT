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
  verifyVnpaySignature,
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
  "x-vnpay-signature",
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

function parseVnpaySuccess(payload: Record<string, unknown>): boolean | null {
  if (typeof payload.success === "boolean") return payload.success;
  if (typeof payload.vnp_ResponseCode === "string" && payload.vnp_ResponseCode.trim().length > 0) {
    return payload.vnp_ResponseCode.trim() === "00";
  }
  return null;
}

function parseStrictPositiveInteger(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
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

type ParsedVnpayAmount =
  | { kind: "vnp_Amount"; minorUnits: number; majorVnd: number | null }
  | { kind: "amount"; majorVnd: number };

function parseVnpayPayloadAmount(payload: Record<string, unknown>): ParsedVnpayAmount | null {
  const hasVnpAmount = payload.vnp_Amount !== undefined && payload.vnp_Amount !== null;
  const hasAmount = payload.amount !== undefined && payload.amount !== null;

  if (!hasVnpAmount && !hasAmount) {
    return null;
  }

  if (hasVnpAmount) {
    const minorUnits = parseStrictPositiveInteger(payload.vnp_Amount);
    if (minorUnits === null) return null;

    if (hasAmount) {
      const majorVnd = parseStrictPositiveAmount(payload.amount);
      if (majorVnd === null) return null;
      return { kind: "vnp_Amount", minorUnits, majorVnd };
    }

    return { kind: "vnp_Amount", minorUnits, majorVnd: null };
  }

  const majorVnd = parseStrictPositiveAmount(payload.amount);
  if (majorVnd === null) return null;
  return { kind: "amount", majorVnd };
}

function doesVnpayAmountMatch(parsed: ParsedVnpayAmount, expectedVnd: number): boolean {
  if (parsed.kind === "vnp_Amount") {
    if (parsed.minorUnits !== expectedVnd * 100) {
      return false;
    }
    if (
      parsed.majorVnd !== null &&
      (Math.round(parsed.majorVnd) !== expectedVnd ||
        Math.abs(parsed.majorVnd - expectedVnd) >= 0.01)
    ) {
      return false;
    }
    return true;
  }

  return (
    Math.round(parsed.majorVnd) === expectedVnd && Math.abs(parsed.majorVnd - expectedVnd) < 0.01
  );
}

function extractVnpayEventRef(payload: Record<string, unknown>): string | null {
  const txNo = payload["vnp_TransactionNo"];
  if (typeof txNo === "number" && Number.isFinite(txNo) && txNo !== 0) {
    return String(txNo);
  }
  if (typeof txNo === "string") {
    const trimmed = txNo.trim();
    if (trimmed.length > 0 && trimmed !== "0") {
      return trimmed.slice(0, 128);
    }
  }

  const txnRef = payload["vnp_TxnRef"];
  if (typeof txnRef === "string" && txnRef.trim().length > 0) {
    return txnRef.trim().slice(0, 128);
  }

  const customRef = payload["providerEventRef"];
  if (typeof customRef === "string" && customRef.trim().length > 0) {
    return customRef.trim().slice(0, 128);
  }

  return null;
}

export async function POST(request: Request) {
  const secret = process.env["VNPAY_WEBHOOK_SECRET"]?.trim();
  if (!secret) {
    console.error("[webhook:vnpay] VNPAY_WEBHOOK_SECRET is not configured");
    return Response.json({ ok: false, error: "Webhook secret is not configured" }, { status: 500 });
  }

  // Enforce strict 64 KB raw body cap BEFORE buffering/JSON.parse
  const bodyResult = await readRawBodyWithLimit(request, WEBHOOK_MAX_BODY_BYTES);
  if (!bodyResult.ok) {
    return Response.json({ ok: false, error: bodyResult.error }, { status: bodyResult.status });
  }
  const { rawBody } = bodyResult;

  const headerSignature = request.headers.get("x-vnpay-signature")?.trim() || undefined;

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

  // Strictly verify canonical VNPay sorted-query HMAC-SHA512 BEFORE any DB write (no SHA256 fallback)
  if (!verifyVnpaySignature(payload, secret, headerSignature)) {
    return Response.json({ ok: false, error: "Invalid signature" }, { status: 400 });
  }

  const rawPaymentId =
    typeof payload.paymentId === "string"
      ? payload.paymentId.trim()
      : typeof payload.vnp_TxnRef === "string"
        ? payload.vnp_TxnRef.trim()
        : "";
  if (!UuidSchema.safeParse(rawPaymentId).success) {
    return Response.json({ ok: false, error: "Invalid or missing paymentId" }, { status: 400 });
  }

  const isSuccess = parseVnpaySuccess(payload);
  if (isSuccess === null) {
    return Response.json(
      { ok: false, error: "Missing boolean success or vnp_ResponseCode" },
      { status: 400 },
    );
  }

  // Mandatory exact amount check (vnp_Amount is VND * 100)
  const parsedAmount = parseVnpayPayloadAmount(payload);
  if (parsedAmount === null) {
    return Response.json(
      { ok: false, error: "Missing or invalid vnp_Amount" },
      { status: 400 },
    );
  }

  const providerRef =
    typeof payload.providerRef === "string"
      ? payload.providerRef.trim() || undefined
      : typeof payload.vnp_TransactionNo === "string"
        ? payload.vnp_TransactionNo.trim() || undefined
        : typeof payload.vnp_TransactionNo === "number" && Number.isFinite(payload.vnp_TransactionNo)
          ? String(payload.vnp_TransactionNo)
          : undefined;

  const providerEventRef = extractVnpayEventRef(payload);
  const safeHeaders = pickSafeHeaders(request.headers);
  const clientIp = getClientIp(request);

  try {
    const txResult = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw(
          Prisma.sql`SELECT "id" FROM "Payment" WHERE "id" = ${rawPaymentId} FOR UPDATE`,
        );

        const existing = await tx.payment.findUnique({
          where: { id: rawPaymentId },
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

        if (existing.provider !== PaymentProvider.VNPAY) {
          return { kind: "error" as const, status: 400, error: "Payment provider mismatch" };
        }

        const expectedAmount = Math.round(toNumber(existing.amount, 0));
        if (!doesVnpayAmountMatch(parsedAmount, expectedAmount)) {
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
              provider: PaymentProvider.VNPAY,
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
                provider: PaymentProvider.VNPAY,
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
                provider: PaymentProvider.VNPAY,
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
                provider: PaymentProvider.VNPAY,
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
                paymentMethod: PaymentMethod.VNPAY,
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
              paymentMethod: PaymentMethod.VNPAY,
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
                  provider: PaymentProvider.VNPAY,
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
                  provider: PaymentProvider.VNPAY,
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
                provider: PaymentProvider.VNPAY,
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
    // Do NOT swallow DB errors: return 500 so VNPay retries delivery
    console.error("[webhook:vnpay] Failed processing webhook:", error);
    return Response.json({ ok: false, error: "Internal server error" }, { status: 500 });
  }
}
