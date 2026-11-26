import { z } from "zod";
import { getSessionCookie } from "@/lib/auth/cookies";
import { requireAuth } from "@/lib/auth/session";
import { mapPrismaError } from "@/lib/http";
import { loadMenuProducts } from "@/app/api/orders/_serialize";

export const runtime = "nodejs";

const QuerySchema = z.object({
  branchId: z.string().uuid().optional(),
  includeInactive: z.enum(["true", "false"]).optional(),
});

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const rawBranchId = url.searchParams.get("branchId")?.trim() || undefined;
    const rawIncludeInactive = url.searchParams.get("includeInactive")?.trim() || undefined;

    const parsed = QuerySchema.safeParse({
      branchId: rawBranchId,
      includeInactive: rawIncludeInactive,
    });
    if (!parsed.success) {
      return Response.json(
        { error: "Invalid query parameters", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    let staffBranchId: string | null = null;
    let isAuthenticatedStaff = false;

    const sessionToken = await getSessionCookie();
    if (sessionToken) {
      try {
        const auth = await requireAuth(sessionToken);
        isAuthenticatedStaff = true;
        staffBranchId = auth.branchId;
      } catch {
        // Public menu browsing ignores invalid/expired staff cookie
      }
    }

    const explicitBranchId = parsed.data.branchId ?? null;
    const resolvedBranchId = explicitBranchId ?? staffBranchId ?? null;
    const includeInactive = isAuthenticatedStaff && parsed.data.includeInactive === "true";

    const products = await loadMenuProducts({
      branchId: resolvedBranchId,
      includeInactive,
      allowAnyActivePriceBookFallback: !explicitBranchId,
    });

    return Response.json({ products });
  } catch (error) {
    return mapPrismaError(error, "GET /api/menu");
  }
}
