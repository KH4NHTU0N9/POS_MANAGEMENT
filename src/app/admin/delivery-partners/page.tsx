"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Bike,
  CheckCircle2,
  FlaskConical,
  HandCoins,
  Link2,
  X,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  KiotWorkspaceLayout,
  type KiotColumnDef,
} from "@/components/admin/KiotWorkspaceLayout";
import { formatVnd } from "@/lib/format";

type PartnerRow = {
  id: string;
  branchId: string | null;
  branchName: string;
  code: string;
  name: string;
  commissionRate: number;
  debt: number;
  hasWebhookSecret: boolean;
  isActive: boolean;
  orderCount: number;
  recentGross: number;
  recentCommission: number;
  recentOrders: Array<{
    id: string;
    externalOrderCode: string;
    totalAmount: number;
    commissionAmount: number;
    status: string;
    createdAt: string;
  }>;
};

export default function AdminDeliveryPartnersPage() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();
  const isHqAdmin = Boolean(user?.role === "ADMIN" && !user.branchId);

  const [rows, setRows] = useState<PartnerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [minDebtFilter, setMinDebtFilter] = useState("");
  const [maxDebtFilter, setMaxDebtFilter] = useState("");
  const [selectedRow, setSelectedRow] = useState<PartnerRow | null>(null);

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [code, setCode] = useState("SHOPEEFOOD");
  const [name, setName] = useState("ShopeeFood");
  const [commissionPct, setCommissionPct] = useState("20");
  const [isGlobal, setIsGlobal] = useState(false);
  const [saving, setSaving] = useState(false);

  // Settle debt modal
  const [settleRow, setSettleRow] = useState<PartnerRow | null>(null);
  const [settleAmount, setSettleAmount] = useState("");
  const [settling, setSettling] = useState(false);

  const loadPartners = useCallback(async () => {
    const res = await fetch(withBranchParam("/api/admin/delivery-partners"), {
      cache: "no-store",
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || "Không thể tải danh sách đối tác giao hàng");
    }
    const data = (await res.json()) as { rows: PartnerRow[] };
    setRows(data.rows ?? []);
  }, [withBranchParam]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setLoading(true);
      void loadPartners()
        .then(() => {
          if (active) setError(null);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : "Lỗi tải đối tác");
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    });
    return () => {
      active = false;
    };
  }, [effectiveBranchId, loadPartners]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const minD = minDebtFilter.trim() ? Number(minDebtFilter) : null;
    const maxD = maxDebtFilter.trim() ? Number(maxDebtFilter) : null;
    return rows.filter((r) => {
      if (statusFilter === "ACTIVE" && !r.isActive) return false;
      if (statusFilter === "INACTIVE" && r.isActive) return false;
      if (minD !== null && Number.isFinite(minD) && r.debt < minD) return false;
      if (maxD !== null && Number.isFinite(maxD) && r.debt > maxD) return false;
      if (!q) return true;
      return r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q);
    });
  }, [maxDebtFilter, minDebtFilter, rows, search, statusFilter]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const rate = Math.max(0, Math.min(1, (Number(commissionPct) || 0) / 100));
      const res = await fetch(withBranchParam("/api/admin/delivery-partners"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: code.trim().toUpperCase(),
          name: name.trim(),
          commissionRate: rate,
          isGlobal: isHqAdmin ? isGlobal : false,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Không thể thêm đối tác");
      }
      const created = (await res.json()) as { row?: { webhookSecret?: string } };
      setCreateOpen(false);
      setNotice(
        `Đã thêm đối tác ${name.trim()} (Webhook Secret: ${created.row?.webhookSecret ?? "đã tạo"}).`,
      );
      await loadPartners();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi thêm đối tác");
    } finally {
      setSaving(false);
    }
  }

  async function handleSimulateOrder(partner: PartnerRow) {
    try {
      const res = await fetch(withBranchParam("/api/admin/delivery-partners"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "simulate_order",
          id: partner.id,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        externalOrderCode?: string;
        totalAmount?: number;
      };
      if (!res.ok) {
        throw new Error(data.error || "Không thể tạo đơn mô phỏng");
      }
      setNotice(
        `Đã đẩy đơn Sandbox ${data.externalOrderCode ?? ""} từ ${partner.name} (${formatVnd(data.totalAmount ?? 0)}) vào hàng chờ POS!`,
      );
      await loadPartners();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi mô phỏng đơn");
    }
  }

  async function handleSettleDebt(e: React.FormEvent) {
    e.preventDefault();
    if (!settleRow) return;
    setSettling(true);
    try {
      const res = await fetch(withBranchParam("/api/admin/delivery-partners"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "settle_debt",
          id: settleRow.id,
          amount: Math.max(1, Math.round(Number(settleAmount) || 0)),
          paymentMethod: "TRANSFER",
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Không thể đối soát công nợ");
      }
      setSettleRow(null);
      setNotice(`Đã đối soát thu tiền từ ${settleRow.name} vào Sổ quỹ.`);
      await loadPartners();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi đối soát");
    } finally {
      setSettling(false);
    }
  }

  const columns: KiotColumnDef<PartnerRow>[] = useMemo(
    () => [
      {
        key: "code",
        label: "Đối tác",
        hideable: false,
        render: (r) => (
          <div>
            <div className="font-bold text-slate-900">{r.name}</div>
            <div className="font-mono text-[11px] text-[#0066cc]">{r.code}</div>
          </div>
        ),
      },
      {
        key: "commissionRate",
        label: "Chiết khấu",
        align: "center",
        render: (r) => (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">
            {(r.commissionRate * 100).toFixed(1).replace(/\.0$/, "")}%
          </span>
        ),
      },
      {
        key: "orderCount",
        label: "Tổng đơn app",
        align: "center",
        render: (r) => <span className="font-bold">{r.orderCount}</span>,
      },
      {
        key: "debt",
        label: "Phải thu đối soát",
        align: "right",
        render: (r) => <span className="font-black text-[#0066cc]">{formatVnd(r.debt)}</span>,
      },
      {
        key: "isActive",
        label: "Trạng thái",
        render: (r) => (
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
              r.isActive ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-600"
            }`}
          >
            {r.isActive ? "Đang kết nối" : "Tạm tắt"}
          </span>
        ),
      },
    ],
    [],
  );

  const totalDebt = rows.reduce((s, r) => s + r.debt, 0);
  const totalOrders = rows.reduce((s, r) => s + r.orderCount, 0);

  return (
    <AppShell
      title="Đối tác giao hàng & Sàn Food"
      subtitle="Quản lý đối tác giao hàng (ShopeeFood, GrabFood, XanhSM), chiết khấu hoa hồng, đối soát công nợ và webhook nhận đơn tự động."
    >
      <KiotWorkspaceLayout<PartnerRow>
        storageKey="admin_delivery_partners"
        kpiStrip={
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs font-semibold text-slate-500">Số đối tác đang kết nối</div>
              <div className="mt-1 text-xl font-black text-slate-900">
                {rows.filter((r) => r.isActive).length}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs font-semibold text-slate-500">Tổng đơn từ sàn giao hàng</div>
              <div className="mt-1 text-xl font-black text-[#0066cc]">{totalOrders}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="text-xs font-semibold text-slate-500">Tổng công nợ đối soát</div>
              <div className="mt-1 text-xl font-black text-emerald-700">{formatVnd(totalDebt)}</div>
            </div>
          </div>
        }
        alerts={
          <>
            {error && (
              <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800">
                <span className="flex items-center gap-2 font-medium">
                  <AlertCircle size={16} /> {error}
                </span>
                <button type="button" onClick={() => setError(null)}>
                  <X size={15} />
                </button>
              </div>
            )}
            {notice && (
              <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
                <span className="flex items-center gap-2 font-medium">
                  <CheckCircle2 size={16} /> {notice}
                </span>
                <button type="button" onClick={() => setNotice(null)}>
                  <X size={15} />
                </button>
              </div>
            )}
          </>
        }
        filters={
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Trạng thái kết nối</label>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
              >
                <option value="ALL">Tất cả</option>
                <option value="ACTIVE">Đang kết nối</option>
                <option value="INACTIVE">Tạm tắt</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Nợ hiện tại (VNĐ)</label>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="number"
                  placeholder="Từ"
                  value={minDebtFilter}
                  onChange={(e) => setMinDebtFilter(e.target.value)}
                  className="h-8 w-full rounded-lg border border-slate-200 px-2 text-xs"
                />
                <input
                  type="number"
                  placeholder="Tới"
                  value={maxDebtFilter}
                  onChange={(e) => setMaxDebtFilter(e.target.value)}
                  className="h-8 w-full rounded-lg border border-slate-200 px-2 text-xs"
                />
              </div>
            </div>
          </div>
        }
        activeFilterCount={
          (statusFilter !== "ALL" ? 1 : 0) +
          (minDebtFilter.trim() ? 1 : 0) +
          (maxDebtFilter.trim() ? 1 : 0)
        }
        showAllTimeButton
        onAllTimeFilter={() => {
          setStatusFilter("ALL");
          setMinDebtFilter("");
          setMaxDebtFilter("");
        }}
        onResetFilters={() => {
          setStatusFilter("ALL");
          setMinDebtFilter("");
          setMaxDebtFilter("");
          setSearch("");
        }}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Tìm theo mã hoặc tên đối tác..."
        onRefresh={() => {
          setRefreshing(true);
          void loadPartners().finally(() => setRefreshing(false));
        }}
        refreshing={refreshing}
        onCreate={() => setCreateOpen(true)}
        createLabel="Thêm đối tác"
        columns={columns}
        rows={filteredRows}
        rowKey={(r) => r.id}
        loading={loading}
        emptyMessage="Chưa có đối tác giao hàng nào."
        onRowClick={(r) => setSelectedRow(r)}
        renderActions={(r) => (
          <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => void handleSimulateOrder(r)}
              className="inline-flex items-center gap-1 rounded-lg bg-purple-50 px-2.5 py-1 text-[11px] font-bold text-purple-700 hover:bg-purple-100"
            >
              <FlaskConical size={12} /> Test đơn
            </button>
            {r.debt > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSettleRow(r);
                  setSettleAmount(String(r.debt));
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
              >
                <HandCoins size={12} /> Đối soát
              </button>
            )}
          </div>
        )}
        detailItem={selectedRow}
        onCloseDetail={() => setSelectedRow(null)}
        detailTitle={selectedRow ? selectedRow.name : ""}
        detailSubtitle={selectedRow ? `Mã: ${selectedRow.code}` : ""}
        renderDetail={(item) => (
          <div className="space-y-4 text-xs">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5">
              <div className="flex items-center gap-1.5 font-bold text-slate-700">
                <Link2 size={14} className="text-[#0066cc]" /> Webhook Endpoint
              </div>
              <code className="block rounded-lg bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-emerald-300">
                /api/integrations/delivery/{item.code.toLowerCase()}/webhook
              </code>
              <div className="text-[11px] text-slate-500">
                Xác thực qua header <code>x-delivery-signature</code> (HMAC-SHA256).
              </div>
            </div>

            <div>
              <h4 className="mb-2 font-bold text-slate-800">10 đơn gần nhất từ {item.name}</h4>
              {item.recentOrders.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-slate-400">
                  Chưa có đơn hàng nào từ đối tác này.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {item.recentOrders.map((o) => (
                    <div key={o.id} className="flex items-center justify-between px-3 py-2">
                      <div>
                        <div className="font-bold text-slate-800">{o.externalOrderCode}</div>
                        <div className="text-[11px] text-slate-500">
                          {new Date(o.createdAt).toLocaleString("vi-VN")} · {o.status}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-bold text-slate-900">{formatVnd(o.totalAmount)}</div>
                        <div className="text-[10px] text-amber-700">
                          HH: {formatVnd(o.commissionAmount)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      />

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="flex items-center gap-2">
                <Bike size={18} className="text-[#0066cc]" />
                <h3 className="text-base font-black text-slate-900">Thêm đối tác giao hàng</h3>
              </div>
              <button type="button" onClick={() => setCreateOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={(e) => void handleCreate(e)} className="space-y-3 p-5 text-xs">
              <div>
                <label className="mb-1 block font-bold text-slate-700">Mẫu nhanh / Mã đối tác</label>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {[
                    { code: "SHOPEEFOOD", name: "ShopeeFood", pct: "22" },
                    { code: "GRABFOOD", name: "GrabFood", pct: "25" },
                    { code: "XANHSM", name: "XanhSM Ngon", pct: "15" },
                  ].map((preset) => (
                    <button
                      key={preset.code}
                      type="button"
                      onClick={() => {
                        setCode(preset.code);
                        setName(preset.name);
                        setCommissionPct(preset.pct);
                      }}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-bold hover:border-[#0066cc]"
                    >
                      {preset.name}
                    </button>
                  ))}
                </div>
                <input
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 font-mono text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Tên hiển thị</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Tỷ lệ chiết khấu (%)</label>
                <input
                  type="number"
                  step="0.5"
                  min={0}
                  max={100}
                  value={commissionPct}
                  onChange={(e) => setCommissionPct(e.target.value)}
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
                  {saving ? "Đang lưu..." : "Lưu đối tác"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {settleRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl text-xs">
            <h3 className="text-base font-black text-slate-900">
              Đối soát công nợ — {settleRow.name}
            </h3>
            <form onSubmit={(e) => void handleSettleDebt(e)} className="mt-3 space-y-3">
              <div>
                <label className="mb-1 block font-bold text-slate-700">Số tiền thu về (VNĐ)</label>
                <input
                  type="number"
                  min={1}
                  max={settleRow.debt}
                  value={settleAmount}
                  onChange={(e) => setSettleAmount(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm font-bold"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSettleRow(null)}
                  className="h-9 rounded-xl border border-slate-200 px-4 font-bold"
                >
                  Đóng
                </button>
                <button
                  type="submit"
                  disabled={settling}
                  className="h-9 rounded-xl bg-emerald-600 px-4 font-bold text-white"
                >
                  {settling ? "Đang hạch toán..." : "Xác nhận thu tiền"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
