"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Copy,
  Download,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Ticket,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { buildCsv } from "@/lib/csv";
import {
  downloadWorkbookBuffer,
  exportWorkbookBuffer,
  type ExcelColumnDef,
} from "@/lib/excel";
import { formatVnd, getVnDateKey } from "@/lib/format";

type VoucherCodeDto = {
  id: string;
  code: string;
  status: string;
  usedCount: number;
  redeemedAt: string | null;
  orderId: string | null;
  customerName: string | null;
};

type VoucherBatchDto = {
  id: string;
  branchId: string | null;
  branchName: string;
  name: string;
  prefix: string;
  discountType: string;
  discountValue: number;
  maxDiscount: number | null;
  minOrderAmount: number;
  usageLimitPerCode: number;
  targetGroup: string | null;
  totalCodes: number;
  availableCount: number;
  redeemedCount: number;
  voidedCount: number;
  startAt: string;
  endAt: string | null;
  isActive: boolean;
  createdAt: string;
  codes: VoucherCodeDto[];
};

export function VoucherBatchSection() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();
  const isHqAdmin = Boolean(user?.role === "ADMIN" && !user.branchId);

  const [batches, setBatches] = useState<VoucherBatchDto[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create batch modal
  const [modalOpen, setModalOpen] = useState(false);
  const [name, setName] = useState("");
  const [prefix, setPrefix] = useState("VIP");
  const [count, setCount] = useState("20");
  const [discountType, setDiscountType] = useState<"PERCENT" | "FIXED">("PERCENT");
  const [discountValue, setDiscountValue] = useState("15");
  const [maxDiscount, setMaxDiscount] = useState("50000");
  const [minOrderAmount, setMinOrderAmount] = useState("100000");
  const [usageLimitPerCode, setUsageLimitPerCode] = useState("1");
  const [targetGroup, setTargetGroup] = useState("");
  const [startAt, setStartAt] = useState(getVnDateKey());
  const [endAt, setEndAt] = useState("");
  const [isGlobal, setIsGlobal] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadBatches = useCallback(
    async (batchIdOverride?: string) => {
      const batchParam = batchIdOverride ?? selectedBatchId;
      const qs = batchParam ? `?batchId=${encodeURIComponent(batchParam)}` : "";
      const res = await fetch(withBranchParam(`/api/admin/vouchers${qs}`), {
        cache: "no-store",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Không thể tải danh sách voucher");
      }
      const data = (await res.json()) as { batches: VoucherBatchDto[] };
      const list = data.batches ?? [];
      setBatches(list);
      if (list.length > 0 && !list.some((b) => b.id === batchParam)) {
        setSelectedBatchId(list[0]!.id);
      }
    },
    [selectedBatchId, withBranchParam],
  );

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setLoading(true);
      void loadBatches()
        .then(() => {
          if (active) setError(null);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : "Lỗi tải voucher");
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    });
    return () => {
      active = false;
    };
  }, [effectiveBranchId, loadBatches]);

  const activeBatch = batches.find((b) => b.id === selectedBatchId) ?? batches[0] ?? null;

  async function handleCreateBatch(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/vouchers"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          prefix: prefix.trim(),
          count: Math.max(1, Math.min(500, Math.trunc(Number(count) || 10))),
          discountType,
          discountValue: Math.max(1, Math.trunc(Number(discountValue) || 10)),
          maxDiscount:
            discountType === "PERCENT" && Number(maxDiscount) > 0
              ? Math.trunc(Number(maxDiscount))
              : null,
          minOrderAmount: Math.max(0, Math.trunc(Number(minOrderAmount) || 0)),
          usageLimitPerCode: Math.max(1, Math.trunc(Number(usageLimitPerCode) || 1)),
          targetGroup: targetGroup.trim() || null,
          startAt,
          endAt: endAt.trim() || null,
          isGlobal: isHqAdmin ? isGlobal : false,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Không thể phát hành voucher");
      }
      const result = (await res.json()) as { batch: { id: string; totalCodes: number } };
      setModalOpen(false);
      setName("");
      setSelectedBatchId(result.batch.id);
      setNotice(`Đã phát hành thành công ${result.batch.totalCodes} mã voucher.`);
      await loadBatches(result.batch.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi phát hành voucher");
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleBatch(batch: VoucherBatchDto) {
    try {
      const res = await fetch("/api/admin/vouchers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "toggle_batch",
          batchId: batch.id,
          isActive: !batch.isActive,
        }),
      });
      if (!res.ok) throw new Error("Không thể cập nhật trạng thái đợt voucher");
      await loadBatches(batch.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi cập nhật");
    }
  }

  async function handleVoidCode(codeId: string) {
    try {
      const res = await fetch("/api/admin/vouchers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "void_code", codeId }),
      });
      if (!res.ok) throw new Error("Không thể vô hiệu hóa mã");
      setNotice("Đã vô hiệu hóa mã voucher.");
      await loadBatches();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi vô hiệu hóa mã");
    }
  }

  async function handleExportExcel() {
    if (!activeBatch) return;
    const cols: ExcelColumnDef<VoucherCodeDto>[] = [
      { key: "code", header: "Mã Voucher", width: 20 },
      { key: "status", header: "Trạng thái", width: 16 },
      { key: "usedCount", header: "Số lần đã dùng", type: "integer", width: 16 },
      {
        key: "customerName",
        header: "Khách hàng dùng",
        width: 24,
        transform: (c) => c.customerName ?? "",
      },
      {
        key: "redeemedAt",
        header: "Thời gian dùng",
        width: 22,
        transform: (c) => (c.redeemedAt ? new Date(c.redeemedAt).toLocaleString("vi-VN") : ""),
      },
    ];
    const bytes = await exportWorkbookBuffer({
      sheetName: activeBatch.prefix,
      columns: cols,
      rows: activeBatch.codes,
    });
    downloadWorkbookBuffer(`voucher-${activeBatch.prefix}-${getVnDateKey()}.xlsx`, bytes);
    setNotice(`Đã xuất ${activeBatch.codes.length} mã voucher ra Excel.`);
  }

  function handleExportCsv() {
    if (!activeBatch) return;
    const csv = buildCsv(
      ["Mã Voucher", "Trạng thái", "Số lần đã dùng", "Khách hàng", "Thời gian dùng"],
      activeBatch.codes.map((c) => [
        c.code,
        c.status,
        c.usedCount,
        c.customerName ?? "",
        c.redeemedAt ? new Date(c.redeemedAt).toLocaleString("vi-VN") : "",
      ]),
    );
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `voucher-${activeBatch.prefix}-${getVnDateKey()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4">
      {error && (
        <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          <span className="flex items-center gap-2 font-medium">
            <AlertCircle size={16} /> {error}
          </span>
          <button type="button" onClick={() => setError(null)}>
            <X size={15} />
          </button>
        </div>
      )}
      {notice && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-700">
          <span className="flex items-center gap-2 font-medium">
            <CheckCircle2 size={16} /> {notice}
          </span>
          <button type="button" onClick={() => setNotice(null)}>
            <X size={15} />
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
        <div>
          <h3 className="text-sm font-black text-slate-900">Đợt phát hành Voucher / Coupon hàng loạt</h3>
          <p className="text-xs text-slate-500">
            Sinh hàng loạt mã giảm giá dùng tại POS và Website đặt hàng; tự động đánh dấu đã dùng khi thanh toán.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadBatches()}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw size={14} /> Làm mới
          </button>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0066cc] px-3.5 text-xs font-bold text-white hover:bg-[#0052a3]"
          >
            <Plus size={15} /> Phát hành lô Voucher
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Batch List */}
        <div className="space-y-2.5 lg:col-span-5">
          {loading ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              Đang tải các đợt phát hành...
            </div>
          ) : batches.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">
              Chưa có đợt phát hành voucher nào. Bấm <b>Phát hành lô Voucher</b> để tạo mới.
            </div>
          ) : (
            batches.map((b) => {
              const selected = activeBatch?.id === b.id;
              return (
                <div
                  key={b.id}
                  onClick={() => {
                    setSelectedBatchId(b.id);
                    void loadBatches(b.id);
                  }}
                  className={`cursor-pointer rounded-2xl border p-4 transition ${
                    selected
                      ? "border-[#0066cc] bg-blue-50/40 shadow-sm"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="rounded-md bg-slate-900 px-2 py-0.5 font-mono text-[11px] font-bold text-white">
                          {b.prefix}
                        </span>
                        <span className="font-bold text-slate-900">{b.name}</span>
                      </div>
                      <div className="mt-1 text-xs text-slate-500">
                        Giảm{" "}
                        <b className="text-[#0066cc]">
                          {b.discountType === "PERCENT"
                            ? `${b.discountValue}%`
                            : formatVnd(b.discountValue)}
                        </b>
                        {b.maxDiscount ? ` (tối đa ${formatVnd(b.maxDiscount)})` : ""} · Tối thiểu{" "}
                        {formatVnd(b.minOrderAmount)} · {b.branchName}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleToggleBatch(b);
                      }}
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                        b.isActive
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-slate-200 text-slate-600"
                      }`}
                    >
                      {b.isActive ? "Đang bật" : "Tạm dừng"}
                    </button>
                  </div>

                  <div className="mt-3 grid grid-cols-3 gap-2 text-center text-[11px]">
                    <div className="rounded-lg bg-white/80 px-2 py-1.5 border border-slate-100">
                      <div className="text-slate-500">Tổng mã</div>
                      <div className="font-black text-slate-900">{b.totalCodes}</div>
                    </div>
                    <div className="rounded-lg bg-emerald-50/70 px-2 py-1.5 border border-emerald-100">
                      <div className="text-emerald-700">Còn dùng</div>
                      <div className="font-black text-emerald-800">{b.availableCount}</div>
                    </div>
                    <div className="rounded-lg bg-blue-50/70 px-2 py-1.5 border border-blue-100">
                      <div className="text-[#0066cc]">Đã dùng</div>
                      <div className="font-black text-[#0066cc]">{b.redeemedCount}</div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Right: Codes Table */}
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs lg:col-span-7">
          {!activeBatch ? (
            <div className="py-16 text-center text-xs text-slate-400">
              Chọn một đợt phát hành để xem danh sách mã coupon chi tiết.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <h4 className="text-sm font-black text-slate-900">{activeBatch.name}</h4>
                  <p className="text-xs text-slate-500">
                    {activeBatch.codes.length} mã · Giới hạn {activeBatch.usageLimitPerCode} lượt/mã
                    {activeBatch.targetGroup ? ` · Hạng ${activeBatch.targetGroup}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleExportExcel()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100"
                  >
                    <FileSpreadsheet size={13} /> Xuất Excel
                  </button>
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    <Download size={13} /> Xuất CSV
                  </button>
                </div>
              </div>

              <div className="max-h-[460px] overflow-auto">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[11px] font-bold text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Mã Coupon</th>
                      <th className="px-3 py-2">Trạng thái</th>
                      <th className="px-3 py-2 text-center">Đã dùng</th>
                      <th className="px-3 py-2">Khách sử dụng</th>
                      <th className="px-3 py-2 text-right">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeBatch.codes.map((c) => (
                      <tr key={c.id} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2 font-mono font-bold text-slate-900">
                          <span className="inline-flex items-center gap-1.5">
                            {c.code}
                            <button
                              type="button"
                              onClick={() => {
                                void navigator.clipboard?.writeText(c.code);
                                setNotice(`Đã sao chép mã ${c.code}`);
                              }}
                              className="text-slate-400 hover:text-[#0066cc]"
                              title="Sao chép mã"
                            >
                              <Copy size={12} />
                            </button>
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              c.status === "AVAILABLE"
                                ? "bg-emerald-100 text-emerald-800"
                                : c.status === "REDEEMED"
                                  ? "bg-blue-100 text-[#0066cc]"
                                  : "bg-slate-200 text-slate-600"
                            }`}
                          >
                            {c.status === "AVAILABLE"
                              ? "Khả dụng"
                              : c.status === "REDEEMED"
                                ? "Đã dùng"
                                : "Đã hủy"}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-center font-semibold">
                          {c.usedCount}/{activeBatch.usageLimitPerCode}
                        </td>
                        <td className="px-3 py-2 text-slate-600">{c.customerName ?? "—"}</td>
                        <td className="px-3 py-2 text-right">
                          {c.status === "AVAILABLE" && (
                            <button
                              type="button"
                              onClick={() => void handleVoidCode(c.id)}
                              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-50"
                            >
                              <Ban size={12} /> Hủy mã
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="flex items-center gap-2">
                <Ticket size={18} className="text-[#0066cc]" />
                <h3 className="text-base font-black text-slate-900">Phát hành lô Voucher mới</h3>
              </div>
              <button type="button" onClick={() => setModalOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={(e) => void handleCreateBatch(e)} className="space-y-3 p-5 text-xs">
              <div>
                <label className="mb-1 block font-bold text-slate-700">Tên đợt phát hành</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="VD: Voucher Tri Ân Khách VIP T11"
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Prefix mã</label>
                  <input
                    required
                    value={prefix}
                    onChange={(e) => setPrefix(e.target.value.toUpperCase())}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Số lượng mã (1–500)</label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    required
                    value={count}
                    onChange={(e) => setCount(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Loại giảm</label>
                  <select
                    value={discountType}
                    onChange={(e) => setDiscountType(e.target.value as "PERCENT" | "FIXED")}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm"
                  >
                    <option value="PERCENT">Phần trăm (%)</option>
                    <option value="FIXED">Số tiền cố định (VNĐ)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Giá trị giảm</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={discountValue}
                    onChange={(e) => setDiscountValue(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Giảm tối đa (VNĐ)</label>
                  <input
                    type="number"
                    min={0}
                    disabled={discountType !== "PERCENT"}
                    value={maxDiscount}
                    onChange={(e) => setMaxDiscount(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm disabled:bg-slate-100"
                  />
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
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Lượt dùng / mã</label>
                  <input
                    type="number"
                    min={1}
                    value={usageLimitPerCode}
                    onChange={(e) => setUsageLimitPerCode(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Hạng khách áp dụng</label>
                  <select
                    value={targetGroup}
                    onChange={(e) => setTargetGroup(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm"
                  >
                    <option value="">Tất cả khách</option>
                    <option value="Thường">Thường</option>
                    <option value="Bạc">Bạc</option>
                    <option value="Vàng">Vàng</option>
                    <option value="VIP">VIP</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Ngày bắt đầu</label>
                  <input
                    type="date"
                    value={startAt}
                    onChange={(e) => setStartAt(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Ngày hết hạn</label>
                  <input
                    type="date"
                    value={endAt}
                    onChange={(e) => setEndAt(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
              </div>
              {isHqAdmin && (
                <label className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 font-semibold text-slate-700">
                  <input
                    type="checkbox"
                    checked={isGlobal}
                    onChange={(e) => setIsGlobal(e.target.checked)}
                  />
                  <span>Áp dụng toàn chuỗi chi nhánh (HQ)</span>
                </label>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="h-9 rounded-xl border border-slate-200 px-4 font-bold text-slate-700"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 rounded-xl bg-[#0066cc] px-4 font-bold text-white hover:bg-[#0052a3] disabled:opacity-60"
                >
                  {saving ? "Đang tạo mã..." : "Tạo đợt Voucher"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
