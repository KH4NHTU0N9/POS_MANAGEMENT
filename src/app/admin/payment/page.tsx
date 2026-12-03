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
