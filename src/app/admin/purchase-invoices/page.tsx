"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  Save,
  X,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  KiotWorkspaceLayout,
  type KiotColumnDef,
} from "@/components/admin/KiotWorkspaceLayout";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type PurchaseInvoiceDoc = {
  id: string;
  code: string;
  type: "PO" | "GRN";
  supplier: string;
  warehouse: string;
  totalAmount: number;
  paidAmount: number;
  debtAmount: number;
  createdDate: string;
  status: string;
  rawStatus: string;
  metadata?: {
    invoiceSerial?: string;
    invoiceNo?: string;
    vatRate?: number;
    vatFiled?: boolean;
  } | null;
};

export default function AdminPurchaseInvoicesPage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [docs, setDocs] = useState<PurchaseInvoiceDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [vatFilter, setVatFilter] = useState<"ALL" | "FILED" | "PENDING">("ALL");
  const [selectedDoc, setSelectedDoc] = useState<PurchaseInvoiceDoc | null>(null);

  // Edit VAT metadata modal
  const [editing, setEditing] = useState<PurchaseInvoiceDoc | null>(null);
  const [invoiceSerial, setInvoiceSerial] = useState("");
  const [invoiceNo, setInvoiceNo] = useState("");
  const [vatRate, setVatRate] = useState("8");
  const [vatFiled, setVatFiled] = useState(false);
  const [savingVat, setSavingVat] = useState(false);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      const [poRes, grnRes] = await Promise.all([
        fetch(withBranchParam("/api/admin/documents?type=PO"), { signal, cache: "no-store" }),
        fetch(withBranchParam("/api/admin/documents?type=GRN"), { signal, cache: "no-store" }),
      ]);
      if (!poRes.ok || !grnRes.ok) {
        throw new Error("Không thể tải danh sách chứng từ nhập hàng đầu vào");
      }
