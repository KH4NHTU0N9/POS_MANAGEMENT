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
  Loader2,
  PackagePlus,
  Pencil,
  Save,
  X,
} from "lucide-react";
import {
  KiotWorkspaceLayout,
  type KiotColumnDef,
} from "@/components/admin/KiotWorkspaceLayout";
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
  const [unitFilter, setUnitFilter] = useState("ALL");
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [selectedItem, setSelectedItem] = useState<InventoryItem | null>(null);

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
      setCreateModalOpen(false);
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

  const unitOptions = useMemo(() => {
    const unique = new Set<string>();
    for (const it of items) {
      if (it.unit) unique.add(it.unit);
    }
    return Array.from(unique).sort((a, b) => a.localeCompare(b, "vi"));
  }, [items]);

  const displayedItems = useMemo(() => {
    if (unitFilter === "ALL") return filtered;
    return filtered.filter((it) => it.unit === unitFilter);
  }, [filtered, unitFilter]);

  const balanceColumns: KiotColumnDef<InventoryItem>[] = useMemo(
    () => [
      {
        key: "ingredient",
        label: "Nguyên liệu",
        hideable: false,
        render: (item) => (
          <div>
            <div className="font-bold text-slate-900">{item.ingredient}</div>
            <div className="text-[11px] font-semibold text-slate-500">
              {item.stockBatches.length} lô đang còn tồn
            </div>
          </div>
        ),
      },
      {
        key: "stockQuantity",
        label: "Tổng tồn",
        align: "right",
        render: (item) => (
          <span className="font-bold tabular-nums text-slate-900">
            {item.stockQuantity.toLocaleString("vi-VN")} {item.unit}
          </span>
        ),
      },
      {
        key: "usableQuantity",
        label: "Khả dụng",
        align: "right",
        render: (item) => (
          <span className="font-bold tabular-nums text-emerald-700">
            {item.usableQuantity.toLocaleString("vi-VN")} {item.unit}
          </span>
        ),
      },
      {
        key: "expiredQuantity",
        label: "Hết hạn",
        align: "right",
        render: (item) => (
          <span
            className={`font-bold tabular-nums ${
              item.expiredQuantity > 0 ? "text-rose-700" : "text-slate-400"
            }`}
          >
            {item.expiredQuantity.toLocaleString("vi-VN")} {item.unit}
          </span>
        ),
      },
      {
        key: "minThreshold",
        label: "Định mức min",
        align: "right",
        render: (item) => (
          <span className="font-semibold tabular-nums text-slate-700">
            {item.minThreshold.toLocaleString("vi-VN")} {item.unit}
          </span>
        ),
      },
      {
        key: "status",
        label: "Cảnh báo",
        render: (item) => {
          const outOfStock = item.usableQuantity <= 0;
          const belowMin =
            !outOfStock && item.minThreshold > 0 && item.usableQuantity <= item.minThreshold;
          const hasExpired = item.expiredQuantity > 0 || item.expiredCount > 0;
          const hasNearExpiry = item.nearExpiryCount > 0;
          return (
            <div className="flex flex-wrap gap-1">
              {outOfStock ? (
                <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-800">
                  <AlertTriangle size={10} /> Hết hàng
                </span>
              ) : belowMin ? (
                <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                  <AlertTriangle size={10} /> Dưới ngưỡng
                </span>
              ) : null}
              {hasExpired && (
                <span className="rounded bg-rose-600 px-2 py-0.5 text-[11px] font-bold text-white">
                  Hết hạn ({item.expiredCount})
                </span>
              )}
              {!hasExpired && hasNearExpiry && (
                <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                  Sắp hết hạn ({item.nearExpiryCount})
                </span>
              )}
              {!outOfStock && !belowMin && !hasExpired && !hasNearExpiry && (
                <span className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                  Ổn định
                </span>
              )}
            </div>
          );
        },
      },
    ],
    [],
  );

  const fefoColumns: KiotColumnDef<FlattenedFefoRow>[] = useMemo(
    () => [
      {
        key: "ingredient",
        label: "Nguyên liệu",
        hideable: false,
        render: (row) => <span className="font-bold text-slate-900">{row.ingredient}</span>,
      },
      {
        key: "batchId",
        label: "Mã lô",
        render: (row) => (
          <span className="font-mono text-xs font-semibold text-slate-600">
            {row.batchId.slice(0, 8).toUpperCase()}
          </span>
        ),
      },
      {
        key: "receivedDate",
        label: "Ngày nhập",
        render: (row) => <span className="text-xs text-slate-600">{formatDateShort(row.receivedDate)}</span>,
      },
      {
        key: "expiryDate",
        label: "Hạn sử dụng (FEFO)",
        render: (row) => (
          <div className="font-bold text-slate-900">
            {formatDateShort(row.expiryDate)}
            {row.daysLeft !== null && (
              <span
                className={`ml-1.5 text-[11px] font-semibold ${
                  row.status === "expired"
                    ? "text-rose-700"
                    : row.status === "near"
                      ? "text-amber-700"
                      : "text-emerald-700"
                }`}
              >
                ({row.daysLeft < 0 ? `quá ${Math.abs(row.daysLeft)}n` : `còn ${row.daysLeft}n`})
              </span>
            )}
          </div>
        ),
      },
      {
        key: "remainingQty",
        label: "Còn lại / Ban đầu",
        align: "right",
        render: (row) => {
          const ratioPct =
            row.initialQty > 0 ? Math.min(100, Math.round((row.remainingQty / row.initialQty) * 100)) : 0;
          return (
            <div className="tabular-nums">
              <div className="font-bold text-slate-900">
                {row.remainingQty.toLocaleString("vi-VN")} / {row.initialQty.toLocaleString("vi-VN")}{" "}
                {row.unit}
              </div>
              <div className="mt-1 h-1.5 w-24 ml-auto overflow-hidden rounded-full bg-slate-200">
                <div
                  className={`h-full rounded-full ${
                    row.status === "expired"
                      ? "bg-rose-600"
                      : row.status === "near"
                        ? "bg-amber-500"
                        : "bg-emerald-600"
                  }`}
                  style={{ width: `${ratioPct}%` }}
                />
              </div>
            </div>
          );
        },
      },
      {
        key: "unitCost",
        label: "Giá vốn",
        align: "right",
        render: (row) => (
          <span className="font-semibold tabular-nums text-slate-700">{formatVnd(row.unitCost)}</span>
        ),
      },
      {
        key: "value",
        label: "Giá trị tồn",
        align: "right",
        render: (row) => (
          <span className="font-bold tabular-nums text-[#0066cc]">
            {formatVnd(row.remainingQty * row.unitCost)}
          </span>
        ),
      },
      {
        key: "status",
        label: "Trạng thái",
        render: (row) =>
          row.status === "expired" ? (
            <span className="inline-flex items-center gap-1 rounded bg-rose-600 px-2 py-0.5 text-[11px] font-bold text-white">
              <AlertTriangle size={11} /> Đã hết hạn
            </span>
          ) : row.status === "near" ? (
            <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">
              <CalendarClock size={11} /> Cận hạn &le; 14n
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
              <CheckCircle2 size={11} /> An toàn
            </span>
          ),
      },
    ],
    [],
  );

  return (
    <AppShell
      title="Kho Nguyên liệu & Lô hàng FEFO"
      subtitle="Theo dõi tồn khả dụng, tồn hết hạn theo chi nhánh, cảnh báo định mức và quản lý lô hạn dùng FEFO."
    >
      <div className="space-y-3">
        {/* 2-Tab Navigation */}
        <div
          role="tablist"
          aria-label="Chế độ xem kho nguyên liệu"
          className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "balances"}
            onClick={() => setActiveTab("balances")}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
              activeTab === "balances"
                ? "bg-[#0066cc] text-white shadow-2xs"
                : "text-slate-700 hover:bg-slate-100"
            }`}
          >
            <Boxes size={15} />
            Tồn kho nguyên liệu ({items.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "fefo"}
            onClick={() => setActiveTab("fefo")}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
              activeTab === "fefo"
                ? "bg-[#0066cc] text-white shadow-2xs"
                : "text-slate-700 hover:bg-slate-100"
            }`}
          >
            <CalendarClock size={15} />
            Lô hàng &amp; Hạn sử dụng FEFO ({fefoRows.length})
          </button>
        </div>

        {/* ==================== TAB 1: BALANCES ==================== */}
        {activeTab === "balances" && (
          <KiotWorkspaceLayout<InventoryItem>
            storageKey="admin_inventory_balances"
            defaultDensity="compact"
            summaryStrip={
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                  <span>
                    <span className="text-slate-500">Tổng nguyên liệu:</span>{" "}
                    <strong className="text-slate-900">{items.length}</strong>
                  </span>
                  <span>
                    <span className="text-slate-500">Dưới ngưỡng / Hết:</span>{" "}
                    <strong className={lowStockCount > 0 ? "text-rose-700" : "text-emerald-700"}>
                      {lowStockCount}
                    </strong>
                  </span>
                  <span>
                    <span className="text-slate-500">Lô sắp hết hạn (&le; 14n):</span>{" "}
                    <strong
                      className={
                        totalNearExpiryBatches > 0 ? "text-amber-700" : "text-emerald-700"
                      }
                    >
                      {totalNearExpiryBatches}
                    </strong>
                  </span>
                  <span>
                    <span className="text-slate-500">Lô đã hết hạn:</span>{" "}
                    <strong
                      className={totalExpiredBatches > 0 ? "text-rose-700" : "text-emerald-700"}
                    >
                      {totalExpiredBatches}
                    </strong>
                  </span>
                </div>
                <span className="text-[11px] text-slate-500">
                  Mọi điều chỉnh tự động đồng bộ StockBatch
                </span>
              </div>
            }
            alerts={
              <>
                {error && (
                  <div
                    role="alert"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800"
                  >
                    <div className="flex items-center gap-2">
                      <AlertCircle size={16} className="shrink-0" />
                      <span>{error}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRefresh()}
                      className="rounded-md bg-rose-700 px-3 py-1 text-xs font-bold text-white hover:bg-rose-800"
                    >
                      Thử lại
                    </button>
                  </div>
                )}
                {notice && !error && (
                  <div
                    role="status"
                    className="flex items-center justify-between rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-xs font-semibold text-[#0066cc]"
                  >
                    <span>{notice}</span>
                    <button
                      type="button"
                      onClick={() => setNotice(null)}
                      aria-label="Đóng thông báo"
                      className="rounded p-1 text-[#0066cc] hover:bg-blue-100"
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}
              </>
            }
            filters={
              <div className="space-y-3">
                <div>
                  <label className="mb-1.5 block text-xs font-bold text-slate-700">
                    Đơn vị tính
                  </label>
                  <select
                    value={unitFilter}
                    onChange={(e) => setUnitFilter(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800"
                  >
                    <option value="ALL">Tất cả đơn vị</option>
                    {unitOptions.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50/70 px-2.5 py-2 text-xs font-bold text-rose-900">
                  <input
                    type="checkbox"
                    checked={onlyLowStock}
                    onChange={(e) => setOnlyLowStock(e.target.checked)}
                  />
                  Dưới ngưỡng / Hết hàng ({lowStockCount})
                </label>

                <label className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-2 text-xs font-bold text-amber-900">
                  <input
                    type="checkbox"
                    checked={onlyExpiredAlert}
                    onChange={(e) => setOnlyExpiredAlert(e.target.checked)}
                  />
                  Cảnh báo cận hạn / Hết hạn
                </label>
              </div>
            }
            activeFilterCount={
              (onlyLowStock ? 1 : 0) + (onlyExpiredAlert ? 1 : 0) + (unitFilter !== "ALL" ? 1 : 0)
            }
            onResetFilters={() => {
              setOnlyLowStock(false);
              setOnlyExpiredAlert(false);
              setUnitFilter("ALL");
              setSearch("");
            }}
            searchValue={search}
            onSearchChange={setSearch}
            searchPlaceholder="Tìm tên nguyên liệu, đơn vị tính..."
            onRefresh={() => void handleRefresh()}
            refreshing={refreshing}
            onCreate={() => {
              setCreateError(null);
              setCreateModalOpen(true);
            }}
            createLabel="Thêm nguyên liệu"
            onExportCsv={exportCsv}
            columns={balanceColumns}
            rows={displayedItems}
            rowKey={(it) => it.id}
            loading={loading}
            emptyMessage="Chưa có nguyên liệu phù hợp."
            onRowClick={(it) => setSelectedItem(it)}
            renderActions={(item) => (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openEditModal(item);
                }}
                title="Điều chỉnh tồn kho"
                aria-label={`Điều chỉnh ${item.ingredient}`}
                className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
              >
                <Pencil size={13} />
              </button>
            )}
            detailItem={selectedItem}
            onCloseDetail={() => setSelectedItem(null)}
            detailTitle={selectedItem ? selectedItem.ingredient : ""}
            detailSubtitle={
              selectedItem
                ? `Tồn tổng: ${selectedItem.stockQuantity.toLocaleString("vi-VN")} ${selectedItem.unit} · Khả dụng: ${selectedItem.usableQuantity.toLocaleString("vi-VN")} ${selectedItem.unit}`
                : ""
            }
            renderDetail={(item) => (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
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
                          >
                            <td className="whitespace-nowrap px-4 py-3.5">
                              <div className="font-bold text-slate-900">{item.ingredient}</div>
                              <div className="text-[11px] font-semibold text-slate-500">
                                {item.stockBatches.length} lô đang còn tồn
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums text-slate-900">
                              {item.stockQuantity.toLocaleString("vi-VN")} {item.unit}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums text-emerald-700">
                              {item.usableQuantity.toLocaleString("vi-VN")} {item.unit}
                            </td>
                            <td
                              className={`whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums ${
                                item.expiredQuantity > 0 ? "text-rose-700" : "text-slate-400"
                              }`}
                            >
                              {item.expiredQuantity.toLocaleString("vi-VN")} {item.unit}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3.5 text-right font-semibold tabular-nums text-slate-700">
                              {item.minThreshold.toLocaleString("vi-VN")} {item.unit}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3.5">
                              <div className="flex flex-wrap gap-1">
                                {outOfStock ? (
                                  <span className="inline-flex items-center gap-1 rounded-md bg-rose-100 px-2 py-0.5 text-xs font-bold text-rose-800">
                                    <AlertTriangle size={11} />
                                    Hết hàng
                                  </span>
                                ) : belowMin ? (
                                  <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">
                                    <AlertTriangle size={11} />
                                    Dưới ngưỡng
                                  </span>
                                ) : null}
                                {hasExpired && (
                                  <span className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2 py-0.5 text-xs font-bold text-white">
                                    Hết hạn ({item.expiredCount})
                                  </span>
                                )}
                                {!hasExpired && hasNearExpiry && (
                                  <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
                                    Sắp hết hạn ({item.nearExpiryCount})
                                  </span>
                                )}
                                {!outOfStock && !belowMin && !hasExpired && !hasNearExpiry && (
                                  <span className="inline-flex rounded-md bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">
                                    Ổn định
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-4 py-3.5 text-right">
                              <button
                                type="button"
                                onClick={() => openEditModal(item)}
                                title="Điều chỉnh tồn kho"
                                aria-label={`Điều chỉnh ${item.ingredient}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                              >
                                <Pencil size={14} />
                              </button>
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
        )}

        {/* ==================== TAB 2: FEFO STOCK BATCHES ==================== */}
        {activeTab === "fefo" && (
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-200 p-4">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="relative flex-1 max-w-md">
                  <Search
                    size={16}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                  />
                  <input
                    type="search"
                    value={fefoSearch}
                    onChange={(e) => setFefoSearch(e.target.value)}
                    placeholder="Tìm tên nguyên liệu, mã lô..."
                    aria-label="Tìm kiếm lô hàng FEFO"
                    className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "all", label: `Tất cả (${fefoRows.length})` },
                      {
                        id: "expired",
                        label: `Đã hết hạn (${fefoRows.filter((r) => r.status === "expired").length})`,
                      },
                      {
                        id: "near",
                        label: `Sắp hết hạn ≤ 14 ngày (${fefoRows.filter((r) => r.status === "near").length})`,
                      },
                      {
                        id: "safe",
                        label: `An toàn (${fefoRows.filter((r) => r.status === "safe").length})`,
                      },
                    ] as const
                  ).map((pill) => (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={() => setFefoStatusFilter(pill.id)}
                      className={`h-9 rounded-lg px-3 text-xs font-bold transition ${
                        fefoStatusFilter === pill.id
                          ? pill.id === "expired"
                            ? "bg-rose-600 text-white"
                            : pill.id === "near"
                              ? "bg-amber-600 text-white"
                              : pill.id === "safe"
                                ? "bg-emerald-600 text-white"
                                : "bg-[#0066cc] text-white"
                          : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Nguyên liệu</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Mã lô</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Ngày nhập</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Hạn sử dụng (FEFO)</th>
                    <th className="whitespace-nowrap px-4 py-3 text-right font-black">
                      Còn lại / Ban đầu
                    </th>
                    <th className="whitespace-nowrap px-4 py-3 text-right font-black">Đơn giá</th>
                    <th className="whitespace-nowrap px-4 py-3 text-right font-black">
                      Giá trị tồn
                    </th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Trạng thái</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-12 text-center text-slate-600">
                        <span className="inline-flex items-center gap-2 font-semibold">
                          <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                          Đang tải danh sách lô hàng FEFO...
                        </span>
                      </td>
                    </tr>
                  ) : filteredFefoRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={8}
                        className="px-4 py-12 text-center text-sm font-semibold text-slate-600"
                      >
                        Không có lô hàng nào khớp bộ lọc.
                      </td>
                    </tr>
                  ) : (
                    filteredFefoRows.map((row) => {
                      const ratioPct =
                        row.initialQty > 0
                          ? Math.min(100, Math.round((row.remainingQty / row.initialQty) * 100))
                          : 0;
                      const value = row.remainingQty * row.unitCost;

                      return (
                        <tr
                          key={row.batchId}
                          className={
                            row.status === "expired"
                              ? "bg-rose-50/70"
                              : row.status === "near"
                                ? "bg-amber-50/70"
                                : "hover:bg-emerald-50/30"
                          }
                        >
                          <td className="whitespace-nowrap px-4 py-3 font-bold text-slate-900">
                            {row.ingredient}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold text-slate-600">
                            {row.batchId.slice(0, 8).toUpperCase()}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-xs font-semibold text-slate-600">
                            {formatDateShort(row.receivedDate)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 font-bold text-slate-900">
                            {formatDateShort(row.expiryDate)}
                            {row.daysLeft !== null && (
                              <span
                                className={`ml-1.5 text-xs font-semibold ${
                                  row.status === "expired"
                                    ? "text-rose-700"
                                    : row.status === "near"
                                      ? "text-amber-700"
                                      : "text-emerald-700"
                                }`}
                              >
                                ({row.daysLeft < 0 ? `quá ${Math.abs(row.daysLeft)} ngày` : `còn ${row.daysLeft} ngày`})
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right">
                            <div className="font-bold tabular-nums text-slate-900">
                              {row.remainingQty.toLocaleString("vi-VN")} /{" "}
                              {row.initialQty.toLocaleString("vi-VN")} {row.unit}
                            </div>
                            <div className="mt-1 h-1.5 w-28 ml-auto overflow-hidden rounded-full bg-slate-200">
                              <div
                                className={`h-full rounded-full ${
                                  row.status === "expired"
                                    ? "bg-rose-600"
                                    : row.status === "near"
                                      ? "bg-amber-500"
                                      : "bg-emerald-600"
                                }`}
                                style={{ width: `${ratioPct}%` }}
                              />
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right font-semibold tabular-nums text-slate-700">
                            {formatVnd(row.unitCost)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right font-bold tabular-nums text-[#0066cc]">
                            {formatVnd(value)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3">
                            {row.status === "expired" ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2.5 py-1 text-xs font-bold text-white">
                                <AlertTriangle size={12} />
                                Đã hết hạn
                              </span>
                            ) : row.status === "near" ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-900">
                                <CalendarClock size={12} />
                                Sắp hết hạn &le; 14 ngày
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-800">
                                <CheckCircle2 size={12} />
                                An toàn
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* ==================== MODAL: STOCK ADJUSTMENT ==================== */}
      {editing && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="inv-edit-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !savingEdit) {
              setEditing(null);
              setEditError(null);
            }
          }}
        >
          <div className="flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <div className="text-xs font-bold uppercase text-[#0066cc]">
                  Điều chỉnh tồn kho (đồng bộ StockBatch)
                </div>
                <h2 id="inv-edit-title" className="text-lg font-black text-slate-900">
                  {editing.ingredient}
                </h2>
              </div>
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => {
                  setEditing(null);
                  setEditError(null);
                }}
                aria-label="Đóng hộp thoại điều chỉnh tồn kho"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <form
              onSubmit={(event) => void handleUpdate(event)}
              noValidate
              className="flex flex-col overflow-y-auto"
            >
              <div className="space-y-4 p-5">
                {editError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                  >
                    {editError}
                  </div>
                )}

                <div>
                  <label
                    htmlFor="inv-edit-qty"
                    className="block text-xs font-bold uppercase text-slate-700"
                  >
                    Số lượng tồn mới ({editUnit}) <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="inv-edit-qty"
                    type="number"
                    min={0}
                    step="any"
                    required
                    value={editQty}
                    onChange={(event) => setEditQty(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                  <div className="mt-1 text-xs font-semibold text-slate-600">
                    Chênh lệch:{" "}
                    <span
                      className={
                        editDeltaPreview > 0
                          ? "text-emerald-700"
                          : editDeltaPreview < 0
                            ? "text-rose-700"
                            : "text-slate-600"
                      }
                    >
                      {editDeltaPreview > 0 ? "+" : ""}
                      {editDeltaPreview.toLocaleString("vi-VN")} {editUnit}
                    </span>{" "}
                    {editDeltaPreview > 0
                      ? "(sẽ tạo lô StockBatch mới)"
                      : editDeltaPreview < 0
                        ? "(sẽ trừ dần lô theo FEFO)"
                        : ""}
                  </div>
                </div>

                {editDeltaPreview > 0 && (
                  <div className="grid grid-cols-2 gap-3 rounded-lg border border-blue-100 bg-blue-50/50 p-3">
                    <div>
                      <label
                        htmlFor="inv-edit-cost"
                        className="block text-[11px] font-bold uppercase text-slate-700"
                      >
                        Đơn giá lô (VND)
                      </label>
                      <input
                        id="inv-edit-cost"
                        type="number"
                        min={0}
                        step="any"
                        value={editUnitCost}
                        onChange={(e) => setEditUnitCost(e.target.value)}
                        placeholder="0"
                        className="mt-1 h-9 w-full rounded border border-slate-300 bg-white px-2.5 text-xs font-semibold"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="inv-edit-exp"
                        className="block text-[11px] font-bold uppercase text-slate-700"
                      >
                        Hạn sử dụng lô
                      </label>
                      <input
                        id="inv-edit-exp"
                        type="date"
                        value={editExpiryDate}
                        onChange={(e) => setEditExpiryDate(e.target.value)}
                        className="mt-1 h-9 w-full rounded border border-slate-300 bg-white px-2.5 text-xs font-semibold"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="inv-edit-min"
                    className="block text-xs font-bold uppercase text-slate-700"
                  >
                    Ngưỡng cảnh báo tối thiểu ({editUnit})
                  </label>
                  <input
                    id="inv-edit-min"
                    type="number"
                    min={0}
                    step="any"
                    value={editMin}
                    onChange={(event) => setEditMin(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="inv-edit-unit"
                    className="block text-xs font-bold uppercase text-slate-700"
                  >
                    Đơn vị tính
                  </label>
                  <input
                    id="inv-edit-unit"
                    value={editUnit}
                    onChange={(event) => setEditUnit(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                  {isHqAdmin && editUnit.trim() !== editing.unit && (
                    <label className="mt-2 flex items-center gap-2 text-xs font-semibold text-slate-700">
                      <input
                        type="checkbox"
                        checked={updateGlobalUnit}
                        onChange={(event) => setUpdateGlobalUnit(event.target.checked)}
                      />
                      Cập nhật đơn vị toàn hệ thống (ADMIN HQ)
                    </label>
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => {
                    setEditing(null);
                    setEditError(null);
                  }}
                  className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                >
                  {savingEdit ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                  {savingEdit ? "Đang lưu..." : "Lưu điều chỉnh"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
