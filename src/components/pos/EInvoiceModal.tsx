"use client";

import { useState } from "react";
import { AlertCircle, CheckCircle2, FileCheck2, X } from "lucide-react";

type EInvoiceModalProps = {
  open: boolean;
  orderId: string;
  defaultBuyerName?: string;
  onClose: () => void;
};

export function EInvoiceModal({
  open,
  orderId,
  defaultBuyerName = "Khách lẻ",
  onClose,
}: EInvoiceModalProps) {
  const [provider, setProvider] = useState<
    "SANDBOX" | "MISA_MEINVOICE" | "VNPT_INVOICE" | "VIETTEL_SINVOICE"
  >("SANDBOX");
  const [buyerName, setBuyerName] = useState(defaultBuyerName);
  const [buyerTaxCode, setBuyerTaxCode] = useState("");
  const [buyerAddress, setBuyerAddress] = useState("");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issuedInfo, setIssuedInfo] = useState<{
    invoiceNo: string | null;
    serial: string | null;
    lookupCode: string | null;
    lookupUrl: string | null;
  } | null>(null);

  if (!open) return null;

  async function handleIssue(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch(`/api/pos/orders/${encodeURIComponent(orderId)}/e-invoice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          provider,
          buyerName: buyerName.trim() || "Khách lẻ",
          buyerTaxCode: buyerTaxCode.trim() || null,
          buyerAddress: buyerAddress.trim() || null,
          buyerEmail: buyerEmail.trim() || null,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: { message?: string } | string;
        data?: {
          record?: {
            invoiceNo: string | null;
            serial: string | null;
            lookupCode: string | null;
            lookupUrl: string | null;
          };
        };
      };
      if (!res.ok || !json.data?.record) {
        const msg =
          typeof json.error === "string"
            ? json.error
            : json.error?.message || "Phát hành HĐĐT thất bại";
        throw new Error(msg);
      }
      setIssuedInfo(json.data.record);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi phát hành HĐĐT");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/60 p-4">
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl text-xs">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h3 className="flex items-center gap-2 text-sm font-black text-slate-900">
            <FileCheck2 size={17} className="text-[#0066cc]" /> Phát hành Hóa đơn điện tử
          </h3>
          <button type="button" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        {issuedInfo ? (
          <div className="mt-4 space-y-3 text-center">
            <CheckCircle2 size={36} className="mx-auto text-emerald-600" />
            <div className="text-sm font-black text-slate-900">Đã phát hành HĐĐT thành công!</div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-left space-y-1">
              <div>
                Ký hiệu / Số:{" "}
                <b>
                  {issuedInfo.serial} - {issuedInfo.invoiceNo}
                </b>
              </div>
              <div>
                Mã tra cứu: <b className="font-mono">{issuedInfo.lookupCode}</b>
              </div>
              {issuedInfo.lookupUrl && (
                <div className="break-all text-[#0066cc]">{issuedInfo.lookupUrl}</div>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="h-9 w-full rounded-xl bg-[#0066cc] font-bold text-white"
            >
              Đóng
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void handleIssue(e)} className="mt-3 space-y-3">
            {error && (
              <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
                <AlertCircle size={15} /> {error}
              </div>
            )}
            <div>
              <label className="mb-1 block font-bold text-slate-700">Nhà cung cấp</label>
              <select
                value={provider}
                onChange={(e) =>
                  setProvider(
                    e.target.value as
                      | "SANDBOX"
                      | "MISA_MEINVOICE"
                      | "VNPT_INVOICE"
                      | "VIETTEL_SINVOICE",
                  )
                }
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm"
              >
                <option value="SANDBOX">Sandbox NĐ 123 / TT 78</option>
                <option value="MISA_MEINVOICE">MISA meInvoice</option>
                <option value="VNPT_INVOICE">VNPT Invoice</option>
                <option value="VIETTEL_SINVOICE">Viettel sInvoice</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-700">Tên người mua / Công ty</label>
              <input
                value={buyerName}
                onChange={(e) => setBuyerName(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block font-bold text-slate-700">Mã số thuế (MST)</label>
                <input
                  value={buyerTaxCode}
                  onChange={(e) => setBuyerTaxCode(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Email nhận HĐ</label>
                <input
                  type="email"
                  value={buyerEmail}
                  onChange={(e) => setBuyerEmail(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-700">Địa chỉ</label>
              <input
                value={buyerAddress}
                onChange={(e) => setBuyerAddress(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="h-9 rounded-xl border border-slate-200 px-4 font-bold"
              >
                Đóng
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="h-9 rounded-xl bg-[#0066cc] px-4 font-bold text-white"
              >
                {submitting ? "Đang phát hành..." : "Phát hành ngay"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
