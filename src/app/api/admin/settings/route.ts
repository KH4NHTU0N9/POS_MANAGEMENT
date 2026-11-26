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
  value: z.string().trim().max(500).optional(),
  enabled: z.boolean().optional(),
  status: z.string().trim().max(30).optional(),
});

const UpdateSettingSchema = z.object({
  id: z.string().trim().min(1),
  branchId: z.string().trim().optional(),
  key: z.string().trim().min(1).max(80).optional(),
  group: z.string().trim().min(1).max(60).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  value: z.string().trim().max(500).optional(),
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

