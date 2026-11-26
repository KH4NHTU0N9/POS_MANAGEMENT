"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Building2, ChevronLeft, ChevronRight, LogOut, Menu, X } from "lucide-react";
import {
  isAggregateSupportedPath,
  useAdminBranch,
  type AdminShellUser,
} from "@/components/AdminBranchContext";

type NavLinkItem = {
  href: string;
  label: string;
  roles?: readonly string[];
  permission?: string;
};

const NAV_ITEMS: readonly NavLinkItem[] = [
  { href: "/admin", label: "Tổng quan", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/menu", label: "Hàng hóa", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/inventory", label: "Tồn kho", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/customers", label: "Khách hàng", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/invoices", label: "Hóa đơn", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/purchases", label: "Nhập hàng", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/purchase-returns", label: "Trả nhập", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/stocktakes", label: "Kiểm kho", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/tables", label: "Phòng/Bàn", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/staff", label: "Nhân viên", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/promotions", label: "Khuyến mại", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/cashflow", label: "Sổ quỹ", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/branches", label: "Chi nhánh", roles: ["ADMIN"], permission: "admin.write" },
  { href: "/pos", label: "Bán hàng", roles: ["ADMIN", "MANAGER"] },
  { href: "/kds", label: "Bếp KDS", roles: ["ADMIN", "MANAGER"] },
  { href: "/admin/reports", label: "Báo cáo", roles: ["ADMIN", "MANAGER"], permission: "report.read" },
  { href: "/admin/audit", label: "Kiểm toán", roles: ["ADMIN", "MANAGER"], permission: "audit.read" },
  { href: "/admin/settings", label: "Thiết lập", roles: ["ADMIN", "MANAGER"], permission: "settings.read" },
];

const ROLE_LABELS: Record<string, string> = {
  ADMIN: "Quản trị viên",
  MANAGER: "Quản lý",
  CASHIER: "Thu ngân",
  WAITER: "Phục vụ",
  CHEF: "Bếp trưởng",
};

function isNavActive(pathname: string | null, href: string): boolean {
  if (!pathname) return false;
  if (href === "/admin") return pathname === "/admin";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function getInitials(user: AdminShellUser | null): string {
  if (!user) return "--";
  const nameTrimmed = user.name?.trim();
  if (nameTrimmed) {
    const words = nameTrimmed.split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      return `${words[0]?.[0] ?? ""}${words[words.length - 1]?.[0] ?? ""}`.toUpperCase();
    }
    return nameTrimmed.slice(0, 2).toUpperCase();
  }
  const source = (user.email || user.phone || user.role || "NV").trim();
  const clean = source.split("@")[0]?.replace(/[^a-zA-Z0-9]/g, "") || "NV";
  return clean.slice(0, 2).toUpperCase();
}

