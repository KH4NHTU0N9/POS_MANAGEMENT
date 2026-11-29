"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FileSpreadsheet,
  Plus,
  QrCode,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { ImportExcelModal } from "@/components/admin/ImportExcelModal";
import {
  downloadWorkbookBuffer,
  exportWorkbookBuffer,
  type ExcelColumnDef,
} from "@/lib/excel";
import { getVnDateKey } from "@/lib/format";

type ShiftTemplate = {
  id: string;
  name: string;
  startTime: string;
  endTime: string;
  standardWorkUnits: number;
  graceLateMinutes: number;
  color: string | null;
};

type ScheduleRow = {
  id: string;
  userId: string;
  userName: string;
  userPhone: string;
  workDate: string;
  shiftName: string;
  startTime: string;
  endTime: string;
  status: string;
  color: string;
  note: string | null;
};

type StaffOption = {
  id: string;
  name: string;
  phone: string;
  attendanceCode: string | null;
  department: string | null;
  jobTitle: string | null;
  role: string;
};

type ScheduleExcelRow = {
  phone?: string;
  attendanceCode?: string;
  workDate: string;
  shiftName: string;
  startTime: string;
  endTime: string;
  note?: string;
};

const SCHEDULE_EXCEL_COLS: readonly ExcelColumnDef<ScheduleExcelRow>[] = [
  { key: "phone", header: "Số điện thoại", width: 16 },
  { key: "attendanceCode", header: "Mã chấm công", width: 16 },
  { key: "workDate", header: "Ngày làm (YYYY-MM-DD)", required: true, width: 18 },
  { key: "shiftName", header: "Tên ca", required: true, width: 18 },
  { key: "startTime", header: "Giờ vào (HH:mm)", required: true, width: 14 },
  { key: "endTime", header: "Giờ ra (HH:mm)", required: true, width: 14 },
  { key: "note", header: "Ghi chú", width: 24 },
];

function getWeekStartStr(anchorDateStr: string): string {
  const d = new Date(`${anchorDateStr}T00:00:00Z`);
  const day = d.getUTCDay(); // 0 Sun .. 6 Sat
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

function addDays(dateStr: string, offset: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

const DAY_LABELS = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];

export default function AdminStaffSchedulePage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [weekStart, setWeekStart] = useState(() => getWeekStartStr(getVnDateKey()));
  const [templates, setTemplates] = useState<ShiftTemplate[]>([]);
  const [schedules, setSchedules] = useState<ScheduleRow[]>([]);
  const [staff, setStaff] = useState<StaffOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Assign shift modal
  const [assignModal, setAssignModal] = useState<{
    userId: string;
    userName: string;
    workDate: string;
  } | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [customShiftName, setCustomShiftName] = useState("Ca sáng");
  const [customStart, setCustomStart] = useState("08:00");
  const [customEnd, setCustomEnd] = useState("16:00");
  const [saving, setSaving] = useState(false);

  // Template modal
  const [tplOpen, setTplOpen] = useState(false);
  const [tplName, setTplName] = useState("");
  const [tplStart, setTplStart] = useState("08:00");
  const [tplEnd, setTplEnd] = useState("16:00");
  const [tplColor, setTplColor] = useState("#0066cc");

  const [importOpen, setImportOpen] = useState(false);

  const weekDays = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
    [weekStart],
  );

  const loadSchedule = useCallback(async () => {
    const from = weekStart;
    const to = addDays(weekStart, 6);
    const res = await fetch(withBranchParam(`/api/admin/hr/schedules?from=${from}&to=${to}`), {
      cache: "no-store",
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || "Không thể tải lịch làm việc");
    }
    const data = (await res.json()) as {
      templates: ShiftTemplate[];
      schedules: ScheduleRow[];
      staff: StaffOption[];
    };
    setTemplates(data.templates ?? []);
    setSchedules(data.schedules ?? []);
    setStaff(data.staff ?? []);
  }, [weekStart, withBranchParam]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setLoading(true);
      void loadSchedule()
        .then(() => {
          if (active) setError(null);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : "Lỗi tải lịch");
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    });
    return () => {
      active = false;
    };
  }, [effectiveBranchId, loadSchedule]);

  async function handleAssignShift(e: React.FormEvent) {
    e.preventDefault();
    if (!assignModal) return;
    setSaving(true);
    try {
      const res = await fetch(withBranchParam("/api/admin/hr/schedules"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "schedule",
          userId: assignModal.userId,
          shiftTemplateId: selectedTemplateId || null,
          workDate: assignModal.workDate,
          shiftName: customShiftName.trim(),
          startTime: customStart,
          endTime: customEnd,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Không thể xếp ca");
      }
      setAssignModal(null);
      setNotice(`Đã xếp ca ${customShiftName} cho ${assignModal.userName}.`);
      await loadSchedule();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi xếp ca");
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateTemplate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch(withBranchParam("/api/admin/hr/schedules"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "template",
          name: tplName.trim(),
          startTime: tplStart,
          endTime: tplEnd,
          color: tplColor,
        }),
      });
      if (!res.ok) throw new Error("Không thể tạo ca mẫu");
      setTplOpen(false);
      setTplName("");
      setNotice("Đã thêm ca làm việc mẫu.");
      await loadSchedule();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi tạo ca mẫu");
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteSchedule(id: string) {
    try {
      const res = await fetch(`/api/admin/hr/schedules?id=${encodeURIComponent(id)}&kind=schedule`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Không thể xóa ca");
      await loadSchedule();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi xóa ca");
    }
  }

  async function handleExportExcel() {
    const cols: ExcelColumnDef<ScheduleRow>[] = [
      { key: "userName", header: "Nhân viên", width: 22 },
      { key: "userPhone", header: "Số điện thoại", width: 16 },
      { key: "workDate", header: "Ngày làm", width: 14 },
      { key: "shiftName", header: "Ca làm việc", width: 18 },
      { key: "startTime", header: "Giờ vào", width: 12 },
      { key: "endTime", header: "Giờ ra", width: 12 },
      { key: "status", header: "Trạng thái", width: 14 },
    ];
    const bytes = await exportWorkbookBuffer({
      sheetName: "Lịch làm việc",
      columns: cols,
      rows: schedules,
    });
    downloadWorkbookBuffer(`lich-lam-viec-${weekStart}.xlsx`, bytes);
    setNotice(`Đã xuất ${schedules.length} ca làm việc tuần ra Excel.`);
  }

  async function handleImportExcel(validRows: ScheduleExcelRow[]) {
    const res = await fetch(withBranchParam("/api/admin/hr/schedules"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "import_schedules",
        rows: validRows,
      }),
    });
    if (!res.ok) throw new Error("Lỗi nhập lịch làm việc");
    const data = (await res.json()) as { createdCount?: number };
    await loadSchedule();
    const msg = `Đã nhập ${data.createdCount ?? 0} ca làm việc.`;
    setNotice(msg);
    return { message: msg };
  }

  return (
    <AppShell
      title="Lịch làm việc & Phân ca"
      subtitle="Xếp lịch làm việc theo tuần cho từng nhân viên, quản lý ca mẫu và đồng bộ với máy/QR chấm công."
      right={
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/attendance-kiosk"
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-[#0066cc] hover:bg-blue-50"
          >
            <QrCode size={15} /> Mở Kiosk chấm công QR
          </Link>
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700"
          >
            <Upload size={14} /> Nhập Excel
          </button>
          <button
            type="button"
            onClick={() => void handleExportExcel()}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-bold text-emerald-700"
          >
            <FileSpreadsheet size={14} /> Xuất Excel
          </button>
          <button
            type="button"
            onClick={() => setTplOpen(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0066cc] px-3.5 text-xs font-bold text-white"
          >
            <Plus size={14} /> Thêm ca mẫu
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

        {/* Shift Templates Strip + Week Nav */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-slate-500">Ca mẫu:</span>
            {templates.length === 0 ? (
              <span className="text-xs text-slate-400">Chưa có ca mẫu (bấm Thêm ca mẫu)</span>
            ) : (
              templates.map((t) => (
                <span
                  key={t.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-800"
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: t.color || "#0066cc" }}
                  />
                  {t.name} ({t.startTime}–{t.endTime})
                </span>
              ))
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setWeekStart((w) => addDays(w, -7))}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50"
            >
              <ChevronLeft size={16} />
            </button>
            <div className="flex items-center gap-1.5 text-xs font-black text-slate-800">
              <CalendarClock size={15} className="text-[#0066cc]" />
              <span>
                {weekStart} → {addDays(weekStart, 6)}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setWeekStart((w) => addDays(w, 7))}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>

        {/* Weekly Grid */}
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-2xs">
          <table className="min-w-[920px] w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-left">
                <th className="w-52 px-4 py-3 font-black text-slate-700">Nhân viên</th>
                {weekDays.map((day, idx) => (
                  <th key={day} className="px-2.5 py-3 text-center font-black text-slate-700">
                    <div>{DAY_LABELS[idx]}</div>
                    <div className="text-[11px] font-medium text-slate-500">{day.slice(5)}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-400">
                    Đang tải lịch làm việc...
                  </td>
                </tr>
              ) : staff.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-400">
                    Chưa có nhân viên hoạt động trong chi nhánh.
                  </td>
                </tr>
              ) : (
                staff.map((emp) => (
                  <tr key={emp.id} className="hover:bg-slate-50/50">
                    <td className="px-4 py-3 align-top">
                      <div className="font-bold text-slate-900">{emp.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {emp.jobTitle || emp.role}
                        {emp.attendanceCode ? ` · Mã CC: ${emp.attendanceCode}` : ""}
                      </div>
                    </td>
                    {weekDays.map((day) => {
                      const cellShifts = schedules.filter(
                        (s) => s.userId === emp.id && s.workDate === day,
                      );
                      return (
                        <td key={day} className="border-l border-slate-100 p-1.5 align-top">
                          <div className="space-y-1">
                            {cellShifts.map((s) => (
                              <div
                                key={s.id}
                                className="group relative rounded-lg border border-blue-200 bg-blue-50/70 px-2 py-1.5 text-[11px]"
                              >
                                <div className="font-bold text-[#0066cc]">{s.shiftName}</div>
                                <div className="flex items-center gap-1 text-[10px] text-slate-600">
                                  <Clock3 size={10} /> {s.startTime}–{s.endTime}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteSchedule(s.id)}
                                  className="absolute right-1 top-1 hidden rounded p-0.5 text-rose-500 hover:bg-rose-100 group-hover:block"
                                  title="Xóa ca"
                                >
                                  <Trash2 size={11} />
                                </button>
                              </div>
                            ))}
                            <button
                              type="button"
                              onClick={() => {
                                const firstTpl = templates[0];
                                setAssignModal({
                                  userId: emp.id,
                                  userName: emp.name,
                                  workDate: day,
                                });
                                setSelectedTemplateId(firstTpl?.id ?? "");
                                setCustomShiftName(firstTpl?.name ?? "Ca sáng");
                                setCustomStart(firstTpl?.startTime ?? "08:00");
                                setCustomEnd(firstTpl?.endTime ?? "16:00");
                              }}
                              className="flex h-7 w-full items-center justify-center rounded-lg border border-dashed border-slate-200 text-slate-400 hover:border-[#0066cc] hover:text-[#0066cc]"
                              title="Xếp ca"
                            >
                              <Plus size={13} />
                            </button>
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Assign Shift Modal */}
      {assignModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl text-xs">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-black text-slate-900">
                Xếp ca cho {assignModal.userName} ({assignModal.workDate})
              </h3>
              <button type="button" onClick={() => setAssignModal(null)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={(e) => void handleAssignShift(e)} className="mt-3 space-y-3">
              {templates.length > 0 && (
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Chọn từ ca mẫu</label>
                  <select
                    value={selectedTemplateId}
                    onChange={(e) => {
                      const tpl = templates.find((t) => t.id === e.target.value);
                      setSelectedTemplateId(e.target.value);
                      if (tpl) {
                        setCustomShiftName(tpl.name);
                        setCustomStart(tpl.startTime);
                        setCustomEnd(tpl.endTime);
                      }
                    }}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm"
                  >
                    <option value="">-- Nhập ca tùy chỉnh --</option>
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.startTime}–{t.endTime})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="mb-1 block font-bold text-slate-700">Tên ca</label>
                <input
                  required
                  value={customShiftName}
                  onChange={(e) => setCustomShiftName(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Giờ bắt đầu</label>
                  <input
                    type="time"
                    required
                    value={customStart}
                    onChange={(e) => setCustomStart(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Giờ kết thúc</label>
                  <input
                    type="time"
                    required
                    value={customEnd}
                    onChange={(e) => setCustomEnd(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAssignModal(null)}
                  className="h-9 rounded-xl border border-slate-200 px-4 font-bold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 rounded-xl bg-[#0066cc] px-4 font-bold text-white"
                >
                  {saving ? "Đang xếp..." : "Lưu phân ca"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Template Modal */}
      {tplOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl text-xs">
            <h3 className="text-sm font-black text-slate-900">Tạo ca làm việc mẫu</h3>
            <form onSubmit={(e) => void handleCreateTemplate(e)} className="mt-3 space-y-3">
              <div>
                <label className="mb-1 block font-bold text-slate-700">Tên ca</label>
                <input
                  required
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  placeholder="Ca sáng / Ca chiều / Ca gãy"
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Giờ vào</label>
                  <input
                    type="time"
                    required
                    value={tplStart}
                    onChange={(e) => setTplStart(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Giờ ra</label>
                  <input
                    type="time"
                    required
                    value={tplEnd}
                    onChange={(e) => setTplEnd(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Màu nhãn</label>
                <input
                  type="color"
                  value={tplColor}
                  onChange={(e) => setTplColor(e.target.value)}
                  className="h-9 w-16 rounded border border-slate-200"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setTplOpen(false)}
                  className="h-9 rounded-xl border border-slate-200 px-4 font-bold"
                >
                  Đóng
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 rounded-xl bg-[#0066cc] px-4 font-bold text-white"
                >
                  Tạo ca mẫu
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ImportExcelModal<ScheduleExcelRow>
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="Nhập lịch làm việc từ Excel"
        templateFilename="mau-lich-lam-viec.xlsx"
        sheetName="Lịch làm việc"
        columns={SCHEDULE_EXCEL_COLS}
        exampleRows={[
          {
            phone: "0900000001",
            workDate: weekStart,
            shiftName: "Ca sáng",
            startTime: "08:00",
            endTime: "16:00",
          },
        ]}
        onCommit={handleImportExcel}
      />
    </AppShell>
  );
}
