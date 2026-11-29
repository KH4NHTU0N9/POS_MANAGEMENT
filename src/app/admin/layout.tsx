import React from "react";
import { Role } from "@prisma/client";
import { requireServerSession } from "@/lib/auth/dal";
import { prisma } from "@/lib/db";
import { toNumber } from "@/lib/format";
import {
  AdminBranchProvider,
  type AdminBranchOption,
  type AdminShellUser,
} from "@/components/AdminBranchContext";

export const dynamic = "force-dynamic";

export default async function AdminLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const session = await requireServerSession({
    channel: "ADMIN",
    roles: [Role.ADMIN, Role.MANAGER],
    redirectTo: "/auth/admin",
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
    twoFactorEnabled: session.twoFactorEnabled,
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
      {children}
    </AdminBranchProvider>
  );
}
