"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  X,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  KiotWorkspaceLayout,
  type KiotColumnDef,
} from "@/components/admin/KiotWorkspaceLayout";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";
import { buildCsv } from "@/lib/csv";

type CustomerOrderRow = {
  id: string;
  source: "ORDER" | "PRE_ORDER";
  code: string;
  createdDate: string;
  customer: string;
  customerPhone: string;
  channel: string;
  totalAmount: number;
  status: string;
  rawStatus: string;
};

export default function AdminOrdersPage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();

  const [rows, setRows] = useState<CustomerOrderRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [channelFilter, setChannelFilter] = useState<"ALL" | "DELIVERY" | "TAKE_AWAY" | "PRE_ORDER">("ALL");
  const [selectedRow, setSelectedRow] = useState<CustomerOrderRow | null>(null);

  const loadOrders = useCallback(
    async (signal?: AbortSignal) => {
      const [invRes, resRes] = await Promise.all([
        fetch(withBranchParam("/api/admin/invoices?page=1&pageSize=100"), {
          signal,
          cache: "no-store",
        }),
        fetch(withBranchParam("/api/pos/reservations"), { signal, cache: "no-store" }),
      ]);
      if (!invRes.ok) throw new Error("Không thể tải danh sách đơn đặt hàng");

      const invData = (await invRes.json()) as {
        invoices?: Array<{
          id: string;
          code: string;
          customer: string;
          customerPhone?: string | null;
          channel: string;
          total: number;
          status: string;
          orderStatus?: string;
          createdDate: string;
        }>;
      };

      const orderRows: CustomerOrderRow[] = (invData.invoices ?? [])
        .filter((inv) => inv.channel === "DELIVERY" || inv.channel === "TAKE_AWAY" || inv.orderStatus === "PENDING")
        .map((inv) => ({
          id: inv.id,
          source: "ORDER" as const,
          code: inv.code,
          createdDate: String(inv.createdDate ?? "").slice(0, 10),
          customer: inv.customer || "Khách lẻ",
          customerPhone: inv.customerPhone ?? "",
          channel:
            inv.channel === "DELIVERY"
              ? "Giao hàng"
              : inv.channel === "TAKE_AWAY"
                ? "Mang đi"
                : "Đặt tại bàn",
          totalAmount: toNumber(inv.total, 0),
          status: inv.status,
          rawStatus: inv.orderStatus ?? inv.status,
        }));

      let preOrderRows: CustomerOrderRow[] = [];
      if (resRes.ok) {
        const resData = (await resRes.json()) as {
          reservations?: Array<{
            id: string;
            code: string;
            customerName: string;
            customerPhone: string;
            reservedAt: string;
            depositAmount: number;
            preOrderItems: Array<unknown>;
            status: string;
          }>;
        };
        preOrderRows = (resData.reservations ?? [])
          .filter((r) => (r.preOrderItems?.length ?? 0) > 0 || r.status === "CONFIRMED" || r.status === "PENDING")
          .map((r) => ({
            id: r.id,
            source: "PRE_ORDER" as const,
            code: r.code,
            createdDate: r.reservedAt.slice(0, 10),
            customer: r.customerName,
            customerPhone: r.customerPhone,
            channel: "Đặt trước / Đặt bàn",
            totalAmount: toNumber(r.depositAmount, 0),
            status: r.status === "SEATED" ? "Đã nhận bàn" : r.status === "CANCELLED" ? "Đã hủy" : "Chờ nhận đơn",
            rawStatus: r.status,
          }));
      }

      setRows([...preOrderRows, ...orderRows]);
    },
    [withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    void Promise.resolve().then(async () => {
      if (!alive) return;
      setLoading(true);
      try {
        await loadOrders(controller.signal);
        if (alive) setError(null);
      } catch (err) {
        if (alive && !controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "Lỗi tải đơn đặt hàng");
        }
      } finally {
        if (alive) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [effectiveBranchId, loadOrders]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (channelFilter === "DELIVERY" && r.channel !== "Giao hàng") return false;
      if (channelFilter === "TAKE_AWAY" && r.channel !== "Mang đi") return false;
      if (channelFilter === "PRE_ORDER" && r.source !== "PRE_ORDER") return false;
      if (!q) return true;
      return `${r.code} ${r.customer} ${r.customerPhone} ${r.channel}`.toLowerCase().includes(q);
    });
  }, [channelFilter, rows, search]);

  async function markOrderPaid(row: CustomerOrderRow) {
    if (row.source !== "ORDER") return;
    try {
      const res = await fetch(withBranchParam("/api/admin/invoices"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: row.id, action: "mark_paid" }),
      });
      if (!res.ok) throw new Error("Không thể xác nhận thanh toán đơn hàng");
      setNotice(`Đã xác nhận thu tiền đơn đặt hàng ${row.code}.`);
      await loadOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi cập nhật đơn hàng");
    }
  }

  const columns: KiotColumnDef<CustomerOrderRow>[] = useMemo(
    () => [
      {
        key: "code",
        label: "Mã đặt hàng",
        hideable: false,
        render: (r) => <span className="font-mono font-bold text-[#0066cc]">{r.code}</span>,
      },
      {
        key: "createdDate",
        label: "Ngày đặt",
        render: (r) => <span>{r.createdDate}</span>,
      },
      {
        key: "customer",
        label: "Khách hàng",
        render: (r) => (
          <div>
            <div className="font-bold text-slate-900">{r.customer}</div>
            {r.customerPhone && <div className="text-[11px] text-slate-500">{r.customerPhone}</div>}
          </div>
        ),
      },
      {
        key: "channel",
        label: "Kênh đặt hàng",
        render: (r) => (
          <span className="rounded bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-[#0066cc]">
            {r.channel}
          </span>
        ),
      },
      {
        key: "totalAmount",
        label: "Giá trị / Tiền cọc",
        align: "right",
        render: (r) => <span className="font-bold tabular-nums">{formatVnd(r.totalAmount)}</span>,
      },
      {
        key: "status",
        label: "Trạng thái",
        render: (r) => (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
            {r.status}
          </span>
        ),
      },
    ],
    [],
  );

  return (
    <AppShell
      title="Đơn Đặt hàng & Đặt trước"
      subtitle="Theo dõi đơn đặt món giao hàng, mang về, đặt món trước kèm lịch hẹn bàn và đồng bộ xử lý xuống Thu ngân POS."
    >
      <KiotWorkspaceLayout<CustomerOrderRow>
        storageKey="admin_orders"
        defaultDensity="compact"
        summaryStrip={
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
              <span>
                <span className="text-slate-500">Tổng đơn đặt:</span>{" "}
                <strong className="text-slate-900">{filtered.length}</strong>
              </span>
              <span>
                <span className="text-slate-500">Đặt trước / Lễ tân:</span>{" "}
                <strong className="text-[#0066cc]">
                  {filtered.filter((r) => r.source === "PRE_ORDER").length}
                </strong>
              </span>
              <span>
                <span className="text-slate-500">Giao hàng &amp; Mang đi:</span>{" "}
                <strong className="text-emerald-700">
                  {filtered.filter((r) => r.source === "ORDER").length}
                </strong>
              </span>
            </div>
            <Link href="/reception" className="inline-flex items-center gap-1 font-bold text-[#0066cc] hover:underline">
              Mở màn hình Lễ tân / Đặt bàn <ExternalLink size={12} />
            </Link>
          </div>
        }
        alerts={
          <>
            {error && (
              <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-800">
                <span className="flex items-center gap-1.5">
                  <AlertCircle size={15} /> {error}
                </span>
                <button type="button" onClick={() => setError(null)}>
                  <X size={14} />
                </button>
              </div>
            )}
            {notice && (
              <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-800">
                <span className="flex items-center gap-1.5">
                  <CheckCircle2 size={15} /> {notice}
                </span>
                <button type="button" onClick={() => setNotice(null)}>
                  <X size={14} />
                </button>
              </div>
            )}
          </>
        }
        filters={
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Nguồn đơn đặt</label>
              <select
                value={channelFilter}
                onChange={(e) =>
                  setChannelFilter(e.target.value as "ALL" | "DELIVERY" | "TAKE_AWAY" | "PRE_ORDER")
                }
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
              >
                <option value="ALL">Tất cả kênh đặt</option>
                <option value="DELIVERY">Giao hàng (Delivery)</option>
                <option value="TAKE_AWAY">Mang đi (Take-away)</option>
                <option value="PRE_ORDER">Đặt bàn kèm món</option>
              </select>
            </div>
          </div>
        }
        activeFilterCount={channelFilter !== "ALL" ? 1 : 0}
        onResetFilters={() => {
          setChannelFilter("ALL");
          setSearch("");
        }}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Tìm mã đơn, tên khách, SĐT..."
        onRefresh={() => {
          setRefreshing(true);
          void loadOrders().finally(() => setRefreshing(false));
        }}
        refreshing={refreshing}
        extraActions={
          <Link
            href="/pos"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0066cc] px-3 text-xs font-bold text-white"
          >
            <ClipboardList size={14} /> Nhận đơn tại POS
          </Link>
        }
        onExportCsv={() => {
          const csv = buildCsv(
            ["Mã đơn", "Ngày", "Khách hàng", "SĐT", "Kênh", "Giá trị", "Trạng thái"],
            filtered.map((r) => [
              r.code,
              r.createdDate,
              r.customer,
              r.customerPhone,
              r.channel,
              r.totalAmount,
              r.status,
            ]),
          );
          const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `don-dat-hang-${getVnDateKey()}.csv`;
          a.click();
          URL.revokeObjectURL(url);
        }}
        columns={columns}
        rows={filtered}
        rowKey={(r) => `${r.source}-${r.id}`}
        loading={loading}
        emptyMessage="Chưa có đơn đặt hàng / đặt trước nào."
        onRowClick={(r) => setSelectedRow(r)}
        renderActions={(r) =>
          r.source === "ORDER" && r.status !== "Đã thanh toán" && r.status !== "Đã hủy" ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void markOrderPaid(r);
              }}
              className="rounded bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
            >
              Xác nhận thu
            </button>
          ) : (
            <Link
              href={r.source === "PRE_ORDER" ? "/reception" : "/admin/invoices"}
              onClick={(e) => e.stopPropagation()}
              className="text-[11px] font-bold text-[#0066cc] hover:underline"
            >
              Mở xử lý
            </Link>
          )
        }
        detailItem={selectedRow}
        onCloseDetail={() => setSelectedRow(null)}
        detailTitle={selectedRow ? `Đơn đặt ${selectedRow.code}` : ""}
        detailSubtitle={selectedRow ? `${selectedRow.channel} · ${selectedRow.createdDate}` : ""}
        renderDetail={(row) => (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5">
              <div>
                <span className="text-slate-500">Khách hàng:</span>{" "}
                <b>
                  {row.customer} {row.customerPhone ? `(${row.customerPhone})` : ""}
                </b>
              </div>
              <div>
                <span className="text-slate-500">Kênh đặt:</span> <b>{row.channel}</b>
              </div>
              <div>
                <span className="text-slate-500">Giá trị / Tiền cọc:</span>{" "}
                <b className="text-[#0066cc]">{formatVnd(row.totalAmount)}</b>
              </div>
              <div>
                <span className="text-slate-500">Trạng thái:</span> <b>{row.status}</b>
              </div>
            </div>
          </div>
        )}
      />
    </AppShell>
  );
}
