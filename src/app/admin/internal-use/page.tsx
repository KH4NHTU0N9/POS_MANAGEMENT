"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  KiotWorkspaceLayout,
  type KiotColumnDef,
} from "@/components/admin/KiotWorkspaceLayout";
import { buildCsv } from "@/lib/csv";
import {
  downloadWorkbookBuffer,
  exportWorkbookBuffer,
  type ExcelColumnDef,
} from "@/lib/excel";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type InternalUsePurpose = "STAFF_MEAL" | "TASTING_SAMPLE" | "OPERATIONAL" | "OTHER";

type MaterialStock = {
  id: string;
  name: string;
  unit: string;
  systemQty: number;
  latestUnitCost: number;
};

type InternalUseLine = {
  id: string;
  materialId: string;
  material: { id: string; name: string; unit: string };
  quantity: number;
  unitCost: number;
};

type InternalUseDoc = {
  id: string;
  branchId: string;
  type: "INTERNAL_USE";
  code: string;
  purpose: InternalUsePurpose | null;
  recipient: string | null;
  department: string | null;
  warehouse: string;
  reason: string;
  auditor: string;
  itemCount: number;
  totalAmount: number;
  createdDate: string;
  status: string;
  rawStatus: string;
  lines: InternalUseLine[];
};

type DraftLine = {
  key: string;
  materialId: string;
  quantity: string;
  unitCost: string;
};

const PURPOSE_META: Record<
  InternalUsePurpose,
  { label: string; accountHint: string; badgeClass: string }
> = {
  STAFF_MEAL: {
    label: "Bữa ăn nhân viên",
    accountHint: "TK 642",
    badgeClass: "bg-sky-100 text-sky-800",
  },
  TASTING_SAMPLE: {
    label: "Thử món / R&D / Mẫu tiếp thị",
    accountHint: "TK 641",
    badgeClass: "bg-purple-100 text-purple-800",
  },
  OPERATIONAL: {
    label: "Vận hành / Vệ sinh nội bộ",
    accountHint: "TK 642",
    badgeClass: "bg-amber-100 text-amber-800",
  },
  OTHER: {
    label: "Xuất dùng nội bộ khác",
    accountHint: "TK 642",
    badgeClass: "bg-slate-100 text-slate-700",
  },
};

const WAREHOUSES = ["Kho trung tâm", "Bếp nóng", "Bếp lạnh", "Quầy bar"] as const;

function generateInternalUseCode(): string {
  const datePart = getVnDateKey().replace(/-/g, "").slice(2);
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `XD${datePart}-${rand}`;
}

export default function AdminInternalUsePage() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();

  const [docs, setDocs] = useState<InternalUseDoc[]>([]);
  const [materials, setMaterials] = useState<MaterialStock[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [purposeFilter, setPurposeFilter] = useState<"ALL" | InternalUsePurpose>("ALL");
  const [creatorFilter, setCreatorFilter] = useState("ALL");
  const [recipientFilter, setRecipientFilter] = useState("");
  const [showAllTime, setShowAllTime] = useState(false);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [selectedDoc, setSelectedDoc] = useState<InternalUseDoc | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Modal state
  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [editingDoc, setEditingDoc] = useState<InternalUseDoc | null>(null);
  const [code, setCode] = useState("");
  const [purpose, setPurpose] = useState<InternalUsePurpose>("STAFF_MEAL");
  const [warehouse, setWarehouse] = useState<string>("Kho trung tâm");
  const [department, setDepartment] = useState("");
  const [recipient, setRecipient] = useState("");
  const [auditor, setAuditor] = useState("");
  const [reason, setReason] = useState("");
  const [createdDate, setCreatedDate] = useState(getVnDateKey());
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      const [docRes, invRes] = await Promise.all([
        fetch(withBranchParam("/api/admin/documents?type=INTERNAL_USE"), {
          signal,
          cache: "no-store",
        }),
        fetch(withBranchParam("/api/admin/inventory"), {
          signal,
          cache: "no-store",
        }),
      ]);

      if (!docRes.ok) {
        const body = (await docRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Không thể tải phiếu xuất dùng nội bộ (HTTP ${docRes.status})`);
      }

      const docData = (await docRes.json()) as { rows?: InternalUseDoc[] };
      setDocs(docData.rows ?? []);

      if (invRes.ok) {
        const invData = (await invRes.json()) as {
          items?: Array<{
            id: string;
            ingredient: string;
            unit: string;
            stockQuantity?: number;
            stockBatches?: Array<{ unitCost?: number; remainingQty?: number }>;
          }>;
        };
        setMaterials(
          (invData.items ?? []).map((m) => {
            const firstCost = m.stockBatches?.find((b) => toNumber(b.remainingQty, 0) > 0)?.unitCost
              ?? m.stockBatches?.[0]?.unitCost
              ?? 0;
            return {
              id: m.id,
              name: m.ingredient,
              unit: m.unit,
              systemQty: toNumber(m.stockQuantity, 0),
              latestUnitCost: toNumber(firstCost, 0),
            };
          }),
        );
      }
    },
    [withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    async function run() {
      try {
        setLoading(true);
        await loadData(controller.signal);
        if (alive) setError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Lỗi tải dữ liệu.");
      } finally {
        if (alive) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }
    void run();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [effectiveBranchId, loadData]);

  const creatorOptions = useMemo(() => {
    const unique = new Set<string>();
    for (const d of docs) {
      if (d.auditor && d.auditor.trim()) unique.add(d.auditor.trim());
    }
    return Array.from(unique).sort((a, b) => a.localeCompare(b, "vi"));
  }, [docs]);

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    const recQ = recipientFilter.trim().toLowerCase();
    return docs.filter((d) => {
      if (statusFilter !== "ALL" && d.rawStatus !== statusFilter) return false;
      if (purposeFilter !== "ALL" && (d.purpose ?? "OTHER") !== purposeFilter) return false;
      if (creatorFilter !== "ALL" && (d.auditor || "").trim() !== creatorFilter) return false;
      if (recQ) {
        const hay = `${d.recipient ?? ""} ${d.department ?? ""}`.toLowerCase();
        if (!hay.includes(recQ)) return false;
      }
      if (!showAllTime) {
        if (fromDate && d.createdDate < fromDate) return false;
        if (toDate && d.createdDate > toDate) return false;
      }
      if (!q) return true;
      return (
        d.code.toLowerCase().includes(q) ||
        d.reason.toLowerCase().includes(q) ||
        (d.recipient ?? "").toLowerCase().includes(q) ||
        (d.department ?? "").toLowerCase().includes(q) ||
        (d.auditor ?? "").toLowerCase().includes(q) ||
        d.warehouse.toLowerCase().includes(q)
      );
    });
  }, [creatorFilter, docs, fromDate, purposeFilter, recipientFilter, search, showAllTime, statusFilter, toDate]);

  const kpis = useMemo(() => {
    let completedCount = 0;
    let totalValue = 0;
    let draftCount = 0;
    for (const d of filteredDocs) {
      if (d.rawStatus === "COMPLETED") {
        completedCount += 1;
        totalValue += d.totalAmount;
      } else if (d.rawStatus === "DRAFT" || d.rawStatus === "PENDING") {
        draftCount += 1;
      }
    }
    return {
      totalCount: filteredDocs.length,
      completedCount,
      draftCount,
      totalValue,
    };
  }, [filteredDocs]);

  function openCreateModal() {
    const firstMat = materials[0];
    setModalMode("create");
    setEditingDoc(null);
    setCode(generateInternalUseCode());
    setPurpose("STAFF_MEAL");
    setWarehouse("Kho trung tâm");
    setDepartment("Bếp / Phục vụ");
    setRecipient("");
    setAuditor(user?.name ?? "");
    setReason("");
    setCreatedDate(getVnDateKey());
    setLines(
      firstMat
        ? [
            {
              key: `line-${Date.now()}`,
              materialId: firstMat.id,
              quantity: "1",
              unitCost: String(firstMat.latestUnitCost || 0),
            },
          ]
        : [],
    );
    setFormError(null);
  }

  function openEditModal(doc: InternalUseDoc) {
    setModalMode("edit");
    setEditingDoc(doc);
    setCode(doc.code);
    setPurpose(doc.purpose ?? "STAFF_MEAL");
    setWarehouse(doc.warehouse || "Kho trung tâm");
    setDepartment(doc.department ?? "");
    setRecipient(doc.recipient ?? "");
    setAuditor(doc.auditor || "");
    setReason(doc.reason || "");
    setCreatedDate(doc.createdDate || getVnDateKey());
    setLines(
      doc.lines.map((l, idx) => ({
        key: l.id || `line-${idx}`,
        materialId: l.materialId,
        quantity: String(l.quantity),
        unitCost: String(l.unitCost),
      })),
    );
    setFormError(null);
  }

  async function saveDocument(status: "DRAFT" | "COMPLETED") {
    setFormError(null);
    if (!code.trim()) {
      setFormError("Vui lòng nhập mã phiếu xuất dùng nội bộ.");
      return;
    }
    const preparedLines = lines
      .filter((l) => l.materialId && Number(l.quantity) > 0)
      .map((l) => ({
        materialId: l.materialId,
        quantity: Number(l.quantity),
        unitCost: Math.max(0, Number(l.unitCost) || 0),
      }));
    if (preparedLines.length === 0) {
      setFormError("Vui lòng chọn ít nhất 1 nguyên liệu với số lượng > 0.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        ...(modalMode === "edit" && editingDoc ? { id: editingDoc.id } : {}),
        type: "INTERNAL_USE" as const,
        code: code.trim(),
        purpose,
        warehouse: warehouse.trim(),
        department: department.trim() || null,
        recipient: recipient.trim() || null,
        auditor: auditor.trim() || null,
        reason: reason.trim() || PURPOSE_META[purpose].label,
        createdDate,
        status,
        lines: preparedLines,
      };

      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: modalMode === "edit" ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Không thể lưu phiếu (HTTP ${res.status})`);
      }

      setModalMode(null);
      setNotice(
        status === "COMPLETED"
          ? `Đã xuất dùng nội bộ ${code.trim()} và hạch toán ${PURPOSE_META[purpose].accountHint} / Có TK 152.`
          : `Đã lưu phiếu tạm ${code.trim()}.`,
      );
      await loadData();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Lỗi lưu phiếu.");
    } finally {
      setSaving(false);
    }
  }

  async function handleCompleteDoc(doc: InternalUseDoc) {
    setBusyId(doc.id);
    try {
      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: doc.id, type: "INTERNAL_USE", status: "COMPLETED" }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Không thể duyệt xuất kho.");
      }
      setNotice(`Đã duyệt xuất dùng nội bộ ${doc.code}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi duyệt xuất kho.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteDoc(doc: InternalUseDoc) {
    setBusyId(doc.id);
    try {
      const res = await fetch(withBranchParam("/api/admin/documents"), {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: doc.id, type: "INTERNAL_USE" }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Không thể xóa phiếu.");
      }
      if (selectedDoc?.id === doc.id) setSelectedDoc(null);
      setNotice(`Đã xóa phiếu ${doc.code}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi xóa phiếu.");
    } finally {
      setBusyId(null);
    }
  }

  function handleExportCsv() {
    const csv = buildCsv(
      ["Mã phiếu", "Mục đích", "Kho xuất", "Bộ phận / Người nhận", "Ngày", "Số mặt hàng", "Tổng giá trị", "Trạng thái"],
      filteredDocs.map((d) => [
        d.code,
        PURPOSE_META[d.purpose ?? "OTHER"].label,
        d.warehouse,
        [d.department, d.recipient].filter(Boolean).join(" - ") || d.auditor,
        d.createdDate,
        d.itemCount,
        d.totalAmount,
        d.status,
      ]),
    );
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `xuat-dung-noi-bo-${getVnDateKey()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${filteredDocs.length} phiếu xuất dùng nội bộ ra CSV.`);
  }

  async function handleExportExcel() {
    const columns: ExcelColumnDef<InternalUseDoc>[] = [
      { key: "code", header: "Mã phiếu", width: 18 },
      {
        key: "purpose",
        header: "Mục đích",
        width: 24,
        transform: (d) => PURPOSE_META[d.purpose ?? "OTHER"].label,
      },
      { key: "warehouse", header: "Kho xuất", width: 18 },
      {
        key: "recipient",
        header: "Người nhận",
        width: 20,
        transform: (d) => d.recipient ?? "",
      },
      {
        key: "department",
        header: "Bộ phận",
        width: 18,
        transform: (d) => d.department ?? "",
      },
      { key: "createdDate", header: "Ngày xuất", width: 14 },
      { key: "itemCount", header: "Số mặt hàng", type: "integer", width: 14 },
      { key: "totalAmount", header: "Tổng giá trị (VNĐ)", type: "number", width: 20 },
      { key: "status", header: "Trạng thái", width: 16 },
    ];
    const bytes = await exportWorkbookBuffer({
      sheetName: "Xuất dùng nội bộ",
      columns,
      rows: filteredDocs,
    });
    downloadWorkbookBuffer(`xuat-dung-noi-bo-${getVnDateKey()}.xlsx`, bytes);
    setNotice(`Đã xuất ${filteredDocs.length} phiếu xuất dùng nội bộ ra Excel.`);
  }

  const columns: KiotColumnDef<InternalUseDoc>[] = useMemo(
    () => [
      {
        key: "code",
        label: "Mã xuất nội bộ",
        hideable: false,
        render: (d) => (
          <div>
            <div className="font-bold text-[#0066cc]">{d.code}</div>
            <div className="text-[11px] text-slate-500">{d.createdDate}</div>
          </div>
        ),
      },
      {
        key: "purpose",
        label: "Mục đích & Tài khoản",
        render: (d) => {
          const meta = PURPOSE_META[d.purpose ?? "OTHER"];
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${meta.badgeClass}`}>
                {meta.label}
              </span>
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                {meta.accountHint}
              </span>
            </div>
          );
        },
      },
      {
        key: "warehouse",
        label: "Kho / Bộ phận",
        render: (d) => (
          <div className="text-xs">
            <div className="font-semibold text-slate-800">{d.warehouse || "Kho trung tâm"}</div>
            {(d.department || d.recipient) && (
              <div className="text-[11px] text-slate-500">
                {[d.department, d.recipient].filter(Boolean).join(" · ")}
              </div>
            )}
          </div>
        ),
      },
      {
        key: "itemCount",
        label: "SL mặt hàng",
        align: "center",
        render: (d) => <span className="font-semibold text-slate-700">{d.itemCount}</span>,
      },
      {
        key: "totalAmount",
        label: "Tổng giá trị",
        align: "right",
        render: (d) => (
          <span className="font-bold text-slate-900">{formatVnd(d.totalAmount)}</span>
        ),
      },
      {
        key: "status",
        label: "Trạng thái",
        render: (d) => (
          <span
            className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold ${
              d.rawStatus === "COMPLETED"
                ? "bg-emerald-100 text-emerald-800"
                : d.rawStatus === "CANCELLED"
                  ? "bg-rose-100 text-rose-700"
                  : "bg-amber-100 text-amber-800"
            }`}
          >
            {d.status}
          </span>
        ),
      },
    ],
    [],
  );

  const activeFilterCount =
    (statusFilter !== "ALL" ? 1 : 0) +
    (purposeFilter !== "ALL" ? 1 : 0) +
    (creatorFilter !== "ALL" ? 1 : 0) +
    (recipientFilter.trim() ? 1 : 0) +
    (fromDate ? 1 : 0) +
    (toDate ? 1 : 0);

  return (
    <AppShell
      title="Xuất dùng nội bộ"
      subtitle="Quản lý xuất kho cho nhân viên ăn ca, thử món R&D và vận hành (hạch toán TK 641/642, tách riêng khỏi Xuất hủy TK 811)."
    >
      <KiotWorkspaceLayout<InternalUseDoc>
        storageKey="admin_internal_use"
        kpiStrip={
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs font-semibold text-slate-500">Tổng số phiếu</div>
              <div className="mt-1 text-xl font-black text-slate-900">{kpis.totalCount}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs font-semibold text-slate-500">Đã xuất kho</div>
              <div className="mt-1 text-xl font-black text-emerald-700">{kpis.completedCount}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs font-semibold text-slate-500">Phiếu tạm / Chờ duyệt</div>
              <div className="mt-1 text-xl font-black text-amber-600">{kpis.draftCount}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs font-semibold text-slate-500">Tổng giá trị đã xuất</div>
              <div className="mt-1 text-xl font-black text-[#0066cc]">
                {formatVnd(kpis.totalValue)}
              </div>
            </div>
          </div>
        }
        alerts={
          <>
            {error && (
              <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800">
                <span className="flex items-center gap-2 font-medium">
                  <AlertCircle size={16} /> {error}
                </span>
                <button type="button" onClick={() => setError(null)}>
                  <X size={15} />
                </button>
              </div>
            )}
            {notice && (
              <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
                <span className="flex items-center gap-2 font-medium">
                  <CheckCircle2 size={16} /> {notice}
                </span>
                <button type="button" onClick={() => setNotice(null)}>
                  <X size={15} />
                </button>
              </div>
            )}
          </>
        }
        filters={
          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-700">Mục đích xuất</label>
              <select
                value={purposeFilter}
                onChange={(e) => setPurposeFilter(e.target.value as "ALL" | InternalUsePurpose)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
              >
                <option value="ALL">Tất cả mục đích</option>
                {(Object.keys(PURPOSE_META) as InternalUsePurpose[]).map((key) => (
                  <option key={key} value={key}>
                    {PURPOSE_META[key].label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-700">Trạng thái</label>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
              >
                <option value="ALL">Tất cả trạng thái</option>
                <option value="DRAFT">Phiếu tạm</option>
                <option value="PENDING">Chờ duyệt</option>
                <option value="COMPLETED">Đã xuất dùng</option>
                <option value="CANCELLED">Đã hủy</option>
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-700">Người tạo / Xuất kho</label>
              <select
                value={creatorFilter}
                onChange={(e) => setCreatorFilter(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
              >
                <option value="ALL">Tất cả nhân sự</option>
                {creatorOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-700">Khoảng ngày lập</label>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => {
                    setShowAllTime(false);
                    setFromDate(e.target.value);
                  }}
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                />
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => {
                    setShowAllTime(false);
                    setToDate(e.target.value);
                  }}
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                />
              </div>
            </div>
          </div>
        }
        showAllTimeButton
        onAllTimeFilter={() => {
          setShowAllTime((prev) => !prev);
          setFromDate("");
          setToDate("");
        }}
        advancedSearch={
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-600">
                Người nhận / Bộ phận sử dụng
              </label>
              <input
                value={recipientFilter}
                onChange={(e) => setRecipientFilter(e.target.value)}
                placeholder="VD: Bếp nóng, Quầy bar, Nguyễn A..."
                className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-600">
                Tìm nhanh lý do / kho xuất
              </label>
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Nhập mã phiếu hoặc ghi chú..."
                className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
              />
            </div>
          </div>
        }
        activeFilterCount={activeFilterCount}
        onResetFilters={() => {
          setStatusFilter("ALL");
          setPurposeFilter("ALL");
          setCreatorFilter("ALL");
          setRecipientFilter("");
          setFromDate("");
          setToDate("");
          setShowAllTime(false);
          setSearch("");
        }}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Tìm mã phiếu, bộ phận, người nhận, lý do..."
        onRefresh={() => {
          setRefreshing(true);
          void loadData().finally(() => setRefreshing(false));
        }}
        refreshing={refreshing}
        onCreate={openCreateModal}
        createLabel="Xuất dùng nội bộ"
        onExportExcel={() => void handleExportExcel()}
        onExportCsv={handleExportCsv}
        columns={columns}
        rows={filteredDocs}
        rowKey={(d) => d.id}
        loading={loading}
        emptyMessage="Chưa có phiếu xuất dùng nội bộ nào."
        onRowClick={(d) => setSelectedDoc(d)}
        renderActions={(d) => (
          <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
            {d.rawStatus !== "COMPLETED" && d.rawStatus !== "CANCELLED" && (
              <>
                <button
                  type="button"
                  disabled={busyId === d.id}
                  onClick={() => openEditModal(d)}
                  title="Chỉnh sửa"
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                >
                  <Pencil size={14} />
                </button>
                <button
                  type="button"
                  disabled={busyId === d.id}
                  onClick={() => void handleCompleteDoc(d)}
                  title="Duyệt xuất kho"
                  className="rounded-lg bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
                >
                  Xuất kho
                </button>
                <button
                  type="button"
                  disabled={busyId === d.id}
                  onClick={() => void handleDeleteDoc(d)}
                  title="Xóa phiếu"
                  className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50"
                >
                  <Trash2 size={14} />
                </button>
              </>
            )}
          </div>
        )}
        detailItem={selectedDoc}
        onCloseDetail={() => setSelectedDoc(null)}
        detailTitle={selectedDoc ? `Phiếu ${selectedDoc.code}` : ""}
        detailSubtitle={
          selectedDoc ? PURPOSE_META[selectedDoc.purpose ?? "OTHER"].label : ""
        }
        renderDetail={(doc) => (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div>
                <div className="text-slate-500">Kho xuất</div>
                <div className="font-bold text-slate-800">{doc.warehouse}</div>
              </div>
              <div>
                <div className="text-slate-500">Bộ phận / Người nhận</div>
                <div className="font-bold text-slate-800">
                  {[doc.department, doc.recipient].filter(Boolean).join(" · ") || "—"}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Người lập phiếu</div>
                <div className="font-semibold text-slate-800">{doc.auditor || "—"}</div>
              </div>
              <div>
                <div className="text-slate-500">Tổng giá trị</div>
                <div className="font-black text-[#0066cc]">{formatVnd(doc.totalAmount)}</div>
              </div>
              <div className="col-span-2">
                <div className="text-slate-500">Ghi chú / Lý do</div>
                <div className="font-medium text-slate-800">{doc.reason || "—"}</div>
              </div>
            </div>

            <div>
              <h4 className="mb-2 font-bold text-slate-800">Chi tiết nguyên liệu xuất dùng</h4>
              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {doc.lines.map((line) => (
                  <div key={line.id} className="flex items-center justify-between px-3 py-2">
                    <div>
                      <div className="font-semibold text-slate-800">{line.material.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {line.quantity} {line.material.unit} × {formatVnd(line.unitCost)}
                      </div>
                    </div>
                    <div className="font-bold text-slate-900">
                      {formatVnd(Math.round(line.quantity * line.unitCost))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      />

      {modalMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="flex items-center gap-2">
                <ClipboardList size={18} className="text-[#0066cc]" />
                <h3 className="text-base font-black text-slate-900">
                  {modalMode === "create"
                    ? "Tạo phiếu xuất dùng nội bộ"
                    : `Sửa phiếu ${editingDoc?.code ?? ""}`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setModalMode(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5 text-sm">
              {formError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Mã phiếu</label>
                  <input
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Mục đích xuất dùng
                  </label>
                  <select
                    value={purpose}
                    onChange={(e) => setPurpose(e.target.value as InternalUsePurpose)}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm"
                  >
                    {(Object.keys(PURPOSE_META) as InternalUsePurpose[]).map((key) => (
                      <option key={key} value={key}>
                        {PURPOSE_META[key].label} ({PURPOSE_META[key].accountHint})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Kho xuất</label>
                  <select
                    value={warehouse}
                    onChange={(e) => setWarehouse(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm"
                  >
                    {WAREHOUSES.map((w) => (
                      <option key={w} value={w}>
                        {w}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Ngày chứng từ</label>
                  <input
                    type="date"
                    value={createdDate}
                    onChange={(e) => setCreatedDate(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Bộ phận</label>
                  <input
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    placeholder="VD: Bếp nóng / Quầy bar / Phục vụ"
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Người nhận</label>
                  <input
                    value={recipient}
                    onChange={(e) => setRecipient(e.target.value)}
                    placeholder="Tên nhân viên nhận"
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Ghi chú / Lý do</label>
                <input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="VD: Bữa ăn ca tối 5 nhân viên / Pha chế thử menu mới"
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700">Danh sách nguyên liệu</span>
                  <button
                    type="button"
                    onClick={() => {
                      const first = materials[0];
                      setLines((prev) => [
                        ...prev,
                        {
                          key: `line-${Date.now()}-${prev.length}`,
                          materialId: first?.id ?? "",
                          quantity: "1",
                          unitCost: String(first?.latestUnitCost ?? 0),
                        },
                      ]);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1 text-xs font-bold text-[#0066cc] hover:bg-blue-100"
                  >
                    <Plus size={14} /> Thêm dòng
                  </button>
                </div>

                <div className="space-y-2">
                  {lines.map((line, idx) => (
                    <div
                      key={line.key}
                      className="grid grid-cols-12 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2"
                    >
                      <select
                        value={line.materialId}
                        onChange={(e) => {
                          const mat = materials.find((m) => m.id === e.target.value);
                          setLines((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx
                                ? {
                                    ...row,
                                    materialId: e.target.value,
                                    unitCost: mat ? String(mat.latestUnitCost || 0) : row.unitCost,
                                  }
                                : row,
                            ),
                          );
                        }}
                        className="col-span-6 h-9 rounded-lg border border-slate-200 bg-white px-2 text-xs"
                      >
                        {materials.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.unit} · Tồn: {m.systemQty})
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        value={line.quantity}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx ? { ...row, quantity: e.target.value } : row,
                            ),
                          )
                        }
                        placeholder="SL"
                        className="col-span-2 h-9 rounded-lg border border-slate-200 bg-white px-2 text-xs"
                      />
                      <input
                        type="number"
                        min="0"
                        value={line.unitCost}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx ? { ...row, unitCost: e.target.value } : row,
                            ),
                          )
                        }
                        placeholder="Đơn giá"
                        className="col-span-3 h-9 rounded-lg border border-slate-200 bg-white px-2 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setLines((prev) => prev.filter((_, rIdx) => rIdx !== idx))
                        }
                        className="col-span-1 flex h-9 items-center justify-center rounded-lg text-rose-500 hover:bg-rose-50"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3.5">
              <button
                type="button"
                onClick={() => setModalMode(null)}
                className="h-9 rounded-xl border border-slate-200 px-4 text-xs font-bold text-slate-700"
              >
                Đóng
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveDocument("DRAFT")}
                className="h-9 rounded-xl border border-blue-200 bg-blue-50 px-4 text-xs font-bold text-[#0066cc] hover:bg-blue-100 disabled:opacity-60"
              >
                Lưu phiếu tạm
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveDocument("COMPLETED")}
                className="h-9 rounded-xl bg-[#0066cc] px-4 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-60"
              >
                {saving ? "Đang lưu..." : "Hoàn thành & Xuất kho"}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
