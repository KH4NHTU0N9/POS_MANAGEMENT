"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  AlertCircle,
  AlertTriangle,
  Armchair,
  Calendar,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  List,
  Loader2,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  UserX,
  Users,
  UtensilsCrossed,
  Wallet,
  X,
  XCircle,
} from "lucide-react";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type ReservationStatusValue = "PENDING" | "CONFIRMED" | "SEATED" | "CANCELLED" | "NO_SHOW";
type DepositMethodValue = "CASH" | "TRANSFER" | "VIETQR" | "CARD" | "MOMO" | "VNPAY";

type PreOrderItemDto = {
  variantId: string;
  qty: number;
  note: string | null;
};

type ReservationTableDto = {
  id: string;
  name: string;
  group: string;
  capacity: number;
  status: "AVAILABLE" | "OCCUPIED";
};

type ReservationDto = {
  id: string;
  branchId: string;
  code: string;
  customerId: string | null;
  customerName: string;
  customerPhone: string;
  guestCount: number;
  reservedAt: string;
  endsAt: string;
  durationMinutes: number;
  tableId: string | null;
  status: ReservationStatusValue;
  depositAmount: number;
  depositMethod: string | null;
  preOrderItems: PreOrderItemDto[];
  note: string | null;
  orderId: string | null;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  isOverdue: boolean;
  isAlerting: boolean;
  table: ReservationTableDto | null;
  customer: {
    id: string;
    code: string;
    name: string;
    phone: string;
    group: string;
    points: number;
  } | null;
  order: {
    id: string;
    status: string;
    paymentStatus: string;
    totalAmount: number;
    tableId: string | null;
    createdAt: string;
  } | null;
  createdBy: { id: string; name: string } | null;
};

type ReservationSummaryDto = {
  total: number;
  upcomingCount: number;
  overdueCount: number;
  seatedCount: number;
  totalDeposit: number;
};

type BranchTableItem = {
  id: string;
  name: string;
  group: string;
  capacity: number;
  status: "AVAILABLE" | "OCCUPIED";
};

type ProductVariantOption = {
  variantId: string;
  productId: string;
  productName: string;
  variantName: string | null;
  sku: string;
  price: number;
  unit: string;
  allowDecimalQty: boolean;
  isOpenPrice: boolean;
  categoryName: string;
};

type DraftPreOrderLine = {
  key: string;
  variantId: string;
  qty: string;
  note: string;
};

const TIMELINE_START_HOUR = 9;
const TIMELINE_END_HOUR = 23; // 14 columns: 09:00..22:00 (spanning to 23:00)
const TIMELINE_HOURS = Array.from(
  { length: TIMELINE_END_HOUR - TIMELINE_START_HOUR },
  (_, idx) => TIMELINE_START_HOUR + idx,
);
const TIMELINE_TOTAL_MINUTES = (TIMELINE_END_HOUR - TIMELINE_START_HOUR) * 60;

const STATUS_META: Record<
  ReservationStatusValue,
  { label: string; badgeClass: string; blockClass: string }
> = {
  PENDING: {
    label: "Chờ xác nhận",
    badgeClass: "bg-amber-100 text-amber-900 border border-amber-200",
    blockClass: "bg-amber-500 text-white border-amber-600 hover:bg-amber-600",
  },
  CONFIRMED: {
    label: "Đã xác nhận",
    badgeClass: "bg-blue-100 text-[#0066cc] border border-blue-200",
    blockClass: "bg-[#0066cc] text-white border-blue-800 hover:bg-[#0052a3]",
  },
  SEATED: {
    label: "Đã nhận bàn",
    badgeClass: "bg-emerald-100 text-emerald-800 border border-emerald-200",
    blockClass: "bg-emerald-600 text-white border-emerald-700 hover:bg-emerald-700",
  },
  CANCELLED: {
    label: "Đã hủy",
    badgeClass: "bg-slate-200 text-slate-700 border border-slate-300",
    blockClass: "bg-slate-400 text-white border-slate-500 line-through opacity-80",
  },
  NO_SHOW: {
    label: "Không đến",
    badgeClass: "bg-rose-100 text-rose-800 border border-rose-200",
    blockClass: "bg-rose-500 text-white border-rose-600 hover:bg-rose-600",
  },
};

const DEPOSIT_METHOD_OPTIONS: ReadonlyArray<{ value: DepositMethodValue; label: string }> = [
  { value: "CASH", label: "Tiền mặt" },
  { value: "TRANSFER", label: "Chuyển khoản" },
  { value: "VIETQR", label: "VietQR" },
  { value: "CARD", label: "Thẻ ngân hàng" },
  { value: "MOMO", label: "MoMo" },
  { value: "VNPAY", label: "VNPay" },
];

const DEPOSIT_METHOD_LABELS: Record<string, string> = {
  CASH: "Tiền mặt",
  TRANSFER: "Chuyển khoản",
  VIETQR: "VietQR",
  CARD: "Thẻ",
  MOMO: "MoMo",
  VNPAY: "VNPay",
  APPLE_PAY: "Apple Pay",
  DEBT: "Ghi nợ",
  OTHER: "Khác",
};

const DURATION_PRESETS = [60, 90, 120, 180];

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON error body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền thao tác lịch đặt bàn.";
  return `${fallback} (HTTP ${res.status})`;
}

function getVnDateOffsetKey(daysOffset: number): string {
  const baseKey = getVnDateKey();
  const baseDate = new Date(`${baseKey}T12:00:00.000+07:00`);
  const target = new Date(baseDate.getTime() + daysOffset * 24 * 60 * 60 * 1000);
  return getVnDateKey(target);
}

function formatVnParts(iso: string): {
  year: string;
  month: string;
  day: string;
  hour: number;
  minute: number;
} {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return { year: "2026", month: "01", day: "01", hour: 12, minute: 0 };
  }
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const rawHour = Number.parseInt(map.hour ?? "0", 10);
  return {
    year: map.year ?? "2026",
    month: map.month ?? "01",
    day: map.day ?? "01",
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number.parseInt(map.minute ?? "0", 10),
  };
}

function formatIsoToVnDateTimeLocal(iso: string): string {
  const p = formatVnParts(iso);
  const hh = String(p.hour).padStart(2, "0");
  const mm = String(p.minute).padStart(2, "0");
  return `${p.year}-${p.month}-${p.day}T${hh}:${mm}`;
}

function vnDateTimeLocalToIso(localValue: string): string | null {
  const trimmed = localValue.trim();
  if (!trimmed) return null;
  const candidate = trimmed.length === 16 ? `${trimmed}:00+07:00` : `${trimmed}+07:00`;
  const parsed = new Date(candidate);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function formatVnTime(iso: string): string {
  const p = formatVnParts(iso);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

function formatVnDateTimeShort(iso: string): string {
  const p = formatVnParts(iso);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")} · ${p.day}/${p.month}`;
}

function defaultReservedLocalForDate(dateKey: string, hour?: number): string {
  const targetDate = dateKey || getVnDateKey();
  if (typeof hour === "number" && Number.isFinite(hour)) {
    const clamped = Math.max(0, Math.min(23, Math.floor(hour)));
    return `${targetDate}T${String(clamped).padStart(2, "0")}:00`;
  }
  const todayKey = getVnDateKey();
  if (targetDate === todayKey) {
    const nowPlus = new Date(Date.now() + 60 * 60 * 1000);
    const p = formatVnParts(nowPlus.toISOString());
    const roundedHour = Math.min(22, Math.max(9, p.hour));
    return `${targetDate}T${String(roundedHour).padStart(2, "0")}:00`;
  }
  return `${targetDate}T18:00`;
}

export default function AdminReservationsPage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [reservations, setReservations] = useState<ReservationDto[]>([]);
  const [summary, setSummary] = useState<ReservationSummaryDto>({
    total: 0,
    upcomingCount: 0,
    overdueCount: 0,
    seatedCount: 0,
    totalDeposit: 0,
  });
  const [alertMinutes, setAlertMinutes] = useState(60);
  const [tables, setTables] = useState<BranchTableItem[]>([]);
  const [variantOptions, setVariantOptions] = useState<ProductVariantOption[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters & view mode
  const [viewMode, setViewMode] = useState<"list" | "timeline">("list");
  const [selectedDate, setSelectedDate] = useState<string>(getVnDateKey());
  const [statusFilter, setStatusFilter] = useState<"ALL" | ReservationStatusValue>("ALL");
  const [search, setSearch] = useState("");
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  // Create / Edit Modal
  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [editingReservation, setEditingReservation] = useState<ReservationDto | null>(null);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [guestCount, setGuestCount] = useState("2");
  const [reservedAtLocal, setReservedAtLocal] = useState(() =>
    defaultReservedLocalForDate(getVnDateKey()),
  );
  const [durationMinutes, setDurationMinutes] = useState("120");
  const [tableId, setTableId] = useState("");
  const [initialStatus, setInitialStatus] = useState<"CONFIRMED" | "PENDING">("CONFIRMED");
  const [depositAmount, setDepositAmount] = useState("0");
  const [depositMethod, setDepositMethod] = useState<DepositMethodValue>("CASH");
  const [note, setNote] = useState("");
  const [preOrderLines, setPreOrderLines] = useState<DraftPreOrderLine[]>([]);
  const [preOrderSearch, setPreOrderSearch] = useState("");
  const [selectedAddVariantId, setSelectedAddVariantId] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Seat Modal
  const [seatTarget, setSeatTarget] = useState<ReservationDto | null>(null);
  const [seatTableId, setSeatTableId] = useState("");
  const [seatingBusy, setSeatingBusy] = useState(false);
  const [seatError, setSeatError] = useState<string | null>(null);

  // Cancel / No-Show Modal
  const [cancelTarget, setCancelTarget] = useState<ReservationDto | null>(null);
  const [refundDeposit, setRefundDeposit] = useState(true);
  const [cancelBusy, setCancelBusy] = useState(false);

  const variantById = useMemo(() => {
    const map = new Map<string, ProductVariantOption>();
    for (const v of variantOptions) map.set(v.variantId, v);
    return map;
  }, [variantOptions]);

  const loadReservations = useCallback(
    async (dateKey: string, signal?: AbortSignal) => {
      const qs = new URLSearchParams();
      if (dateKey) qs.set("date", dateKey);
      const baseUrl = qs.toString()
        ? `/api/pos/reservations?${qs.toString()}`
        : "/api/pos/reservations";
      const res = await fetch(withBranchParam(baseUrl), { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải danh sách đặt bàn"));
      }
      const data = (await res.json()) as {
        reservations?: ReservationDto[];
        summary?: ReservationSummaryDto;
        alertMinutes?: number;
      };
      return {
        reservations: Array.isArray(data.reservations) ? data.reservations : [],
        summary: data.summary ?? {
          total: 0,
          upcomingCount: 0,
          overdueCount: 0,
          seatedCount: 0,
          totalDeposit: 0,
        },
        alertMinutes: toNumber(data.alertMinutes, 60),
      };
    },
    [withBranchParam],
  );

  const loadReferenceData = useCallback(
    async (signal?: AbortSignal) => {
      const [tablesRes, productsRes] = await Promise.all([
        fetch(withBranchParam("/api/admin/tables?page=1&pageSize=200"), {
          signal,
          cache: "no-store",
        }),
        fetch(withBranchParam("/api/admin/products?page=1&pageSize=200&status=active"), {
          signal,
          cache: "no-store",
        }),
      ]);

      let nextTables: BranchTableItem[] = [];
      if (tablesRes.ok) {
        const tData = (await tablesRes.json()) as { tables?: BranchTableItem[] };
        nextTables = Array.isArray(tData.tables) ? tData.tables : [];
      }

      const nextVariants: ProductVariantOption[] = [];
      if (productsRes.ok) {
        const pData = (await productsRes.json()) as {
          products?: Array<{
            id: string;
            name: string;
            unit?: string;
            allowDecimalQty?: boolean;
            isOpenPrice?: boolean;
            category?: { name: string };
            variants?: Array<{
              id: string;
              sku: string;
              name: string | null;
              price: number;
              isActive: boolean;
              isAvailable: boolean;
            }>;
          }>;
        };
        for (const prod of Array.isArray(pData.products) ? pData.products : []) {
          for (const v of Array.isArray(prod.variants) ? prod.variants : []) {
            if (!v.isActive || !v.isAvailable) continue;
            nextVariants.push({
              variantId: v.id,
              productId: prod.id,
              productName: prod.name,
              variantName: v.name,
              sku: v.sku,
              price: toNumber(v.price, 0),
              unit: prod.unit ?? "Phần",
              allowDecimalQty: Boolean(prod.allowDecimalQty),
              isOpenPrice: Boolean(prod.isOpenPrice),
              categoryName: prod.category?.name ?? "",
            });
          }
        }
      }

      return { nextTables, nextVariants };
    },
    [withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function init() {
      setLoading(true);
      try {
        const [resData, refData] = await Promise.all([
          loadReservations(selectedDate, controller.signal),
          loadReferenceData(controller.signal),
        ]);
        if (!alive) return;
        setReservations(resData.reservations);
        setSummary(resData.summary);
        setAlertMinutes(resData.alertMinutes);
        setTables(refData.nextTables);
        setVariantOptions(refData.nextVariants);
        setError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Không thể tải dữ liệu đặt bàn.");
      } finally {
        if (alive) setLoading(false);
      }
    }

    void init();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [loadReservations, loadReferenceData, selectedDate, effectiveBranchId]);

  const reloadAll = useCallback(async () => {
    setRefreshing(true);
    try {
      const [resData, refData] = await Promise.all([
        loadReservations(selectedDate),
        loadReferenceData(),
      ]);
      setReservations(resData.reservations);
      setSummary(resData.summary);
      setAlertMinutes(resData.alertMinutes);
      setTables(refData.nextTables);
      setVariantOptions(refData.nextVariants);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi đồng bộ lịch đặt bàn.");
    } finally {
      setRefreshing(false);
    }
  }, [loadReservations, loadReferenceData, selectedDate]);

  // Derived metrics & filters
  const alertingSoonCount = useMemo(
    () => reservations.filter((r) => r.isAlerting && !r.isOverdue).length,
    [reservations],
  );

  const statusCounts = useMemo(() => {
    const counts: Record<"ALL" | ReservationStatusValue, number> = {
      ALL: reservations.length,
      PENDING: 0,
      CONFIRMED: 0,
      SEATED: 0,
      CANCELLED: 0,
      NO_SHOW: 0,
    };
    for (const r of reservations) {
      counts[r.status] = (counts[r.status] ?? 0) + 1;
    }
    return counts;
  }, [reservations]);

  const filteredReservations = useMemo(() => {
    const q = search.trim().toLowerCase();
    return reservations.filter((r) => {
      if (statusFilter !== "ALL" && r.status !== statusFilter) return false;
      if (!q) return true;
      const haystack = `${r.code} ${r.customerName} ${r.customerPhone} ${r.table?.name ?? ""} ${r.note ?? ""}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [reservations, statusFilter, search]);

  const filteredVariantPicker = useMemo(() => {
    const q = preOrderSearch.trim().toLowerCase();
    if (!q) return variantOptions;
    return variantOptions.filter((v) =>
      `${v.productName} ${v.variantName ?? ""} ${v.sku} ${v.categoryName}`
        .toLowerCase()
        .includes(q),
    );
  }, [variantOptions, preOrderSearch]);

  const draftPreOrderTotal = useMemo(() => {
    return preOrderLines.reduce((sum, line) => {
      const opt = variantById.get(line.variantId);
      const q = Number(line.qty);
      if (!opt || !Number.isFinite(q) || q <= 0) return sum;
      return sum + opt.price * q;
    }, 0);
  }, [preOrderLines, variantById]);

  // Modal openers
  function openCreateModal(preset?: { tableId?: string; hour?: number }) {
    setEditingReservation(null);
    setCustomerName("");
    setCustomerPhone("");
    setGuestCount("2");
    setReservedAtLocal(defaultReservedLocalForDate(selectedDate || getVnDateKey(), preset?.hour));
    setDurationMinutes("120");
    setTableId(preset?.tableId ?? "");
    setInitialStatus("CONFIRMED");
    setDepositAmount("0");
    setDepositMethod("CASH");
    setNote("");
    setPreOrderLines([]);
    setPreOrderSearch("");
    setSelectedAddVariantId(variantOptions[0]?.variantId ?? "");
    setFormError(null);
    setModalMode("create");
  }

  function openEditModal(r: ReservationDto) {
    setEditingReservation(r);
    setCustomerName(r.customerName);
    setCustomerPhone(r.customerPhone);
    setGuestCount(String(r.guestCount));
    setReservedAtLocal(formatIsoToVnDateTimeLocal(r.reservedAt));
    setDurationMinutes(String(r.durationMinutes));
    setTableId(r.tableId ?? "");
    setInitialStatus(r.status === "PENDING" ? "PENDING" : "CONFIRMED");
    setDepositAmount(String(r.depositAmount));
    setDepositMethod(
      (DEPOSIT_METHOD_OPTIONS.find((m) => m.value === r.depositMethod)?.value ??
        "CASH") as DepositMethodValue,
    );
    setNote(r.note ?? "");
    setPreOrderLines(
      r.preOrderItems.map((item, idx) => ({
        key: `${item.variantId}-${idx}`,
        variantId: item.variantId,
        qty: String(item.qty),
        note: item.note ?? "",
      })),
    );
    setPreOrderSearch("");
    setSelectedAddVariantId(variantOptions[0]?.variantId ?? "");
    setFormError(null);
    setModalMode("edit");
  }

  function handleAddPreOrderItem() {
    const targetId =
      filteredVariantPicker.find((v) => v.variantId === selectedAddVariantId)?.variantId ??
      filteredVariantPicker[0]?.variantId;
    if (!targetId) return;
    setPreOrderLines((prev) => {
      const existingIdx = prev.findIndex((line) => line.variantId === targetId);
      if (existingIdx >= 0) {
        return prev.map((line, i) =>
          i === existingIdx
            ? { ...line, qty: String(Number(((Number(line.qty) || 0) + 1).toFixed(3))) }
            : line,
        );
      }
      return [
        ...prev,
        {
          key: `pre-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          variantId: targetId,
          qty: "1",
          note: "",
        },
      ];
    });
  }

  async function handleSaveReservation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!modalMode || saving) return;

    const cleanName = customerName.trim();
    const cleanPhone = customerPhone.trim();
    const guests = Number.parseInt(guestCount, 10);
    const duration = Number.parseInt(durationMinutes, 10);
    const isoReservedAt = vnDateTimeLocalToIso(reservedAtLocal);

    if (!cleanName) {
      setFormError("Vui lòng nhập tên khách hàng.");
      return;
    }
    if (!cleanPhone) {
      setFormError("Vui lòng nhập số điện thoại liên hệ.");
      return;
    }
    if (!Number.isFinite(guests) || guests < 1 || guests > 200) {
      setFormError("Số lượng khách phải từ 1 đến 200 người.");
      return;
    }
    if (!isoReservedAt) {
      setFormError("Thời gian đặt bàn không hợp lệ.");
      return;
    }
    if (!Number.isFinite(duration) || duration < 15 || duration > 720) {
      setFormError("Thời lượng giữ bàn phải từ 15 đến 720 phút.");
      return;
    }

    const preparedPreOrders: Array<{ variantId: string; qty: number; note: string | null }> = [];
    for (let i = 0; i < preOrderLines.length; i += 1) {
      const line = preOrderLines[i]!;
      const qtyNum = Number(line.qty);
      if (!line.variantId) continue;
      if (!Number.isFinite(qtyNum) || qtyNum < 0.01 || qtyNum > 500) {
        setFormError(`Món đặt trước #${i + 1}: số lượng phải từ 0.01 đến 500.`);
        return;
      }
      preparedPreOrders.push({
        variantId: line.variantId,
        qty: Number(qtyNum.toFixed(3)),
        note: line.note.trim() || null,
      });
    }

    setSaving(true);
    setFormError(null);
    try {
      if (modalMode === "create") {
        const depositNum = Math.max(0, Math.round(Number(depositAmount) || 0));
        if (!Number.isFinite(depositNum) || depositNum < 0) {
          setFormError("Tiền cọc phải là số không âm hợp lệ.");
          setSaving(false);
          return;
        }

        const payload = {
          ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
          customerName: cleanName,
          customerPhone: cleanPhone,
          guestCount: guests,
          reservedAt: isoReservedAt,
          durationMinutes: duration,
          tableId: tableId || null,
          depositAmount: depositNum,
          depositMethod: depositNum > 0 ? depositMethod : null,
          note: note.trim() || null,
          status: initialStatus,
          preOrderItems: preparedPreOrders,
        };

        const res = await fetch(withBranchParam("/api/pos/reservations"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          setFormError(await extractError(res, "Không thể tạo phiếu đặt bàn"));
          return;
        }
        const data = (await res.json()) as { reservation?: ReservationDto };
        setModalMode(null);
        await reloadAll();
        setNotice(
          `Đã tạo lịch đặt bàn ${data.reservation?.code ?? ""} cho khách ${cleanName}${
            depositNum > 0 ? ` (thu cọc ${formatVnd(depositNum)})` : ""
          }.`,
        );
      } else if (editingReservation) {
        const isSeated = editingReservation.status === "SEATED";
        const payload: Record<string, unknown> = {
          id: editingReservation.id,
          customerName: cleanName,
          customerPhone: cleanPhone,
          guestCount: guests,
          note: note.trim() || null,
          preOrderItems: preparedPreOrders,
          ...(!isSeated
            ? {
                tableId: tableId || null,
                reservedAt: isoReservedAt,
                durationMinutes: duration,
              }
            : {}),
        };

        const res = await fetch("/api/pos/reservations", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          setFormError(await extractError(res, "Không thể cập nhật phiếu đặt bàn"));
          return;
        }
        setModalMode(null);
        setEditingReservation(null);
        await reloadAll();
        setNotice(`Đã cập nhật lịch đặt bàn ${editingReservation.code}.`);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSaving(false);
    }
  }

  async function handleQuickStatusUpdate(
    r: ReservationDto,
    nextStatus: "CONFIRMED" | "NO_SHOW",
  ) {
    if (busyActionId) return;
    setBusyActionId(r.id);
    setError(null);
    try {
      const res = await fetch("/api/pos/reservations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: r.id, status: nextStatus }),
      });
      if (!res.ok) {
        setError(await extractError(res, "Không thể cập nhật trạng thái đặt bàn"));
        return;
      }
      await reloadAll();
      setNotice(
        nextStatus === "CONFIRMED"
          ? `Đã xác nhận lịch đặt bàn ${r.code} (${r.customerName}).`
          : `Đã đánh dấu Không đến (NO_SHOW) cho phiếu ${r.code}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setBusyActionId(null);
    }
  }

  function openSeatModal(r: ReservationDto) {
    setSeatTarget(r);
    const preferredTable =
      r.tableId ||
      tables.find((t) => t.status === "AVAILABLE" && t.capacity >= r.guestCount)?.id ||
      tables.find((t) => t.status === "AVAILABLE")?.id ||
      tables[0]?.id ||
      "";
    setSeatTableId(preferredTable);
    setSeatError(null);
  }

  async function handleConfirmSeat(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!seatTarget || seatingBusy) return;
    if (!seatTableId) {
      setSeatError("Vui lòng chọn bàn trống để xếp khách.");
      return;
    }

    setSeatingBusy(true);
    setSeatError(null);
    try {
      const res = await fetch(`/api/pos/reservations/${seatTarget.id}/seat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tableId: seatTableId }),
      });
      if (!res.ok) {
        setSeatError(await extractError(res, "Không thể xếp khách nhận bàn"));
        return;
      }
      const data = (await res.json()) as {
        table?: { name?: string };
        order?: { id?: string };
      };
      const code = seatTarget.code;
      const custName = seatTarget.customerName;
      setSeatTarget(null);
      await reloadAll();
      setNotice(
        `Đã xếp khách ${custName} (${code}) vào ${data.table?.name ?? "bàn"} và khởi tạo đơn hàng${
          data.order?.id ? ` #${data.order.id.slice(0, 8)}` : ""
        }.`,
      );
    } catch (err) {
      setSeatError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSeatingBusy(false);
    }
  }

  function openCancelModal(r: ReservationDto) {
    setCancelTarget(r);
    setRefundDeposit(r.depositAmount > 0);
  }

  async function handleConfirmCancel() {
    if (!cancelTarget || cancelBusy) return;
    setCancelBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/pos/reservations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: cancelTarget.id,
          status: "CANCELLED",
          refundDeposit: cancelTarget.depositAmount > 0 ? refundDeposit : false,
        }),
      });
      if (!res.ok) {
        setError(await extractError(res, "Không thể hủy phiếu đặt bàn"));
        return;
      }
      const data = (await res.json()) as { depositRefunded?: boolean };
      const code = cancelTarget.code;
      setCancelTarget(null);
      await reloadAll();
      setNotice(
        data.depositRefunded
          ? `Đã hủy lịch đặt bàn ${code} và lập phiếu chi hoàn tiền cọc tự động.`
          : `Đã hủy lịch đặt bàn ${code}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setCancelBusy(false);
    }
  }

  // Timeline rows: tables sorted by group/name + unassigned row
  const timelineRows = useMemo(() => {
    const byTable = new Map<string, ReservationDto[]>();
    const unassigned: ReservationDto[] = [];

    for (const r of filteredReservations) {
      if (r.tableId) {
        const list = byTable.get(r.tableId) ?? [];
        list.push(r);
        byTable.set(r.tableId, list);
      } else {
        unassigned.push(r);
      }
    }

    const rows: Array<{
      id: string;
      label: string;
      sublabel: string;
      status?: "AVAILABLE" | "OCCUPIED";
      isUnassigned: boolean;
      items: ReservationDto[];
    }> = tables.map((t) => ({
      id: t.id,
      label: t.name,
      sublabel: `${t.group} · ${t.capacity} khách`,
      status: t.status,
      isUnassigned: false,
      items: byTable.get(t.id) ?? [],
    }));

    // Include any reservation whose table is not in the loaded page of tables
    for (const [tid, items] of byTable.entries()) {
      if (!tables.some((t) => t.id === tid)) {
        const ref = items[0]?.table;
        rows.push({
          id: tid,
          label: ref?.name ?? "Bàn khác",
          sublabel: ref ? `${ref.group} · ${ref.capacity} khách` : "",
          status: ref?.status,
          isUnassigned: false,
          items,
        });
      }
    }

    rows.push({
      id: "__UNASSIGNED__",
      label: "Chưa xếp bàn",
      sublabel: `${unassigned.length} lượt chờ xếp`,
      isUnassigned: true,
      items: unassigned,
    });

    return rows;
  }, [tables, filteredReservations]);

  // Current time marker on timeline (only when viewing today)
  const nowMarkerPercent = useMemo(() => {
    if (selectedDate !== getVnDateKey()) return null;
    const p = formatVnParts(new Date().toISOString());
    const mins = p.hour * 60 + p.minute;
    const startMins = TIMELINE_START_HOUR * 60;
    const endMins = TIMELINE_END_HOUR * 60;
    if (mins < startMins || mins > endMins) return null;
    return ((mins - startMins) / TIMELINE_TOTAL_MINUTES) * 100;
  }, [selectedDate]);

  function computeTimelineBarStyle(r: ReservationDto): {
    leftPct: number;
    widthPct: number;
  } {
    const p = formatVnParts(r.reservedAt);
    const startMins = p.hour * 60 + p.minute;
    const endMins = startMins + r.durationMinutes;
    const trackStart = TIMELINE_START_HOUR * 60;
    const trackEnd = TIMELINE_END_HOUR * 60;

    const clampedStart = Math.max(trackStart, Math.min(trackEnd - 15, startMins));
    const clampedEnd = Math.max(clampedStart + 25, Math.min(trackEnd, endMins));

    const leftPct = ((clampedStart - trackStart) / TIMELINE_TOTAL_MINUTES) * 100;
    const widthPct = Math.max(
      4.5,
      ((clampedEnd - clampedStart) / TIMELINE_TOTAL_MINUTES) * 100,
    );
    return { leftPct, widthPct: Math.min(100 - leftPct, widthPct) };
  }

  return (
    <AppShell
      title="Đặt bàn & Lễ tân"
      subtitle="Quản lý lịch đặt bàn, tiền cọc và đặt món trước"
      right={
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 shadow-xs">
            <button
              type="button"
              onClick={() => setViewMode("list")}
              className={`inline-flex h-9 items-center gap-1.5 rounded-md px-3 text-xs font-bold transition ${
                viewMode === "list"
                  ? "bg-[#0066cc] text-white shadow-xs"
                  : "text-slate-700 hover:bg-slate-100"
              }`}
            >
              <List size={15} />
              Danh sách
            </button>
            <button
              type="button"
              onClick={() => {
                if (!selectedDate) setSelectedDate(getVnDateKey());
                setViewMode("timeline");
              }}
              className={`inline-flex h-9 items-center gap-1.5 rounded-md px-3 text-xs font-bold transition ${
                viewMode === "timeline"
                  ? "bg-[#0066cc] text-white shadow-xs"
                  : "text-slate-700 hover:bg-slate-100"
              }`}
            >
              <CalendarClock size={15} />
              Lịch theo bàn
            </button>
          </div>

          <button
            type="button"
            onClick={() => void reloadAll()}
            disabled={refreshing}
            aria-label="Làm mới lịch đặt bàn"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          >
            <RefreshCw size={17} className={refreshing ? "animate-spin" : ""} />
          </button>

          <button
            type="button"
            onClick={() => openCreateModal()}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3]"
          >
            <Plus size={18} />
            Tạo đặt bàn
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
            className="flex items-center justify-between gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-semibold text-[#0066cc]"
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
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-600">
              <span>Tổng lượt đặt</span>
              <Calendar size={15} className="text-slate-400" />
            </div>
            <div className="mt-2 text-2xl font-black tabular-nums text-slate-900">
              {summary.total}
            </div>
            <div className="mt-0.5 text-[11px] font-medium text-slate-500">
              {selectedDate ? `Ngày ${selectedDate}` : "Tất cả ngày"}
            </div>
          </div>

          <div
            className={`rounded-lg border p-4 shadow-sm ${
              alertingSoonCount > 0
                ? "border-amber-300 bg-amber-50/60"
                : "border-slate-200 bg-white"
            }`}
          >
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-amber-800">
              <span>Sắp đến</span>
              <Clock size={15} className="text-amber-600" />
            </div>
            <div className="mt-2 text-2xl font-black tabular-nums text-amber-700">
              {alertingSoonCount}
            </div>
            <div className="mt-0.5 text-[11px] font-semibold text-amber-800/80">
              Trong {alertMinutes}p · {summary.upcomingCount} sắp tới
            </div>
          </div>

          <div
            className={`rounded-lg border p-4 shadow-sm ${
              summary.overdueCount > 0
                ? "border-rose-300 bg-rose-50/70"
                : "border-slate-200 bg-white"
            }`}
          >
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-rose-700">
              <span>Quá giờ</span>
              <AlertTriangle size={15} className="text-rose-500" />
            </div>
            <div
              className={`mt-2 text-2xl font-black tabular-nums ${
                summary.overdueCount > 0 ? "text-rose-700" : "text-slate-900"
              }`}
            >
              {summary.overdueCount}
            </div>
            <div className="mt-0.5 text-[11px] font-medium text-slate-500">
              Chưa nhận bàn sau giờ hẹn
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-emerald-700">
              <span>Đã nhận bàn</span>
              <CheckCircle2 size={15} className="text-emerald-600" />
            </div>
            <div className="mt-2 text-2xl font-black tabular-nums text-emerald-700">
              {summary.seatedCount}
            </div>
            <div className="mt-0.5 text-[11px] font-medium text-slate-500">
              Đã tạo order tại bàn
            </div>
          </div>

          <div className="col-span-2 sm:col-span-1 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-600">
              <span>Tổng tiền cọc</span>
              <Wallet size={15} className="text-[#0066cc]" />
            </div>
            <div className="mt-2 text-2xl font-black tabular-nums text-[#0066cc]">
              {formatVnd(summary.totalDeposit)}
            </div>
            <div className="mt-0.5 text-[11px] font-medium text-slate-500">
              Không tính phiếu đã hủy
            </div>
          </div>
        </div>

        {/* Filter & Search Bar */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 h-10">
                <Calendar size={15} className="text-slate-500 shrink-0" />
                <input
                  type="date"
                  aria-label="Chọn ngày đặt bàn"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="bg-transparent text-xs font-bold text-slate-800 outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => setSelectedDate(getVnDateKey())}
                className={`h-10 rounded-lg border px-3 text-xs font-bold transition ${
                  selectedDate === getVnDateKey()
                    ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                Hôm nay
              </button>
              <button
                type="button"
                onClick={() => setSelectedDate(getVnDateOffsetKey(1))}
                className={`h-10 rounded-lg border px-3 text-xs font-bold transition ${
                  selectedDate === getVnDateOffsetKey(1)
                    ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                Ngày mai
              </button>
              {viewMode === "list" && (
                <button
                  type="button"
                  onClick={() => setSelectedDate("")}
                  className={`h-10 rounded-lg border px-3 text-xs font-bold transition ${
                    selectedDate === ""
                      ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  Tất cả ngày
                </button>
              )}
            </div>

            <div className="relative flex-1">
              <Search
                size={16}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm mã đặt bàn, tên khách, số điện thoại, bàn, ghi chú..."
                className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
              />
            </div>
          </div>

          {/* Status Filter Pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { value: "ALL", label: "Tất cả" },
                { value: "PENDING", label: "Chờ xác nhận" },
                { value: "CONFIRMED", label: "Đã xác nhận" },
                { value: "SEATED", label: "Đã nhận bàn" },
                { value: "CANCELLED", label: "Đã hủy" },
                { value: "NO_SHOW", label: "Không đến" },
              ] as const
            ).map((pill) => {
              const active = statusFilter === pill.value;
              return (
                <button
                  key={pill.value}
                  type="button"
                  onClick={() => setStatusFilter(pill.value)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold transition ${
                    active
                      ? "bg-[#0066cc] text-white shadow-xs"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  <span>{pill.label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-black tabular-nums ${
                      active ? "bg-white/20 text-white" : "bg-white text-slate-700"
                    }`}
                  >
                    {statusCounts[pill.value]}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* ==================== VIEW MODE 1: LIST ==================== */}
        {viewMode === "list" ? (
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Mã & Giờ hẹn</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Khách hàng</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Bàn & Khách</th>
                    <th className="whitespace-nowrap px-4 py-3 text-right font-black">Tiền cọc</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Đặt món trước / Ghi chú</th>
                    <th className="whitespace-nowrap px-4 py-3 font-black">Trạng thái</th>
                    <th className="whitespace-nowrap px-4 py-3 text-right font-black">Hành động</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-12 text-center text-slate-600">
                        <span className="inline-flex items-center gap-2 font-semibold">
                          <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                          Đang tải lịch đặt bàn...
                        </span>
                      </td>
                    </tr>
                  ) : filteredReservations.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="px-4 py-12 text-center text-sm font-semibold text-slate-600"
                      >
                        Không có lịch đặt bàn nào phù hợp bộ lọc hiện tại.
                      </td>
                    </tr>
                  ) : (
                    filteredReservations.map((r) => {
                      const meta = STATUS_META[r.status];
                      const isActiveBooking = r.status === "PENDING" || r.status === "CONFIRMED";
                      const isBusy = busyActionId === r.id;

                      return (
                        <tr
                          key={r.id}
                          className={`align-top transition ${
                            r.isOverdue
                              ? "bg-rose-50/45 hover:bg-rose-50/75"
                              : r.isAlerting
                                ? "bg-amber-50/40 hover:bg-amber-50/70"
                                : "hover:bg-blue-50/30"
                          }`}
                        >
                          <td className="whitespace-nowrap px-4 py-3.5">
                            <div className="font-mono text-xs font-black text-slate-900">
                              {r.code}
                            </div>
                            <div className="mt-1 flex items-center gap-1 text-xs font-bold text-[#0066cc]">
                              <Clock size={12} />
                              <span>
                                {formatVnDateTimeShort(r.reservedAt)} – {formatVnTime(r.endsAt)}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[11px] font-medium text-slate-500">
                              {r.durationMinutes} phút
                            </div>
                            {r.isOverdue && (
                              <span className="mt-1 inline-flex items-center gap-1 rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                <AlertTriangle size={10} />
                                Quá giờ hẹn
                              </span>
                            )}
                            {!r.isOverdue && r.isAlerting && (
                              <span className="mt-1 inline-flex items-center gap-1 rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                <Clock size={10} />
                                Sắp đến
                              </span>
                            )}
                          </td>

                          <td className="px-4 py-3.5">
                            <div className="font-bold text-slate-900">{r.customerName}</div>
                            <div className="mt-0.5 flex items-center gap-1 text-xs font-semibold text-slate-600">
                              <Phone size={12} className="text-slate-400" />
                              <span className="tabular-nums">{r.customerPhone}</span>
                            </div>
                            {r.customer?.group && (
                              <span className="mt-1 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                                {r.customer.group}
                              </span>
                            )}
                          </td>

                          <td className="whitespace-nowrap px-4 py-3.5">
                            {r.table ? (
                              <div>
                                <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-0.5 text-xs font-black text-[#0066cc]">
                                  <Armchair size={12} />
                                  {r.table.name}
                                </span>
                                <div className="mt-0.5 text-[11px] font-medium text-slate-500">
                                  {r.table.group} · tối đa {r.table.capacity}
                                </div>
                              </div>
                            ) : (
                              <span className="inline-flex items-center rounded-md bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
                                Chưa xếp bàn
                              </span>
                            )}
                            <div className="mt-1 inline-flex items-center gap-1 text-xs font-bold text-slate-700">
                              <Users size={12} className="text-slate-400" />
                              {r.guestCount} khách
                            </div>
                          </td>

                          <td className="whitespace-nowrap px-4 py-3.5 text-right">
                            {r.depositAmount > 0 ? (
                              <div>
                                <div className="font-black tabular-nums text-[#0066cc]">
                                  {formatVnd(r.depositAmount)}
                                </div>
                                <div className="text-[11px] font-semibold text-slate-500">
                                  {r.depositMethod
                                    ? DEPOSIT_METHOD_LABELS[r.depositMethod] ?? r.depositMethod
                                    : "Tiền mặt"}
                                </div>
                              </div>
                            ) : (
                              <span className="text-xs font-semibold text-slate-400">Không cọc</span>
                            )}
                          </td>

                          <td className="max-w-xs px-4 py-3.5">
                            {r.preOrderItems.length > 0 && (
                              <div className="mb-1.5 space-y-1">
                                <div className="inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                                  <UtensilsCrossed size={11} />
                                  Đặt trước {r.preOrderItems.length} món
                                </div>
                                <div className="space-y-0.5 text-xs text-slate-700">
                                  {r.preOrderItems.slice(0, 3).map((item, idx) => {
                                    const opt = variantById.get(item.variantId);
                                    const title = opt
                                      ? `${opt.productName}${opt.variantName ? ` (${opt.variantName})` : ""}`
                                      : `SKU #${item.variantId.slice(0, 6)}`;
                                    return (
                                      <div key={`${item.variantId}-${idx}`} className="truncate">
                                        <span className="font-bold text-[#0066cc]">
                                          {item.qty}×
                                        </span>{" "}
                                        {title}
                                        {item.note ? (
                                          <span className="text-slate-500"> ({item.note})</span>
                                        ) : null}
                                      </div>
                                    );
                                  })}
                                  {r.preOrderItems.length > 3 && (
                                    <div className="text-[11px] font-semibold text-slate-500">
                                      +{r.preOrderItems.length - 3} món khác...
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}
                            {r.note ? (
                              <div className="text-xs font-medium text-slate-600 line-clamp-2">
                                {r.note}
                              </div>
                            ) : r.preOrderItems.length === 0 ? (
                              <span className="text-xs text-slate-400">—</span>
                            ) : null}
                          </td>

                          <td className="whitespace-nowrap px-4 py-3.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-bold ${meta.badgeClass}`}
                            >
                              {meta.label}
                            </span>
                            {r.status === "SEATED" && r.order && (
                              <div className="mt-1.5">
                                <Link
                                  href="/pos"
                                  className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0066cc] hover:underline"
                                >
                                  Đơn #{r.order.id.slice(0, 6)} · {formatVnd(r.order.totalAmount)}
                                  <ExternalLink size={11} />
                                </Link>
                              </div>
                            )}
                          </td>

                          <td className="whitespace-nowrap px-4 py-3.5 text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              {r.status === "PENDING" && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleQuickStatusUpdate(r, "CONFIRMED")}
                                  className="inline-flex h-8 items-center gap-1 rounded-md bg-blue-600 px-2.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
                                >
                                  {isBusy ? (
                                    <Loader2 size={12} className="animate-spin" />
                                  ) : (
                                    <Check size={13} />
                                  )}
                                  Xác nhận
                                </button>
                              )}

                              {isActiveBooking && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => openSeatModal(r)}
                                  className="inline-flex h-8 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                                >
                                  <Armchair size={13} />
                                  Nhận bàn
                                </button>
                              )}

                              {(isActiveBooking || r.status === "SEATED") && (
                                <button
                                  type="button"
                                  onClick={() => openEditModal(r)}
                                  title="Chỉnh sửa lịch đặt"
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                                >
                                  <Pencil size={13} />
                                </button>
                              )}

                              {isActiveBooking && (
                                <>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleQuickStatusUpdate(r, "NO_SHOW")}
                                    title="Đánh dấu Không đến (NO_SHOW)"
                                    className="inline-flex h-8 items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                                  >
                                    <UserX size={13} />
                                    Không đến
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => openCancelModal(r)}
                                    title="Hủy đặt bàn"
                                    className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-xs font-bold text-slate-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                                  >
                                    <XCircle size={13} />
                                    Hủy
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
        ) : (
          /* ==================== VIEW MODE 2: TIMELINE BY TABLE ==================== */
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs">
              <div className="font-bold text-slate-700">
                Lịch đặt bàn theo khung giờ (09:00 – 22:00) · Ngày{" "}
                <span className="text-[#0066cc]">{selectedDate || getVnDateKey()}</span>
                <span className="ml-2 font-medium text-slate-500">
                  (Nhấn ô trống để tạo đặt bàn nhanh, nhấn khối màu để xem/sửa)
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 font-bold">
                {(["PENDING", "CONFIRMED", "SEATED", "NO_SHOW", "CANCELLED"] as const).map(
                  (st) => (
                    <span key={st} className="inline-flex items-center gap-1 text-[11px]">
                      <span
                        className={`inline-block h-2.5 w-2.5 rounded-sm ${STATUS_META[st].blockClass.split(" ")[0]}`}
                      />
                      {STATUS_META[st].label}
                    </span>
                  ),
                )}
              </div>
            </div>

            {loading ? (
              <div className="py-16 text-center text-slate-600">
                <span className="inline-flex items-center gap-2 font-semibold">
                  <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                  Đang tải sơ đồ lịch bàn...
                </span>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <div className="min-w-[1060px]">
                  {/* Header hours */}
                  <div className="flex border-b border-slate-200 bg-slate-50">
                    <div className="w-48 shrink-0 border-r border-slate-200 px-3 py-2.5 text-xs font-black uppercase tracking-wider text-slate-600">
                      Bàn / Khu vực
                    </div>
                    <div
                      className="grid flex-1"
                      style={{
                        gridTemplateColumns: `repeat(${TIMELINE_HOURS.length}, minmax(0, 1fr))`,
                      }}
                    >
                      {TIMELINE_HOURS.map((hour) => (
                        <div
                          key={hour}
                          className="border-r border-slate-200/80 px-1.5 py-2.5 text-center text-[11px] font-black tabular-nums text-slate-600 last:border-r-0"
                        >
                          {String(hour).padStart(2, "0")}:00
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Table rows */}
                  <div className="divide-y divide-slate-200">
                    {timelineRows.map((row) => (
                      <div
                        key={row.id}
                        className={`flex min-h-[60px] ${
                          row.isUnassigned ? "bg-amber-50/40" : "bg-white hover:bg-slate-50/50"
                        }`}
                      >
                        <div className="flex w-48 shrink-0 flex-col justify-center border-r border-slate-200 px-3 py-2">
                          <div className="flex items-center gap-1.5">
                            {!row.isUnassigned && (
                              <span
                                title={
                                  row.status === "OCCUPIED" ? "Đang có khách" : "Bàn trống"
                                }
                                className={`h-2 w-2 shrink-0 rounded-full ${
                                  row.status === "OCCUPIED" ? "bg-rose-500" : "bg-emerald-500"
                                }`}
                              />
                            )}
                            <span
                              className={`truncate text-xs font-black ${
                                row.isUnassigned ? "text-amber-900" : "text-slate-900"
                              }`}
                            >
                              {row.label}
                            </span>
                          </div>
                          {row.sublabel && (
                            <span className="mt-0.5 truncate text-[11px] font-medium text-slate-500">
                              {row.sublabel}
                            </span>
                          )}
                        </div>

                        <div className="relative flex-1">
                          {/* Background clickable hour grid */}
                          <div
                            className="grid h-full min-h-[60px]"
                            style={{
                              gridTemplateColumns: `repeat(${TIMELINE_HOURS.length}, minmax(0, 1fr))`,
                            }}
                          >
                            {TIMELINE_HOURS.map((hour) => (
                              <button
                                key={hour}
                                type="button"
                                aria-label={`Đặt ${row.label} lúc ${hour}:00`}
                                onClick={() =>
                                  openCreateModal({
                                    tableId: row.isUnassigned ? "" : row.id,
                                    hour,
                                  })
                                }
                                className="h-full border-r border-slate-100 last:border-r-0 hover:bg-blue-50/60 transition-colors"
                              />
                            ))}
                          </div>

                          {/* Current time line */}
                          {nowMarkerPercent !== null && (
                            <div
                              aria-hidden="true"
                              style={{ left: `${nowMarkerPercent}%` }}
                              className="pointer-events-none absolute top-0 bottom-0 z-10 w-0.5 bg-rose-500/80"
                            />
                          )}

                          {/* Booking blocks */}
                          {row.items.map((booking, idx) => {
                            const { leftPct, widthPct } = computeTimelineBarStyle(booking);
                            const meta = STATUS_META[booking.status];
                            const topOffset = 6 + (idx % 2) * 4;
                            return (
                              <button
                                key={booking.id}
                                type="button"
                                onClick={() => openEditModal(booking)}
                                title={`${booking.code} · ${booking.customerName} (${booking.guestCount} khách) · ${formatVnTime(booking.reservedAt)} - ${formatVnTime(booking.endsAt)} · ${meta.label}`}
                                style={{
                                  left: `${leftPct}%`,
                                  width: `${widthPct}%`,
                                  top: `${topOffset}px`,
                                }}
                                className={`absolute bottom-1.5 z-20 flex flex-col justify-center overflow-hidden rounded-md border px-2 py-1 text-left shadow-xs transition ${
                                  meta.blockClass
                                } ${
                                  booking.isOverdue
                                    ? "ring-2 ring-rose-400 ring-offset-1"
                                    : booking.isAlerting
                                      ? "ring-2 ring-amber-300"
                                      : ""
                                }`}
                              >
                                <div className="flex items-center justify-between gap-1 text-[11px] font-black leading-tight">
                                  <span className="truncate">{booking.customerName}</span>
                                  <span className="shrink-0 tabular-nums opacity-90">
                                    {booking.guestCount}p
                                  </span>
                                </div>
                                <div className="truncate text-[10px] font-semibold opacity-90">
                                  {formatVnTime(booking.reservedAt)}–{formatVnTime(booking.endsAt)}
                                  {booking.depositAmount > 0
                                    ? ` · Cọc ${formatVnd(booking.depositAmount)}`
                                    : ""}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ==================== MODAL: CREATE / EDIT RESERVATION ==================== */}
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
                <div className="text-xs font-bold uppercase text-[#0066cc]">
                  Lễ tân & Đặt bàn trước
                </div>
                <h2 className="text-lg font-black text-slate-900">
                  {modalMode === "create"
                    ? "Tạo lịch đặt bàn mới"
                    : `Chi tiết / Sửa đặt bàn ${editingReservation?.code ?? ""}`}
                </h2>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => setModalMode(null)}
                aria-label="Đóng hộp thoại đặt bàn"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleSaveReservation(e)}
              className="flex flex-1 flex-col overflow-hidden"
            >
              <div className="flex-1 overflow-y-auto p-5 space-y-5">
                {formError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800"
                  >
                    {formError}
                  </div>
                )}

                {modalMode === "edit" && editingReservation && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded px-2 py-0.5 font-bold ${STATUS_META[editingReservation.status].badgeClass}`}
                      >
                        {STATUS_META[editingReservation.status].label}
                      </span>
                      {editingReservation.depositAmount > 0 && (
                        <span className="font-bold text-[#0066cc]">
                          Đã cọc {formatVnd(editingReservation.depositAmount)} (
                          {editingReservation.depositMethod
                            ? DEPOSIT_METHOD_LABELS[editingReservation.depositMethod] ??
                              editingReservation.depositMethod
                            : "Tiền mặt"}
                          )
                        </span>
                      )}
                    </div>
                    {(editingReservation.status === "PENDING" ||
                      editingReservation.status === "CONFIRMED") && (
                      <button
                        type="button"
                        onClick={() => {
                          const target = editingReservation;
                          setModalMode(null);
                          openSeatModal(target);
                        }}
                        className="inline-flex h-7 items-center gap-1 rounded bg-emerald-600 px-2.5 text-xs font-bold text-white hover:bg-emerald-700"
                      >
                        <Armchair size={12} />
                        Nhận bàn ngay
                      </button>
                    )}
                  </div>
                )}

                {/* Customer & Schedule fields */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-bold uppercase text-slate-700">
                      Tên khách hàng <span className="text-rose-600">*</span>
                    </label>
                    <input
                      required
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="VD: Nguyễn Minh Anh"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase text-slate-700">
                      Số điện thoại <span className="text-rose-600">*</span>
                    </label>
                    <input
                      required
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="VD: 0909123456"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase text-slate-700">
                      Giờ đến hẹn (GMT+7) <span className="text-rose-600">*</span>
                    </label>
                    <input
                      type="datetime-local"
                      required
                      disabled={editingReservation?.status === "SEATED"}
                      value={reservedAtLocal}
                      onChange={(e) => setReservedAtLocal(e.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc] disabled:bg-slate-100"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold uppercase text-slate-700">
                        Số khách <span className="text-rose-600">*</span>
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={200}
                        required
                        value={guestCount}
                        onChange={(e) => setGuestCount(e.target.value)}
                        className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-bold outline-none focus:border-[#0066cc]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold uppercase text-slate-700">
                        Thời lượng (phút)
                      </label>
                      <input
                        type="number"
                        min={15}
                        max={720}
                        step={15}
                        disabled={editingReservation?.status === "SEATED"}
                        value={durationMinutes}
                        onChange={(e) => setDurationMinutes(e.target.value)}
                        className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-bold outline-none focus:border-[#0066cc] disabled:bg-slate-100"
                      />
                    </div>
                    <div className="col-span-2 flex flex-wrap gap-1">
                      {DURATION_PRESETS.map((mins) => (
                        <button
                          key={mins}
                          type="button"
                          disabled={editingReservation?.status === "SEATED"}
                          onClick={() => setDurationMinutes(String(mins))}
                          className={`rounded px-2 py-0.5 text-[11px] font-bold transition ${
                            Number(durationMinutes) === mins
                              ? "bg-[#0066cc] text-white"
                              : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                          }`}
                        >
                          {mins}p
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase text-slate-700">
                      Xếp bàn (tùy chọn)
                    </label>
                    <select
                      disabled={editingReservation?.status === "SEATED"}
                      value={tableId}
                      onChange={(e) => setTableId(e.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold outline-none focus:border-[#0066cc] disabled:bg-slate-100"
                    >
                      <option value="">-- Chưa xếp bàn (xếp sau khi khách đến) --</option>
                      {tables.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} ({t.group} · {t.capacity} chỗ ·{" "}
                          {t.status === "AVAILABLE" ? "Trống" : "Đang phục vụ"})
                        </option>
                      ))}
                    </select>
                  </div>

                  {modalMode === "create" && (
                    <div>
                      <label className="block text-xs font-bold uppercase text-slate-700">
                        Trạng thái ban đầu
                      </label>
                      <select
                        value={initialStatus}
                        onChange={(e) =>
                          setInitialStatus(e.target.value as "CONFIRMED" | "PENDING")
                        }
                        className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold outline-none focus:border-[#0066cc]"
                      >
                        <option value="CONFIRMED">Đã xác nhận (CONFIRMED)</option>
                        <option value="PENDING">Chờ xác nhận (PENDING)</option>
                      </select>
                    </div>
                  )}

                  {modalMode === "create" && (
                    <>
                      <div>
                        <label className="block text-xs font-bold uppercase text-slate-700">
                          Tiền đặt cọc (VND)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step={10000}
                          value={depositAmount}
                          onChange={(e) => setDepositAmount(e.target.value)}
                          placeholder="0"
                          className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-bold tabular-nums outline-none focus:border-[#0066cc]"
                        />
                        <div className="mt-1 text-[11px] font-medium text-slate-500">
                          Tự động ghi phiếu thu sổ quỹ & khấu trừ khi thanh toán hóa đơn.
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold uppercase text-slate-700">
                          Phương thức thu cọc
                        </label>
                        <select
                          disabled={Number(depositAmount) <= 0}
                          value={depositMethod}
                          onChange={(e) => setDepositMethod(e.target.value as DepositMethodValue)}
                          className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold outline-none focus:border-[#0066cc] disabled:bg-slate-100"
                        >
                          {DEPOSIT_METHOD_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </>
                  )}

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-bold uppercase text-slate-700">
                      Ghi chú lễ tân / Yêu cầu đặc biệt
                    </label>
                    <textarea
                      rows={2}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="VD: Sinh nhật, cần ghế trẻ em, ngồi gần cửa sổ..."
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    />
                  </div>
                </div>

                {/* Pre-Order Items Picker */}
                <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-black uppercase tracking-wider text-slate-700">
                        Đặt món trước (Pre-order · {preOrderLines.length} món)
                      </h3>
                      <p className="text-[11px] font-medium text-slate-500">
                        Tự động đẩy xuống đơn hàng & bếp KDS ngay khi khách Nhận bàn.
                      </p>
                    </div>
                    {draftPreOrderTotal > 0 && (
                      <span className="rounded-md bg-blue-100 px-2.5 py-1 text-xs font-black tabular-nums text-[#0066cc]">
                        Tạm tính: {formatVnd(draftPreOrderTotal)}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1.4fr_auto]">
                    <input
                      type="search"
                      value={preOrderSearch}
                      onChange={(e) => setPreOrderSearch(e.target.value)}
                      placeholder="Lọc nhanh tên món..."
                      className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold outline-none focus:border-[#0066cc]"
                    />
                    <select
                      aria-label="Chọn món đặt trước"
                      value={selectedAddVariantId}
                      onChange={(e) => setSelectedAddVariantId(e.target.value)}
                      className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold outline-none focus:border-[#0066cc]"
                    >
                      <option value="">-- Chọn món đặt trước --</option>
                      {filteredVariantPicker.map((opt) => (
                        <option key={opt.variantId} value={opt.variantId}>
                          {opt.productName}
                          {opt.variantName ? ` (${opt.variantName})` : ""} ·{" "}
                          {formatVnd(opt.price)} / {opt.unit}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={handleAddPreOrderItem}
                      disabled={filteredVariantPicker.length === 0}
                      className="inline-flex h-9 items-center justify-center gap-1 rounded-lg bg-[#0066cc] px-3 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                    >
                      <Plus size={14} />
                      Thêm món
                    </button>
                  </div>

                  {preOrderLines.length > 0 && (
                    <div className="space-y-2">
                      {preOrderLines.map((line, idx) => {
                        const opt = variantById.get(line.variantId);
                        const qtyNum = Math.max(0, Number(line.qty) || 0);
                        return (
                          <div
                            key={line.key}
                            className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-white p-2.5 sm:grid-cols-[1.5fr_90px_1.2fr_auto]"
                          >
                            <div className="min-w-0">
                              <div className="truncate text-xs font-bold text-slate-900">
                                {opt
                                  ? `${opt.productName}${opt.variantName ? ` (${opt.variantName})` : ""}`
                                  : `Mã món ${line.variantId.slice(0, 8)}`}
                              </div>
                              <div className="text-[11px] font-semibold tabular-nums text-[#0066cc]">
                                {opt ? `${formatVnd(opt.price)} / ${opt.unit}` : ""} · Thành tiền:{" "}
                                {formatVnd((opt?.price ?? 0) * qtyNum)}
                              </div>
                            </div>
                            <input
                              type="number"
                              min={opt?.allowDecimalQty ? 0.1 : 1}
                              step={opt?.allowDecimalQty ? "0.1" : "1"}
                              value={line.qty}
                              onChange={(e) =>
                                setPreOrderLines((prev) =>
                                  prev.map((row, i) =>
                                    i === idx ? { ...row, qty: e.target.value } : row,
                                  ),
                                )
                              }
                              aria-label="Số lượng món đặt trước"
                              className="h-9 rounded border border-slate-300 px-2 text-right text-xs font-bold outline-none focus:border-[#0066cc]"
                            />
                            <input
                              value={line.note}
                              onChange={(e) =>
                                setPreOrderLines((prev) =>
                                  prev.map((row, i) =>
                                    i === idx ? { ...row, note: e.target.value } : row,
                                  ),
                                )
                              }
                              placeholder="Ghi chú bếp (ít cay, không hành...)"
                              className="h-9 rounded border border-slate-300 px-2.5 text-xs font-semibold outline-none focus:border-[#0066cc]"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setPreOrderLines((prev) => prev.filter((_, i) => i !== idx))
                              }
                              aria-label="Xóa món đặt trước"
                              className="inline-flex h-9 w-9 items-center justify-center rounded border border-slate-200 text-rose-600 hover:bg-rose-50"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setModalMode(null)}
                  className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  Đóng
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#0066cc] px-5 text-sm font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                >
                  {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                  {modalMode === "create" ? "Lưu lịch đặt bàn" : "Cập nhật đặt bàn"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: SEAT RESERVATION ==================== */}
      {seatTarget && (
        <div
          className="fixed inset-0 z-[105] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !seatingBusy) setSeatTarget(null);
          }}
        >
          <div className="w-full max-w-md overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <div className="text-xs font-bold uppercase text-emerald-700">
                  Xếp khách nhận bàn & Tạo Order
                </div>
                <h2 className="text-base font-black text-slate-900">
                  {seatTarget.code} · {seatTarget.customerName}
                </h2>
              </div>
              <button
                type="button"
                disabled={seatingBusy}
                onClick={() => setSeatTarget(null)}
                className="inline-flex h-8 w-8 items-center justify-center rounded bg-slate-100 text-slate-700"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={(e) => void handleConfirmSeat(e)} className="space-y-4 p-5">
              {seatError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                >
                  {seatError}
                </div>
              )}

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
                <div className="font-bold text-slate-800">
                  Đoàn khách: {seatTarget.guestCount} người · Hẹn{" "}
                  {formatVnDateTimeShort(seatTarget.reservedAt)}
                </div>
                {seatTarget.depositAmount > 0 && (
                  <div className="font-semibold text-[#0066cc]">
                    Tiền cọc {formatVnd(seatTarget.depositAmount)} sẽ tự động chuyển vào đơn hàng
                    như khoản đã thanh toán trước.
                  </div>
                )}
                {seatTarget.preOrderItems.length > 0 && (
                  <div className="font-semibold text-emerald-700">
                    {seatTarget.preOrderItems.length} món đặt trước sẽ tự động khởi tạo và đẩy xuống
                    bếp KDS.
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold uppercase text-slate-700">
                  Chọn bàn xếp khách <span className="text-rose-600">*</span>
                </label>
                <select
                  required
                  value={seatTableId}
                  onChange={(e) => setSeatTableId(e.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold outline-none focus:border-[#0066cc]"
                >
                  <option value="">-- Chọn bàn --</option>
                  {tables.map((t) => (
                    <option key={t.id} value={t.id} disabled={t.status === "OCCUPIED"}>
                      {t.name} ({t.group} · {t.capacity} chỗ) —{" "}
                      {t.status === "OCCUPIED" ? "Đang có khách" : "Trống"}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={seatingBusy}
                  onClick={() => setSeatTarget(null)}
                  className="h-9 rounded-lg border border-slate-300 px-4 text-xs font-bold text-slate-700"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={seatingBusy || !seatTableId}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {seatingBusy ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Armchair size={14} />
                  )}
                  Xác nhận nhận bàn
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: CANCEL RESERVATION ==================== */}
      {cancelTarget && (
        <div
          className="fixed inset-0 z-[105] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !cancelBusy) setCancelTarget(null);
          }}
        >
          <div className="w-full max-w-md overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-black text-slate-900">
                Xác nhận hủy đặt bàn {cancelTarget.code}
              </h2>
            </div>
            <div className="space-y-4 p-5 text-sm text-slate-700">
              <p>
                Bạn có chắc chắn muốn hủy lịch đặt bàn của khách{" "}
                <strong className="font-black text-slate-900">{cancelTarget.customerName}</strong> (
                {formatVnDateTimeShort(cancelTarget.reservedAt)})?
              </p>

              {cancelTarget.depositAmount > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 space-y-2">
                  <div className="text-xs font-bold text-amber-900">
                    Phiếu này đã thu tiền cọc:{" "}
                    <span className="font-black text-[#0066cc]">
                      {formatVnd(cancelTarget.depositAmount)}
                    </span>
                  </div>
                  <label className="flex items-start gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={refundDeposit}
                      onChange={(e) => setRefundDeposit(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      Hoàn lại tiền cọc cho khách (hệ thống tự động lập phiếu chi hoàn cọc và bút
                      toán đối ứng)
                    </span>
                  </label>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                disabled={cancelBusy}
                onClick={() => setCancelTarget(null)}
                className="h-9 rounded-lg border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700"
              >
                Quay lại
              </button>
              <button
                type="button"
                disabled={cancelBusy}
                onClick={() => void handleConfirmCancel()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-4 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {cancelBusy ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <XCircle size={14} />
                )}
                Xác nhận hủy đặt bàn
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
