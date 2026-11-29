import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { checkPersistentRateLimit, getClientIp } from "@/lib/auth/rate-limit";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { emitBranchEvent, getIO } from "@/lib/realtime";

export const runtime = "nodejs";

const SERVICE_REQUEST_MAX_PER_WINDOW = 10;
const SERVICE_REQUEST_WINDOW_MS = 2 * 60 * 1000;

const ServiceRequestSchema = z
  .object({
    tableId: z.string().uuid(),
    orderId: z.string().uuid().optional(),
    type: z.enum([
      "CALL_WAITER",
      "REQUEST_BILL_CASH",
      "REQUEST_BILL_CARD",
      "REQUEST_BILL_VIETQR",
    ]),
    note: z.string().trim().max(250).optional(),
  })
  .strict();

export async function POST(request: Request) {
  try {
    const guard = await requirePermission("order.write");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const parsedBody = await parseJsonBody(request, ServiceRequestSchema);
    if (!parsedBody.ok) return parsedBody.response;
    const { tableId, orderId, type, note } = parsedBody.data;

    const table = await prisma.table.findUnique({
      where: { id: tableId },
      select: {
        id: true,
        branchId: true,
        name: true,
        group: true,
        status: true,
      },
    });
    if (!table) {
      return Response.json({ error: "Table not found", code: "NOT_FOUND" }, { status: 404 });
    }

    if (
      !isBranchScopeAllowed({
        role: auth.role,
        userBranchId: auth.branchId,
        requestedBranchId: table.branchId,
      })
    ) {
      return Response.json({ error: "Forbidden", code: "FORBIDDEN" }, { status: 403 });
    }

    if (orderId) {
      const order = await prisma.order.findFirst({
        where: { id: orderId, branchId: table.branchId },
        select: { id: true },
      });
      if (!order) {
        return Response.json(
          { error: "Order not found in branch", code: "ORDER_NOT_FOUND" },
          { status: 404 },
        );
      }
    }

    const rateLimit = await checkPersistentRateLimit(
      `pos:service-request:table:${table.id}`,
      SERVICE_REQUEST_MAX_PER_WINDOW,
      SERVICE_REQUEST_WINDOW_MS,
    );
    if (!rateLimit.allowed) {
      return Response.json(
        {
          error: "Yêu cầu quá nhanh. Vui lòng chờ giây lát trước khi gửi lại.",
          code: "RATE_LIMITED",
          retryAfterSeconds: rateLimit.retryAfterSeconds,
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(rateLimit.retryAfterSeconds),
          },
        },
      );
    }

    const staffUser = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: { name: true },
    });

    const createdAt = new Date().toISOString();
    const cleanNote = note?.trim() || null;

    const basePayload = {
      tableId: table.id,
      tableName: table.name,
      group: table.group,
      orderId: orderId ?? null,
      type,
      note: cleanNote,
      requestedByUserId: auth.userId,
      requestedByName: staffUser?.name ?? null,
      source: "WAITER" as const,
      createdAt,
    };

    const audit = await prisma.auditLog.create({
      data: {
        branchId: table.branchId,
        userId: auth.userId,
        action: "pos.service_request",
        entity: "Table",
        entityId: table.id,
        newValue: basePayload,
        ipAddress: getClientIp(request),
      },
      select: { id: true },
    });

    const eventPayload = {
      id: audit.id,
      ...basePayload,
    };

    const io = getIO();
    if (io) {
      io.to(`branch:${table.branchId}`)
        .to(`branch:${table.branchId}:pos`)
        .emit("pos:service_request", eventPayload);
    } else {
      emitBranchEvent(table.branchId, "pos:service_request", eventPayload);
    }

    return Response.json(
      {
        ok: true,
        request: eventPayload,
        rateLimit: {
          remaining: rateLimit.remaining,
          resetAt: rateLimit.resetAt,
        },
      },
      { status: 201 },
    );
  } catch (error) {
    return mapPrismaError(error, "POST /api/pos/service-request");
  }
}
