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

export default async function DocsPage() {
  const session = await requireServerSession({
    channel: "ADMIN",
    roles: [Role.ADMIN, Role.MANAGER],
    redirectTo: "/auth/admin?next=/docs",
  });

  const rawBranches = await prisma.branch.findMany({
    where: {
      isActive: true,
      ...(session.branchId ? { id: session.branchId } : {}),
    },
    select: {
      id: true,
      name: true,
      address: true,
      taxRate: true,
      serviceChargeRate: true,
    },
    orderBy: { createdAt: "asc" },
  });

  const initialUser: AdminShellUser = {
    id: session.userId,
    name: session.name,
    email: session.email,
    phone: session.phone,
    branchId: session.branchId,
    channel: session.channel,
    role: session.role,
    permissions: [...session.permissions],
  };

  const initialBranches: AdminBranchOption[] = rawBranches.map((branch) => ({
    id: branch.id,
    name: branch.name,
    address: branch.address,
    taxRate: toNumber(branch.taxRate, 0.08),
    serviceChargeRate: toNumber(branch.serviceChargeRate, 0),
  }));

  return (
    <AdminBranchProvider initialUser={initialUser} initialBranches={initialBranches}>
      <AppShell
        title="Tài liệu Hệ thống"
        subtitle="Tổng quan kiến trúc vận hành KrinnT POS Enterprise và các phân hệ chính (chỉ dành cho Quản trị & Quản lý)."
      >
        <div className="space-y-6">
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-[#0066cc]">
                <BookOpen size={20} />
              </div>
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  Kiến trúc & Tài liệu tham khảo
                </h2>
                <p className="text-sm text-slate-600">
                  KrinnT POS Enterprise xây dựng trên Next.js App Router, Prisma ORM (PostgreSQL),
                  Socket.io realtime và phân quyền RBAC theo chi nhánh.
                </p>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Yêu cầu sản phẩm (PRD)
                </div>
                <div className="mt-1 text-sm text-slate-700">
                  Tài liệu mô tả luồng bán hàng, QR Ordering, KDS, kho định lượng BOM và kiểm soát
                  công nợ.
                </div>
                <div className="mt-2">
                  <code className="rounded bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 border border-slate-200">
                    docs/PRD.md
                  </code>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Kiến trúc Kỹ thuật
                </div>
                <div className="mt-1 text-sm text-slate-700">
                  Thiết kế lược đồ cơ sở dữ liệu Decimal, bảo mật JWT/RBAC, webhook thanh toán ký số
                  và room Socket.io.
                </div>
                <div className="mt-2">
                  <code className="rounded bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 border border-slate-200">
                    docs/ARCHITECTURE.md
                  </code>
                </div>
              </div>
            </div>
          </section>

          <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {QUICK_LINKS.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className="group flex items-start gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-[#0066cc] hover:shadow-md"
                >
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#0066cc] group-hover:bg-[#0066cc] group-hover:text-white transition">
                    <Icon size={20} />
                  </div>
                  <div>
                    <div className="text-base font-bold text-slate-900 group-hover:text-[#0066cc] transition">
                      {item.title}
                    </div>
                    <p className="mt-1 text-sm text-slate-600">{item.desc}</p>
                  </div>
                </Link>
              );
            })}
          </section>
        </div>
      </AppShell>
    </AdminBranchProvider>
  );
}
