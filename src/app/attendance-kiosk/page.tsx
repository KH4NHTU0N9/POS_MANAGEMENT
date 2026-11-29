"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock3,
  KeyRound,
  LogIn,
  LogOut,
  QrCode,
  RefreshCw,
} from "lucide-react";

type KioskBranch = { id: string; name: string };
type KioskLog = {
  id: string;
  userName: string;
  attendanceCode: string | null;
  jobTitle: string | null;
  method: string;
  status: string;
  workUnits: number;
  checkInAt: string | null;
  checkOutAt: string | null;
  lateMinutes: number;
  overtimeMinutes: number;
};

export default function AttendanceKioskPage() {
  const [branchId, setBranchId] = useState("");
  const [branches, setBranches] = useState<KioskBranch[]>([]);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [qrToken, setQrToken] = useState("");
  const [expiresIn, setExpiresIn] = useState(30);
  const [recentLogs, setRecentLogs] = useState<KioskLog[]>([]);
  const [nowStr, setNowStr] = useState("");

  const [attendanceCode, setAttendanceCode] = useState("");
  const [phone, setPhone] = useState("");
  const [pin, setPin] = useState("");
  const [method, setMethod] = useState<"QR" | "PIN">("PIN");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadKiosk = useCallback(async () => {
    const qs = branchId ? `?branchId=${encodeURIComponent(branchId)}` : "";
    const res = await fetch(`/api/hr/attendance/kiosk${qs}`, { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as {
      branch: KioskBranch;
      branches: KioskBranch[];
      qrDataUrl: string;
      qrToken: string;
      expiresInSeconds: number;
      recentLogs: KioskLog[];
    };
    setBranches(data.branches ?? []);
    if (!branchId && data.branch?.id) setBranchId(data.branch.id);
    setQrDataUrl(data.qrDataUrl ?? "");
    setQrToken(data.qrToken ?? "");
    setExpiresIn(data.expiresInSeconds ?? 30);
    setRecentLogs(data.recentLogs ?? []);
  }, [branchId]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadKiosk();
    });
    const refreshId = setInterval(() => void loadKiosk(), 15_000);
    const clockId = setInterval(() => {
      setNowStr(new Date().toLocaleTimeString("vi-VN", { hour12: false }));
      setExpiresIn((s) => (s > 1 ? s - 1 : 30));
    }, 1000);
    return () => {
      active = false;
      clearInterval(refreshId);
      clearInterval(clockId);
    };
  }, [loadKiosk]);

  async function handlePunch(action: "CHECK_IN" | "CHECK_OUT" | "HALF_DAY") {
    setError(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/hr/attendance/kiosk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          branchId: branchId || undefined,
          method,
          qrToken: method === "QR" ? qrToken : undefined,
          attendanceCode: attendanceCode.trim() || undefined,
          phone: phone.trim() || undefined,
          pin: pin.trim() || undefined,
          action,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        userName?: string;
        log?: { status: string; workUnits: number; lateMinutes: number };
      };
      if (!res.ok) {
        throw new Error(data.error || "Chấm công thất bại");
      }
      setSuccessMsg(
        `${data.userName ?? "Nhân viên"} đã ${
          action === "CHECK_OUT"
            ? "Check-out"
            : action === "HALF_DAY"
              ? "chấm nửa ngày (0.5 công)"
              : "Check-in"
        } thành công (${data.log?.status ?? ""})!`,
      );
      setPin("");
      await loadKiosk();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi chấm công");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-900 text-white">
      <header className="border-b border-slate-800 bg-slate-950/60 px-6 py-4">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Link
              href="/admin/staff/attendance"
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-800 text-slate-300 hover:bg-slate-700"
            >
              <ArrowLeft size={16} />
            </Link>
            <div>
              <h1 className="text-lg font-black">Kiosk Chấm Công QR &amp; PIN</h1>
              <p className="text-xs text-slate-400">
                Mã QR tự động xoay vòng mỗi 30 giây · Ghi nhận đi muộn, về sớm, OT và nửa ngày công
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <select
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
              className="h-9 rounded-xl border border-slate-700 bg-slate-800 px-3 text-xs font-bold"
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-1.5 rounded-xl bg-slate-800 px-3 py-2 font-mono text-sm font-black text-emerald-400">
              <Clock3 size={15} /> {nowStr || "--:--:--"}
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-6xl grid-cols-1 gap-6 px-6 py-8 lg:grid-cols-12">
        {/* Left: Rotating QR */}
        <div className="flex flex-col items-center justify-center rounded-3xl border border-slate-800 bg-slate-800/60 p-6 text-center lg:col-span-5">
          <div className="inline-flex items-center gap-2 rounded-full bg-blue-500/20 px-3 py-1 text-xs font-bold text-blue-300">
            <QrCode size={14} /> Mã QR Kiosk Chi nhánh (làm mới sau {expiresIn}s)
          </div>
          {qrDataUrl ? (
            <div className="mt-4 rounded-2xl bg-white p-4 shadow-xl">
              <img src={qrDataUrl} alt="Attendance QR" className="h-60 w-60" />
            </div>
          ) : (
            <div className="mt-4 h-64 w-64 animate-pulse rounded-2xl bg-slate-700" />
          )}
          <div className="mt-3 font-mono text-[11px] text-slate-400">Token: {qrToken}</div>
          <button
            type="button"
            onClick={() => void loadKiosk()}
            className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-slate-700 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-600"
          >
            <RefreshCw size={13} /> Đổi mã ngay
          </button>
        </div>

        {/* Center: Punch Form */}
        <div className="rounded-3xl border border-slate-800 bg-slate-800/60 p-6 lg:col-span-4">
          <h2 className="flex items-center gap-2 text-base font-black">
            <KeyRound size={18} className="text-sky-400" /> Chấm công nhanh tại quầy
          </h2>

          <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
            <button
              type="button"
              onClick={() => setMethod("PIN")}
              className={`h-9 rounded-xl font-bold ${
                method === "PIN" ? "bg-[#0066cc] text-white" : "bg-slate-700 text-slate-300"
              }`}
            >
              SĐT + Mã PIN
            </button>
            <button
              type="button"
              onClick={() => setMethod("QR")}
              className={`h-9 rounded-xl font-bold ${
                method === "QR" ? "bg-[#0066cc] text-white" : "bg-slate-700 text-slate-300"
              }`}
            >
              Quét QR + Mã NV
            </button>
          </div>

          <div className="mt-4 space-y-3 text-xs">
            <div>
              <label className="mb-1 block font-bold text-slate-300">Mã chấm công (tùy chọn)</label>
              <input
                value={attendanceCode}
                onChange={(e) => setAttendanceCode(e.target.value)}
                placeholder="VD: NV001"
                className="h-10 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 text-sm text-white"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-300">Số điện thoại nhân viên</label>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="0900000001"
                className="h-10 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 text-sm text-white"
              />
            </div>
            {method === "PIN" && (
              <div>
                <label className="mb-1 block font-bold text-slate-300">Mã PIN</label>
                <input
                  type="password"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  placeholder="••••••"
                  className="h-10 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 text-sm text-white"
                />
              </div>
            )}

            {error && (
              <div className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-rose-200">
                <AlertCircle size={15} className="shrink-0" /> {error}
              </div>
            )}
            {successMsg && (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-emerald-200">
                <CheckCircle2 size={15} className="shrink-0" /> {successMsg}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handlePunch("CHECK_IN")}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 font-black hover:bg-emerald-500 disabled:opacity-50"
              >
                <LogIn size={16} /> Vào ca
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handlePunch("CHECK_OUT")}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-amber-600 font-black hover:bg-amber-500 disabled:opacity-50"
              >
                <LogOut size={16} /> Ra ca
              </button>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handlePunch("HALF_DAY")}
              className="h-9 w-full rounded-xl border border-slate-600 bg-slate-700/60 font-bold text-slate-200 hover:bg-slate-700"
            >
              Ghi nhận chấm công nửa ngày (0.5 công)
            </button>
          </div>
        </div>

        {/* Right: Today Feed */}
        <div className="rounded-3xl border border-slate-800 bg-slate-800/60 p-5 lg:col-span-3">
          <h3 className="text-sm font-black text-slate-200">Chấm công hôm nay ({recentLogs.length})</h3>
          <div className="mt-3 max-h-[380px] space-y-2 overflow-y-auto text-xs">
            {recentLogs.length === 0 ? (
              <div className="py-10 text-center text-slate-500">Chưa có lượt chấm công hôm nay.</div>
            ) : (
              recentLogs.map((l) => (
                <div key={l.id} className="rounded-xl border border-slate-700 bg-slate-900/70 p-2.5">
                  <div className="flex items-center justify-between font-bold">
                    <span>{l.userName}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-sky-300">
                      {l.workUnits} công
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                    <span>
                      Vào: {l.checkInAt ? new Date(l.checkInAt).toLocaleTimeString("vi-VN") : "—"}
                    </span>
                    <span>
                      Ra: {l.checkOutAt ? new Date(l.checkOutAt).toLocaleTimeString("vi-VN") : "—"}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
