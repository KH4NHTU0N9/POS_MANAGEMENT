"use client";

import { useState } from "react";
import Link from "next/link";
import { KeyRound, ShieldAlert, X } from "lucide-react";
import { extractApiError, type PosBranch } from "./types";

type PosLoginModalProps = {
  open: boolean;
  canDismiss: boolean;
  branches: PosBranch[];
  defaultBranchId: string;
  onClose: () => void;
  onLoginSuccess: () => Promise<void>;
};

export function PosLoginModal({
  open,
  canDismiss,
  branches,
  defaultBranchId,
  onClose,
  onLoginSuccess,
}: PosLoginModalProps) {
  const [branchId, setBranchId] = useState(defaultBranchId);
  const [phone, setPhone] = useState("");
  const [pin, setPin] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const effectiveBranchId = branchId || defaultBranchId || branches[0]?.id || "";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!phone.trim() || !pin.trim() || !effectiveBranchId) {
      setError("Vui lòng nhập đầy đủ SĐT, mã PIN và chọn chi nhánh.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/pos/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          phone: phone.trim(),
          pin: pin.trim(),
          branchId: effectiveBranchId,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(
          extractApiError(
            body,
            "Sai SĐT, mã PIN hoặc tài khoản không có quyền truy cập chi nhánh.",
          ),
        );
        return;
      }

      setPin("");
      await onLoginSuccess();
    } catch {
      setError("Không thể kết nối máy chủ đăng nhập.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="pos-login-title"
      className="fixed inset-0 z-[115] flex items-center justify-center bg-slate-900/65 p-4 backdrop-blur-[1px]"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0066cc] text-white font-black">
              <KeyRound size={19} />
            </div>
            <div>
              <h2 id="pos-login-title" className="text-lg font-black text-slate-900">
                Đăng nhập POS · Mã PIN
              </h2>
              <p className="text-xs font-medium text-slate-600">
                Dành cho Thu ngân, Phục vụ và Bếp (PIN 6 chữ số).
              </p>
            </div>
          </div>
          {canDismiss && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng"
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
            >
              <X size={18} />
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-3.5">
          <div>
            <label htmlFor="pos-login-branch" className="block text-xs font-bold text-slate-700">
              Chi nhánh
            </label>
            <select
              id="pos-login-branch"
              value={effectiveBranchId}
              onChange={(e) => setBranchId(e.target.value)}
              required
              className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900"
            >
              {branches.length === 0 ? (
                <option value="">Đang tải chi nhánh...</option>
              ) : (
                branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label htmlFor="pos-login-phone" className="block text-xs font-bold text-slate-700">
              Số điện thoại nhân viên
            </label>
            <input
              id="pos-login-phone"
              type="tel"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="0900000000"
              className="mt-1 h-10 w-full rounded-xl border border-slate-300 px-3 text-sm font-medium text-slate-900"
            />
          </div>

          <div>
            <label htmlFor="pos-login-pin" className="block text-xs font-bold text-slate-700">
              Mã PIN POS (6 chữ số)
            </label>
            <input
              id="pos-login-pin"
              type="password"
              inputMode="numeric"
              required
              minLength={4}
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="••••••"
              className="mt-1 h-10 w-full rounded-xl border border-slate-300 px-3 text-sm tracking-widest text-slate-900"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-xl bg-[#0066cc] py-2.5 text-sm font-bold text-white hover:bg-[#0052a3] disabled:opacity-50 transition"
          >
            {submitting ? "Đang xác thực..." : "Đăng nhập POS"}
          </button>
        </form>

        {/* Friendly Admin/Manager portal guidance */}
        <div className="mt-4 rounded-xl border border-blue-100 bg-blue-50/70 p-3 text-center">
          <div className="flex items-center justify-center gap-1.5 text-[11px] font-bold text-slate-700">
            <ShieldAlert size={13} className="text-[#0066cc]" />
            <span>Quản trị viên (Admin) / Quản lý (Manager)?</span>
          </div>
          <p className="mt-0.5 text-[11px] text-slate-600">
            Tài khoản Quản trị &amp; Quản lý đăng nhập bằng Email và Mật khẩu bảo mật.
          </p>
          <Link
            href="/auth/admin?next=/pos"
            className="mt-1.5 inline-block text-xs font-black text-[#0066cc] hover:underline"
          >
            Chuyển sang Cổng Đăng nhập Quản trị →
          </Link>
        </div>
      </div>
    </div>
  );
}
