import { describe, expect, it } from "vitest";
import { Role } from "@prisma/client";
import {
  canApproveOverride,
  canAssignRole,
  canLoginAdminChannel,
  canLoginPosChannel,
  isBranchScopeAllowed,
  isWeakPin,
  sanitizeNextPath,
  validatePasswordPolicy,
  validatePinPolicy,
} from "@/lib/auth/policy";

