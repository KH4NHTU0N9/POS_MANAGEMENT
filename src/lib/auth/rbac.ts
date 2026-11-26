import type { Role } from "@prisma/client";

export type Permission =
  | "admin.read"
  | "admin.write"
  | "menu.read"
  | "menu.write"
  | "menu.86"
  | "table.read"
  | "table.write"
  | "inventory.read"
  | "inventory.write"
  | "order.read"
  | "order.write"
  | "order.checkout"
  | "order.cancel_paid"
  | "kds.write"
  | "discount.override"
  | "price.override"
  | "payment.refund"
  | "override.approve"
  | "drawer.open_no_sale"
  | "shift.manage"
  | "audit.read"
  | "staff.read"
  | "staff.write"
  | "report.read"
  | "customer.read"
  | "customer.write"
  | "cashflow.read"
  | "cashflow.write"
  | "promotion.read"
  | "promotion.write"
  | "settings.read"
  | "settings.write";

const rolePermissions: Record<Role, readonly Permission[]> = {
  ADMIN: [
    "admin.read",
    "admin.write",
    "menu.read",
    "menu.write",
    "menu.86",
    "table.read",
    "table.write",
    "inventory.read",
    "inventory.write",
    "order.read",
    "order.write",
    "order.checkout",
    "order.cancel_paid",
    "kds.write",
    "discount.override",
    "price.override",
    "payment.refund",
    "override.approve",
    "drawer.open_no_sale",
    "shift.manage",
    "audit.read",
    "staff.read",
    "staff.write",
    "report.read",
    "customer.read",
    "customer.write",
    "cashflow.read",
    "cashflow.write",
    "promotion.read",
    "promotion.write",
    "settings.read",
    "settings.write",
  ],
  MANAGER: [
    "admin.read",
    "menu.read",
    "menu.write",
    "menu.86",
    "table.read",
    "table.write",
    "inventory.read",
    "inventory.write",
    "order.read",
    "order.write",
    "order.checkout",
    "kds.write",
    "discount.override",
    "price.override",
    "payment.refund",
    "override.approve",
    "drawer.open_no_sale",
    "shift.manage",
    "audit.read",
    "staff.read",
    "staff.write",
    "report.read",
    "customer.read",
    "customer.write",
    "cashflow.read",
    "cashflow.write",
    "promotion.read",
    "promotion.write",
    "settings.read",
    "settings.write",
  ],
  CASHIER: [
    "menu.read",
    "table.read",
    "order.read",
    "order.write",
    "order.checkout",
    "shift.manage",
    "customer.read",
    "customer.write",
  ],
  WAITER: ["menu.read", "table.read", "order.read", "order.write"],
  CHEF: ["order.read", "kds.write", "menu.86"],
} as const;

const rolePermissionSets: Record<Role, ReadonlySet<Permission>> = {
  ADMIN: new Set(rolePermissions.ADMIN),
  MANAGER: new Set(rolePermissions.MANAGER),
  CASHIER: new Set(rolePermissions.CASHIER),
  WAITER: new Set(rolePermissions.WAITER),
  CHEF: new Set(rolePermissions.CHEF),
};

export function can(role: Role, permission: Permission): boolean {
  return rolePermissionSets[role]?.has(permission) ?? false;
}

export function listPermissions(role: Role): Permission[] {
  const set = rolePermissionSets[role];
  return set ? [...set] : [];
}
