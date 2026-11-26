import Link from "next/link";
import { Role } from "@prisma/client";
import { BookOpen, ChefHat, LayoutDashboard, ShieldAlert, Store } from "lucide-react";
import { requireServerSession } from "@/lib/auth/dal";
import { prisma } from "@/lib/db";
import { toNumber } from "@/lib/format";
import {
  AdminBranchProvider,
  type AdminBranchOption,
  type AdminShellUser,
} from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";

export const dynamic = "force-dynamic";

const QUICK_LINKS = [
  {
    href: "/admin",
    title: "Trang Quản trị (Admin)",
    desc: "Theo dõi doanh thu, hàng hóa, tồn kho, nhân sự, sổ quỹ và báo cáo tổng hợp.",
    icon: LayoutDashboard,
  },
  {
    href: "/pos",
    title: "Màn hình Thu ngân (POS)",
    desc: "Tạo đơn tại bàn/mang đi/giao hàng, báo bếp realtime, thanh toán đa phương thức và in hóa đơn.",
    icon: Store,
  },
  {
    href: "/kds",
    title: "Màn hình Bếp (KDS)",
    desc: "Nhận ticket realtime phân tách theo trạm Bếp Nóng, Bếp Lạnh, Quầy Bar với cảnh báo SLA.",
    icon: ChefHat,
  },
  {
    href: "/admin/audit",
    title: "Kiểm toán & Chống gian lận",
    desc: "Giám sát chênh lệch in tạm tính, hủy món sau báo bếp, mở két không bán hàng và lệch ca thu ngân.",
    icon: ShieldAlert,
  },
];

