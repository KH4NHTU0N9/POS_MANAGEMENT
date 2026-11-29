"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, MapPin, Search, ShoppingBag, Store } from "lucide-react";

type StoreBranch = {
  id: string;
  name: string;
  slug: string;
  address: string;
};

export default function StoreDirectoryPage() {
  const router = useRouter();
  const [branches, setBranches] = useState<StoreBranch[]>([]);
  const [loading, setLoading] = useState(true);
  const [trackCode, setTrackCode] = useState("");

  useEffect(() => {
    fetch("/api/store", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { branches: [] }))
      .then((data: { branches?: StoreBranch[] }) => setBranches(data.branches ?? []))
      .finally(() => setLoading(false));
  }, []);

  function handleTrack(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = trackCode.trim();
    if (!cleaned) return;
    router.push(`/store/track/${encodeURIComponent(cleaned)}`);
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-[#0066cc] text-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-4 py-5">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white text-[#0066cc] shadow">
              <Store size={22} />
            </div>
            <div>
              <h1 className="text-xl font-black tracking-tight">POSmangement Online</h1>
              <p className="text-xs text-blue-100">
                Thực đơn điện tử &amp; Đặt món trực tuyến (Mang đi / Giao tận nơi)
              </p>
            </div>
          </div>

          <form onSubmit={handleTrack} className="flex items-center gap-2">
            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={trackCode}
                onChange={(e) => setTrackCode(e.target.value)}
                placeholder="Nhập mã đơn (UUID) để tra cứu..."
                className="h-9 w-64 rounded-xl bg-white pl-8 pr-3 text-xs font-medium text-slate-900 placeholder:text-slate-400"
              />
            </div>
            <button
              type="submit"
              className="h-9 rounded-xl bg-white/15 px-3 text-xs font-bold text-white hover:bg-white/25"
            >
              Tra cứu
            </button>
          </form>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-8">
        <div className="mb-6">
          <h2 className="text-lg font-black text-slate-900">Chọn chi nhánh đặt món</h2>
          <p className="text-sm text-slate-500">
            Xem thực đơn, áp mã voucher và thanh toán VietQR / MoMo / VNPay hoặc tiền mặt khi nhận hàng.
          </p>
        </div>

        {loading ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-36 animate-pulse rounded-2xl border border-slate-200 bg-white" />
            ))}
          </div>
        ) : branches.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
            Hiện chưa có chi nhánh nào đang mở đặt hàng trực tuyến.
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {branches.map((b) => (
              <Link
                key={b.id}
                href={`/store/${encodeURIComponent(b.slug)}`}
                className="group flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs transition hover:border-[#0066cc] hover:shadow-md"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                      Đang mở cửa
                    </span>
                    <ShoppingBag size={18} className="text-[#0066cc]" />
                  </div>
                  <h3 className="mt-3 text-base font-black text-slate-900 group-hover:text-[#0066cc]">
                    {b.name}
                  </h3>
                  <p className="mt-1 flex items-start gap-1.5 text-xs text-slate-500">
                    <MapPin size={14} className="mt-0.5 shrink-0 text-slate-400" />
                    <span>{b.address || "Phục vụ tại chỗ, mang đi & giao hàng"}</span>
                  </p>
                </div>
                <div className="mt-4 inline-flex items-center gap-1 text-xs font-bold text-[#0066cc]">
                  Xem thực đơn &amp; Đặt món <ArrowRight size={14} />
                </div>
              </Link>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
