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

