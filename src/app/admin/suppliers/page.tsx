"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  AlertCircle,
  Banknote,
  Loader2,
  Mail,
  Pencil,
  Phone,
  Receipt,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { buildCsv } from "@/lib/csv";
import { ImportExcelModal } from "@/components/admin/ImportExcelModal";
import {
  KiotWorkspaceLayout,
  type KiotColumnDef,
} from "@/components/admin/KiotWorkspaceLayout";
import {
  downloadWorkbookBuffer,
  exportWorkbookBuffer,
  type ExcelColumnDef,
} from "@/lib/excel";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type SupplierFilterMode = "ALL" | "DEBT" | "ACTIVE" | "INACTIVE";
type PayMethodValue = "CASH" | "TRANSFER" | "VIETQR" | "CARD";

type SupplierExcelRow = {
  code: string;
  name: string;
  phone?: string;
  email?: string;
  taxCode?: string;
  address?: string;
  note?: string;
};

const SUPPLIER_EXCEL_COLUMNS: readonly ExcelColumnDef<SupplierExcelRow>[] = [
  { key: "code", header: "Mã nhà cung cấp", required: true, width: 16 },
  { key: "name", header: "Tên nhà cung cấp", required: true, width: 28 },
  { key: "phone", header: "Số điện thoại", width: 16 },
  { key: "email", header: "Email", width: 22 },
  { key: "taxCode", header: "Mã số thuế", width: 16 },
  { key: "address", header: "Địa chỉ", width: 28 },
  { key: "note", header: "Ghi chú", width: 24 },
];

type SupplierCashEntryDto = {
  id: string;
  code: string;
  amount: number;
  category: string;
  createdDate: string;
  note: string;
  createdAt: string;
};

type SupplierDto = {
  id: string;
  branchId: string | null;
  code: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  taxCode: string;
  note: string;
  debt: number;
  isActive: boolean;
  documentCount: number;
  totalPurchased: number;
  totalReturned: number;
  totalPaid: number;
  recentPayments: SupplierCashEntryDto[];
  cashEntries: SupplierCashEntryDto[];
  createdAt: string;
  updatedAt: string;
};

type SupplierKpisDto = {
  totalSuppliers: number;
  activeSuppliers: number;
  totalDebt: number;
};

const PAY_METHOD_OPTIONS: ReadonlyArray<{ value: PayMethodValue; label: string }> = [
  { value: "CASH", label: "Tiền mặt (TK 1111)" },
  { value: "TRANSFER", label: "Chuyển khoản (TK 1121)" },
  { value: "VIETQR", label: "VietQR (TK 1121)" },
  { value: "CARD", label: "Thẻ ngân hàng (TK 1121)" },
];

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền thao tác danh mục nhà cung cấp.";
  return `${fallback} (HTTP ${res.status})`;
}

function generateSupplierCode(): string {
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `NCC-${rand}`;
}

export default function AdminSuppliersPage() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();
  const isHqAdmin = user?.role === "ADMIN";

  const [suppliers, setSuppliers] = useState<SupplierDto[]>([]);
  const [kpis, setKpis] = useState<SupplierKpisDto>({
    totalSuppliers: 0,
    activeSuppliers: 0,
    totalDebt: 0,
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [filterMode, setFilterMode] = useState<SupplierFilterMode>("ALL");
  const [scopeFilter, setScopeFilter] = useState<"ALL" | "HQ" | "BRANCH">("ALL");
  const [selectedSupplier, setSelectedSupplier] = useState<SupplierDto | null>(null);

  // Create / Edit Supplier modal
  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [editingSupplier, setEditingSupplier] = useState<SupplierDto | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [taxCode, setTaxCode] = useState("");
  const [note, setNote] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [isGlobal, setIsGlobal] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Pay Debt Modal
  const [payTarget, setPayTarget] = useState<SupplierDto | null>(null);
  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState<PayMethodValue>("CASH");
  const [payDate, setPayDate] = useState(getVnDateKey());
  const [payNote, setPayNote] = useState("");
  const [payError, setPayError] = useState<string | null>(null);
  const [payingBusy, setPayingBusy] = useState(false);

  // Delete / Deactivate confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<SupplierDto | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const loadSuppliers = useCallback(
    async (signal?: AbortSignal) => {
      const url = withBranchParam("/api/admin/suppliers?take=300");
      const res = await fetch(url, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải danh sách nhà cung cấp"));
      }
      const data = (await res.json()) as {
        rows?: SupplierDto[];
        kpis?: SupplierKpisDto;
      };
      return {
        rows: Array.isArray(data.rows) ? data.rows : [],
        kpis: data.kpis ?? { totalSuppliers: 0, activeSuppliers: 0, totalDebt: 0 },
      };
    },
    [withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function init() {
      setLoading(true);
      try {
        const res = await loadSuppliers(controller.signal);
        if (!alive) return;
        setSuppliers(res.rows);
        setKpis(res.kpis);
        setError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Không thể tải danh sách nhà cung cấp.");
      } finally {
        if (alive) setLoading(false);
      }
    }

    void init();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [loadSuppliers, effectiveBranchId]);

  const reloadSuppliers = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await loadSuppliers();
      setSuppliers(res.rows);
      setKpis(res.kpis);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi đồng bộ dữ liệu nhà cung cấp.");
    } finally {
      setRefreshing(false);
    }
  }, [loadSuppliers]);

  const filterCounts = useMemo(() => {
    let debt = 0;
    let active = 0;
    let inactive = 0;
    for (const s of suppliers) {
      if (s.debt > 0) debt += 1;
      if (s.isActive) active += 1;
      else inactive += 1;
    }
    return { ALL: suppliers.length, DEBT: debt, ACTIVE: active, INACTIVE: inactive };
  }, [suppliers]);

  const filteredSuppliers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return suppliers.filter((s) => {
      if (filterMode === "DEBT" && s.debt <= 0) return false;
      if (filterMode === "ACTIVE" && !s.isActive) return false;
      if (filterMode === "INACTIVE" && s.isActive) return false;
      if (!q) return true;
      const hay = `${s.code} ${s.name} ${s.phone} ${s.email} ${s.taxCode} ${s.address}`.toLowerCase();
      return hay.includes(q);
    });
  }, [suppliers, filterMode, search]);

  function openCreateModal() {
    setEditingSupplier(null);
    setCode(generateSupplierCode());
    setName("");
    setPhone("");
    setEmail("");
    setAddress("");
    setTaxCode("");
    setNote("");
    setIsActive(true);
    setIsGlobal(false);
    setFormError(null);
    setModalMode("create");
  }

  function openEditModal(s: SupplierDto) {
    setEditingSupplier(s);
    setCode(s.code);
    setName(s.name);
    setPhone(s.phone);
    setEmail(s.email);
    setAddress(s.address);
    setTaxCode(s.taxCode);
    setNote(s.note);
    setIsActive(s.isActive);
    setIsGlobal(s.branchId === null);
    setFormError(null);
    setModalMode("edit");
  }

  async function handleSaveSupplier(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!modalMode || saving) return;

    const cleanCode = code.trim();
    const cleanName = name.trim();
    if (!cleanCode) {
      setFormError("Mã nhà cung cấp không được để trống.");
      return;
    }
    if (!cleanName) {
      setFormError("Tên nhà cung cấp không được để trống.");
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      if (modalMode === "create") {
        const payload = {
          action: "create" as const,
          ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
          ...(isHqAdmin ? { isGlobal } : {}),
          code: cleanCode,
          name: cleanName,
          phone: phone.trim() || null,
          email: email.trim() || null,
          address: address.trim() || null,
          taxCode: taxCode.trim() || null,
          note: note.trim() || null,
          isActive: true,
        };
        const res = await fetch(withBranchParam("/api/admin/suppliers"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          setFormError(await extractError(res, "Không thể thêm nhà cung cấp"));
          return;
        }
        setModalMode(null);
        await reloadSuppliers();
        setNotice(`Đã thêm nhà cung cấp "${cleanName}" (${cleanCode}).`);
      } else if (editingSupplier) {
        // Strictly omit `debt` on PATCH (API forbids direct debt mutation)
        const payload = {
          id: editingSupplier.id,
          ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
          code: cleanCode,
          name: cleanName,
          phone: phone.trim() || null,
          email: email.trim() || null,
          address: address.trim() || null,
          taxCode: taxCode.trim() || null,
          note: note.trim() || null,
          isActive,
        };
        const res = await fetch(withBranchParam("/api/admin/suppliers"), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          setFormError(await extractError(res, "Không thể cập nhật nhà cung cấp"));
          return;
        }
        setModalMode(null);
        setEditingSupplier(null);
        await reloadSuppliers();
        setNotice(`Đã cập nhật thông tin nhà cung cấp "${cleanName}".`);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSaving(false);
    }
  }

  function openPayModal(s: SupplierDto) {
    setPayTarget(s);
    setPayAmount(String(s.debt));
    setPayMethod("CASH");
    setPayDate(getVnDateKey());
    setPayNote("");
    setPayError(null);
  }

  async function handleConfirmPay(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!payTarget || payingBusy) return;

    const amountNum = Number(payAmount);
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      setPayError("Số tiền trả nợ phải lớn hơn 0.");
      return;
    }
    if (amountNum > payTarget.debt + 0.001) {
      setPayError("Số tiền trả vượt quá công nợ hiện tại của nhà cung cấp.");
      return;
    }

    setPayingBusy(true);
    setPayError(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/suppliers"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "pay",
          ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
          supplierId: payTarget.id,
          amount: Number(amountNum.toFixed(2)),
          paymentMethod: payMethod,
          createdDate: payDate,
          note: payNote.trim() || null,
        }),
      });
      if (!res.ok) {
        setPayError(await extractError(res, "Không thể thanh toán công nợ NCC"));
        return;
      }
      const data = (await res.json()) as {
        cashEntry?: { code?: string };
      };
      const paidSupplierName = payTarget.name;
      setPayTarget(null);
      await reloadSuppliers();
      setNotice(
        `Đã thanh toán ${formatVnd(amountNum)} cho NCC "${paidSupplierName}"${
          data.cashEntry?.code ? ` · Phiếu chi ${data.cashEntry.code}` : ""
        }.`,
      );
    } catch (err) {
      setPayError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setPayingBusy(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || deletingBusy) return;
    setDeletingBusy(true);
    setError(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/suppliers"), {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: deleteTarget.id }),
      });
      if (!res.ok) {
        setError(await extractError(res, "Không thể xóa/ngừng giao dịch nhà cung cấp"));
        setDeleteTarget(null);
        return;
      }
      const data = (await res.json()) as { message?: string };
      const targetName = deleteTarget.name;
      setDeleteTarget(null);
      await reloadSuppliers();
      setNotice(data.message || `Đã xử lý xóa/ngừng giao dịch NCC "${targetName}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setDeletingBusy(false);
    }
  }

  function exportCsv() {
    const headers = [
      "Mã NCC",
      "Tên NCC",
      "SĐT",
      "Email",
      "MST",
      "Địa chỉ",
      "Tổng nhập (VND)",
      "Đã trả (VND)",
      "Công nợ hiện tại (VND)",
      "Trạng thái",
    ];
    const rows = filteredSuppliers.map((s) => [
      s.code,
      s.name,
      s.phone,
      s.email,
      s.taxCode,
      s.address,
      s.totalPurchased,
      s.totalPaid,
      s.debt,
      s.isActive ? "Đang hoạt động" : "Ngừng giao dịch",
    ]);
    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `nha-cung-cap-cong-no-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${filteredSuppliers.length} nhà cung cấp ra tệp CSV.`);
  }

  async function exportSuppliersExcel() {
    const exportRows = filteredSuppliers.map((s) => ({
      code: s.code,
      name: s.name,
      phone: s.phone,
      email: s.email,
      taxCode: s.taxCode,
      address: s.address,
      totalPurchased: s.totalPurchased,
      totalPaid: s.totalPaid,
      debt: s.debt,
      status: s.isActive ? "Đang hoạt động" : "Ngừng giao dịch",
    }));
    const bytes = await exportWorkbookBuffer({
      sheetName: "Nhà cung cấp",
      columns: [
        { key: "code", header: "Mã NCC", width: 14 },
        { key: "name", header: "Tên nhà cung cấp", width: 26 },
        { key: "phone", header: "Số điện thoại", width: 15 },
        { key: "email", header: "Email", width: 22 },
        { key: "taxCode", header: "Mã số thuế", width: 16 },
        { key: "address", header: "Địa chỉ", width: 26 },
        { key: "totalPurchased", header: "Tổng nhập (VNĐ)", type: "number", width: 18 },
        { key: "totalPaid", header: "Đã trả (VNĐ)", type: "number", width: 18 },
        { key: "debt", header: "Công nợ (VNĐ)", type: "number", width: 18 },
        { key: "status", header: "Trạng thái", width: 16 },
      ],
      rows: exportRows,
    });
    downloadWorkbookBuffer(`nha-cung-cap-${getVnDateKey()}.xlsx`, bytes);
    setNotice(`Đã xuất ${exportRows.length} nhà cung cấp ra tệp Excel.`);
  }

  async function handleImportSuppliers(validRows: SupplierExcelRow[]) {
    let createdCount = 0;
    const errors: string[] = [];
    for (let i = 0; i < validRows.length; i += 1) {
      const row = validRows[i]!;
      const res = await fetch(withBranchParam("/api/admin/suppliers"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          code: row.code.trim(),
          name: row.name.trim(),
          phone: row.phone?.trim() || null,
          email: row.email?.trim() || null,
          taxCode: row.taxCode?.trim() || null,
          address: row.address?.trim() || null,
          note: row.note?.trim() || null,
        }),
      });
      if (!res.ok) {
        errors.push(`Dòng ${i + 1} (${row.code}): ${await extractError(res, "lỗi lưu NCC")}`);
      } else {
        createdCount += 1;
      }
    }
    if (createdCount === 0 && errors.length > 0) {
      throw new Error(errors[0]!);
    }
    await reloadSuppliers();
    const msg =
      errors.length > 0
        ? `Đã nhập ${createdCount} NCC (${errors.length} dòng bỏ qua: ${errors[0]})`
        : `Đã nhập thành công ${createdCount} nhà cung cấp từ Excel.`;
    setNotice(msg);
    return { message: msg };
  }

  const payRemainingPreview = useMemo(() => {
    if (!payTarget) return 0;
    const parsed = toNumber(payAmount, 0);
    return Math.max(0, Number((payTarget.debt - parsed).toFixed(2)));
  }, [payTarget, payAmount]);

  const displayedSuppliers = useMemo(() => {
    if (scopeFilter === "ALL") return filteredSuppliers;
    return filteredSuppliers.filter((s) =>
      scopeFilter === "HQ" ? s.branchId === null : s.branchId !== null,
    );
  }, [filteredSuppliers, scopeFilter]);

  const supplierColumns: KiotColumnDef<SupplierDto>[] = useMemo(
    () => [
      {
        key: "code",
        label: "Mã NCC",
        hideable: false,
        render: (s) => (
          <div>
            <div className="font-mono text-xs font-black text-slate-900">{s.code}</div>
            {s.branchId === null && (
              <span className="mt-0.5 inline-block rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700">
                Toàn hệ thống
              </span>
            )}
          </div>
        ),
      },
      {
        key: "name",
        label: "Tên nhà cung cấp",
        hideable: false,
        render: (s) => (
          <div>
            <div className="font-bold text-slate-900">{s.name}</div>
            {s.address && (
              <div className="text-[11px] font-medium text-slate-500 line-clamp-1">{s.address}</div>
            )}
          </div>
        ),
      },
      {
        key: "contact",
        label: "SĐT / Email",
        render: (s) => (
          <div className="text-xs">
            {s.phone ? (
              <div className="flex items-center gap-1 font-semibold text-slate-700">
                <Phone size={11} className="text-slate-400" />
                <span className="tabular-nums">{s.phone}</span>
              </div>
            ) : null}
            {s.email ? (
              <div className="mt-0.5 flex items-center gap-1 font-medium text-slate-500">
                <Mail size={11} className="text-slate-400" />
                <span>{s.email}</span>
              </div>
            ) : null}
            {!s.phone && !s.email && <span className="text-slate-400">—</span>}
          </div>
        ),
      },
      {
        key: "totalPurchased",
        label: "Tổng nhập",
        align: "right",
        render: (s) => (
          <span className="font-bold tabular-nums text-slate-800">
            {formatVnd(s.totalPurchased)}
          </span>
        ),
      },
      {
        key: "debt",
        label: "Nợ cần trả",
        align: "right",
        render: (s) => (
          <span
            className={`inline-block rounded-md px-2 py-0.5 font-black tabular-nums ${
              s.debt > 0 ? "bg-rose-100 text-rose-800" : "font-semibold text-slate-500"
            }`}
          >
            {formatVnd(s.debt)}
          </span>
        ),
      },
      {
        key: "isActive",
        label: "Trạng thái",
        render: (s) => (
          <span
            className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-bold ${
              s.isActive ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-700"
            }`}
          >
            {s.isActive ? "Đang hoạt động" : "Ngừng giao dịch"}
          </span>
        ),
      },
    ],
    [],
  );

  return (
    <AppShell
      title="Nhà cung cấp & Công nợ"
      subtitle="Quản lý danh mục nhà cung cấp, tổng nhập, tổng trả và công nợ phải trả (TK 331)."
    >
      <KiotWorkspaceLayout<SupplierDto>
        storageKey="admin_suppliers"
        defaultDensity="compact"
        summaryStrip={
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
              <span>
                <span className="text-slate-500">Tổng nhà cung cấp:</span>{" "}
                <strong className="text-slate-900">{kpis.totalSuppliers}</strong>
              </span>
              <span>
                <span className="text-slate-500">Đang hoạt động:</span>{" "}
                <strong className="text-emerald-700">{kpis.activeSuppliers}</strong>
              </span>
              <span>
                <span className="text-slate-500">Tổng nợ phải trả (TK 331):</span>{" "}
                <strong className={kpis.totalDebt > 0 ? "text-rose-700" : "text-slate-900"}>
                  {formatVnd(kpis.totalDebt)}
                </strong>
              </span>
            </div>
            <span className="text-[11px] text-slate-500">
              Bấm dòng NCC để xem lịch sử phiếu chi trả nợ
            </span>
          </div>
        }
        alerts={
          <>
            {error && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800"
              >
                <div className="flex items-center gap-2">
                  <AlertCircle size={16} className="shrink-0" />
                  <span>{error}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setError(null)}
                  className="rounded p-1 text-rose-700 hover:bg-rose-100"
                >
                  <X size={14} />
                </button>
              </div>
            )}
            {notice && (
              <div
                role="status"
                className="flex items-center justify-between rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-xs font-semibold text-[#0066cc]"
              >
                <span>{notice}</span>
                <button
                  type="button"
                  onClick={() => setNotice(null)}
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
                Công nợ &amp; Hoạt động
              </label>
              <div className="space-y-1">
                {(
                  [
                    { id: "ALL", label: "Tất cả" },
                    { id: "DEBT", label: "Còn công nợ" },
                    { id: "ACTIVE", label: "Đang hoạt động" },
                    { id: "INACTIVE", label: "Ngừng giao dịch" },
                  ] as const
                ).map((tab) => {
                  const active = filterMode === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilterMode(tab.id)}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                        active
                          ? "bg-[#0066cc] text-white"
                          : "bg-slate-50 text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span className="tabular-nums opacity-85">{filterCounts[tab.id]}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Phạm vi quản lý</label>
              <select
                value={scopeFilter}
                onChange={(e) => setScopeFilter(e.target.value as "ALL" | "HQ" | "BRANCH")}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800"
              >
                <option value="ALL">Toàn bộ NCC</option>
                <option value="HQ">Nhà cung cấp toàn chuỗi (HQ)</option>
                <option value="BRANCH">Nhà cung cấp riêng chi nhánh</option>
              </select>
            </div>
          </div>
        }
        activeFilterCount={(filterMode !== "ALL" ? 1 : 0) + (scopeFilter !== "ALL" ? 1 : 0)}
        onResetFilters={() => {
          setFilterMode("ALL");
          setScopeFilter("ALL");
          setSearch("");
        }}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Tìm mã NCC, tên nhà cung cấp, SĐT, email, MST..."
        advancedSearch={
          <div className="text-xs text-slate-500">
            Hỗ trợ tìm nhanh theo Mã NCC, Tên nhà cung cấp, Số điện thoại hoặc Mã số thuế.
          </div>
        }
        onRefresh={() => void reloadSuppliers()}
        refreshing={refreshing}
        onCreate={openCreateModal}
        createLabel="Thêm nhà cung cấp"
        onImportExcel={() => setImportOpen(true)}
        onExportExcel={() => void exportSuppliersExcel()}
        onExportCsv={exportCsv}
        columns={supplierColumns}
        rows={displayedSuppliers}
        rowKey={(s) => s.id}
        loading={loading}
        emptyMessage="Chưa có nhà cung cấp nào khớp bộ lọc."
        onRowClick={(s) => setSelectedSupplier(s)}
        renderActions={(s) => {
          const canEditOrDelete = isHqAdmin || s.branchId !== null;
          return (
            <div
              className="flex items-center justify-end gap-1"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                disabled={s.debt <= 0}
                onClick={() => openPayModal(s)}
                title={
                  s.debt > 0 ? "Lập phiếu chi trả nợ NCC" : "Nhà cung cấp không có công nợ"
                }
                className="inline-flex h-7 items-center gap-1 rounded bg-emerald-600 px-2 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
              >
                <Banknote size={12} /> Trả nợ
              </button>
              <button
                type="button"
                disabled={!canEditOrDelete}
                onClick={() => openEditModal(s)}
                title={
                  canEditOrDelete
                    ? "Sửa thông tin NCC"
                    : "Chỉ Quản trị HQ mới được sửa NCC toàn hệ thống"
                }
                className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-40"
              >
                <Pencil size={12} />
              </button>
              <button
                type="button"
                disabled={!canEditOrDelete}
                onClick={() => setDeleteTarget(s)}
                title={
                  canEditOrDelete
                    ? "Xóa hoặc ngừng giao dịch NCC"
                    : "Chỉ Quản trị HQ mới được xóa NCC toàn hệ thống"
                }
                className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-rose-700 hover:border-rose-300 hover:bg-rose-50 disabled:opacity-40"
              >
                <Trash2 size={12} />
              </button>
            </div>
          );
        }}
        detailItem={selectedSupplier}
        onCloseDetail={() => setSelectedSupplier(null)}
        detailTitle={selectedSupplier ? selectedSupplier.name : ""}
        detailSubtitle={
          selectedSupplier
            ? `${selectedSupplier.code} · ${selectedSupplier.isActive ? "Đang hoạt động" : "Ngừng giao dịch"}`
            : ""
        }
        renderDetail={(s) => {
          const payments = s.cashEntries ?? s.recentPayments ?? [];
          return (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div>
                  <div className="text-slate-500">Tổng giá trị nhập</div>
                  <div className="font-bold text-slate-900">{formatVnd(s.totalPurchased)}</div>
                </div>
                <div>
                  <div className="text-slate-500">Công nợ hiện tại (TK 331)</div>
                  <div className="font-black text-rose-700">{formatVnd(s.debt)}</div>
                </div>
                <div>
                  <div className="text-slate-500">Đã trả / Trả hàng</div>
                  <div className="font-semibold text-emerald-700">
                    {formatVnd(s.totalPaid)} · Trả: {formatVnd(s.totalReturned)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Mã số thuế / Chứng từ</div>
                  <div className="font-semibold text-slate-800">
                    {s.taxCode || "—"} · {s.documentCount} phiếu
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-slate-500">Liên hệ &amp; Địa chỉ</div>
                  <div className="font-semibold text-slate-800">
                    {[s.phone, s.email, s.address].filter(Boolean).join(" · ") || "—"}
                  </div>
                </div>
                {s.note && (
                  <div className="col-span-2">
                    <div className="text-slate-500">Ghi chú</div>
                    <div className="font-medium text-slate-800">{s.note}</div>
                  </div>
                )}
              </div>

              <div>
                <h4 className="mb-2 flex items-center gap-1.5 font-bold text-slate-800">
                  <Receipt size={13} className="text-[#0066cc]" />
                  Lịch sử phiếu chi trả nợ gần đây ({payments.length})
                </h4>
                {payments.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-slate-400">
                    Chưa phát sinh phiếu chi thanh toán nào cho nhà cung cấp này.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {payments.map((entry) => (
                      <div
                        key={entry.id}
                        className="flex items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="font-mono font-bold text-slate-800">
                            {entry.code}{" "}
                            <span className="font-sans font-normal text-slate-500">
                              · {entry.createdDate}
                            </span>
                          </div>
                          {entry.note && (
                            <div className="truncate text-[11px] text-slate-500">{entry.note}</div>
                          )}
                        </div>
                        <span className="shrink-0 font-black tabular-nums text-emerald-700">
                          -{formatVnd(entry.amount)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        }}
        detailActions={(s) => (
          <div className="flex flex-wrap gap-2">
            {s.debt > 0 && (
              <button
                type="button"
                onClick={() => openPayModal(s)}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-bold text-white"
              >
                <Banknote size={13} /> Trả nợ NCC
              </button>
            )}
            {(isHqAdmin || s.branchId !== null) && (
              <button
                type="button"
                onClick={() => openEditModal(s)}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#0066cc] px-3 text-xs font-bold text-white"
              >
                <Pencil size={13} /> Chỉnh sửa NCC
              </button>
            )}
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

        {/* KPI Cards */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-600">
              <span>Tổng nhà cung cấp</span>
              <Building2 size={16} className="text-slate-400" />
            </div>
            <div className="mt-2 text-2xl font-black tabular-nums text-slate-900">
              {kpis.totalSuppliers}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-emerald-700">
              <span>Đang hoạt động</span>
              <CheckCircle2 size={16} className="text-emerald-600" />
            </div>
            <div className="mt-2 text-2xl font-black tabular-nums text-emerald-700">
              {kpis.activeSuppliers}
            </div>
          </div>

          <div
            className={`rounded-lg border p-4 shadow-sm ${
              kpis.totalDebt > 0
                ? "border-rose-300 bg-gradient-to-br from-rose-50 to-amber-50/60"
                : "border-slate-200 bg-white"
            }`}
          >
            <div
              className={`flex items-center justify-between text-xs font-bold uppercase tracking-wider ${
                kpis.totalDebt > 0 ? "text-rose-800" : "text-slate-600"
              }`}
            >
              <span>Tổng công nợ phải trả NCC (TK 331)</span>
              <Wallet size={16} className={kpis.totalDebt > 0 ? "text-rose-600" : "text-slate-400"} />
            </div>
            <div
              className={`mt-2 text-2xl font-black tabular-nums ${
                kpis.totalDebt > 0 ? "text-rose-700" : "text-slate-900"
              }`}
            >
              {formatVnd(kpis.totalDebt)}
            </div>
          </div>
        </div>

        {/* Filter & Search Bar */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-3">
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
                placeholder="Tìm mã NCC, tên nhà cung cấp, SĐT, email, mã số thuế..."
                className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: "ALL", label: "Tất cả" },
                  { id: "DEBT", label: "Còn công nợ" },
                  { id: "ACTIVE", label: "Đang hoạt động" },
                  { id: "INACTIVE", label: "Ngừng giao dịch" },
                ] as const
              ).map((tab) => {
                const active = filterMode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilterMode(tab.id)}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold transition ${
                      active
                        ? "bg-[#0066cc] text-white shadow-xs"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-black tabular-nums ${
                        active ? "bg-white/20 text-white" : "bg-white text-slate-700"
                      }`}
                    >
                      {filterCounts[tab.id]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Suppliers Table */}
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                <tr>
                  <th className="w-10 px-3 py-3" />
                  <th className="whitespace-nowrap px-4 py-3 font-black">Mã NCC</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Tên NCC</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">SĐT / Email</th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">MST</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Tổng nhập</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Đã trả</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">
                    Công nợ hiện tại
                  </th>
                  <th className="whitespace-nowrap px-4 py-3 font-black">Trạng thái</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-black">Hành động</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-12 text-center text-slate-600">
                      <span className="inline-flex items-center gap-2 font-semibold">
                        <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                        Đang tải danh mục nhà cung cấp...
                      </span>
                    </td>
                  </tr>
                ) : filteredSuppliers.length === 0 ? (
                  <tr>
                    <td
                      colSpan={10}
                      className="px-4 py-12 text-center text-sm font-semibold text-slate-600"
                    >
                      Chưa có nhà cung cấp nào khớp bộ lọc. Nhấn &quot;Thêm nhà cung cấp&quot; để
                      tạo mới.
                    </td>
                  </tr>
                ) : (
                  filteredSuppliers.map((s) => {
                    const expanded = Boolean(expandedIds[s.id]);
                    const canEditOrDelete = isHqAdmin || s.branchId !== null;
                    const payments = s.cashEntries ?? s.recentPayments ?? [];

                    return (
                      <tr key={s.id} className="align-top hover:bg-blue-50/30">
                        <td className="px-3 py-3.5">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedIds((prev) => ({ ...prev, [s.id]: !prev[s.id] }))
                            }
                            aria-label="Xem lịch sử chi trả nợ NCC"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-[#0066cc]"
                          >
                            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                          </button>
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5">
                          <div className="font-mono text-xs font-black text-slate-900">
                            {s.code}
                          </div>
                          {s.branchId === null && (
                            <span className="mt-0.5 inline-block rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700">
                              Toàn hệ thống
                            </span>
                          )}
                        </td>

                        <td className="px-4 py-3.5">
                          <div className="font-bold text-slate-900">{s.name}</div>
                          {s.address && (
                            <div className="mt-0.5 text-xs font-medium text-slate-500 line-clamp-1">
                              {s.address}
                            </div>
                          )}
                          {expanded && (
                            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <span className="font-black uppercase text-slate-700 inline-flex items-center gap-1.5">
                                  <Receipt size={13} className="text-[#0066cc]" />
                                  Lịch sử phiếu chi trả nợ gần đây ({payments.length})
                                </span>
                                <span className="font-semibold text-slate-600">
                                  {s.documentCount} chứng từ · Trả hàng:{" "}
                                  <strong>{formatVnd(s.totalReturned)}</strong>
                                </span>
                              </div>

                              {s.note && (
                                <div className="rounded bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-100">
                                  <strong>Ghi chú:</strong> {s.note}
                                </div>
                              )}

                              {payments.length === 0 ? (
                                <div className="text-xs font-medium text-slate-500">
                                  Chưa phát sinh phiếu chi thanh toán nào cho nhà cung cấp này.
                                </div>
                              ) : (
                                <div className="space-y-1.5">
                                  {payments.map((entry) => (
                                    <div
                                      key={entry.id}
                                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-100 bg-white px-2.5 py-1.5 text-xs"
                                    >
                                      <div className="min-w-0">
                                        <span className="font-mono font-black text-slate-800">
                                          {entry.code}
                                        </span>{" "}
                                        <span className="text-slate-500">
                                          · {entry.createdDate} · {entry.category}
                                        </span>
                                        {entry.note && (
                                          <div className="truncate text-[11px] text-slate-500">
                                            {entry.note}
                                          </div>
                                        )}
                                      </div>
                                      <span className="shrink-0 font-black tabular-nums text-emerald-700">
                                        -{formatVnd(entry.amount)}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-xs">
                          {s.phone ? (
                            <div className="flex items-center gap-1 font-semibold text-slate-700">
                              <Phone size={12} className="text-slate-400" />
                              <span className="tabular-nums">{s.phone}</span>
                            </div>
                          ) : null}
                          {s.email ? (
                            <div className="mt-0.5 flex items-center gap-1 font-medium text-slate-500">
                              <Mail size={12} className="text-slate-400" />
                              <span>{s.email}</span>
                            </div>
                          ) : null}
                          {!s.phone && !s.email && <span className="text-slate-400">—</span>}
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 font-mono text-xs font-semibold text-slate-700">
                          {s.taxCode || "—"}
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums text-slate-800">
                          {formatVnd(s.totalPurchased)}
                          {s.totalReturned > 0 && (
                            <div className="text-[10px] font-semibold text-slate-500">
                              Trả: -{formatVnd(s.totalReturned)}
                            </div>
                          )}
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums text-emerald-700">
                          {formatVnd(s.totalPaid)}
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-right">
                          <span
                            className={`inline-block rounded-md px-2 py-0.5 font-black tabular-nums ${
                              s.debt > 0
                                ? "bg-rose-100 text-rose-800"
                                : "text-slate-500 font-semibold"
                            }`}
                          >
                            {formatVnd(s.debt)}
                          </span>
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5">
                          <span
                            className={`inline-flex items-center rounded-md px-2.5 py-1 text-xs font-bold ${
                              s.isActive
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-slate-200 text-slate-700"
                            }`}
                          >
                            {s.isActive ? "Đang hoạt động" : "Ngừng giao dịch"}
                          </span>
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={s.debt <= 0}
                              onClick={() => openPayModal(s)}
                              title={
                                s.debt > 0
                                  ? "Lập phiếu chi trả nợ nhà cung cấp"
                                  : "Nhà cung cấp không có công nợ"
                              }
                              className="inline-flex h-8 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                            >
                              <Banknote size={13} />
                              Trả nợ
                            </button>
                            <button
                              type="button"
                              disabled={!canEditOrDelete}
                              onClick={() => openEditModal(s)}
                              title={
                                canEditOrDelete
                                  ? "Sửa thông tin NCC"
                                  : "Chỉ Quản trị HQ mới được sửa NCC toàn hệ thống"
                              }
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-40"
                            >
                              <Pencil size={13} />
                            </button>
                            <button
                              type="button"
                              disabled={!canEditOrDelete}
                              onClick={() => setDeleteTarget(s)}
                              title={
                                canEditOrDelete
                                  ? "Xóa hoặc ngừng giao dịch NCC"
                                  : "Chỉ Quản trị HQ mới được xóa NCC toàn hệ thống"
                              }
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-rose-700 hover:border-rose-300 hover:bg-rose-50 disabled:opacity-40"
                            >
                              <Trash2 size={13} />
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

      {/* ==================== MODAL: CREATE / EDIT SUPPLIER ==================== */}
      {modalMode && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setModalMode(null);
          }}
        >
          <div className="flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <div className="text-xs font-bold uppercase text-[#0066cc]">
                  Danh mục nhà cung cấp
                </div>
                <h2 className="text-lg font-black text-slate-900">
                  {modalMode === "create"
                    ? "Thêm nhà cung cấp mới"
                    : `Cập nhật NCC ${editingSupplier?.code ?? ""}`}
                </h2>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => setModalMode(null)}
                aria-label="Đóng hộp thoại nhà cung cấp"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleSaveSupplier(e)}
              className="flex flex-1 flex-col overflow-hidden"
            >
              <div className="flex-1 overflow-y-auto p-5 space-y-4">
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
                      Mã NCC <span className="text-rose-600">*</span>
                    </label>
                    <input
                      required
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      placeholder="VD: NCC-001"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 font-mono text-sm font-bold outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase text-slate-700">
                      Mã số thuế (MST)
                    </label>
                    <input
                      value={taxCode}
                      onChange={(e) => setTaxCode(e.target.value)}
                      placeholder="VD: 0312345678"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 font-mono text-sm font-semibold outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-bold uppercase text-slate-700">
                      Tên nhà cung cấp <span className="text-rose-600">*</span>
                    </label>
                    <input
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="VD: Công ty TNHH Thực phẩm Sạch Fresh Food"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase text-slate-700">
                      Số điện thoại
                    </label>
                    <input
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="VD: 0901234567"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase text-slate-700">
                      Email
                    </label>
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="orders@supplier.vn"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-bold uppercase text-slate-700">
                      Địa chỉ
                    </label>
                    <input
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder="Số nhà, đường, quận/huyện, tỉnh/thành..."
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-bold uppercase text-slate-700">
                      Ghi chú
                    </label>
                    <textarea
                      rows={2}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="Điều khoản giao hàng, lịch thanh toán công nợ..."
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    />
                  </div>
                </div>

                {modalMode === "create" && isHqAdmin && (
                  <label className="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isGlobal}
                      onChange={(e) => setIsGlobal(e.target.checked)}
                    />
                    Nhà cung cấp dùng chung toàn hệ thống (HQ)
                  </label>
                )}

                {modalMode === "edit" && (
                  <label className="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isActive}
                      onChange={(e) => setIsActive(e.target.checked)}
                    />
                    Đang hoạt động giao dịch
                  </label>
                )}
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setModalMode(null)}
                  className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                >
                  {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                  {modalMode === "create" ? "Tạo nhà cung cấp" : "Lưu thay đổi"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: PAY SUPPLIER DEBT ==================== */}
      {payTarget && (
        <div
          className="fixed inset-0 z-[105] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !payingBusy) setPayTarget(null);
          }}
        >
          <div className="w-full max-w-md overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <div className="text-xs font-bold uppercase text-emerald-700">
                  Phiếu chi trả nợ NCC (Nợ 331)
                </div>
                <h2 className="text-base font-black text-slate-900">
                  {payTarget.code} — {payTarget.name}
                </h2>
              </div>
              <button
                type="button"
                disabled={payingBusy}
                onClick={() => setPayTarget(null)}
                className="inline-flex h-8 w-8 items-center justify-center rounded bg-slate-100 text-slate-700"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={(e) => void handleConfirmPay(e)} className="space-y-4 p-5">
              {payError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                >
                  {payError}
                </div>
              )}

              <div className="flex items-center justify-between rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-3">
                <span className="text-xs font-bold uppercase text-rose-800">
                  Công nợ hiện tại
                </span>
                <span className="text-lg font-black tabular-nums text-rose-700">
                  {formatVnd(payTarget.debt)}
                </span>
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold uppercase text-slate-700">
                    Số tiền trả (VND) <span className="text-rose-600">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setPayAmount(String(payTarget.debt))}
                    className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-black text-emerald-800 hover:bg-emerald-200"
                  >
                    Trả hết ({formatVnd(payTarget.debt)})
                  </button>
                </div>
                <input
                  type="number"
                  required
                  min={1}
                  max={payTarget.debt}
                  step="any"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-right text-sm font-black tabular-nums outline-none focus:border-[#0066cc]"
                />
                <div className="mt-1 flex items-center justify-between text-[11px] font-semibold text-slate-600">
                  <span>Công nợ còn lại sau khi trả:</span>
                  <span
                    className={`font-black tabular-nums ${
                      payRemainingPreview > 0 ? "text-amber-700" : "text-emerald-700"
                    }`}
                  >
                    {formatVnd(payRemainingPreview)}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Phương thức thanh toán
                  </label>
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value as PayMethodValue)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold outline-none focus:border-[#0066cc]"
                  >
                    {PAY_METHOD_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Ngày chi
                  </label>
                  <input
                    type="date"
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-2.5 text-xs font-bold outline-none focus:border-[#0066cc]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase text-slate-700">
                  Ghi chú phiếu chi
                </label>
                <input
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  placeholder="VD: Chuyển khoản thanh toán đợt 1..."
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={payingBusy}
                  onClick={() => setPayTarget(null)}
                  className="h-9 rounded-lg border border-slate-300 px-4 text-xs font-bold text-slate-700"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={payingBusy}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {payingBusy ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Banknote size={14} />
                  )}
                  Xác nhận trả nợ
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: DELETE / DEACTIVATE SUPPLIER ==================== */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-[105] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingBusy) setDeleteTarget(null);
          }}
        >
          <div className="w-full max-w-md overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-black text-slate-900">
                Xác nhận xóa / ngừng giao dịch NCC
              </h2>
            </div>
            <div className="p-5 text-sm text-slate-700 space-y-2">
              <p>
                Bạn muốn xóa nhà cung cấp{" "}
                <strong className="font-black text-slate-900">
                  {deleteTarget.code} — {deleteTarget.name}
                </strong>
                ?
              </p>
              {deleteTarget.debt > 0 ? (
                <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800">
                  Nhà cung cấp này vẫn còn công nợ {formatVnd(deleteTarget.debt)}. Cần thanh toán
                  hết công nợ trước khi xóa.
                </p>
              ) : (
                <p className="text-xs font-medium text-slate-500">
                  Nếu nhà cung cấp đã phát sinh phiếu nhập hoặc phiếu chi, hệ thống sẽ tự động
                  chuyển sang trạng thái <strong>Ngừng giao dịch</strong> để bảo toàn lịch sử đối
                  soát.
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                disabled={deletingBusy}
                onClick={() => setDeleteTarget(null)}
                className="h-9 rounded-lg border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={deletingBusy || deleteTarget.debt > 0}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-4 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {deletingBusy ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Trash2 size={14} />
                )}
                Xác nhận
              </button>
            </div>
          </div>
        </div>
      )}
      <ImportExcelModal<SupplierExcelRow>
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="Nhập nhà cung cấp từ Excel"
        templateFilename="mau-nha-cung-cap.xlsx"
        sheetName="Nhà cung cấp"
        columns={SUPPLIER_EXCEL_COLUMNS}
        exampleRows={[
          {
            code: "NCC-001",
            name: "Công ty Thực phẩm Xanh",
            phone: "0901234567",
            email: "contact@thucphamxanh.vn",
            taxCode: "0312345678",
            address: "123 Lê Lợi, Q.1, TP.HCM",
          },
        ]}
        onCommit={handleImportSuppliers}
      />
    </AppShell>
  );
}
