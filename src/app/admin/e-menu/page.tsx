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
