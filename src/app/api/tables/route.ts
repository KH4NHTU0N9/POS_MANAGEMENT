import { TableStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { mapPrismaError } from "@/lib/http";

export const runtime = "nodejs";

const QuerySchema = z.object({
  branchId: z.string().uuid().optional(),
  status: z.nativeEnum(TableStatus).optional(),
  qrToken: z.string().trim().min(1).max(128).optional(),
});

export async function GET(request: Request) {
  try {
    const guard = await requirePermission("table.read");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const url = new URL(request.url);
    const parsed = QuerySchema.safeParse({
      branchId: url.searchParams.get("branchId")?.trim() || undefined,
      status: url.searchParams.get("status")?.trim() || undefined,
      qrToken: url.searchParams.get("qrToken")?.trim() || undefined,
    });
    if (!parsed.success) {
      return Response.json(
        { error: "Invalid query parameters", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const { branchId: queryBranchId, status, qrToken } = parsed.data;
    if (
      queryBranchId &&
      !isBranchScopeAllowed({
        role: auth.role,
        userBranchId: auth.branchId,
        requestedBranchId: queryBranchId,
      })
    ) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }

    const effectiveBranchId = auth.branchId ?? queryBranchId;

    const tables = await prisma.table.findMany({
      where: {
        ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
        ...(status ? { status } : {}),
        ...(qrToken ? { qrToken } : {}),
      },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      take: 200,
    });

    return Response.json({ tables });
  } catch (error) {
    return mapPrismaError(error, "GET /api/tables");
  }
}
