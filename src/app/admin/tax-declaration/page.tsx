"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  Save,
  ShieldAlert,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type TaxProfile = {
  taxpayerName: string;
  taxCode: string;
  businessSector: "FNB_DINE_IN" | "FNB_RETAIL" | "SERVICE";
  declarationMethod: "HKD_TT40" | "KHAU_TRU_VAT";
  vatRatePct: number;
  pitRatePct: number;
  filingFrequency: "QUARTERLY" | "MONTHLY";
  taxOfficeName: string;
};

type InvoiceSummaryRow = {
  id: string;
  code: string;
  createdAt: string;
  customerName: string;
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  totalAmount: number;
  paymentStatus: string;
  channel: string;
};

type EInvoiceItem = {
  id: string;
  invoiceNo: string;
  status: string;
  totalAmount: number;
  taxAmount: number;
};

const DEFAULT_PROFILE: TaxProfile = {
  taxpayerName: "Hộ kinh doanh Ẩm thực KiotPOS",
  taxCode: "0312345678-001",
  businessSector: "FNB_DINE_IN",
  declarationMethod: "HKD_TT40",
  vatRatePct: 3,
  pitRatePct: 1.5,
  filingFrequency: "QUARTERLY",
  taxOfficeName: "Chi cục Thuế khu vực",
};

export default function AdminTaxDeclarationPage() {
  const { user, withBranchParam } = useAdminBranch();
  const isAdmin = user?.role === "ADMIN";

  const [range, setRange] = useState<"30d" | "7d" | "today">("30d");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [profile, setProfile] = useState<TaxProfile>(DEFAULT_PROFILE);
  const [revenue, setRevenue] = useState(0);
  const [collectedVat, setCollectedVat] = useState(0);
  const [invoices, setInvoices] = useState<InvoiceSummaryRow[]>([]);
  const [eInvoices, setEInvoices] = useState<EInvoiceItem[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sumRes, invRes, einvRes, setRes] = await Promise.all([
        fetch(withBranchParam(`/api/admin/reports/summary?range=${range}`), { cache: "no-store" }),
        fetch(withBranchParam(`/api/admin/invoices?range=${range}&pageSize=100`), {
          cache: "no-store",
        }),
        fetch(withBranchParam(`/api/admin/e-invoices?pageSize=100`), { cache: "no-store" }),
        fetch(withBranchParam(`/api/admin/settings?pageSize=200`), { cache: "no-store" }),
      ]);

      if (sumRes.ok) {
        const s = (await sumRes.json()) as {
          kpis?: { revenue?: number; taxTotal?: number };
        };
        setRevenue(toNumber(s.kpis?.revenue, 0));
        setCollectedVat(toNumber(s.kpis?.taxTotal, 0));
      }
      if (invRes.ok) {
        const invData = (await invRes.json()) as { rows?: InvoiceSummaryRow[] };
        setInvoices(Array.isArray(invData.rows) ? invData.rows : []);
      }
      if (einvRes.ok) {
        const eData = (await einvRes.json()) as { rows?: EInvoiceItem[] };
        setEInvoices(Array.isArray(eData.rows) ? eData.rows : []);
      }
      if (setRes.ok) {
        const settings = (await setRes.json()) as {
          rows?: Array<{ key: string; value: string }>;
        };
        const row = (settings.rows ?? []).find((r) => r.key === "tax.declaration_profile");
        if (row?.value) {
          try {
            setProfile({ ...DEFAULT_PROFILE, ...(JSON.parse(row.value) as Partial<TaxProfile>) });
          } catch {
            setProfile(DEFAULT_PROFILE);
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tải dữ liệu kê khai thuế.");
    } finally {
      setLoading(false);
    }
  }, [range, withBranchParam]);

  useEffect(() => {
    const id = setTimeout(() => {
      void loadData();
    }, 0);
    return () => clearTimeout(id);
  }, [loadData]);

  const metrics = useMemo(() => {
    const issuedCount = eInvoices.filter((e) => e.status === "ISSUED").length;
    const draftCount = eInvoices.filter((e) => e.status !== "ISSUED").length;
    const estimatedVat =
      profile.declarationMethod === "HKD_TT40"
        ? Math.round((revenue * profile.vatRatePct) / 100)
        : Math.round(collectedVat);
    const estimatedPit =
      profile.declarationMethod === "HKD_TT40"
        ? Math.round((revenue * profile.pitRatePct) / 100)
        : 0;
    return {
      issuedCount,
      draftCount,
      estimatedVat,
      estimatedPit,
      totalTaxPayable: estimatedVat + estimatedPit,
    };
  }, [collectedVat, eInvoices, profile, revenue]);

  async function handleSaveProfile() {
    if (!isAdmin) {
      setError("Chỉ Quản trị viên HQ (ADMIN) mới được phép thay đổi hồ sơ thuế (tax.*).");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/settings"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          upsert: true,
          group: "Thuế",
          key: "tax.declaration_profile",
          name: "Hồ sơ kê khai thuế Hộ kinh doanh / DN (TT40 & NĐ70)",
          value: JSON.stringify(profile),
          enabled: true,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Không thể lưu hồ sơ thuế (${res.status})`);
      }
      setNotice("Đã lưu hồ sơ kê khai thuế.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi khi lưu hồ sơ thuế.");
    } finally {
      setSaving(false);
    }
  }

  function exportBangKe01() {
    const headers = [
      "STT",
      "Mã hóa đơn",
      "Ngày lập",
      "Khách hàng",
      "Kênh bán",
      "Doanh thu trước thuế",
      "Giảm giá",
      "VAT thu trên bill",
      "Tổng thanh toán",
      "Trạng thái",
    ];
    const rows = invoices.map((inv, idx) => [
      String(idx + 1),
      inv.code,
      inv.createdAt.slice(0, 10),
      inv.customerName || "Khách lẻ",
      inv.channel,
      String(Math.round(toNumber(inv.subtotal, 0))),
      String(Math.round(toNumber(inv.discountAmount, 0))),
      String(Math.round(toNumber(inv.taxAmount, 0))),
      String(Math.round(toNumber(inv.totalAmount, 0))),
      inv.paymentStatus,
    ]);
    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `bang-ke-01-cnkd-${profile.taxCode}-${getVnDateKey()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất bảng kê ${invoices.length} hóa đơn theo mẫu 01/CNKD.`);
  }

  return (
    <AppShell
      title="Kê khai thuế & Kế toán HKD"
      subtitle="Tổng hợp doanh thu tính thuế GTGT/TNCN (Thông tư 40/2021/TT-BTC), đối chiếu HĐĐT NĐ 70/2025 và xuất bảng kê 01/CNKD."
      right={
        <div className="flex items-center gap-2">
          <select
            value={range}
            onChange={(e) => setRange(e.target.value as "30d" | "7d" | "today")}
            className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700"
          >
            <option value="today">Hôm nay</option>
            <option value="7d">7 ngày qua</option>
            <option value="30d">30 ngày / Tháng này</option>
          </select>
          <button
            type="button"
            onClick={exportBangKe01}
            disabled={invoices.length === 0}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <Download size={14} />
            <span>Xuất Bảng kê 01/CNKD</span>
          </button>
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-[#0066cc]"
            aria-label="Tải lại"
          >
            <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {!isAdmin && (
          <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-semibold text-amber-900">
            <ShieldAlert size={15} />
            <span>
              Chỉnh sửa hồ sơ mã số thuế & tỷ lệ thuế (<code>tax.declaration_profile</code>) yêu cầu quyền Quản trị viên HQ (ADMIN).
            </span>
          </div>
        )}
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

        {/* KPI Strip */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-[11px] font-bold uppercase text-slate-500">
              Doanh thu chịu thuế
            </div>
            <div className="mt-1.5 text-xl font-black text-slate-900">{formatVnd(revenue)}</div>
            <div className="mt-0.5 text-[11px] text-slate-500">{invoices.length} hóa đơn</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-[11px] font-bold uppercase text-slate-500">
              Thuế GTGT dự kiến ({profile.declarationMethod === "HKD_TT40" ? `${profile.vatRatePct}% trực tiếp` : "Theo hóa đơn"})
            </div>
            <div className="mt-1.5 text-xl font-black text-[#0066cc]">
              {formatVnd(metrics.estimatedVat)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              Đã thu trên bill: {formatVnd(collectedVat)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-[11px] font-bold uppercase text-slate-500">
              Thuế TNCN HKD ({profile.pitRatePct}%)
            </div>
            <div className="mt-1.5 text-xl font-black text-amber-700">
              {formatVnd(metrics.estimatedPit)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              Tổng thuế phải nộp: {formatVnd(metrics.totalTaxPayable)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-[11px] font-bold uppercase text-slate-500">
              HĐĐT kết nối CQT
            </div>
            <div className="mt-1.5 text-xl font-black text-emerald-700">
              {metrics.issuedCount} đã ký
            </div>
            <Link
              href="/admin/e-invoices"
              className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-bold text-[#0066cc] hover:underline"
            >
              <span>{metrics.draftCount} chưa phát hành →</span>
              <ExternalLink size={11} />
            </Link>
          </div>
        </div>

        {/* Profile + Invoice Table */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <h2 className="text-sm font-black text-slate-900">Hồ sơ người nộp thuế</h2>
              <FileSpreadsheet size={16} className="text-[#0066cc]" />
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-600">
                Tên HKD / Doanh nghiệp
              </label>
              <input
                value={profile.taxpayerName}
                onChange={(e) => setProfile((p) => ({ ...p, taxpayerName: e.target.value }))}
                className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs font-semibold"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-600">
                  Mã số thuế
                </label>
                <input
                  value={profile.taxCode}
                  onChange={(e) => setProfile((p) => ({ ...p, taxCode: e.target.value }))}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 font-mono text-xs font-bold"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-600">
                  Kỳ kê khai
                </label>
                <select
                  value={profile.filingFrequency}
                  onChange={(e) =>
                    setProfile((p) => ({
                      ...p,
                      filingFrequency: e.target.value as TaxProfile["filingFrequency"],
                    }))
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold"
                >
                  <option value="QUARTERLY">Theo Quý</option>
                  <option value="MONTHLY">Theo Tháng</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-600">
                Phương pháp tính thuế
              </label>
              <select
                value={profile.declarationMethod}
                onChange={(e) =>
                  setProfile((p) => ({
                    ...p,
                    declarationMethod: e.target.value as TaxProfile["declarationMethod"],
                  }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold"
              >
                <option value="HKD_TT40">Khoán / Kê khai trực tiếp % doanh thu (TT40)</option>
                <option value="KHAU_TRU_VAT">Khấu trừ VAT đầu ra – đầu vào</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-600">
                  Tỷ lệ GTGT (%)
                </label>
                <input
                  type="number"
                  step={0.5}
                  value={profile.vatRatePct}
                  onChange={(e) =>
                    setProfile((p) => ({ ...p, vatRatePct: Number(e.target.value) }))
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs font-bold"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-600">
                  Tỷ lệ TNCN (%)
                </label>
                <input
                  type="number"
                  step={0.5}
                  value={profile.pitRatePct}
                  onChange={(e) =>
                    setProfile((p) => ({ ...p, pitRatePct: Number(e.target.value) }))
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs font-bold"
                />
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleSaveProfile()}
              disabled={saving || !isAdmin}
              className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-[#0066cc] text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
            >
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              <span>Lưu hồ sơ kê khai</span>
            </button>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm lg:col-span-2">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-black text-slate-900">
                Bảng kê hóa đơn bán ra ({invoices.length})
              </h2>
              <Link
                href="/admin/purchase-invoices"
                className="text-xs font-bold text-[#0066cc] hover:underline"
              >
                Đối chiếu VAT đầu vào →
              </Link>
            </div>
            {invoices.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 p-8 text-center text-xs font-semibold text-slate-500">
                Không có hóa đơn phát sinh trong khoảng thời gian đã chọn.
              </div>
            ) : (
              <div className="max-h-[380px] overflow-auto">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[11px] font-bold uppercase text-slate-600">
                    <tr>
                      <th className="px-2.5 py-2">Mã HĐ</th>
                      <th className="px-2.5 py-2">Ngày</th>
                      <th className="px-2.5 py-2">Khách hàng</th>
                      <th className="px-2.5 py-2 text-right">Doanh thu</th>
                      <th className="px-2.5 py-2 text-right">Thuế VAT</th>
                      <th className="px-2.5 py-2 text-right">Tổng tiền</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {invoices.slice(0, 50).map((inv) => (
                      <tr key={inv.id} className="hover:bg-slate-50/60">
                        <td className="px-2.5 py-2 font-mono font-bold text-[#0066cc]">
                          {inv.code}
                        </td>
                        <td className="px-2.5 py-2 text-slate-600">{inv.createdAt.slice(0, 10)}</td>
                        <td className="px-2.5 py-2 font-semibold text-slate-800">
                          {inv.customerName || "Khách lẻ"}
                        </td>
                        <td className="px-2.5 py-2 text-right font-semibold">
                          {formatVnd(inv.subtotal)}
                        </td>
                        <td className="px-2.5 py-2 text-right font-semibold text-slate-600">
                          {formatVnd(inv.taxAmount)}
                        </td>
                        <td className="px-2.5 py-2 text-right font-black text-slate-900">
                          {formatVnd(inv.totalAmount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>
    </AppShell>
  );
}
