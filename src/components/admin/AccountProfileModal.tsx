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
