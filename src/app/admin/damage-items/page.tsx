"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  KiotWorkspaceLayout,
  type KiotColumnDef,
} from "@/components/admin/KiotWorkspaceLayout";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type WasteDoc = {
  id: string;
  code: string;
  warehouse: string;
  reason: string;
  auditor: string;
  itemCount: number;
  totalAmount: number;
  createdDate: string;
  status: string;
  rawStatus: string;
  lines: Array<{
    id: string;
    materialId: string;
    material: { id: string; name: string; unit: string };
    quantity: number;
    unitCost: number;
  }>;
};

type MaterialStock = {
  id: string;
  name: string;
  unit: string;
  stockQty: number;
  unitCost: number;
};

export default function AdminDamageItemsPage() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();

  const [docs, setDocs] = useState<WasteDoc[]>([]);
  const [materials, setMaterials] = useState<MaterialStock[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [selectedDoc, setSelectedDoc] = useState<WasteDoc | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [code, setCode] = useState("");
  const [warehouse, setWarehouse] = useState("Kho trung tâm");
  const [reason, setReason] = useState("Hàng hết hạn / Hư hỏng");
  const [createdDate, setCreatedDate] = useState("");
  const [lines, setLines] = useState<
    Array<{ key: string; materialId: string; quantity: string; unitCost: string }>
  >([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

