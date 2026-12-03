"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Bell,
  CalendarClock,
  CheckCircle2,
  Clock3,
  Coins,
  DollarSign,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";

type StaffSettingsTab = "shifts" | "attendance" | "payroll" | "commission" | "notifications";

type ShiftTemplateItem = {
  id: string;
  name: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  standardWorkUnits: number;
  graceLateMinutes: number;
  latePenaltyPerUnit: number;
  color: string;
};

type AttendanceConfig = {
  allowQrCheckin: boolean;
  allowPinKiosk: boolean;
  graceLateMinutes: number;
  earlyLeaveMinutes: number;
  overtimeStartAfterMinutes: number;
  halfDayHoursThreshold: number;
  requireSelfieOnQr: boolean;
};

type PayrollConfig = {
  paydayOfMonth: number;
  standardDaysPerMonth: number;
  standardHoursPerDay: number;
  overtimeMultiplierWeekday: number;
  overtimeMultiplierWeekend: number;
  overtimeMultiplierHoliday: number;
  autoCreateCashEntry: boolean;
};

type CommissionConfig = {
  applyAfterDiscount: boolean;
  includeServiceCharge: boolean;
  autoCalculateOnPaidOrder: boolean;
};

type HrNotificationConfig = {
  notifyScheduleChange: boolean;
  notifyLateCheckin: boolean;
  notifyPayslipPublished: boolean;
  zaloOAReminderEnabled: boolean;
};

const DEFAULT_ATTENDANCE: AttendanceConfig = {
  allowQrCheckin: true,
  allowPinKiosk: true,
  graceLateMinutes: 5,
  earlyLeaveMinutes: 5,
  overtimeStartAfterMinutes: 30,
  halfDayHoursThreshold: 4,
  requireSelfieOnQr: false,
};

const DEFAULT_PAYROLL: PayrollConfig = {
  paydayOfMonth: 5,
  standardDaysPerMonth: 26,
  standardHoursPerDay: 8,
  overtimeMultiplierWeekday: 1.5,
  overtimeMultiplierWeekend: 2,
  overtimeMultiplierHoliday: 3,
  autoCreateCashEntry: true,
};

const DEFAULT_COMMISSION: CommissionConfig = {
  applyAfterDiscount: true,
  includeServiceCharge: false,
  autoCalculateOnPaidOrder: true,
};

const DEFAULT_NOTIFY: HrNotificationConfig = {
  notifyScheduleChange: true,
  notifyLateCheckin: true,
  notifyPayslipPublished: true,
  zaloOAReminderEnabled: false,
};

export default function AdminStaffSettingsPage() {
  const { withBranchParam } = useAdminBranch();
  const [tab, setTab] = useState<StaffSettingsTab>("shifts");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [templates, setTemplates] = useState<ShiftTemplateItem[]>([]);
  const [newShiftName, setNewShiftName] = useState("");
  const [newStartTime, setNewStartTime] = useState("08:00");
  const [newEndTime, setNewEndTime] = useState("16:00");
  const [newBreakMins, setNewBreakMins] = useState(30);
  const [newWorkUnits, setNewWorkUnits] = useState(1);
  const [newGraceMins, setNewGraceMins] = useState(5);
  const [newLatePenalty, setNewLatePenalty] = useState(20000);
  const [newColor, setNewColor] = useState("#0066cc");

  const [attendanceCfg, setAttendanceCfg] = useState<AttendanceConfig>(DEFAULT_ATTENDANCE);
  const [payrollCfg, setPayrollCfg] = useState<PayrollConfig>(DEFAULT_PAYROLL);
  const [commissionCfg, setCommissionCfg] = useState<CommissionConfig>(DEFAULT_COMMISSION);
  const [notifyCfg, setNotifyCfg] = useState<HrNotificationConfig>(DEFAULT_NOTIFY);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [schedRes, settingsRes] = await Promise.all([
        fetch(withBranchParam("/api/admin/hr/schedules"), { cache: "no-store" }),
        fetch(withBranchParam("/api/admin/settings?pageSize=200"), { cache: "no-store" }),
      ]);
      if (schedRes.ok) {
        const schedData = (await schedRes.json()) as { templates?: ShiftTemplateItem[] };
        setTemplates(Array.isArray(schedData.templates) ? schedData.templates : []);
      }
      if (settingsRes.ok) {
        const sData = (await settingsRes.json()) as {
          rows?: Array<{ key: string; value: string }>;
        };
        const rows = Array.isArray(sData.rows) ? sData.rows : [];
        const pickJson = <T,>(key: string, fallback: T): T => {
          const found = rows.find((r) => r.key === key);
          if (!found?.value) return fallback;
          try {
            return { ...fallback, ...(JSON.parse(found.value) as Partial<T>) };
          } catch {
            return fallback;
          }
        };
        setAttendanceCfg(pickJson("hr.attendance_config", DEFAULT_ATTENDANCE));
        setPayrollCfg(pickJson("hr.payroll_config", DEFAULT_PAYROLL));
        setCommissionCfg(pickJson("hr.commission_config", DEFAULT_COMMISSION));
        setNotifyCfg(pickJson("hr.notification_config", DEFAULT_NOTIFY));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tải thiết lập nhân viên.");
    } finally {
      setLoading(false);
    }
  }, [withBranchParam]);

  useEffect(() => {
    const id = setTimeout(() => {
      void loadAll();
    }, 0);
    return () => clearTimeout(id);
  }, [loadAll]);

  async function handleCreateTemplate(e: React.FormEvent) {
    e.preventDefault();
    if (!newShiftName.trim()) {
      setError("Vui lòng nhập tên ca làm việc.");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/hr/schedules"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "template",
          name: newShiftName.trim(),
          startTime: newStartTime,
          endTime: newEndTime,
          breakMinutes: Number(newBreakMins) || 0,
          standardWorkUnits: Number(newWorkUnits) || 1,
          graceLateMinutes: Number(newGraceMins) || 0,
          latePenaltyPerUnit: Number(newLatePenalty) || 0,
          color: newColor,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Không thể tạo ca mẫu (${res.status})`);
      }
      setNewShiftName("");
      setNotice("Đã thêm mẫu ca làm việc mới.");
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi khi tạo ca làm việc.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteTemplate(id: string, name: string) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(
        withBranchParam(`/api/admin/hr/schedules?id=${encodeURIComponent(id)}&kind=template`),
        { method: "DELETE" },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Không thể xóa ca "${name}" (${res.status})`);
      }
      setNotice(`Đã ngừng áp dụng ca mẫu "${name}".`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi khi xóa ca mẫu.");
    } finally {
      setSaving(false);
    }
  }

  async function saveHrSetting(key: string, name: string, payload: unknown) {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/settings"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          upsert: true,
          group: "Nhân viên",
          key,
          name,
          value: JSON.stringify(payload),
          enabled: true,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Lưu thất bại (${res.status})`);
      }
      setNotice(`Đã lưu "${name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể lưu thiết lập.");
    } finally {
      setSaving(false);
    }
  }

  const TABS: Array<{ id: StaffSettingsTab; label: string; icon: typeof CalendarClock }> = [
    { id: "shifts", label: "Ca làm việc", icon: CalendarClock },
    { id: "attendance", label: "Chấm công", icon: Clock3 },
    { id: "payroll", label: "Tính lương", icon: DollarSign },
    { id: "commission", label: "Hoa hồng", icon: Coins },
    { id: "notifications", label: "Thông báo", icon: Bell },
  ];

  return (
    <AppShell
      title="Thiết lập nhân viên"
      subtitle="Quản lý mẫu ca làm việc, quy tắc chấm công QR/Kiosk, hệ số lương OT, hoa hồng và thông báo ca."
      right={
        <div className="flex items-center gap-2">
          <Link
            href="/admin/staff/schedule"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
          >
            <span>Xếp lịch làm việc</span>
            <ExternalLink size={13} />
          </Link>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-[#0066cc]"
            aria-label="Tải lại"
          >
            <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* 5 Tabs */}
        <div className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-sm">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-bold transition ${
                  active
                    ? "bg-[#0066cc] text-white shadow-sm"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <Icon size={14} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800">
            <AlertCircle size={15} />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800">
            <CheckCircle2 size={15} />
            <span>{notice}</span>
          </div>
        )}

        {tab === "shifts" && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <form
              onSubmit={(e) => void handleCreateTemplate(e)}
              className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
            >
              <h2 className="text-sm font-black text-slate-900">Thêm ca làm việc mẫu</h2>
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-600">
                  Tên ca <span className="text-rose-600">*</span>
                </label>
                <input
                  value={newShiftName}
                  onChange={(e) => setNewShiftName(e.target.value)}
                  placeholder="VD: Ca Sáng / Ca Gãy Tối"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs font-semibold"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600">
                    Giờ bắt đầu
                  </label>
                  <input
                    type="time"
                    value={newStartTime}
                    onChange={(e) => setNewStartTime(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2 text-xs font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600">
                    Giờ kết thúc
                  </label>
                  <input
                    type="time"
                    value={newEndTime}
                    onChange={(e) => setNewEndTime(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2 text-xs font-semibold"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600">
                    Nghỉ giữa ca (phút)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={newBreakMins}
                    onChange={(e) => setNewBreakMins(Number(e.target.value))}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2 text-xs font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600">
                    Hệ số công chuẩn
                  </label>
                  <input
                    type="number"
                    step={0.5}
                    min={0.5}
                    max={2}
                    value={newWorkUnits}
                    onChange={(e) => setNewWorkUnits(Number(e.target.value))}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2 text-xs font-semibold"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600">
                    Cho phép trễ (phút)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={newGraceMins}
