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
      const poData = (await poRes.json()) as { rows?: PurchaseInvoiceDoc[] };
      const grnData = (await grnRes.json()) as { rows?: PurchaseInvoiceDoc[] };
      const merged = [...(grnData.rows ?? []), ...(poData.rows ?? [])].sort((a, b) =>
        b.createdDate.localeCompare(a.createdDate),
      );
      setDocs(merged);
    },
    [withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    void Promise.resolve().then(async () => {
      if (!alive) return;
      setLoading(true);
      try {
        await loadData(controller.signal);
        if (alive) setError(null);
      } catch (err) {
        if (alive && !controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "Lỗi tải hóa đơn đầu vào");
        }
      } finally {
        if (alive) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [effectiveBranchId, loadData]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return docs.filter((d) => {
      const isFiled = Boolean(d.metadata?.vatFiled || d.metadata?.invoiceNo);
      if (vatFilter === "FILED" && !isFiled) return false;
      if (vatFilter === "PENDING" && isFiled) return false;
      if (!q) return true;
      return `${d.code} ${d.supplier} ${d.metadata?.invoiceNo ?? ""} ${d.metadata?.invoiceSerial ?? ""}`
        .toLowerCase()
        .includes(q);
    });
  }, [docs, search, vatFilter]);

  function openVatEditor(doc: PurchaseInvoiceDoc) {
    setEditing(doc);
    setInvoiceSerial(doc.metadata?.invoiceSerial ?? "1C26TYY");
    setInvoiceNo(doc.metadata?.invoiceNo ?? "");
    setVatRate(String(doc.metadata?.vatRate ?? 8));
    setVatFiled(Boolean(doc.metadata?.vatFiled));
  }

  async function handleSaveVatMeta(e: React.FormEvent) {
    e.preventDefault();
    if (!editing || savingVat) return;
    setSavingVat(true);
    try {
      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editing.id,
          type: editing.type,
          metadata: {
            invoiceSerial: invoiceSerial.trim(),
            invoiceNo: invoiceNo.trim(),
            vatRate: Math.max(0, Math.min(20, toNumber(vatRate, 8))),
            vatFiled,
          },
        }),
      });
      if (!res.ok) throw new Error("Không thể lưu thông tin hóa đơn VAT đầu vào");
      setEditing(null);
      setNotice(`Đã cập nhật hóa đơn VAT đầu vào cho chứng từ ${editing.code}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi lưu VAT đầu vào");
    } finally {
      setSavingVat(false);
    }
  }

  const columns: KiotColumnDef<PurchaseInvoiceDoc>[] = useMemo(
    () => [
      {
        key: "code",
        label: "Mã chứng từ",
        hideable: false,
        render: (d) => (
          <div>
            <div className="font-mono font-bold text-[#0066cc]">{d.code}</div>
            <div className="text-[10px] font-bold text-slate-500">{d.type}</div>
          </div>
        ),
      },
      {
        key: "createdDate",
        label: "Ngày chứng từ",
        render: (d) => <span>{d.createdDate}</span>,
      },
      {
        key: "supplier",
        label: "Nhà cung cấp",
        render: (d) => <span className="font-bold text-slate-900">{d.supplier || "NCC lẻ"}</span>,
      },
      {
        key: "invoiceNo",
        label: "Ký hiệu / Số HĐ VAT",
        render: (d) =>
          d.metadata?.invoiceNo ? (
            <span className="font-mono text-xs font-bold text-emerald-700">
              {d.metadata.invoiceSerial ? `${d.metadata.invoiceSerial} - ` : ""}
              {d.metadata.invoiceNo}
            </span>
          ) : (
            <span className="text-xs italic text-slate-400">Chưa nhập số HĐĐT</span>
          ),
      },
      {
        key: "totalAmount",
        label: "Tổng tiền hàng",
        align: "right",
        render: (d) => <span className="font-bold tabular-nums">{formatVnd(d.totalAmount)}</span>,
      },
      {
        key: "vatAmount",
        label: "Thuế GTGT đầu vào",
        align: "right",
        render: (d) => {
          const rate = toNumber(d.metadata?.vatRate, 8);
          const vatAmt = Math.round((d.totalAmount * rate) / (100 + rate));
          return (
            <div className="tabular-nums">
              <div className="font-bold text-[#0066cc]">{formatVnd(vatAmt)}</div>
              <div className="text-[10px] text-slate-500">Thuế suất {rate}%</div>
            </div>
          );
