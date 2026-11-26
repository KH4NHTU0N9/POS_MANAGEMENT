"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  AlertCircle,
  AlertTriangle,
  Boxes,
  CalendarClock,
  CheckCircle2,
  Download,
  Loader2,
  PackagePlus,
  Pencil,
  RefreshCw,
  Save,
  Search,
  X,
} from "lucide-react";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type InventoryTab = "balances" | "fefo";
type FefoStatusFilter = "all" | "expired" | "near" | "safe";

type StockBatchItem = {
  id: string;
  initialQty: number;
  remainingQty: number;
  unitCost: number;
  expiryDate: string | null;
  receivedDate: string;
  isExpired: boolean;
  isNearExpiry: boolean;
};

type InventoryItem = {
  id: string;
  ingredient: string;
  stockQuantity: number;
  usableQuantity: number;
  expiredQuantity: number;
  unit: string;
  minThreshold: number;
  nearExpiryCount: number;
  expiredCount: number;
  stockBatches: StockBatchItem[];
};

type FlattenedFefoRow = {
  batchId: string;
  materialId: string;
  ingredient: string;
  unit: string;
  initialQty: number;
  remainingQty: number;
  unitCost: number;
  expiryDate: string | null;
  receivedDate: string;
  daysLeft: number | null;
  status: "expired" | "near" | "safe";
};

const NEAR_EXPIRY_DAYS = 14;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền quản lý kho nguyên liệu.";
  return `${fallback} (HTTP ${res.status})`;
}

function formatDateShort(iso: string | null): string {
  if (!iso) return "Không HSD";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(d);
}

function computeDaysLeft(expiryIso: string | null): number | null {
  if (!expiryIso) return null;
  const expiryMs = new Date(expiryIso).getTime();
  if (Number.isNaN(expiryMs)) return null;
  return Math.ceil((expiryMs - Date.now()) / MS_PER_DAY);
}

export default function AdminInventoryPage() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();
  const isHqAdmin = user?.role === "ADMIN";

  const [activeTab, setActiveTab] = useState<InventoryTab>("balances");
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Tab 1 filters
  const [search, setSearch] = useState("");
  const [onlyLowStock, setOnlyLowStock] = useState(false);
  const [onlyExpiredAlert, setOnlyExpiredAlert] = useState(false);

  // Tab 2 FEFO filters
  const [fefoSearch, setFefoSearch] = useState("");
  const [fefoStatusFilter, setFefoStatusFilter] = useState<FefoStatusFilter>("all");

  // Create / Upsert form
  const [ingredient, setIngredient] = useState("");
  const [stockQuantity, setStockQuantity] = useState("0");
  const [unit, setUnit] = useState("g");
  const [minThreshold, setMinThreshold] = useState("0");
  const [unitCost, setUnitCost] = useState("0");
  const [expiryDate, setExpiryDate] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Edit / Stock Adjustment modal
  const [editing, setEditing] = useState<InventoryItem | null>(null);
  const [editQty, setEditQty] = useState("0");
  const [editMin, setEditMin] = useState("0");
  const [editUnit, setEditUnit] = useState("g");
  const [editUnitCost, setEditUnitCost] = useState("");
  const [editExpiryDate, setEditExpiryDate] = useState("");
  const [updateGlobalUnit, setUpdateGlobalUnit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const fetchInventory = useCallback(
    async (signal?: AbortSignal): Promise<InventoryItem[]> => {
      const url = withBranchParam(`/api/admin/inventory?nearExpiryDays=${NEAR_EXPIRY_DAYS}`);
      const res = await fetch(url, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải dữ liệu tồn kho"));
      }
      const data = (await res.json()) as {
        items?: Array<Partial<InventoryItem>>;
      };
      const list = Array.isArray(data.items) ? data.items : [];
      return list.map((it) => {
        const stockQty = toNumber(it.stockQuantity, 0);
        const expiredQty = toNumber(it.expiredQuantity, 0);
        const usableQty =
          it.usableQuantity !== undefined
            ? toNumber(it.usableQuantity, 0)
            : Math.max(0, Number((stockQty - expiredQty).toFixed(4)));
        const rawBatches = Array.isArray(it.stockBatches) ? it.stockBatches : [];
        return {
          id: String(it.id ?? ""),
          ingredient: String(it.ingredient ?? ""),
          stockQuantity: stockQty,
          usableQuantity: usableQty,
          expiredQuantity: expiredQty,
          unit: String(it.unit ?? ""),
          minThreshold: toNumber(it.minThreshold, 0),
          nearExpiryCount: toNumber(it.nearExpiryCount, 0),
          expiredCount: toNumber(it.expiredCount, 0),
          stockBatches: rawBatches.map((b) => ({
            id: String(b.id ?? ""),
            initialQty: toNumber(b.initialQty, 0),
            remainingQty: toNumber(b.remainingQty, 0),
            unitCost: toNumber(b.unitCost, 0),
            expiryDate: b.expiryDate ?? null,
            receivedDate: String(b.receivedDate ?? ""),
            isExpired: Boolean(b.isExpired),
            isNearExpiry: Boolean(b.isNearExpiry),
          })),
        };
      });
    },
    [withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function init() {
      try {
        const loaded = await fetchInventory(controller.signal);
        if (!alive) return;
        setItems(loaded);
        setError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Không thể tải tồn kho.");
      } finally {
        if (alive) setLoading(false);
      }
    }

    void init();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [fetchInventory, effectiveBranchId]);

  useEffect(() => {
    if (!editing) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !savingEdit) {
        setEditing(null);
        setEditError(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, savingEdit]);

  function isLowStock(item: InventoryItem): boolean {
    return (
      item.usableQuantity <= 0 ||
      item.stockQuantity <= 0 ||
      (item.minThreshold > 0 && item.usableQuantity <= item.minThreshold)
    );
  }

  const lowStockCount = useMemo(() => items.filter(isLowStock).length, [items]);
  const totalExpiredBatches = useMemo(
    () => items.reduce((sum, it) => sum + it.expiredCount, 0),
    [items],
  );
  const totalNearExpiryBatches = useMemo(
    () => items.reduce((sum, it) => sum + it.nearExpiryCount, 0),
    [items],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      const byText = !q || `${item.ingredient} ${item.unit}`.toLowerCase().includes(q);
      const byLow = !onlyLowStock || isLowStock(item);
      const byExpiry = !onlyExpiredAlert || item.expiredCount > 0 || item.nearExpiryCount > 0;
      return byText && byLow && byExpiry;
    });
  }, [items, search, onlyLowStock, onlyExpiredAlert]);

  // Flattened FEFO batches sorted by expiryDate ASC (nulls last), then receivedDate ASC
  const fefoRows = useMemo<FlattenedFefoRow[]>(() => {
    const all: FlattenedFefoRow[] = [];
    for (const item of items) {
      for (const batch of item.stockBatches) {
        const daysLeft = computeDaysLeft(batch.expiryDate);
        const status: FlattenedFefoRow["status"] =
          batch.isExpired || (daysLeft !== null && daysLeft < 0)
            ? "expired"
            : batch.isNearExpiry || (daysLeft !== null && daysLeft <= NEAR_EXPIRY_DAYS)
              ? "near"
              : "safe";

        all.push({
          batchId: batch.id,
          materialId: item.id,
          ingredient: item.ingredient,
          unit: item.unit,
          initialQty: batch.initialQty,
          remainingQty: batch.remainingQty,
          unitCost: batch.unitCost,
          expiryDate: batch.expiryDate,
          receivedDate: batch.receivedDate,
          daysLeft,
          status,
        });
      }
    }

    return all.sort((a, b) => {
      if (a.expiryDate && b.expiryDate) {
        const diff = new Date(a.expiryDate).getTime() - new Date(b.expiryDate).getTime();
        if (diff !== 0) return diff;
      } else if (a.expiryDate && !b.expiryDate) {
        return -1;
      } else if (!a.expiryDate && b.expiryDate) {
        return 1;
      }
      return new Date(a.receivedDate).getTime() - new Date(b.receivedDate).getTime();
    });
  }, [items]);

  const filteredFefoRows = useMemo(() => {
    const q = fefoSearch.trim().toLowerCase();
    return fefoRows.filter((row) => {
      const byText =
        !q || `${row.ingredient} ${row.batchId} ${row.unit}`.toLowerCase().includes(q);
      const byStatus = fefoStatusFilter === "all" || row.status === fefoStatusFilter;
      return byText && byStatus;
    });
  }, [fefoRows, fefoSearch, fefoStatusFilter]);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const loaded = await fetchInventory();
      setItems(loaded);
      setError(null);
      setNotice("Đã đồng bộ tồn kho & lô hàng FEFO mới nhất.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tải lại tồn kho.");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;

    const trimmedName = ingredient.trim();
    const trimmedUnit = unit.trim();
    const qty = Number(stockQuantity);
    const min = Number(minThreshold);
    const cost = Number(unitCost);

    if (!trimmedName) {
      setCreateError("Vui lòng nhập tên nguyên liệu.");
      return;
    }
    if (!trimmedUnit) {
      setCreateError("Vui lòng nhập đơn vị tính (g, ml, cái...).");
      return;
    }
    if (!Number.isFinite(qty) || qty < 0) {
      setCreateError("Số lượng tồn phải là số không âm hợp lệ.");
      return;
    }
    if (!Number.isFinite(min) || min < 0) {
      setCreateError("Ngưỡng cảnh báo tối thiểu phải là số không âm hợp lệ.");
      return;
    }
    if (!Number.isFinite(cost) || cost < 0) {
      setCreateError("Đơn giá nhập phải >= 0.");
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/inventory"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
          ingredient: trimmedName,
          stockQuantity: qty,
          unit: trimmedUnit,
          minThreshold: min,
          unitCost: cost,
          expiryDate: expiryDate.trim() || null,
        }),
      });
      if (!res.ok) {
        setCreateError(await extractError(res, "Không thể lưu nguyên liệu"));
        return;
      }

      const loaded = await fetchInventory();
      setItems(loaded);
      setIngredient("");
      setStockQuantity("0");
      setMinThreshold("0");
      setUnitCost("0");
      setExpiryDate("");
      setNotice(
        `Đã cập nhật tồn kho nguyên liệu "${trimmedName}" (đồng bộ StockBatch & sổ kho ADJUSTMENT).`,
      );
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setCreating(false);
    }
  }

  function openEditModal(item: InventoryItem) {
    setEditing(item);
    setEditQty(String(item.stockQuantity));
    setEditMin(String(item.minThreshold));
    setEditUnit(item.unit);
    setEditUnitCost("");
    setEditExpiryDate("");
    setUpdateGlobalUnit(false);
    setEditError(null);
  }

  async function handleUpdate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || savingEdit) return;

    const qty = Number(editQty);
    const min = Number(editMin);
    const trimmedUnit = editUnit.trim();
    const parsedCost = editUnitCost.trim() ? Number(editUnitCost) : undefined;

    if (!Number.isFinite(qty) || qty < 0) {
      setEditError("Số lượng tồn phải là số không âm hợp lệ.");
      return;
    }
    if (!Number.isFinite(min) || min < 0) {
      setEditError("Ngưỡng tối thiểu phải là số không âm hợp lệ.");
      return;
    }
    if (!trimmedUnit) {
      setEditError("Đơn vị tính không được để trống.");
      return;
    }
    if (parsedCost !== undefined && (!Number.isFinite(parsedCost) || parsedCost < 0)) {
      setEditError("Đơn giá lô điều chỉnh phải >= 0.");
      return;
    }

    setSavingEdit(true);
    setEditError(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/inventory"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
          id: editing.id,
          stockQuantity: qty,
          unit: trimmedUnit,
          minThreshold: min,
          ...(parsedCost !== undefined ? { unitCost: parsedCost } : {}),
          ...(editExpiryDate.trim() ? { expiryDate: editExpiryDate.trim() } : {}),
          updateGlobalUnit: isHqAdmin && updateGlobalUnit,
        }),
      });
      if (!res.ok) {
        setEditError(await extractError(res, "Không thể điều chỉnh tồn kho"));
        return;
      }

      const loaded = await fetchInventory();
      setItems(loaded);
      setNotice(
        `Đã điều chỉnh tồn kho "${editing.ingredient}" thành ${qty.toLocaleString("vi-VN")} ${trimmedUnit} (đồng bộ lô StockBatch).`,
      );
      setEditing(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSavingEdit(false);
    }
  }

  function exportCsv() {
    if (activeTab === "fefo") {
      const headers = [
        "Nguyên liệu",
        "Mã lô",
        "Ngày nhập",
        "Hạn sử dụng",
        "Còn lại",
        "Ban đầu",
        "Đơn vị",
        "Đơn giá (VND)",
        "Trạng thái FEFO",
      ];
      const rows = filteredFefoRows.map((row) => [
        row.ingredient,
        row.batchId.slice(0, 8).toUpperCase(),
        formatDateShort(row.receivedDate),
        formatDateShort(row.expiryDate),
        row.remainingQty,
        row.initialQty,
        row.unit,
        row.unitCost,
        row.status === "expired"
          ? "Đã hết hạn"
          : row.status === "near"
            ? `Sắp hết hạn (${row.daysLeft ?? 0} ngày)`
            : "An toàn",
      ]);
      const csv = buildCsv(headers, rows);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `lo-hang-fefo-${getVnDateKey()}.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
      setNotice(`Đã xuất ${rows.length} lô hàng FEFO ra tệp CSV.`);
      return;
    }

    const headers = [
      "Nguyên liệu",
      "Tổng tồn",
      "Khả dụng",
      "Đã hết hạn",
      "Đơn vị",
      "Ngưỡng tối thiểu",
      "Số lô sắp hết hạn",
      "Số lô đã hết hạn",
      "Trạng thái",
    ];
    const rows = filtered.map((item) => [
      item.ingredient,
      item.stockQuantity,
      item.usableQuantity,
      item.expiredQuantity,
      item.unit,
      item.minThreshold,
      item.nearExpiryCount,
      item.expiredCount,
      item.usableQuantity <= 0
        ? "Hết hàng khả dụng"
        : item.minThreshold > 0 && item.usableQuantity <= item.minThreshold
          ? "Dưới ngưỡng tối thiểu"
          : item.expiredCount > 0
            ? "Có lô hết hạn"
            : "Ổn định",
    ]);
    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `ton-kho-nguyen-lieu-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${filtered.length} nguyên liệu ra tệp CSV.`);
  }

  const editDeltaPreview = useMemo(() => {
    if (!editing) return 0;
    const next = Number(editQty);
    if (!Number.isFinite(next)) return 0;
    return Number((next - editing.stockQuantity).toFixed(4));
  }, [editing, editQty]);

  return (
    <AppShell
      title="Kho Nguyên liệu & Lô hàng FEFO"
      subtitle="Theo dõi tồn khả dụng, tồn hết hạn theo chi nhánh, cảnh báo định mức và quản lý hạn sử dụng FEFO."
      right={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            aria-label="Làm mới tồn kho"
            title="Làm mới"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <RefreshCw size={17} className={refreshing ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={activeTab === "fefo" ? filteredFefoRows.length === 0 : filtered.length === 0}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <Download size={15} />
            Xuất CSV
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800"
          >
            <div className="flex items-center gap-2">
              <AlertCircle size={18} className="shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              className="rounded-md bg-rose-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-800"
            >
              Thử lại
            </button>
          </div>
        )}

        {notice && !error && (
          <div
            role="status"
            className="flex items-center justify-between rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-semibold text-[#0066cc]"
          >
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Đóng thông báo"
              className="rounded p-1 text-[#0066cc] hover:bg-blue-100"
            >
              <X size={16} />
            </button>
          </div>
        )}

        {/* KPI Cards */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Tổng nguyên liệu
            </div>
            <div className="mt-2 text-2xl font-black text-slate-900">{items.length}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Dưới ngưỡng / Hết hàng
            </div>
            <div
              className={`mt-2 text-2xl font-black ${
                lowStockCount > 0 ? "text-rose-700" : "text-emerald-700"
              }`}
            >
              {lowStockCount}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Lô sắp hết hạn (&le; 14 ngày)
            </div>
            <div
              className={`mt-2 text-2xl font-black ${
                totalNearExpiryBatches > 0 ? "text-amber-700" : "text-emerald-700"
              }`}
            >
              {totalNearExpiryBatches}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Lô đã hết hạn
            </div>
            <div
              className={`mt-2 text-2xl font-black ${
                totalExpiredBatches > 0 ? "text-rose-700" : "text-emerald-700"
              }`}
            >
              {totalExpiredBatches}
            </div>
          </div>
        </div>

        {/* 2-Tab Navigation */}
        <div
          role="tablist"
          aria-label="Chế độ xem kho nguyên liệu"
          className="flex flex-wrap gap-1.5 rounded-lg border border-slate-200 bg-white p-1.5 shadow-sm"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "balances"}
            onClick={() => setActiveTab("balances")}
            className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-bold transition ${
              activeTab === "balances"
                ? "bg-[#0066cc] text-white shadow-sm"
                : "text-slate-700 hover:bg-slate-100"
            }`}
          >
            <Boxes size={16} />
            Tồn kho nguyên liệu ({items.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "fefo"}
            onClick={() => setActiveTab("fefo")}
            className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-bold transition ${
              activeTab === "fefo"
                ? "bg-[#0066cc] text-white shadow-sm"
                : "text-slate-700 hover:bg-slate-100"
            }`}
          >
            <CalendarClock size={16} />
            Lô hàng & Hạn sử dụng (FEFO) ({fefoRows.length})
          </button>
        </div>

        {/* ==================== TAB 1: BALANCES ==================== */}
        {activeTab === "balances" && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[350px_1fr]">
            <form
              onSubmit={(event) => void handleCreate(event)}
              noValidate
              className="h-fit rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
            >
              <h2 className="text-base font-black text-slate-900">Thêm / Cập nhật nguyên liệu</h2>
              <p className="mt-1 text-xs font-medium text-slate-600">
                Mọi điều chỉnh tự động đồng bộ lô <strong>StockBatch</strong> và ghi sổ{" "}
                <strong>ADJUSTMENT</strong>.
              </p>
              <div className="mt-4 space-y-3.5">
                {createError && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                  >
                    <AlertCircle size={15} className="shrink-0" />
                    <span>{createError}</span>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="inv-name"
                    className="block text-xs font-bold uppercase tracking-wider text-slate-700"
                  >
                    Tên nguyên liệu <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="inv-name"
                    required
                    value={ingredient}
                    onChange={(event) => setIngredient(event.target.value)}
                    placeholder="VD: Cà phê hạt Arabica"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="inv-qty"
                      className="block text-xs font-bold uppercase tracking-wider text-slate-700"
                    >
                      Tồn kho <span className="text-rose-600">*</span>
                    </label>
                    <input
                      id="inv-qty"
                      type="number"
                      min={0}
                      step="any"
                      required
                      value={stockQuantity}
                      onChange={(event) => setStockQuantity(event.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="inv-unit"
                      className="block text-xs font-bold uppercase tracking-wider text-slate-700"
                    >
                      Đơn vị <span className="text-rose-600">*</span>
                    </label>
                    <input
                      id="inv-unit"
                      required
                      value={unit}
                      onChange={(event) => setUnit(event.target.value)}
                      placeholder="g, ml, cái"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="inv-min"
                      className="block text-xs font-bold uppercase tracking-wider text-slate-700"
                    >
                      Ngưỡng tối thiểu
                    </label>
                    <input
                      id="inv-min"
                      type="number"
                      min={0}
                      step="any"
                      value={minThreshold}
                      onChange={(event) => setMinThreshold(event.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="inv-cost"
                      className="block text-xs font-bold uppercase tracking-wider text-slate-700"
                    >
                      Đơn giá (VND)
                    </label>
                    <input
                      id="inv-cost"
                      type="number"
                      min={0}
                      step="any"
                      value={unitCost}
                      onChange={(event) => setUnitCost(event.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="inv-expiry"
                    className="block text-xs font-bold uppercase tracking-wider text-slate-700"
                  >
                    Hạn sử dụng lô mới (tùy chọn)
                  </label>
                  <input
                    id="inv-expiry"
                    type="date"
                    value={expiryDate}
                    onChange={(event) => setExpiryDate(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={creating}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                >
                  {creating ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : (
                    <PackagePlus size={16} />
                  )}
                  {creating ? "Đang lưu..." : "Lưu nguyên liệu"}
                </button>
              </div>
            </form>

            <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
              <div className="border-b border-slate-200 p-4">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                  <div className="relative flex-1">
                    <Search
                      size={16}
                      className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                    />
                    <input
                      type="search"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder="Tìm tên nguyên liệu, đơn vị..."
                      aria-label="Tìm kiếm nguyên liệu"
                      className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setOnlyLowStock((prev) => !prev)}
                      aria-pressed={onlyLowStock}
                      className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors ${
                        onlyLowStock
                          ? "bg-rose-600 text-white"
                          : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      <AlertTriangle size={14} />
                      Dưới ngưỡng ({lowStockCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setOnlyExpiredAlert((prev) => !prev)}
                      aria-pressed={onlyExpiredAlert}
                      className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors ${
                        onlyExpiredAlert
                          ? "bg-amber-600 text-white"
                          : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      <CalendarClock size={14} />
                      Cảnh báo HSD
                    </button>
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-sm">
                  <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                    <tr>
                      <th className="whitespace-nowrap px-4 py-3 font-black">Nguyên liệu</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-black">
                        Tổng tồn
                      </th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-black">
                        Khả dụng
                      </th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-black">Hết hạn</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-black">
                        Ngưỡng tối thiểu
                      </th>
                      <th className="whitespace-nowrap px-4 py-3 font-black">Cảnh báo</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-black">
                        Thao tác
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {loading ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-12 text-center text-slate-600">
                          <span className="inline-flex items-center gap-2 font-semibold">
                            <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                            Đang tải tồn kho...
                          </span>
                        </td>
                      </tr>
                    ) : filtered.length === 0 ? (
                      <tr>
                        <td
                          colSpan={7}
                          className="px-4 py-12 text-center text-sm font-semibold text-slate-600"
                        >
                          Chưa có nguyên liệu phù hợp.
                        </td>
                      </tr>
                    ) : (
                      filtered.map((item) => {
                        const outOfStock = item.usableQuantity <= 0;
                        const belowMin =
                          !outOfStock &&
                          item.minThreshold > 0 &&
                          item.usableQuantity <= item.minThreshold;
                        const hasExpired = item.expiredQuantity > 0 || item.expiredCount > 0;
                        const hasNearExpiry = item.nearExpiryCount > 0;

                        return (
                          <tr
                            key={item.id}
                            className={
                              outOfStock || hasExpired
                                ? "bg-rose-50/50"
                                : belowMin || hasNearExpiry
                                  ? "bg-amber-50/50"
                                  : "hover:bg-blue-50/40"
                            }
