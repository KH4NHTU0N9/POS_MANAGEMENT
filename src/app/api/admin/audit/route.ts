import {
  BillPrintType,
  CashDrawerEventType,
  ItemStatus,
  OrderStatus,
  Prisma,
  Role,
  ShiftStatus,
} from "@prisma/client";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { toNumber } from "@/lib/format";
import {
  handleAdminApiError,
  parsePagination,
  resolveScopedBranchId,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

type AuditTab = "overview" | "print_anomalies" | "voids" | "drawer" | "shifts" | "logs";

const VALID_TABS = new Set<AuditTab>([
  "overview",
  "print_anomalies",
  "voids",
  "drawer",
  "shifts",
  "logs",
]);

const RISK_DRAWER_TYPES: CashDrawerEventType[] = [
  CashDrawerEventType.NO_SALE,
  CashDrawerEventType.PAY_OUT,
  CashDrawerEventType.CASH_DROP,
];

const USER_SELECT = {
  id: true,
  name: true,
  email: true,
  phone: true,
} as const;

type UserSnippet = {
  id: string;
  name: string;
  email: string | null;
  phone: string;
};

function formatActor(user: UserSnippet | null | undefined) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name.trim() || user.email || user.phone,
    email: user.email,
    phone: user.phone,
  };
}

function parseTab(raw: string | null): AuditTab {
  if (raw && VALID_TABS.has(raw as AuditTab)) {
    return raw as AuditTab;
  }
  return "overview";
}

function parseDateBoundary(
  raw: string | null,
  boundary: "start" | "end",
): Date | null | "INVALID" {
  if (!raw || raw.trim().length === 0) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const iso =
      boundary === "start"
        ? `${trimmed}T00:00:00.000+07:00`
        : `${trimmed}T23:59:59.999+07:00`;
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "INVALID" : date;
  }
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? "INVALID" : date;
}

