// Browser-safe RBAC catalog (zero @prisma/client or @/lib/db runtime imports)

export const ROLE_NAMES = ["ADMIN", "MANAGER", "CASHIER", "WAITER", "CHEF"] as const;
export type RoleName = (typeof ROLE_NAMES)[number];

export const ROLE_DISPLAY_NAMES: Record<RoleName, string> = {
  ADMIN: "Quản trị viên HQ (ADMIN)",
  MANAGER: "Quản lý Chi nhánh (MANAGER)",
  CASHIER: "Thu ngân (CASHIER)",
  WAITER: "Phục vụ (WAITER)",
  CHEF: "Bếp / Quầy bar (CHEF)",
};

export const ALL_PERMISSIONS = [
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
] as const;

export type Permission = (typeof ALL_PERMISSIONS)[number];

export type PermissionGroup =
  | "Hệ thống"
  | "Thực đơn"
  | "Kho hàng"
  | "Phòng/Bàn"
  | "Đơn hàng & POS"
  | "Khách hàng & KM"
  | "Tài chính & Báo cáo"
  | "Nhân sự";

export type PermissionCatalogItem = {
  code: Permission;
  group: PermissionGroup;
  label: string;
  description: string;
};

export const PERMISSION_GROUPS: readonly PermissionGroup[] = [
  "Hệ thống",
  "Thực đơn",
  "Kho hàng",
  "Phòng/Bàn",
  "Đơn hàng & POS",
  "Khách hàng & KM",
  "Tài chính & Báo cáo",
  "Nhân sự",
];

export const PERMISSION_CATALOG: readonly PermissionCatalogItem[] = [
  { code: "admin.read", group: "Hệ thống", label: "Xem cổng quản trị", description: "Truy cập giao diện quản trị và danh sách dữ liệu" },
  { code: "admin.write", group: "Hệ thống", label: "Quản trị hệ thống HQ", description: "Quản lý chi nhánh và ma trận phân quyền" },
  { code: "settings.read", group: "Hệ thống", label: "Xem thiết lập", description: "Xem cấu hình cửa hàng, thuế và máy in" },
  { code: "settings.write", group: "Hệ thống", label: "Sửa thiết lập", description: "Thay đổi thiết lập hệ thống, thuế và máy in" },
  { code: "audit.read", group: "Hệ thống", label: "Xem kiểm toán", description: "Tra cứu nhật ký AuditLog và cảnh báo gian lận" },

  { code: "menu.read", group: "Thực đơn", label: "Xem thực đơn", description: "Xem danh sách món ăn, biến thể và giá bán" },
  { code: "menu.write", group: "Thực đơn", label: "Sửa thực đơn", description: "Thêm/sửa/xóa món ăn, topping, BOM và bảng giá" },
  { code: "menu.86", group: "Thực đơn", label: "Báo hết món (86)", description: "Bật/tắt trạng thái còn món tức thì trên POS & QR" },

  { code: "inventory.read", group: "Kho hàng", label: "Xem tồn kho", description: "Xem tồn kho FEFO, lô hàng, phiếu nhập/xuất/kiểm" },
  { code: "inventory.write", group: "Kho hàng", label: "Thao tác kho", description: "Tạo/duyệt phiếu nhập, trả nhập, chuyển kho, hủy, nội bộ" },

  { code: "table.read", group: "Phòng/Bàn", label: "Xem phòng/bàn", description: "Xem sơ đồ bàn, trạng thái bàn và đặt bàn" },
  { code: "table.write", group: "Phòng/Bàn", label: "Quản lý phòng/bàn", description: "Tạo/sửa bàn, QR bàn và xác nhận đặt bàn" },

  { code: "order.read", group: "Đơn hàng & POS", label: "Xem đơn hàng", description: "Xem đơn tại bàn, mang đi, giao hàng và KDS" },
  { code: "order.write", group: "Đơn hàng & POS", label: "Tạo/cập nhật đơn", description: "Gọi món, tách/gộp/chuyển bàn, gửi bếp" },
  { code: "order.checkout", group: "Đơn hàng & POS", label: "Thanh toán hóa đơn", description: "Thu tiền khách hàng, in bill, chốt đơn" },
  { code: "order.cancel_paid", group: "Đơn hàng & POS", label: "Hủy đơn đã thanh toán", description: "Quyền đặc biệt hủy hóa đơn đã thu tiền" },
  { code: "kds.write", group: "Đơn hàng & POS", label: "Thao tác bếp KDS", description: "Nhận chế biến và hoàn thành món tại KDS" },
  { code: "discount.override", group: "Đơn hàng & POS", label: "Giảm giá vượt ngưỡng", description: "Áp dụng chiết khấu vượt ngưỡng chuẩn" },
  { code: "price.override", group: "Đơn hàng & POS", label: "Sửa giá bán tại quầy", description: "Điều chỉnh đơn giá trực tiếp trên POS" },
  { code: "payment.refund", group: "Đơn hàng & POS", label: "Hoàn tiền & Trả hàng", description: "Xử lý hoàn tiền và lập phiếu trả hàng bán" },
  { code: "override.approve", group: "Đơn hàng & POS", label: "Duyệt PIN Quản lý", description: "Phê duyệt thao tác nhạy cảm (hủy món, giảm giá, in lại)" },
  { code: "drawer.open_no_sale", group: "Đơn hàng & POS", label: "Mở két không bán", description: "Mở ngăn kéo tiền mặt ngoài giao dịch bán hàng" },
  { code: "shift.manage", group: "Đơn hàng & POS", label: "Quản lý ca thu ngân", description: "Mở ca, nộp/rút tiền và đóng ca mù (Blind Shift)" },

  { code: "customer.read", group: "Khách hàng & KM", label: "Xem khách hàng", description: "Tra cứu hồ sơ, điểm tích lũy và công nợ khách" },
  { code: "customer.write", group: "Khách hàng & KM", label: "Quản lý khách hàng", description: "Thêm/sửa khách hàng, hạn mức nợ, nhắc nợ" },
  { code: "promotion.read", group: "Khách hàng & KM", label: "Xem khuyến mại", description: "Xem chương trình khuyến mại, voucher và chiến dịch" },
  { code: "promotion.write", group: "Khách hàng & KM", label: "Quản lý khuyến mại", description: "Tạo/sửa khuyến mại, phát hành voucher, gửi marketing" },

  { code: "cashflow.read", group: "Tài chính & Báo cáo", label: "Xem sổ quỹ", description: "Xem phiếu thu/chi tiền mặt và đối soát quỹ" },
  { code: "cashflow.write", group: "Tài chính & Báo cáo", label: "Lập thu/chi sổ quỹ", description: "Tạo phiếu thu chi, thanh toán công nợ & lương" },
  { code: "report.read", group: "Tài chính & Báo cáo", label: "Xem báo cáo & P&L", description: "Xem dashboard tổng quan, báo cáo lợi nhuận và dự báo" },

  { code: "staff.read", group: "Nhân sự", label: "Xem nhân sự & công", description: "Xem danh sách nhân viên, lịch làm việc, chấm công, lương" },
  { code: "staff.write", group: "Nhân sự", label: "Quản lý nhân sự & lương", description: "Thêm/sửa nhân viên, xếp ca, chốt công và tính lương" },
];

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleName, readonly Permission[]> = {
  ADMIN: [...ALL_PERMISSIONS],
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

export const LOCKED_ADMIN_PERMISSIONS: readonly Permission[] = [
  "admin.read",
  "admin.write",
  "staff.read",
  "staff.write",
  "settings.read",
  "settings.write",
] as const;

export const ALL_PERMISSION_SET: ReadonlySet<string> = new Set<string>(ALL_PERMISSIONS);
export const LOCKED_ADMIN_PERMISSION_SET: ReadonlySet<string> = new Set<string>(LOCKED_ADMIN_PERMISSIONS);

export function isValidPermissionCode(code: string): code is Permission {
  return ALL_PERMISSION_SET.has(code);
}
