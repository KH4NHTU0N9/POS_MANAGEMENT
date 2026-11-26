import { describe, expect, it } from "vitest";
import {
  detectImageMagicBytes,
  isSafeMenuUploadFilename,
  mimeForUploadFilename,
  normalizeSafeMenuImageUrl,
} from "@/lib/uploads/menu-image";

describe("menu-image upload security helpers", () => {
  it("detects valid JPEG, PNG, and WebP magic bytes", () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const webp = Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "binary");

    expect(detectImageMagicBytes(jpeg)).toEqual({ ext: "jpg", mime: "image/jpeg" });
    expect(detectImageMagicBytes(png)).toEqual({ ext: "png", mime: "image/png" });
    expect(detectImageMagicBytes(webp)).toEqual({ ext: "webp", mime: "image/webp" });
  });

  it("rejects SVG/HTML/script payloads masquerading as image files", () => {
    expect(detectImageMagicBytes(Buffer.from("<svg onload=alert(1)></svg>"))).toBeNull();
    expect(detectImageMagicBytes(Buffer.from("<html><script>alert(1)</script></html>"))).toBeNull();
    expect(detectImageMagicBytes(Buffer.from("short"))).toBeNull();
  });

  it("validates strict UUID upload filenames and rejects path traversal", () => {
    const valid = "123e4567-e89b-12d3-a456-426614174000.jpg";
    expect(isSafeMenuUploadFilename(valid)).toBe(true);
    expect(mimeForUploadFilename(valid)).toBe("image/jpeg");

    expect(isSafeMenuUploadFilename("../secret.jpg")).toBe(false);
    expect(isSafeMenuUploadFilename("123e4567-e89b-12d3-a456-426614174000.svg")).toBe(false);
    expect(isSafeMenuUploadFilename("dish.jpg")).toBe(false);
    expect(mimeForUploadFilename("../etc/passwd")).toBeNull();
  });

  it("allows only safe same-origin menu image URLs and rejects XSS/external URLs", () => {
    expect(normalizeSafeMenuImageUrl(null)).toBeNull();
    expect(normalizeSafeMenuImageUrl("")).toBeNull();
    expect(normalizeSafeMenuImageUrl("/images/menu/sample-dish.jpg")).toBe("/images/menu/sample-dish.jpg");
    expect(
      normalizeSafeMenuImageUrl("/api/uploads/menu/123e4567-e89b-12d3-a456-426614174000.webp"),
    ).toBe("/api/uploads/menu/123e4567-e89b-12d3-a456-426614174000.webp");

    expect(normalizeSafeMenuImageUrl("javascript:alert(1)")).toBe("INVALID");
    expect(normalizeSafeMenuImageUrl("https://evil.example/img.jpg")).toBe("INVALID");
    expect(normalizeSafeMenuImageUrl("/images/menu/../../etc/passwd")).toBe("INVALID");
  });
});
