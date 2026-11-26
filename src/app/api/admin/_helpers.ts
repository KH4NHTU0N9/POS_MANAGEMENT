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

/**
 * Resolves and authorizes the active branchId for branch-scoped admin endpoints.
 * - Non-null auth.branchId: enforces strict branch scope match (403 on cross-branch access).
 * - Null auth.branchId (HQ ADMIN):
 *   - If requestedBranchId is omitted (`undefined`) and `request` is provided, extracts `?branchId=`.
 *   - Validates explicit branchId exists and `isActive === true`.
 *   - On read-only `GET` requests when branchId is omitted or `"ALL"`, safely falls back to the
 *     first active branch so legacy GET callers do not fail with `400 Branch not selected`.
 *   - On non-GET mutations without an explicit concrete branchId, returns `400 Branch not selected`.
 */
export async function resolveScopedBranchId(
  auth: AuthContext,
  requestedBranchId?: string | null,
  request?: Request,
): Promise<ScopedBranchResult> {
  let effectiveRequested = requestedBranchId;
  if (effectiveRequested === undefined && request) {
    try {
      effectiveRequested = new URL(request.url).searchParams.get("branchId");
    } catch {
      effectiveRequested = null;
    }
  }

  const cleanedRequested =
    typeof effectiveRequested === "string" && effectiveRequested.trim().length > 0
      ? effectiveRequested.trim()
      : null;

  if (
    cleanedRequested &&
    !isBranchScopeAllowed({
      role: auth.role,
      userBranchId: auth.branchId,
      requestedBranchId: cleanedRequested,
    })
  ) {
    return {
      ok: false,
      response: Response.json({ error: "Branch access denied" }, { status: 403 }),
    };
  }

  if (auth.branchId) {
    return { ok: true, branchId: auth.branchId };
  }

  if (auth.role === Role.ADMIN) {
    const isAllRequested = cleanedRequested?.toUpperCase() === "ALL";

    if (cleanedRequested && !isAllRequested) {
      const branch = await prisma.branch.findUnique({
        where: { id: cleanedRequested },
        select: { id: true, isActive: true },
      });
      if (!branch) {
        return {
          ok: false,
          response: Response.json({ error: "Branch not found" }, { status: 404 }),
        };
      }
      if (!branch.isActive) {
        return {
          ok: false,
          response: Response.json({ error: "Branch is archived" }, { status: 400 }),
        };
      }
      return { ok: true, branchId: branch.id };
    }

    if (request?.method?.toUpperCase() === "GET") {
      const firstActiveBranch = await prisma.branch.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      });
      if (firstActiveBranch) {
        return { ok: true, branchId: firstActiveBranch.id };
      }
      return {
        ok: false,
        response: Response.json({ error: "No active branch found" }, { status: 404 }),
      };
    }
  }

  return {
    ok: false,
    response: Response.json({ error: "Branch not selected" }, { status: 400 }),
  };
}

/**
 * Parses DELETE payload via parseJsonBody, with fallback to query parameter (?id=...)
 * only when the caller sends a query parameter without a JSON body.
 */
export async function parseDeleteJsonOrQuery<T>(
  request: Request,
  schema: z.ZodType<T>,
  extractFromQuery: (url: URL) => unknown,
): Promise<ParsedJsonBodyResult<T>> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  const contentLength = request.headers.get("content-length");
  const hasJsonContent =
    contentType.includes("application/json") || (contentLength !== null && contentLength !== "0");

  if (!hasJsonContent) {
    const url = new URL(request.url);
    const candidate = extractFromQuery(url);
    if (candidate !== undefined) {
      const parsed = schema.safeParse(candidate);
      if (!parsed.success) {
        return {
          ok: false,
          response: Response.json(
            { error: "Invalid payload", details: parsed.error.flatten() },
            { status: 400 },
          ),
        };
      }
      return { ok: true, data: parsed.data };
    }
  }

  return parseJsonBody(request, schema);
}

export function toAuditJson(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (value === null || value === undefined) {
    return Prisma.JsonNull;
  }
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}
