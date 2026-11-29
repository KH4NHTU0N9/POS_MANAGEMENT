import { prisma } from "@/lib/db";
import { mapPrismaError } from "@/lib/http";

export const runtime = "nodejs";

export async function GET() {
  try {
    const branches = await prisma.branch.findMany({
      where: { isActive: true },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        name: true,
        slug: true,
        address: true,
        currency: true,
        taxRate: true,
        serviceChargeRate: true,
      },
      take: 100,
    });

    return Response.json({
      branches: branches.map((b) => ({
        id: b.id,
        name: b.name,
        slug: b.slug || b.id,
        address: b.address ?? "",
        currency: b.currency,
      })),
    });
  } catch (error) {
    return mapPrismaError(error, "GET /api/store");
  }
}
