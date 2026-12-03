import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { mapPrismaError } from "@/lib/http";
import {
  PRINT_TEMPLATE_SETTING_KEY,
  parsePrintTemplatesJson,
} from "@/lib/print/templates";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const guard = await requirePermission("order.read");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const url = new URL(request.url);
    const queryBranchId = url.searchParams.get("branchId")?.trim() || null;

    if (
      queryBranchId &&
      !isBranchScopeAllowed({
        role: auth.role,
        userBranchId: auth.branchId,
        requestedBranchId: queryBranchId,
      })
    ) {
      return Response.json({ error: "Forbidden", code: "FORBIDDEN" }, { status: 403 });
    }

    let branchId = auth.branchId ?? queryBranchId;
    if (!branchId && auth.role === "ADMIN") {
      const first = await prisma.branch.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      });
      branchId = first?.id ?? null;
    }

    if (!branchId) {
      return Response.json({ error: "Branch not selected", code: "BRANCH_REQUIRED" }, { status: 400 });
    }

    const [printers, templateSetting] = await Promise.all([
      prisma.printerConfig.findMany({
        where: { branchId, isActive: true },
        orderBy: [{ station: "asc" }, { name: "asc" }],
      }),
      typeof prisma.branchSetting?.findUnique === "function"
        ? prisma.branchSetting.findUnique({
            where: { branchId_key: { branchId, key: PRINT_TEMPLATE_SETTING_KEY } },
            select: { value: true, enabled: true },
          })
        : Promise.resolve(null),
    ]);

    const templates =
      templateSetting && templateSetting.enabled !== false
        ? parsePrintTemplatesJson(templateSetting.value)
        : parsePrintTemplatesJson(null);

    return Response.json({ printers, templates, branchId });
  } catch (error) {
    return mapPrismaError(error, "GET /api/pos/printers");
  }
}
