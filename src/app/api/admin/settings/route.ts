import crypto from "node:crypto";
import { Prisma, Role } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  parsePagination,
  resolveScopedBranchId,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const EXACT_ADMIN_ONLY_KEYS = new Set<string>([
  "inventory.allow_negative",
  "allow_negative_stock",
  "bill.max_pre_bill_prints",
  "discount.override_threshold_pct",
  "qr.require_staff_approval",
  "vat_mode",
]);

function isAdminOnlySettingKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  if (EXACT_ADMIN_ONLY_KEYS.has(normalized)) return true;
  if (normalized.startsWith("tax.")) return true;
  return false;
}

function parseEnabledFromStatus(status: string | undefined): boolean | undefined {
  if (status === undefined) return undefined;
  const trimmed = status.trim();
  const upper = trimmed.toUpperCase();
  if (trimmed === "Bật" || upper === "ON" || upper === "ACTIVE" || upper === "TRUE") return true;
  if (trimmed === "Tắt" || upper === "OFF" || upper === "INACTIVE" || upper === "FALSE") return false;
  return undefined;
}

function slugifySettingKey(group: string, name: string): string {
  const clean = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
  const g = clean(group) || "general";
  const n = clean(name) || "setting";
  return `${g}.${n}`.slice(0, 80);
}

const CreateSettingSchema = z.object({
  branchId: z.string().trim().optional(),
  key: z.string().trim().max(80).optional(),
  group: z.string().trim().min(1, "Nhóm thiết lập không được trống").max(60),
  name: z.string().trim().min(1, "Tên thiết lập không được trống").max(120),
  value: z.string().trim().max(20000).optional(),
  enabled: z.boolean().optional(),
  status: z.string().trim().max(30).optional(),
  upsert: z.boolean().optional(),
});

const UpdateSettingSchema = z.object({
  id: z.string().trim().min(1),
  branchId: z.string().trim().optional(),
  key: z.string().trim().min(1).max(80).optional(),
  group: z.string().trim().min(1).max(60).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  value: z.string().trim().max(20000).optional(),
  enabled: z.boolean().optional(),
  status: z.string().trim().max(30).optional(),
});

const DeleteSettingSchema = z.object({
  id: z.string().trim().min(1),
});

function serializeSetting(s: {
  id: string;
  branchId: string;
  key: string;
  group: string;
  name: string;
  value: string;
  enabled: boolean;
}) {
  return {
    id: s.id,
    branchId: s.branchId,
    key: s.key,
    group: s.group,
    name: s.name,
    value: s.value,
    status: s.enabled ? ("Bật" as const) : ("Tắt" as const),
    enabled: s.enabled,
    adminOnly: isAdminOnlySettingKey(s.key),
  };
}

export async function GET(request: Request) {
  const guard = await requirePermission("settings.read", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      guard.auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;

    const { page, pageSize, skip, take } = parsePagination(request, 50, 200);
    const q = url.searchParams.get("q")?.trim();
    const group = url.searchParams.get("group")?.trim();
    const status = url.searchParams.get("status")?.trim();

    const where: Prisma.BranchSettingWhereInput = {
      branchId: branchScope.branchId,
      ...(group && group !== "Tất cả" && group.toUpperCase() !== "ALL" ? { group } : {}),
      ...(status === "Bật" ? { enabled: true } : status === "Tắt" ? { enabled: false } : {}),
      ...(q
        ? {
            OR: [
              { key: { contains: q, mode: "insensitive" } },
              { name: { contains: q, mode: "insensitive" } },
              { group: { contains: q, mode: "insensitive" } },
              { value: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    const [total, settings] = await Promise.all([
      prisma.branchSetting.count({ where }),
      prisma.branchSetting.findMany({
        where,
        orderBy: [{ group: "asc" }, { name: "asc" }],
        skip,
        take,
      }),
    ]);

    return Response.json({
      rows: settings.map(serializeSetting),
      page,
      pageSize,
      total,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.settings.GET");
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("settings.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, CreateSettingSchema);
  if (!parsed.ok) return parsed.response;

  const url = new URL(request.url);
  const requestedBranchId = parsed.data.branchId ?? url.searchParams.get("branchId");
  const branchScope = await resolveScopedBranchId(auth, requestedBranchId);
  if (!branchScope.ok) return branchScope.response;

  const data = parsed.data;
  const parsedStatusEnabled = parseEnabledFromStatus(data.status);
  if (data.status !== undefined && parsedStatusEnabled === undefined) {
    return Response.json({ error: "Trạng thái phải là Bật hoặc Tắt" }, { status: 400 });
  }
  const enabled = data.enabled ?? parsedStatusEnabled ?? true;
  const ipAddress = getClientIp(request);

  try {
    const row = await prisma.$transaction(async (tx) => {
      let settingKey = data.key && data.key.length > 0 ? data.key : undefined;
      if (!settingKey) {
        const baseKey = slugifySettingKey(data.group, data.name);
        const existingWithKey = await tx.branchSetting.findUnique({
          where: { branchId_key: { branchId: branchScope.branchId, key: baseKey } },
          select: { id: true },
        });
        settingKey = existingWithKey
          ? `${baseKey.slice(0, 70)}_${crypto.randomBytes(2).toString("hex")}`
          : baseKey;
      }

      if (isAdminOnlySettingKey(settingKey) && auth.role !== Role.ADMIN) {
        throw new ApiHttpError(
          403,
          `Thiết lập nhạy cảm "${settingKey}" chỉ được phép cấu hình bởi Quản trị viên HQ (ADMIN)`,
        );
      }

      const existingByKey = data.upsert
        ? await tx.branchSetting.findUnique({
            where: { branchId_key: { branchId: branchScope.branchId, key: settingKey } },
          })
        : null;

      if (existingByKey) {
        const updated = await tx.branchSetting.update({
          where: { id: existingByKey.id },
          data: {
            group: data.group,
            name: data.name,
            value: data.value ?? existingByKey.value,
            enabled,
          },
        });
        const serialized = serializeSetting(updated);
        await tx.auditLog.create({
          data: {
            branchId: branchScope.branchId,
            userId: auth.userId,
            action: "settings.upsert",
            entity: "BranchSetting",
            entityId: updated.id,
            oldValue: toAuditJson(serializeSetting(existingByKey)),
            newValue: toAuditJson(serialized),
            ipAddress,
          },
        });
        return serialized;
      }

      const created = await tx.branchSetting.create({
        data: {
          branchId: branchScope.branchId,
          key: settingKey,
          group: data.group,
          name: data.name,
          value: data.value ?? "",
          enabled,
        },
      });

      const serialized = serializeSetting(created);

      await tx.auditLog.create({
        data: {
          branchId: branchScope.branchId,
          userId: auth.userId,
          action: "settings.create",
          entity: "BranchSetting",
          entityId: created.id,
          newValue: toAuditJson(serialized),
          ipAddress,
        },
      });

      return serialized;
    });

    return Response.json({ row }, { status: 201 });
  } catch (error) {
    return handleAdminApiError(error, "admin.settings.POST");
  }
}

export async function PATCH(request: Request) {
  const guard = await requirePermission("settings.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const parsed = await parseJsonBody(request, UpdateSettingSchema);
  if (!parsed.ok) return parsed.response;

  const url = new URL(request.url);
  const requestedBranchId = parsed.data.branchId ?? url.searchParams.get("branchId");
  const branchScope = await resolveScopedBranchId(auth, requestedBranchId);
  if (!branchScope.ok) return branchScope.response;

  const data = parsed.data;
  const parsedStatusEnabled = parseEnabledFromStatus(data.status);
  if (data.status !== undefined && parsedStatusEnabled === undefined) {
    return Response.json({ error: "Trạng thái phải là Bật hoặc Tắt" }, { status: 400 });
  }
  const nextEnabled = data.enabled ?? parsedStatusEnabled;
  const ipAddress = getClientIp(request);

  try {
    const row = await prisma.$transaction(async (tx) => {
      const existing = await tx.branchSetting.findFirst({
        where: { id: data.id, branchId: branchScope.branchId },
      });
      if (!existing) {
        throw new ApiHttpError(404, "Không tìm thấy thiết lập trong chi nhánh này");
      }

      if (
        (isAdminOnlySettingKey(existing.key) ||
          (data.key !== undefined && isAdminOnlySettingKey(data.key))) &&
        auth.role !== Role.ADMIN
      ) {
        throw new ApiHttpError(
          403,
          `Chỉ Quản trị viên HQ (ADMIN) mới có quyền thay đổi thiết lập bảo mật/thuế/kho "${existing.key}"`,
        );
      }

      const updated = await tx.branchSetting.update({
        where: { id: existing.id },
        data: {
          ...(data.key !== undefined ? { key: data.key } : {}),
          ...(data.group !== undefined ? { group: data.group } : {}),
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.value !== undefined ? { value: data.value } : {}),
          ...(nextEnabled !== undefined ? { enabled: nextEnabled } : {}),
        },
      });

      const oldSerialized = serializeSetting(existing);
      const newSerialized = serializeSetting(updated);

      await tx.auditLog.create({
        data: {
          branchId: branchScope.branchId,
          userId: auth.userId,
          action: "settings.update",
          entity: "BranchSetting",
          entityId: updated.id,
          oldValue: toAuditJson(oldSerialized),
          newValue: toAuditJson(newSerialized),
          ipAddress,
        },
      });

      return newSerialized;
    });

    return Response.json({ row });
  } catch (error) {
    return handleAdminApiError(error, "admin.settings.PATCH");
  }
}

export async function DELETE(request: Request) {
  const guard = await requirePermission("settings.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  const url = new URL(request.url);
  const branchScope = await resolveScopedBranchId(auth, url.searchParams.get("branchId"));
  if (!branchScope.ok) return branchScope.response;

  const parsed = await parseDeleteJsonOrQuery(request, DeleteSettingSchema, (u) => {
    const id = u.searchParams.get("id");
    return id ? { id } : undefined;
  });
  if (!parsed.ok) return parsed.response;

  const ipAddress = getClientIp(request);
  const { id } = parsed.data;

  try {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.branchSetting.findFirst({
        where: { id, branchId: branchScope.branchId },
      });
      if (!existing) {
        throw new ApiHttpError(404, "Không tìm thấy thiết lập trong chi nhánh này");
      }

      if (isAdminOnlySettingKey(existing.key) && auth.role !== Role.ADMIN) {
        throw new ApiHttpError(
          403,
          `Chỉ Quản trị viên HQ (ADMIN) mới có quyền xóa thiết lập nhạy cảm "${existing.key}"`,
        );
      }

      await tx.branchSetting.delete({ where: { id: existing.id } });

      await tx.auditLog.create({
        data: {
          branchId: branchScope.branchId,
          userId: auth.userId,
          action: "settings.delete",
          entity: "BranchSetting",
          entityId: existing.id,
          oldValue: toAuditJson(serializeSetting(existing)),
          ipAddress,
        },
      });
    });

    return Response.json({ ok: true, id });
  } catch (error) {
    return handleAdminApiError(error, "admin.settings.DELETE");
  }
}
