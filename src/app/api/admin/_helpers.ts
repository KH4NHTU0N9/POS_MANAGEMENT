import { Prisma, Role } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "@/lib/db";
import type { AuthContext } from "@/lib/auth/session";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import type { DateRangeKey } from "@/lib/format";
import { mapPrismaError, parseJsonBody, type ParsedJsonBodyResult } from "@/lib/http";

export const DEFAULT_LIST_TAKE = 200;
export const MAX_LIST_TAKE = 500;

export type PaginationParams = {
  page: number;
  pageSize: number;
  skip: number;
  take: number;
};

export class ApiHttpError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
    this.code = code;
  }
}

export function handleAdminApiError(error: unknown, context: string): Response {
  if (error instanceof ApiHttpError) {
    return Response.json(
      error.code ? { error: error.message, code: error.code } : { error: error.message },
      { status: error.status },
    );
  }
  return mapPrismaError(error, context);
}

export function parseTake(
  request: Request,
  defaultTake = DEFAULT_LIST_TAKE,
  maxTake = MAX_LIST_TAKE,
): number {
  try {
    const url = new URL(request.url);
    const raw = url.searchParams.get("take") ?? url.searchParams.get("limit");
    if (!raw) return defaultTake;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 1) return defaultTake;
    return Math.min(maxTake, parsed);
  } catch {
    return defaultTake;
  }
}

export function parsePagination(
  request: Request,
  defaultPageSize = 50,
  maxPageSize = 200,
): PaginationParams {
  const safeDefaultSize = Math.max(1, Math.min(maxPageSize, Math.trunc(defaultPageSize)));
  try {
    const url = new URL(request.url);
    const rawPage = url.searchParams.get("page");
    const rawSize =
      url.searchParams.get("pageSize") ??
      url.searchParams.get("take") ??
      url.searchParams.get("limit");

    const parsedPage = rawPage ? Number.parseInt(rawPage, 10) : 1;
    const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;

    const parsedSize = rawSize ? Number.parseInt(rawSize, 10) : safeDefaultSize;
    const pageSize =
      Number.isFinite(parsedSize) && parsedSize >= 1
        ? Math.min(maxPageSize, parsedSize)
        : safeDefaultSize;

    return {
      page,
      pageSize,
      skip: (page - 1) * pageSize,
      take: pageSize,
    };
  } catch {
    return {
      page: 1,
      pageSize: safeDefaultSize,
      skip: 0,
      take: safeDefaultSize,
    };
  }
}

export function parseRangeParam(raw: string | null | undefined): DateRangeKey {
  if (raw === "7d" || raw === "30d" || raw === "today") {
    return raw;
  }
  return "today";
}

export type ScopedBranchResult =
  | { ok: true; branchId: string }
  | { ok: false; response: Response };

