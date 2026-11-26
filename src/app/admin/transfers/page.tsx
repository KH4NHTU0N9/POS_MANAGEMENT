"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  PackageCheck,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  Trash2,
  Truck,
  X,
  XCircle,
} from "lucide-react";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type TransferDirectionFilter = "ALL" | "OUT" | "IN";

type BranchOption = {
  id: string;
  name: string;
};

type SourceMaterialItem = {
  id: string;
  name: string;
  unit: string;
  stockQuantity: number;
  usableQuantity: number;
  defaultUnitCost: number;
};

type TransferLineDto = {
  id: string;
  materialId: string;
  material: { id: string; name: string; unit: string };
  quantity: number;
  unitCost: number;
  batchCode: string | null;
  expiryDate: string | null;
  countedQty: number | null;
  varianceQty: number | null;
};

type TransferDocumentDto = {
  id: string;
  branchId: string;
  type: "TRANSFER";
  code: string;
  fromBranchId: string | null;
  toBranchId: string | null;
  fromBranch: { id: string; name: string } | null;
  toBranch: { id: string; name: string } | null;
  fromBranchName: string | null;
  toBranchName: string | null;
  reason: string;
  auditor: string;
  itemCount: number;
  totalAmount: number;
  variance: number;
  createdDate: string;
  status: string;
  rawStatus: "DRAFT" | "PENDING" | "IN_TRANSIT" | "COMPLETED" | "CANCELLED";
  metadata: Record<string, unknown> | null;
  lines: TransferLineDto[];
};

type DraftTransferLine = {
  key: string;
  materialId: string;
  quantity: string;
  unitCost: string;
};

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền thao tác phiếu chuyển kho này.";
  return `${fallback} (HTTP ${res.status})`;
}

function generateTransferCode(): string {
  const datePart = getVnDateKey().replace(/-/g, "").slice(2);
  const rand = String(Math.floor(100 + Math.random() * 900));
  return `CK-${datePart}-${rand}`;
}

function formatDateTimeVn(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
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

export default function AdminTransfersPage() {
  const { user, branches: contextBranches, effectiveBranchId, withBranchParam } = useAdminBranch();
  const isHqAdmin = user?.role === "ADMIN" && !user?.branchId;

  const [docs, setDocs] = useState<TransferDocumentDto[]>([]);
  const [allBranches, setAllBranches] = useState<BranchOption[]>([]);
  const [sourceMaterials, setSourceMaterials] = useState<SourceMaterialItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [directionFilter, setDirectionFilter] = useState<TransferDirectionFilter>("ALL");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [search, setSearch] = useState("");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [busyDocId, setBusyDocId] = useState<string | null>(null);

  // Create Transfer Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [fromBranchId, setFromBranchId] = useState("");
  const [toBranchId, setToBranchId] = useState("");
  const [code, setCode] = useState("");
  const [createdDate, setCreatedDate] = useState(getVnDateKey());
  const [reason, setReason] = useState("");
  const [lines, setLines] = useState<DraftTransferLine[]>([]);
  const [materialsLoading, setMaterialsLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Receive Confirmation Modal (Step 2: IN_TRANSIT -> COMPLETED)
  const [receiveTarget, setReceiveTarget] = useState<TransferDocumentDto | null>(null);
  const [countedDrafts, setCountedDrafts] = useState<Record<string, string>>({});
  const [receiveAuditor, setReceiveAuditor] = useState("");
  const [receiveReason, setReceiveReason] = useState("");
  const [receiveError, setReceiveError] = useState<string | null>(null);
  const [receivingBusy, setReceivingBusy] = useState(false);

  const mergedBranches = useMemo<BranchOption[]>(() => {
    const map = new Map<string, BranchOption>();
    for (const b of contextBranches) map.set(b.id, { id: b.id, name: b.name });
    for (const b of allBranches) map.set(b.id, { id: b.id, name: b.name });
    return [...map.values()];
  }, [contextBranches, allBranches]);

  const branchNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of mergedBranches) map.set(b.id, b.name);
    return map;
  }, [mergedBranches]);

  const loadInventoryForBranch = useCallback(
    async (branchId: string, signal?: AbortSignal): Promise<SourceMaterialItem[]> => {
      if (!branchId) return [];
      const res = await fetch(`/api/admin/inventory?branchId=${encodeURIComponent(branchId)}`, {
        signal,
        cache: "no-store",
      });
      if (!res.ok) return [];
      const data = (await res.json()) as {
        items?: Array<{
          id: string;
          ingredient: string;
          unit: string;
          stockQuantity: number;
          usableQuantity?: number;
          stockBatches?: Array<{ remainingQty: number; unitCost: number; isExpired?: boolean }>;
        }>;
      };
      return (Array.isArray(data.items) ? data.items : [])
        .map((item) => {
          const batches = Array.isArray(item.stockBatches) ? item.stockBatches : [];
          const firstUsable = batches.find((b) => !b.isExpired && b.remainingQty > 0) ?? batches[0];
          const stockQty = toNumber(item.stockQuantity, 0);
          return {
            id: item.id,
            name: item.ingredient,
            unit: item.unit,
            stockQuantity: stockQty,
            usableQuantity: toNumber(item.usableQuantity ?? stockQty, 0),
            defaultUnitCost: toNumber(firstUsable?.unitCost, 0),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name, "vi"));
    },
    [],
  );

  const loadTransfers = useCallback(
    async (signal?: AbortSignal) => {
      const [docsRes, branchesRes] = await Promise.all([
        fetch(withBranchParam("/api/admin/documents?type=TRANSFER&take=200"), {
          signal,
          cache: "no-store",
        }),
        fetch("/api/branches", { signal, cache: "no-store" }).catch(() => null),
      ]);

      if (!docsRes.ok) {
        throw new Error(await extractError(docsRes, "Không thể tải danh sách phiếu chuyển kho"));
      }

      const docsData = (await docsRes.json()) as { rows?: TransferDocumentDto[] };
      const rows = Array.isArray(docsData.rows) ? docsData.rows : [];

      let nextBranches: BranchOption[] = [];
      if (branchesRes && branchesRes.ok) {
        const bData = (await branchesRes.json()) as { branches?: BranchOption[] };
        nextBranches = Array.isArray(bData.branches) ? bData.branches : [];
      }

      return { rows, nextBranches };
    },
    [withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function init() {
      setLoading(true);
      try {
        const [{ rows, nextBranches }, invItems] = await Promise.all([
          loadTransfers(controller.signal),
          effectiveBranchId
            ? loadInventoryForBranch(effectiveBranchId, controller.signal)
            : Promise.resolve([]),
        ]);
        if (!alive) return;
        setDocs(rows);
        setAllBranches(nextBranches);
        setSourceMaterials(invItems);
        setError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Không thể tải chứng từ chuyển kho.");
      } finally {
        if (alive) setLoading(false);
      }
    }

    void init();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [loadTransfers, loadInventoryForBranch, effectiveBranchId]);

  // Reload source branch materials whenever HQ Admin changes fromBranchId in Create Modal
  useEffect(() => {
    if (!createOpen || !fromBranchId) return;
    const controller = new AbortController();
    let alive = true;

    async function run() {
      setMaterialsLoading(true);
      try {
        const mats = await loadInventoryForBranch(fromBranchId, controller.signal);
        if (!alive) return;
        setSourceMaterials(mats);
      } finally {
        if (alive) setMaterialsLoading(false);
      }
    }

    void run();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [createOpen, fromBranchId, loadInventoryForBranch]);

  const reloadTransfers = useCallback(async () => {
    setRefreshing(true);
    try {
      const { rows, nextBranches } = await loadTransfers();
      setDocs(rows);
      if (nextBranches.length > 0) setAllBranches(nextBranches);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi đồng bộ phiếu chuyển kho.");
    } finally {
      setRefreshing(false);
    }
  }, [loadTransfers]);

  // KPI metrics
  const kpis = useMemo(() => {
    let inTransit = 0;
    let incomingWaiting = 0;
    let completedValue = 0;

    for (const d of docs) {
      if (d.rawStatus === "IN_TRANSIT") {
        inTransit += 1;
        if (effectiveBranchId && d.toBranchId === effectiveBranchId) {
          incomingWaiting += 1;
        }
      }
      if (d.rawStatus === "COMPLETED") {
        completedValue += d.totalAmount;
      }
    }
    return {
      total: docs.length,
      inTransit,
      incomingWaiting,
      completedValue,
    };
  }, [docs, effectiveBranchId]);

  const directionCounts = useMemo(() => {
    let outCount = 0;
    let inCount = 0;
    for (const d of docs) {
      if (effectiveBranchId && d.fromBranchId === effectiveBranchId) outCount += 1;
      if (effectiveBranchId && d.toBranchId === effectiveBranchId) inCount += 1;
    }
    return { ALL: docs.length, OUT: outCount, IN: inCount };
  }, [docs, effectiveBranchId]);

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return docs.filter((d) => {
      if (directionFilter === "OUT" && effectiveBranchId && d.fromBranchId !== effectiveBranchId) {
        return false;
      }
      if (directionFilter === "IN" && effectiveBranchId && d.toBranchId !== effectiveBranchId) {
        return false;
      }
      if (statusFilter !== "ALL") {
        if (statusFilter === "DRAFT") {
          if (d.rawStatus !== "DRAFT" && d.rawStatus !== "PENDING") return false;
        } else if (d.rawStatus !== statusFilter) {
          return false;
        }
      }
      if (!q) return true;
      const fromName = d.fromBranchName ?? d.fromBranch?.name ?? "";
      const toName = d.toBranchName ?? d.toBranch?.name ?? "";
      const mats = d.lines.map((l) => l.material.name).join(" ");
      return `${d.code} ${fromName} ${toName} ${d.reason} ${mats}`.toLowerCase().includes(q);
    });
  }, [docs, directionFilter, statusFilter, search, effectiveBranchId]);

  function createEmptyLine(materialsList: SourceMaterialItem[] = sourceMaterials): DraftTransferLine {
    const first = materialsList[0];
    return {
      key: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      materialId: first?.id ?? "",
      quantity: "1",
      unitCost: first ? String(first.defaultUnitCost) : "0",
    };
  }

  function openCreateModal() {
    const defaultFrom = user?.branchId ?? effectiveBranchId ?? mergedBranches[0]?.id ?? "";
    const defaultTo = mergedBranches.find((b) => b.id !== defaultFrom)?.id ?? "";
    setFromBranchId(defaultFrom);
    setToBranchId(defaultTo);
    setCode(generateTransferCode());
    setCreatedDate(getVnDateKey());
    setReason("");
    setLines([createEmptyLine(sourceMaterials)]);
    setFormError(null);
    setCreateOpen(true);
  }

  const draftTotalAmount = useMemo(() => {
    return lines.reduce((sum, l) => {
      const q = Number(l.quantity);
      const c = Number(l.unitCost);
      if (!Number.isFinite(q) || !Number.isFinite(c) || q <= 0 || c < 0) return sum;
      return sum + q * c;
    }, 0);
  }, [lines]);

  async function submitCreateTransfer(targetStatus: "DRAFT" | "IN_TRANSIT") {
    if (saving) return;

    const cleanCode = code.trim();
    if (!cleanCode) {
      setFormError("Mã phiếu chuyển kho không được để trống.");
      return;
    }
    if (!fromBranchId) {
      setFormError("Vui lòng chọn chi nhánh xuất hàng.");
      return;
    }
    if (!toBranchId) {
      setFormError("Vui lòng chọn chi nhánh nhận hàng.");
      return;
    }
    if (fromBranchId === toBranchId) {
      setFormError("Chi nhánh xuất và chi nhánh nhận phải khác nhau.");
      return;
    }
    if (lines.length === 0) {
      setFormError("Vui lòng thêm ít nhất 1 dòng nguyên liệu điều chuyển.");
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
        setFormError(`Dòng #${i + 1}: số lượng chuyển phải lớn hơn 0.`);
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
      const payload = {
        type: "TRANSFER" as const,
        branchId: fromBranchId,
        fromBranchId,
        toBranchId,
        code: cleanCode,
        createdDate,
        reason: reason.trim() || null,
        status: targetStatus,
        lines: preparedLines,
      };

      const res = await fetch(
        `/api/admin/documents?branchId=${encodeURIComponent(fromBranchId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      if (!res.ok) {
        setFormError(await extractError(res, "Không thể tạo phiếu chuyển kho"));
        return;
      }

      setCreateOpen(false);
      await reloadTransfers();
      setNotice(
        targetStatus === "IN_TRANSIT"
          ? `Đã xuất kho phiếu chuyển "${cleanCode}" sang trạng thái Đang vận chuyển (đã trừ tồn kho chi nhánh xuất).`
          : `Đã lưu nháp phiếu chuyển kho "${cleanCode}".`,
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDispatchOrCancel(
    doc: TransferDocumentDto,
    nextStatus: "IN_TRANSIT" | "CANCELLED",
  ) {
    if (busyDocId) return;
    if (nextStatus === "IN_TRANSIT" && doc.lines.length === 0) {
      setError(`Phiếu "${doc.code}" chưa có dòng nguyên liệu để xuất chuyển.`);
      return;
    }

    const scopeBranchId = doc.fromBranchId ?? doc.branchId ?? effectiveBranchId;
    setBusyDocId(doc.id);
    setError(null);
    try {
      const res = await fetch(
        scopeBranchId
          ? `/api/admin/documents?branchId=${encodeURIComponent(scopeBranchId)}`
          : withBranchParam("/api/admin/documents"),
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: doc.id,
            type: "TRANSFER",
            ...(scopeBranchId ? { branchId: scopeBranchId } : {}),
            status: nextStatus,
          }),
        },
      );
      if (!res.ok) {
        setError(
          await extractError(
            res,
            nextStatus === "IN_TRANSIT"
              ? "Không thể xuất chuyển phiếu kho"
              : "Không thể hủy phiếu chuyển kho",
          ),
        );
        return;
      }
      await reloadTransfers();
      setNotice(
        nextStatus === "IN_TRANSIT"
          ? `Đã xuất chuyển phiếu "${doc.code}" — hàng đang vận chuyển tới ${doc.toBranchName ?? "chi nhánh nhận"}.`
          : `Đã hủy phiếu chuyển kho "${doc.code}".`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setBusyDocId(null);
    }
  }

  function openReceiveModal(doc: TransferDocumentDto) {
    setReceiveTarget(doc);
    const initialDrafts: Record<string, string> = {};
    for (const line of doc.lines) {
      initialDrafts[line.id] = String(
        line.countedQty !== null && line.countedQty !== undefined
          ? line.countedQty
          : line.quantity,
      );
    }
    setCountedDrafts(initialDrafts);
    setReceiveAuditor(doc.auditor || user?.name || "");
    setReceiveReason(doc.reason || "");
    setReceiveError(null);
  }

  const receiveVarianceSummary = useMemo(() => {
    if (!receiveTarget) return { diffCount: 0, qtyVariance: 0, valueVariance: 0 };
    let diffCount = 0;
    let qtyVariance = 0;
    let valueVariance = 0;
    for (const line of receiveTarget.lines) {
      const counted = toNumber(countedDrafts[line.id], line.quantity);
      const delta = Number((counted - line.quantity).toFixed(4));
      if (Math.abs(delta) > 1e-4) diffCount += 1;
      qtyVariance += delta;
      valueVariance += delta * line.unitCost;
    }
    return {
      diffCount,
      qtyVariance: Number(qtyVariance.toFixed(4)),
      valueVariance: Number(valueVariance.toFixed(2)),
    };
  }, [receiveTarget, countedDrafts]);

  async function handleConfirmReceive(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!receiveTarget || receivingBusy) return;

    const preparedLines: Array<{
      id: string;
      materialId: string;
      quantity: number;
      countedQty: number;
    }> = [];

    for (const line of receiveTarget.lines) {
      const rawVal = countedDrafts[line.id];
      const parsedCounted = Number(rawVal);
      if (!Number.isFinite(parsedCounted) || parsedCounted < 0) {
        setReceiveError(
          `Nguyên liệu "${line.material.name}": số lượng thực nhận phải là số >= 0.`,
        );
        return;
      }
      preparedLines.push({
        id: line.id,
        materialId: line.materialId,
        quantity: line.quantity,
        countedQty: Number(parsedCounted.toFixed(4)),
      });
    }

    const scopeBranchId = receiveTarget.toBranchId ?? effectiveBranchId;
    setReceivingBusy(true);
    setReceiveError(null);
    try {
      const res = await fetch(
        scopeBranchId
          ? `/api/admin/documents?branchId=${encodeURIComponent(scopeBranchId)}`
          : withBranchParam("/api/admin/documents"),
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: receiveTarget.id,
            type: "TRANSFER",
            ...(scopeBranchId ? { branchId: scopeBranchId } : {}),
            status: "COMPLETED",
            auditor: receiveAuditor.trim() || null,
            reason: receiveReason.trim() || null,
            lines: preparedLines,
          }),
        },
      );
      if (!res.ok) {
        setReceiveError(await extractError(res, "Không thể xác nhận nhập kho"));
        return;
      }
      const receivedCode = receiveTarget.code;
      const toName = receiveTarget.toBranchName ?? "chi nhánh nhận";
      setReceiveTarget(null);
      await reloadTransfers();
      setNotice(
        `Đã xác nhận nhập kho phiếu "${receivedCode}" tại ${toName} (đã cộng tồn kho & bảo toàn lô FEFO).`,
      );
    } catch (err) {
      setReceiveError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setReceivingBusy(false);
    }
  }

  function exportCsv() {
    const headers = [
      "Mã phiếu",
      "Ngày tạo",
      "Chi nhánh xuất",
      "Chi nhánh nhận",
      "Số mặt hàng",
      "Tổng giá trị (VND)",
      "Chênh lệch vận chuyển",
      "Trạng thái",
      "Lý do / Ghi chú",
    ];
    const rows = filteredDocs.map((d) => [
      d.code,
      d.createdDate,
      d.fromBranchName ?? d.fromBranch?.name ?? "",
      d.toBranchName ?? d.toBranch?.name ?? "",
      d.lines.length || d.itemCount,
      d.totalAmount,
      d.variance,
      d.status,
      d.reason,
    ]);
    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `chuyen-kho-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${filteredDocs.length} phiếu chuyển kho ra tệp CSV.`);
  }

  return (
    <AppShell
      title="Chuyển kho nội bộ"
      subtitle="Điều chuyển nguyên liệu 2 bước giữa các chi nhánh (Xuất đi → Xác nhận nhận)"
      right={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void reloadTransfers()}
            disabled={refreshing}
            aria-label="Làm mới danh sách chuyển kho"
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
            Tạo phiếu chuyển kho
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

        {/* KPI Summary Cards */}
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-600">
              <span>Tổng phiếu chuyển</span>
              <ArrowRightLeft size={16} className="text-slate-400" />
            </div>
            <div className="mt-2 text-2xl font-black tabular-nums text-slate-900">
              {kpis.total}
            </div>
          </div>

          <div
            className={`rounded-lg border p-4 shadow-sm ${
              kpis.inTransit > 0 ? "border-blue-300 bg-blue-50/50" : "border-slate-200 bg-white"
            }`}
          >
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-[#0066cc]">
              <span>Đang vận chuyển</span>
              <Truck size={16} className="text-[#0066cc]" />
            </div>
            <div className="mt-2 text-2xl font-black tabular-nums text-[#0066cc]">
              {kpis.inTransit}
            </div>
          </div>

          <div
            className={`rounded-lg border p-4 shadow-sm ${
              kpis.incomingWaiting > 0
                ? "border-emerald-300 bg-emerald-50/60"
                : "border-slate-200 bg-white"
            }`}
          >
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-emerald-700">
              <span>Chờ nhận về CN này</span>
              <PackageCheck size={16} className="text-emerald-600" />
            </div>
            <div className="mt-2 text-2xl font-black tabular-nums text-emerald-700">
              {kpis.incomingWaiting}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-600">
              <span>Giá trị đã hoàn thành</span>
              <CheckCircle2 size={16} className="text-emerald-500" />
            </div>
            <div className="mt-2 text-2xl font-black tabular-nums text-slate-900">
              {formatVnd(kpis.completedValue)}
            </div>
          </div>
        </div>

        {/* Direction Tabs + Status Filter + Search */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label="Lọc chiều chuyển kho"
              className="inline-flex flex-wrap gap-1.5 rounded-lg border border-slate-200 bg-slate-50 p-1"
            >
              {(
                [
                  { id: "ALL", label: "Tất cả" },
                  { id: "OUT", label: "Chuyển đi (Xuất)" },
                  { id: "IN", label: "Nhận về (Nhập)" },
                ] as const
              ).map((tab) => {
                const active = directionFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setDirectionFilter(tab.id)}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-bold transition ${
                      active
                        ? "bg-[#0066cc] text-white shadow-xs"
                        : "text-slate-700 hover:bg-white hover:text-slate-900"
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-black tabular-nums ${
                        active ? "bg-white/20 text-white" : "bg-slate-200 text-slate-700"
                      }`}
                    >
                      {directionCounts[tab.id]}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
              <div className="relative flex-1 sm:max-w-xs">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Tìm mã phiếu, chi nhánh, nguyên liệu..."
                  className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-xs font-semibold outline-none focus:border-[#0066cc]"
                />
              </div>

              <select
                aria-label="Lọc trạng thái phiếu chuyển kho"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800 outline-none focus:border-[#0066cc]"
              >
                <option value="ALL">Tất cả trạng thái</option>
                <option value="DRAFT">Phiếu tạm</option>
                <option value="IN_TRANSIT">Đang vận chuyển</option>
                <option value="COMPLETED">Hoàn thành</option>
                <option value="CANCELLED">Đã hủy</option>
              </select>
            </div>
          </div>
        </div>

        {/* Transfers Table */}
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                <tr>
                  <th className="w-10 px-3 py-3" />
                  <th className="whitespace-nowrap px-4 py-3 font-black">Mã phiếu</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Ngày tạo</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">
                    Chi nhánh xuất → Chi nhánh nhận
                  </th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Số mặt hàng</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">
                    Tổng giá trị
                  </th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">
                    Chênh lệch vận chuyển
                  </th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Trạng thái</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Hành động</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-12 text-center text-slate-600">
                      <span className="inline-flex items-center gap-2 font-semibold">
                        <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                        Đang tải chứng từ chuyển kho...
                      </span>
                    </td>
                  </tr>
                ) : filteredDocs.length === 0 ? (
                  <tr>
                    <td
                      colSpan={9}
                      className="px-4 py-12 text-center text-sm font-semibold text-slate-600"
                    >
                      Chưa có phiếu chuyển kho nào phù hợp bộ lọc.
                    </td>
                  </tr>
                ) : (
                  filteredDocs.map((doc) => {
                    const expanded = Boolean(expandedIds[doc.id]);
                    const fromName =
                      doc.fromBranchName ??
                      doc.fromBranch?.name ??
                      (doc.fromBranchId ? branchNameById.get(doc.fromBranchId) : null) ??
                      "—";
                    const toName =
                      doc.toBranchName ??
                      doc.toBranch?.name ??
                      (doc.toBranchId ? branchNameById.get(doc.toBranchId) : null) ??
                      "—";
                    const isOutgoing = Boolean(
                      effectiveBranchId && doc.fromBranchId === effectiveBranchId,
                    );
                    const isIncoming = Boolean(
                      effectiveBranchId && doc.toBranchId === effectiveBranchId,
                    );
                    const isDraftOrPending =
                      doc.rawStatus === "DRAFT" || doc.rawStatus === "PENDING";
                    const canSenderAct =
                      isDraftOrPending &&
                      (isHqAdmin || !user?.branchId || doc.fromBranchId === user.branchId);
                    const canReceiverAct =
                      doc.rawStatus === "IN_TRANSIT" &&
                      (isHqAdmin || !user?.branchId || doc.toBranchId === user.branchId);
                    const dispatchedLabel = formatDateTimeVn(doc.metadata?.dispatchedAt);
                    const receivedLabel = formatDateTimeVn(doc.metadata?.receivedAt);
                    const isBusy = busyDocId === doc.id;

                    return (
                      <tr key={doc.id} className="align-top hover:bg-blue-50/30">
                        <td className="px-3 py-3.5">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedIds((prev) => ({ ...prev, [doc.id]: !prev[doc.id] }))
                            }
                            aria-label="Xem chi tiết phiếu chuyển kho"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-[#0066cc]"
                          >
                            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                          </button>
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5">
                          <div className="font-mono text-xs font-black text-slate-900">
                            {doc.code}
                          </div>
                          <div className="mt-1 flex items-center gap-1">
                            {isOutgoing && (
                              <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold text-[#0066cc]">
                                Xuất đi
                              </span>
                            )}
                            {isIncoming && (
                              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                                Nhận về
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-xs font-semibold text-slate-600">
                          {doc.createdDate}
                        </td>

                        <td className="px-4 py-3.5">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-slate-900">
                            <span className="rounded bg-slate-100 px-2 py-0.5">{fromName}</span>
                            <ArrowRight size={13} className="text-[#0066cc] shrink-0" />
                            <span className="rounded bg-blue-50 px-2 py-0.5 text-[#0066cc]">
                              {toName}
                            </span>
                          </div>
                          {doc.reason && (
                            <div className="mt-1 text-xs font-medium text-slate-500">
                              {doc.reason}
                            </div>
                          )}

                          {expanded && (
                            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-slate-600">
                                <span className="font-black uppercase text-slate-700">
                                  Chi tiết hàng hóa điều chuyển ({doc.lines.length} dòng)
                                </span>
                                <div className="flex flex-wrap gap-3">
                                  {dispatchedLabel && <span>Xuất lúc: {dispatchedLabel}</span>}
                                  {receivedLabel && <span>Nhận lúc: {receivedLabel}</span>}
                                  {doc.auditor && <span>Người kiểm nhận: {doc.auditor}</span>}
                                </div>
                              </div>

                              <div className="space-y-1.5 text-xs">
                                {doc.lines.map((line) => {
                                  const varQty = line.varianceQty;
                                  return (
                                    <div
                                      key={line.id}
                                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-100 bg-white px-2.5 py-1.5"
                                    >
                                      <div className="font-bold text-slate-800">
                                        {line.material.name}
                                        {line.expiryDate ? (
                                          <span className="ml-1.5 text-[11px] font-medium text-slate-500">
                                            · HSD {formatDateShort(line.expiryDate)}
                                          </span>
                                        ) : null}
                                      </div>
                                      <div className="flex flex-wrap items-center gap-3 tabular-nums">
                                        <span className="text-slate-700">
                                          Xuất:{" "}
                                          <strong>
                                            {line.quantity.toLocaleString("vi-VN")}{" "}
                                            {line.material.unit}
                                          </strong>
                                        </span>
                                        {line.countedQty !== null && (
                                          <span className="text-emerald-700">
                                            Thực nhận:{" "}
                                            <strong>
                                              {line.countedQty.toLocaleString("vi-VN")}{" "}
                                              {line.material.unit}
                                            </strong>
                                          </span>
                                        )}
                                        {varQty !== null && Math.abs(varQty) > 1e-4 && (
                                          <span
                                            className={`rounded px-1.5 py-0.5 text-[11px] font-black ${
                                              varQty < 0
                                                ? "bg-rose-100 text-rose-700"
                                                : "bg-amber-100 text-amber-800"
                                            }`}
                                          >
                                            {varQty > 0 ? `+${varQty}` : varQty} {line.material.unit}
                                          </span>
                                        )}
                                        <span className="font-bold text-[#0066cc]">
                                          {formatVnd(line.quantity * line.unitCost)}
                                        </span>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums text-slate-700">
                          {doc.lines.length || doc.itemCount}
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums text-[#0066cc]">
                          {formatVnd(doc.totalAmount)}
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-right tabular-nums">
                          {doc.rawStatus === "COMPLETED" ? (
                            Math.abs(doc.variance) < 0.001 ? (
                              <span className="inline-flex items-center rounded bg-emerald-50 px-2 py-0.5 text-xs font-bold text-emerald-700">
                                Khớp (0)
                              </span>
                            ) : (
                              <span
                                className={`inline-flex items-center rounded px-2 py-0.5 text-xs font-black ${
                                  doc.variance < 0
                                    ? "bg-rose-100 text-rose-800"
                                    : "bg-amber-100 text-amber-900"
                                }`}
                              >
                                {doc.variance > 0 ? "+" : ""}
                                {formatVnd(doc.variance)}
                              </span>
                            )
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-bold ${
                              doc.rawStatus === "COMPLETED"
                                ? "bg-emerald-100 text-emerald-800"
                                : doc.rawStatus === "IN_TRANSIT"
                                  ? "bg-blue-100 text-[#0066cc]"
                                  : doc.rawStatus === "CANCELLED"
                                    ? "bg-slate-200 text-slate-700"
                                    : "bg-amber-100 text-amber-900"
                            }`}
                          >
                            {doc.rawStatus === "IN_TRANSIT" && <Truck size={12} />}
                            {doc.rawStatus === "COMPLETED" && <CheckCircle2 size={12} />}
                            {doc.status}
                          </span>
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {canSenderAct && (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDispatchOrCancel(doc, "IN_TRANSIT")}
                                  className="inline-flex h-8 items-center gap-1 rounded-md bg-[#0066cc] px-2.5 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                                >
                                  {isBusy ? (
                                    <Loader2 size={13} className="animate-spin" />
                                  ) : (
                                    <Send size={13} />
                                  )}
                                  Xuất chuyển
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDispatchOrCancel(doc, "CANCELLED")}
                                  className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-xs font-bold text-rose-700 hover:border-rose-300 hover:bg-rose-50 disabled:opacity-50"
                                >
                                  <XCircle size={13} />
                                  Hủy
                                </button>
                              </>
                            )}

                            {canReceiverAct && (
                              <button
                                type="button"
                                onClick={() => openReceiveModal(doc)}
                                className="inline-flex h-8 items-center gap-1 rounded-md bg-emerald-600 px-3 text-xs font-bold text-white hover:bg-emerald-700"
                              >
                                <PackageCheck size={13} />
                                Xác nhận nhập kho
                              </button>
                            )}

                            {!canSenderAct && !canReceiverAct && (
                              <span className="text-xs font-medium text-slate-400">
                                {doc.rawStatus === "IN_TRANSIT" ? "Chờ CN nhận xác nhận" : "—"}
                              </span>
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

      {/* ==================== MODAL: CREATE TRANSFER ==================== */}
      {createOpen && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setCreateOpen(false);
          }}
        >
          <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <div className="text-xs font-bold uppercase text-[#0066cc]">
                  Chuyển kho liên chi nhánh (Bước 1: Lập / Xuất kho)
                </div>
                <h2 className="text-lg font-black text-slate-900">Tạo phiếu chuyển kho mới</h2>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => setCreateOpen(false)}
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

              {mergedBranches.length < 2 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-900">
                  Cần ít nhất 2 chi nhánh đang hoạt động để thực hiện điều chuyển kho nội bộ.
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Mã phiếu <span className="text-rose-600">*</span>
                  </label>
                  <input
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 font-mono text-sm font-bold outline-none focus:border-[#0066cc]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Chi nhánh xuất <span className="text-rose-600">*</span>
                  </label>
                  <select
                    disabled={!isHqAdmin}
                    value={fromBranchId}
                    onChange={(e) => {
                      const nextFrom = e.target.value;
                      setFromBranchId(nextFrom);
                      if (toBranchId === nextFrom) {
                        setToBranchId(mergedBranches.find((b) => b.id !== nextFrom)?.id ?? "");
                      }
                    }}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold disabled:bg-slate-100"
                  >
                    {mergedBranches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Chi nhánh nhận <span className="text-rose-600">*</span>
                  </label>
                  <select
                    value={toBranchId}
                    onChange={(e) => setToBranchId(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold outline-none focus:border-[#0066cc]"
                  >
                    <option value="">-- Chọn chi nhánh nhận --</option>
                    {mergedBranches
                      .filter((b) => b.id !== fromBranchId)
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Ngày lập
                  </label>
                  <input
                    type="date"
                    value={createdDate}
                    onChange={(e) => setCreatedDate(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-2.5 text-xs font-bold outline-none focus:border-[#0066cc]"
                  />
                </div>

                <div className="sm:col-span-2 lg:col-span-4">
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Lý do / Ghi chú điều chuyển
                  </label>
                  <input
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="VD: Bổ sung nguyên liệu cuối tuần cho chi nhánh Quận 1..."
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                  />
                </div>
              </div>

              {/* Lines */}
              <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="text-xs font-black uppercase tracking-wider text-slate-700">
                      Danh sách nguyên liệu chuyển ({lines.length})
                    </h3>
                    {materialsLoading && (
                      <Loader2 size={14} className="animate-spin text-[#0066cc]" />
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setLines((prev) => [...prev, createEmptyLine(sourceMaterials)])}
                    className="inline-flex h-8 items-center gap-1 rounded-md bg-blue-100 px-3 text-xs font-bold text-[#0066cc] hover:bg-blue-200"
                  >
                    <Plus size={14} />
                    Thêm nguyên liệu
                  </button>
                </div>

                <div className="space-y-2">
                  {lines.map((line, idx) => {
                    const mat = sourceMaterials.find((m) => m.id === line.materialId);
                    const qtyNum = Math.max(0, Number(line.quantity) || 0);
                    const costNum = Math.max(0, Number(line.unitCost) || 0);
                    const exceedsStock = mat ? qtyNum > mat.usableQuantity : false;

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
                            onChange={(e) => {
                              const nextMatId = e.target.value;
                              const picked = sourceMaterials.find((m) => m.id === nextMatId);
                              setLines((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? {
                                        ...r,
                                        materialId: nextMatId,
                                        unitCost: picked
                                          ? String(picked.defaultUnitCost)
                                          : r.unitCost,
                                      }
                                    : r,
                                ),
                              );
                            }}
                            className="mt-0.5 h-9 w-full rounded border border-slate-300 bg-white px-2 text-xs font-bold"
                          >
                            <option value="">-- Chọn nguyên liệu --</option>
                            {sourceMaterials.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name} (khả dụng {m.usableQuantity.toLocaleString("vi-VN")}{" "}
                                {m.unit})
                              </option>
                            ))}
                          </select>
                          {exceedsStock && (
                            <div className="mt-1 inline-flex items-center gap-1 text-[11px] font-bold text-rose-700">
                              <AlertTriangle size={11} />
                              Vượt tồn khả dụng ({mat?.usableQuantity} {mat?.unit})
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
                            Đơn giá ước tính (VND)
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
                          <span className="text-[11px] font-bold tabular-nums text-[#0066cc]">
                            {formatVnd(qtyNum * costNum)}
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

                <div className="flex flex-wrap items-center justify-between border-t border-slate-200 pt-3 text-sm">
                  <span className="font-bold text-slate-700">
                    Giá trị chuyển kho ước tính (giá vốn FEFO thực tế tự chốt khi xuất):
                  </span>
                  <span className="text-lg font-black tabular-nums text-[#0066cc]">
                    {formatVnd(draftTotalAmount)}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                disabled={saving}
                onClick={() => setCreateOpen(false)}
                className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void submitCreateTransfer("DRAFT")}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#0066cc] bg-white px-4 text-sm font-bold text-[#0066cc] hover:bg-blue-50 disabled:opacity-50"
              >
                {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                Lưu nháp (Phiếu tạm)
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void submitCreateTransfer("IN_TRANSIT")}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
              >
                {saving ? <Loader2 size={15} className="animate-spin" /> : <Truck size={15} />}
                Xuất kho ngay (Đang vận chuyển)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: STEP 2 RECEIVE CONFIRMATION ==================== */}
      {receiveTarget && (
        <div
          className="fixed inset-0 z-[105] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !receivingBusy) setReceiveTarget(null);
          }}
        >
          <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <div className="text-xs font-bold uppercase text-emerald-700">
                  Bước 2: Kiểm đếm & Xác nhận nhập kho
                </div>
                <h2 className="text-lg font-black text-slate-900">
                  Phiếu {receiveTarget.code} · {receiveTarget.fromBranchName ?? "CN xuất"} →{" "}
                  {receiveTarget.toBranchName ?? "CN nhận"}
                </h2>
              </div>
              <button
                type="button"
                disabled={receivingBusy}
                onClick={() => setReceiveTarget(null)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleConfirmReceive(e)}
              className="flex flex-1 flex-col overflow-hidden"
            >
              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                {receiveError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800"
                  >
                    {receiveError}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-bold uppercase text-slate-700">
                      Người kiểm nhận hàng
                    </label>
                    <input
                      value={receiveAuditor}
                      onChange={(e) => setReceiveAuditor(e.target.value)}
                      placeholder="Họ tên thủ kho / quản lý nhận..."
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold uppercase text-slate-700">
                      Ghi chú nhận hàng / Hao hụt
                    </label>
                    <input
                      value={receiveReason}
                      onChange={(e) => setReceiveReason(e.target.value)}
                      placeholder="VD: Nhận đủ, nguyên seal..."
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-xs font-black uppercase tracking-wider text-slate-700">
                    Đối chiếu số lượng xuất đi & thực nhận ({receiveTarget.lines.length} mặt hàng)
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const reset: Record<string, string> = {};
                      for (const line of receiveTarget.lines) {
                        reset[line.id] = String(line.quantity);
                      }
                      setCountedDrafts(reset);
                    }}
                    className="rounded bg-blue-100 px-2.5 py-1 text-xs font-bold text-[#0066cc] hover:bg-blue-200"
                  >
                    Nhận đủ 100% tất cả
                  </button>
                </div>

                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="min-w-full text-left text-sm">
                    <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-600">
                      <tr>
                        <th className="px-3 py-2.5 font-black">Nguyên liệu</th>
                        <th className="px-3 py-2.5 text-right font-black">SL xuất đi</th>
                        <th className="px-3 py-2.5 text-right font-black">Đơn giá lô</th>
                        <th className="px-3 py-2.5 text-right font-black">SL thực nhận</th>
                        <th className="px-3 py-2.5 text-right font-black">Chênh lệch</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {receiveTarget.lines.map((line) => {
                        const rawCounted = countedDrafts[line.id] ?? String(line.quantity);
                        const parsed = Number(rawCounted);
                        const delta = Number.isFinite(parsed)
                          ? Number((parsed - line.quantity).toFixed(4))
                          : 0;

                        return (
                          <tr key={line.id} className="hover:bg-blue-50/20">
                            <td className="px-3 py-2.5">
                              <div className="font-bold text-slate-900">{line.material.name}</div>
                              <div className="text-[11px] text-slate-500">
                                ĐVT: {line.material.unit}
                                {line.expiryDate
                                  ? ` · HSD ${formatDateShort(line.expiryDate)}`
                                  : ""}
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-bold tabular-nums text-slate-700">
                              {line.quantity.toLocaleString("vi-VN")} {line.material.unit}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums text-slate-600">
                              {formatVnd(line.unitCost)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right">
                              <input
                                type="number"
                                min={0}
                                step="any"
                                required
                                aria-label={`Số lượng thực nhận ${line.material.name}`}
                                value={rawCounted}
                                onChange={(e) =>
                                  setCountedDrafts((prev) => ({
                                    ...prev,
                                    [line.id]: e.target.value,
                                  }))
                                }
                                className="h-9 w-28 rounded border border-slate-300 px-2 text-right text-xs font-black tabular-nums outline-none focus:border-[#0066cc]"
                              />
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                              {Math.abs(delta) < 1e-4 ? (
                                <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">
                                  Khớp
                                </span>
                              ) : (
                                <span
                                  className={`rounded px-2 py-0.5 text-xs font-black ${
                                    delta < 0
                                      ? "bg-rose-100 text-rose-800"
                                      : "bg-amber-100 text-amber-900"
                                  }`}
                                >
                                  {delta > 0 ? `+${delta}` : delta} {line.material.unit}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div
                  className={`flex flex-wrap items-center justify-between rounded-lg border px-4 py-3 text-xs font-bold ${
                    receiveVarianceSummary.diffCount > 0
                      ? "border-amber-300 bg-amber-50 text-amber-900"
                      : "border-emerald-200 bg-emerald-50 text-emerald-800"
                  }`}
                >
                  <span>
                    {receiveVarianceSummary.diffCount > 0
                      ? `Phát hiện ${receiveVarianceSummary.diffCount} dòng có chênh lệch vận chuyển.`
                      : "Tất cả dòng hàng đều khớp 100% số lượng xuất đi."}
                  </span>
                  <span className="font-black tabular-nums">
                    Giá trị chênh lệch:{" "}
                    {receiveVarianceSummary.valueVariance > 0 ? "+" : ""}
                    {formatVnd(receiveVarianceSummary.valueVariance)}
                  </span>
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
                <button
                  type="button"
                  disabled={receivingBusy}
                  onClick={() => setReceiveTarget(null)}
                  className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={receivingBusy}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-emerald-600 px-5 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {receivingBusy ? (
                    <Loader2 size={15} className="animate-spin" />
                  ) : (
                    <PackageCheck size={15} />
                  )}
                  Xác nhận nhập kho & Hoàn tất
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
