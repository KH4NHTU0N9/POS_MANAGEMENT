import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { emitBranchEvent, emitTableEvent, getIO } from "@/lib/realtime";

export const runtime = "nodejs";

const MenuAvailabilityBodySchema = z.object({
  targetType: z.enum(["VARIANT", "MODIFIER_OPTION"]),
  targetId: z.string().uuid(),
  isAvailable: z.boolean(),
  branchId: z.string().uuid().optional(),
});

class AvailabilityError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

