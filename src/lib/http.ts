import { Prisma } from "@prisma/client";
import type { z } from "zod";

export type ParsedJsonBodyResult<T> =
  | { ok: true; data: T }
  | { ok: false; response: Response };

export async function parseJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<ParsedJsonBodyResult<T>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return {
      ok: false,
      response: Response.json({ error: "Invalid JSON payload" }, { status: 400 }),
    };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: Response.json(
        {
          error: "Invalid payload",
          details: parsed.error.flatten(),
        },
        { status: 400 },
      ),
    };
  }

  return { ok: true, data: parsed.data };
}

function getPrismaErrorCode(error: unknown): string | null {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code;
  }
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return null;
}

export function mapPrismaError(error: unknown, context?: string): Response {
  const code = getPrismaErrorCode(error);
  if (code === "P2002") {
    return Response.json({ error: "Resource already exists", code: "CONFLICT" }, { status: 409 });
  }
  if (code === "P2003") {
    return Response.json({ error: "Invalid reference", code: "BAD_REFERENCE" }, { status: 400 });
  }
  if (code === "P2025") {
    return Response.json({ error: "Resource not found", code: "NOT_FOUND" }, { status: 404 });
  }

  console.error(context ? `[prisma:${context}]` : "[prisma]", error);
  return Response.json({ error: "Internal server error", code: "INTERNAL_ERROR" }, { status: 500 });
}
