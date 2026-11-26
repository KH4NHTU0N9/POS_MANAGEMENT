import { prisma } from "@/lib/db";
import { mapPrismaError } from "@/lib/http";

export const runtime = "nodejs";

export async function GET() {
  try {
    const branches = await prisma.branch.findMany({
      where: { isActive: true },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true },
      take: 100,
    });
    return Response.json({ branches });
  } catch (error) {
    return mapPrismaError(error, "GET /api/branches");
  }
}
