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
