import { TableStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { mapPrismaError } from "@/lib/http";
import { requirePosPermission } from "@/lib/pos/auth";
import { posError, posSuccess } from "@/lib/pos/http";

export const runtime = "nodejs";

const QuerySchema = z.object({
  status: z.nativeEnum(TableStatus).optional(),
  keyword: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export async function GET(request: Request) {
  try {
    const authResult = await requirePosPermission("table.read");
    if (!authResult.ok) return authResult.response;
    const auth = authResult.auth;

    const url = new URL(request.url);
    const parsed = QuerySchema.safeParse({
      status: url.searchParams.get("status")?.trim() || undefined,
      keyword: url.searchParams.get("keyword")?.trim() || undefined,
      limit: url.searchParams.get("limit")?.trim() || undefined,
    });

    if (!parsed.success) {
      return posError("VALIDATION_ERROR", "Invalid query parameters", 400, parsed.error.flatten());
    }

    const { status, keyword, limit = 200 } = parsed.data;

    const tables = await prisma.table.findMany({
      where: {
        branchId: auth.branchId,
        ...(status ? { status } : {}),
        ...(keyword
          ? {
              OR: [
                { name: { contains: keyword, mode: "insensitive" } },
                { qrToken: { contains: keyword, mode: "insensitive" } },
                { group: { contains: keyword, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      orderBy: { name: "asc" },
      take: limit,
    });

    return posSuccess({ tables });
  } catch (error) {
    return mapPrismaError(error, "GET /api/pos/tables");
  }
}
