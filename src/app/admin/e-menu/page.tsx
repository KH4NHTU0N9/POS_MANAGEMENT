"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  BellRing,
  CheckCircle2,
  ExternalLink,
  Loader2,
  QrCode,
  RefreshCw,
  Save,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Wifi,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";

type EMenuConfig = {
  bannerTitle: string;
  welcomeText: string;
  themeColor: string;
  layoutMode: "AUTO_COMPACT" | "GRID" | "LIST";
  allowCallWaiter: boolean;
  allowCallBill: boolean;
  allowOrderNote: boolean;
  showWifiInfo: boolean;
  wifiName: string;
  wifiPassword: string;
  autoConfirmCustomerOrderMinutes: number;
};

type BranchOption = {
  id: string;
  name: string;
  slug?: string | null;
};

const DEFAULT_CONFIG: EMenuConfig = {
  bannerTitle: "Thực đơn điện tử tại bàn",
  welcomeText: "Chào mừng quý khách! Chọn món trực tiếp trên điện thoại, món sẽ được gửi ngay tới quầy Bếp/Bar.",
  themeColor: "#0066cc",
  layoutMode: "AUTO_COMPACT",
  allowCallWaiter: true,
  allowCallBill: true,
  allowOrderNote: true,
  showWifiInfo: true,
  wifiName: "QUAN_GUEST_WIFI",
  wifiPassword: "",
  autoConfirmCustomerOrderMinutes: 0,
};

function parseBoolString(raw: string | undefined, enabled: boolean | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const v = raw.trim().toLowerCase();
  if (enabled === false) return false;
  if (v === "false" || v === "0" || v === "off" || v === "tắt") return false;
  if (v === "true" || v === "1" || v === "on" || v === "bật") return true;
  return fallback;
}

export default function AdminEMenuPage() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();
  const isAdmin = user?.role === "ADMIN";

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [requireStaffApproval, setRequireStaffApproval] = useState(true);
  const [config, setConfig] = useState<EMenuConfig>(DEFAULT_CONFIG);
  const [branchSlug, setBranchSlug] = useState<string>("");
  const [branchName, setBranchName] = useState<string>("");

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [settingsRes, branchesRes] = await Promise.all([
        fetch(withBranchParam("/api/admin/settings?pageSize=200"), { cache: "no-store" }),
        fetch("/api/admin/branches?take=100", { cache: "no-store" }),
      ]);
      if (!settingsRes.ok) {
        const body = (await settingsRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Lỗi tải thiết lập (${settingsRes.status})`);
      }
      const settingsData = (await settingsRes.json()) as {
        rows?: Array<{ key: string; value: string; enabled: boolean }>;
      };
      const rows = Array.isArray(settingsData.rows) ? settingsData.rows : [];
      const approvalRow = rows.find((r) => r.key === "qr.require_staff_approval");
      setRequireStaffApproval(
        parseBoolString(approvalRow?.value, approvalRow?.enabled, true),
      );

      const cfgRow = rows.find((r) => r.key === "emenu.config");
      if (cfgRow?.value) {
        try {
          const parsed = JSON.parse(cfgRow.value) as Partial<EMenuConfig>;
          setConfig({ ...DEFAULT_CONFIG, ...parsed });
        } catch {
          setConfig(DEFAULT_CONFIG);
        }
      } else {
        setConfig(DEFAULT_CONFIG);
      }

      if (branchesRes.ok) {
        const branchesData = (await branchesRes.json()) as { branches?: BranchOption[] };
        const matched =
          (branchesData.branches ?? []).find((b) => b.id === effectiveBranchId) ??
          (branchesData.branches ?? [])[0];
        if (matched) {
          setBranchSlug(matched.slug || "");
          setBranchName(matched.name || "");
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tải cấu hình E-Menu QR.");
    } finally {
      setLoading(false);
    }
  }, [effectiveBranchId, withBranchParam]);

  useEffect(() => {
    const id = setTimeout(() => {
      void loadAll();
    }, 0);
    return () => clearTimeout(id);
  }, [loadAll]);

  async function handleSave() {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const requests: Array<Promise<Response>> = [
        fetch(withBranchParam("/api/admin/settings"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            upsert: true,
            group: "QR Order",
            key: "emenu.config",
            name: "Cấu hình giao diện & tiện ích E-Menu QR tại bàn",
            value: JSON.stringify(config),
            enabled: true,
          }),
        }),
      ];

      if (isAdmin) {
        requests.push(
          fetch(withBranchParam("/api/admin/settings"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              upsert: true,
              group: "QR Order",
              key: "qr.require_staff_approval",
              name: "Yêu cầu thu ngân/phục vụ duyệt đơn QR trước khi gửi bếp",
              value: requireStaffApproval ? "true" : "false",
              enabled: true,
            }),
          }),
        );
      }

      const responses = await Promise.all(requests);
      for (const res of responses) {
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `Không thể lưu thiết lập (${res.status})`);
        }
      }
      setNotice(
        isAdmin
          ? "Đã lưu toàn bộ cấu hình E-Menu & quy trình duyệt đơn QR."
          : "Đã lưu cấu hình giao diện E-Menu. (Quy tắc duyệt đơn QR chỉ Quản trị viên HQ thay đổi).",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi khi lưu cấu hình E-Menu.");
    } finally {
      setSaving(false);
    }
  }

  const publicStorePath = branchSlug ? `/store/${branchSlug}` : "/store";

  return (
    <AppShell
      title="Gọi món qua mã QR (E-Menu)"
      subtitle="Thiết lập quy trình xác nhận đơn QR tại bàn, nút gọi phục vụ/thanh toán, Wi-Fi khách và giao diện thực đơn điện tử."
      right={
        <div className="flex items-center gap-2">
          <Link
            href="/admin/tables"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
          >
            <QrCode size={14} />
            <span>In mã QR từng bàn</span>
          </Link>
          <Link
            href={publicStorePath}
            target="_blank"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
          >
            <ExternalLink size={14} />
            <span>Xem Storefront</span>
          </Link>
          <button
            type="button"
            onClick={() => void loadAll()}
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
            <span>Lưu cấu hình</span>
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800"
          >
            <AlertCircle size={15} />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800"
          >
            <CheckCircle2 size={15} />
            <span>{notice}</span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* Left & Middle: Settings Forms */}
          <div className="space-y-4 lg:col-span-2">
            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-2.5">
                <div className="flex items-center gap-2">
                  <ShieldCheck size={17} className="text-[#0066cc]" />
                  <h2 className="text-sm font-black text-slate-900">
                    1. Luồng duyệt đơn & bảo mật QR tại bàn
                  </h2>
                </div>
                {!isAdmin && (
                  <span className="rounded bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-800 ring-1 ring-amber-200">
                    Chỉ ADMIN được đổi quyền duyệt
                  </span>
                )}
              </div>

              <label className="flex cursor-pointer items-start justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                <div>
                  <div className="text-xs font-bold text-slate-900">
                    Bắt buộc Thu ngân / Phục vụ xác nhận đơn khách đặt qua QR
                  </div>
                  <p className="mt-1 text-[11px] font-medium text-slate-600">
                    Khi bật: đơn từ khách quét QR tại bàn sẽ hiện chuông chờ duyệt trên POS & Waiter App trước khi in phiếu Bếp/Bar (chống spam/nhầm bàn). Khi tắt: đơn đẩy thẳng xuống màn hình KDS.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={requireStaffApproval}
                  disabled={!isAdmin}
                  onChange={(e) => setRequireStaffApproval(e.target.checked)}
                  className="mt-1 h-4 w-4 accent-[#0066cc] disabled:cursor-not-allowed"
                />
              </label>

              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <BellRing size={15} className="text-[#0066cc]" />
                    <span className="text-xs font-bold text-slate-800">
                      Hiện nút Gọi nhân viên
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={config.allowCallWaiter}
                    onChange={(e) =>
                      setConfig((c) => ({ ...c, allowCallWaiter: e.target.checked }))
                    }
                    className="h-4 w-4 accent-[#0066cc]"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <Sparkles size={15} className="text-emerald-600" />
                    <span className="text-xs font-bold text-slate-800">
                      Hiện nút Yêu cầu thanh toán
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={config.allowCallBill}
                    onChange={(e) =>
                      setConfig((c) => ({ ...c, allowCallBill: e.target.checked }))
                    }
                    className="h-4 w-4 accent-[#0066cc]"
                  />
                </label>
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-3 flex items-center gap-2 border-b border-slate-100 pb-2.5">
                <Smartphone size={17} className="text-[#0066cc]" />
                <h2 className="text-sm font-black text-slate-900">
                  2. Giao diện thực đơn điện tử (Storefront & QR Table)
                </h2>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600">
                    Tiêu đề Banner E-Menu
                  </label>
                  <input
                    value={config.bannerTitle}
                    onChange={(e) =>
                      setConfig((c) => ({ ...c, bannerTitle: e.target.value }))
                    }
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-bold uppercase text-slate-600">
                      Màu chủ đạo
                    </label>
                    <div className="mt-1 flex items-center gap-2">
                      <input
                        type="color"
                        value={config.themeColor}
                        onChange={(e) =>
                          setConfig((c) => ({ ...c, themeColor: e.target.value }))
                        }
                        className="h-9 w-11 cursor-pointer rounded border border-slate-300 p-0.5"
                      />
                      <input
                        value={config.themeColor}
                        onChange={(e) =>
                          setConfig((c) => ({ ...c, themeColor: e.target.value }))
                        }
                        className="h-9 w-full rounded-lg border border-slate-300 px-2 font-mono text-xs font-bold text-slate-800"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold uppercase text-slate-600">
                      Kiểu thẻ món
                    </label>
                    <select
                      value={config.layoutMode}
                      onChange={(e) =>
                        setConfig((c) => ({
                          ...c,
                          layoutMode: e.target.value as EMenuConfig["layoutMode"],
                        }))
                      }
                      className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-900"
                    >
                      <option value="AUTO_COMPACT">Tự động gọn khi không ảnh</option>
                      <option value="GRID">Lưới 2 cột</option>
                      <option value="LIST">Danh sách ngang</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="mt-3">
                <label className="block text-[11px] font-bold uppercase text-slate-600">
                  Lời chào trên đầu thực đơn
                </label>
                <textarea
                  rows={2}
                  value={config.welcomeText}
                  onChange={(e) =>
                    setConfig((c) => ({ ...c, welcomeText: e.target.value }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-xs font-medium text-slate-800 outline-none focus:border-[#0066cc]"
                />
              </div>

              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <label className="flex cursor-pointer items-center justify-between">
                  <span className="flex items-center gap-2 text-xs font-bold text-slate-800">
                    <Wifi size={15} className="text-[#0066cc]" />
                    Hiển thị thông tin Wi-Fi miễn phí cho khách ngay trên trang QR bàn
                  </span>
                  <input
                    type="checkbox"
                    checked={config.showWifiInfo}
                    onChange={(e) =>
                      setConfig((c) => ({ ...c, showWifiInfo: e.target.checked }))
                    }
                    className="h-4 w-4 accent-[#0066cc]"
                  />
                </label>
                {config.showWifiInfo && (
                  <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      value={config.wifiName}
                      onChange={(e) =>
                        setConfig((c) => ({ ...c, wifiName: e.target.value }))
                      }
                      placeholder="Tên Wi-Fi (SSID)"
                      className="h-8 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-800"
                    />
                    <input
                      value={config.wifiPassword}
                      onChange={(e) =>
                        setConfig((c) => ({ ...c, wifiPassword: e.target.value }))
                      }
                      placeholder="Mật khẩu Wi-Fi"
                      className="h-8 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-800"
                    />
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* Right: Live Mobile Phone Preview */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="mb-3 text-xs font-black uppercase tracking-wider text-slate-500">
              Xem trước màn hình khách quét QR
            </div>
            <div className="mx-auto max-w-[290px] overflow-hidden rounded-[26px] border-4 border-slate-800 bg-slate-50 shadow-md">
              <div
                className="px-4 py-4 text-white"
                style={{ backgroundColor: config.themeColor || "#0066cc" }}
              >
                <div className="text-[10px] font-bold uppercase opacity-80">
                  {branchName || "Chi nhánh hiện tại"} • Bàn A05
                </div>
                <div className="mt-0.5 text-sm font-black">{config.bannerTitle}</div>
                <p className="mt-1 line-clamp-2 text-[11px] opacity-90">
                  {config.welcomeText}
                </p>
                {config.showWifiInfo && config.wifiName && (
                  <div className="mt-2 inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-bold">
                    <Wifi size={10} />
                    <span>
                      {config.wifiName}
                      {config.wifiPassword ? ` / ${config.wifiPassword}` : ""}
                    </span>
                  </div>
                )}
              </div>

              <div className="space-y-2 p-3">
                <div className="flex gap-1.5">
                  {config.allowCallWaiter && (
                    <span className="flex-1 rounded-lg border border-blue-200 bg-blue-50 py-1.5 text-center text-[11px] font-bold text-[#0066cc]">
                      Gọi phục vụ
                    </span>
                  )}
                  {config.allowCallBill && (
                    <span className="flex-1 rounded-lg border border-emerald-200 bg-emerald-50 py-1.5 text-center text-[11px] font-bold text-emerald-700">
                      Tính tiền
                    </span>
                  )}
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-900">
                    <span>Cà phê sữa đá Sài Gòn</span>
                    <span className="text-[#0066cc]">35.000 đ</span>
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500">
                    Kiểu hiển thị: {config.layoutMode === "AUTO_COMPACT" ? "Thẻ gọn thông minh" : config.layoutMode}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[11px] font-semibold text-slate-600">
                  Trạng thái duyệt:{" "}
                  <span className="font-bold text-slate-900">
                    {requireStaffApproval ? "Thu ngân duyệt đơn QR" : "Tự động báo bếp KDS"}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
