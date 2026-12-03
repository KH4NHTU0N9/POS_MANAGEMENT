"use client";

import { Keyboard, X } from "lucide-react";

type ShortcutHelpModalProps = {
  open: boolean;
  onClose: () => void;
};

const SHORTCUTS: Array<{ keys: string; label: string; detail: string }> = [
  { keys: "F1", label: "Đặt bàn lễ tân", detail: "Mở / đóng danh sách đặt bàn hôm nay" },
  { keys: "F2", label: "Đổi chế độ bán", detail: "Chuyển nhanh Tại bàn → Mang đi → Giao hàng" },
  { keys: "F3", label: "Tìm món / Quét SKU", detail: "Đưa con trỏ vào ô tìm kiếm thực đơn" },
  { keys: "F4", label: "Tìm khách hàng", detail: "Đưa con trỏ vào ô tìm khách hàng / tích điểm" },
  { keys: "F6", label: "Giảm giá hóa đơn", detail: "Đưa con trỏ vào ô nhập chiết khấu hóa đơn" },
  { keys: "F7", label: "Quản lý ca & két tiền", detail: "Mở / đóng ngăn kéo ca thu ngân" },
  { keys: "F8", label: "Thanh toán nhanh", detail: "Mở cửa sổ thanh toán ngay (hoặc báo bếp + thanh toán)" },
  { keys: "F9", label: "Thanh toán", detail: "Mở cửa sổ thanh toán đa phương thức" },
  { keys: "F10", label: "Báo bếp", detail: "Gửi các món nháp xuống bếp / bar" },
  { keys: "Home", label: "Phiếu mới", detail: "Tạo nhanh một phiếu bán hàng mới" },
  { keys: "Alt+1", label: "Đổi Bàn / Thực đơn", detail: "Chuyển qua lại tab Phòng bàn & Thực đơn (Mobile/Tablet)" },
  { keys: "Enter", label: "Thêm nhanh theo SKU", detail: "Trong ô tìm món: thêm biến thể khớp mã SKU" },
  { keys: "?", label: "Bảng phím tắt", detail: "Mở / đóng hướng dẫn phím tắt nhanh" },
  { keys: "Esc", label: "Đóng hộp thoại", detail: "Đóng cửa sổ hoặc ngăn kéo đang mở" },
];

export function ShortcutHelpModal({ open, onClose }: ShortcutHelpModalProps) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="pos-shortcut-help-title"
      className="fixed inset-0 z-[115] flex items-center justify-center bg-slate-900/55 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 bg-[#0066cc] px-5 py-3.5 text-white">
          <div className="flex items-center gap-2">
            <Keyboard size={18} />
            <h2 id="pos-shortcut-help-title" className="text-sm font-black tracking-tight">
              Phím tắt vận hành nhanh POS
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng bảng phím tắt"
            className="rounded-lg p-1 text-white/85 hover:bg-white/15 hover:text-white"
          >
            <X size={17} />
          </button>
        </div>

        <div className="max-h-[70vh] overflow-y-auto divide-y divide-slate-100 px-5 py-2">
          {SHORTCUTS.map((item) => (
            <div key={item.keys} className="flex items-center justify-between gap-4 py-2.5">
              <div className="min-w-0">
                <div className="text-xs font-bold text-slate-900">{item.label}</div>
                <div className="text-[11px] font-medium text-slate-500">{item.detail}</div>
              </div>
              <kbd className="shrink-0 rounded-md border border-slate-300 bg-slate-100 px-2.5 py-1 text-xs font-black text-slate-800 shadow-2xs">
                {item.keys}
              </kbd>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-end border-t border-slate-100 bg-slate-50 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-[#0066cc] px-4 py-2 text-xs font-black text-white hover:bg-[#0052a3] transition"
          >
            Đã hiểu (Esc)
          </button>
        </div>
      </div>
    </div>
  );
}
