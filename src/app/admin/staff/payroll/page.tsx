"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  Banknote,
  Calculator,
  CheckCircle2,
  FileSpreadsheet,
  Lock,
  Settings2,
  X,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  downloadWorkbookBuffer,
  exportWorkbookBuffer,
  type ExcelColumnDef,
} from "@/lib/excel";
import { formatVnd, getVnDateKey } from "@/lib/format";

type PayslipDto = {
  id: string;
  userId: string;
  userName: string;
  userPhone: string;
  department: string | null;
  jobTitle: string | null;
  salaryType: string;
  baseSalary: number;
  workUnits: number;
  workedHours: number;
  basePay: number;
  overtimeMinutes: number;
  overtimePay: number;
  commissionPay: number;
  bonus: number;
  latePenalty: number;
  earlyLeavePenalty: number;
  advanceDeduction: number;
  otherDeductions: number;
  netPay: number;
};

type PaysheetDto = {
  id: string;
  code: string;
  name: string;
  periodMonth: number;
  periodYear: number;
  status: string;
  totalAmount: number;
  paidAmount: number;
  slips: PayslipDto[];
};

type StaffSalaryConfig = {
  id: string;
  name: string;
  phone: string;
  role: string;
  baseSalary: number;
  salaryType: "HOURLY" | "SHIFT" | "DAILY" | "MONTHLY";
  attendanceCode: string | null;
  department: string | null;
  jobTitle: string | null;
};

const SALARY_TYPE_LABELS: Record<string, string> = {
  HOURLY: "Theo giờ",
  SHIFT: "Theo ca",
  DAILY: "Theo ngày công",
  MONTHLY: "Theo tháng",
};

export default function AdminStaffPayrollPage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();
  const [tab, setTab] = useState<"paysheets" | "config">("paysheets");
  const [paysheets, setPaysheets] = useState<PaysheetDto[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [staff, setStaff] = useState<StaffSalaryConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Generate modal
  const now = new Date();
  const [genOpen, setGenOpen] = useState(false);
  const [genMonth, setGenMonth] = useState(String(now.getMonth() + 1));
  const [genYear, setGenYear] = useState(String(now.getFullYear()));
  const [generating, setGenerating] = useState(false);

  // Config modal
  const [editEmp, setEditEmp] = useState<StaffSalaryConfig | null>(null);
  const [cfgSalary, setCfgSalary] = useState("0");
  const [cfgType, setCfgType] = useState<"HOURLY" | "SHIFT" | "DAILY" | "MONTHLY">("MONTHLY");
  const [cfgCode, setCfgCode] = useState("");
  const [cfgDept, setCfgDept] = useState("");
  const [cfgTitle, setCfgTitle] = useState("");

  const loadPayroll = useCallback(async () => {
    const res = await fetch(withBranchParam("/api/admin/hr/payroll"), { cache: "no-store" });
    if (!res.ok) throw new Error("Không thể tải dữ liệu bảng lương");
    const data = (await res.json()) as {
      paysheets: PaysheetDto[];
      staff: StaffSalaryConfig[];
    };
    const sheets = data.paysheets ?? [];
    setPaysheets(sheets);
    setStaff(data.staff ?? []);
    if (sheets.length > 0 && !sheets.some((s) => s.id === selectedId)) {
      setSelectedId(sheets[0]!.id);
    }
  }, [selectedId, withBranchParam]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setLoading(true);
      void loadPayroll()
        .then(() => {
          if (active) setError(null);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : "Lỗi tải bảng lương");
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    });
    return () => {
      active = false;
    };
  }, [effectiveBranchId, loadPayroll]);

  const activeSheet = paysheets.find((p) => p.id === selectedId) ?? paysheets[0] ?? null;

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    setGenerating(true);
    try {
      const res = await fetch(withBranchParam("/api/admin/hr/payroll"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          periodMonth: Number(genMonth) || 1,
          periodYear: Number(genYear) || 2026,
        }),
      });
      if (!res.ok) throw new Error("Không thể lập bảng lương tự động");
      const data = (await res.json()) as { paysheet: { id: string; code: string } };
      setGenOpen(false);
      setSelectedId(data.paysheet.id);
      setNotice(`Đã lập bảng lương ${data.paysheet.code} từ dữ liệu chấm công và hoa hồng.`);
      await loadPayroll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi lập bảng lương");
    } finally {
      setGenerating(false);
    }
  }

  async function handleFinalizeOrPay(action: "finalize" | "pay") {
    if (!activeSheet) return;
    try {
      const res = await fetch("/api/admin/hr/payroll", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          paysheetId: activeSheet.id,
          ...(action === "pay" ? { paymentMethod: "TRANSFER" } : {}),
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Thao tác thất bại");
      }
      setNotice(
        action === "pay"
          ? `Đã chi trả ${activeSheet.name} và ghi nhận phiếu chi Sổ quỹ + TK 334.`
          : `Đã chốt ${activeSheet.name}.`,
      );
      await loadPayroll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi cập nhật bảng lương");
    }
  }

  async function handleSaveSalaryConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!editEmp) return;
    try {
      const res = await fetch("/api/admin/hr/payroll", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_salary_config",
          userId: editEmp.id,
          baseSalary: Math.max(0, Math.round(Number(cfgSalary) || 0)),
          salaryType: cfgType,
          attendanceCode: cfgCode.trim() || null,
          department: cfgDept.trim() || null,
          jobTitle: cfgTitle.trim() || null,
        }),
      });
      if (!res.ok) throw new Error("Không thể lưu cấu hình lương");
      setEditEmp(null);
      setNotice(`Đã cập nhật mức lương cho ${editEmp.name}.`);
      await loadPayroll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi lưu cấu hình");
    }
  }

  async function handleExportExcel() {
    if (!activeSheet) return;
    const cols: ExcelColumnDef<PayslipDto>[] = [
      { key: "userName", header: "Nhân viên", width: 22 },
      { key: "salaryType", header: "Hình thức", width: 14 },
      { key: "baseSalary", header: "Mức lương cơ bản", type: "number", width: 18 },
      { key: "workUnits", header: "Ngày công", type: "number", width: 12 },
      { key: "workedHours", header: "Giờ làm", type: "number", width: 12 },
      { key: "basePay", header: "Lương chính", type: "number", width: 18 },
      { key: "overtimePay", header: "Tiền OT", type: "number", width: 16 },
      { key: "commissionPay", header: "Hoa hồng", type: "number", width: 16 },
      { key: "latePenalty", header: "Phạt muộn", type: "number", width: 14 },
      { key: "netPay", header: "Thực lĩnh (VNĐ)", type: "number", width: 20 },
    ];
    const bytes = await exportWorkbookBuffer({
      sheetName: activeSheet.code,
      columns: cols,
      rows: activeSheet.slips,
    });
    downloadWorkbookBuffer(`bang-luong-${activeSheet.code}-${getVnDateKey()}.xlsx`, bytes);
  }

  return (
    <AppShell
      title="Bảng tính lương tự động"
      subtitle="Tổng hợp tự động từ chấm công (giờ/ca/ngày/tháng), phụ cấp OT, hoa hồng bán hàng và chi lương trực tiếp sang Sổ quỹ."
      right={
        <div className="flex items-center gap-2">
          {activeSheet && (
            <button
              type="button"
              onClick={() => void handleExportExcel()}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-bold text-emerald-700"
            >
              <FileSpreadsheet size={15} /> Xuất Excel
            </button>
          )}
          <button
            type="button"
            onClick={() => setGenOpen(true)}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#0066cc] px-4 text-xs font-bold text-white"
          >
            <Calculator size={15} /> Lập bảng lương tháng
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {error && (
          <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800">
            <span className="flex items-center gap-2">
              <AlertCircle size={15} /> {error}
            </span>
            <button type="button" onClick={() => setError(null)}>
              <X size={14} />
            </button>
          </div>
        )}
        {notice && (
          <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800">
            <span className="flex items-center gap-2">
              <CheckCircle2 size={15} /> {notice}
            </span>
            <button type="button" onClick={() => setNotice(null)}>
              <X size={14} />
            </button>
          </div>
        )}

        <div className="flex gap-2 rounded-xl border border-slate-200 bg-white p-1.5 w-fit">
          <button
            type="button"
            onClick={() => setTab("paysheets")}
            className={`rounded-lg px-4 py-1.5 text-xs font-bold ${
              tab === "paysheets" ? "bg-[#0066cc] text-white" : "text-slate-600"
            }`}
          >
            Bảng lương các kỳ ({paysheets.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("config")}
            className={`rounded-lg px-4 py-1.5 text-xs font-bold ${
              tab === "config" ? "bg-[#0066cc] text-white" : "text-slate-600"
            }`}
          >
            Thiết lập lương nhân viên ({staff.length})
          </button>
        </div>

        {tab === "config" ? (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-2xs">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 font-black text-slate-600">
                <tr>
                  <th className="px-4 py-3">Nhân viên</th>
                  <th className="px-4 py-3">Mã chấm công</th>
                  <th className="px-4 py-3">Bộ phận / Chức danh</th>
                  <th className="px-4 py-3">Hình thức tính</th>
                  <th className="px-4 py-3 text-right">Mức lương cơ bản</th>
                  <th className="px-4 py-3 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {staff.map((emp) => (
                  <tr key={emp.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900">{emp.name}</div>
                      <div className="text-[11px] text-slate-500">{emp.phone}</div>
                    </td>
                    <td className="px-4 py-3 font-mono">{emp.attendanceCode || "—"}</td>
                    <td className="px-4 py-3 text-slate-600">
                      {[emp.department, emp.jobTitle].filter(Boolean).join(" · ") || emp.role}
                    </td>
                    <td className="px-4 py-3 font-semibold">
                      {SALARY_TYPE_LABELS[emp.salaryType] ?? emp.salaryType}
                    </td>
                    <td className="px-4 py-3 text-right font-black text-[#0066cc]">
                      {formatVnd(emp.baseSalary)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setEditEmp(emp);
                          setCfgSalary(String(emp.baseSalary));
                          setCfgType(emp.salaryType);
                          setCfgCode(emp.attendanceCode ?? "");
                          setCfgDept(emp.department ?? "");
                          setCfgTitle(emp.jobTitle ?? "");
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-bold hover:border-[#0066cc]"
                      >
                        <Settings2 size={13} /> Cấu hình
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-400">
            Đang tải bảng lương...
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="space-y-2 lg:col-span-4">
              {paysheets.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-400">
                  Chưa có bảng lương nào. Bấm <b>Lập bảng lương tháng</b> để tổng hợp.
                </div>
              ) : (
                paysheets.map((p) => (
                  <div
                    key={p.id}
                    onClick={() => setSelectedId(p.id)}
                    className={`cursor-pointer rounded-2xl border p-4 transition ${
                      activeSheet?.id === p.id
                        ? "border-[#0066cc] bg-blue-50/40"
                        : "border-slate-200 bg-white hover:border-slate-300"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-bold text-[#0066cc]">{p.code}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          p.status === "PAID"
                            ? "bg-emerald-100 text-emerald-800"
                            : p.status === "FINALIZED"
                              ? "bg-blue-100 text-[#0066cc]"
                              : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {p.status === "PAID"
                          ? "Đã chi trả"
                          : p.status === "FINALIZED"
                            ? "Đã chốt"
                            : "Tạm tính"}
                      </span>
                    </div>
                    <div className="mt-1 font-black text-slate-900">{p.name}</div>
                    <div className="mt-1 flex justify-between text-xs text-slate-500">
                      <span>{p.slips.length} nhân viên</span>
                      <span className="font-black text-slate-900">{formatVnd(p.totalAmount)}</span>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs lg:col-span-8">
              {!activeSheet ? (
                <div className="py-12 text-center text-xs text-slate-400">
                  Chọn một kỳ lương để xem chi tiết phiếu lương nhân viên.
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                    <div>
                      <h3 className="text-sm font-black text-slate-900">{activeSheet.name}</h3>
                      <p className="text-xs text-slate-500">
                        Tổng quỹ lương: <b className="text-[#0066cc]">{formatVnd(activeSheet.totalAmount)}</b>
                      </p>
                    </div>
                    <div className="flex gap-2">
                      {activeSheet.status === "DRAFT" && (
                        <button
                          type="button"
                          onClick={() => void handleFinalizeOrPay("finalize")}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 text-xs font-bold text-[#0066cc]"
                        >
                          <Lock size={13} /> Chốt bảng lương
                        </button>
                      )}
                      {activeSheet.status !== "PAID" && (
                        <button
                          type="button"
                          onClick={() => void handleFinalizeOrPay("pay")}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-bold text-white"
                        >
                          <Banknote size={13} /> Chi lương (Sổ quỹ)
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] font-bold text-slate-600">
                        <tr>
                          <th className="px-3 py-2">Nhân viên</th>
                          <th className="px-3 py-2 text-center">Công / Giờ</th>
                          <th className="px-3 py-2 text-right">Lương chính</th>
                          <th className="px-3 py-2 text-right">OT + HH</th>
                          <th className="px-3 py-2 text-right">Phạt / Khấu trừ</th>
                          <th className="px-3 py-2 text-right">Thực lĩnh</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {activeSheet.slips.map((s) => (
                          <tr key={s.id}>
                            <td className="px-3 py-2">
                              <div className="font-bold text-slate-900">{s.userName}</div>
                              <div className="text-[10px] text-slate-500">
                                {SALARY_TYPE_LABELS[s.salaryType] ?? s.salaryType} ·{" "}
                                {formatVnd(s.baseSalary)}
                              </div>
                            </td>
                            <td className="px-3 py-2 text-center">
                              {s.workUnits}c / {s.workedHours}h
                            </td>
                            <td className="px-3 py-2 text-right">{formatVnd(s.basePay)}</td>
                            <td className="px-3 py-2 text-right text-emerald-700">
                              +{formatVnd(s.overtimePay + s.commissionPay + s.bonus)}
                            </td>
                            <td className="px-3 py-2 text-right text-rose-600">
                              -{formatVnd(s.latePenalty + s.earlyLeavePenalty + s.advanceDeduction + s.otherDeductions)}
                            </td>
                            <td className="px-3 py-2 text-right font-black text-slate-900">
                              {formatVnd(s.netPay)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {genOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl text-xs">
            <h3 className="text-sm font-black text-slate-900">Lập bảng lương tự động</h3>
            <form onSubmit={(e) => void handleGenerate(e)} className="mt-3 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Tháng</label>
                  <input
                    type="number"
                    min={1}
                    max={12}
                    value={genMonth}
                    onChange={(e) => setGenMonth(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Năm</label>
                  <input
                    type="number"
                    min={2020}
                    max={2100}
                    value={genYear}
                    onChange={(e) => setGenYear(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setGenOpen(false)}
                  className="h-9 rounded-xl border border-slate-200 px-4 font-bold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={generating}
                  className="h-9 rounded-xl bg-[#0066cc] px-4 font-bold text-white"
                >
                  {generating ? "Đang tính..." : "Tính & Lập bảng lương"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editEmp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl text-xs">
            <h3 className="text-sm font-black text-slate-900">Cấu hình lương — {editEmp.name}</h3>
            <form onSubmit={(e) => void handleSaveSalaryConfig(e)} className="mt-3 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Hình thức tính</label>
                  <select
                    value={cfgType}
                    onChange={(e) =>
                      setCfgType(e.target.value as "HOURLY" | "SHIFT" | "DAILY" | "MONTHLY")
                    }
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm"
                  >
                    <option value="MONTHLY">Theo tháng</option>
                    <option value="DAILY">Theo ngày công</option>
                    <option value="SHIFT">Theo ca</option>
                    <option value="HOURLY">Theo giờ</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Mức lương (VNĐ)</label>
                  <input
                    type="number"
                    min={0}
                    value={cfgSalary}
                    onChange={(e) => setCfgSalary(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Mã chấm công</label>
                  <input
                    value={cfgCode}
                    onChange={(e) => setCfgCode(e.target.value)}
                    placeholder="NV001"
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Bộ phận</label>
                  <input
                    value={cfgDept}
                    onChange={(e) => setCfgDept(e.target.value)}
                    placeholder="Bếp / Phục vụ / Thu ngân"
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Chức danh</label>
                <input
                  value={cfgTitle}
                  onChange={(e) => setCfgTitle(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditEmp(null)}
                  className="h-9 rounded-xl border border-slate-200 px-4 font-bold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="h-9 rounded-xl bg-[#0066cc] px-4 font-bold text-white"
                >
                  Lưu cấu hình
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
