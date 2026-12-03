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
