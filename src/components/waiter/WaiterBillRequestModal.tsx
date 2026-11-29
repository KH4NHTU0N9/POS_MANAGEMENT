"use client";

import { useState } from "react";
import { Banknote, BellRing, CreditCard, QrCode, X } from "lucide-react";
import type { WaiterBillRequestType } from "./types";

type WaiterBillRequestModalProps = {
  open: boolean;
  tableName: string;
  submitting: boolean;
  onClose: () => void;
  onSubmit: (type: WaiterBillRequestType, note: string) => void;
};

const BILL_METHODS: Array<{
  type: WaiterBillRequestType;
  label: string;
  icon: React.ReactNode;
}> = [
  { type: "REQUEST_BILL_CASH", label: "Tiền mặt", icon: <Banknote size={18} /> },
  { type: "REQUEST_BILL_CARD", label: "Quẹt thẻ / POS", icon: <CreditCard size={18} /> },
  { type: "REQUEST_BILL_VIETQR", label: "Chuyển khoản VietQR", icon: <QrCode size={18} /> },
];

export function WaiterBillRequestModal({
  open,
  tableName,
  submitting,
  onClose,
  onSubmit,
}: WaiterBillRequestModalProps) {
  const [selectedType, setSelectedType] = useState<WaiterBillRequestType>("REQUEST_BILL_CASH");
  const [note, setNote] = useState("");

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="waiter-bill-req-title"
      className="fixed inset-0 z-[110] flex items-end sm:items-center justify-center bg-slate-900/55 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 id="waiter-bill-req-title" className="text-base font-black text-slate-900">
              Báo thu ngân tính tiền · {tableName}
            </h3>
            <p className="text-xs font-medium text-slate-500">
              Chuông thông báo sẽ reo ngay tại quầy thu ngân POS.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
          >
            <X size={18} />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-2">
          {BILL_METHODS.map((m) => {
            const active = selectedType === m.type;
            return (
              <button
                key={m.type}
                type="button"
                onClick={() => setSelectedType(m.type)}
                className={`flex h-12 items-center gap-3 rounded-xl border-2 px-4 text-sm font-black transition ${
                  active
                    ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                    : "border-slate-200 bg-white text-slate-800"
                }`}
              >
                {m.icon}
                <span>{m.label}</span>
              </button>
            );
          })}
        </div>

        <div>
          <label
            htmlFor="waiter-bill-note"
            className="block text-xs font-bold text-slate-700 mb-1"
          >
            Ghi chú cho thu ngân (không bắt buộc)
          </label>
          <input
            id="waiter-bill-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="VD: Khách xin tách hóa đơn, lấy hóa đơn đỏ..."
            className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-medium text-slate-900"
          />
        </div>

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="h-12 rounded-xl border border-slate-300 px-4 text-sm font-bold text-slate-700"
          >
            Hủy
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => onSubmit(selectedType, note.trim())}
            className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-rose-600 text-sm font-black text-white hover:bg-rose-700 disabled:opacity-50"
          >
            <BellRing size={16} />
            <span>{submitting ? "Đang gửi..." : "Gửi yêu cầu tính tiền"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
