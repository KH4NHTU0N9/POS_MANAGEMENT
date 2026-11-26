import { requirePermission } from "@/lib/auth/guard";
import { mapPrismaError } from "@/lib/http";
import { signDisplayToken } from "@/lib/pos/display-token";
import { resolveScopedBranchId } from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const guard = await requirePermission("order.read");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const url = new URL(request.url);
    const branchScope = await resolveScopedBranchId(
      auth,
      url.searchParams.get("branchId"),
      request,
    );
    if (!branchScope.ok) return branchScope.response;
    const { branchId } = branchScope;

    const token = signDisplayToken(branchId);

    return Response.json({
      token,
      branchId,
      displayUrl: `/display?token=${encodeURIComponent(token)}`,
    });
  } catch (error) {
    return mapPrismaError(error, "GET /api/pos/display/token");
  }
}
