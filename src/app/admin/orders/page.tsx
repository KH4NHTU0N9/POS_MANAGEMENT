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
