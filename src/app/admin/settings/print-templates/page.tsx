"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { Check, Loader2, Plus, Printer, RotateCcw, Save } from "lucide-react";
import {
  DEFAULT_PRINT_TEMPLATES,
  PRINT_TEMPLATE_SETTING_KEY,
  parsePrintTemplatesJson,
  type PrintPaperSize,
  type PrintTemplateConfig,
  type PrintTemplateGroup,
} from "@/lib/print/templates";

const GROUP_LABELS: Record<PrintTemplateGroup, string> = {
  ORDERS: "Đơn hàng",
  KITCHEN: "Bar / Bếp",
  INVENTORY: "Kho hàng",
  CASHFLOW: "Sổ quỹ",
};

const GROUP_ORDER: readonly PrintTemplateGroup[] = ["ORDERS", "KITCHEN", "INVENTORY", "CASHFLOW"];

export default function PrintTemplatesPage() {
  const { effectiveBranchId, withBranchParam } = useAdminBranch();
  const [templates, setTemplates] = useState<PrintTemplateConfig[]>([...DEFAULT_PRINT_TEMPLATES]);
  const [selectedId, setSelectedId] = useState<string>(DEFAULT_PRINT_TEMPLATES[0]!.id);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newGroup, setNewGroup] = useState<PrintTemplateGroup>("ORDERS");
  const [newPaper, setNewPaper] = useState<PrintPaperSize>("K80");

  const loadTemplates = useCallback(async () => {
    const res = await fetch(withBranchParam("/api/admin/settings?group=print_templates"), {
      cache: "no-store",
    });
    if (!res.ok) throw new Error("Không tải được cấu hình mẫu in");
    const data = (await res.json()) as { rows?: Array<{ key: string; value: string }> };
    const found = (data.rows ?? []).find((r) => r.key === PRINT_TEMPLATE_SETTING_KEY);
    const parsed = parsePrintTemplatesJson(found?.value);
    setTemplates(parsed);
    setSelectedId((prev) => (parsed.some((t) => t.id === prev) ? prev : parsed[0]!.id));
  }, [withBranchParam]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setLoading(true);
      void loadTemplates()
        .then(() => {
          if (active) setError(null);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : "Lỗi tải mẫu in");
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    });
