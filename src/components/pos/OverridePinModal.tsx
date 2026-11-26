"use client";

import { useState } from "react";
import { KeyRound, ShieldCheck, X } from "lucide-react";
import { extractApiError, type OverridePromptRequest } from "./types";

type OverridePinModalProps = {
  request: OverridePromptRequest | null;
  onClose: () => void;
};

export function OverridePinModal({ request, onClose }: OverridePinModalProps) {
  const [authMode, setAuthMode] = useState<"PIN" | "PASSWORD">("PIN");
  const [identifier, setIdentifier] = useState("");
  const [secret, setSecret] = useState("");
  const [reason, setReason] = useState(request?.defaultReason ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!request) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!request) return;
    setError(null);

    const cleanId = identifier.trim();
    const cleanReason = (reason.trim() || request.defaultReason || "").trim();

    if (cleanId.length < 3) {
      setError("Vui lòng nhập SĐT hoặc Email của Quản lý.");
      return;
    }
    if (authMode === "PIN" && secret.trim().length < 4) {
      setError("Mã PIN phải có ít nhất 4 ký tự.");
      return;
    }
    if (authMode === "PASSWORD" && secret.length < 6) {
      setError("Mật khẩu phải có ít nhất 6 ký tự.");
      return;
    }
    if (cleanReason.length < 3) {
      setError("Vui lòng nhập lý do phê duyệt (tối thiểu 3 ký tự).");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/pos/override", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: request.action,
          resourceType: request.resourceType,
          resourceId: request.resourceId,
          ...(request.params ? { params: request.params } : {}),
          reason: cleanReason,
          approverIdentifier: cleanId,
          ...(authMode === "PIN"
            ? { approverPin: secret.trim() }
            : { approverPassword: secret }),
          ...(request.branchId ? { branchId: request.branchId } : {}),
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        overrideToken?: string;
        approvedBy?: { id: string; name: string; role: string };
        error?: string;
      };

      if (!res.ok || !body.overrideToken) {
        setError(extractApiError(body, `Phê duyệt thất bại (${res.status}).`));
        return;
      }

      const token = body.overrideToken;
      const approvedBy = body.approvedBy ?? { id: "", name: cleanId, role: "MANAGER" };
      setSecret("");
      onClose();
      await request.onApproved(token, approvedBy);
    } catch {
      setError("Không thể kết nối máy chủ xác thực phê duyệt.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="override-pin-title"
      className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/65 p-4 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-slate-950">
              <ShieldCheck size={20} />
            </div>
            <div>
              <h2 id="override-pin-title" className="text-base font-black text-slate-900">
                {request.title || "Yêu cầu Quản lý phê duyệt"}
              </h2>
              <p className="text-xs font-medium text-slate-600">{request.description}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
          >
            <X size={18} />
          </button>
        </div>

        {/* Mode toggle: PIN vs Password */}
        <div className="mt-4 grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => {
              setAuthMode("PIN");
              setSecret("");
              setError(null);
            }}
            className={`h-8 rounded-lg text-xs font-bold transition ${
              authMode === "PIN"
                ? "bg-white text-[#0066cc] shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Mã PIN Quản lý
          </button>
          <button
            type="button"
            onClick={() => {
              setAuthMode("PASSWORD");
              setSecret("");
              setError(null);
            }}
            className={`h-8 rounded-lg text-xs font-bold transition ${
              authMode === "PASSWORD"
                ? "bg-white text-[#0066cc] shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Mật khẩu Quản trị
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          <div>
            <label htmlFor="override-identifier" className="block text-xs font-bold text-slate-700">
              Email hoặc SĐT người phê duyệt
            </label>
            <input
              id="override-identifier"
              type="text"
              required
              autoFocus
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="manager@krinnt.local hoặc 090..."
              className="mt-1 h-10 w-full rounded-xl border border-slate-300 px-3 text-sm font-medium text-slate-900"
            />
          </div>

          <div>
            <label htmlFor="override-secret" className="block text-xs font-bold text-slate-700">
              {authMode === "PIN" ? "Mã PIN phê duyệt" : "Mật khẩu phê duyệt"}
            </label>
            <div className="relative mt-1">
              <input
                id="override-secret"
                type="password"
                inputMode={authMode === "PIN" ? "numeric" : "text"}
                required
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={authMode === "PIN" ? "••••••" : "Nhập mật khẩu"}
                className="h-10 w-full rounded-xl border border-slate-300 pl-3 pr-9 text-sm font-medium text-slate-900"
              />
              <KeyRound
                size={15}
                className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"
              />
            </div>
          </div>

          <div>
            <label htmlFor="override-reason" className="block text-xs font-bold text-slate-700">
              Lý do phê duyệt
            </label>
            <input
              id="override-reason"
              type="text"
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="VD: Khách VIP giảm 15%, in lại hóa đơn bị kẹt giấy..."
              className="mt-1 h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-semibold text-slate-900"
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

          <div className="flex gap-2 pt-1">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-black text-slate-950 hover:bg-amber-600 disabled:opacity-45 transition"
            >
              {submitting ? "Đang xác thực..." : "Phê duyệt & Tiếp tục"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
