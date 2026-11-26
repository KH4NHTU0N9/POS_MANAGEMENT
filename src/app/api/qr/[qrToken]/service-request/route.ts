import { z } from "zod";
import { prisma } from "@/lib/db";
import { verifyQrSession, type QrSessionPayload } from "@/lib/auth/qr-token";
import { checkPersistentRateLimit, getClientIp } from "@/lib/auth/rate-limit";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { emitBranchEvent, getIO } from "@/lib/realtime";

export const runtime = "nodejs";

const SERVICE_REQUEST_MAX_PER_WINDOW = 3;
const SERVICE_REQUEST_WINDOW_MS = 2 * 60 * 1000;

const ServiceRequestBodySchema = z.object({
  type: z.enum([
    "CALL_WAITER",
    "REQUEST_BILL_CASH",
    "REQUEST_BILL_CARD",
    "REQUEST_BILL_VIETQR",
  ]),
  note: z.string().trim().max(250).optional(),
});

function extractQrSessionVersion(qr: QrSessionPayload): number | undefined {
  const raw = (qr as QrSessionPayload & { qrVersion?: unknown }).qrVersion;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

export async function POST(
  request: Request,
  ctx: { params: Promise<{ qrToken: string }> },
) {
  try {
    const { qrToken: rawToken } = await ctx.params;
    const qrToken = decodeURIComponent(rawToken ?? "").trim();
    if (!qrToken || qrToken.length > 128) {
      return Response.json({ error: "Invalid QR token" }, { status: 400 });
    }

    const qrHeader = request.headers.get("x-qr-session")?.trim();
    if (!qrHeader) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const qrSession = verifyQrSession(qrHeader);
    if (!qrSession) {
      return Response.json({ error: "Invalid or expired QR session" }, { status: 401 });
    }

    if (qrSession.qrToken !== qrToken) {
      return Response.json({ error: "QR session does not match table token" }, { status: 403 });
    }

    const parsedBody = await parseJsonBody(request, ServiceRequestBodySchema);
    if (!parsedBody.ok) return parsedBody.response;

    const table = await prisma.table.findUnique({
      where: { qrToken },
      select: {
        id: true,
        branchId: true,
        name: true,
        group: true,
        qrToken: true,
        qrVersion: true,
      },
    });

    if (!table) {
      return Response.json({ error: "Table not found" }, { status: 404 });
    }

    if (qrSession.tableId !== table.id || qrSession.branchId !== table.branchId) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }

    const tokenQrVersion = extractQrSessionVersion(qrSession);
    if (tokenQrVersion !== undefined && tokenQrVersion !== table.qrVersion) {
      return Response.json(
        { error: "Phiên QR đã hết hạn. Vui lòng quét lại mã QR trên bàn." },
        { status: 401 },
      );
    }

    const rateLimit = await checkPersistentRateLimit(
      `qr:service-request:table:${table.id}`,
      SERVICE_REQUEST_MAX_PER_WINDOW,
      SERVICE_REQUEST_WINDOW_MS,
    );
    if (!rateLimit.allowed) {
      return Response.json(
        {
          error: "Bạn đã gửi yêu cầu quá nhiều lần. Vui lòng chờ giây lát trước khi thử lại.",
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

    const createdAt = new Date().toISOString();
    const note = parsedBody.data.note?.trim() || null;
    const eventPayload = {
      tableId: table.id,
      tableName: table.name,
      group: table.group,
      type: parsedBody.data.type,
      note,
      createdAt,
    };

    const audit = await prisma.auditLog.create({
      data: {
        branchId: table.branchId,
        action: "qr.service_request",
        entity: "Table",
        entityId: table.id,
        newValue: eventPayload,
        ipAddress: getClientIp(request),
      },
      select: { id: true },
    });

    const io = getIO();
    if (io) {
      io.to(`branch:${table.branchId}`)
        .to(`branch:${table.branchId}:pos`)
        .emit("qr:service_request", eventPayload);
    } else {
      emitBranchEvent(table.branchId, "qr:service_request", eventPayload);
    }

    return Response.json(
      {
        ok: true,
        request: {
          id: audit.id,
          ...eventPayload,
        },
        rateLimit: {
          remaining: rateLimit.remaining,
          resetAt: rateLimit.resetAt,
        },
      },
      { status: 201 },
    );
  } catch (error) {
    return mapPrismaError(error, "POST /api/qr/[qrToken]/service-request");
  }
}
