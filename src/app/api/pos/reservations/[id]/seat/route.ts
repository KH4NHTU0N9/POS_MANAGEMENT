import {
  ItemStatus,
  OrderStatus,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  PayStatus,
  Prisma,
  ProductType,
  ReservationStatus,
  SaleChannel,
  ShiftStatus,
  TableStatus,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { withSerializableRetry } from "@/lib/db-retry";
import {
  deductInventory,
  ensureAndLockInventoryBalances,
  ExpiredInventoryError,
  getFlattenedBOM,
  InsufficientInventoryError,
} from "@/lib/enterprise/inventory";
import { toNumber } from "@/lib/format";
import { mapPrismaError } from "@/lib/http";
import { emitBranchEvent, emitTableEvent, getIO } from "@/lib/realtime";
import { toAuditJson } from "@/app/api/admin/_helpers";
import {
  buildMergedOrderPricing,
  calculateOrderTotalsInTx,
  emitOrderRealtime,
  getAllowNegativeStock,
  ORDER_FULL_INCLUDE,
  resolvePricesMapInTx,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const ReservationIdSchema = z.string().uuid();

const SeatBodySchema = z.object({
  tableId: z.string().uuid("Mã bàn không hợp lệ").optional(),
});

const PreOrderItemSchema = z
  .object({
    variantId: z.string().uuid(),
    qty: z.number().finite().min(0.01).max(500).optional(),
    quantity: z.number().finite().min(0.01).max(500).optional(),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .refine((item) => (item.qty ?? item.quantity) !== undefined)
  .transform((item) => ({
    variantId: item.variantId,
    qty: Number((item.qty ?? item.quantity ?? 1).toFixed(3)),
    note: item.note?.trim() || null,
  }));

class SeatReservationError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "SeatReservationError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const RESERVATION_INCLUDE = {
  table: {
    select: {
      id: true,
      name: true,
      group: true,
      capacity: true,
      status: true,
    },
  },
  customer: {
    select: {
      id: true,
      code: true,
      name: true,
      phone: true,
      group: true,
      points: true,
    },
  },
  order: {
    select: {
      id: true,
      status: true,
      paymentStatus: true,
      totalAmount: true,
      tableId: true,
      createdAt: true,
    },
  },
  createdBy: {
    select: {
      id: true,
      name: true,
    },
  },
} satisfies Prisma.ReservationInclude;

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

async function parseOptionalSeatBody(
  request: Request,
): Promise<{ ok: true; data: z.infer<typeof SeatBodySchema> } | { ok: false; response: Response }> {
  const rawText = await request.text();
  if (rawText.trim().length === 0) {
    return { ok: true, data: {} };
  }
  let json: unknown;
  try {
    json = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      response: Response.json(
        { error: "Invalid JSON payload", code: "VALIDATION_ERROR" },
        { status: 400 },
      ),
    };
  }
  const parsed = SeatBodySchema.safeParse(json);
  if (!parsed.success) {
    return {
      ok: false,
      response: Response.json(
        {
          error: "Invalid payload",
          code: "VALIDATION_ERROR",
          details: parsed.error.flatten(),
        },
        { status: 400 },
      ),
    };
  }
  return { ok: true, data: parsed.data };
}

function parsePreOrderItems(
  raw: unknown,
): Array<{ variantId: string; qty: number; note: string | null }> {
  if (!Array.isArray(raw)) return [];
  const items: Array<{ variantId: string; qty: number; note: string | null }> = [];
  for (const entry of raw) {
    const parsed = PreOrderItemSchema.safeParse(entry);
    if (parsed.success) {
      items.push(parsed.data);
    }
  }
  return items;
}

function emitFullOrderCreated(serializedOrder: {
  id: string;
  branchId: string;
  tableId: string | null;
}) {
  const io = getIO();
  if (io) {
    let broadcast = io
      .to(`branch:${serializedOrder.branchId}`)
      .to(`branch:${serializedOrder.branchId}:pos`)
      .to(`branch:${serializedOrder.branchId}:kds`)
      .to(`order:${serializedOrder.id}`);
    if (serializedOrder.tableId) {
      broadcast = broadcast.to(`table:${serializedOrder.tableId}`);
    }
    broadcast.emit("order:created", serializedOrder);
  } else {
    emitOrderRealtime("order:created", serializedOrder);
  }
}

export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  try {
    const guard = await requirePermission("order.write");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const { id } = await ctx.params;
    if (!ReservationIdSchema.safeParse(id).success) {
      return Response.json(
        { error: "Mã đặt bàn không hợp lệ", code: "VALIDATION_ERROR" },
        { status: 400 },
      );
    }

    const parsedBody = await parseOptionalSeatBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const ipAddress = getClientIp(request);

    const txResult = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        // 1. Lock Reservation FOR UPDATE
        const lockedReservations = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT "id" FROM "Reservation" WHERE "id" = ${id} FOR UPDATE`,
        );
        if (lockedReservations.length === 0) {
          throw new SeatReservationError(404, "NOT_FOUND", "Không tìm thấy phiếu đặt bàn");
        }

        const reservation = await tx.reservation.findUnique({
          where: { id },
        });
        if (!reservation) {
          throw new SeatReservationError(404, "NOT_FOUND", "Không tìm thấy phiếu đặt bàn");
        }

        if (
          !isBranchScopeAllowed({
            role: auth.role,
            userBranchId: auth.branchId,
            requestedBranchId: reservation.branchId,
          })
        ) {
          throw new SeatReservationError(403, "FORBIDDEN", "Forbidden");
        }

        if (
          (reservation.status !== ReservationStatus.PENDING &&
            reservation.status !== ReservationStatus.CONFIRMED) ||
          reservation.orderId !== null
        ) {
          throw new SeatReservationError(
            409,
            "RESERVATION_NOT_SEATABLE",
            "Phiếu đặt bàn này không ở trạng thái chờ/đã xác nhận để nhận bàn",
            { status: reservation.status, orderId: reservation.orderId },
          );
        }

        const targetTableId = body.tableId ?? reservation.tableId;
        if (!targetTableId) {
          throw new SeatReservationError(
            400,
            "TABLE_REQUIRED",
            "Vui lòng chọn bàn để xếp khách nhận bàn",
          );
        }

        // 2. Lock target Table FOR UPDATE and verify available
        const lockedTables = await tx.$queryRaw<
          Array<{ id: string; branchId: string; name: string; status: TableStatus; qrVersion: number }>
        >(
          Prisma.sql`
            SELECT "id", "branchId", "name", "status", "qrVersion"
            FROM "Table"
            WHERE "id" = ${targetTableId}
            FOR UPDATE
          `,
        );
        const targetTable = lockedTables[0];
        if (!targetTable || targetTable.branchId !== reservation.branchId) {
          throw new SeatReservationError(
            404,
            "TABLE_NOT_FOUND",
            "Không tìm thấy bàn đích trong chi nhánh này",
          );
        }

        const activeOrderOnTable = await tx.order.findFirst({
          where: {
            status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
            OR: [
              { tableId: targetTableId, splitParentOrderId: null },
              { orderTables: { some: { tableId: targetTableId } } },
            ],
          },
          select: { id: true },
        });
        if (activeOrderOnTable) {
          throw new SeatReservationError(
            409,
            "TABLE_OCCUPIED",
            `Bàn ${targetTable.name} đang có khách phục vụ, vui lòng chọn bàn khác`,
            { existingOrderId: activeOrderOnTable.id, tableId: targetTableId },
          );
        }

        // 3. Bind active OPEN shift if any
        const openShift = await tx.shift.findFirst({
          where: { branchId: reservation.branchId, status: ShiftStatus.OPEN },
          orderBy: { openedAt: "desc" },
          select: { id: true },
        });

        let validCustomerId: string | null = reservation.customerId;
        if (validCustomerId) {
          const customerExists = await tx.customer.findFirst({
            where: { id: validCustomerId, branchId: reservation.branchId },
            select: { id: true },
          });
          if (!customerExists) {
            validCustomerId = null;
          }
        }

        const now = new Date();
        const preOrderItems = parsePreOrderItems(reservation.preOrderItems);

        // 4. Validate pre-order items & resolve prices before creating order
        const preparedPreOrderItems: Array<{
          variantId: string;
          quantity: number;
          unitPrice: number;
          note: string | null;
          isTimedService: boolean;
          startedAt: Date | null;
          modifiersJson: Prisma.InputJsonValue;
        }> = [];

        if (preOrderItems.length > 0) {
          const uniqueVariantIds = [...new Set(preOrderItems.map((i) => i.variantId))];
          const [variants, priceMap] = await Promise.all([
            tx.productVariant.findMany({
              where: { id: { in: uniqueVariantIds } },
              include: { product: true },
            }),
            resolvePricesMapInTx(tx, reservation.branchId, uniqueVariantIds),
          ]);
          const variantMap = new Map(variants.map((v) => [v.id, v]));

          for (const item of preOrderItems) {
            const variant = variantMap.get(item.variantId);
            if (!variant || !variant.isActive || !variant.product.isActive || !variant.isAvailable) {
              continue;
            }
            const qty = variant.product.allowDecimalQty
              ? Number(item.qty.toFixed(3))
              : Math.max(1, Math.round(item.qty));
            const unitPrice = toNumber(priceMap.get(variant.id), 0);
            const isTimedService = variant.product.productType === ProductType.TIMED_SERVICE;
            preparedPreOrderItems.push({
              variantId: variant.id,
              quantity: qty,
              unitPrice: isTimedService ? 0 : unitPrice,
              note: item.note,
              isTimedService,
              startedAt: isTimedService ? now : null,
              modifiersJson: {
                selected: [],
                pricing: {
                  unitPrice,
                  discount: { type: "NONE" },
                },
              } as Prisma.InputJsonValue,
            });
          }
        }

        // 5. Create Order & primary OrderTable link
        const createdOrder = await tx.order.create({
          data: {
            branchId: reservation.branchId,
            tableId: targetTableId,
            userId: auth.userId,
            customerId: validCustomerId,
            shiftId: openShift?.id ?? null,
            channel: SaleChannel.DINE_IN,
            status: OrderStatus.PENDING,
            guestCount: reservation.guestCount,
            note: reservation.note,
            totalAmount: 0,
            debtAmount: 0,
            paymentStatus: PayStatus.UNPAID,
            qrApprovedAt: now,
            qrApprovedById: auth.userId,
            pricing: {
              reservationId: reservation.id,
              reservationCode: reservation.code,
            } as Prisma.InputJsonValue,
            ...(preparedPreOrderItems.length > 0
              ? {
                  items: {
                    create: preparedPreOrderItems.map((item) => ({
                      variantId: item.variantId,
                      quantity: item.quantity,
                      unitPrice: item.unitPrice,
                      modifiers: item.modifiersJson,
                      status: ItemStatus.PENDING,
                      note: item.note,
                      isTimedService: item.isTimedService,
                      startedAt: item.startedAt,
                      pausedSeconds: 0,
                    })),
                  },
                }
              : {}),
          },
          include: {
            items: {
              orderBy: { createdAt: "asc" },
              select: { id: true, variantId: true, quantity: true },
            },
          },
        });

        await tx.orderTable.create({
          data: {
            orderId: createdOrder.id,
            tableId: targetTableId,
            isPrimary: true,
          },
        });

        const updatedTable = await tx.table.update({
          where: { id: targetTableId },
          data: { status: TableStatus.OCCUPIED },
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

        // 6. Deduct inventory for pre-ordered items & recalculate totals
        let finalGrandTotal = 0;
        let nextPricing: Prisma.InputJsonValue = createdOrder.pricing as Prisma.InputJsonValue;

        if (createdOrder.items.length > 0) {
          const allowNegative = await getAllowNegativeStock(tx, reservation.branchId);
          const allMaterialIds = new Set<string>();
          for (const createdItem of createdOrder.items) {
            const qty = toNumber(createdItem.quantity, 0);
            if (qty <= 0) continue;
            const bom = await getFlattenedBOM(tx, createdItem.variantId, qty);
            for (const entry of bom) {
              if (entry.totalQuantity > 0) allMaterialIds.add(entry.materialId);
            }
          }
          if (allMaterialIds.size > 0) {
            await ensureAndLockInventoryBalances(tx, reservation.branchId, [...allMaterialIds]);
          }
          for (const createdItem of createdOrder.items) {
            await deductInventory(tx, {
              branchId: reservation.branchId,
              orderId: `${createdOrder.id}:item:${createdItem.id}`,
              items: [
                {
                  variantId: createdItem.variantId,
                  quantity: toNumber(createdItem.quantity, 0),
                },
              ],
              userId: auth.userId,
              allowNegative,
            });
          }

          const totals = await calculateOrderTotalsInTx(tx, createdOrder.id);
          finalGrandTotal = totals.finalGrandTotal;
          nextPricing = buildMergedOrderPricing(createdOrder.pricing, totals.computed, {
            channel: SaleChannel.DINE_IN,
            customerId: validCustomerId,
            guestCount: reservation.guestCount,
            note: reservation.note,
            orderDiscount: totals.orderDiscount,
            surcharge: totals.surcharge,
            promoCode: totals.promoCode,
            appliedPromotions: totals.appliedPromotions,
          });
        }

        // 7. Transfer reservation deposit onto Order as SUCCEEDED Payment so checkout counts it as alreadyPaid
        const depositAmount = Math.max(0, Math.round(toNumber(reservation.depositAmount, 0)));
        let nextPaymentStatus: PayStatus = PayStatus.UNPAID;

        if (depositAmount > 0) {
          const depositMethod = reservation.depositMethod ?? PaymentMethod.CASH;
          const provider = mapPaymentMethodToProvider(depositMethod);

          await tx.payment.create({
            data: {
              orderId: createdOrder.id,
              shiftId: openShift?.id ?? null,
              recordedByUserId: auth.userId,
              provider,
              status: PaymentStatus.SUCCEEDED,
              amount: depositAmount,
              currency: "VND",
              idempotencyKey: `reservation-deposit:${reservation.id}`,
              providerRef: reservation.code,
            },
          });

          // Keep PARTIAL even when depositAmount >= finalGrandTotal so cashier always confirms final bill
          nextPaymentStatus = PayStatus.PARTIAL;
        }

        const finalizedOrder = await tx.order.update({
          where: { id: createdOrder.id },
          data: {
            totalAmount: finalGrandTotal,
            paymentStatus: nextPaymentStatus,
            pricing: nextPricing,
          },
          include: ORDER_FULL_INCLUDE,
        });

        // 8. Mark Reservation SEATED and bind orderId & tableId
        const updatedReservation = await tx.reservation.update({
          where: { id: reservation.id },
          data: {
            status: ReservationStatus.SEATED,
            tableId: targetTableId,
            orderId: finalizedOrder.id,
          },
          include: RESERVATION_INCLUDE,
        });

        const serializedReservation = {
          id: updatedReservation.id,
          branchId: updatedReservation.branchId,
          code: updatedReservation.code,
          customerId: updatedReservation.customerId,
          customerName: updatedReservation.customerName,
          customerPhone: updatedReservation.customerPhone,
          guestCount: updatedReservation.guestCount,
          reservedAt: updatedReservation.reservedAt.toISOString(),
          endsAt: new Date(
            updatedReservation.reservedAt.getTime() + updatedReservation.durationMinutes * 60_000,
          ).toISOString(),
          durationMinutes: updatedReservation.durationMinutes,
          tableId: updatedReservation.tableId,
          status: updatedReservation.status,
          depositAmount: toNumber(updatedReservation.depositAmount, 0),
          depositMethod: updatedReservation.depositMethod,
          preOrderItems: parsePreOrderItems(updatedReservation.preOrderItems),
          note: updatedReservation.note,
          orderId: updatedReservation.orderId,
          createdByUserId: updatedReservation.createdByUserId,
          createdAt: updatedReservation.createdAt.toISOString(),
          updatedAt: updatedReservation.updatedAt.toISOString(),
          isOverdue: false,
          isAlerting: false,
          table: updatedReservation.table ?? null,
          customer: updatedReservation.customer ?? null,
          order: updatedReservation.order
            ? {
                id: updatedReservation.order.id,
                status: updatedReservation.order.status,
                paymentStatus: updatedReservation.order.paymentStatus,
                totalAmount: toNumber(updatedReservation.order.totalAmount, 0),
                tableId: updatedReservation.order.tableId,
                createdAt: updatedReservation.order.createdAt.toISOString(),
              }
            : null,
          createdBy: updatedReservation.createdBy ?? null,
        };

        await tx.auditLog.create({
          data: {
            branchId: reservation.branchId,
            userId: auth.userId,
            action: "reservation.seat",
            entity: "Reservation",
            entityId: reservation.id,
            oldValue: toAuditJson({
              status: reservation.status,
              tableId: reservation.tableId,
              orderId: reservation.orderId,
            }),
            newValue: toAuditJson({
              status: ReservationStatus.SEATED,
              tableId: targetTableId,
              tableName: targetTable.name,
              orderId: finalizedOrder.id,
              preOrderItemCount: createdOrder.items.length,
              depositApplied: depositAmount,
              orderTotalAmount: finalGrandTotal,
            }),
            ipAddress,
          },
        });

        return {
          reservation: serializedReservation,
          order: finalizedOrder,
          table: updatedTable,
        };
      }),
    );

    const serializedOrder = serializeOrder(txResult.order);

    emitFullOrderCreated(serializedOrder);
    emitBranchEvent(txResult.table.branchId, "table:updated", txResult.table);
    emitTableEvent(txResult.table.id, "table:updated", txResult.table);
    emitBranchEvent(txResult.reservation.branchId, "reservation:updated", txResult.reservation);

    return Response.json({
      reservation: txResult.reservation,
      order: serializedOrder,
      table: txResult.table,
    });
  } catch (error) {
    if (error instanceof InsufficientInventoryError) {
      return Response.json(
        {
          error: `Không đủ tồn kho nguyên liệu (${error.materialId}): còn ${error.available}, cần ${error.required}`,
          code: "INSUFFICIENT_INVENTORY",
          details: {
            materialId: error.materialId,
            available: error.available,
            required: error.required,
          },
        },
        { status: 409 },
      );
    }
    if (error instanceof ExpiredInventoryError) {
      return Response.json(
        {
          error: `Nguyên liệu (${error.materialId}) đã hết hạn sử dụng, không đủ lô hợp lệ`,
          code: "EXPIRED_INVENTORY",
          details: {
            materialId: error.materialId,
            available: error.available,
            required: error.required,
            expiredQuantity: error.expiredQuantity,
          },
        },
        { status: 409 },
      );
    }
    if (error instanceof SeatReservationError) {
      return Response.json(
        { error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) },
        { status: error.status },
      );
    }
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return Response.json(
        { error: "Bàn đang có đơn hàng phục vụ", code: "TABLE_OCCUPIED" },
        { status: 409 },
      );
    }
    return mapPrismaError(error, "POST /api/pos/reservations/[id]/seat");
  }
}
