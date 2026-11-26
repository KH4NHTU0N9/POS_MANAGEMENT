import { OrderStatus, PayStatus, Prisma, TableStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { getVnRangeStart, toNumber } from "@/lib/format";
import { mapPrismaError } from "@/lib/http";

export const runtime = "nodejs";

const QuerySchema = z.object({
  branchId: z.string().uuid().optional(),
});

