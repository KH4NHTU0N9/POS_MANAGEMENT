"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import {
  CheckCircle2,
  ChefHat,
  Clock3,
  QrCode,
  RefreshCw,
  ShoppingBag,
  Sparkles,
  Tag,
  UserRound,
  Wifi,
  WifiOff,
} from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";
import {
  formatQty,
  playPaymentChime,
  type DisplayStateClientPayload,
} from "@/components/pos/types";

type FeaturedProduct = {
  id: string;
  name: string;
  description: string | null;
  imageUrl: string;
  unit: string;
  categoryName: string;
  minPrice: number;
  price: number;
};

type DisplayPromotion = {
  id: string;
  code: string;
  name: string;
  scope: string;
  discountType: string;
  discountValue: number;
};

type DisplaySlide = {
  title: string;
  subtitle?: string;
  imageUrl?: string;
  badge?: string;
};

type DisplayHydrationResponse = {
  branchId: string;
  branchName: string;
  storeName: string;
  state: DisplayStateClientPayload | null;
  featuredProducts: FeaturedProduct[];
  promotions?: DisplayPromotion[];
  slides?: DisplaySlide[];
  error?: string;
};

export default function CustomerFacingDisplayPage() {
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [branchId, setBranchId] = useState<string>("");
  const [branchName, setBranchName] = useState<string>("");
  const [storeName, setStoreName] = useState<string>("POSmangement");
  const [displayToken, setDisplayToken] = useState<string | null>(null);
  const [featuredProducts, setFeaturedProducts] = useState<FeaturedProduct[]>([]);
  const [promotions, setPromotions] = useState<DisplayPromotion[]>([]);
  const [slides, setSlides] = useState<DisplaySlide[]>([]);
  const [displayState, setDisplayState] = useState<DisplayStateClientPayload | null>(null);
  const [socketConnected, setSocketConnected] = useState(false);
  const [nowDate, setNowDate] = useState<Date | null>(null);
  const [spotlightIndex, setSpotlightIndex] = useState(0);

  const lastPaidSigRef = useRef<string | null>(null);
  const paidResetTimerRef = useRef<number | null>(null);
  const socketRef = useRef<Socket | null>(null);

  // Live clock (starts after mount to avoid hydration mismatch)
  useEffect(() => {
    const tick = () => setNowDate(new Date());
    const initTimer = window.setTimeout(tick, 0);
    const interval = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(interval);
    };
  }, []);

  // Rotate featured product or custom slide spotlight every 6s when IDLE
  const slideCycleCount = slides.length > 0 ? slides.length : featuredProducts.length;
  useEffect(() => {
    if (slideCycleCount <= 1) return;
    const interval = window.setInterval(() => {
      setSpotlightIndex((prev) => (prev + 1) % slideCycleCount);
    }, 6000);
    return () => window.clearInterval(interval);
  }, [slideCycleCount]);

  const applyIncomingDisplayState = useCallback((next: DisplayStateClientPayload | null) => {
    if (paidResetTimerRef.current !== null) {
      window.clearTimeout(paidResetTimerRef.current);
      paidResetTimerRef.current = null;
    }

    setDisplayState(next);

    if (next && next.mode === "PAID") {
      const paidSig = `${next.orderCode ?? ""}|${next.updatedAt ?? ""}|${next.totalAmount}`;
      if (lastPaidSigRef.current !== paidSig) {
        lastPaidSigRef.current = paidSig;
        playPaymentChime();
      }
      paidResetTimerRef.current = window.setTimeout(() => {
        setDisplayState((cur) => (cur?.mode === "PAID" ? null : cur));
        paidResetTimerRef.current = null;
      }, 8000);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (paidResetTimerRef.current !== null) {
        window.clearTimeout(paidResetTimerRef.current);
      }
    };
  }, []);

  const hydrateDisplay = useCallback(
    async (tokenOverride?: string | null) => {
      const token =
        tokenOverride !== undefined
          ? tokenOverride
          : typeof window !== "undefined"
            ? new URLSearchParams(window.location.search).get("token")?.trim() || null
            : null;

      try {
        const endpoint = token
          ? `/api/pos/display/state?token=${encodeURIComponent(token)}`
          : "/api/pos/display/state";
        const res = await fetch(endpoint, {
          credentials: "include",
          cache: "no-store",
        });
        setDisplayToken(token);
        const body = (await res.json().catch(() => ({}))) as Partial<DisplayHydrationResponse>;

        if (!res.ok || !body.branchId) {
          setAuthError(
            body.error ||
              "Chưa ghép nối màn hình khách. Vui lòng mở từ nút Màn hình khách trên POS hoặc kiểm tra mã ?token=.",
          );
          setLoading(false);
          return;
        }

        setAuthError(null);
        setBranchId(body.branchId);
        setBranchName(body.branchName || "");
        setStoreName(body.storeName || body.branchName || "POSmangement");
        setFeaturedProducts(Array.isArray(body.featuredProducts) ? body.featuredProducts : []);
        setPromotions(Array.isArray(body.promotions) ? body.promotions : []);
        setSlides(Array.isArray(body.slides) ? body.slides : []);
        applyIncomingDisplayState(body.state ?? null);
      } catch {
        setAuthError("Không thể kết nối máy chủ POS. Đang thử lại...");
      } finally {
        setLoading(false);
      }
    },
    [applyIncomingDisplayState],
  );

  // Initial hydration from window.location.search (no un-suspended useSearchParams)
  useEffect(() => {
    let alive = true;
    const tokenFromUrl =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("token")?.trim() || null
        : null;

    async function loadInitial() {
      try {
        const endpoint = tokenFromUrl
          ? `/api/pos/display/state?token=${encodeURIComponent(tokenFromUrl)}`
          : "/api/pos/display/state";
        const res = await fetch(endpoint, {
          credentials: "include",
          cache: "no-store",
        });
        if (!alive) return;
        setDisplayToken(tokenFromUrl);
        const body = (await res.json().catch(() => ({}))) as Partial<DisplayHydrationResponse>;
        if (!alive) return;

        if (!res.ok || !body.branchId) {
          setAuthError(
            body.error ||
              "Chưa ghép nối màn hình khách. Vui lòng mở từ nút Màn hình khách trên POS hoặc kiểm tra mã ?token=.",
          );
          setLoading(false);
          return;
        }

        setAuthError(null);
        setBranchId(body.branchId);
        setBranchName(body.branchName || "");
        setStoreName(body.storeName || body.branchName || "POSmangement");
        setFeaturedProducts(Array.isArray(body.featuredProducts) ? body.featuredProducts : []);
        setPromotions(Array.isArray(body.promotions) ? body.promotions : []);
        setSlides(Array.isArray(body.slides) ? body.slides : []);
        applyIncomingDisplayState(body.state ?? null);
      } catch {
        if (alive) {
          setAuthError("Không thể kết nối máy chủ POS. Đang thử lại...");
        }
      } finally {
        if (alive) {
          setLoading(false);
        }
      }
    }

    void loadInitial();
    return () => {
      alive = false;
    };
  }, [applyIncomingDisplayState]);

  // Dedicated Socket.IO display connection with automatic reconnect re-join & pageshow recovery
  useEffect(() => {
    if (!branchId) return;
    let alive = true;
    let localSocket: Socket | null = null;

    const handleDisplayEvent = (incoming: DisplayStateClientPayload | null) => {
      if (!alive || !incoming) return;
      applyIncomingDisplayState(incoming);
    };

    const connectSocket = async () => {
      try {
        await fetch("/api/socket", { credentials: "include" }).catch(() => undefined);
        if (!alive) return;

        const nextSocket = io({
          path: "/api/socketio",
          addTrailingSlash: false,
          withCredentials: true,
          auth: displayToken ? { displayToken } : undefined,
          reconnection: true,
          reconnectionAttempts: Infinity,
          reconnectionDelay: 1000,
          reconnectionDelayMax: 10000,
        });

        localSocket = nextSocket;
        socketRef.current = nextSocket;

        const joinDisplayRoom = () => {
          setSocketConnected(true);
          nextSocket.emit("join:branch", { branchId, scope: "display" });
        };

        nextSocket.on("connect", joinDisplayRoom);
        nextSocket.on("disconnect", () => {
          if (alive) setSocketConnected(false);
        });
        nextSocket.on("connect_error", () => {
          if (alive) setSocketConnected(false);
        });
        nextSocket.on("display:state", handleDisplayEvent);

        if (nextSocket.connected) {
          joinDisplayRoom();
        }
      } catch {
        if (alive) setSocketConnected(false);
      }
    };

    void connectSocket();

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        if (socketRef.current && !socketRef.current.connected) {
          socketRef.current.connect();
        }
        void hydrateDisplay(displayToken);
      }
    };

    const handleOnline = () => {
      if (socketRef.current && !socketRef.current.connected) {
        socketRef.current.connect();
      }
      void hydrateDisplay(displayToken);
    };

    window.addEventListener("pageshow", handlePageShow);
    window.addEventListener("online", handleOnline);

    return () => {
      alive = false;
      window.removeEventListener("pageshow", handlePageShow);
      window.removeEventListener("online", handleOnline);
      if (localSocket) {
        localSocket.off("display:state", handleDisplayEvent);
        localSocket.disconnect();
      }
      if (socketRef.current === localSocket) {
        socketRef.current = null;
      }
    };
  }, [applyIncomingDisplayState, branchId, displayToken, hydrateDisplay]);

  const effectiveMode: DisplayStateClientPayload["mode"] = displayState?.mode ?? "IDLE";

  const clockTimeStr = useMemo(() => {
    if (!nowDate) return "--:--:--";
    return nowDate.toLocaleTimeString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  }, [nowDate]);

  const clockDateStr = useMemo(() => {
    if (!nowDate) return "";
    return nowDate.toLocaleDateString("vi-VN", {
      weekday: "long",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  }, [nowDate]);

  const brandHeadline = useMemo(() => {
    const clean = storeName.trim();
    if (!clean) return "POSmangement";
    if (clean.toLowerCase().includes("posmangement")) return clean;
    return `${clean} — POSmangement`;
  }, [storeName]);

  const spotlightProduct = featuredProducts[spotlightIndex % Math.max(1, featuredProducts.length)] ?? null;

  if (loading) {
    return (
      <div className="flex min-h-screen w-full flex-col items-center justify-center bg-[#f8fafc] p-8 text-slate-900">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[#0066cc] text-2xl font-black text-white shadow-lg">
          P
        </div>
        <h1 className="mt-4 text-xl font-black tracking-tight text-slate-900">
          POSmangement
        </h1>
        <p className="mt-1.5 text-sm font-semibold text-slate-500">
          Đang đồng bộ màn hình hiển thị khách hàng...
        </p>
      </div>
    );
  }

  if (authError && !branchId) {
    return (
      <div className="flex min-h-screen w-full flex-col items-center justify-center bg-[#f8fafc] p-6 text-slate-900">
        <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-xl">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-50 text-[#0066cc]">
            <QrCode size={28} />
          </div>
          <h1 className="mt-4 text-xl font-black text-slate-900">
            Màn hình hiển thị khách hàng
          </h1>
          <p className="mt-2 text-sm font-medium text-slate-600">{authError}</p>
          <p className="mt-3 rounded-xl bg-slate-50 px-4 py-3 text-xs font-semibold text-slate-600">
            Trên màn hình Thu ngân <span className="font-black text-[#0066cc]">/pos</span>, bấm nút{" "}
            <span className="font-black text-slate-900">&ldquo;Màn hình khách&rdquo;</span> để mở
            đường dẫn ghép nối tự động theo chi nhánh.
          </p>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void hydrateDisplay();
            }}
            className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[#0066cc] px-5 py-2.5 text-sm font-black text-white hover:bg-[#0052a3] transition"
          >
            <RefreshCw size={16} />
            <span>Thử kết nối lại</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen w-full flex-col bg-[#f8fafc] text-slate-900 select-none">
      {/* Clean Top Brand Strip (Zero Admin Chrome) */}
      <header className="shrink-0 border-b border-slate-200 bg-white px-5 py-3.5 sm:px-8 shadow-2xs">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#0066cc] text-lg font-black text-white shadow-sm">
              P
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-lg sm:text-xl font-black tracking-tight text-slate-950">
                {brandHeadline}
              </h1>
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                {branchName && branchName !== storeName && (
                  <span className="truncate">{branchName}</span>
                )}
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${
                    socketConnected
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-amber-50 text-amber-700"
                  }`}
                >
                  {socketConnected ? <Wifi size={12} /> : <WifiOff size={12} />}
                  {socketConnected ? "Đang đồng bộ trực tiếp" : "Đang kết nối lại..."}
                </span>
              </div>
            </div>
          </div>

          <div className="shrink-0 text-right">
            <div className="inline-flex items-center gap-1.5 text-xl sm:text-2xl font-black tabular-nums text-[#0066cc]">
              <Clock3 size={20} className="shrink-0" />
              <span>{clockTimeStr}</span>
            </div>
            {clockDateStr && (
              <div className="text-xs font-semibold capitalize text-slate-500">{clockDateStr}</div>
            )}
          </div>
        </div>
      </header>

      {/* Main Content by Display Mode */}
      <main className="mx-auto flex min-h-0 w-full max-w-7xl flex-1 flex-col p-5 sm:p-8">
        {/* STATE 1: IDLE — Store Showcase + Promo Banner */}
        {effectiveMode === "IDLE" && (
          <div className="flex flex-1 flex-col gap-6">
            {/* Hero Spotlight + Promo Strip */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
              <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#0066cc] via-[#0057b3] to-[#003d80] p-6 sm:p-8 text-white shadow-lg">
                <div className="flex h-full flex-col justify-between gap-4 sm:flex-row sm:items-center">
                  <div className="max-w-md space-y-2.5">
                    {slides.length > 0 ? (
                      (() => {
                        const activeSlide = slides[spotlightIndex % slides.length]!;
                        return (
                          <>
                            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-black uppercase tracking-wider text-blue-50">
                              <Sparkles size={13} />
                              {activeSlide.badge || "Thông báo nổi bật"}
                            </span>
                            <h2 className="text-2xl sm:text-3xl font-black leading-tight">
                              {activeSlide.title}
                            </h2>
                            <p className="text-sm font-medium text-blue-100 line-clamp-3">
                              {activeSlide.subtitle ||
                                "Hương vị ẩm thực chuẩn vị, phục vụ nhanh chóng tại quán."}
                            </p>
                          </>
                        );
                      })()
                    ) : (
                      <>
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-black uppercase tracking-wider text-blue-50">
                          <Sparkles size={13} />
                          Món ngon đề xuất hôm nay
                        </span>
                        <h2 className="text-2xl sm:text-3xl font-black leading-tight">
                          {spotlightProduct
                            ? spotlightProduct.name
                            : "Chào mừng quý khách"}
                        </h2>
                        <p className="text-sm font-medium text-blue-100 line-clamp-2">
                          {spotlightProduct?.description ||
                            "Hương vị ẩm thực chuẩn vị, nguyên liệu tươi mới mỗi ngày — phục vụ nhanh chóng cùng POSmangement."}
                        </p>
                        {spotlightProduct && (
                          <div className="pt-1">
                            <span className="inline-block rounded-2xl bg-white px-4 py-2 text-lg font-black text-[#0066cc] shadow-sm">
                              {formatVnd(spotlightProduct.price)}
                              {spotlightProduct.unit ? ` / ${spotlightProduct.unit}` : ""}
                            </span>
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {(slides.length > 0 ? slides[spotlightIndex % slides.length]?.imageUrl : spotlightProduct?.imageUrl) && (
                    <div className="h-44 w-full shrink-0 overflow-hidden rounded-2xl border-2 border-white/25 bg-white/10 shadow-lg sm:h-48 sm:w-52">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={(slides.length > 0 ? slides[spotlightIndex % slides.length]?.imageUrl : spotlightProduct?.imageUrl) ?? ""}
                        alt={slides.length > 0 ? (slides[spotlightIndex % slides.length]?.title ?? "Slide") : (spotlightProduct?.name ?? "Món nổi bật")}
                        className="h-full w-full object-cover"
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Promo Banner Cards */}
              <div className="flex flex-col justify-between gap-3 rounded-3xl border border-blue-200 bg-white p-6 shadow-sm">
                <div className="flex items-center gap-2 text-sm font-black uppercase tracking-wider text-[#0066cc]">
                  <Tag size={16} />
                  <span>Chương trình ưu đãi đang áp dụng</span>
                </div>
                <div className="space-y-3">
                  {promotions.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-blue-200 bg-blue-50/50 px-4 py-5 text-center text-xs font-semibold text-slate-600">
                      Quý khách hãy đăng ký thành viên bằng số điện thoại để tích điểm đổi quà ngay hôm nay!
                    </div>
                  ) : (
                    promotions.map((promo) => (
                      <div
                        key={promo.id}
                        className="flex items-center justify-between gap-3 rounded-2xl border border-blue-100 bg-blue-50/70 px-4 py-3.5"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-black text-slate-900">{promo.name}</div>
                          <div className="text-xs font-semibold text-slate-600">
                            {promo.scope} ·{" "}
                            {promo.discountType === "PERCENT"
                              ? `Giảm ${promo.discountValue}%`
                              : promo.discountValue > 0
                                ? `Giảm ${formatVnd(promo.discountValue)}`
                                : "Ưu đãi đặc biệt"}
                          </div>
                        </div>
                        <span className="shrink-0 rounded-xl bg-[#0066cc] px-3 py-1.5 font-mono text-sm font-black tracking-wider text-white shadow-xs">
                          {promo.code}
                        </span>
                      </div>
                      <span className="shrink-0 rounded-xl bg-[#0066cc] px-3 py-1.5 font-mono text-sm font-black tracking-wider text-white shadow-xs">
                        {promo.code}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="text-xs font-semibold text-slate-500">
                  Hỏi nhân viên thu ngân hoặc tích điểm thành viên để nhận ưu đãi ngay trên hóa đơn.
                </div>
              </div>
            </div>

            {/* Featured Menu Grid Showcase */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-black uppercase tracking-wider text-slate-700">
                  Thực đơn nổi bật
                </h3>
                <span className="text-xs font-bold text-slate-500">
                  {featuredProducts.length} món đặc sắc
                </span>
              </div>

              {featuredProducts.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-slate-300 bg-white py-16 text-center">
                  <ChefHat size={40} className="text-slate-300" />
                  <p className="mt-3 text-base font-bold text-slate-600">
                    Kính chào quý khách! Vui lòng gọi món tại quầy.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                  {featuredProducts.slice(0, 8).map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
                    >
                      <div className="relative h-36 w-full bg-slate-100">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={item.imageUrl}
                          alt={item.name}
                          className="h-full w-full object-cover"
                        />
                        <span className="absolute left-2.5 top-2.5 rounded-lg bg-slate-900/75 px-2 py-0.5 text-[10px] font-bold text-white backdrop-blur-[2px]">
                          {item.categoryName}
                        </span>
                      </div>
                      <div className="flex flex-1 flex-col p-3.5">
                        <div className="line-clamp-2 text-sm font-black text-slate-900">
                          {item.name}
                        </div>
                        <div className="mt-auto pt-2 text-base font-black text-[#0066cc]">
                          {formatVnd(item.price)}
                          {item.unit && item.unit !== "Phần" ? (
                            <span className="text-xs font-bold text-slate-500"> / {item.unit}</span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* STATE 2: CART — Clean Left/Right Split Itemized Live Order */}
        {effectiveMode === "CART" && displayState && (
          <div className="grid flex-1 grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_400px]">
            {/* Left: Itemized Dish List */}
            <section className="flex min-h-0 flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-6 py-4">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="inline-flex items-center gap-1.5 rounded-xl bg-[#0066cc] px-3.5 py-1.5 text-sm font-black text-white">
                    <ShoppingBag size={16} />
                    {displayState.tableName || "Khách tại quầy"}
                  </span>
                  {displayState.orderCode && (
                    <span className="rounded-xl bg-blue-50 px-3 py-1.5 font-mono text-sm font-black text-[#0066cc]">
                      {displayState.orderCode}
                    </span>
                  )}
                </div>

                {displayState.customerName && (
                  <div className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm font-bold text-slate-700">
                    <UserRound size={15} className="text-[#0066cc]" />
                    <span>{displayState.customerName}</span>
                  </div>
                )}
              </div>

              <div className="flex-1 overflow-y-auto px-6 py-3">
                {displayState.items.length === 0 ? (
                  <div className="py-16 text-center text-base font-bold text-slate-400">
                    Đang chuẩn bị đơn hàng...
                  </div>
                ) : (
                  <table className="w-full text-left">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs font-black uppercase tracking-wider text-slate-500">
                        <th className="py-3 pr-3">Món ăn / Đồ uống</th>
                        <th className="py-3 px-2 text-center">Số lượng</th>
                        <th className="py-3 px-2 text-right">Đơn giá</th>
                        <th className="py-3 pl-2 text-right">Thành tiền</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {displayState.items.map((item, idx) => (
                        <tr key={`${item.name}-${idx}`} className="text-base">
                          <td className="py-3.5 pr-3">
                            <div className="font-bold text-slate-950">
                              {item.name}
                              {item.variantName ? (
                                <span className="ml-1.5 text-sm font-semibold text-slate-500">
                                  ({item.variantName})
                                </span>
                              ) : null}
                            </div>
                            {item.note && (
                              <div className="mt-0.5 text-xs font-semibold text-amber-700">
                                Ghi chú: {item.note}
                              </div>
                            )}
                          </td>
                          <td className="py-3.5 px-2 text-center font-black tabular-nums text-slate-900 whitespace-nowrap">
                            {formatQty(item.quantity)}
                            {item.unit && item.unit !== "Phần" ? (
                              <span className="ml-1 text-xs font-bold text-slate-500">
                                {item.unit}
                              </span>
                            ) : null}
                          </td>
                          <td className="py-3.5 px-2 text-right font-semibold tabular-nums text-slate-600 whitespace-nowrap">
                            {formatVnd(item.unitPrice)}
                          </td>
                          <td className="py-3.5 pl-2 text-right font-black tabular-nums text-slate-950 whitespace-nowrap">
                            {formatVnd(item.lineTotal)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </section>

            {/* Right: Bold High-Contrast Summary Panel */}
            <aside className="flex flex-col justify-between rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
              <div className="space-y-4">
                <div className="text-xs font-black uppercase tracking-wider text-slate-500">
                  Chi tiết thanh toán
                </div>

                <div className="space-y-3 text-base">
                  <div className="flex items-center justify-between text-slate-600">
                    <span className="font-semibold">Tạm tính</span>
                    <span className="font-bold tabular-nums text-slate-900">
                      {formatVnd(displayState.subtotal)}
                    </span>
                  </div>

                  {toNumber(displayState.discount, 0) > 0 && (
                    <div className="flex items-center justify-between text-emerald-700">
                      <span className="font-semibold">Giảm giá / Khuyến mại</span>
                      <span className="font-black tabular-nums">
                        -{formatVnd(displayState.discount)}
                      </span>
                    </div>
                  )}

                  {toNumber(displayState.pointsDiscount, 0) > 0 && (
                    <div className="flex items-center justify-between text-indigo-700">
                      <span className="font-semibold">Đổi điểm tích lũy</span>
                      <span className="font-black tabular-nums">
                        -{formatVnd(displayState.pointsDiscount)}
                      </span>
                    </div>
                  )}

                  {toNumber(displayState.serviceCharge, 0) > 0 && (
                    <div className="flex items-center justify-between text-slate-600">
                      <span className="font-semibold">Phí phục vụ</span>
                      <span className="font-bold tabular-nums text-slate-900">
                        {formatVnd(displayState.serviceCharge)}
                      </span>
                    </div>
                  )}

                  {toNumber(displayState.tax, 0) > 0 && (
                    <div className="flex items-center justify-between text-slate-600">
                      <span className="font-semibold">Thuế VAT</span>
                      <span className="font-bold tabular-nums text-slate-900">
                        {formatVnd(displayState.tax)}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="mt-6 space-y-4 border-t-2 border-dashed border-slate-200 pt-5">
                <div>
                  <div className="text-xs font-black uppercase tracking-wider text-slate-500">
                    TỔNG CỘNG
                  </div>
                  <div className="mt-1 text-4xl sm:text-5xl font-black tracking-tight tabular-nums text-[#0066cc]">
                    {formatVnd(displayState.totalAmount)}
                  </div>
                </div>
                <div className="rounded-2xl bg-blue-50 px-4 py-3 text-xs font-bold text-[#0066cc]">
                  Quý khách vui lòng kiểm tra lại các món và số tiền trước khi thanh toán.
                </div>
              </div>
            </aside>
          </div>
        )}

        {/* STATE 3: PAYMENT — Enlarged Centered Dynamic VietQR + Live Summary */}
        {effectiveMode === "PAYMENT" && displayState && (
          <div className="grid flex-1 grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
            {/* Left/Center: Enlarged VietQR Card */}
            <section className="flex flex-col items-center justify-center rounded-3xl border-2 border-[#0066cc] bg-white p-6 sm:p-8 text-center shadow-lg">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-4 py-1.5 text-xs font-black uppercase tracking-wider text-[#0066cc]">
                <QrCode size={15} />
                Quét mã VietQR để thanh toán ngay
              </span>

              <div className="mt-3 text-4xl sm:text-5xl font-black tracking-tight tabular-nums text-[#0066cc]">
                {formatVnd(displayState.totalAmount)}
              </div>

              {displayState.qrUrl ? (
                <div className="mt-5 rounded-3xl border border-slate-200 bg-white p-4 shadow-md">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={displayState.qrUrl}
                    alt={`Mã VietQR thanh toán ${formatVnd(displayState.totalAmount)}`}
                    className="mx-auto h-72 w-72 sm:h-80 sm:w-80 object-contain"
                  />
                </div>
              ) : (
                <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 px-6 py-8 text-sm font-bold text-amber-900">
                  Đang tạo mã VietQR động — vui lòng chờ trong giây lát...
                </div>
              )}

              <div className="mt-5 w-full max-w-md space-y-2 rounded-2xl bg-slate-50 px-5 py-3.5 text-sm">
                {displayState.bankAccountLabel && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-500">Tài khoản nhận</span>
                    <span className="font-black text-slate-900">
                      {displayState.bankAccountLabel}
                    </span>
                  </div>
                )}
                {displayState.paymentRef && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-500">Nội dung CK</span>
                    <span className="rounded-lg bg-blue-100 px-2.5 py-0.5 font-mono text-sm font-black text-[#0066cc]">
                      {displayState.paymentRef}
                    </span>
                  </div>
                )}
              </div>

              <p className="mt-4 text-xs font-bold text-slate-500">
                Mở ứng dụng Ngân hàng hoặc Ví điện tử hỗ trợ VietQR 24/7 — hệ thống tự động xác nhận
                khi nhận tiền.
              </p>
            </section>

            {/* Right: Live Itemized Order Summary */}
            <aside className="flex min-h-0 flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <div className="text-xs font-black uppercase tracking-wider text-slate-500">
                    Tóm tắt hóa đơn
                  </div>
                  <div className="mt-0.5 text-lg font-black text-slate-950">
                    {displayState.tableName || "Khách tại quầy"}
                    {displayState.orderCode ? ` · ${displayState.orderCode}` : ""}
                  </div>
                </div>
                {displayState.customerName && (
                  <span className="rounded-xl bg-blue-50 px-3 py-1 text-xs font-bold text-[#0066cc]">
                    {displayState.customerName}
                  </span>
                )}
              </div>

              <div className="mt-3 flex-1 overflow-y-auto divide-y divide-slate-100">
                {displayState.items.map((item, idx) => (
                  <div
                    key={`${item.name}-${idx}`}
                    className="flex items-start justify-between gap-3 py-2.5 text-sm"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-slate-900">
                        {formatQty(item.quantity)}
                        {item.unit && item.unit !== "Phần" ? ` ${item.unit}` : ""} × {item.name}
                        {item.variantName ? ` (${item.variantName})` : ""}
                      </div>
                      {item.note && (
                        <div className="text-xs font-medium text-amber-700">{item.note}</div>
                      )}
                    </div>
                    <span className="shrink-0 font-black tabular-nums text-slate-900">
                      {formatVnd(item.lineTotal)}
                    </span>
                  </div>
                ))}
              </div>

              <div className="mt-4 space-y-1.5 border-t border-slate-200 pt-4 text-sm">
                <div className="flex justify-between text-slate-600">
                  <span>Tạm tính</span>
                  <span className="font-bold tabular-nums">{formatVnd(displayState.subtotal)}</span>
                </div>
                {toNumber(displayState.discount, 0) > 0 && (
                  <div className="flex justify-between font-bold text-emerald-700">
                    <span>Giảm giá</span>
                    <span>-{formatVnd(displayState.discount)}</span>
                  </div>
                )}
                {toNumber(displayState.pointsDiscount, 0) > 0 && (
                  <div className="flex justify-between font-bold text-indigo-700">
                    <span>Đổi điểm tích lũy</span>
                    <span>-{formatVnd(displayState.pointsDiscount)}</span>
                  </div>
                )}
                {toNumber(displayState.tax, 0) > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Thuế VAT</span>
                    <span className="font-bold tabular-nums">{formatVnd(displayState.tax)}</span>
                  </div>
                )}
                <div className="flex items-baseline justify-between border-t border-slate-200 pt-2.5 text-lg font-black text-slate-950">
                  <span>TỔNG CỘNG</span>
                  <span className="text-2xl text-[#0066cc] tabular-nums">
                    {formatVnd(displayState.totalAmount)}
                  </span>
                </div>
              </div>
            </aside>
          </div>
        )}

        {/* STATE 4: PAID — Celebratory Emerald Checkmark Card */}
        {effectiveMode === "PAID" && displayState && (
          <div className="flex flex-1 items-center justify-center py-6">
            <div className="w-full max-w-2xl rounded-3xl border-2 border-emerald-400 bg-gradient-to-b from-emerald-50 via-white to-white p-8 sm:p-12 text-center shadow-xl">
              <div className="mx-auto flex h-24 w-24 items-center justify-center rounded-full bg-emerald-500 text-white shadow-lg shadow-emerald-200">
                <CheckCircle2 size={56} strokeWidth={2.5} />
              </div>

              <h2 className="mt-6 text-3xl sm:text-4xl font-black tracking-tight text-emerald-900">
                Thanh toán thành công — Cảm ơn quý khách!
              </h2>

              <p className="mt-2 text-base font-bold text-emerald-700">
                {displayState.tableName ? `${displayState.tableName} · ` : ""}
                {displayState.orderCode ? `Hóa đơn ${displayState.orderCode}` : "Đã hoàn tất"}
                {displayState.customerName ? ` · ${displayState.customerName}` : ""}
              </p>

              <div className="mx-auto mt-8 max-w-md space-y-3 rounded-2xl border border-emerald-200 bg-white p-6 text-base shadow-xs">
                <div className="flex items-center justify-between text-slate-600">
                  <span className="font-bold">Tổng hóa đơn</span>
                  <span className="text-xl font-black tabular-nums text-slate-950">
                    {formatVnd(displayState.totalAmount)}
                  </span>
                </div>
                {toNumber(displayState.pointsDiscount, 0) > 0 && (
                  <div className="flex items-center justify-between text-indigo-700">
                    <span className="font-bold">Đã trừ đổi điểm</span>
                    <span className="font-black tabular-nums">
                      -{formatVnd(displayState.pointsDiscount)}
                    </span>
                  </div>
                )}
                {displayState.paidAmount !== undefined && (
                  <div className="flex items-center justify-between text-emerald-800">
                    <span className="font-bold">Khách đã thanh toán</span>
                    <span className="text-xl font-black tabular-nums">
                      {formatVnd(displayState.paidAmount)}
                    </span>
                  </div>
                )}
                {toNumber(displayState.changeAmount, 0) > 0 && (
                  <div className="flex items-center justify-between border-t border-emerald-100 pt-3 text-emerald-700">
                    <span className="font-black">Tiền thừa trả khách</span>
                    <span className="text-2xl font-black tabular-nums">
                      {formatVnd(displayState.changeAmount)}
                    </span>
                  </div>
                )}
              </div>

              <p className="mt-6 text-xs font-bold text-slate-500">
                Hẹn gặp lại quý khách lần sau · Màn hình tự động trở về trang chờ sau giây lát
              </p>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
