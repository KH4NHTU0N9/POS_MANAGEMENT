import path from "node:path";

export const MAX_MENU_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB
export const MENU_UPLOADS_DIR = path.join(process.cwd(), "public", "uploads", "menu");

export type DetectedImageFormat = {
  ext: "jpg" | "png" | "webp";
  mime: "image/jpeg" | "image/png" | "image/webp";
};

const SAFE_UPLOAD_FILENAME_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(jpg|png|webp)$/;
const SAFE_STATIC_MENU_IMAGE_RE = /^\/images\/menu\/[a-z0-9][a-z0-9_-]{0,80}\.(jpg|jpeg|png|webp)$/;
const SAFE_UPLOAD_MENU_IMAGE_RE = /^\/api\/uploads\/menu\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(jpg|png|webp)$/;

/**
 * Inspects actual file header magic bytes (OWASP File Upload Cheat Sheet)
 * rather than trusting client-supplied MIME types or file extensions.
 */
export function detectImageMagicBytes(buffer: Buffer): DetectedImageFormat | null {
  if (buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: "png", mime: "image/png" };
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { ext: "webp", mime: "image/webp" };
  }

  return null;
}

export function isSafeMenuUploadFilename(filename: string): boolean {
  return SAFE_UPLOAD_FILENAME_RE.test(filename);
}

export function mimeForUploadFilename(filename: string): string | null {
  if (!isSafeMenuUploadFilename(filename)) return null;
  if (filename.endsWith(".jpg")) return "image/jpeg";
  if (filename.endsWith(".png")) return "image/png";
  if (filename.endsWith(".webp")) return "image/webp";
  return null;
}

/**
 * Allows only strictly validated same-origin menu image paths (/images/menu/* or /api/uploads/menu/*),
 * preventing XSS (javascript:), SSRF, and CSP img-src violations.
 */
export function normalizeSafeMenuImageUrl(raw: unknown): string | null | "INVALID" {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") return "INVALID";
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (SAFE_STATIC_MENU_IMAGE_RE.test(trimmed) || SAFE_UPLOAD_MENU_IMAGE_RE.test(trimmed)) {
    return trimmed;
  }
  return "INVALID";
}
