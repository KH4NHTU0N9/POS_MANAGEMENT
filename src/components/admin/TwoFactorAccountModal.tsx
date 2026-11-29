"use client";

import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";

type StatusData = {
  enabled: boolean;
  backupCodesRemaining: number;
};

type SetupData = {
  secret: string;
  otpauthUri: string;
  qrDataUrl: string;
};

export function TwoFactorAccountModal({
  open,
  onClose,
  onStatusChanged,
}: {
  open: boolean;
  onClose: () => void;
  onStatusChanged?: (enabled: boolean) => void;
}) {
  if (!open) return null;
  return <TwoFactorAccountModalInner onClose={onClose} onStatusChanged={onStatusChanged} />;
}

function TwoFactorAccountModalInner({
  onClose,
  onStatusChanged,
}: {
  onClose: () => void;
  onStatusChanged?: (enabled: boolean) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<StatusData | null>(null);
  const [setup, setSetup] = useState<SetupData | null>(null);
  const [otpCode, setOtpCode] = useState("");
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    async function loadStatus() {
      try {
        const res = await fetch("/api/auth/2fa/status", { credentials: "include", cache: "no-store" });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || "Không thể kiểm tra trạng thái 2FA.");
        }
        const data = (await res.json()) as StatusData;
        if (alive) setStatus(data);
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : "Không thể tải trạng thái 2FA.");
      } finally {
        if (alive) setLoading(false);
      }
    }

    void loadStatus();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !busy) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  async function handleStartSetup() {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/auth/2fa/setup", {
        method: "POST",
        credentials: "include",
      });
      const body = (await res.json().catch(() => ({}))) as Partial<SetupData> & { error?: string };
      if (!res.ok || !body.secret || !body.qrDataUrl) {
        throw new Error(body.error || "Không thể khởi tạo khóa 2FA.");
      }
      setSetup({
        secret: body.secret,
        otpauthUri: body.otpauthUri ?? "",
        qrDataUrl: body.qrDataUrl,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể khởi tạo 2FA.");
    } finally {
      setBusy(false);
    }
  }

  async function handleEnable(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/2fa/enable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ code: otpCode.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        backupCodes?: string[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(body.error || "Mã OTP không hợp lệ.");
      }
      setBackupCodes(Array.isArray(body.backupCodes) ? body.backupCodes : []);
      setSetup(null);
      setStatus({
        enabled: true,
        backupCodesRemaining: body.backupCodes?.length ?? 8,
      });
      setNotice("Đã kích hoạt bảo mật 2 lớp (2FA TOTP) thành công. Hãy lưu lại bộ mã dự phòng.");
      onStatusChanged?.(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể kích hoạt 2FA.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDisable(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/2fa/disable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          password: disablePassword,
          code: disableCode.trim(),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok) {
        throw new Error(body.error || "Không thể tắt 2FA.");
      }
      setStatus({ enabled: false, backupCodesRemaining: 0 });
      setBackupCodes(null);
      setDisablePassword("");
      setDisableCode("");
      setNotice("Đã tắt bảo mật 2 lớp (2FA TOTP). Các phiên đăng nhập khác đã được thu hồi.");
      onStatusChanged?.(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tắt 2FA.");
    } finally {
      setBusy(false);
    }
  }

  async function copySecret() {
    if (!setup?.secret) return;
    try {
      await navigator.clipboard.writeText(setup.secret);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="twofa-modal-title"
      className="fixed inset-0 z-[85] flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
        onClick={() => {
          if (!busy) onClose();
        }}
      />
      <div className="relative z-10 w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-[#0066cc]">
              <ShieldCheck size={20} />
            </div>
            <div>
              <h2 id="twofa-modal-title" className="text-base font-black text-slate-900">
                Bảo mật 2 lớp (2FA TOTP)
              </h2>
              <p className="text-xs font-medium text-slate-500">
                Google Authenticator / Authy / 1Password
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!busy) onClose();
            }}
            aria-label="Đóng hộp thoại 2FA"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
          >
            <X size={18} />
          </button>
        </div>

        <div className="max-h-[75vh] overflow-y-auto p-5 space-y-4">
          {loading ? (
            <div className="flex h-36 items-center justify-center">
              <Loader2 size={28} className="animate-spin text-[#0066cc]" />
            </div>
          ) : (
            <>
              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800"
                >
                  <AlertCircle size={16} className="mt-0.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {notice && (
                <div
                  role="status"
                  className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-800"
                >
                  <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
                  <span>{notice}</span>
                </div>
              )}

              {status && (
                <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Trạng thái hiện tại
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-sm font-black">
                      {status.enabled ? (
                        <span className="text-emerald-700">Đã bật bảo vệ 2FA</span>
                      ) : (
                        <span className="text-slate-700">Chưa bật 2FA</span>
                      )}
                    </div>
                  </div>
                  {status.enabled && (
                    <span className="rounded-lg bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-800">
                      Còn {status.backupCodesRemaining} mã dự phòng
                    </span>
                  )}
                </div>
              )}

              {backupCodes && backupCodes.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2">
                  <div className="flex items-center gap-2 text-xs font-black text-amber-900 uppercase">
                    <KeyRound size={15} />
                    Mã dự phòng khẩn cấp (chỉ hiển thị 1 lần)
                  </div>
                  <p className="text-xs text-amber-800">
                    Lưu các mã dưới đây ở nơi an toàn. Mỗi mã chỉ sử dụng được 1 lần khi mất điện thoại.
                  </p>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {backupCodes.map((c) => (
                      <code
                        key={c}
                        className="rounded-lg border border-amber-200 bg-white px-2.5 py-1.5 text-center text-xs font-black tracking-wider text-slate-900"
                      >
                        {c}
                      </code>
                    ))}
                  </div>
                </div>
              )}

              {!status?.enabled && !setup && (
                <div className="space-y-3">
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Khi bật 2FA, ngoài email và mật khẩu quản trị, hệ thống sẽ yêu cầu mã OTP 6 chữ số từ
                    ứng dụng xác thực mỗi khi đăng nhập.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleStartSetup()}
                    disabled={busy}
                    className="w-full rounded-xl bg-[#0066cc] px-4 py-2.5 text-sm font-black text-white hover:bg-[#0052a3] disabled:opacity-50"
                  >
                    {busy ? "Đang tạo mã QR..." : "Thiết lập 2FA ngay"}
                  </button>
                </div>
              )}

              {!status?.enabled && setup && (
                <form onSubmit={(e) => void handleEnable(e)} className="space-y-4">
                  <div className="flex flex-col items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={setup.qrDataUrl}
                      alt="Mã QR thiết lập 2FA TOTP"
                      className="h-44 w-44 rounded-lg border border-slate-200 bg-white p-1"
                    />
                    <div className="flex items-center gap-2">
                      <code className="rounded-lg bg-white border border-slate-200 px-2.5 py-1 text-xs font-bold text-slate-800">
                        {setup.secret}
                      </code>
                      <button
                        type="button"
                        onClick={() => void copySecret()}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                      >
                        <Copy size={13} />
                        {copied ? "Đã chép" : "Chép khóa"}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="setup-otp" className="block text-xs font-bold text-slate-700">
                      Nhập mã 6 chữ số từ ứng dụng xác thực để kích hoạt
                    </label>
                    <input
                      id="setup-otp"
                      type="text"
                      required
                      inputMode="numeric"
                      maxLength={8}
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="123456"
                      className="mt-1.5 h-10 w-full rounded-xl border border-slate-300 px-3 text-sm font-bold tracking-widest text-slate-900 focus:border-[#0066cc] focus:outline-none"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full rounded-xl bg-[#0066cc] px-4 py-2.5 text-sm font-black text-white hover:bg-[#0052a3] disabled:opacity-50"
                  >
                    {busy ? "Đang xác nhận..." : "Xác nhận & Bật 2FA"}
                  </button>
                </form>
              )}

              {status?.enabled && (
                <form
                  onSubmit={(e) => void handleDisable(e)}
                  className="rounded-xl border border-rose-200 bg-rose-50/40 p-4 space-y-3"
                >
                  <div className="flex items-center gap-2 text-xs font-black uppercase text-rose-800">
                    <ShieldAlert size={15} />
                    Tắt bảo mật 2 lớp
                  </div>
                  <div>
                    <label htmlFor="disable-pw" className="block text-xs font-bold text-slate-700">
                      Mật khẩu hiện tại
                    </label>
                    <input
                      id="disable-pw"
                      type="password"
                      required
                      value={disablePassword}
                      onChange={(e) => setDisablePassword(e.target.value)}
                      placeholder="••••••••"
                      className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-[#0066cc] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="disable-code" className="block text-xs font-bold text-slate-700">
                      Mã OTP 6 chữ số hoặc Backup Code
                    </label>
                    <input
                      id="disable-code"
                      type="text"
                      required
                      value={disableCode}
                      onChange={(e) => setDisableCode(e.target.value)}
                      placeholder="123456 hoặc XXXX-XXXX"
                      className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-slate-900 focus:border-[#0066cc] focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full rounded-lg bg-rose-600 px-4 py-2 text-xs font-black text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    {busy ? "Đang xử lý..." : "Xác nhận tắt 2FA"}
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
