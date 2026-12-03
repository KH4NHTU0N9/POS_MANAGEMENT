"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  HandCoins,
  Loader2,
  PlusCircle,
  RotateCcw,
  Wallet,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import {
  KiotWorkspaceLayout,
  type KiotColumnDef,
} from "@/components/admin/KiotWorkspaceLayout";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type CashType = "Thu" | "Chi";
type CashStatusLabel = "Hiệu lực" | "Đã hủy";

type CashEntry = {
  id: string;
  code: string;
  type: CashType;
  category: string;
  partner: string;
  amount: number;
  createdDate: string;
  note: string;
  status: CashStatusLabel;
  isReversed: boolean;
  isReversal: boolean;
  reversesEntryId: string | null;
  reversedById: string | null;
  reversedByCode: string | null;
  orderId: string | null;
  userId: string | null;
  createdAt?: string | null;
};

type CashSummary = {
  totalIncome: number;
  totalExpense: number;
  balance: number;
};

const CATEGORIES = [
  "Bán hàng",
  "Thu hồi công nợ",
  "Nhập hàng",
  "Lương",
  "Chi phí vận hành",
  "Khác",
] as const;

function normalizeType(raw?: string): CashType {
  if (raw === "EXPENSE" || raw === "Chi") return "Chi";
  return "Thu";
}

function normalizeStatus(raw?: string): CashStatusLabel {
  if (raw === "CANCELLED" || raw === "Đã hủy") return "Đã hủy";
  return "Hiệu lực";
}

function isOrderLinkedEntry(entry: CashEntry): boolean {
  return Boolean(entry.orderId) || entry.code.toUpperCase().startsWith("PT-");
}

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền truy cập sổ quỹ.";
  if (res.status === 409) return "Mã phiếu đã tồn tại hoặc phiếu đã được hoàn đảo trước đó.";
  return `${fallback} (HTTP ${res.status})`;
}

export default function CashflowPage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [entries, setEntries] = useState<CashEntry[]>([]);
  const [summary, setSummary] = useState<CashSummary>({ totalIncome: 0, totalExpense: 0, balance: 0 });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("Đang đồng bộ sổ quỹ...");

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"Tất cả" | CashType>("Tất cả");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [showAllTime, setShowAllTime] = useState(false);
  const [formOpen, setFormOpen] = useState(false);

  const [draft, setDraft] = useState({
    code: "",
    type: "Thu" as CashType,
    category: "Khác",
    partner: "",
    amount: "",
    createdDate: "",
    note: "",
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [detailEntry, setDetailEntry] = useState<CashEntry | null>(null);
  const [cancellingEntry, setCancellingEntry] = useState<CashEntry | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const fetchCashflow = useCallback(
    async (signal?: AbortSignal) => {
      const url = withBranchParam("/api/admin/cashflow");
      const res = await fetch(url, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải dữ liệu sổ quỹ"));
      }
      const data = (await res.json()) as {
        entries?: Array<Partial<CashEntry> & { type?: string; status?: string }>;
        summary?: Partial<CashSummary>;
      };

      const nextEntries: CashEntry[] = (Array.isArray(data.entries) ? data.entries : []).map((item) => ({
        id: String(item.id ?? ""),
        code: String(item.code ?? ""),
        type: normalizeType(item.type),
        category: String(item.category ?? "Khác"),
        partner: String(item.partner ?? ""),
        amount: toNumber(item.amount, 0),
        createdDate: String(item.createdDate ?? "").slice(0, 10),
        note: String(item.note ?? ""),
        status: normalizeStatus(item.status),
        isReversed: Boolean(item.isReversed),
        isReversal: Boolean(item.isReversal) || Boolean(item.reversesEntryId),
        reversesEntryId: item.reversesEntryId ?? null,
        reversedById: item.reversedById ?? null,
        reversedByCode: item.reversedByCode ?? null,
        orderId: item.orderId ?? null,
        userId: item.userId ?? null,
        createdAt: item.createdAt ?? null,
      }));

      // Net totals exclude reversed originals and their compensating reversal entries
      const effectiveEntries = nextEntries.filter(
        (e) => e.status === "Hiệu lực" && !e.isReversed && !e.isReversal,
      );
      const fallbackIncome = effectiveEntries
        .filter((e) => e.type === "Thu")
        .reduce((sum, e) => sum + e.amount, 0);
      const fallbackExpense = effectiveEntries
        .filter((e) => e.type === "Chi")
        .reduce((sum, e) => sum + e.amount, 0);

      const nextSummary: CashSummary = data.summary
        ? {
            totalIncome: toNumber(data.summary.totalIncome, fallbackIncome),
            totalExpense: toNumber(data.summary.totalExpense, fallbackExpense),
            balance: toNumber(data.summary.balance, fallbackIncome - fallbackExpense),
          }
        : {
            totalIncome: fallbackIncome,
            totalExpense: fallbackExpense,
            balance: fallbackIncome - fallbackExpense,
          };

      return { nextEntries, nextSummary };
    },
    [withBranchParam],
  );

  useEffect(() => {
    const todayKey = getVnDateKey();
    const controller = new AbortController();
    let alive = true;

    async function init() {
      try {
        const { nextEntries, nextSummary } = await fetchCashflow(controller.signal);
        if (!alive) return;
        setEntries(nextEntries);
        setSummary(nextSummary);
        setDraft((prev) => (prev.createdDate ? prev : { ...prev, createdDate: todayKey }));
        setError(null);
        setNotice("Sổ quỹ đã đồng bộ (kế toán bất biến append-only)");
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setDraft((prev) => (prev.createdDate ? prev : { ...prev, createdDate: todayKey }));
        setError(err instanceof Error ? err.message : "Không thể tải sổ quỹ.");
        setNotice("Lỗi tải sổ quỹ");
      } finally {
        if (alive) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }

    void init();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [effectiveBranchId, fetchCashflow]);

  useEffect(() => {
    if (!detailEntry && !cancellingEntry) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (cancellingEntry && !cancelling) {
        setCancellingEntry(null);
        setCancelError(null);
      } else if (detailEntry) {
        setDetailEntry(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [detailEntry, cancellingEntry, cancelling]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((item) => {
      const bySearch =
        !q ||
        `${item.code} ${item.partner} ${item.category} ${item.note} ${item.reversedByCode ?? ""}`
          .toLowerCase()
          .includes(q);
      const byType = typeFilter === "Tất cả" || item.type === typeFilter;
      const byCategory = categoryFilter === "ALL" || item.category === categoryFilter;
      const byStatus =
        statusFilter === "ALL" ||
        (statusFilter === "ACTIVE" && item.status === "Hiệu lực" && !item.isReversed && !item.isReversal) ||
        (statusFilter === "REVERSED" && (item.isReversed || item.isReversal || item.status === "Đã hủy"));
      const byDate =
        showAllTime ||
        ((!fromDate || item.createdDate >= fromDate) && (!toDate || item.createdDate <= toDate));
      return bySearch && byType && byCategory && byStatus && byDate;
    });
  }, [categoryFilter, entries, fromDate, search, showAllTime, statusFilter, toDate, typeFilter]);

  const activeFilterCount =
    (typeFilter !== "Tất cả" ? 1 : 0) +
    (categoryFilter !== "ALL" ? 1 : 0) +
    (statusFilter !== "ALL" ? 1 : 0) +
    (fromDate ? 1 : 0) +
    (toDate ? 1 : 0);

  const columns: KiotColumnDef<CashEntry>[] = useMemo(
    () => [
      {
        key: "code",
        label: "Mã phiếu",
        hideable: false,
        render: (item) => (
          <div className="font-mono text-xs font-bold text-slate-800">
            <div>{item.code}</div>
            {item.reversedByCode && (
              <div className="text-[10px] font-bold text-amber-700">&rarr; {item.reversedByCode}</div>
            )}
          </div>
        ),
      },
      {
        key: "createdDate",
        label: "Thời gian",
        render: (item) => <span className="text-slate-700">{item.createdDate || "—"}</span>,
      },
      {
        key: "type",
        label: "Loại",
        render: (item) => (
          <span
            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold ${
              item.type === "Thu" ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"
            }`}
          >
            {item.type === "Thu" ? <HandCoins size={11} /> : <Banknote size={11} />}
            {item.type}
          </span>
        ),
      },
      {
        key: "category",
        label: "Khoản mục",
        render: (item) => <span className="font-semibold text-slate-800">{item.category}</span>,
      },
      {
        key: "partner",
        label: "Người nộp / nhận",
        render: (item) => <span className="font-semibold text-slate-800">{item.partner}</span>,
      },
      {
        key: "amount",
        label: "Số tiền",
        align: "right",
        render: (item) => (
          <span
            className={`font-black tabular-nums ${
              item.type === "Thu" ? "text-emerald-700" : "text-rose-700"
            }`}
          >
            {item.type === "Thu" ? "+" : "-"}
            {formatVnd(item.amount)}
          </span>
        ),
      },
      {
        key: "status",
        label: "Trạng thái",
        render: (item) =>
          item.isReversal ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-indigo-100 px-2 py-0.5 text-[11px] font-bold text-indigo-800">
              <RotateCcw size={10} />
              Phiếu đảo {item.code.startsWith("REV-") ? item.code : `REV-${item.code}`}
            </span>
          ) : item.isReversed ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">
              Đã hoàn đảo
            </span>
          ) : item.status === "Đã hủy" ? (
            <span className="rounded-md bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-800">
              Đã hủy
            </span>
          ) : (
            <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
              Hiệu lực
            </span>
          ),
      },
    ],
    [],
  );

  const reversalAuditCount = useMemo(
    () => entries.filter((e) => e.isReversed || e.isReversal).length,
    [entries],
  );

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const { nextEntries, nextSummary } = await fetchCashflow();
      setEntries(nextEntries);
      setSummary(nextSummary);
      setError(null);
      setNotice("Đã đồng bộ dữ liệu sổ quỹ mới nhất");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tải lại sổ quỹ.");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleAddEntry(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    const code = draft.code.trim();
    const partner = draft.partner.trim();
    const amount = Number(draft.amount);
    const createdDate = draft.createdDate.trim() || getVnDateKey();

    if (!code) {
      setFormError("Vui lòng nhập mã phiếu.");
      return;
    }
    if (!partner) {
      setFormError("Vui lòng nhập đối tượng nộp/nhận.");
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      setFormError("Số tiền phải là số dương lớn hơn 0.");
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      const url = withBranchParam("/api/admin/cashflow");
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code,
          type: draft.type,
          category: draft.category,
          partner,
          amount,
          createdDate,
          note: draft.note.trim(),
        }),
      });
      if (!res.ok) {
        setFormError(await extractError(res, "Không thể ghi nhận phiếu"));
        return;
      }

      const { nextEntries, nextSummary } = await fetchCashflow();
      setEntries(nextEntries);
      setSummary(nextSummary);
      setDraft({
        code: "",
        type: draft.type,
        category: "Khác",
        partner: "",
        amount: "",
        createdDate: getVnDateKey(),
        note: "",
      });
      setNotice(`Đã ghi nhận phiếu ${code}`);
      setFormOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmCancelEntry() {
    if (!cancellingEntry || cancelling) return;
    setCancelling(true);
    setCancelError(null);
    try {
      const url = withBranchParam("/api/admin/cashflow");
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: cancellingEntry.id, action: "cancel" }),
      });
      if (!res.ok) {
        setCancelError(await extractError(res, "Không thể tạo phiếu đảo"));
        return;
      }
      const payload = (await res.json().catch(() => ({}))) as {
        reversal?: { code?: string };
      };
      const origCode = cancellingEntry.code;
      const revCode = payload.reversal?.code ?? `REV-${origCode}`;
      const { nextEntries, nextSummary } = await fetchCashflow();
      setEntries(nextEntries);
      setSummary(nextSummary);
      setCancellingEntry(null);
      setNotice(`Đã hoàn đảo phiếu ${origCode} bằng phiếu đảo ${revCode}`);
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setCancelling(false);
    }
  }

  function exportCSV() {
    const headers = [
      "Mã phiếu",
      "Ngày",
      "Loại",
      "Khoản mục",
      "Đối tượng",
      "Số tiền (VND)",
      "Trạng thái",
      "Mã phiếu đảo",
      "Ghi chú",
    ];
    const rows = filtered.map((item) => [
      item.code,
      item.createdDate,
      item.type,
      item.category,
      item.partner,
      item.amount,
      item.isReversal ? "Phiếu đảo" : item.isReversed ? "Đã hoàn đảo" : item.status,
      item.reversedByCode ?? "",
      item.note,
    ]);
    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `so-quy-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${filtered.length} phiếu sổ quỹ ra CSV`);
  }

  return (
    <AppShell
      title="Sổ quỹ"
      subtitle="Theo dõi thu chi theo ca và đối soát dòng tiền ròng với sổ cái bất biến (append-only reversal)."
    >
      <KiotWorkspaceLayout<CashEntry>
        storageKey="admin_cashflow"
        defaultDensity="compact"
        summaryStrip={
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
              <span>
                <span className="text-slate-500">Tổng thu (ròng):</span>{" "}
                <strong className="text-emerald-700">{formatVnd(summary.totalIncome)}</strong>
              </span>
              <span>
                <span className="text-slate-500">Tổng chi (ròng):</span>{" "}
                <strong className="text-rose-700">{formatVnd(summary.totalExpense)}</strong>
              </span>
              <span>
                <span className="text-slate-500">Tồn quỹ thực tế:</span>{" "}
                <strong className="text-[#0066cc]">{formatVnd(summary.balance)}</strong>
              </span>
              <span className="text-slate-500">
                Đối soát đảo: <strong>{reversalAuditCount}</strong> phiếu
              </span>
            </div>
            <span className="text-[11px] font-semibold text-[#0066cc]">{notice}</span>
          </div>
        }
        alerts={
          error ? (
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
          ) : null
        }
        filters={
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Loại chứng từ</label>
              <select
                value={typeFilter}
                aria-label="Lọc theo loại phiếu"
                onChange={(event) => setTypeFilter(event.target.value as typeof typeFilter)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800"
              >
                <option value="Tất cả">Tất cả Thu &amp; Chi</option>
                <option value="Thu">Phiếu thu</option>
                <option value="Chi">Phiếu chi</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Loại thu / chi</label>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800"
              >
                <option value="ALL">Tất cả khoản mục</option>
                {CATEGORIES.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Trạng thái</label>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800"
              >
                <option value="ALL">Tất cả trạng thái</option>
                <option value="ACTIVE">Hiệu lực</option>
                <option value="REVERSED">Đã hoàn đảo / Hủy</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Khoảng ngày</label>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => {
                    setShowAllTime(false);
                    setFromDate(e.target.value);
                  }}
                  className="h-8 w-full rounded-lg border border-slate-200 px-1.5 text-[11px]"
                />
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => {
                    setShowAllTime(false);
                    setToDate(e.target.value);
                  }}
                  className="h-8 w-full rounded-lg border border-slate-200 px-1.5 text-[11px]"
                />
              </div>
            </div>
          </div>
        }
        showAllTimeButton
        onAllTimeFilter={() => {
          setShowAllTime((p) => !p);
          setFromDate("");
          setToDate("");
        }}
        activeFilterCount={activeFilterCount}
        onResetFilters={() => {
          setTypeFilter("Tất cả");
          setCategoryFilter("ALL");
          setStatusFilter("ALL");
          setFromDate("");
          setToDate("");
          setShowAllTime(false);
          setSearch("");
        }}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Tìm mã phiếu, đối tượng nộp/nhận, ghi chú..."
        advancedSearch={
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="font-semibold text-slate-500">
              {showAllTime ? "Đang hiển thị toàn thời gian" : "Lọc nhanh theo khoản mục hoặc mã phiếu đảo (REV-)."}
            </span>
          </div>
        }
        onRefresh={() => void handleRefresh()}
        refreshing={refreshing}
        onExportCsv={exportCSV}
        extraActions={
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setDraft((prev) => ({
                  ...prev,
                  code: `PT-${String(Date.now()).slice(-5)}`,
                  type: "Thu",
                  category: "Bán hàng",
                  createdDate: getVnDateKey(),
                }));
                setFormError(null);
                setFormOpen(true);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-bold text-white hover:bg-emerald-700"
            >
              <PlusCircle size={14} /> Lập phiếu thu
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft((prev) => ({
                  ...prev,
                  code: `PC-${String(Date.now()).slice(-5)}`,
                  type: "Chi",
                  category: "Chi phí vận hành",
                  createdDate: getVnDateKey(),
                }));
                setFormError(null);
                setFormOpen(true);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0066cc] px-3 text-xs font-bold text-white hover:bg-[#0052a3]"
            >
              <PlusCircle size={14} /> Lập phiếu chi
            </button>
          </div>
        }
        columns={columns}
        rows={filtered}
        rowKey={(item) => item.id}
        loading={loading}
        emptyMessage="Chưa có phiếu thu/chi phù hợp bộ lọc."
        onRowClick={(item) => setDetailEntry(item)}
        renderActions={(item) => {
          const isCancelledOrReversed = item.status === "Đã hủy" || item.isReversed;
          const cannotReverse = isCancelledOrReversed || item.isReversal;
          return (
            <div
              className="flex items-center justify-end gap-1"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => setDetailEntry(item)}
                className="inline-flex h-7 items-center gap-1 rounded border border-slate-200 bg-white px-2 text-[11px] font-bold text-slate-700 hover:text-[#0066cc]"
              >
                <Wallet size={12} /> Chi tiết
              </button>
              <button
                type="button"
                disabled={cannotReverse}
                onClick={() => {
                  setCancelError(null);
                  setCancellingEntry(item);
                }}
                title={
                  item.isReversal
                    ? "Phiếu đảo bút toán không thể hủy trực tiếp"
                    : isCancelledOrReversed
                      ? "Phiếu này đã được hoàn đảo"
                      : "Tạo phiếu đảo (append-only) để hủy hiệu lực phiếu này"
                }
                className="inline-flex h-7 items-center gap-1 rounded bg-rose-100 px-2 text-[11px] font-bold text-rose-800 hover:bg-rose-200 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <RotateCcw size={11} /> Hoàn đảo
              </button>
            </div>
          );
        }}
        detailItem={detailEntry}
        onCloseDetail={() => setDetailEntry(null)}
        detailTitle={detailEntry ? `Phiếu ${detailEntry.code}` : ""}
        detailSubtitle={
          detailEntry
            ? `${detailEntry.type} · ${detailEntry.category} · ${detailEntry.createdDate || "—"}`
            : ""
        }
        renderDetail={(entry) => (
          <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
            <div>
              <dt className="font-bold uppercase text-slate-500">Loại phiếu</dt>
              <dd className="mt-1 font-bold text-slate-900">{entry.type}</dd>
            </div>
            <div>
              <dt className="font-bold uppercase text-slate-500">Trạng thái sổ cái</dt>
              <dd className="mt-1 font-bold text-slate-900">
                {entry.isReversal
                  ? "Phiếu đảo (Reversal)"
                  : entry.isReversed
                    ? `Đã hoàn đảo (${entry.reversedByCode ?? "REV"})`
                    : entry.status}
              </dd>
            </div>
            <div>
              <dt className="font-bold uppercase text-slate-500">Ngày ghi nhận</dt>
              <dd className="mt-1 font-semibold text-slate-800">{entry.createdDate || "—"}</dd>
            </div>
            <div>
              <dt className="font-bold uppercase text-slate-500">Số tiền</dt>
              <dd className="mt-1 text-base font-black text-[#0066cc]">{formatVnd(entry.amount)}</dd>
            </div>
            <div>
              <dt className="font-bold uppercase text-slate-500">Khoản mục</dt>
              <dd className="mt-1 font-semibold text-slate-800">{entry.category}</dd>
            </div>
            <div>
              <dt className="font-bold uppercase text-slate-500">Đối tượng</dt>
              <dd className="mt-1 font-semibold text-slate-800">{entry.partner}</dd>
            </div>
            <div>
              <dt className="font-bold uppercase text-slate-500">Người tạo</dt>
              <dd className="mt-1 font-mono text-[11px] font-semibold text-slate-700">
                {entry.userId || "Hệ thống"}
              </dd>
            </div>
            <div>
              <dt className="font-bold uppercase text-slate-500">Đơn hàng liên kết</dt>
              <dd className="mt-1 font-mono text-[11px] font-semibold text-slate-700">
                {entry.orderId || "Không có"}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="font-bold uppercase text-slate-500">Ghi chú</dt>
              <dd className="mt-1 rounded-lg border border-slate-200 bg-slate-50 p-3 font-medium text-slate-800">
                {entry.note || "Không có ghi chú."}
              </dd>
            </div>
          </dl>
        )}
        detailActions={(entry) =>
          !entry.isReversal && !entry.isReversed && entry.status !== "Đã hủy" ? (
            <button
              type="button"
              onClick={() => {
                setDetailEntry(null);
                setCancelError(null);
                setCancellingEntry(entry);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 text-xs font-bold text-white hover:bg-rose-700"
            >
              <RotateCcw size={13} /> Tạo phiếu đảo
            </button>
          ) : null
        }
      />

      {formOpen && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !submitting) setFormOpen(false);
          }}
        >
          <form
            onSubmit={(event) => void handleAddEntry(event)}
            noValidate
            className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl text-xs space-y-3"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-black text-slate-900">
                {draft.type === "Thu" ? "Lập phiếu thu" : "Lập phiếu chi"}
              </h3>
              <button type="button" onClick={() => setFormOpen(false)}>
                <X size={16} />
              </button>
            </div>

            {formError && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-semibold text-rose-800"
              >
                <AlertCircle size={15} className="shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <div>
              <label htmlFor="cash-code" className="block font-bold uppercase text-slate-700">
                Mã phiếu <span className="text-rose-600">*</span>
              </label>
              <input
                id="cash-code"
                required
                value={draft.code}
                onChange={(event) => setDraft((prev) => ({ ...prev, code: event.target.value }))}
                placeholder="VD: PT00045"
                className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="cash-type" className="block font-bold uppercase text-slate-700">
                  Loại
                </label>
                <select
                  id="cash-type"
                  value={draft.type}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, type: event.target.value as CashType }))
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                >
                  <AlertCircle size={15} className="shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div>
                <label htmlFor="cash-code" className="block text-xs font-bold uppercase text-slate-700">
                  Mã phiếu <span className="text-rose-600">*</span>
                </label>
                <input
                  id="cash-code"
                  required
                  value={draft.code}
                  onChange={(event) => setDraft((prev) => ({ ...prev, code: event.target.value }))}
                  placeholder="VD: PT00045"
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="cash-type" className="block text-xs font-bold uppercase text-slate-700">
                    Loại
                  </label>
                  <select
                    id="cash-type"
                    value={draft.type}
                    onChange={(event) => setDraft((prev) => ({ ...prev, type: event.target.value as CashType }))}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  >
                    <option value="Thu">Thu</option>
                    <option value="Chi">Chi</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="cash-date" className="block text-xs font-bold uppercase text-slate-700">
                    Ngày
                  </label>
                  <input
                    id="cash-date"
                    type="date"
                    value={draft.createdDate}
                    onChange={(event) => setDraft((prev) => ({ ...prev, createdDate: event.target.value }))}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="cash-category" className="block text-xs font-bold uppercase text-slate-700">
                  Khoản mục
                </label>
                <select
                  id="cash-category"
                  value={draft.category}
                  onChange={(event) => setDraft((prev) => ({ ...prev, category: event.target.value }))}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                >
                  {CATEGORIES.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="cash-partner" className="block text-xs font-bold uppercase text-slate-700">
                  Đối tượng <span className="text-rose-600">*</span>
                </label>
                <input
                  id="cash-partner"
                  required
                  value={draft.partner}
                  onChange={(event) => setDraft((prev) => ({ ...prev, partner: event.target.value }))}
                  placeholder="VD: Ca sáng / Nhà cung cấp"
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                />
              </div>

              <div>
                <label htmlFor="cash-amount" className="block text-xs font-bold uppercase text-slate-700">
                  Số tiền (VND) <span className="text-rose-600">*</span>
                </label>
                <input
                  id="cash-amount"
                  type="number"
                  min={1}
                  step={1000}
                  required
                  value={draft.amount}
                  onChange={(event) => setDraft((prev) => ({ ...prev, amount: event.target.value }))}
                  placeholder="500000"
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                />
              </div>

              <div>
                <label htmlFor="cash-note" className="block text-xs font-bold uppercase text-slate-700">
                  Ghi chú
                </label>
                <textarea
                  id="cash-note"
                  value={draft.note}
                  onChange={(event) => setDraft((prev) => ({ ...prev, note: event.target.value }))}
                  placeholder="Diễn giải chi tiết..."
                  className="mt-1 h-20 w-full resize-none rounded-lg border border-slate-300 p-3 text-sm font-medium text-slate-800 outline-none focus:border-[#0066cc]"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#0066cc] text-sm font-black text-white hover:bg-[#0052a3] disabled:opacity-50"
              >
                {submitting ? <Loader2 size={16} className="animate-spin" /> : <PlusCircle size={16} />}
                {submitting ? "Đang lưu..." : "Ghi nhận phiếu"}
              </button>
            </div>
          </form>

          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-200 p-4">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
                <div className="relative flex-1">
                  <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                  <input
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Tìm mã phiếu, đối tượng, ghi chú..."
                    aria-label="Tìm kiếm phiếu thu chi"
                    className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
                  />
                </div>
                <select
                  value={typeFilter}
                  aria-label="Lọc theo loại phiếu"
                  onChange={(event) => setTypeFilter(event.target.value as typeof typeFilter)}
                  className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-slate-800 outline-none focus:border-[#0066cc]"
                >
                  <option value="Tất cả">Tất cả</option>
                  <option value="Thu">Thu</option>
                  <option value="Chi">Chi</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Mã phiếu</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Ngày</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Loại</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Khoản mục</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Đối tượng</th>
                    <th className="whitespace-nowrap px-4 py-3 text-right font-black">Số tiền</th>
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
                          Đang tải sổ quỹ...
                        </span>
                      </td>
                    </tr>
                  ) : filtered.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-12 text-center text-sm font-semibold text-slate-600">
                        Chưa có phiếu thu/chi phù hợp bộ lọc.
                      </td>
                    </tr>
                  ) : (
                    filtered.map((item) => {
                      const isCancelledOrReversed = item.status === "Đã hủy" || item.isReversed;
                      const cannotReverse = isCancelledOrReversed || item.isReversal;

                      return (
                        <tr
                          key={item.id}
                          className={
                            item.isReversal
                              ? "bg-indigo-50/40"
                              : isCancelledOrReversed
                                ? "bg-slate-50/70 opacity-75"
                                : "hover:bg-blue-50/40"
                          }
                        >
                          <td className="whitespace-nowrap px-4 py-3.5 font-mono text-xs font-bold text-slate-800">
                            <div>{item.code}</div>
                            {item.reversedByCode && (
                              <div className="text-[10px] font-bold text-amber-700">
                                → {item.reversedByCode}
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-slate-700">{item.createdDate || "—"}</td>
                          <td className="whitespace-nowrap px-4 py-3.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-bold ${
                                item.type === "Thu"
                                  ? "bg-emerald-100 text-emerald-800"
                                  : "bg-rose-100 text-rose-800"
                              }`}
                            >
                              {item.type === "Thu" ? <HandCoins size={12} /> : <Banknote size={12} />}
                              {item.type}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 font-semibold text-slate-800">
                            {item.category}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 font-semibold text-slate-800">
                            {item.partner}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-right font-black tabular-nums text-[#0066cc]">
                            {formatVnd(item.amount)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5">
                            {item.isReversal ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-indigo-100 px-2.5 py-1 text-xs font-bold text-indigo-800">
                                <RotateCcw size={11} />
                                Phiếu đảo {item.code.startsWith("REV-") ? item.code : `REV-${item.code}`}
                              </span>
                            ) : item.isReversed ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-900">
                                Đã hoàn đảo
                              </span>
                            ) : item.status === "Đã hủy" ? (
                              <span className="rounded-md bg-rose-100 px-2.5 py-1 text-xs font-bold text-rose-800">
                                Đã hủy
                              </span>
                            ) : (
                              <span className="rounded-md bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-800">
                                Hiệu lực
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5">
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setDetailEntry(item)}
                                className="inline-flex h-8 items-center gap-1 rounded-md bg-slate-100 px-2.5 text-xs font-bold text-slate-700 hover:bg-slate-200"
                              >
                                <Wallet size={12} />
                                Chi tiết
                              </button>
                              <button
                                type="button"
                                disabled={cannotReverse}
                                onClick={() => {
                                  setCancelError(null);
                                  setCancellingEntry(item);
                                }}
                                title={
                                  item.isReversal
                                    ? "Phiếu đảo bút toán không thể hủy trực tiếp"
                                    : isCancelledOrReversed
                                      ? "Phiếu này đã được hoàn đảo"
                                      : "Tạo phiếu đảo (append-only) để hủy hiệu lực phiếu này"
                                }
                                className="inline-flex h-8 items-center gap-1 rounded-md bg-rose-100 px-2.5 text-xs font-bold text-rose-800 hover:bg-rose-200 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                <RotateCcw size={12} />
                                Hoàn đảo
                              </button>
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
      </div>

      {detailEntry && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cash-detail-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) setDetailEntry(null);
          }}
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <div className="text-xs font-black uppercase tracking-wider text-[#0066cc]">Chi tiết phiếu sổ quỹ</div>
                <h2 id="cash-detail-title" className="text-xl font-black text-slate-900">
                  {detailEntry.code}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setDetailEntry(null)}
                aria-label="Đóng chi tiết phiếu"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>
            <dl className="grid grid-cols-1 gap-3 p-6 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs font-bold uppercase text-slate-600">Loại phiếu</dt>
                <dd className="mt-1 font-bold text-slate-900">{detailEntry.type}</dd>
              </div>
              <div>
                <dt className="text-xs font-bold uppercase text-slate-600">Trạng thái sổ cái</dt>
                <dd className="mt-1 font-bold text-slate-900">
                  {detailEntry.isReversal
                    ? "Phiếu đảo (Reversal)"
                    : detailEntry.isReversed
                      ? `Đã hoàn đảo (${detailEntry.reversedByCode ?? "REV"})`
                      : detailEntry.status}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-bold uppercase text-slate-600">Ngày ghi nhận</dt>
                <dd className="mt-1 font-semibold text-slate-800">{detailEntry.createdDate || "—"}</dd>
              </div>
              <div>
                <dt className="text-xs font-bold uppercase text-slate-600">Số tiền</dt>
                <dd className="mt-1 text-lg font-black text-[#0066cc]">{formatVnd(detailEntry.amount)}</dd>
              </div>
              <div>
                <dt className="text-xs font-bold uppercase text-slate-600">Khoản mục</dt>
                <dd className="mt-1 font-semibold text-slate-800">{detailEntry.category}</dd>
              </div>
              <div>
                <dt className="text-xs font-bold uppercase text-slate-600">Đối tượng</dt>
                <dd className="mt-1 font-semibold text-slate-800">{detailEntry.partner}</dd>
              </div>
              <div>
                <dt className="text-xs font-bold uppercase text-slate-600">Người tạo (ID)</dt>
                <dd className="mt-1 font-mono text-xs font-semibold text-slate-700">
                  {detailEntry.userId || "Hệ thống"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-bold uppercase text-slate-600">Đơn hàng liên kết</dt>
                <dd className="mt-1 font-mono text-xs font-semibold text-slate-700">
                  {detailEntry.orderId || "Không có"}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs font-bold uppercase text-slate-600">Ghi chú</dt>
                <dd className="mt-1 rounded-lg border border-slate-200 bg-slate-50 p-3 font-medium text-slate-800">
                  {detailEntry.note || "Không có ghi chú."}
                </dd>
              </div>
            </dl>
            <div className="flex justify-end border-t border-slate-200 bg-slate-50 px-6 py-3.5">
              <button
                type="button"
                onClick={() => setDetailEntry(null)}
                className="h-10 rounded-lg bg-[#0066cc] px-5 text-sm font-bold text-white hover:bg-[#0052a3]"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}

      {cancellingEntry && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cash-cancel-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !cancelling) {
              setCancellingEntry(null);
              setCancelError(null);
            }
          }}
        >
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 id="cash-cancel-title" className="text-lg font-black text-slate-900">
                Xác nhận hoàn đảo phiếu sổ quỹ
              </h2>
              <button
                type="button"
                disabled={cancelling}
                onClick={() => {
                  setCancellingEntry(null);
                  setCancelError(null);
                }}
                aria-label="Đóng hộp thoại xác nhận"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>
            <div className="space-y-3 p-5 text-sm text-slate-700">
              <p>
                Bạn có chắc chắn muốn hoàn đảo phiếu{" "}
                <strong className="font-black text-slate-900">{cancellingEntry.code}</strong> (
                {cancellingEntry.type} —{" "}
                <strong className="font-black text-slate-900">{formatVnd(cancellingEntry.amount)}</strong>)?
              </p>
              <p className="text-xs font-medium text-slate-600">
                Sổ quỹ áp dụng nguyên tắc bất biến (append-only): hệ thống sẽ giữ nguyên chứng từ gốc và tạo
                một <strong>phiếu đảo bù trừ (REV-{cancellingEntry.code})</strong> đối ứng.
              </p>

              {isOrderLinkedEntry(cancellingEntry) && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600" />
                  <span>
                    <strong>Cảnh báo chứng từ bán hàng:</strong> Phiếu <code>{cancellingEntry.code}</code>{" "}
                    liên kết với hóa đơn bán hàng. Hoàn đảo tại Sổ quỹ <strong>không tự động hủy hóa đơn</strong>{" "}
                    hoặc hoàn kho — nếu cần hoàn tiền đơn hàng, hãy thực hiện tại trang{" "}
                    <strong>Hóa đơn</strong>.
                  </span>
                </div>
              )}

              {cancelError && (
                <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
                  {cancelError}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                disabled={cancelling}
                onClick={() => {
                  setCancellingEntry(null);
                  setCancelError(null);
                }}
                className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
              >
                Đóng
              </button>
              <button
                type="button"
                disabled={cancelling}
                onClick={() => void confirmCancelEntry()}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-rose-600 px-4 text-sm font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {cancelling && <Loader2 size={16} className="animate-spin" />}
                {cancelling ? "Đang tạo phiếu đảo..." : "Xác nhận hoàn đảo"}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
