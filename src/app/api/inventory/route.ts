import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { toNumber } from "@/lib/format";
import { mapPrismaError } from "@/lib/http";

export const runtime = "nodejs";

const QuerySchema = z.object({
  branchId: z.string().uuid().optional(),
});

export async function GET(request: Request) {
  try {
    const guard = await requirePermission("inventory.read");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const url = new URL(request.url);
    const parsed = QuerySchema.safeParse({
      branchId: url.searchParams.get("branchId")?.trim() || undefined,
    });
    if (!parsed.success) {
      return Response.json(
        { error: "Invalid query parameters", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const queryBranchId = parsed.data.branchId;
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

    const balances = await prisma.inventoryBalance.findMany({
      where: effectiveBranchId ? { branchId: effectiveBranchId } : {},
      include: { material: true },
      orderBy: { material: { name: "asc" } },
      take: 500,
    });

    const items = balances.map((balance) => ({
      id: `${balance.branchId}:${balance.materialId}`,
      branchId: balance.branchId,
      materialId: balance.materialId,
      ingredient: balance.material.name,
      stockQuantity: toNumber(balance.quantity, 0),
      unit: balance.material.unit,
      minThreshold: toNumber(balance.minThreshold, 0),
    }));

    return Response.json({ items });
  } catch (error) {
    return mapPrismaError(error, "GET /api/inventory");
  }
}
