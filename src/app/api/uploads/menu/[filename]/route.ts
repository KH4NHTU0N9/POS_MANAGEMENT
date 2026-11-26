import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  isSafeMenuUploadFilename,
  MENU_UPLOADS_DIR,
  mimeForUploadFilename,
} from "@/lib/uploads/menu-image";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ filename: string }> },
) {
  const { filename } = await context.params;
  if (!filename || !isSafeMenuUploadFilename(filename)) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  const mime = mimeForUploadFilename(filename);
  if (!mime) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  const safePath = path.join(MENU_UPLOADS_DIR, path.basename(filename));
  try {
    const bytes = await readFile(safePath);
    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": mime,
        "Content-Length": String(bytes.length),
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
      },
    });
  } catch {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
}
