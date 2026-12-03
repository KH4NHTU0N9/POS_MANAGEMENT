"use client";

import { useEffect, useState } from "react";
import { KeyRound, Loader2, Monitor, ShieldCheck, Trash2, UserCheck, X } from "lucide-react";

type SessionRow = {
  id: string;
  channel: string;
  isCurrent: boolean;
  createdAt: string;
  expiresAt: string;
};

type AccountProfileModalProps = {
  open: boolean;
  onClose: () => void;
  initialName: string;
  initialEmail: string;
  initialPhone: string;
  onOpenTwoFa: () => void;
  onProfileUpdated?: (next: { name: string; email: string | null }) => void;
};

export function AccountProfileModal({
  open,
  onClose,
  initialName,
  initialEmail,
  initialPhone,
  onOpenTwoFa,
  onProfileUpdated,
}: AccountProfileModalProps) {
  const [tab, setTab] = useState<"profile" | "password" | "devices">("profile");
  const [name, setName] = useState(initialName);
  const [email, setEmail] = useState(initialEmail);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setName(initialName);
      setEmail(initialEmail);
      setMessage(null);
      setError(null);
      setLoadingSessions(true);
      fetch("/api/auth/me", { credentials: "include", cache: "no-store" })
        .then((res) => res.json())
        .then((data: { sessions?: SessionRow[] }) => {
          if (active && Array.isArray(data.sessions)) {
            setSessions(data.sessions);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (active) setLoadingSessions(false);
        });
    });
    return () => {
      active = false;
    };
  }, [open, initialName, initialEmail]);

  if (!open) return null;

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_profile",
          name: name.trim(),
          email: email.trim() || null,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        user?: { name: string; email: string | null };
      };
      if (!res.ok) throw new Error(body.error || "Không thể cập nhật hồ sơ");
      setMessage("Đã lưu thông tin hồ sơ tài khoản.");
      if (body.user) onProfileUpdated?.(body.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi cập nhật hồ sơ");
    } finally {
      setBusy(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setError("Mật khẩu xác nhận không khớp.");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "change_password",
          currentPassword,
          newPassword,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error || "Không thể đổi mật khẩu");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setMessage("Đã đổi mật khẩu đăng nhập thành công.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi đổi mật khẩu");
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeSession(sessionId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revoke_session", sessionId }),
      });
      if (!res.ok) throw new Error("Không thể thu hồi phiên đăng nhập");
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setMessage("Đã đăng xuất thiết bị khỏi phiên từ xa.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi thu hồi phiên");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-profile-title"
      className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 id="account-profile-title" className="text-base font-bold text-slate-900">
              Hồ sơ tài khoản & Thiết bị
            </h2>
            <p className="text-xs text-slate-500">SĐT: {initialPhone || "—"}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex gap-1 border-b border-slate-200 bg-slate-50 px-5 py-2">
          {[
            { id: "profile" as const, label: "Thông tin cá nhân", icon: UserCheck },
            { id: "password" as const, label: "Đổi mật khẩu", icon: KeyRound },
            { id: "devices" as const, label: `Thiết bị (${sessions.length})`, icon: Monitor },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  setMessage(null);
                  setError(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                  active ? "bg-[#0066cc] text-white" : "text-slate-600 hover:bg-white"
                }`}
              >
                <Icon size={13} />
                {item.label}
              </button>
            );
