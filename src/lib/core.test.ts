import { describe, expect, it } from "vitest";
import { Role } from "@prisma/client";
import { can, listPermissions } from "@/lib/auth/rbac";
import { signQrSession, verifyQrSession } from "@/lib/auth/qr-token";
import { checkRateLimit, resetRateLimit } from "@/lib/auth/rate-limit";
import { buildCsv, sanitizeCsvCell } from "@/lib/csv";
import { formatVnd, getVnDateKey, getVnRangeStart, toNumber } from "@/lib/format";
import { evaluatePromotion, evaluatePromotions } from "@/lib/enterprise/promotions";
import {
  buildCanonicalQuery,
  hmacSha256Hex,
  hmacSha512Hex,
  verifyMomoSignature,
  verifyVnpaySignature,
} from "@/lib/payments/signature";

