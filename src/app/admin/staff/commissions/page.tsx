"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  Award,
  CheckCircle2,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { formatVnd } from "@/lib/format";

type CommissionRuleDto = {
  id: string;
  name: string;
  scope: "ORDER_REVENUE" | "PRODUCT_ITEM" | "SERVICE_PERFORMED";
  roleName: string | null;
  productName: string | null;
  categoryName: string | null;
  ratePercent: number;
  fixedAmount: number;
  minOrderAmount: number;
  isActive: boolean;
};

type LeaderboardEntry = {
  userId: string;
  name: string;
  role: string;
  handledOrders: number;
  estimatedCommission: number;
};

const SCOPE_LABELS: Record<string, string> = {
  ORDER_REVENUE: "Theo doanh thu đơn bán",
  PRODUCT_ITEM: "Theo món / nhóm món",
  SERVICE_PERFORMED: "Theo dịch vụ thực hiện",
};

export default function AdminStaffCommissionsPage() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();
  const isHqAdmin = Boolean(user?.role === "ADMIN" && !user.branchId);

  const [rules, setRules] = useState<CommissionRuleDto[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [products, setProducts] = useState<Array<{ id: string; name: string }>>([]);
  const [categories, setCategories] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"ORDER_REVENUE" | "PRODUCT_ITEM" | "SERVICE_PERFORMED">(
    "ORDER_REVENUE",
  );
  const [roleName, setRoleName] = useState("");
  const [productId, setProductId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [ratePct, setRatePct] = useState("2");
  const [fixedAmount, setFixedAmount] = useState("0");
  const [minOrderAmount, setMinOrderAmount] = useState("0");
  const [isGlobal, setIsGlobal] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(async () => {
    const res = await fetch(withBranchParam("/api/admin/hr/commissions"), {
      cache: "no-store",
    });
    if (!res.ok) throw new Error("Không thể tải cấu hình hoa hồng");
    const data = (await res.json()) as {
      rules: CommissionRuleDto[];
      leaderboard: LeaderboardEntry[];
      products: Array<{ id: string; name: string }>;
      categories: Array<{ id: string; name: string }>;
    };
    setRules(data.rules ?? []);
    setLeaderboard(data.leaderboard ?? []);
    setProducts(data.products ?? []);
    setCategories(data.categories ?? []);
  }, [withBranchParam]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setLoading(true);
      void loadData()
        .then(() => {
          if (active) setError(null);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : "Lỗi tải hoa hồng");
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    });
    return () => {
      active = false;
    };
  }, [effectiveBranchId, loadData]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch(withBranchParam("/api/admin/hr/commissions"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          scope,
          roleName: roleName || null,
          productId: productId || null,
          categoryId: categoryId || null,
          ratePercent: Math.max(0, Number(ratePct) || 0),
          fixedAmount: Math.max(0, Math.round(Number(fixedAmount) || 0)),
          minOrderAmount: Math.max(0, Math.round(Number(minOrderAmount) || 0)),
          isGlobal: isHqAdmin ? isGlobal : false,
        }),
      });
      if (!res.ok) throw new Error("Không thể tạo quy tắc hoa hồng");
      setCreateOpen(false);
      setName("");
      setNotice("Đã thêm quy tắc tính hoa hồng mới.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi lưu quy tắc");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    try {
      const res = await fetch(`/api/admin/hr/commissions?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Không thể xóa quy tắc");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi xóa");
    }
  }

  return (
    <AppShell
      title="Hoa hồng dịch vụ & Tư vấn bán hàng"
      subtitle="Thiết lập công thức tính hoa hồng tự động theo doanh thu đơn, món/nhóm hàng hoặc dịch vụ để đổ thẳng vào bảng lương."
      right={
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#0066cc] px-4 text-xs font-bold text-white"
        >
          <Plus size={15} /> Thêm quy tắc hoa hồng
        </button>
      }
    >
      <div className="space-y-5">
        {error && (
          <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800">
            <span className="flex items-center gap-2">
              <AlertCircle size={15} /> {error}
            </span>
            <button type="button" onClick={() => setError(null)}>
              <X size={14} />
            </button>
          </div>
        )}
        {notice && (
          <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800">
            <span className="flex items-center gap-2">
              <CheckCircle2 size={15} /> {notice}
            </span>
            <button type="button" onClick={() => setNotice(null)}>
              <X size={14} />
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs lg:col-span-7">
            <h3 className="mb-3 text-sm font-black text-slate-900">Quy tắc hoa hồng đang áp dụng</h3>
            {loading ? (
              <div className="py-10 text-center text-xs text-slate-400">Đang tải...</div>
            ) : rules.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                Chưa có quy tắc hoa hồng nào.
              </div>
            ) : (
              <div className="space-y-2.5">
                {rules.map((r) => (
                  <div
                    key={r.id}
                    className="flex items-center justify-between rounded-xl border border-slate-200 p-3 text-xs"
                  >
                    <div>
                      <div className="font-bold text-slate-900">{r.name}</div>
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        {SCOPE_LABELS[r.scope] ?? r.scope}
                        {r.roleName ? ` · Vai trò ${r.roleName}` : ""}
                        {r.productName ? ` · Món: ${r.productName}` : ""}
                        {r.categoryName ? ` · Nhóm: ${r.categoryName}` : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="text-right">
                        <div className="font-black text-[#0066cc]">
                          {(r.ratePercent * 100).toFixed(1).replace(/\.0$/, "")}%
                        </div>
                        {r.fixedAmount > 0 && (
                          <div className="text-[11px] text-emerald-700">
                            +{formatVnd(r.fixedAmount)}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDelete(r.id)}
                        className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs lg:col-span-5">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-black text-slate-900">
              <Award size={16} className="text-amber-500" /> Hoa hồng tạm tính tháng này
            </h3>
            <div className="divide-y divide-slate-100 text-xs">
              {leaderboard.map((row) => (
                <div key={row.userId} className="flex items-center justify-between py-2.5">
                  <div>
                    <div className="font-bold text-slate-900">{row.name}</div>
                    <div className="text-[11px] text-slate-500">
                      {row.role} · {row.handledOrders} đơn
                    </div>
                  </div>
                  <div className="font-black text-emerald-700">
                    {formatVnd(row.estimatedCommission)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl text-xs">
            <h3 className="text-sm font-black text-slate-900">Thêm quy tắc hoa hồng</h3>
            <form onSubmit={(e) => void handleCreate(e)} className="mt-3 space-y-3">
              <div>
                <label className="mb-1 block font-bold text-slate-700">Tên quy tắc</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="VD: Hoa hồng phục vụ 2% doanh thu"
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Phạm vi</label>
                  <select
                    value={scope}
                    onChange={(e) =>
                      setScope(
                        e.target.value as "ORDER_REVENUE" | "PRODUCT_ITEM" | "SERVICE_PERFORMED",
                      )
                    }
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                  >
                    <option value="ORDER_REVENUE">Doanh thu đơn</option>
                    <option value="PRODUCT_ITEM">Theo món/nhóm</option>
                    <option value="SERVICE_PERFORMED">Dịch vụ thực hiện</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Vai trò áp dụng</label>
                  <select
                    value={roleName}
                    onChange={(e) => setRoleName(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                  >
                    <option value="">Tất cả</option>
                    <option value="WAITER">Phục vụ (WAITER)</option>
                    <option value="CASHIER">Thu ngân (CASHIER)</option>
                    <option value="MANAGER">Quản lý (MANAGER)</option>
                  </select>
                </div>
                {scope !== "ORDER_REVENUE" && (
                  <>
                    <div>
                      <label className="mb-1 block font-bold text-slate-700">Món cụ thể</label>
                      <select
                        value={productId}
                        onChange={(e) => setProductId(e.target.value)}
                        className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                      >
                        <option value="">Tất cả món</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block font-bold text-slate-700">Nhóm món</label>
                      <select
                        value={categoryId}
                        onChange={(e) => setCategoryId(e.target.value)}
                        className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                      >
                        <option value="">Tất cả nhóm</option>
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                )}
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Tỷ lệ (%)</label>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={100}
                    value={ratePct}
                    onChange={(e) => setRatePct(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Thưởng cố định (VNĐ)</label>
                  <input
                    type="number"
                    min={0}
                    value={fixedAmount}
                    onChange={(e) => setFixedAmount(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Đơn tối thiểu (VNĐ)</label>
                <input
                  type="number"
                  min={0}
                  value={minOrderAmount}
                  onChange={(e) => setMinOrderAmount(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              {isHqAdmin && (
                <label className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 font-semibold">
                  <input
                    type="checkbox"
                    checked={isGlobal}
                    onChange={(e) => setIsGlobal(e.target.checked)}
                  />
                  <span>Áp dụng toàn chuỗi HQ</span>
                </label>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="h-9 rounded-xl border border-slate-200 px-4 font-bold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 rounded-xl bg-[#0066cc] px-4 font-bold text-white"
                >
                  {saving ? "Đang lưu..." : "Lưu quy tắc"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
