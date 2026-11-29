"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  BellRing,
  PackageSearch,
  RefreshCw,
  TrendingUp,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { formatVnd } from "@/lib/format";

type ForecastPoint = {
  date: string;
  dayOfWeekLabel: string;
  expectedRevenue: number;
  lowRevenue: number;
  highRevenue: number;
  seasonalFactor: number;
};

type MaterialForecast = {
  materialId: string;
  materialName: string;
  unit: string;
  currentStock: number;
  minThreshold: number;
  dailyConsumption: number;
  daysOfSupply: number | null;
  projected7dUsage: number;
  suggestedReorderQty: number;
  severity: "CRITICAL" | "WARNING" | "OK";
};

type ProactiveAlert = {
  id: string;
  category: string;
  severity: "CRITICAL" | "WARNING";
  title: string;
  detail: string;
};

export default function AdminForecastsPage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [horizon, setHorizon] = useState<7 | 14 | 30>(14);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forecastPoints, setForecastPoints] = useState<ForecastPoint[]>([]);
  const [totalExpected, setTotalExpected] = useState(0);
  const [dailyBaseline, setDailyBaseline] = useState(0);
  const [trendPct, setTrendPct] = useState(0);
  const [materials, setMaterials] = useState<MaterialForecast[]>([]);
  const [alerts, setAlerts] = useState<ProactiveAlert[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(withBranchParam(`/api/admin/forecasts?horizon=${horizon}`), {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Không thể tải dữ liệu dự báo");
      const data = (await res.json()) as {
        revenueForecast: {
          points: ForecastPoint[];
          totalExpectedRevenue: number;
          dailyBaseline: number;
          trendPct: number;
        };
        materialForecasts: MaterialForecast[];
        alerts: ProactiveAlert[];
      };
      setForecastPoints(data.revenueForecast?.points ?? []);
      setTotalExpected(data.revenueForecast?.totalExpectedRevenue ?? 0);
      setDailyBaseline(data.revenueForecast?.dailyBaseline ?? 0);
      setTrendPct(data.revenueForecast?.trendPct ?? 0);
      setMaterials(data.materialForecasts ?? []);
      setAlerts(data.alerts ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi tải dự báo");
    } finally {
      setLoading(false);
    }
  }, [horizon, withBranchParam]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadData();
    });
    return () => {
      active = false;
    };
  }, [effectiveBranchId, loadData]);

  return (
    <AppShell
      title="Dự báo & Cảnh báo thông minh"
      subtitle="Dự báo doanh thu theo mùa vụ ngày trong tuần, dự báo tiêu thụ nguyên liệu BOM và trung tâm cảnh báo tồn kho / HSD / công nợ."
      right={
        <div className="flex items-center gap-2">
          {([7, 14, 30] as const).map((h) => (
            <button
              key={h}
              type="button"
              onClick={() => setHorizon(h)}
              className={`h-9 rounded-xl px-3 text-xs font-bold ${
                horizon === h
                  ? "bg-[#0066cc] text-white"
                  : "border border-slate-200 bg-white text-slate-700"
              }`}
            >
              {h} ngày
            </button>
          ))}
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700"
          >
            <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-800">
            {error}
          </div>
        )}

        {/* KPI Strip */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
            <div className="text-xs font-semibold text-slate-500">
              Dự báo doanh thu {horizon} ngày tới
            </div>
            <div className="mt-1 text-xl font-black text-[#0066cc]">{formatVnd(totalExpected)}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
            <div className="text-xs font-semibold text-slate-500">Doanh thu cơ sở / ngày</div>
            <div className="mt-1 text-xl font-black text-slate-900">{formatVnd(dailyBaseline)}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
            <div className="text-xs font-semibold text-slate-500">Xu hướng tăng trưởng</div>
            <div
              className={`mt-1 text-xl font-black ${
                trendPct >= 0 ? "text-emerald-700" : "text-rose-600"
              }`}
            >
              {trendPct >= 0 ? `+${trendPct}%` : `${trendPct}%`}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
            <div className="text-xs font-semibold text-slate-500">Cảnh báo cần xử lý</div>
            <div className="mt-1 text-xl font-black text-amber-600">{alerts.length}</div>
          </div>
        </div>

        {/* Chart + Alerts */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs lg:col-span-8">
            <h3 className="mb-4 flex items-center gap-2 text-sm font-black text-slate-900">
              <TrendingUp size={17} className="text-[#0066cc]" /> Biểu đồ dự báo doanh thu {horizon}{" "}
              ngày tới
            </h3>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={forecastPoints}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis
                    dataKey="date"
                    tickFormatter={(v: string) => v.slice(5)}
                    tick={{ fontSize: 11 }}
                  />
                  <YAxis
                    tickFormatter={(v: number) => `${Math.round(v / 1_000_000)}tr`}
                    tick={{ fontSize: 11 }}
                  />
                  <Tooltip
                    formatter={(value) => formatVnd(Number(value ?? 0))}
                    labelFormatter={(lbl) => `Ngày ${String(lbl ?? "")}`}
                  />
                  <Area
                    type="monotone"
                    dataKey="expectedRevenue"
                    name="Dự kiến"
                    stroke="#0066cc"
                    fill="#dbeafe"
                    strokeWidth={2}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs lg:col-span-4">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-black text-slate-900">
              <BellRing size={16} className="text-amber-500" /> Trung tâm cảnh báo ({alerts.length})
            </h3>
            <div className="max-h-72 space-y-2 overflow-y-auto text-xs">
              {alerts.length === 0 ? (
                <div className="py-10 text-center text-slate-400">
                  Mọi chỉ số tồn kho, hạn sử dụng và công nợ đều an toàn.
                </div>
              ) : (
                alerts.map((a) => (
                  <div
                    key={a.id}
                    className={`rounded-xl border p-3 ${
                      a.severity === "CRITICAL"
                        ? "border-rose-200 bg-rose-50/70"
                        : "border-amber-200 bg-amber-50/70"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-bold text-slate-900">
                      <AlertTriangle
                        size={14}
                        className={
                          a.severity === "CRITICAL" ? "text-rose-600" : "text-amber-600"
                        }
                      />
                      {a.title}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-600">{a.detail}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* BOM Ingredient Consumption Forecast Table */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-black text-slate-900">
            <PackageSearch size={17} className="text-[#0066cc]" /> Dự báo tiêu thụ nguyên liệu &amp;
            Gợi ý nhập hàng (14 ngày qua)
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-bold text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">Nguyên liệu</th>
                  <th className="px-3 py-2.5 text-right">Tồn hiện tại</th>
                  <th className="px-3 py-2.5 text-right">Định mức tối thiểu</th>
                  <th className="px-3 py-2.5 text-right">Tiêu thụ TB/ngày</th>
                  <th className="px-3 py-2.5 text-center">Dự kiến đủ dùng</th>
                  <th className="px-3 py-2.5 text-right">Gợi ý nhập thêm (7 ngày)</th>
                  <th className="px-3 py-2.5">Mức độ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {materials.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-400">
                      Chưa có dữ liệu tồn kho nguyên liệu.
                    </td>
                  </tr>
                ) : (
                  materials.map((m) => (
                    <tr key={m.materialId} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2.5 font-bold text-slate-900">
                        {m.materialName} ({m.unit})
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold">{m.currentStock}</td>
                      <td className="px-3 py-2.5 text-right text-slate-500">{m.minThreshold}</td>
                      <td className="px-3 py-2.5 text-right font-semibold text-[#0066cc]">
                        {m.dailyConsumption} {m.unit}
                      </td>
                      <td className="px-3 py-2.5 text-center font-bold">
                        {m.daysOfSupply !== null ? `${m.daysOfSupply} ngày` : "—"}
                      </td>
                      <td className="px-3 py-2.5 text-right font-black text-emerald-700">
                        {m.suggestedReorderQty > 0 ? `+${m.suggestedReorderQty} ${m.unit}` : "Đủ dùng"}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            m.severity === "CRITICAL"
                              ? "bg-rose-100 text-rose-800"
                              : m.severity === "WARNING"
                                ? "bg-amber-100 text-amber-800"
                                : "bg-emerald-100 text-emerald-800"
                          }`}
                        >
                          <BarChart3 size={10} />
                          {m.severity === "CRITICAL"
                            ? "Khẩn cấp"
                            : m.severity === "WARNING"
                              ? "Sắp hết"
                              : "An toàn"}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
