import { prisma } from "@/lib/db";

export const runtime = "nodejs";

export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return Response.json({ ok: true, db: "up", ts: Date.now() }, { status: 200 });
  } catch (error) {
    console.error("[health] DB check failed:", error);
    return Response.json({ ok: false, db: "down", ts: Date.now() }, { status: 503 });
  }
}
