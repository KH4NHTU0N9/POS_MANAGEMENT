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

