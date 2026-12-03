export type PrintTemplateGroup = "ORDERS" | "KITCHEN" | "INVENTORY" | "CASHFLOW";
export type PrintPaperSize = "K80" | "K58" | "A4";

export type PrintTemplateConfig = {
  id: string;
  group: PrintTemplateGroup;
  code: string;
  name: string;
  paperSize: PrintPaperSize;
  storeTitle: string;
  headerNote: string;
  footerNote: string;
  showQrPayment: boolean;
  showCashierName: boolean;
  showCustomerInfo: boolean;
  isDefault: boolean;
};

export const PRINT_TEMPLATE_SETTING_KEY = "print_templates.config";

export const DEFAULT_PRINT_TEMPLATES: readonly PrintTemplateConfig[] = [
  {
    id: "tpl-invoice-k80",
    group: "ORDERS",
    code: "INVOICE_K80",
    name: "Mẫu in Hóa đơn (K80)",
    paperSize: "K80",
    storeTitle: "POSmangement F&B",
    headerNote: "Cảm ơn quý khách đã ghé thăm!",
    footerNote: "Quét mã VietQR hoặc kiểm tra kỹ hóa đơn trước khi rời quầy.",
    showQrPayment: true,
    showCashierName: true,
    showCustomerInfo: true,
    isDefault: true,
  },
  {
    id: "tpl-prebill-k80",
    group: "ORDERS",
    code: "PRE_BILL_K80",
    name: "Mẫu in Tạm tính (K80)",
    paperSize: "K80",
    storeTitle: "POSmangement F&B",
    headerNote: "PHIẾU KIỂM ĐỒ TẠM TÍNH",
    footerNote: "Phiếu tạm tính chưa có giá trị thanh toán thuế.",
    showQrPayment: true,
    showCashierName: true,
    showCustomerInfo: true,
    isDefault: true,
  },
  {
    id: "tpl-return-k80",
    group: "ORDERS",
    code: "RETURN_K80",
    name: "Mẫu in Phiếu Trả hàng (K80)",
    paperSize: "K80",
    storeTitle: "POSmangement F&B",
    headerNote: "PHIẾU HOÀN TRẢ HÀNG BÁN",
    footerNote: "Đã kiểm tra hàng hóa và hoàn tiền theo quy định.",
    showQrPayment: false,
    showCashierName: true,
    showCustomerInfo: true,
    isDefault: true,
  },
  {
    id: "tpl-shift-k80",
    group: "ORDERS",
    code: "SHIFT_HANDOFF_K80",
    name: "Phiếu bàn giao ca (K80)",
    paperSize: "K80",
    storeTitle: "POSmangement F&B",
    headerNote: "BIÊN BẢN BÀN GIAO CA THU NGÂN",
    footerNote: "Thu ngân ký xác nhận két tiền cuối ca.",
    showQrPayment: false,
    showCashierName: true,
    showCustomerInfo: false,
    isDefault: true,
  },
  {
    id: "tpl-kitchen-k80",
    group: "KITCHEN",
    code: "KITCHEN_K80",
    name: "Mẫu phiếu Bar / Bếp (K80)",
    paperSize: "K80",
    storeTitle: "PHIẾU CHẾ BIẾN BẾP / BAR",
    headerNote: "Ưu tiên món theo ghi chú & course",
    footerNote: "Báo nhân viên phục vụ ngay khi món READY.",
    showQrPayment: false,
    showCashierName: true,
    showCustomerInfo: false,
    isDefault: true,
  },
  {
    id: "tpl-grn-a4",
    group: "INVENTORY",
    code: "PURCHASE_GRN_A4",
    name: "Phiếu Nhập hàng (A4)",
    paperSize: "A4",
    storeTitle: "PHIẾU NHẬP KHO HÀNG HÓA",
    headerNote: "Theo chứng từ nhà cung cấp đính kèm",
    footerNote: "Thủ kho · Kế toán · Giám đốc ký nhận",
    showQrPayment: false,
    showCashierName: true,
    showCustomerInfo: false,
    isDefault: true,
  },
  {
    id: "tpl-transfer-a4",
    group: "INVENTORY",
    code: "TRANSFER_A4",
    name: "Phiếu Chuyển kho / Trả hàng nhập (A4)",
    paperSize: "A4",
    storeTitle: "PHIẾU ĐIỀU CHUYỂN KHO NỘI BỘ",
    headerNote: "Kiểm đếm đúng số lô FEFO & hạn sử dụng",
    footerNote: "Kho xuất & Kho nhận ký xác nhận",
    showQrPayment: false,
    showCashierName: true,
    showCustomerInfo: false,
    isDefault: true,
  },
  {
    id: "tpl-cashflow-a4",
    group: "CASHFLOW",
    code: "CASH_VOUCHER_A4",
    name: "Phiếu Thu / Phiếu Chi Sổ quỹ (A4)",
    paperSize: "A4",
    storeTitle: "CHỨNG TỪ THU CHI QUỸ TIỀN MẶT",
    headerNote: "Hạch toán sổ quỹ & kế toán nội bộ",
    footerNote: "Người lập · Thủ quỹ · Người nhận tiền",
    showQrPayment: false,
    showCashierName: true,
    showCustomerInfo: true,
    isDefault: true,
  },
];

export function parsePrintTemplatesJson(raw: string | null | undefined): PrintTemplateConfig[] {
  if (!raw || !raw.trim()) return [...DEFAULT_PRINT_TEMPLATES];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return [...DEFAULT_PRINT_TEMPLATES];
    return parsed as PrintTemplateConfig[];
  } catch {
    return [...DEFAULT_PRINT_TEMPLATES];
  }
}
