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

