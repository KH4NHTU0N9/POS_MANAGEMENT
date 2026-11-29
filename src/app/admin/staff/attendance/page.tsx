"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, Clock3, QrCode, X } from "lucide-react";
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
import { formatVnd, getVnDateKey } from "@/lib/format";

type AttendanceRow = {
  id: string;
  userId: string;
  userName: string;
  userPhone: string;
  attendanceCode: string | null;
  shiftName: string;
  workDate: string;
  checkInAt: string | null;
  checkOutAt: string | null;
  method: string;
  status: string;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  overtimeMinutes: number;
  workUnits: number;
  penaltyAmount: number;
  overtimePay: number;
  note: string | null;
};

type AttendanceSummary = {
  totalLogs: number;
  presentCount: number;
  lateCount: number;
  halfDayCount: number;
  totalOvertimeMinutes: number;
  totalPenaltyAmount: number;
};

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  PRESENT: { label: "Đúng giờ", cls: "bg-emerald-100 text-emerald-800" },
  LATE: { label: "Đi muộn", cls: "bg-amber-100 text-amber-800" },
  EARLY_LEAVE: { label: "Về sớm", cls: "bg-amber-100 text-amber-800" },
  LATE_AND_EARLY: { label: "Muộn & Về sớm", cls: "bg-rose-100 text-rose-800" },
  HALF_DAY: { label: "Nửa ngày (0.5)", cls: "bg-sky-100 text-sky-800" },
  ABSENT: { label: "Nghỉ làm", cls: "bg-rose-100 text-rose-700" },
  ON_LEAVE: { label: "Nghỉ phép", cls: "bg-slate-200 text-slate-700" },
};

export default function AdminStaffAttendancePage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [rows, setRows] = useState<AttendanceRow[]>([]);
  const [staff, setStaff] = useState<Array<{ id: string; name: string; phone: string }>>([]);
  const [summary, setSummary] = useState<AttendanceSummary>({
    totalLogs: 0,
    presentCount: 0,
    lateCount: 0,
    halfDayCount: 0,
    totalOvertimeMinutes: 0,
    totalPenaltyAmount: 0,
  });

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [fromDate, setFromDate] = useState(`${getVnDateKey().slice(0, 7)}-01`);
  const [toDate, setToDate] = useState(getVnDateKey());

  // Manual entry modal
  const [createOpen, setCreateOpen] = useState(false);
  const [formUserId, setFormUserId] = useState("");
  const [formWorkDate, setFormWorkDate] = useState(getVnDateKey());
  const [formCheckIn, setFormCheckIn] = useState("08:00");
  const [formCheckOut, setFormCheckOut] = useState("16:00");
  const [formHalfDay, setFormHalfDay] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(async () => {
    const qs = new URLSearchParams({ from: fromDate, to: toDate });
    if (statusFilter !== "ALL") qs.set("status", statusFilter);
    const res = await fetch(withBranchParam(`/api/admin/hr/attendance?${qs.toString()}`), {
      cache: "no-store",
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || "Không thể tải bảng chấm công");
    }
    const data = (await res.json()) as {
      rows: AttendanceRow[];
      staff: Array<{ id: string; name: string; phone: string }>;
      summary: AttendanceSummary;
    };
    setRows(data.rows ?? []);
    setStaff(data.staff ?? []);
    if (!formUserId && data.staff?.[0]?.id) setFormUserId(data.staff[0].id);
    if (data.summary) setSummary(data.summary);
  }, [formUserId, fromDate, statusFilter, toDate, withBranchParam]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setLoading(true);
      void loadData()
        .then(() => {
          if (active) setError(null);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : "Lỗi tải chấm công");
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    });
    return () => {
      active = false;
    };
  }, [effectiveBranchId, loadData]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.userName.toLowerCase().includes(q) ||
        r.userPhone.toLowerCase().includes(q) ||
        (r.attendanceCode ?? "").toLowerCase().includes(q),
    );
  }, [rows, search]);

  async function handleToggleHalfDay(row: AttendanceRow) {
    const nextUnits = row.workUnits === 0.5 ? 1 : 0.5;
    const nextStatus = nextUnits === 0.5 ? "HALF_DAY" : "PRESENT";
    try {
      const res = await fetch("/api/admin/hr/attendance", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: row.id,
          workUnits: nextUnits,
          status: nextStatus,
        }),
      });
      if (!res.ok) throw new Error("Không thể cập nhật nửa ngày công");
      setNotice(`Đã cập nhật ${row.userName} ngày ${row.workDate} thành ${nextUnits} công.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi cập nhật");
    }
  }

  async function handleManualCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch(withBranchParam("/api/admin/hr/attendance"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: formUserId,
          workDate: formWorkDate,
          checkInAt: new Date(`${formWorkDate}T${formCheckIn}:00+07:00`).toISOString(),
          checkOutAt: new Date(`${formWorkDate}T${formCheckOut}:00+07:00`).toISOString(),
          forceHalfDay: formHalfDay,
          method: "MANUAL",
        }),
      });
      if (!res.ok) throw new Error("Không thể ghi nhận chấm công");
      setCreateOpen(false);
      setNotice("Đã ghi nhận chấm công thủ công.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi tạo bản ghi chấm công");
    } finally {
      setSaving(false);
    }
  }

  async function handleExportExcel() {
    const cols: ExcelColumnDef<AttendanceRow>[] = [
      { key: "workDate", header: "Ngày", width: 14 },
      { key: "userName", header: "Nhân viên", width: 22 },
      { key: "shiftName", header: "Ca", width: 16 },
      { key: "method", header: "Hình thức", width: 12 },
      { key: "status", header: "Trạng thái", width: 16 },
      { key: "workUnits", header: "Số công", type: "number", width: 12 },
      { key: "lateMinutes", header: "Đi muộn (phút)", type: "integer", width: 14 },
      { key: "overtimeMinutes", header: "OT (phút)", type: "integer", width: 12 },
      { key: "penaltyAmount", header: "Phạt (VNĐ)", type: "number", width: 16 },
      { key: "overtimePay", header: "Tiền OT (VNĐ)", type: "number", width: 16 },
    ];
    const bytes = await exportWorkbookBuffer({
      sheetName: "Bảng chấm công",
      columns: cols,
      rows: filteredRows,
    });
    downloadWorkbookBuffer(`bang-cham-cong-${getVnDateKey()}.xlsx`, bytes);
  }

  function handleExportCsv() {
    const csv = buildCsv(
      ["Ngày", "Nhân viên", "Ca", "Hình thức", "Trạng thái", "Số công", "Muộn (p)", "OT (p)", "Phạt", "Tiền OT"],
      filteredRows.map((r) => [
        r.workDate,
        r.userName,
        r.shiftName,
        r.method,
        r.status,
        r.workUnits,
        r.lateMinutes,
        r.overtimeMinutes,
        r.penaltyAmount,
        r.overtimePay,
      ]),
    );
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `cham-cong-${getVnDateKey()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const columns: KiotColumnDef<AttendanceRow>[] = useMemo(
    () => [
      {
        key: "workDate",
        label: "Ngày / Ca",
        hideable: false,
        render: (r) => (
          <div>
            <div className="font-bold text-slate-900">{r.workDate}</div>
            <div className="text-[11px] text-slate-500">
              {r.shiftName} · {r.method}
            </div>
          </div>
        ),
      },
      {
        key: "userName",
        label: "Nhân viên",
        render: (r) => (
          <div>
            <div className="font-bold text-slate-900">{r.userName}</div>
            <div className="text-[11px] text-slate-500">{r.userPhone}</div>
          </div>
        ),
      },
      {
        key: "checkInAt",
        label: "Giờ vào / ra",
        render: (r) => (
          <div className="font-mono text-xs">
            <span>{r.checkInAt ? new Date(r.checkInAt).toLocaleTimeString("vi-VN") : "—"}</span>
            {" → "}
            <span>{r.checkOutAt ? new Date(r.checkOutAt).toLocaleTimeString("vi-VN") : "—"}</span>
          </div>
        ),
      },
      {
        key: "workUnits",
        label: "Công",
        align: "center",
        render: (r) => <span className="font-black text-[#0066cc]">{r.workUnits}</span>,
      },
      {
        key: "lateMinutes",
        label: "Muộn / OT",
        align: "center",
        render: (r) => (
          <div className="text-[11px]">
            {r.lateMinutes > 0 && <span className="text-rose-600">Muộn {r.lateMinutes}p </span>}
            {r.overtimeMinutes > 0 && (
              <span className="text-emerald-700">OT {r.overtimeMinutes}p</span>
            )}
            {r.lateMinutes === 0 && r.overtimeMinutes === 0 && "—"}
          </div>
        ),
      },
      {
        key: "penaltyAmount",
        label: "Phạt / Phụ cấp OT",
        align: "right",
        render: (r) => (
          <div className="text-xs">
            {r.penaltyAmount > 0 && (
              <div className="text-rose-600">-{formatVnd(r.penaltyAmount)}</div>
            )}
            {r.overtimePay > 0 && (
              <div className="text-emerald-700">+{formatVnd(r.overtimePay)}</div>
            )}
            {r.penaltyAmount === 0 && r.overtimePay === 0 && "—"}
          </div>
        ),
      },
      {
        key: "status",
        label: "Trạng thái",
        render: (r) => {
          const meta = STATUS_BADGE[r.status] ?? {
            label: r.status,
            cls: "bg-slate-100 text-slate-700",
          };
          return (
            <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${meta.cls}`}>
              {meta.label}
            </span>
          );
        },
      },
    ],
    [],
  );

  return (
    <AppShell
      title="Bảng chấm công"
      subtitle="Theo dõi chấm công QR/PIN/vân tay, tự động tính đi muộn/về sớm, làm thêm giờ OT và chấm công nửa ngày."
    >
      <KiotWorkspaceLayout<AttendanceRow>
        storageKey="admin_hr_attendance"
        kpiStrip={
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs text-slate-500 font-semibold">Tổng lượt công</div>
              <div className="mt-1 text-xl font-black text-slate-900">{summary.totalLogs}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs text-slate-500 font-semibold">Đúng giờ</div>
              <div className="mt-1 text-xl font-black text-emerald-700">{summary.presentCount}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs text-slate-500 font-semibold">Đi muộn / Về sớm</div>
              <div className="mt-1 text-xl font-black text-amber-600">{summary.lateCount}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs text-slate-500 font-semibold">Chấm nửa ngày</div>
              <div className="mt-1 text-xl font-black text-sky-700">{summary.halfDayCount}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs text-slate-500 font-semibold">Tổng phút OT</div>
              <div className="mt-1 text-xl font-black text-[#0066cc]">
                {summary.totalOvertimeMinutes}p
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
              <label className="mb-1 block text-xs font-bold text-slate-700">Từ ngày</label>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Đến ngày</label>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Trạng thái</label>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
              >
                <option value="ALL">Tất cả</option>
                <option value="PRESENT">Đúng giờ</option>
                <option value="LATE">Đi muộn</option>
                <option value="EARLY_LEAVE">Về sớm</option>
                <option value="HALF_DAY">Nửa ngày</option>
                <option value="ABSENT">Nghỉ làm</option>
              </select>
            </div>
          </div>
        }
        activeFilterCount={statusFilter !== "ALL" ? 1 : 0}
        onResetFilters={() => {
          setStatusFilter("ALL");
          setSearch("");
        }}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Tìm nhân viên, SĐT, mã chấm công..."
        onRefresh={() => {
          setRefreshing(true);
          void loadData().finally(() => setRefreshing(false));
        }}
        refreshing={refreshing}
        onCreate={() => setCreateOpen(true)}
        createLabel="Chấm công thủ công"
        onExportExcel={() => void handleExportExcel()}
        onExportCsv={handleExportCsv}
        extraActions={
          <Link
            href="/attendance-kiosk"
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3 text-xs font-bold text-[#0066cc]"
          >
            <QrCode size={14} /> Kiosk QR
          </Link>
        }
        columns={columns}
        rows={filteredRows}
        rowKey={(r) => r.id}
        loading={loading}
        emptyMessage="Chưa có dữ liệu chấm công trong kỳ."
        renderActions={(r) => (
          <button
            type="button"
            onClick={() => void handleToggleHalfDay(r)}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-bold text-slate-700 hover:border-[#0066cc] hover:text-[#0066cc]"
          >
            {r.workUnits === 0.5 ? "Đổi 1.0 công" : "Đặt 0.5 công"}
          </button>
        )}
      />

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl text-xs">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="flex items-center gap-2 text-sm font-black text-slate-900">
                <Clock3 size={16} className="text-[#0066cc]" /> Ghi nhận chấm công
              </h3>
              <button type="button" onClick={() => setCreateOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={(e) => void handleManualCreate(e)} className="mt-3 space-y-3">
              <div>
                <label className="mb-1 block font-bold text-slate-700">Nhân viên</label>
                <select
                  value={formUserId}
                  onChange={(e) => setFormUserId(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm"
                >
                  {staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.phone})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Ngày làm việc</label>
                <input
                  type="date"
                  value={formWorkDate}
                  onChange={(e) => setFormWorkDate(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Giờ vào</label>
                  <input
                    type="time"
                    value={formCheckIn}
                    onChange={(e) => setFormCheckIn(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Giờ ra</label>
                  <input
                    type="time"
                    value={formCheckOut}
                    onChange={(e) => setFormCheckOut(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 font-semibold">
                <input
                  type="checkbox"
                  checked={formHalfDay}
                  onChange={(e) => setFormHalfDay(e.target.checked)}
                />
                <span>Chấm công nửa ngày (0.5 công)</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="h-9 rounded-xl border border-slate-200 px-4 font-bold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 rounded-xl bg-[#0066cc] px-4 font-bold text-white"
                >
                  {saving ? "Đang lưu..." : "Lưu chấm công"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
