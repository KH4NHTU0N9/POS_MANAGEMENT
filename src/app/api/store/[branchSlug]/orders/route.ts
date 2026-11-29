import crypto from "node:crypto";
import {
  ItemStatus,
  OrderStatus,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  PayStatus,
  SaleChannel,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { withSerializableRetry } from "@/lib/db-retry";
import { toNumber } from "@/lib/format";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import {
  buildVietQrImageUrl,
  buildVietQrPayload,
  getConfiguredVietQrAccount,
  signPaymentViewToken,
} from "@/lib/payments/vietqr";
import { calculateOrderTotalsInTx, PromotionCodeError } from "@/lib/pos/order-pricing";
import { emitBranchEvent } from "@/lib/realtime";
import {
  buildMergedOrderPricing,
  ORDER_FULL_INCLUDE,
  resolvePricesMapInTx,
  serializeOrder,
} from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const DEFAULT_DELIVERY_FEE = 15_000;

const StoreOrderItemSchema = z.object({
  variantId: z.string().uuid(),
  quantity: z.number().int().min(1).max(100),
  modifiers: z
    .array(
      z.union([
        z.string().uuid(),
        z.object({ modifierOptionId: z.string().uuid(), qty: z.number().int().min(1).max(10).default(1) }),
      ]),
    )
    .optional(),
  note: z.string().trim().max(250).optional(),
});

const StoreOrderCreateSchema = z
  .object({
    channel: z.enum(["TAKE_AWAY", "DELIVERY"]).default("TAKE_AWAY"),
    customerName: z.string().trim().min(2, "Vui lòng nhập tên người nhận").max(100),
    customerPhone: z.string().trim().min(8, "Số điện thoại không hợp lệ").max(20),
    customerAddress: z.string().trim().max(300).optional(),
    pickupTime: z.string().trim().max(60).optional(),
    note: z.string().trim().max(400).optional(),
    promoCode: z.string().trim().max(64).nullable().optional(),
    paymentMethod: z.enum(["COD", "VIETQR", "MOMO", "VNPAY"]).default("COD"),
    items: z.array(StoreOrderItemSchema).min(1, "Giỏ hàng đang trống").max(100),
  })
  .refine(
    (data) =>
      data.channel !== "DELIVERY" ||
      (typeof data.customerAddress === "string" && data.customerAddress.trim().length >= 5),
    {
      message: "Đơn giao hàng cần địa chỉ nhận hàng chi tiết",
      path: ["customerAddress"],
    },
  );

function mapStorePaymentMethod(method: "COD" | "VIETQR" | "MOMO" | "VNPAY"): {
  orderMethod: PaymentMethod;
  provider: PaymentProvider;
} {
  switch (method) {
    case "VIETQR":
      return { orderMethod: PaymentMethod.VIETQR, provider: PaymentProvider.VIETQR };
    case "MOMO":
      return { orderMethod: PaymentMethod.MOMO, provider: PaymentProvider.MOMO };
    case "VNPAY":
      return { orderMethod: PaymentMethod.VNPAY, provider: PaymentProvider.VNPAY };
    case "COD":
    default:
      return { orderMethod: PaymentMethod.CASH, provider: PaymentProvider.CASH };
  }
}

export async function POST(
  request: Request,
  ctx: { params: Promise<{ branchSlug: string }> },
) {
  try {
    const { branchSlug: rawSlug } = await ctx.params;
    const branchSlug = decodeURIComponent(rawSlug ?? "").trim();
    if (!branchSlug) {
      return Response.json({ error: "Thiếu mã chi nhánh" }, { status: 400 });
    }

    const parsed = await parseJsonBody(request, StoreOrderCreateSchema);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;

    const branch = await prisma.branch.findFirst({
      where: {
        isActive: true,
        OR: [{ slug: branchSlug }, { id: branchSlug }],
      },
      select: { id: true, name: true, slug: true },
    });

    if (!branch) {
      return Response.json({ error: "Không tìm thấy cửa hàng đang hoạt động" }, { status: 404 });
    }

    const deliveryFee = body.channel === "DELIVERY" ? DEFAULT_DELIVERY_FEE : 0;
    const chosenMethod = body.paymentMethod ?? "COD";
    const { orderMethod, provider } = mapStorePaymentMethod(chosenMethod);

    const created = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const variantIds = [...new Set(body.items.map((i) => i.variantId))];
        const variants = await tx.productVariant.findMany({
          where: { id: { in: variantIds }, isActive: true, product: { isActive: true } },
          include: {
            product: {
              include: {
                modifierGroups: { include: { options: true } },
              },
            },
          },
        });
        const variantMap = new Map(variants.map((v) => [v.id, v]));
        const priceMap = await resolvePricesMapInTx(tx, branch.id, variantIds, null);

        const preparedLines: Array<{
          variantId: string;
          quantity: number;
          unitPrice: number;
          note: string | null;
          modifiersPayload: Array<{ modifierOptionId: string; qty: number }>;
          modifierSnapshots: Array<{
            modifierOptionId: string;
            nameSnapshot: string;
            extraPriceSnapshot: number;
          }>;
        }> = [];

        for (const item of body.items) {
          const variant = variantMap.get(item.variantId);
          if (!variant) {
            throw new Error(`Món không tồn tại hoặc đã ngừng kinh doanh (${item.variantId})`);
          }
          if (!variant.isAvailable) {
            throw new Error(`Món "${variant.product.name}" hiện đã hết hàng`);
          }

          const optionMap = new Map<string, { id: string; name: string; extraPrice: number }>();
          for (const g of variant.product.modifierGroups) {
            for (const o of g.options) {
              if (o.isAvailable) {
                optionMap.set(o.id, {
                  id: o.id,
                  name: o.name,
                  extraPrice: Math.max(0, toNumber(o.extraPrice, 0)),
                });
              }
            }
          }

          const modSelections: Array<{ modifierOptionId: string; qty: number }> = [];
          const modSnapshots: Array<{
            modifierOptionId: string;
            nameSnapshot: string;
            extraPriceSnapshot: number;
          }> = [];
          let modExtra = 0;

          for (const rawMod of item.modifiers ?? []) {
            const modId = typeof rawMod === "string" ? rawMod : rawMod.modifierOptionId;
            const modQty = typeof rawMod === "string" ? 1 : (rawMod.qty ?? 1);
            const opt = optionMap.get(modId);
            if (!opt) continue;
            modSelections.push({ modifierOptionId: opt.id, qty: modQty });
            const extra = Math.round(opt.extraPrice * modQty);
            modExtra += extra;
            modSnapshots.push({
              modifierOptionId: opt.id,
              nameSnapshot: modQty > 1 ? `${opt.name} x${modQty}` : opt.name,
              extraPriceSnapshot: extra,
            });
          }

          const basePrice = Math.max(0, toNumber(priceMap.get(variant.id), 0));
          preparedLines.push({
            variantId: variant.id,
            quantity: item.quantity,
            unitPrice: basePrice + modExtra,
            note: item.note ?? null,
            modifiersPayload: modSelections,
            modifierSnapshots: modSnapshots,
          });
        }

        const noteParts = [
          `[Web Order] ${body.customerName} (${body.customerPhone})`,
          body.pickupTime ? `Giờ hẹn: ${body.pickupTime}` : null,
          body.customerAddress ? `Địa chỉ: ${body.customerAddress}` : null,
          body.note ? `Ghi chú: ${body.note}` : null,
        ].filter(Boolean);

        const order = await tx.order.create({
          data: {
            branchId: branch.id,
            channel: body.channel === "DELIVERY" ? SaleChannel.DELIVERY : SaleChannel.TAKE_AWAY,
            orderSource: "STOREFRONT",
            customerPhone: body.customerPhone,
            customerAddress: body.customerAddress ?? null,
            deliveryFee,
            status: OrderStatus.PENDING,
            paymentStatus: PayStatus.UNPAID,
            paymentMethod: orderMethod,
            totalAmount: 0,
            note: noteParts.join(" · "),
            items: {
              create: preparedLines.map((line) => ({
                variantId: line.variantId,
                quantity: line.quantity,
                unitPrice: line.unitPrice,
                status: ItemStatus.PENDING,
                note: line.note,
                modifiers: { selected: line.modifiersPayload },
                ...(line.modifierSnapshots.length > 0
                  ? { itemModifiers: { create: line.modifierSnapshots } }
                  : {}),
              })),
            },
          },
        });

        const totals = await calculateOrderTotalsInTx(tx, order.id, {
          promoCode: body.promoCode ?? undefined,
          surcharge: deliveryFee,
        });

        const mergedPricing = buildMergedOrderPricing(null, totals.computed, {
          orderDiscount: totals.orderDiscount,
          surcharge: totals.surcharge,
          promoCode: totals.promoCode,
          appliedPromotions: totals.appliedPromotions,
          note: noteParts.join(" · "),
        });

        const updatedOrder = await tx.order.update({
          where: { id: order.id },
          data: {
            totalAmount: totals.finalGrandTotal,
            pricing: {
              ...(mergedPricing as Record<string, unknown>),
              storefrontCustomerName: body.customerName,
              deliveryFee,
            },
          },
          include: ORDER_FULL_INCLUDE,
        });

        let vietQrImageUrl: string | null = null;
        let qrPayload: string | null = null;
        let paymentId: string | null = null;
        let viewToken: string | null = null;

        if (body.paymentMethod !== "COD" && totals.finalGrandTotal > 0) {
          const payment = await tx.payment.create({
            data: {
              orderId: updatedOrder.id,
              provider,
              status: PaymentStatus.PENDING,
              amount: totals.finalGrandTotal,
              currency: "VND",
              idempotencyKey: `storefront:${updatedOrder.id}:${crypto.randomUUID()}`,
            },
          });
          paymentId = payment.id;
          viewToken = signPaymentViewToken(payment.id, updatedOrder.id);

          if (body.paymentMethod === "VIETQR") {
            const account = getConfiguredVietQrAccount();
            if (account) {
              const addInfo = `WEB${updatedOrder.id.slice(0, 8).toUpperCase()}`;
              qrPayload = buildVietQrPayload({
                bankBin: account.bankBin,
                accountNo: account.accountNo,
                amount: totals.finalGrandTotal,
                addInfo,
              });
              vietQrImageUrl = buildVietQrImageUrl({
                bankBin: account.bankBin,
                accountNo: account.accountNo,
                accountName: account.accountName,
                amount: totals.finalGrandTotal,
                addInfo,
              });
            }
          }
        }

        return {
          order: updatedOrder,
          paymentId,
          viewToken,
          vietQrImageUrl,
          qrPayload,
        };
      }),
    );

    const serialized = serializeOrder(created.order);
    emitBranchEvent(branch.id, "qr:order_pending", {
      orderId: created.order.id,
      order: serialized,
      source: "STOREFRONT",
    });
    emitBranchEvent(branch.id, "notification:new", {
      type: "STOREFRONT_ORDER",
      title: `Đơn Online mới (${body.channel === "DELIVERY" ? "Giao hàng" : "Mang đi"})`,
      message: `${body.customerName} · ${body.customerPhone} · ${Math.round(toNumber(created.order.totalAmount, 0)).toLocaleString("vi-VN")}đ`,
      orderId: created.order.id,
      createdAt: new Date().toISOString(),
    });

    return Response.json(
      {
        orderId: created.order.id,
        orderCode: `WEB-${created.order.id.slice(0, 8).toUpperCase()}`,
        status: created.order.status,
        paymentStatus: created.order.paymentStatus,
        paymentMethod: body.paymentMethod,
        totalAmount: Math.round(toNumber(created.order.totalAmount, 0)),
        deliveryFee,
        paymentId: created.paymentId,
        viewToken: created.viewToken,
        vietQrImageUrl: created.vietQrImageUrl,
        qrPayload: created.qrPayload,
        trackingUrl: `/store/track/${created.order.id}`,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof PromotionCodeError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status });
    }
    return mapPrismaError(error, "POST /api/store/[branchSlug]/orders");
  }
}
