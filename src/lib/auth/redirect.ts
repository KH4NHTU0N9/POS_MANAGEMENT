/**
 * Browser-safe redirect target sanitizer (no server/@prisma/client imports).
 * Prevents Open Redirect vulnerabilities (e.g., https://evil.com, //evil.com, /\evil.com).
 */
export function sanitizeNextPath(next: string | null | undefined, fallback = "/admin"): string {
  if (typeof next !== "string") return fallback;
  const trimmed = next.trim();
  if (!trimmed) return fallback;
  if (!trimmed.startsWith("/")) return fallback;
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return fallback;
  if (trimmed.includes("\\") || /[\u0000-\u001F\u007F]/.test(trimmed)) return fallback;

  try {
    const parsed = new URL(trimmed, "http://krinnt.local");
    if (parsed.origin !== "http://krinnt.local") return fallback;
    if (!parsed.pathname.startsWith("/")) return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
