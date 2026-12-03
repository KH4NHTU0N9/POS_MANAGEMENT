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
