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

  return (
    <AppShell
      title="Quản lý mẫu in K80 / A4"
      subtitle="Thiết lập nội dung đầu trang, chân trang và khổ giấy cho từng nhóm phiếu in"
      right={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const reset = [...DEFAULT_PRINT_TEMPLATES];
              setTemplates(reset);
              setSelectedId(reset[0]!.id);
              void handleSaveAll(reset);
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <RotateCcw size={14} />
            Khôi phục mặc định
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
          >
            <Plus size={14} />
            Tạo mẫu in
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveAll()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            Lưu mẫu in
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700">
            {error}
          </div>
        )}
        {notice && (
          <div className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-700">
            <Check size={14} />
            {notice}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[260px_1fr_340px]">
          {/* Left 4-group Template Tree */}
          <aside className="rounded-xl border border-slate-200 bg-white p-3 space-y-3">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500 px-1">
              Cây mẫu in theo phân hệ
            </div>
            {loading ? (
              <div className="py-8 text-center text-xs text-slate-500">Đang tải...</div>
            ) : (
              GROUP_ORDER.map((grp) => {
                const items = templates.filter((t) => t.group === grp);
                return (
                  <div key={grp} className="space-y-1">
                    <div className="px-1.5 text-[11px] font-black uppercase text-slate-400">
                      {GROUP_LABELS[grp]} ({items.length})
                    </div>
                    {items.map((tpl) => {
                      const active = tpl.id === activeTemplate.id;
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => setSelectedId(tpl.id)}
                          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-semibold transition ${
                            active
                              ? "bg-blue-50 text-[#0066cc] font-bold"
                              : "text-slate-700 hover:bg-slate-50"
                          }`}
                        >
                          <span className="truncate">{tpl.name}</span>
                          <span className="ml-1.5 shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                            {tpl.paperSize}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                );
              })
            )}
          </aside>

          {/* Center Editor */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
              <div>
                <h2 className="text-sm font-bold text-slate-900">{activeTemplate.name}</h2>
                <p className="text-[11px] text-slate-500">
                  Mã mẫu: {activeTemplate.code} · Nhóm: {GROUP_LABELS[activeTemplate.group]}
                </p>
              </div>
              <Printer size={18} className="text-[#0066cc]" />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Tên mẫu in</label>
                <input
                  value={activeTemplate.name}
                  onChange={(e) => updateActive({ name: e.target.value })}
                  className="h-9 w-full rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Khổ giấy</label>
                <select
                  value={activeTemplate.paperSize}
                  onChange={(e) => updateActive({ paperSize: e.target.value as PrintPaperSize })}
                  className="h-9 w-full rounded-lg border border-slate-300 px-3 text-sm bg-white"
                >
                  <option value="K80">Khổ nhiệt K80 (80mm)</option>
                  <option value="K58">Khổ nhiệt K58 (58mm)</option>
                  <option value="A4">Khổ văn phòng A4</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Tiêu đề cửa hàng trên phiếu
              </label>
              <input
                value={activeTemplate.storeTitle}
                onChange={(e) => updateActive({ storeTitle: e.target.value })}
                className="h-9 w-full rounded-lg border border-slate-300 px-3 text-sm"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Ghi chú đầu phiếu (Header Note)
              </label>
              <input
                value={activeTemplate.headerNote}
                onChange={(e) => updateActive({ headerNote: e.target.value })}
                className="h-9 w-full rounded-lg border border-slate-300 px-3 text-sm"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Lời cảm ơn / Chân phiếu (Footer Note)
              </label>
              <textarea
                rows={3}
                value={activeTemplate.footerNote}
                onChange={(e) => updateActive({ footerNote: e.target.value })}
                className="w-full rounded-lg border border-slate-300 p-2.5 text-sm"
              />
            </div>

            <div className="flex flex-wrap gap-4 pt-1">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeTemplate.showQrPayment}
                  onChange={(e) => updateActive({ showQrPayment: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-[#0066cc]"
                />
                In mã VietQR thanh toán
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeTemplate.showCashierName}
                  onChange={(e) => updateActive({ showCashierName: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-[#0066cc]"
                />
                Hiển thị nhân viên lập phiếu
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeTemplate.showCustomerInfo}
                  onChange={(e) => updateActive({ showCustomerInfo: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-[#0066cc]"
                />
                Hiển thị tên/SĐT khách hàng
              </label>
            </div>
          </section>

          {/* Right Live Preview */}
          <aside className="rounded-xl border border-slate-200 bg-slate-100 p-4 flex flex-col items-center">
            <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Xem trước bản in ({activeTemplate.paperSize})
            </div>
            <div
              className={`bg-white border border-slate-200 p-4 font-mono text-[11px] text-slate-900 shadow-xs space-y-2 ${
                activeTemplate.paperSize === "K58"
                  ? "w-56"
                  : activeTemplate.paperSize === "K80"
                    ? "w-72"
                    : "w-full"
              }`}
            >
              <div className="text-center border-b border-dashed border-slate-400 pb-2">
                <div className="text-xs font-black uppercase">{activeTemplate.storeTitle}</div>
                <div className="text-[10px] text-slate-600">{activeTemplate.headerNote}</div>
              </div>
              <div className="space-y-0.5 text-[10px]">
                <div className="flex justify-between">
                  <span>Số phiếu: #HD-00128</span>
                  <span>Bàn T01</span>
                </div>
                {activeTemplate.showCashierName && <div>Nhân viên: Thu ngân Minh</div>}
                {activeTemplate.showCustomerInfo && <div>Khách hàng: Nguyễn Minh Anh</div>}
              </div>
              <div className="border-y border-dashed border-slate-400 py-1.5 space-y-1 text-[10px]">
                <div className="flex justify-between">
                  <span>Cà phê sữa x2</span>
                  <span>70.000 đ</span>
                </div>
                <div className="flex justify-between">
                  <span>Trà đào cam sả x1</span>
                  <span>42.000 đ</span>
                </div>
              </div>
              <div className="flex justify-between text-xs font-black">
                <span>TỔNG CỘNG</span>
                <span>112.000 đ</span>
              </div>
              {activeTemplate.showQrPayment && (
                <div className="my-2 border border-dashed border-slate-300 py-3 text-center text-[10px] text-slate-500">
                  [MÃ VIETQR ĐỘNG THANH TOÁN]
                </div>
              )}
              <div className="border-t border-dashed border-slate-400 pt-2 text-center text-[10px] text-slate-600">
                {activeTemplate.footerNote}
              </div>
            </div>
          </aside>
        </div>
      </div>

      {createOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleCreateTemplate}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl space-y-3"
          >
            <h3 className="text-base font-bold text-slate-900">Tạo mẫu in mới</h3>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Tên mẫu in *</label>
              <input
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="VD: Hóa đơn K80 - Khổ lớn"
                className="h-9 w-full rounded-lg border border-slate-300 px-3 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Nhóm</label>
                <select
                  value={newGroup}
                  onChange={(e) => setNewGroup(e.target.value as PrintTemplateGroup)}
                  className="h-9 w-full rounded-lg border border-slate-300 px-3 text-sm bg-white"
                >
                  {GROUP_ORDER.map((g) => (
                    <option key={g} value={g}>
                      {GROUP_LABELS[g]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Khổ giấy</label>
                <select
                  value={newPaper}
                  onChange={(e) => setNewPaper(e.target.value as PrintPaperSize)}
                  className="h-9 w-full rounded-lg border border-slate-300 px-3 text-sm bg-white"
                >
                  <option value="K80">K80</option>
                  <option value="K58">K58</option>
                  <option value="A4">A4</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="h-9 rounded-lg border border-slate-300 px-3 text-xs font-bold text-slate-700"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="h-9 rounded-lg bg-[#0066cc] px-4 text-xs font-bold text-white"
              >
                Tạo & Lưu
              </button>
            </div>
          </form>
        </div>
      )}
    </AppShell>
  );
}
