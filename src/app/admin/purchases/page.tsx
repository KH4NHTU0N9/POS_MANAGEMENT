"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  PackageCheck,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type InboundDocType = "PO" | "GRN";

type MaterialCatalogItem = {
  id: string;
  name: string;
  unit: string;
  stockQuantity: number;
};

type DocumentLineDto = {
  id: string;
  materialId: string;
  material: { id: string; name: string; unit: string };
  quantity: number;
  unitCost: number;
  batchCode: string | null;
  expiryDate: string | null;
};

type SupplierOption = {
  id: string;
  code: string;
  name: string;
  phone: string;
  debt: number;
};

type InboundDocumentDto = {
  id: string;
  branchId: string;
  type: InboundDocType;
  code: string;
  supplierId?: string | null;
  supplierRef?: {
    id: string;
    code: string;
    name: string;
    phone: string | null;
    email: string | null;
  } | null;
  supplier: string;
  warehouse: string;
  itemCount: number;
  totalAmount: number;
  paidAmount?: number;
  debtAmount?: number;
  createdDate: string;
  status: string;
  rawStatus: string;
  lines: DocumentLineDto[];
};

type DraftPurchaseLine = {
  key: string;
  materialId: string;
  quantity: string;
  unitCost: string;
  batchCode: string;
  expiryDate: string;
};

const WAREHOUSE_OPTIONS = ["Kho trung tâm", "Bếp nóng", "Bếp lạnh", "Quầy bar"];

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền thao tác chứng từ nhập hàng.";
  return `${fallback} (HTTP ${res.status})`;
}

function generateDocCode(type: InboundDocType): string {
  const datePart = getVnDateKey().replace(/-/g, "").slice(2);
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `${type === "GRN" ? "GRN" : "PN"}${datePart}-${rand}`;
}

function formatDateShort(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(d);
}

export default function PurchasesPage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [docs, setDocs] = useState<InboundDocumentDto[]>([]);
  const [materials, setMaterials] = useState<MaterialCatalogItem[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"ALL" | InboundDocType>("ALL");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [completingId, setCompletingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Modal state
  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [editingDoc, setEditingDoc] = useState<InboundDocumentDto | null>(null);
  const [docType, setDocType] = useState<InboundDocType>("PO");
  const [code, setCode] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [supplier, setSupplier] = useState("");
  const [warehouse, setWarehouse] = useState("Kho trung tâm");
  const [createdDate, setCreatedDate] = useState(getVnDateKey());
  const [paidAmount, setPaidAmount] = useState("0");
  const [lines, setLines] = useState<DraftPurchaseLine[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      const [poRes, grnRes, invRes, bomRes, supRes] = await Promise.all([
        fetch(withBranchParam("/api/admin/documents?type=PO"), { signal, cache: "no-store" }),
        fetch(withBranchParam("/api/admin/documents?type=GRN"), { signal, cache: "no-store" }),
        fetch(withBranchParam("/api/admin/inventory"), { signal, cache: "no-store" }),
        fetch("/api/admin/bom", { signal, cache: "no-store" }).catch(() => null),
        fetch(withBranchParam("/api/admin/suppliers?status=active&take=300"), {
          signal,
          cache: "no-store",
        }).catch(() => null),
      ]);

      if (!poRes.ok) throw new Error(await extractError(poRes, "Không thể tải danh sách phiếu nhập"));
      if (!grnRes.ok) throw new Error(await extractError(grnRes, "Không thể tải phiếu GRN"));

      const poData = (await poRes.json()) as { rows?: InboundDocumentDto[] };
      const grnData = (await grnRes.json()) as { rows?: InboundDocumentDto[] };

      const mergedDocs = [
        ...(Array.isArray(poData.rows) ? poData.rows : []),
        ...(Array.isArray(grnData.rows) ? grnData.rows : []),
      ].sort((a, b) => {
        if (a.createdDate !== b.createdDate) return b.createdDate.localeCompare(a.createdDate);
        return b.code.localeCompare(a.code);
      });

      const matMap = new Map<string, MaterialCatalogItem>();
      if (invRes.ok) {
        const invData = (await invRes.json()) as {
          items?: Array<{ id: string; ingredient: string; unit: string; stockQuantity: number }>;
        };
        for (const item of Array.isArray(invData.items) ? invData.items : []) {
          matMap.set(item.id, {
            id: item.id,
            name: item.ingredient,
            unit: item.unit,
            stockQuantity: toNumber(item.stockQuantity, 0),
          });
        }
      }
      if (bomRes && bomRes.ok) {
        const bomData = (await bomRes.json()) as {
          materials?: Array<{ id: string; name: string; unit: string }>;
        };
        for (const mat of Array.isArray(bomData.materials) ? bomData.materials : []) {
          if (!matMap.has(mat.id)) {
            matMap.set(mat.id, { id: mat.id, name: mat.name, unit: mat.unit, stockQuantity: 0 });
          }
        }
      }

      const activeSuppliers: SupplierOption[] = [];
      if (supRes && supRes.ok) {
        const supData = (await supRes.json()) as { rows?: SupplierOption[] };
        for (const s of Array.isArray(supData.rows) ? supData.rows : []) {
          activeSuppliers.push({
            id: s.id,
            code: s.code,
            name: s.name,
            phone: s.phone ?? "",
            debt: toNumber(s.debt, 0),
          });
        }
      }

      const sortedMaterials = [...matMap.values()].sort((a, b) => a.name.localeCompare(b.name, "vi"));
      return { mergedDocs, sortedMaterials, activeSuppliers };
    },
    [withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function init() {
      try {
        const { mergedDocs, sortedMaterials, activeSuppliers } = await loadData(controller.signal);
        if (!alive) return;
        setDocs(mergedDocs);
        setMaterials(sortedMaterials);
        setSuppliers(activeSuppliers);
        setError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Không thể tải chứng từ nhập hàng.");
      } finally {
        if (alive) setLoading(false);
      }
    }

    void init();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [loadData, effectiveBranchId]);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const { mergedDocs, sortedMaterials, activeSuppliers } = await loadData();
      setDocs(mergedDocs);
      setMaterials(sortedMaterials);
      setSuppliers(activeSuppliers);
      setError(null);
      setNotice("Đã đồng bộ danh sách phiếu nhập hàng.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi đồng bộ dữ liệu.");
    } finally {
      setRefreshing(false);
    }
  }

  function createEmptyLine(): DraftPurchaseLine {
    return {
      key: `ln-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      materialId: materials[0]?.id ?? "",
      quantity: "1",
      unitCost: "0",
      batchCode: "",
      expiryDate: "",
    };
  }

  function openCreateModal(defaultType: InboundDocType = "PO") {
    setEditingDoc(null);
    setDocType(defaultType);
    setCode(generateDocCode(defaultType));
    setSupplierId("");
    setSupplier("");
    setWarehouse("Kho trung tâm");
    setCreatedDate(getVnDateKey());
    setPaidAmount("0");
    setLines([createEmptyLine()]);
    setFormError(null);
    setModalMode("create");
  }

  function openEditModal(doc: InboundDocumentDto) {
    setEditingDoc(doc);
    setDocType(doc.type);
    setCode(doc.code);
    setSupplierId(doc.supplierId ?? "");
    setSupplier(doc.supplier);
    setWarehouse(doc.warehouse || "Kho trung tâm");
    setCreatedDate(doc.createdDate || getVnDateKey());
    setPaidAmount(String(toNumber(doc.paidAmount, 0)));
    setLines(
      doc.lines.length > 0
        ? doc.lines.map((l) => ({
            key: l.id,
            materialId: l.materialId,
            quantity: String(l.quantity),
            unitCost: String(l.unitCost),
            batchCode: l.batchCode ?? "",
            expiryDate: l.expiryDate ? l.expiryDate.slice(0, 10) : "",
          }))
        : [createEmptyLine()],
    );
    setFormError(null);
    setModalMode("edit");
  }

  const draftTotalAmount = useMemo(() => {
    return lines.reduce((sum, l) => {
      const q = Number(l.quantity);
      const c = Number(l.unitCost);
      if (!Number.isFinite(q) || !Number.isFinite(c) || q <= 0 || c < 0) return sum;
      return sum + q * c;
    }, 0);
  }, [lines]);

  const draftPaidNumeric = useMemo(() => {
    const parsed = Number(paidAmount);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }, [paidAmount]);

  const draftUnpaidDebt = useMemo(() => {
    return Math.max(0, Number((draftTotalAmount - draftPaidNumeric).toFixed(2)));
  }, [draftTotalAmount, draftPaidNumeric]);

  async function submitDocument(targetStatus: "DRAFT" | "COMPLETED") {
    if (!modalMode || saving) return;

    const trimmedCode = code.trim();
    if (!trimmedCode) {
      setFormError("Mã chứng từ không được để trống.");
      return;
    }
    if (lines.length === 0) {
      setFormError("Vui lòng thêm ít nhất 1 dòng nguyên liệu nhập kho.");
      return;
    }

    const parsedPaid = Number(paidAmount);
    if (!Number.isFinite(parsedPaid) || parsedPaid < 0) {
      setFormError("Số tiền đã thanh toán NCC phải là số không âm hợp lệ.");
      return;
    }
    if (parsedPaid > draftTotalAmount + 0.01) {
      setFormError("Số tiền đã thanh toán NCC không được vượt quá tổng giá trị phiếu nhập.");
      return;
    }

    const preparedLines = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      const qty = Number(line.quantity);
      const cost = Number(line.unitCost);
      if (!line.materialId) {
        setFormError(`Dòng #${i + 1}: vui lòng chọn nguyên liệu.`);
        return;
      }
      if (!Number.isFinite(qty) || qty <= 0) {
        setFormError(`Dòng #${i + 1}: số lượng nhập phải lớn hơn 0.`);
        return;
      }
      if (!Number.isFinite(cost) || cost < 0) {
        setFormError(`Dòng #${i + 1}: đơn giá không được âm.`);
        return;
      }
      preparedLines.push({
        materialId: line.materialId,
        quantity: qty,
        unitCost: cost,
        batchCode: line.batchCode.trim() || null,
        expiryDate: line.expiryDate.trim() || null,
      });
    }

    setSaving(true);
    setFormError(null);
    try {
      const isCreate = modalMode === "create";
      const payload = {
        ...(isCreate ? {} : { id: editingDoc!.id }),
        ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
        type: docType,
        code: trimmedCode,
        supplierId: supplierId || null,
        supplier: supplier.trim() || null,
        warehouse: warehouse.trim() || null,
        createdDate,
        paidAmount: Number(Math.min(draftTotalAmount, parsedPaid).toFixed(2)),
        status: targetStatus,
        lines: preparedLines,
      };

      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: isCreate ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setFormError(await extractError(res, "Không thể lưu phiếu nhập hàng"));
        return;
      }

      setModalMode(null);
      setEditingDoc(null);
      const { mergedDocs, sortedMaterials, activeSuppliers } = await loadData();
      setDocs(mergedDocs);
      setMaterials(sortedMaterials);
      setSuppliers(activeSuppliers);
      setNotice(
        targetStatus === "COMPLETED"
          ? `Đã hoàn thành & nhập kho chứng từ "${trimmedCode}" (tự động cộng tồn kho, StockBatch${
              supplierId ? " & cập nhật công nợ NCC" : ""
            }).`
          : `Đã lưu phiếu tạm "${trimmedCode}".`,
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSaving(false);
    }
  }

  async function handleCompleteDocument(doc: InboundDocumentDto) {
    if (completingId) return;
    if (doc.lines.length === 0) {
      setError(`Phiếu "${doc.code}" chưa có dòng nguyên liệu. Vui lòng mở sửa và thêm chi tiết hàng trước khi nhập kho.`);
      return;
    }
    setCompletingId(doc.id);
    setError(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: doc.id,
          ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
          type: doc.type,
          status: "COMPLETED",
        }),
      });
      if (!res.ok) {
        setError(await extractError(res, "Không thể hoàn thành nhập kho"));
        return;
      }
      const { mergedDocs, sortedMaterials, activeSuppliers } = await loadData();
      setDocs(mergedDocs);
      setMaterials(sortedMaterials);
      setSuppliers(activeSuppliers);
      setNotice(
        `Đã hoàn thành & nhập kho phiếu "${doc.code}" (${doc.lines.length} dòng nguyên liệu đã cộng InventoryBalance & tạo StockBatch).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setCompletingId(null);
    }
  }

  async function handleDeleteDocument(doc: InboundDocumentDto) {
    if (deletingId) return;
    setDeletingId(doc.id);
    setError(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: doc.id, type: doc.type }),
      });
      if (!res.ok) {
        setError(await extractError(res, "Không thể xóa phiếu nhập"));
        return;
      }
      const { mergedDocs, sortedMaterials, activeSuppliers } = await loadData();
      setDocs(mergedDocs);
      setMaterials(sortedMaterials);
      setSuppliers(activeSuppliers);
      setNotice(`Đã xóa phiếu "${doc.code}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setDeletingId(null);
    }
  }

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return docs.filter((d) => {
      const byText =
        !q ||
        `${d.code} ${d.supplier} ${d.warehouse} ${d.lines.map((l) => l.material.name).join(" ")}`
          .toLowerCase()
          .includes(q);
      const byType = typeFilter === "ALL" || d.type === typeFilter;
      const byStatus = statusFilter === "ALL" || d.rawStatus === statusFilter;
      return byText && byType && byStatus;
    });
  }, [docs, search, typeFilter, statusFilter]);

  const completedTotalAmount = useMemo(
    () =>
      filteredDocs
        .filter((d) => d.rawStatus === "COMPLETED")
        .reduce((sum, d) => sum + d.totalAmount, 0),
    [filteredDocs],
  );
  const completedUnpaidDebt = useMemo(
    () =>
      filteredDocs
        .filter((d) => d.rawStatus === "COMPLETED")
        .reduce((sum, d) => {
          const paid = toNumber(d.paidAmount, 0);
          const debt = d.debtAmount ?? Math.max(0, d.totalAmount - paid);
          return sum + debt;
        }, 0),
    [filteredDocs],
  );
  const pendingCount = useMemo(
    () => filteredDocs.filter((d) => d.rawStatus === "DRAFT" || d.rawStatus === "PENDING").length,
    [filteredDocs],
  );

  function exportCsv() {
    const headers = [
      "Mã phiếu",
      "Loại",
      "Nhà cung cấp",
      "Kho",
      "Số dòng NVL",
      "Tổng tiền nhập (VND)",
      "Đã thanh toán (VND)",
      "Còn nợ NCC (VND)",
      "Ngày lập",
      "Trạng thái",
    ];
    const rows = filteredDocs.map((d) => {
      const paid = toNumber(d.paidAmount, 0);
      const debt = d.debtAmount ?? Math.max(0, d.totalAmount - paid);
      return [
        d.code,
        d.type,
        d.supplier,
        d.warehouse,
        d.itemCount,
        d.totalAmount,
        paid,
        debt,
        d.createdDate,
        d.status,
      ];
    });
    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `nhap-hang-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${filteredDocs.length} phiếu nhập hàng ra tệp CSV.`);
  }

  return (
    <AppShell
      title="Nhập hàng (PO / GRN)"
      subtitle="Lập phiếu đặt/nhập kho theo từng dòng nguyên liệu, quản lý lô & hạn sử dụng, tự động cập nhật tồn kho & StockBatch."
      right={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            aria-label="Làm mới danh sách phiếu nhập"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <RefreshCw size={17} className={refreshing ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={filteredDocs.length === 0}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <Download size={15} />
            Xuất CSV
          </button>
          <button
            type="button"
            onClick={() => openCreateModal("GRN")}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
          >
            <PackageCheck size={16} />
            Nhập hàng ngay
          </button>
          <button
            type="button"
            onClick={() => openCreateModal("PO")}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3]"
          >
            <Plus size={18} />
            Tạo phiếu nhập
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800"
          >
            <div className="flex items-center gap-2">
              <AlertCircle size={18} className="shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              className="rounded p-1 text-rose-700 hover:bg-rose-100"
            >
              <X size={16} />
            </button>
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="flex items-center justify-between rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-semibold text-[#0066cc]"
          >
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="rounded p-1 text-[#0066cc] hover:bg-blue-100"
            >
              <X size={16} />
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Tổng số phiếu nhập
            </div>
            <div className="mt-2 text-2xl font-black text-slate-900">{filteredDocs.length}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Phiếu chờ nhập kho
            </div>
            <div className="mt-2 text-2xl font-black text-amber-700">{pendingCount}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Giá trị đã nhập kho
            </div>
            <div className="mt-2 text-2xl font-black tabular-nums text-[#0066cc]">
              {formatVnd(completedTotalAmount)}
            </div>
          </div>
          <div
            className={`rounded-lg border p-4 shadow-sm ${
              completedUnpaidDebt > 0
                ? "border-rose-200 bg-rose-50/50"
                : "border-slate-200 bg-white"
            }`}
          >
            <div
              className={`text-xs font-bold uppercase tracking-wider ${
                completedUnpaidDebt > 0 ? "text-rose-700" : "text-slate-600"
              }`}
            >
              Ghi nợ NCC (phiếu đã nhập)
            </div>
            <div
              className={`mt-2 text-2xl font-black tabular-nums ${
                completedUnpaidDebt > 0 ? "text-rose-700" : "text-slate-900"
              }`}
            >
              {formatVnd(completedUnpaidDebt)}
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="relative flex-1">
              <Search
                size={16}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm mã phiếu, nhà cung cấp, nguyên liệu..."
                className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as "ALL" | InboundDocType)}
                className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800"
              >
                <option value="ALL">Tất cả loại (PO & GRN)</option>
                <option value="PO">Đặt nhập hàng (PO)</option>
                <option value="GRN">Phiếu nhập kho (GRN)</option>
              </select>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800"
              >
                <option value="ALL">Tất cả trạng thái</option>
                <option value="DRAFT">Phiếu tạm</option>
                <option value="PENDING">Đang nhập</option>
                <option value="COMPLETED">Hoàn thành</option>
                <option value="CANCELLED">Đã hủy</option>
              </select>
            </div>
          </div>
        </div>

        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                <tr>
                  <th className="w-10 px-3 py-3" />
                  <th className="whitespace-nowrap px-4 py-3 font-black">Mã phiếu</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Nhà cung cấp / Kho</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Dòng NVL</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Tổng tiền</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Đã trả</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Còn nợ</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Ngày lập</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Trạng thái</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-12 text-center text-slate-600">
                      <span className="inline-flex items-center gap-2 font-semibold">
                        <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                        Đang tải chứng từ nhập hàng...
                      </span>
                    </td>
                  </tr>
                ) : filteredDocs.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-12 text-center text-sm font-semibold text-slate-600">
                      Chưa có phiếu nhập hàng nào. Nhấn &quot;Tạo phiếu nhập&quot; để bắt đầu.
                    </td>
                  </tr>
                ) : (
                  filteredDocs.map((doc) => {
                    const expanded = Boolean(expandedIds[doc.id]);
                    const canComplete = doc.rawStatus === "DRAFT" || doc.rawStatus === "PENDING";
                    const canModify = doc.rawStatus !== "COMPLETED";
                    const docPaid = toNumber(doc.paidAmount, 0);
                    const docDebt =
                      doc.debtAmount !== undefined
                        ? toNumber(doc.debtAmount, 0)
                        : Math.max(0, doc.totalAmount - docPaid);

                    return (
                      <tr key={doc.id} className="group align-top hover:bg-blue-50/30">
                        <td className="px-3 py-3.5">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedIds((prev) => ({ ...prev, [doc.id]: !prev[doc.id] }))
                            }
                            aria-label="Xem chi tiết dòng nguyên liệu"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-[#0066cc]"
                          >
                            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                          </button>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <div className="font-mono text-xs font-black text-slate-900">
                            {doc.code}
                          </div>
                          <span className="mt-0.5 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                            {doc.type}
                          </span>
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-bold text-slate-900">
                              {doc.supplier || "Chưa ghi NCC"}
                            </span>
                            {doc.supplierRef?.code && (
                              <span className="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#0066cc]">
                                {doc.supplierRef.code}
                              </span>
                            )}
                          </div>
                          <div className="text-xs font-medium text-slate-500">
                            {doc.warehouse || "Kho chi nhánh"}
                          </div>
                          {expanded && (
                            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                              <div className="mb-2 text-[11px] font-black uppercase text-slate-600">
                                Chi tiết nguyên liệu ({doc.lines.length} dòng)
                              </div>
                              {doc.lines.length === 0 ? (
                                <div className="text-xs text-slate-500">
                                  Chưa có dòng chi tiết nguyên liệu.
                                </div>
                              ) : (
                                <div className="space-y-1.5 text-xs">
                                  {doc.lines.map((line) => (
                                    <div
                                      key={line.id}
                                      className="flex flex-wrap items-center justify-between gap-2 rounded bg-white px-2.5 py-1.5 border border-slate-100"
                                    >
                                      <span className="font-bold text-slate-800">
                                        {line.material.name}
                                        {line.batchCode ? ` · Lô ${line.batchCode}` : ""}
                                        {line.expiryDate
                                          ? ` · HSD ${formatDateShort(line.expiryDate)}`
                                          : ""}
                                      </span>
                                      <span className="font-semibold tabular-nums text-slate-700">
                                        {line.quantity.toLocaleString("vi-VN")} {line.material.unit}{" "}
                                        × {formatVnd(line.unitCost)} ={" "}
                                        <strong className="text-[#0066cc]">
                                          {formatVnd(line.quantity * line.unitCost)}
                                        </strong>
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums text-slate-700">
                          {doc.lines.length || doc.itemCount}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums text-[#0066cc]">
                          {formatVnd(doc.totalAmount)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums text-emerald-700">
                          {formatVnd(docPaid)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-right tabular-nums">
                          {docDebt > 0 ? (
                            <span className="inline-block rounded bg-rose-100 px-2 py-0.5 text-xs font-black text-rose-800">
                              {formatVnd(docDebt)}
                            </span>
                          ) : (
                            <span className="text-xs font-semibold text-slate-400">0 đ</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-xs font-semibold text-slate-600">
                          {doc.createdDate}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-bold ${
                              doc.rawStatus === "COMPLETED"
                                ? "bg-emerald-100 text-emerald-800"
                                : doc.rawStatus === "CANCELLED"
                                  ? "bg-rose-100 text-rose-800"
                                  : "bg-amber-100 text-amber-900"
                            }`}
                          >
                            {doc.rawStatus === "COMPLETED" && <CheckCircle2 size={12} />}
                            {doc.status}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {canComplete && (
                              <button
                                type="button"
                                disabled={completingId === doc.id}
                                onClick={() => void handleCompleteDocument(doc)}
                                className="inline-flex h-8 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                              >
                                {completingId === doc.id ? (
                                  <Loader2 size={13} className="animate-spin" />
                                ) : (
                                  <PackageCheck size={13} />
                                )}
                                Hoàn thành & Nhập kho
                              </button>
                            )}
                            {canModify && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openEditModal(doc)}
                                  title="Chỉnh sửa phiếu"
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                                >
                                  <Pencil size={13} />
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingId === doc.id}
                                  onClick={() => void handleDeleteDocument(doc)}
                                  title="Xóa phiếu"
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-rose-700 hover:border-rose-300 hover:bg-rose-50 disabled:opacity-50"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* ==================== MODAL: CREATE / EDIT PURCHASE ==================== */}
      {modalMode && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setModalMode(null);
          }}
        >
          <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <div className="text-xs font-bold uppercase text-[#0066cc]">
                  Chứng từ nhập kho nguyên liệu
                </div>
                <h2 className="text-lg font-black text-slate-900">
                  {modalMode === "create"
                    ? "Tạo phiếu nhập hàng (PO / GRN)"
                    : `Cập nhật phiếu ${editingDoc?.code ?? ""}`}
                </h2>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => setModalMode(null)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {formError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800"
                >
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Loại chứng từ
                  </label>
                  <select
                    value={docType}
                    disabled={modalMode === "edit"}
                    onChange={(e) => {
                      const next = e.target.value as InboundDocType;
                      setDocType(next);
                      if (modalMode === "create") setCode(generateDocCode(next));
                    }}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-bold disabled:bg-slate-100"
                  >
                    <option value="PO">PO — Đặt nhập hàng</option>
                    <option value="GRN">GRN — Nhập kho thực tế</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Mã phiếu <span className="text-rose-600">*</span>
                  </label>
                  <input
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 font-mono text-sm font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Ngày lập
                  </label>
                  <input
                    type="date"
                    value={createdDate}
                    onChange={(e) => setCreatedDate(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-2.5 text-sm font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Chọn Nhà cung cấp (Danh mục)
                  </label>
                  <select
                    value={supplierId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSupplierId(nextId);
                      const found = suppliers.find((s) => s.id === nextId);
                      if (found) {
                        setSupplier(found.name);
                      }
                    }}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-bold outline-none focus:border-[#0066cc]"
                  >
                    <option value="">-- Nhập tay / Không liên kết danh mục --</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} — {s.name}
                        {s.debt > 0 ? ` (Nợ ${formatVnd(s.debt)})` : ""}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Tên nhà cung cấp
                  </label>
                  <input
                    value={supplier}
                    onChange={(e) => setSupplier(e.target.value)}
                    placeholder="Tự điền khi chọn hoặc nhập tay..."
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">Kho</label>
                  <select
                    value={warehouse}
                    onChange={(e) => setWarehouse(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-semibold"
                  >
                    {WAREHOUSE_OPTIONS.map((w) => (
                      <option key={w} value={w}>
                        {w}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Line Items */}
              <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-700">
                    Danh sách dòng nguyên liệu ({lines.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => setLines((prev) => [...prev, createEmptyLine()])}
                    className="inline-flex h-8 items-center gap-1 rounded-md bg-blue-100 px-3 text-xs font-bold text-[#0066cc] hover:bg-blue-200"
                  >
                    <Plus size={14} />
                    Thêm dòng nguyên liệu
                  </button>
                </div>

                {materials.length === 0 && (
                  <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                    Chưa có nguyên liệu nào trong hệ thống. Hãy tạo nguyên liệu ở mục Tồn kho trước.
                  </div>
                )}

                <div className="space-y-2">
                  {lines.map((line, idx) => {
                    const mat = materials.find((m) => m.id === line.materialId);
                    const subTotal =
                      Math.max(0, Number(line.quantity) || 0) *
                      Math.max(0, Number(line.unitCost) || 0);

                    return (
                      <div
                        key={line.key}
                        className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-white p-3 lg:grid-cols-[1.8fr_0.8fr_0.9fr_0.9fr_1fr_auto]"
                      >
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-slate-500">
                            Nguyên liệu #{idx + 1}
                          </label>
                          <select
                            value={line.materialId}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((r, i) =>
                                  i === idx ? { ...r, materialId: e.target.value } : r,
                                ),
                              )
                            }
                            className="mt-0.5 h-9 w-full rounded border border-slate-300 bg-white px-2 text-xs font-bold"
                          >
                            <option value="">-- Chọn nguyên liệu --</option>
                            {materials.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name} ({m.unit} · tồn {m.stockQuantity})
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-[10px] font-bold uppercase text-slate-500">
                            Số lượng {mat ? `(${mat.unit})` : ""}
                          </label>
                          <input
                            type="number"
                            min={0.0001}
                            step="any"
                            value={line.quantity}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((r, i) =>
                                  i === idx ? { ...r, quantity: e.target.value } : r,
                                ),
                              )
                            }
                            className="mt-0.5 h-9 w-full rounded border border-slate-300 px-2 text-right text-xs font-bold"
                          />
                        </div>

                        <div>
                          <label className="block text-[10px] font-bold uppercase text-slate-500">
                            Đơn giá (VND)
                          </label>
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={line.unitCost}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((r, i) =>
                                  i === idx ? { ...r, unitCost: e.target.value } : r,
                                ),
                              )
                            }
                            className="mt-0.5 h-9 w-full rounded border border-slate-300 px-2 text-right text-xs font-bold"
                          />
                        </div>

                        <div>
                          <label className="block text-[10px] font-bold uppercase text-slate-500">
                            Mã lô (Batch)
                          </label>
                          <input
                            value={line.batchCode}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((r, i) =>
                                  i === idx ? { ...r, batchCode: e.target.value } : r,
                                ),
                              )
                            }
                            placeholder="LOT-01"
                            className="mt-0.5 h-9 w-full rounded border border-slate-300 px-2 font-mono text-xs font-semibold"
                          />
                        </div>

                        <div>
                          <label className="block text-[10px] font-bold uppercase text-slate-500">
                            Hạn sử dụng (FEFO)
                          </label>
                          <input
                            type="date"
                            value={line.expiryDate}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((r, i) =>
                                  i === idx ? { ...r, expiryDate: e.target.value } : r,
                                ),
                              )
                            }
                            className="mt-0.5 h-9 w-full rounded border border-slate-300 px-2 text-xs font-semibold"
                          />
                        </div>

                        <div className="flex flex-col items-end justify-between">
                          <span className="text-[11px] font-bold tabular-nums text-[#0066cc]">
                            {formatVnd(subTotal)}
                          </span>
                          <button
                            type="button"
                            disabled={lines.length <= 1}
                            onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                            aria-label="Xóa dòng"
                            className="inline-flex h-8 w-8 items-center justify-center rounded border border-slate-200 text-rose-600 hover:bg-rose-50 disabled:opacity-40"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="space-y-3 border-t border-slate-200 pt-3">
                  <div className="flex flex-wrap items-center justify-between text-sm">
                    <span className="font-bold text-slate-700">
                      Tổng cộng ({lines.length} dòng nguyên liệu):
                    </span>
                    <span className="text-lg font-black tabular-nums text-[#0066cc]">
                      {formatVnd(draftTotalAmount)}
                    </span>
                  </div>

                  {/* Supplier Payment & AP Debt calculation (G6) */}
                  <div className="grid grid-cols-1 gap-3 rounded-lg border border-blue-200 bg-white p-3.5 sm:grid-cols-2">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="purchase-paid-amount"
                          className="text-xs font-bold uppercase text-slate-700"
                        >
                          Đã thanh toán NCC (VND)
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setPaidAmount(String(Number(draftTotalAmount.toFixed(2))))
                          }
                          className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-black text-emerald-800 hover:bg-emerald-200"
                        >
                          Thanh toán đủ
                        </button>
                      </div>
                      <input
                        id="purchase-paid-amount"
                        type="number"
                        min={0}
                        step="any"
                        value={paidAmount}
                        onChange={(e) => setPaidAmount(e.target.value)}
                        className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 px-3 text-right text-sm font-black tabular-nums outline-none focus:border-[#0066cc]"
                      />
                    </div>

                    <div className="flex flex-col justify-between rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                        Ghi nợ NCC (TK 331)
                      </span>
                      <div className="mt-1 flex items-baseline justify-between gap-2">
                        <span
                          className={`text-lg font-black tabular-nums ${
                            draftUnpaidDebt > 0 ? "text-rose-700" : "text-emerald-700"
                          }`}
                        >
                          {formatVnd(draftUnpaidDebt)}
                        </span>
                        <span className="text-[11px] font-semibold text-slate-500">
                          {draftUnpaidDebt > 0 ? "Còn nợ phải trả" : "Đã thanh toán đủ"}
                        </span>
                      </div>
                      {draftUnpaidDebt > 0 && !supplierId && (
                        <div className="mt-1 text-[11px] font-semibold text-amber-800">
                          Chọn Nhà cung cấp trong danh mục ở trên để tự động cộng công nợ 331.
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                disabled={saving}
                onClick={() => setModalMode(null)}
                className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void submitDocument("DRAFT")}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#0066cc] bg-white px-4 text-sm font-bold text-[#0066cc] hover:bg-blue-50 disabled:opacity-50"
              >
                {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                Lưu phiếu tạm (DRAFT)
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void submitDocument("COMPLETED")}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {saving ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <PackageCheck size={15} />
                )}
                Hoàn thành & Nhập kho ngay
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
