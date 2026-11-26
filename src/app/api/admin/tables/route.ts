import crypto from "node:crypto";
import { OrderStatus, Prisma, TableStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { parseJsonBody } from "@/lib/http";
import { disconnectTableQrSockets, emitBranchEvent, emitTableEvent } from "@/lib/realtime";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  parsePagination,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const QR_TOKEN_REGEX = /^[a-zA-Z0-9_-]+$/;

function generateSecureQrToken(): string {
  return crypto.randomBytes(16).toString("base64url");
}

const CreateTableSchema = z.object({
  branchId: z.string().trim().optional(),
  name: z.string().trim().min(1, "Tên bàn không được trống").max(60),
  qrToken: z
    .union([
      z.literal(""),
      z
        .string()
        .trim()
        .min(2, "QR token tối thiểu 2 ký tự")
        .max(64)
        .regex(QR_TOKEN_REGEX, "QR token chỉ chấp nhận chữ, số, dấu '-' và '_'"),
    ])
    .optional(),
  group: z.string().trim().min(1).max(60).optional(),
  capacity: z.number().int("Sức chứa phải là số nguyên").min(1).max(100).optional(),
  note: z.string().trim().max(255).nullable().optional(),
});

const UpdateTableSchema = z.object({
  id: z.string().trim().min(1),
  branchId: z.string().trim().optional(),
  name: z.string().trim().min(1).max(60).optional(),
  qrToken: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(QR_TOKEN_REGEX, "QR token chỉ chấp nhận chữ, số, dấu '-' và '_'")
    .optional(),
  rotateQr: z.boolean().optional(),
  group: z.string().trim().min(1).max(60).optional(),
  capacity: z.number().int().min(1).max(100).optional(),
  note: z.string().trim().max(255).nullable().optional(),
  status: z.nativeEnum(TableStatus).optional(),
});

const DeleteTableSchema = z.object({
  id: z.string().trim().min(1),
});

const TABLE_SELECT = {
  id: true,
  name: true,
  qrToken: true,
  qrVersion: true,
  status: true,
  group: true,
  capacity: true,
  note: true,
  branchId: true,
} as const;

export async function GET(request: Request) {
  const guard = await requirePermission("table.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      guard.auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;

    const { page, pageSize, skip, take } = parsePagination(request, 100, 500);
    const group = url.searchParams.get("group")?.trim();
    const statusParam = url.searchParams.get("status")?.trim();
    const q = url.searchParams.get("q")?.trim();

    let statusFilter: TableStatus | undefined;
    if (statusParam && statusParam !== "Tất cả" && statusParam.toUpperCase() !== "ALL") {
      const upper = statusParam.toUpperCase();
      if (upper === TableStatus.AVAILABLE) statusFilter = TableStatus.AVAILABLE;
      else if (upper === TableStatus.OCCUPIED) statusFilter = TableStatus.OCCUPIED;
      else return Response.json({ error: "Trạng thái bàn lọc không hợp lệ" }, { status: 400 });
    }

    const where: Prisma.TableWhereInput = {
      branchId: branchScope.branchId,
      ...(group && group !== "Tất cả" && group.toUpperCase() !== "ALL" ? { group } : {}),
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" } },
              { qrToken: { contains: q, mode: "insensitive" } },
              { note: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    const [total, tables] = await Promise.all([
      prisma.table.count({ where }),
      prisma.table.findMany({
        where,
        select: TABLE_SELECT,
        orderBy: [{ group: "asc" }, { name: "asc" }],
        skip,
        take,
      }),
    ]);

    return Response.json({
      tables,
      page,
      pageSize,
      total,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.tables.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("table.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, CreateTableSchema);
  if (!parsed.ok) return parsed.response;

  const url = new URL(request.url);
  const requestedBranchId = parsed.data.branchId ?? url.searchParams.get("branchId");
  const branchScope = await resolveScopedBranchId(auth, requestedBranchId);
  if (!branchScope.ok) return branchScope.response;

  const qrToken =
    parsed.data.qrToken && parsed.data.qrToken.trim().length > 0
      ? parsed.data.qrToken.trim()
      : generateSecureQrToken();

  const ipAddress = getClientIp(request);

  try {
    const table = await prisma.$transaction(async (tx) => {
      const created = await tx.table.create({
        data: {
          branchId: branchScope.branchId,
          name: parsed.data.name,
          qrToken,
          group: parsed.data.group ?? "Tầng 1",
          capacity: parsed.data.capacity ?? 4,
          note: parsed.data.note && parsed.data.note.length > 0 ? parsed.data.note : null,
        },
        select: TABLE_SELECT,
      });

      await tx.auditLog.create({
        data: {
          branchId: branchScope.branchId,
          userId: auth.userId,
          action: "table.create",
          entity: "Table",
          entityId: created.id,
          newValue: toAuditJson(created),
          ipAddress,
        },
      });

      return created;
    });

    emitBranchEvent(branchScope.branchId, "table:updated", table);

    return Response.json({ table }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.tables.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("table.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, UpdateTableSchema);
  if (!parsed.ok) return parsed.response;

  const url = new URL(request.url);
  const requestedBranchId = parsed.data.branchId ?? url.searchParams.get("branchId");
  const branchScope = await resolveScopedBranchId(auth, requestedBranchId);
  if (!branchScope.ok) return branchScope.response;

  const ipAddress = getClientIp(request);
  const { id, name, qrToken, rotateQr, group, capacity, note, status } = parsed.data;

  try {
    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.table.findFirst({
        where: { id, branchId: branchScope.branchId },
        select: TABLE_SELECT,
      });
      if (!existing) {
        throw new ApiHttpError(404, "Không tìm thấy phòng/bàn trong chi nhánh này");
      }

      const normalizedNote =
        note === undefined ? undefined : note && note.length > 0 ? note : null;

      const isRotating = rotateQr === true;
      const nextQrToken = isRotating ? generateSecureQrToken() : qrToken;
      const qrTokenChanged = nextQrToken !== undefined && nextQrToken !== existing.qrToken;

      const updated = await tx.table.update({
        where: { id: existing.id },
        data: {
          ...(name !== undefined ? { name } : {}),
          ...(nextQrToken !== undefined ? { qrToken: nextQrToken } : {}),
          ...(isRotating || qrTokenChanged ? { qrVersion: { increment: 1 } } : {}),
          ...(group !== undefined ? { group } : {}),
          ...(capacity !== undefined ? { capacity } : {}),
          ...(normalizedNote !== undefined ? { note: normalizedNote } : {}),
          ...(status !== undefined ? { status } : {}),
        },
        select: TABLE_SELECT,
      });

      await tx.auditLog.create({
        data: {
          branchId: branchScope.branchId,
          userId: auth.userId,
          action: isRotating ? "table.rotate_qr" : "table.update",
          entity: "Table",
          entityId: updated.id,
          oldValue: toAuditJson(existing),
          newValue: toAuditJson(updated),
          ipAddress,
        },
      });

      return { updated, qrRotated: isRotating || qrTokenChanged };
    });

    emitBranchEvent(branchScope.branchId, "table:updated", result.updated);
    emitTableEvent(result.updated.id, "table:updated", result.updated);
    if (result.qrRotated) {
      void disconnectTableQrSockets(result.updated.id);
    }

    return Response.json({ table: result.updated });
  } catch (error) {
    return handleAdminApiError(error, "admin.tables.PATCH");
  }
}

export async function DELETE(request: Request) {
  const guard = await requirePermission("table.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const url = new URL(request.url);
  const branchScope = await resolveScopedBranchId(auth, url.searchParams.get("branchId"));
  if (!branchScope.ok) return branchScope.response;

  const parsed = await parseDeleteJsonOrQuery(request, DeleteTableSchema, (u) => {
    const id = u.searchParams.get("id");
    return id ? { id } : undefined;
  });
  if (!parsed.ok) return parsed.response;

  const ipAddress = getClientIp(request);
  const { id } = parsed.data;

  try {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.table.findFirst({
        where: { id, branchId: branchScope.branchId },
        select: TABLE_SELECT,
      });
      if (!existing) {
        throw new ApiHttpError(404, "Không tìm thấy phòng/bàn trong chi nhánh này");
      }

      if (existing.status === TableStatus.OCCUPIED) {
        throw new ApiHttpError(409, "Không thể xóa bàn đang có khách phục vụ");
      }

      const activeOrderCount = await tx.order.count({
        where: {
          tableId: existing.id,
          status: { notIn: [OrderStatus.COMPLETED, OrderStatus.CANCELLED] },
        },
      });
      if (activeOrderCount > 0) {
        throw new ApiHttpError(409, "Không thể xóa bàn đang có đơn hàng chưa hoàn tất");
      }

      const historicalOrderCount = await tx.order.count({
        where: { tableId: existing.id },
      });
      if (historicalOrderCount > 0) {
        throw new ApiHttpError(
          409,
          "Bàn đã có lịch sử đơn hàng, không thể xóa để đảm bảo đối soát dữ liệu",
        );
      }

      await tx.table.delete({ where: { id: existing.id } });

      await tx.auditLog.create({
        data: {
          branchId: branchScope.branchId,
          userId: auth.userId,
          action: "table.delete",
          entity: "Table",
          entityId: existing.id,
          oldValue: toAuditJson(existing),
          ipAddress,
        },
      });
    });

    return Response.json({ ok: true, id });
  } catch (error) {
    return handleAdminApiError(error, "admin.tables.DELETE");
  }
}
