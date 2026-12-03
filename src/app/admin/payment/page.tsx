"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Landmark,
  Loader2,
  QrCode,
  RefreshCw,
  Save,
  Smartphone,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { buildVietQrImageUrl } from "@/lib/payments/vietqr";

type VietQrConfig = {
  bankBin: string;
  accountNo: string;
  accountName: string;
  template: "compact2" | "compact" | "qr_only" | "print";
  autoConfirmWebhook: boolean;
  defaultNotePrefix: string;
};

type GatewayItem = {
  id: string;
  name: string;
  enabled: boolean;
  merchantId: string;
  feePct: number;
};

const BANK_OPTIONS = [
  { bin: "970436", label: "VCB — Vietcombank (970436)" },
  { bin: "970407", label: "TCB — Techcombank (970407)" },
  { bin: "970422", label: "MB — MBBank (970422)" },
  { bin: "970416", label: "ACB — Ngân hàng Á Châu (970416)" },
  { bin: "970418", label: "BIDV — Đầu tư & Phát triển (970418)" },
  { bin: "970415", label: "ICB — VietinBank (970415)" },
  { bin: "970432", label: "VPB — VPBank (970432)" },
  { bin: "970423", label: "TPB — TPBank (970423)" },
  { bin: "970403", label: "STB — Sacombank (970403)" },
  { bin: "970405", label: "VBA — Agribank (970405)" },
  { bin: "970441", label: "VIB — Quốc tế VIB (970441)" },
  { bin: "970437", label: "HDB — HDBank (970437)" },
];

const DEFAULT_VIETQR: VietQrConfig = {
  bankBin: "970422",
  accountNo: "0901776487",
  accountName: "KIOTPOS FNB DEMO",
  template: "compact2",
  autoConfirmWebhook: true,
  defaultNotePrefix: "KIOTPOS",
};

const DEFAULT_GATEWAYS: GatewayItem[] = [
  { id: "napas", name: "VietQR / Napas 247 (Biến động số dư)", enabled: true, merchantId: "NAPAS-DEFAULT", feePct: 0 },
  { id: "momo", name: "Ví điện tử MoMo Business", enabled: false, merchantId: "", feePct: 1.1 },
  { id: "vnpay", name: "VNPAY-QR & SmartPOS", enabled: false, merchantId: "", feePct: 1.0 },
  { id: "card", name: "Thẻ Visa / Mastercard / Apple Pay", enabled: true, merchantId: "POS-TERMINAL", feePct: 1.8 },
];

export default function AdminPaymentPage() {
  const { withBranchParam } = useAdminBranch();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [vietQr, setVietQr] = useState<VietQrConfig>(DEFAULT_VIETQR);
  const [gateways, setGateways] = useState<GatewayItem[]>(DEFAULT_GATEWAYS);
  const [testAmount, setTestAmount] = useState(125000);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/settings?pageSize=200"), {
        cache: "no-store",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Không thể tải cấu hình thanh toán (${res.status})`);
      }
      const data = (await res.json()) as {
        rows?: Array<{ key: string; value: string }>;
      };
      const rows = Array.isArray(data.rows) ? data.rows : [];
      const qrRow = rows.find((r) => r.key === "payment.vietqr_config");
      if (qrRow?.value) {
        try {
          setVietQr({ ...DEFAULT_VIETQR, ...(JSON.parse(qrRow.value) as Partial<VietQrConfig>) });
        } catch {
          setVietQr(DEFAULT_VIETQR);
        }
      }
      const gwRow = rows.find((r) => r.key === "payment.gateways");
      if (gwRow?.value) {
        try {
          const parsed = JSON.parse(gwRow.value) as GatewayItem[];
          if (Array.isArray(parsed) && parsed.length > 0) setGateways(parsed);
        } catch {
          setGateways(DEFAULT_GATEWAYS);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tải cài đặt thanh toán.");
    } finally {
      setLoading(false);
    }
  }, [withBranchParam]);

  useEffect(() => {
    const id = setTimeout(() => {
      void loadConfig();
    }, 0);
    return () => clearTimeout(id);
  }, [loadConfig]);

  const previewUrl = useMemo(() => {
    if (!vietQr.bankBin || !vietQr.accountNo) return null;
    try {
      return buildVietQrImageUrl({
        bankBin: vietQr.bankBin,
        accountNo: vietQr.accountNo,
        accountName: vietQr.accountName,
        amount: testAmount > 0 ? testAmount : undefined,
        addInfo: `${vietQr.defaultNotePrefix || "HD"} TEST`,
        template: vietQr.template,
      });
    } catch {
      return null;
    }
  }, [testAmount, vietQr]);

  async function handleSave() {
    if (!vietQr.accountNo.trim()) {
      setError("Vui lòng nhập số tài khoản ngân hàng nhận VietQR.");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const [r1, r2] = await Promise.all([
        fetch(withBranchParam("/api/admin/settings"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            upsert: true,
            group: "Thanh toán",
            key: "payment.vietqr_config",
            name: "Tài khoản nhận chuyển khoản VietQR chi nhánh",
            value: JSON.stringify(vietQr),
            enabled: true,
          }),
        }),
        fetch(withBranchParam("/api/admin/settings"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            upsert: true,
            group: "Thanh toán",
            key: "payment.gateways",
            name: "Cổng thanh toán ví điện tử & thẻ",
            value: JSON.stringify(gateways),
            enabled: true,
          }),
        }),
      ]);

      for (const res of [r1, r2]) {
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `Không thể lưu cài đặt (${res.status})`);
        }
      }
      setNotice("Đã lưu tài khoản VietQR và danh sách cổng thanh toán chi nhánh.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi khi lưu cấu hình thanh toán.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppShell
      title="Thanh toán & QR Ngân hàng"
      subtitle="Thiết lập tài khoản VietQR tự động xác nhận chuyển khoản, Apple Pay / Visa / Napas và ví điện tử cho POS & Màn hình phụ."
      right={
        <div className="flex items-center gap-2">
          <Link
            href="/display"
            target="_blank"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
          >
            <span>Màn hình phụ khách</span>
            <ExternalLink size={13} />
          </Link>
          <button
            type="button"
            onClick={() => void loadConfig()}
            disabled={loading}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-[#0066cc]"
            aria-label="Tải lại"
          >
            <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving || loading}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-60"
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            <span>Lưu thiết lập</span>
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {error && (
          <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800">
            <AlertCircle size={15} />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800">
            <CheckCircle2 size={15} />
            <span>{notice}</span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="space-y-4 lg:col-span-2">
            {/* VietQR Bank Form */}
            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-3 flex items-center gap-2 border-b border-slate-100 pb-2.5">
                <Landmark size={17} className="text-[#0066cc]" />
                <h2 className="text-sm font-black text-slate-900">
                  1. Tài khoản nhận VietQR (Napas 247)
                </h2>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600">
                    Ngân hàng thụ hưởng
                  </label>
                  <select
                    value={vietQr.bankBin}
                    onChange={(e) => setVietQr((v) => ({ ...v, bankBin: e.target.value }))}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold"
                  >
                    {BANK_OPTIONS.map((b) => (
                      <option key={b.bin} value={b.bin}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600">
                    Số tài khoản <span className="text-rose-600">*</span>
                  </label>
                  <input
                    value={vietQr.accountNo}
                    onChange={(e) => setVietQr((v) => ({ ...v, accountNo: e.target.value }))}
                    placeholder="VD: 0901776487"
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 font-mono text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600">
                    Tên chủ tài khoản (Không dấu)
                  </label>
                  <input
                    value={vietQr.accountName}
                    onChange={(e) =>
                      setVietQr((v) => ({ ...v, accountName: e.target.value.toUpperCase() }))
                    }
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs font-bold uppercase"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-bold uppercase text-slate-600">
                      Khung QR
                    </label>
                    <select
                      value={vietQr.template}
                      onChange={(e) =>
                        setVietQr((v) => ({
                          ...v,
                          template: e.target.value as VietQrConfig["template"],
                        }))
                      }
                      className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold"
                    >
                      <option value="compact2">Compact2 (Chuẩn POS)</option>
                      <option value="qr_only">Chỉ mã QR</option>
                      <option value="print">Khổ in quầy</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold uppercase text-slate-600">
                      Tiền tố nội dung CK
                    </label>
                    <input
                      value={vietQr.defaultNotePrefix}
                      onChange={(e) =>
                        setVietQr((v) => ({ ...v, defaultNotePrefix: e.target.value }))
                      }
                      className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2.5 font-mono text-xs font-bold"
                    />
                  </div>
                </div>
              </div>

              <label className="mt-3 flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-bold text-slate-800">
                <span>
                  Tự động báo đã thanh toán trên POS & phát âm báo khi nhận webhook biến động số dư
                </span>
                <input
                  type="checkbox"
                  checked={vietQr.autoConfirmWebhook}
                  onChange={(e) =>
                    setVietQr((v) => ({ ...v, autoConfirmWebhook: e.target.checked }))
                  }
                  className="h-4 w-4 accent-[#0066cc]"
                />
              </label>
            </section>

            {/* Gateways */}
            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-3 flex items-center gap-2 border-b border-slate-100 pb-2.5">
                <CreditCard size={17} className="text-[#0066cc]" />
                <h2 className="text-sm font-black text-slate-900">
                  2. Cổng thanh toán thẻ & ví điện tử
                </h2>
              </div>

              <div className="space-y-2.5">
                {gateways.map((gw, idx) => (
                  <div
                    key={gw.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3"
                  >
                    <div className="flex items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={gw.enabled}
                        onChange={(e) =>
                          setGateways((list) =>
                            list.map((g, i) => (i === idx ? { ...g, enabled: e.target.checked } : g)),
                          )
                        }
                        className="h-4 w-4 accent-[#0066cc]"
                      />
                      <div>
                        <div className="text-xs font-bold text-slate-900">{gw.name}</div>
                        <div className="text-[11px] text-slate-500">Phí giao dịch: {gw.feePct}%</div>
                      </div>
                    </div>
                    <input
                      value={gw.merchantId}
                      onChange={(e) =>
                        setGateways((list) =>
                          list.map((g, i) => (i === idx ? { ...g, merchantId: e.target.value } : g)),
                        )
                      }
                      placeholder="Merchant / Terminal ID"
                      className="h-8 w-44 rounded border border-slate-300 px-2.5 font-mono text-xs font-semibold text-slate-800"
                    />
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Right: Live VietQR Card */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-black uppercase text-slate-700">
                <QrCode size={15} className="text-[#0066cc]" />
                Mã QR thử nghiệm
              </span>
              <span className="flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                <Smartphone size={12} /> Quét thử ngân hàng
              </span>
            </div>

            <div className="mb-3">
              <label className="block text-[11px] font-bold uppercase text-slate-500">
                Số tiền thử (VNĐ)
              </label>
              <input
                type="number"
                min={0}
                step={1000}
                value={testAmount}
                onChange={(e) => setTestAmount(Number(e.target.value))}
                className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs font-black text-[#0066cc]"
              />
            </div>

            {previewUrl ? (
              <div className="flex flex-col items-center rounded-xl border border-slate-200 bg-slate-50 p-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewUrl}
                  alt="VietQR Preview"
                  className="h-auto w-full max-w-[240px] rounded-lg border border-slate-200 bg-white object-contain"
                />
                <div className="mt-2.5 text-center text-[11px] font-semibold text-slate-600">
                  <div>STK: {vietQr.accountNo}</div>
                  <div className="font-bold text-slate-900">{vietQr.accountName}</div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-xs font-semibold text-slate-500">
                Nhập đủ BIN ngân hàng & Số tài khoản để xem trước VietQR động.
              </div>
            )}
          </div>
        </div>
      </div>
    </AppShell>
  );
}
