import crypto from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Role } from "@prisma/client";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { logAudit } from "@/lib/enterprise/audit";
import {
  detectImageMagicBytes,
  MAX_MENU_IMAGE_BYTES,
  MENU_UPLOADS_DIR,
} from "@/lib/uploads/menu-image";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const guard = await requirePermission("menu.write", { channel: "ADMIN" });
  if (!guard.ok) return guard.response;
  const auth = guard.auth;

  if (auth.role !== Role.ADMIN) {
    return Response.json(
      { error: "Chỉ Quản trị HQ (ADMIN) mới có quyền tải ảnh món ăn lên hệ thống.", code: "HQ_ADMIN_ONLY" },
      { status: 403 },
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Response.json({ error: "Dữ liệu tải lên phải là multipart/form-data hợp lệ." }, { status: 400 });
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return Response.json({ error: "Vui lòng chọn tệp ảnh (trường file)." }, { status: 400 });
  }

  if (file.size <= 0) {
    return Response.json({ error: "Tệp ảnh rỗng." }, { status: 400 });
  }

  if (file.size > MAX_MENU_IMAGE_BYTES) {
    return Response.json(
      { error: "Kích thước ảnh tối đa 2 MB. Vui lòng chọn ảnh nhẹ hơn." },
      { status: 413 },
    );
  }

  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  const detected = detectImageMagicBytes(buffer);
  if (!detected) {
    return Response.json(
      { error: "Định dạng ảnh không hợp lệ. Chỉ chấp nhận file ảnh thật JPG, PNG hoặc WebP." },
      { status: 400 },
    );
  }

  const filename = `${crypto.randomUUID()}.${detected.ext}`;
  const targetPath = path.join(MENU_UPLOADS_DIR, filename);

  await mkdir(MENU_UPLOADS_DIR, { recursive: true });
  await writeFile(targetPath, buffer);

  const imageUrl = `/api/uploads/menu/${filename}`;
  await logAudit(
    "menu.upload_image",
    "Product",
    filename,
    { branchId: auth.branchId ?? undefined, userId: auth.userId, ipAddress: getClientIp(request) },
    null,
    { imageUrl, sizeBytes: buffer.length, mime: detected.mime },
  );

  return Response.json(
    {
      imageUrl,
      filename,
      mime: detected.mime,
      sizeBytes: buffer.length,
    },
    { status: 201 },
  );
}
