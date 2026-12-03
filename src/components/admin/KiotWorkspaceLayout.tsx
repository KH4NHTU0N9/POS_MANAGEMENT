"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Download,
  FileSpreadsheet,
  Filter,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Upload,
  X,
} from "lucide-react";

export type KiotColumnDef<T = Record<string, unknown>> = {
  key: string;
  label: string;
  align?: "left" | "right" | "center";
  hideable?: boolean;
  defaultVisible?: boolean;
  widthClass?: string;
  render?: (row: T) => React.ReactNode;
};

const colListeners = new Set<() => void>();

function emitColChange(): void {
  for (const listener of colListeners) listener();
}

function subscribeCols(callback: () => void): () => void {
  colListeners.add(callback);
  if (typeof window === "undefined") {
    return () => colListeners.delete(callback);
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith("kiot_cols_")) callback();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    colListeners.delete(callback);
    window.removeEventListener("storage", onStorage);
  };
}

export function usePersistedColumns<T>(
  storageKey: string | undefined,
  columns: readonly KiotColumnDef<T>[],
) {
  const defaultKeys = useMemo(
    () =>
      columns
        .filter((c) => c.defaultVisible !== false)
        .map((c) => c.key),
    [columns],
  );
  const defaultSnapshot = useMemo(() => JSON.stringify(defaultKeys), [defaultKeys]);

  const rawSnapshot = useSyncExternalStore(
    subscribeCols,
    () => {
      if (!storageKey || typeof window === "undefined") return defaultSnapshot;
      try {
        return window.localStorage.getItem(`kiot_cols_${storageKey}`) ?? defaultSnapshot;
      } catch {
        return defaultSnapshot;
      }
    },
    () => defaultSnapshot,
  );

  const visibleKeys = useMemo(() => {
    try {
      const parsed = JSON.parse(rawSnapshot) as unknown;
      if (Array.isArray(parsed)) {
        const validSet = new Set(columns.map((c) => c.key));
        const next = new Set<string>(
          parsed.filter((k): k is string => typeof k === "string" && validSet.has(k)),
        );
        for (const col of columns) {
          if (col.hideable === false) next.add(col.key);
        }
        if (next.size > 0) return next;
      }
    } catch {
      // Ignore invalid JSON
    }
    return new Set(defaultKeys);
  }, [rawSnapshot, columns, defaultKeys]);

  const persist = useCallback(
    (next: Set<string>) => {
      if (!storageKey || typeof window === "undefined") return;
      try {
        window.localStorage.setItem(`kiot_cols_${storageKey}`, JSON.stringify([...next]));
      } catch {
        // Ignore storage errors
      }
      emitColChange();
    },
    [storageKey],
  );

  const toggleColumn = useCallback(
    (key: string) => {
      const col = columns.find((c) => c.key === key);
      if (col?.hideable === false) return;
      const next = new Set(visibleKeys);
      if (next.has(key)) {
        if (next.size <= 1) return;
        next.delete(key);
      } else {
        next.add(key);
      }
      persist(next);
    },
    [columns, visibleKeys, persist],
  );

  const resetColumns = useCallback(() => {
    persist(new Set(defaultKeys));
  }, [defaultKeys, persist]);

  const visibleColumns = useMemo(
    () => columns.filter((col) => visibleKeys.has(col.key)),
    [columns, visibleKeys],
  );

  return {
    visibleKeys,
    setVisibleKeys: persist,
    toggleColumn,
    resetColumns,
    visibleColumns,
  };
}

export type KiotWorkspacePagination = {
  page: number;
  totalPages: number;
  total: number;
  onPageChange: (page: number) => void;
};

export type KiotWorkspaceLayoutProps<T = Record<string, unknown>> = {
  kpiStrip?: React.ReactNode;
  summaryStrip?: React.ReactNode;
  alerts?: React.ReactNode;
  filters?: React.ReactNode;
  activeFilterCount?: number;
  onResetFilters?: () => void;
  showAllTimeButton?: boolean;
  onAllTimeFilter?: () => void;
  defaultSidebarOpen?: boolean;
  defaultDensity?: "compact" | "comfortable";
  storageKey?: string;

  searchValue?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
  advancedSearch?: React.ReactNode;
  toolbarLeft?: React.ReactNode;

  onRefresh?: () => void;
  refreshing?: boolean;
  onCreate?: () => void;
  createLabel?: string;
  onImportExcel?: () => void;
  importExcelLabel?: string;
  onExportExcel?: () => void;
  onExportCsv?: () => void;
  extraActions?: React.ReactNode;

  columns?: readonly KiotColumnDef<T>[];
  rows?: readonly T[];
  rowKey?: (row: T) => string;
  loading?: boolean;
  emptyMessage?: string;
  renderActions?: (row: T) => React.ReactNode;
  pagination?: KiotWorkspacePagination;
  expandedRowId?: string | null;
  renderExpandedRow?: (row: T) => React.ReactNode;
  onRowClick?: (row: T) => void;

  children?:
    | React.ReactNode
    | ((ctx: { visibleKeys: Set<string>; visibleColumns: KiotColumnDef<T>[] }) => React.ReactNode);

  detailItem?: T | null;
  onCloseDetail?: () => void;
  detailTitle?: string;
  detailSubtitle?: string;
  renderDetail?: (item: T) => React.ReactNode;
  detailActions?: (item: T) => React.ReactNode;
};

export function KiotWorkspaceLayout<T = Record<string, unknown>>({
  kpiStrip,
  summaryStrip,
  alerts,
  filters,
  activeFilterCount = 0,
  onResetFilters,
  showAllTimeButton = false,
  onAllTimeFilter,
  defaultSidebarOpen = true,
  defaultDensity = "compact",
  storageKey,

  searchValue,
  onSearchChange,
  searchPlaceholder = "Tìm kiếm...",
  advancedSearch,
  toolbarLeft,

  onRefresh,
  refreshing = false,
  onCreate,
  createLabel = "Thêm mới",
  onImportExcel,
  importExcelLabel = "Nhập Excel",
  onExportExcel,
  onExportCsv,
  extraActions,

  columns = [],
  rows = [],
  rowKey,
  loading = false,
  emptyMessage = "Chưa có dữ liệu phù hợp.",
  renderActions,
  pagination,
  expandedRowId,
  renderExpandedRow,
  onRowClick,

  children,

  detailItem,
  onCloseDetail,
  detailTitle = "Chi tiết",
  detailSubtitle,
  renderDetail,
  detailActions,
}: KiotWorkspaceLayoutProps<T>) {
  const [sidebarOpen, setSidebarOpen] = useState(defaultSidebarOpen);
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);
  const [columnPickerOpen, setColumnPickerOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [density, setDensity] = useState<"compact" | "comfortable">(defaultDensity);
  const pickerRef = useRef<HTMLDivElement>(null);

  const { visibleKeys, toggleColumn, resetColumns, visibleColumns } = usePersistedColumns(
    storageKey,
    columns,
  );

  useEffect(() => {
    if (!columnPickerOpen) return;
    function handleOutside(e: MouseEvent) {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setColumnPickerOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") setColumnPickerOpen(false);
    }
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, [columnPickerOpen]);

  useEffect(() => {
    if (!mobileFilterOpen && !detailItem) return;
    function handleKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      if (detailItem && onCloseDetail) {
        onCloseDetail();
      } else if (mobileFilterOpen) {
        setMobileFilterOpen(false);
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [mobileFilterOpen, detailItem, onCloseDetail]);

  const hasFilters = Boolean(filters);
  const showColumnPicker = columns.length > 0;
  const resolveKey = (row: T, idx: number): string => {
    if (rowKey) return rowKey(row);
    const rec = row as Record<string, unknown>;
    if (typeof rec?.id === "string") return rec.id;
    return String(idx);
  };

  const cellPadClass = density === "compact" ? "px-3 py-2 text-xs sm:text-[13px]" : "px-4 py-3 text-sm";
  const headPadClass = density === "compact" ? "px-3 py-2 text-[11px]" : "px-4 py-2.5 text-xs";

  return (
    <div className="space-y-3">
      {kpiStrip}
      {summaryStrip && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs shadow-2xs">
          {summaryStrip}
        </div>
      )}
      {alerts}

      <div className="flex flex-col lg:flex-row items-start gap-3.5">
        {/* Desktop Collapsible Filter Sidebar */}
        {hasFilters && sidebarOpen && (
          <aside
            aria-label="Bộ lọc dữ liệu"
            className="hidden lg:block w-56 xl:w-60 shrink-0 rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs space-y-3 sticky top-20"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
              <div className="flex items-center gap-2 text-sm font-black text-slate-900">
                <Filter size={15} className="text-[#0066cc]" />
                <span>Bộ lọc</span>
                {activeFilterCount > 0 && (
                  <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-black text-[#0066cc]">
                    {activeFilterCount}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1">
                {onResetFilters && activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={onResetFilters}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-bold text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                    title="Đặt lại bộ lọc"
                  >
                    <RotateCcw size={12} />
                    Xóa lọc
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSidebarOpen(false)}
                  aria-label="Thu gọn bộ lọc"
                  className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <ChevronLeft size={16} />
                </button>
              </div>
            </div>
            <div className="space-y-3">{filters}</div>
            {(showAllTimeButton || onAllTimeFilter) && (
              <button
                type="button"
                onClick={onAllTimeFilter ?? onResetFilters}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-blue-50 hover:text-[#0066cc] transition"
              >
                Lọc toàn thời gian
              </button>
            )}
          </aside>
        )}

        {/* Main Workspace Panel */}
        <div className="min-w-0 flex-1 w-full space-y-2.5">
          {/* Action Toolbar */}
          <div className="rounded-xl border border-slate-200 bg-white p-2.5 sm:p-3 shadow-2xs space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
              {hasFilters && !sidebarOpen && (
                <button
                  type="button"
                  onClick={() => setSidebarOpen(true)}
                  className="hidden lg:inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                >
                  <SlidersHorizontal size={14} />
                  Bộ lọc
                  {activeFilterCount > 0 && (
                    <span className="rounded-full bg-blue-100 px-1.5 py-0.5 text-[10px] font-black text-[#0066cc]">
                      {activeFilterCount}
                    </span>
                  )}
                </button>
              )}

              {hasFilters && (
                <button
                  type="button"
                  onClick={() => setMobileFilterOpen(true)}
                  className="lg:hidden inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                >
                  <SlidersHorizontal size={14} />
                  Lọc
                  {activeFilterCount > 0 && (
                    <span className="rounded-full bg-blue-100 px-1.5 py-0.5 text-[10px] font-black text-[#0066cc]">
                      {activeFilterCount}
                    </span>
                  )}
                </button>
              )}

              {onSearchChange && (
                <div className="relative flex-1 min-w-[180px] max-w-md">
                  <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={searchValue ?? ""}
                    onChange={(e) => onSearchChange(e.target.value)}
                    placeholder={searchPlaceholder}
                    className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-medium text-slate-900 focus:border-[#0066cc] focus:outline-none"
                  />
                </div>
              )}

              {advancedSearch && (
                <button
                  type="button"
                  onClick={() => setAdvancedOpen((prev) => !prev)}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-bold transition ${
                    advancedOpen
                      ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                      : "border-slate-200 bg-white text-slate-700 hover:border-blue-300"
                  }`}
                >
                  <SlidersHorizontal size={13} />
                  Tìm nâng cao
                </button>
              )}

              {toolbarLeft}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setDensity((prev) => (prev === "compact" ? "comfortable" : "compact"))}
                title={density === "compact" ? "Chế độ bảng rộng" : "Chế độ bảng gọn"}
                className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-bold text-slate-600 hover:border-blue-300 hover:text-[#0066cc]"
              >
                {density === "compact" ? "Gọn" : "Rộng"}
              </button>
              {onRefresh && (
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={refreshing}
                  aria-label="Làm mới dữ liệu"
                  title="Làm mới"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
                >
                  <RefreshCw size={16} className={refreshing ? "animate-spin" : ""} />
                </button>
              )}

              {showColumnPicker && (
                <div className="relative" ref={pickerRef}>
                  <button
                    type="button"
                    aria-expanded={columnPickerOpen}
                    aria-haspopup="true"
                    onClick={() => setColumnPickerOpen((prev) => !prev)}
                    className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                  >
                    <Columns3 size={14} />
                    Cột ({visibleColumns.length}/{columns.length})
                    <ChevronDown size={13} />
                  </button>
                  {columnPickerOpen && (
                    <div className="absolute right-0 top-full z-40 mt-1.5 w-60 rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
                      <div className="flex items-center justify-between px-2 py-1.5 border-b border-slate-100">
                        <span className="text-[11px] font-black uppercase tracking-wider text-slate-500">
                          Hiển thị cột
                        </span>
                        <button
                          type="button"
                          onClick={resetColumns}
                          className="text-[11px] font-bold text-[#0066cc] hover:underline"
                        >
                          Mặc định
                        </button>
                      </div>
                      <div className="max-h-60 overflow-y-auto py-1 space-y-0.5">
                        {columns.map((col) => {
                          const checked = visibleKeys.has(col.key);
                          const disabled = col.hideable === false;
                          return (
                            <label
                              key={col.key}
                              className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-semibold ${
                                disabled
                                  ? "text-slate-400 cursor-not-allowed"
                                  : "text-slate-700 hover:bg-slate-50 cursor-pointer"
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={disabled}
                                onChange={() => toggleColumn(col.key)}
                                className="h-3.5 w-3.5 rounded border-slate-300 text-[#0066cc]"
                              />
                              <span className="truncate">{col.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {onImportExcel && (
                <button
                  type="button"
                  onClick={onImportExcel}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                >
                  <Upload size={14} />
                  {importExcelLabel}
                </button>
              )}

              {onExportExcel && (
                <button
                  type="button"
                  onClick={onExportExcel}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                >
                  <FileSpreadsheet size={14} />
                  Xuất Excel
                </button>
              )}

              {onExportCsv && (
                <button
                  type="button"
                  onClick={onExportCsv}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                >
                  <Download size={14} />
                  Xuất CSV
                </button>
              )}

              {extraActions}

              {onCreate && (
                <button
                  type="button"
                  onClick={onCreate}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 text-xs font-black text-white hover:bg-[#0052a3] shadow-sm"
                >
                  <Plus size={15} />
                  {createLabel}
                </button>
              )}
            </div>
            </div>

            {advancedSearch && advancedOpen && (
              <div className="border-t border-slate-100 pt-2.5">{advancedSearch}</div>
            )}
          </div>

          {/* Content: either custom children / render-prop OR declarative table */}
          {children ? (
            typeof children === "function" ? (
              children({ visibleKeys, visibleColumns })
            ) : (
              children
            )
          ) : (
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
              {loading ? (
                <div className="flex h-56 items-center justify-center">
                  <Loader2 size={28} className="animate-spin text-[#0066cc]" />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50">
                        {visibleColumns.map((col) => (
                          <th
                            key={col.key}
                            className={`${headPadClass} font-black uppercase tracking-wider text-slate-600 ${
                              col.align === "right"
                                ? "text-right"
                                : col.align === "center"
                                  ? "text-center"
                                  : "text-left"
                            } ${col.widthClass ?? ""}`}
                          >
                            {col.label}
                          </th>
                        ))}
                        {renderActions && (
                          <th className={`${headPadClass} text-right font-black uppercase tracking-wider text-slate-600`}>
                            Thao tác
                          </th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {rows.map((row, idx) => {
                        const key = resolveKey(row, idx);
                        const isExpanded = expandedRowId === key;
                        const colSpan = visibleColumns.length + (renderActions ? 1 : 0);
                        return (
                          <React.Fragment key={key}>
                            <tr
                              onClick={onRowClick ? () => onRowClick(row) : undefined}
                              className={`transition-colors ${
                                onRowClick ? "cursor-pointer hover:bg-blue-50/40" : "hover:bg-slate-50/70"
                              } ${isExpanded ? "bg-blue-50/50" : ""}`}
                            >
                              {visibleColumns.map((col) => {
                                const rawVal = (row as Record<string, unknown>)[col.key];
                                return (
                                  <td
                                    key={col.key}
                                    className={`${cellPadClass} text-slate-800 ${
                                      col.align === "right"
                                        ? "text-right tabular-nums"
                                        : col.align === "center"
                                          ? "text-center"
                                          : "text-left"
                                    }`}
                                  >
                                    {col.render
                                      ? col.render(row)
                                      : rawVal === null || rawVal === undefined || rawVal === ""
                                        ? "—"
                                        : String(rawVal)}
                                  </td>
                                );
                              })}
                              {renderActions && (
                                <td
                                  className={`${cellPadClass} text-right`}
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {renderActions(row)}
                                </td>
                              )}
                            </tr>
                            {isExpanded && renderExpandedRow && (
                              <tr className="bg-slate-50/80">
                                <td colSpan={colSpan} className="px-4 py-4 border-t border-blue-100">
                                  {renderExpandedRow(row)}
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                      {rows.length === 0 && (
                        <tr>
                          <td
                            colSpan={Math.max(1, visibleColumns.length + (renderActions ? 1 : 0))}
                            className="px-4 py-12 text-center text-sm font-semibold text-slate-500"
                          >
                            {emptyMessage}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {pagination && pagination.totalPages > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-600">
                  <span>
                    Tổng {pagination.total.toLocaleString("vi-VN")} bản ghi · Trang {pagination.page}/
                    {pagination.totalPages}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={pagination.page <= 1}
                      onClick={() => pagination.onPageChange(pagination.page - 1)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                    >
                      <ChevronLeft size={14} /> Trước
                    </button>
                    <button
                      type="button"
                      disabled={pagination.page >= pagination.totalPages}
                      onClick={() => pagination.onPageChange(pagination.page + 1)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                    >
                      Sau <ChevronRight size={14} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Mobile Filter Drawer */}
      {hasFilters && mobileFilterOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="mobile-filter-title"
          className="fixed inset-0 z-[75] lg:hidden flex"
        >
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
            onClick={() => setMobileFilterOpen(false)}
          />
          <div className="relative z-10 flex h-full w-80 max-w-[85vw] flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5">
              <h2 id="mobile-filter-title" className="flex items-center gap-2 text-sm font-black text-slate-900">
                <Filter size={15} className="text-[#0066cc]" />
                Bộ lọc tìm kiếm
              </h2>
              <button
                type="button"
                onClick={() => setMobileFilterOpen(false)}
                aria-label="Đóng bộ lọc"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X size={18} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-4">{filters}</div>
            <div className="flex items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 p-3">
              {onResetFilters && (
                <button
                  type="button"
                  onClick={onResetFilters}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700"
                >
                  Đặt lại
                </button>
              )}
              <button
                type="button"
                onClick={() => setMobileFilterOpen(false)}
                className="ml-auto rounded-lg bg-[#0066cc] px-4 py-2 text-xs font-black text-white"
              >
                Áp dụng
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Slide-over Master-Detail Drawer */}
      {detailItem && renderDetail && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="kiot-detail-drawer-title"
          className="fixed inset-0 z-[75] flex justify-end"
        >
          <div
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-[1px]"
            onClick={() => onCloseDetail?.()}
          />
          <div className="relative z-10 flex h-full w-full max-w-xl flex-col bg-white shadow-2xl border-l border-slate-200">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div className="min-w-0">
                <h2 id="kiot-detail-drawer-title" className="text-lg font-black text-slate-900 truncate">
                  {detailTitle}
                </h2>
                {detailSubtitle && (
                  <p className="mt-0.5 text-xs font-medium text-slate-600 truncate">{detailSubtitle}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => onCloseDetail?.()}
                aria-label="Đóng chi tiết"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X size={18} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-4">{renderDetail(detailItem)}</div>
            {detailActions && (
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
                {detailActions(detailItem)}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
