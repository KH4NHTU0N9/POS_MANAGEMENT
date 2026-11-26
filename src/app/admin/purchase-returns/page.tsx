"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  PackageMinus,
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

type OutboundDocType = "PURCHASE_RETURN" | "WASTE";

type MaterialStockItem = {
  id: string;
  name: string;
  unit: string;
  stockQuantity: number;
  usableQuantity: number;
};

type DocumentLineDto = {
  id: string;
  materialId: string;
  material: { id: string; name: string; unit: string };
  quantity: number;
  unitCost: number;
};

type SupplierOption = {
  id: string;
  code: string;
  name: string;
  phone: string;
  debt: number;
};

type OutboundDocumentDto = {
  id: string;
  branchId: string;
  type: OutboundDocType;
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
  reason: string;
  itemCount: number;
  totalAmount: number;
  createdDate: string;
  status: string;
  rawStatus: string;
  lines: DocumentLineDto[];
};

type DraftOutboundLine = {
  key: string;
  materialId: string;
  quantity: string;
  unitCost: string;
};

const REASON_PRESETS = [
  "Hàng lỗi / không đạt chuẩn",
  "Hết hạn sử dụng",
  "Hư hỏng trong bảo quản",
  "Sai số lượng giao",
  "Hao hụt chế biến",
];

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền thao tác chứng từ trả hàng / xuất hủy.";
  return `${fallback} (HTTP ${res.status})`;
}

function generateOutboundCode(type: OutboundDocType): string {
  const datePart = getVnDateKey().replace(/-/g, "").slice(2);
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `${type === "WASTE" ? "XH" : "THN"}${datePart}-${rand}`;
}

export default function PurchaseReturnsPage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [docs, setDocs] = useState<OutboundDocumentDto[]>([]);
  const [materials, setMaterials] = useState<MaterialStockItem[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"ALL" | OutboundDocType>("ALL");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [completingId, setCompletingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Modal state
  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [editingDoc, setEditingDoc] = useState<OutboundDocumentDto | null>(null);
  const [docType, setDocType] = useState<OutboundDocType>("PURCHASE_RETURN");
  const [code, setCode] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [supplier, setSupplier] = useState("");
  const [warehouse, setWarehouse] = useState("Kho trung tâm");
  const [reason, setReason] = useState("");
  const [createdDate, setCreatedDate] = useState(getVnDateKey());
  const [lines, setLines] = useState<DraftOutboundLine[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      const [retRes, wasteRes, invRes, supRes] = await Promise.all([
        fetch(withBranchParam("/api/admin/documents?type=PURCHASE_RETURN"), {
          signal,
          cache: "no-store",
        }),
        fetch(withBranchParam("/api/admin/documents?type=WASTE"), {
          signal,
          cache: "no-store",
        }),
        fetch(withBranchParam("/api/admin/inventory"), { signal, cache: "no-store" }),
        fetch(withBranchParam("/api/admin/suppliers?status=active&take=300"), {
          signal,
          cache: "no-store",
        }).catch(() => null),
      ]);

      if (!retRes.ok) {
        throw new Error(await extractError(retRes, "Không thể tải danh sách trả hàng nhập"));
      }
      if (!wasteRes.ok) {
        throw new Error(await extractError(wasteRes, "Không thể tải danh sách xuất hủy"));
      }

      const retData = (await retRes.json()) as { rows?: OutboundDocumentDto[] };
      const wasteData = (await wasteRes.json()) as { rows?: OutboundDocumentDto[] };

      const mergedDocs = [
        ...(Array.isArray(retData.rows) ? retData.rows : []),
        ...(Array.isArray(wasteData.rows) ? wasteData.rows : []),
      ].sort((a, b) => {
        if (a.createdDate !== b.createdDate) return b.createdDate.localeCompare(a.createdDate);
        return b.code.localeCompare(a.code);
      });

      const mats: MaterialStockItem[] = [];
      if (invRes.ok) {
        const invData = (await invRes.json()) as {
          items?: Array<{
            id: string;
            ingredient: string;
            unit: string;
            stockQuantity: number;
            usableQuantity?: number;
          }>;
        };
        for (const item of Array.isArray(invData.items) ? invData.items : []) {
          const stockQty = toNumber(item.stockQuantity, 0);
          mats.push({
            id: item.id,
            name: item.ingredient,
            unit: item.unit,
            stockQuantity: stockQty,
            usableQuantity: toNumber(item.usableQuantity ?? stockQty, 0),
          });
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

      return { mergedDocs, mats, activeSuppliers };
    },
    [withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function init() {
      try {
        const { mergedDocs, mats, activeSuppliers } = await loadData(controller.signal);
        if (!alive) return;
        setDocs(mergedDocs);
        setMaterials(mats);
        setSuppliers(activeSuppliers);
        setError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Không thể tải phiếu trả hàng / xuất hủy.");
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
      const { mergedDocs, mats, activeSuppliers } = await loadData();
      setDocs(mergedDocs);
      setMaterials(mats);
      setSuppliers(activeSuppliers);
      setError(null);
      setNotice("Đã đồng bộ chứng từ trả hàng & xuất hủy.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi đồng bộ dữ liệu.");
    } finally {
      setRefreshing(false);
    }
  }

  function createEmptyLine(): DraftOutboundLine {
    return {
      key: `oln-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      materialId: materials[0]?.id ?? "",
      quantity: "1",
      unitCost: "0",
    };
  }

  function openCreateModal() {
    setEditingDoc(null);
    setDocType("PURCHASE_RETURN");
    setCode(generateOutboundCode("PURCHASE_RETURN"));
    setSupplierId("");
    setSupplier("");
    setWarehouse("Kho trung tâm");
    setReason("");
    setCreatedDate(getVnDateKey());
    setLines([createEmptyLine()]);
    setFormError(null);
    setModalMode("create");
  }

  function openEditModal(doc: OutboundDocumentDto) {
    setEditingDoc(doc);
    setDocType(doc.type);
    setCode(doc.code);
    setSupplierId(doc.supplierId ?? "");
    setSupplier(doc.supplier);
    setWarehouse(doc.warehouse || "Kho trung tâm");
    setReason(doc.reason || "");
    setCreatedDate(doc.createdDate || getVnDateKey());
    setLines(
      doc.lines.length > 0
        ? doc.lines.map((l) => ({
            key: l.id,
            materialId: l.materialId,
            quantity: String(l.quantity),
            unitCost: String(l.unitCost),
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

  async function submitDocument(targetStatus: "PENDING" | "COMPLETED") {
    if (!modalMode || saving) return;

    const trimmedCode = code.trim();
    const trimmedReason = reason.trim();
    if (!trimmedCode) {
      setFormError("Mã chứng từ không được để trống.");
      return;
    }
    if (!trimmedReason) {
      setFormError("Vui lòng nhập lý do trả hàng / xuất hủy.");
      return;
    }
    if (lines.length === 0) {
      setFormError("Vui lòng thêm ít nhất 1 dòng nguyên liệu.");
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
        setFormError(`Dòng #${i + 1}: số lượng phải lớn hơn 0.`);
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
        supplierId: docType === "PURCHASE_RETURN" ? supplierId || null : null,
        supplier: docType === "PURCHASE_RETURN" ? supplier.trim() || null : null,
        warehouse: warehouse.trim() || null,
        reason: trimmedReason,
        createdDate,
        status: targetStatus,
        lines: preparedLines,
      };

      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: isCreate ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setFormError(await extractError(res, "Không thể lưu chứng từ trả hàng / xuất hủy"));
        return;
      }

      setModalMode(null);
      setEditingDoc(null);
      const { mergedDocs, mats, activeSuppliers } = await loadData();
      setDocs(mergedDocs);
      setMaterials(mats);
      setSuppliers(activeSuppliers);
      setNotice(
        targetStatus === "COMPLETED"
          ? `Đã hoàn thành & trừ kho chứng từ "${trimmedCode}" thành công${
              docType === "PURCHASE_RETURN" && supplierId
                ? " (tự động giảm trừ công nợ NCC)"
                : ""
            }.`
          : `Đã lưu phiếu "${trimmedCode}" ở trạng thái Chờ xử lý.`,
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSaving(false);
    }
  }

  async function handleCompleteDocument(doc: OutboundDocumentDto) {
    if (completingId) return;
    if (doc.lines.length === 0) {
      setError(`Phiếu "${doc.code}" chưa có dòng nguyên liệu. Vui lòng mở sửa và thêm nguyên liệu.`);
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
        setError(await extractError(res, "Không thể hoàn thành & trừ kho"));
        return;
      }
      const { mergedDocs, mats, activeSuppliers } = await loadData();
      setDocs(mergedDocs);
      setMaterials(mats);
      setSuppliers(activeSuppliers);
      setNotice(
        `Đã hoàn thành & trừ kho chứng từ "${doc.code}" (${doc.type === "WASTE" ? "ghi sổ WASTE" : "trả NCC"}).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setCompletingId(null);
    }
  }

  async function handleDeleteDocument(doc: OutboundDocumentDto) {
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
        setError(await extractError(res, "Không thể xóa phiếu"));
        return;
      }
      const { mergedDocs, mats, activeSuppliers } = await loadData();
      setDocs(mergedDocs);
      setMaterials(mats);
      setSuppliers(activeSuppliers);
      setNotice(`Đã xóa chứng từ "${doc.code}".`);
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
        `${d.code} ${d.supplier} ${d.reason} ${d.lines.map((l) => l.material.name).join(" ")}`
          .toLowerCase()
          .includes(q);
      const byType = typeFilter === "ALL" || d.type === typeFilter;
      const byStatus = statusFilter === "ALL" || d.rawStatus === statusFilter;
      return byText && byType && byStatus;
    });
  }, [docs, search, typeFilter, statusFilter]);

  const completedValue = useMemo(
    () =>
      filteredDocs
        .filter((d) => d.rawStatus === "COMPLETED")
        .reduce((sum, d) => sum + d.totalAmount, 0),
    [filteredDocs],
  );
  const wasteCount = useMemo(
    () => filteredDocs.filter((d) => d.type === "WASTE").length,
    [filteredDocs],
  );

  function exportCsv() {
    const headers = [
      "Mã phiếu",
      "Loại",
      "Nhà cung cấp",
      "Lý do",
      "Số dòng NVL",
      "Giá trị (VND)",
      "Ngày lập",
      "Trạng thái",
    ];
    const rows = filteredDocs.map((d) => [
      d.code,
      d.type === "WASTE" ? "Xuất hủy (WASTE)" : "Trả hàng nhập (PURCHASE_RETURN)",
      d.supplier,
      d.reason,
      d.lines.length || d.itemCount,
      d.totalAmount,
      d.createdDate,
      d.status,
    ]);
    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `tra-hang-xuat-huy-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${filteredDocs.length} chứng từ ra tệp CSV.`);
  }

  return (
    <AppShell
      title="Trả hàng nhập & Xuất hủy"
      subtitle="Quản lý phiếu trả hàng nhà cung cấp (PURCHASE_RETURN) và phiếu xuất hủy hư hỏng/hết hạn (WASTE), tự động trừ kho FEFO."
      right={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            aria-label="Làm mới danh sách"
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
            onClick={openCreateModal}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3]"
          >
            <Plus size={18} />
            Lập phiếu trả / hủy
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

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Tổng chứng từ
            </div>
            <div className="mt-2 text-2xl font-black text-slate-900">{filteredDocs.length}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Phiếu xuất hủy (WASTE)
            </div>
            <div className="mt-2 text-2xl font-black text-rose-700">{wasteCount}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Giá trị đã trừ kho
            </div>
            <div className="mt-2 text-2xl font-black tabular-nums text-[#0066cc]">
              {formatVnd(completedValue)}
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
                placeholder="Tìm mã phiếu, nhà cung cấp, lý do, nguyên liệu..."
                className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as "ALL" | OutboundDocType)}
                className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800"
              >
                <option value="ALL">Tất cả loại</option>
                <option value="PURCHASE_RETURN">Trả hàng nhập (PURCHASE_RETURN)</option>
                <option value="WASTE">Xuất hủy (WASTE)</option>
              </select>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800"
              >
                <option value="ALL">Tất cả trạng thái</option>
                <option value="PENDING">Chờ xử lý</option>
                <option value="DRAFT">Phiếu tạm</option>
                <option value="COMPLETED">Hoàn thành / Đã trả</option>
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
                  <th className="whitespace-nowrap px-4 py-3 font-black">Mã phiếu / Loại</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Lý do & Đối tác</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Dòng NVL</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Giá trị</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Ngày lập</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Trạng thái</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-12 text-center text-slate-600">
                      <span className="inline-flex items-center gap-2 font-semibold">
                        <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                        Đang tải chứng từ...
                      </span>
                    </td>
                  </tr>
                ) : filteredDocs.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-12 text-center text-sm font-semibold text-slate-600">
                      Chưa có phiếu trả hàng hoặc xuất hủy nào.
                    </td>
                  </tr>
                ) : (
                  filteredDocs.map((doc) => {
                    const expanded = Boolean(expandedIds[doc.id]);
                    const canComplete = doc.rawStatus === "DRAFT" || doc.rawStatus === "PENDING";
                    const canModify = doc.rawStatus !== "COMPLETED";

                    return (
                      <tr key={doc.id} className="align-top hover:bg-blue-50/30">
                        <td className="px-3 py-3.5">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedIds((prev) => ({ ...prev, [doc.id]: !prev[doc.id] }))
                            }
                            aria-label="Xem chi tiết dòng"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-[#0066cc]"
                          >
                            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                          </button>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <div className="font-mono text-xs font-black text-slate-900">
                            {doc.code}
                          </div>
                          <span
                            className={`mt-0.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              doc.type === "WASTE"
                                ? "bg-rose-100 text-rose-800"
                                : "bg-blue-100 text-[#0066cc]"
                            }`}
                          >
                            {doc.type === "WASTE" ? "Xuất hủy (WASTE)" : "Trả hàng nhập"}
                          </span>
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="font-bold text-slate-900">
                            {doc.reason || "Không ghi lý do"}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-slate-500">
                            <span>
                              {doc.supplier
                                ? `NCC: ${doc.supplier}`
                                : doc.warehouse || "Kho chi nhánh"}
                            </span>
                            {doc.supplierRef?.code && (
                              <span className="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#0066cc]">
                                {doc.supplierRef.code}
                              </span>
                            )}
                          </div>
                          {expanded && (
                            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                              <div className="mb-2 text-[11px] font-black uppercase text-slate-600">
                                Chi tiết xuất kho ({doc.lines.length} dòng)
                              </div>
                              {doc.lines.length === 0 ? (
                                <div className="text-xs text-slate-500">Chưa có dòng chi tiết.</div>
                              ) : (
                                <div className="space-y-1.5 text-xs">
                                  {doc.lines.map((line) => (
                                    <div
                                      key={line.id}
                                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-100 bg-white px-2.5 py-1.5"
                                    >
                                      <span className="font-bold text-slate-800">
                                        {line.material.name}
                                      </span>
                                      <span className="font-semibold tabular-nums text-slate-700">
                                        -{line.quantity.toLocaleString("vi-VN")}{" "}
                                        {line.material.unit} × {formatVnd(line.unitCost)} ={" "}
                                        <strong className="text-rose-700">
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
                        <td className="whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums text-rose-700">
                          {formatVnd(doc.totalAmount)}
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
                                  ? "bg-slate-200 text-slate-700"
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
                                className="inline-flex h-8 items-center gap-1 rounded-md bg-rose-600 px-2.5 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
                              >
                                {completingId === doc.id ? (
                                  <Loader2 size={13} className="animate-spin" />
                                ) : (
                                  <PackageMinus size={13} />
                                )}
                                Hoàn thành & Trừ kho
                              </button>
                            )}
                            {canModify && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openEditModal(doc)}
                                  title="Sửa phiếu"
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

      {/* ==================== MODAL: CREATE / EDIT RETURN OR WASTE ==================== */}
      {modalMode && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setModalMode(null);
          }}
        >
          <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <div className="text-xs font-bold uppercase text-rose-600">
                  Xuất kho trả hàng / Hủy nguyên liệu
                </div>
                <h2 className="text-lg font-black text-slate-900">
                  {modalMode === "create"
                    ? "Lập phiếu Trả hàng nhập / Xuất hủy"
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

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Loại chứng từ
                  </label>
                  <select
                    value={docType}
                    disabled={modalMode === "edit"}
                    onChange={(e) => {
                      const next = e.target.value as OutboundDocType;
                      setDocType(next);
                      if (modalMode === "create") setCode(generateOutboundCode(next));
                    }}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold disabled:bg-slate-100"
                  >
                    <option value="PURCHASE_RETURN">Trả hàng nhập (PURCHASE_RETURN)</option>
                    <option value="WASTE">Xuất hủy (WASTE)</option>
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

                {docType === "PURCHASE_RETURN" && (
                  <>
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
                      {supplierId && (
                        <p className="mt-1 text-[11px] font-semibold text-emerald-700">
                          Khi hoàn thành phiếu, công nợ phải trả NCC (TK 331) sẽ tự động giảm trừ.
                        </p>
                      )}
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
                  </>
                )}

                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Ngày lập
                  </label>
                  <input
                    type="date"
                    value={createdDate}
                    onChange={(e) => setCreatedDate(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Lý do trả / xuất hủy <span className="text-rose-600">*</span>
                  </label>
                  <input
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Nhập lý do chi tiết..."
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold"
                  />
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {REASON_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setReason(preset)}
                        className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-[#0066cc]"
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Line Items */}
              <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-700">
                    Chi tiết nguyên liệu ({lines.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => setLines((prev) => [...prev, createEmptyLine()])}
                    className="inline-flex h-8 items-center gap-1 rounded-md bg-blue-100 px-3 text-xs font-bold text-[#0066cc] hover:bg-blue-200"
                  >
                    <Plus size={14} />
                    Thêm dòng
                  </button>
                </div>

                <div className="space-y-2">
                  {lines.map((line, idx) => {
                    const mat = materials.find((m) => m.id === line.materialId);
                    const qtyNum = Number(line.quantity) || 0;
                    const costNum = Number(line.unitCost) || 0;
                    const exceedsStock = mat ? qtyNum > mat.stockQuantity : false;

                    return (
                      <div
                        key={line.key}
                        className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-white p-3 sm:grid-cols-[2fr_1fr_1fr_auto]"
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
                                {m.name} (tồn {m.stockQuantity.toLocaleString("vi-VN")} {m.unit})
                              </option>
                            ))}
                          </select>
                          {exceedsStock && (
                            <div className="mt-1 inline-flex items-center gap-1 text-[11px] font-bold text-rose-700">
                              <AlertTriangle size={11} />
                              Vượt tồn kho hiện tại ({mat?.stockQuantity} {mat?.unit})
                            </div>
                          )}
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

                        <div className="flex flex-col items-end justify-between">
                          <span className="text-[11px] font-bold tabular-nums text-rose-700">
                            {formatVnd(Math.max(0, qtyNum * costNum))}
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

                <div className="flex items-center justify-between border-t border-slate-200 pt-3 text-sm">
                  <span className="font-bold text-slate-700">Tổng giá trị ước tính:</span>
                  <span className="text-lg font-black tabular-nums text-rose-700">
                    {formatVnd(draftTotalAmount)}
                  </span>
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
                onClick={() => void submitDocument("PENDING")}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#0066cc] bg-white px-4 text-sm font-bold text-[#0066cc] hover:bg-blue-50 disabled:opacity-50"
              >
                {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                Lưu chờ xử lý
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void submitDocument("COMPLETED")}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-rose-600 px-4 text-sm font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {saving ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <PackageMinus size={15} />
                )}
                Hoàn thành & Trừ kho ngay
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
