import { PrinterMode, PrinterStation } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getClientIp } from "@/lib/auth/rate-limit";
import { parseJsonBody } from "@/lib/http";
import { validateBridgeUrl } from "@/lib/print/escpos";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const IP_OR_HOSTNAME_REGEX = /^[a-zA-Z0-9.-]{1,64}$/;

const CreatePrinterSchema = z.object({
  branchId: z.string().uuid().optional(),
  name: z.string().trim().min(1, "Tên máy in không được để trống").max(100),
  station: z.nativeEnum(PrinterStation),
  mode: z.nativeEnum(PrinterMode).default(PrinterMode.BROWSER),
  bridgeUrl: z.string().trim().max(255).nullable().optional(),
  ipAddress: z
    .string()
    .trim()
    .max(64)
    .regex(IP_OR_HOSTNAME_REGEX, "Địa chỉ IP / Hostname không hợp lệ")
    .nullable()
    .optional(),
  port: z.number().int().min(1).max(65535).default(9100),
  paperWidth: z.union([z.literal(58), z.literal(80)]).default(80),
  copies: z.number().int().min(1).max(10).default(1),
  isActive: z.boolean().default(true),
});

const PatchPrinterSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(100).optional(),
  station: z.nativeEnum(PrinterStation).optional(),
  mode: z.nativeEnum(PrinterMode).optional(),
  bridgeUrl: z.string().trim().max(255).nullable().optional(),
  ipAddress: z
    .string()
    .trim()
    .max(64)
    .regex(IP_OR_HOSTNAME_REGEX, "Địa chỉ IP / Hostname không hợp lệ")
    .nullable()
    .optional(),
  port: z.number().int().min(1).max(65535).optional(),
  paperWidth: z.union([z.literal(58), z.literal(80)]).optional(),
  copies: z.number().int().min(1).max(10).optional(),
  isActive: z.boolean().optional(),
});

const DeletePrinterSchema = z.object({
  id: z.string().uuid(),
});

function normalizeNullableString(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function GET(request: Request) {
  try {
    const guard = await requirePermission("settings.read", { channel: "ADMIN" });
    if (!guard.ok) return guard.response;

    const scoped = await resolveScopedBranchId(guard.auth, undefined, request);
    if (!scoped.ok) return scoped.response;

    const printers = await prisma.printerConfig.findMany({
      where: { branchId: scoped.branchId },
      orderBy: [{ station: "asc" }, { name: "asc" }],
    });

    return Response.json({ printers, branchId: scoped.branchId });
  } catch (error) {
    return handleAdminApiError(error, "GET /api/admin/printers");
  }
}

export async function POST(request: Request) {
  try {
    const guard = await requirePermission("settings.write", { channel: "ADMIN" });
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const parsed = await parseJsonBody(request, CreatePrinterSchema);
    if (!parsed.ok) return parsed.response;
    const data = parsed.data;

    const scoped = await resolveScopedBranchId(auth, data.branchId, request);
    if (!scoped.ok) return scoped.response;

    const cleanBridgeUrl = normalizeNullableString(data.bridgeUrl) ?? null;
    if (cleanBridgeUrl) {
      const urlCheck = validateBridgeUrl(cleanBridgeUrl);
      if (!urlCheck.ok) {
        return Response.json({ error: urlCheck.error, code: "INVALID_BRIDGE_URL" }, { status: 400 });
      }
    }

    const cleanIp = normalizeNullableString(data.ipAddress) ?? null;
    const ipAddress = getClientIp(request);

    const printer = await prisma.$transaction(async (tx) => {
      const created = await tx.printerConfig.create({
        data: {
          branchId: scoped.branchId,
          name: data.name,
          station: data.station,
          mode: data.mode,
          bridgeUrl: cleanBridgeUrl,
          ipAddress: cleanIp,
          port: data.port,
          paperWidth: data.paperWidth,
          copies: data.copies,
          isActive: data.isActive,
        },
      });

      await tx.auditLog.create({
        data: {
          branchId: scoped.branchId,
          userId: auth.userId,
          action: "printer.create",
          entity: "PrinterConfig",
          entityId: created.id,
          newValue: toAuditJson(created),
          ipAddress,
        },
      });

      return created;
    });

    return Response.json({ printer }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "POST /api/admin/printers");
  }
}

export async function PATCH(request: Request) {
  try {
    const guard = await requirePermission("settings.write", { channel: "ADMIN" });
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const parsed = await parseJsonBody(request, PatchPrinterSchema);
    if (!parsed.ok) return parsed.response;
    const data = parsed.data;

    const existing = await prisma.printerConfig.findUnique({
      where: { id: data.id },
    });
    if (!existing) {
      throw new ApiHttpError(404, "Không tìm thấy cấu hình máy in", "NOT_FOUND");
    }

    if (
      !isBranchScopeAllowed({
        role: auth.role,
        userBranchId: auth.branchId,
        requestedBranchId: existing.branchId,
      })
    ) {
      throw new ApiHttpError(403, "Forbidden", "FORBIDDEN");
    }

    const nextBridgeUrl = normalizeNullableString(data.bridgeUrl);
    if (typeof nextBridgeUrl === "string" && nextBridgeUrl.length > 0) {
      const urlCheck = validateBridgeUrl(nextBridgeUrl);
      if (!urlCheck.ok) {
        return Response.json({ error: urlCheck.error, code: "INVALID_BRIDGE_URL" }, { status: 400 });
      }
    }

    const nextIp = normalizeNullableString(data.ipAddress);
    const ipAddress = getClientIp(request);

    const printer = await prisma.$transaction(async (tx) => {
      const updated = await tx.printerConfig.update({
        where: { id: existing.id },
        data: {
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.station !== undefined ? { station: data.station } : {}),
          ...(data.mode !== undefined ? { mode: data.mode } : {}),
          ...(nextBridgeUrl !== undefined ? { bridgeUrl: nextBridgeUrl } : {}),
          ...(nextIp !== undefined ? { ipAddress: nextIp } : {}),
          ...(data.port !== undefined ? { port: data.port } : {}),
          ...(data.paperWidth !== undefined ? { paperWidth: data.paperWidth } : {}),
          ...(data.copies !== undefined ? { copies: data.copies } : {}),
          ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          branchId: existing.branchId,
          userId: auth.userId,
          action: "printer.update",
          entity: "PrinterConfig",
          entityId: existing.id,
          oldValue: toAuditJson(existing),
          newValue: toAuditJson(updated),
          ipAddress,
        },
      });

      return updated;
    });

    return Response.json({ printer });
  } catch (error) {
    return handleAdminApiError(error, "PATCH /api/admin/printers");
  }
}

export async function DELETE(request: Request) {
  try {
    const guard = await requirePermission("settings.write", { channel: "ADMIN" });
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const parsed = await parseDeleteJsonOrQuery(request, DeletePrinterSchema, (url) => {
      const id = url.searchParams.get("id");
      return id ? { id } : undefined;
    });
    if (!parsed.ok) return parsed.response;

    const existing = await prisma.printerConfig.findUnique({
      where: { id: parsed.data.id },
    });
    if (!existing) {
      throw new ApiHttpError(404, "Không tìm thấy cấu hình máy in", "NOT_FOUND");
    }

    if (
      !isBranchScopeAllowed({
        role: auth.role,
        userBranchId: auth.branchId,
        requestedBranchId: existing.branchId,
      })
    ) {
      throw new ApiHttpError(403, "Forbidden", "FORBIDDEN");
    }

    const ipAddress = getClientIp(request);
    await prisma.$transaction(async (tx) => {
      await tx.printerConfig.delete({ where: { id: existing.id } });
      await tx.auditLog.create({
        data: {
          branchId: existing.branchId,
          userId: auth.userId,
          action: "printer.delete",
          entity: "PrinterConfig",
          entityId: existing.id,
          oldValue: toAuditJson(existing),
          ipAddress,
        },
      });
    });

    return Response.json({ ok: true, id: existing.id });
  } catch (error) {
    return handleAdminApiError(error, "DELETE /api/admin/printers");
  }
}
