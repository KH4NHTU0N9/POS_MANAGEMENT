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
