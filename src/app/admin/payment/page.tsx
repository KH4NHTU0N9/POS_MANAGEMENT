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

