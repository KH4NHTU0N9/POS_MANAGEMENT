"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { RefreshCw, ShieldCheck, Store } from "lucide-react";
import { sanitizeNextPath } from "@/lib/auth/redirect";

type Branch = { id: string; name: string };

export default function AdminLoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center p-6 text-slate-600 text-sm font-semibold">
          Đang tải trang đăng nhập…
        </div>
      }
    >
      <AdminLoginInner />
    </Suspense>
  );
}

function mapLoginErrorMessage(status: number, serverError?: string, retryAfter?: string | null): string {
  if (status === 429) {
    const seconds = retryAfter ? Number(retryAfter) : NaN;
    if (Number.isFinite(seconds) && seconds > 0) {
      return `Bạn thử đăng nhập quá nhiều lần. Vui lòng thử lại sau ${seconds} giây.`;
    }
    return "Bạn thử đăng nhập quá nhiều lần. Vui lòng đợi vài phút rồi thử lại.";
  }
  if (status === 403) {
    if (serverError?.toLowerCase().includes("branch")) {
      return "Tài khoản không có quyền truy cập chi nhánh đã chọn.";
    }
    return "Tài khoản không có quyền truy cập cổng quản trị (chỉ dành cho Admin/Manager).";
  }
  if (status === 401) {
    return "Email hoặc mật khẩu không chính xác.";
  }
  if (status === 400) {
    return "Thông tin đăng nhập chưa hợp lệ. Vui lòng kiểm tra email và mật khẩu (tối thiểu 6 ký tự).";
  }
  return serverError || "Đăng nhập thất bại. Vui lòng thử lại.";
}

function AdminLoginInner() {
  const router = useRouter();
  const search = useSearchParams();
  const nextPath = sanitizeNextPath(search?.get("next"), "/admin");

  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchLoading, setBranchLoading] = useState(true);
  const [branchError, setBranchError] = useState<string | null>(null);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [branchId, setBranchId] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [challenge, setChallenge] = useState<{ token: string; email: string } | null>(null);
  const [otpCode, setOtpCode] = useState("");
  const [useBackupCode, setUseBackupCode] = useState(false);

  const fetchBranches = useCallback(async (): Promise<{ list: Branch[]; err: string | null }> => {
    try {
      const res = await fetch("/api/branches", { credentials: "include" });
      if (!res.ok) {
        return { list: [], err: `Không thể tải danh sách chi nhánh (${res.status}).` };
      }
      const data = (await res.json()) as { branches?: Branch[] };
      return { list: Array.isArray(data.branches) ? data.branches : [], err: null };
    } catch (err) {
      return {
        list: [],
        err: err instanceof Error ? err.message : "Lỗi kết nối máy chủ khi tải chi nhánh.",
      };
    }
  }, []);

  const loadBranches = useCallback(async () => {
    setBranchLoading(true);
    setBranchError(null);
    const { list, err } = await fetchBranches();
    setBranches(list);
    setBranchError(err);
    setBranchLoading(false);
  }, [fetchBranches]);

  useEffect(() => {
    let alive = true;
    async function init() {
      const { list, err } = await fetchBranches();
      if (!alive) return;
      setBranches(list);
      setBranchError(err);
      setBranchLoading(false);
    }
    void init();
    return () => {
      alive = false;
    };
  }, [fetchBranches]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError("Vui lòng nhập đầy đủ email và mật khẩu.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/auth/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          email: trimmedEmail,
          password,
          branchId: branchId || undefined,
        }),
      });

      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(mapLoginErrorMessage(res.status, data.error, res.headers.get("Retry-After")));
        return;
      }

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        requiresTwoFactor?: boolean;
        challengeToken?: string;
      };

      if (data.requiresTwoFactor && data.challengeToken) {
        setChallenge({ token: data.challengeToken, email: trimmedEmail });
        setOtpCode("");
        setUseBackupCode(false);
        return;
      }

      router.push(nextPath);
      router.refresh();
    } catch {
      setError("Không thể kết nối máy chủ đăng nhập. Vui lòng kiểm tra mạng và thử lại.");
    } finally {
      setLoading(false);
    }
  }

  async function onSubmitTwoFactor(e: React.FormEvent) {
    e.preventDefault();
    if (!challenge || loading) return;
    setError(null);

    const trimmedCode = otpCode.trim();
    if (trimmedCode.length < 6) {
      setError(useBackupCode ? "Vui lòng nhập mã dự phòng hợp lệ." : "Vui lòng nhập đủ 6 chữ số OTP.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/auth/2fa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          challengeToken: challenge.token,
          code: trimmedCode,
        }),
      });

      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
        if (data.code === "CHALLENGE_EXPIRED") {
          setChallenge(null);
          setOtpCode("");
          setError(data.error || "Phiên xác thực 2FA đã hết hạn, vui lòng đăng nhập lại.");
          return;
        }
        if (res.status === 423 || res.status === 429) {
          setError(data.error || mapLoginErrorMessage(res.status, data.error, res.headers.get("Retry-After")));
          return;
        }
        setError(data.error || "Mã xác thực 2FA không chính xác.");
        return;
      }

      router.push(nextPath);
      router.refresh();
    } catch {
      setError("Không thể kết nối máy chủ xác thực 2FA. Vui lòng thử lại.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#0066cc] text-white font-black text-lg shadow-sm">
              P
            </div>
            <div>
              <div className="text-sm font-black text-[#0066cc] tracking-tight">POSmangement</div>
              <div className="text-xs font-medium text-slate-600">Cổng quản trị hệ thống &amp; vận hành</div>
            </div>
          </div>

          <h1 className="mt-6 text-2xl font-black text-slate-900 tracking-tight flex items-center gap-2">
            <ShieldCheck size={22} className="text-[#0066cc]" />
            {challenge ? "Xác thực 2 lớp (2FA)" : "Đăng nhập Quản trị"}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {challenge
              ? `Nhập mã OTP 6 chữ số từ ứng dụng xác thực cho tài khoản ${challenge.email}.`
              : "Vui lòng đăng nhập bằng tài khoản Admin hoặc Quản lý chi nhánh."}
          </p>

          {challenge ? (
            <form className="mt-6 space-y-4" onSubmit={onSubmitTwoFactor}>
              <div>
                <label htmlFor="admin-2fa-code" className="block text-sm font-semibold text-slate-700">
                  {useBackupCode ? "Mã dự phòng (Backup Code)" : "Mã xác thực TOTP (6 chữ số)"}
                </label>
                <input
                  id="admin-2fa-code"
                  type="text"
                  required
                  autoFocus
                  inputMode={useBackupCode ? "text" : "numeric"}
                  maxLength={useBackupCode ? 16 : 8}
                  className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-base font-bold tracking-widest text-slate-900 focus:border-[#0066cc]"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  placeholder={useBackupCode ? "XXXX-XXXX" : "123456"}
                  autoComplete="one-time-code"
                />
              </div>

              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setUseBackupCode((prev) => !prev);
                    setOtpCode("");
                    setError(null);
                  }}
                  className="font-bold text-[#0066cc] hover:underline"
                >
                  {useBackupCode ? "Dùng mã OTP từ ứng dụng" : "Dùng mã dự phòng (Backup Code)"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setChallenge(null);
                    setOtpCode("");
                    setError(null);
                  }}
                  className="font-semibold text-slate-600 hover:text-slate-900 hover:underline"
                >
                  Quay lại đăng nhập
                </button>
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-semibold text-rose-700"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-xl bg-[#0066cc] px-4 py-3 text-sm font-bold text-white hover:bg-[#0052a3] disabled:opacity-50 transition shadow-sm"
              >
                {loading ? "Đang xác thực 2FA…" : "Xác nhận mã 2FA"}
              </button>
            </form>
          ) : (
            <form className="mt-6 space-y-4" onSubmit={onSubmit}>
            <div>
              <label htmlFor="admin-branch" className="block text-sm font-semibold text-slate-700">
                Chi nhánh làm việc
              </label>
              <select
                id="admin-branch"
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-[#0066cc]"
                value={branchId}
                onChange={(e) => setBranchId(e.target.value)}
                disabled={branchLoading}
              >
                <option value="">Tất cả chi nhánh (HQ Admin)</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
              {branchError && (
                <div
                  role="alert"
                  className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800"
                >
                  <span>{branchError}</span>
                  <button
                    type="button"
                    onClick={() => void loadBranches()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md bg-amber-700 px-2.5 py-1 font-bold text-white hover:bg-amber-800"
                  >
                    <RefreshCw size={12} />
                    Thử lại
                  </button>
                </div>
              )}
            </div>

            <div>
              <label htmlFor="admin-email" className="block text-sm font-semibold text-slate-700">
                Email quản trị
              </label>
              <input
                id="admin-email"
                type="email"
                required
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0066cc]"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@krinnt.local"
                autoComplete="email"
              />
            </div>

            <div>
              <label htmlFor="admin-password" className="block text-sm font-semibold text-slate-700">
                Mật khẩu
              </label>
              <input
                id="admin-password"
                type="password"
                required
                minLength={6}
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0066cc]"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                autoComplete="current-password"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-semibold text-rose-700"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-xl bg-[#0066cc] px-4 py-3 text-sm font-bold text-white hover:bg-[#0052a3] disabled:opacity-50 transition shadow-sm"
            >
              {loading ? "Đang xác thực…" : "Đăng nhập"}
            </button>
            </form>
          )}

          <div className="mt-6 pt-5 border-t border-slate-200 flex items-center justify-between text-sm">
            <Link
              href="/pos"
              className="inline-flex items-center gap-1.5 font-bold text-[#0066cc] hover:underline"
            >
              <Store size={16} />
              Mở màn hình POS
            </Link>
            <Link href="/kds" className="font-semibold text-slate-600 hover:text-slate-900 hover:underline">
              Màn hình Bếp KDS
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
