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
