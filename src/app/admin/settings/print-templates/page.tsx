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
    return () => {
      active = false;
    };
  }, [effectiveBranchId, loadTemplates]);

  const activeTemplate = useMemo(
    () => templates.find((t) => t.id === selectedId) ?? templates[0]!,
    [templates, selectedId],
  );

  function updateActive(patch: Partial<PrintTemplateConfig>) {
    setTemplates((prev) =>
      prev.map((t) => (t.id === activeTemplate.id ? { ...t, ...patch } : t)),
    );
  }

  async function handleSaveAll(nextTemplates = templates) {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/settings"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: PRINT_TEMPLATE_SETTING_KEY,
          group: "print_templates",
          name: "Bộ mẫu in K80 / A4",
          value: JSON.stringify(nextTemplates),
          enabled: true,
          upsert: true,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Lưu mẫu in thất bại");
      }
      setNotice("Đã lưu cấu hình mẫu in cho chi nhánh.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi lưu mẫu in");
    } finally {
      setSaving(false);
    }
  }

  function handleCreateTemplate(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    const id = `tpl-custom-${Date.now().toString(36)}`;
    const next: PrintTemplateConfig = {
      id,
      group: newGroup,
      code: `CUSTOM_${Date.now().toString(36).toUpperCase()}`,
      name: newName.trim(),
      paperSize: newPaper,
      storeTitle: "POSmangement F&B",
      headerNote: "Cảm ơn quý khách",
      footerNote: "Hẹn gặp lại quý khách!",
      showQrPayment: newGroup === "ORDERS",
      showCashierName: true,
      showCustomerInfo: newGroup === "ORDERS" || newGroup === "CASHFLOW",
      isDefault: false,
    };
    const nextList = [...templates, next];
    setTemplates(nextList);
    setSelectedId(id);
    setNewName("");
    setCreateOpen(false);
    void handleSaveAll(nextList);
  }
