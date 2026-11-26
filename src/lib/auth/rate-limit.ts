export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
};

type BucketEntry = {
  timestamps: number[];
  windowMs: number;
};

type RateLimitGlobal = {
  __posRateLimitStore?: Map<string, BucketEntry>;
};

const globalStore = globalThis as unknown as RateLimitGlobal;

function getStore(): Map<string, BucketEntry> {
  if (!globalStore.__posRateLimitStore) {
    globalStore.__posRateLimitStore = new Map<string, BucketEntry>();
  }
  return globalStore.__posRateLimitStore;
}

function pruneStore(store: Map<string, BucketEntry>, now: number) {
  if (store.size < 1000) return;
  for (const [k, entry] of store.entries()) {
    const cutoff = now - entry.windowMs;
    const recent = entry.timestamps.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      store.delete(k);
    } else {
      entry.timestamps = recent;
    }
  }
}

export function checkRateLimit(
  key: string,
  max: number,
  windowMs: number,
  now: number = Date.now(),
): RateLimitResult {
  const safeMax = Math.max(1, Math.floor(max));
  const safeWindow = Math.max(1000, Math.floor(windowMs));
  const store = getStore();
  pruneStore(store, now);

  const cutoff = now - safeWindow;
  const entry = store.get(key);
  const recent = entry ? entry.timestamps.filter((ts) => ts > cutoff) : [];

  if (recent.length >= safeMax) {
    const oldest = recent[0] ?? now;
    const resetAt = oldest + safeWindow;
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
    store.set(key, { timestamps: recent, windowMs: safeWindow });
    return {
      allowed: false,
      remaining: 0,
      resetAt,
      retryAfterSeconds,
    };
  }

  recent.push(now);
  store.set(key, { timestamps: recent, windowMs: safeWindow });
  const oldest = recent[0] ?? now;
  const resetAt = oldest + safeWindow;

  return {
    allowed: true,
    remaining: Math.max(0, safeMax - recent.length),
    resetAt,
    retryAfterSeconds: 0,
  };
}

// --- Pure-TS IPv4/IPv6 & CIDR Parsing (RFC 4291 / RFC 4632) ---

type ParsedIp = {
  family: 4 | 6;
  value: bigint;
  canonical: string;
};

type ParsedCidr = {
  family: 4 | 6;
  network: bigint;
  mask: bigint;
};

const B0 = BigInt(0);
const B1 = BigInt(1);
const B8 = BigInt(8);
const B16 = BigInt(16);
const B24 = BigInt(24);
const B32 = BigInt(32);
const B128 = BigInt(128);
const B255 = BigInt(255);
const BFFFF = BigInt(0xffff);

const IPV4_MAX_MASK = (B1 << B32) - B1;
const IPV6_MAX_MASK = (B1 << B128) - B1;
const IPV4_MAPPED_PREFIX = BFFFF << B32;

function stripPortAndQuotes(raw: string): string {
  let s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  if (!s) return "";

  // Bracketed IPv6, e.g. [::1]:8080 or [2001:db8::1]
  if (s.startsWith("[")) {
    const closeIdx = s.indexOf("]");
    if (closeIdx > 1) {
      s = s.slice(1, closeIdx);
    }
  } else {
    // IPv4 with port, e.g. 203.0.113.5:54321 (only a single colon)
    const firstColon = s.indexOf(":");
    if (firstColon !== -1 && firstColon === s.lastIndexOf(":")) {
      s = s.slice(0, firstColon);
    }
  }

  // Strip IPv6 zone identifier if present (e.g. fe80::1%en0)
  const zoneIdx = s.indexOf("%");
  if (zoneIdx !== -1) {
    s = s.slice(0, zoneIdx);
  }

  return s.trim();
}

function parseIpv4Int(input: string): bigint | null {
  const parts = input.split(".");
  if (parts.length !== 4) return null;
  let value = B0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith("0")) return null;
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    value = (value << B8) | BigInt(octet);
  }
  return value;
}

function parseIpv6Int(input: string): bigint | null {
  if (!input.includes(":")) return null;
  const lower = input.toLowerCase();

  // Handle embedded IPv4 suffix (e.g. ::ffff:127.0.0.1)
  let working = lower;
  const lastColon = working.lastIndexOf(":");
  if (working.slice(lastColon + 1).includes(".")) {
    const ipv4Tail = parseIpv4Int(working.slice(lastColon + 1));
    if (ipv4Tail === null) return null;
    const high = Number((ipv4Tail >> B16) & BFFFF).toString(16);
    const low = Number(ipv4Tail & BFFFF).toString(16);
    working = `${working.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const doubleColonParts = working.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseGroups = (segment: string): bigint[] | null => {
    if (segment === "") return [];
    const groups = segment.split(":");
    const result: bigint[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      result.push(BigInt(Number.parseInt(g, 16)));
    }
    return result;
  };

  let allGroups: bigint[];
  if (doubleColonParts.length === 2) {
    const left = parseGroups(doubleColonParts[0] ?? "");
    const right = parseGroups(doubleColonParts[1] ?? "");
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    allGroups = [...left, ...Array<bigint>(missing).fill(B0), ...right];
  } else {
    const groups = parseGroups(working);
    if (!groups || groups.length !== 8) return null;
    allGroups = groups;
  }

  let value = B0;
  for (const group of allGroups) {
    value = (value << B16) | group;
  }
  return value;
}

function parseIp(raw: string): ParsedIp | null {
  const cleaned = stripPortAndQuotes(raw);
  if (!cleaned) return null;

  const v4 = parseIpv4Int(cleaned);
  if (v4 !== null) {
    return { family: 4, value: v4, canonical: cleaned };
  }

  const v6 = parseIpv6Int(cleaned);
  if (v6 !== null) {
    return { family: 6, value: v6, canonical: cleaned.toLowerCase() };
  }

  return null;
}

function toIpv4IfMapped(ip: ParsedIp): ParsedIp {
  if (ip.family === 6 && (ip.value >> B32) === BFFFF) {
    const v4 = ip.value & IPV4_MAX_MASK;
    const canonical = `${(v4 >> B24) & B255}.${(v4 >> B16) & B255}.${(v4 >> B8) & B255}.${v4 & B255}`;
    return { family: 4, value: v4, canonical };
  }
  return ip;
}

function buildMask(bits: number, prefixLength: number): bigint {
  if (prefixLength === 0) return B0;
  const full = bits === 32 ? IPV4_MAX_MASK : IPV6_MAX_MASK;
  const shift = BigInt(bits - prefixLength);
  return full ^ ((B1 << shift) - B1);
}

function parseCidrEntry(raw: string): ParsedCidr | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const slashIdx = trimmed.indexOf("/");
  const ipPart = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx).trim();
  const prefixPart = slashIdx === -1 ? null : trimmed.slice(slashIdx + 1).trim();

  const parsed = parseIp(ipPart);
  if (!parsed) return null;

  const normalized = toIpv4IfMapped(parsed);
  const bits = normalized.family === 4 ? 32 : 128;

  let prefixLength = bits;
  if (prefixPart !== null) {
    if (!/^\d{1,3}$/.test(prefixPart)) return null;
    const parsedPrefix = Number.parseInt(prefixPart, 10);
    if (!Number.isInteger(parsedPrefix) || parsedPrefix < 0 || parsedPrefix > bits) {
      return null;
    }
    prefixLength = parsedPrefix;
  }

  const mask = buildMask(bits, prefixLength);
  return {
    family: normalized.family,
    network: normalized.value & mask,
    mask,
  };
}

function parseTrustedProxyCidrs(rawEnv: string | undefined): ParsedCidr[] {
  if (!rawEnv || !rawEnv.trim()) return [];
  const cidrs: ParsedCidr[] = [];
  for (const part of rawEnv.split(",")) {
    const parsed = parseCidrEntry(part);
    if (parsed) cidrs.push(parsed);
  }
  return cidrs;
}

function isIpInCidrs(ip: ParsedIp, cidrs: readonly ParsedCidr[]): boolean {
  const normalized = toIpv4IfMapped(ip);
  for (const cidr of cidrs) {
    if (cidr.family === normalized.family) {
      if ((normalized.value & cidr.mask) === cidr.network) {
        return true;
      }
    } else if (cidr.family === 6 && normalized.family === 4) {
      // Allow matching an IPv4 address against an IPv4-mapped IPv6 CIDR (e.g. ::ffff:10.0.0.0/104)
      const mapped = IPV4_MAPPED_PREFIX | normalized.value;
      if ((mapped & cidr.mask) === cidr.network) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Resolves the client IP address with trusted-proxy CIDR enforcement (OWASP Brute Force Protection).
 * - When `TRUSTED_PROXY_CIDRS` is unset/empty, forwarding headers (`X-Forwarded-For`, `X-Real-IP`)
 *   are ignored completely to prevent header spoofing.
 * - When `TRUSTED_PROXY_CIDRS` is configured, forwarding headers are only trusted if `peerIp`
 *   matches a trusted CIDR (or is unavailable in Next.js App Router), and the rightmost IP in
 *   `X-Forwarded-For` that is NOT inside `TRUSTED_PROXY_CIDRS` is selected.
 */
export function getClientIp(request: Request, peerIp?: string): string {
  const parsedPeer = peerIp ? parseIp(peerIp) : null;
  const fallbackPeer = parsedPeer ? toIpv4IfMapped(parsedPeer).canonical : "direct-client";

  const trustedCidrs = parseTrustedProxyCidrs(process.env["TRUSTED_PROXY_CIDRS"]);
  if (trustedCidrs.length === 0) {
    return fallbackPeer;
  }

  // If a concrete peerIp is provided, it MUST come from a trusted proxy CIDR.
  if (peerIp !== undefined && peerIp.trim().length > 0) {
    if (!parsedPeer || !isIpInCidrs(parsedPeer, trustedCidrs)) {
      return fallbackPeer;
    }
  }

  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const rawParts = forwarded.split(",");
    let leftmostTrusted: ParsedIp | null = null;
    // Walk rightmost -> leftmost; stop immediately on malformed tokens to resist header injection.
    for (let i = rawParts.length - 1; i >= 0; i -= 1) {
      const candidate = parseIp(rawParts[i] ?? "");
      if (!candidate) break;
      if (!isIpInCidrs(candidate, trustedCidrs)) {
        return toIpv4IfMapped(candidate).canonical;
      }
      leftmostTrusted = candidate;
    }
    if (leftmostTrusted) {
      return toIpv4IfMapped(leftmostTrusted).canonical;
    }
  }

  const realIpHeader = request.headers.get("x-real-ip");
  if (realIpHeader) {
    const parsedRealIp = parseIp(realIpHeader);
    if (parsedRealIp) {
      return toIpv4IfMapped(parsedRealIp).canonical;
    }
  }

  return fallbackPeer;
}

function isTestRuntime(): boolean {
  return process.env["VITEST"] === "true" || process.env["NODE_ENV"] === "test";
}

/**
 * PostgreSQL-backed atomic fixed-window rate limiter using `RateLimitBucket`.
 * Falls back to in-memory `checkRateLimit` in Vitest / test environments.
 */
export async function checkPersistentRateLimit(
  key: string,
  max: number,
  windowMs: number,
): Promise<RateLimitResult> {
  const safeMax = Math.max(1, Math.floor(max));
  const safeWindow = Math.max(1000, Math.floor(windowMs));

  if (isTestRuntime()) {
    return checkRateLimit(key, safeMax, safeWindow);
  }

  const nowMs = Date.now();
  const nowDate = new Date(nowMs);
  const expiresDate = new Date(nowMs + safeWindow);

  const { prisma } = await import("@/lib/db");
  const rows = await prisma.$queryRaw<Array<{ count: number; expiresAt: Date | string }>>`
    INSERT INTO "RateLimitBucket" ("key", "count", "windowStart", "expiresAt")
    VALUES (${key}, 1, ${nowDate}, ${expiresDate})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "RateLimitBucket"."expiresAt" <= ${nowDate} THEN 1 ELSE "RateLimitBucket"."count" + 1 END,
      "windowStart" = CASE WHEN "RateLimitBucket"."expiresAt" <= ${nowDate} THEN ${nowDate} ELSE "RateLimitBucket"."windowStart" END,
      "expiresAt" = CASE WHEN "RateLimitBucket"."expiresAt" <= ${nowDate} THEN ${expiresDate} ELSE "RateLimitBucket"."expiresAt" END
    RETURNING "count", "expiresAt"
  `;

  const row = rows[0];
  if (!row) {
    return {
      allowed: false,
      remaining: 0,
      resetAt: expiresDate.getTime(),
      retryAfterSeconds: Math.max(1, Math.ceil(safeWindow / 1000)),
    };
  }

  const count = Number(row.count);
  const resetAt =
    row.expiresAt instanceof Date
      ? row.expiresAt.getTime()
      : new Date(row.expiresAt).getTime();

  if (count > safeMax) {
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - nowMs) / 1000));
    return {
      allowed: false,
      remaining: 0,
      resetAt,
      retryAfterSeconds,
    };
  }

  return {
    allowed: true,
    remaining: Math.max(0, safeMax - count),
    resetAt,
    retryAfterSeconds: 0,
  };
}

/**
 * Dual-key rate limiter enforcing both `(route, ip)` and `(route, normalizedIdentifier)`.
 * Checks IP bucket first so an already-throttled IP cannot exhaust victim identifier buckets.
 */
export async function checkDualKeyRateLimit(params: {
  route: string;
  ip: string;
  identifier?: string;
  maxIp: number;
  maxIdentifier: number;
  windowMs: number;
}): Promise<RateLimitResult> {
  const route = params.route.trim();
  const normalizedIp = params.ip.trim() || "direct-client";
  const ipResult = await checkPersistentRateLimit(
    `${route}:ip:${normalizedIp}`,
    params.maxIp,
    params.windowMs,
  );
  if (!ipResult.allowed) {
    return ipResult;
  }

  const normalizedIdentifier = params.identifier?.trim().toLowerCase();
  if (!normalizedIdentifier) {
    return ipResult;
  }

  const identifierResult = await checkPersistentRateLimit(
    `${route}:id:${normalizedIdentifier}`,
    params.maxIdentifier,
    params.windowMs,
  );
  if (!identifierResult.allowed) {
    return identifierResult;
  }

  return {
    allowed: true,
    remaining: Math.min(ipResult.remaining, identifierResult.remaining),
    resetAt: Math.max(ipResult.resetAt, identifierResult.resetAt),
    retryAfterSeconds: 0,
  };
}

export function resetRateLimit(key?: string) {
  const store = getStore();
  if (key) {
    store.delete(key);
  } else {
    store.clear();
  }
}
