"use client";

import { useMemo, useState } from "react";
import {
  ArrowRightLeft,
  Link2,
  Merge,
  Minus,
  MoveRight,
  Plus,
  Printer,
  SplitSquareHorizontal,
  Unlink,
  X,
} from "lucide-react";
import { formatVnd } from "@/lib/format";
import {
  extractApiError,
  formatQty,
  getOrderLocationLabel,
  isActiveUnpaidOrder,
  isUnapprovedQrOrder,
  orderHasTable,
  type PosLinkedTable,
  type PosOrder,
  type PosTable,
} from "./types";

type SmtTab = "TRANSFER" | "MERGE" | "SPLIT" | "TRANSFER_ITEMS" | "LINK_TABLES";

type SplitMergeTransferModalProps = {
  open: boolean;
  activeOrder: PosOrder | null;
  orders: PosOrder[];
  tables: PosTable[];
  onClose: () => void;
  onSuccess: (
    message: string,
    focusTableId?: string | null,
    focusOrderId?: string | null,
  ) => Promise<void>;
  onPrintTransferSlip?: (info: {
    fromTableName: string;
    toTableName: string;
    orderId?: string;
  }) => void;
};

export function SplitMergeTransferModal({
  open,
  activeOrder,
  orders,
  tables,
  onClose,
  onSuccess,
  onPrintTransferSlip,
}: SplitMergeTransferModalProps) {
  const [tab, setTab] = useState<SmtTab>("TRANSFER");
  const [submitting, setSubmitting] = useState(false);
  const [busyTableId, setBusyTableId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Transfer state
  const [targetTableId, setTargetTableId] = useState("");
  const [autoPrintTransferSlip, setAutoPrintTransferSlip] = useState(true);

  // Merge state
  const [mergeSourceId, setMergeSourceId] = useState<string>("");
  const [mergeTargetId, setMergeTargetId] = useState<string>("");
  const [keepSourceTableLinked, setKeepSourceTableLinked] = useState(false);

  // Split state
  const [splitMode, setSplitMode] = useState<"BY_ITEMS" | "EQUAL">("BY_ITEMS");
  const [splitQtyByItemId, setSplitQtyByItemId] = useState<Record<string, number>>({});
  const [splitTargetTableId, setSplitTargetTableId] = useState<string>("");
  const [splitCount, setSplitCount] = useState<number>(2);

  // Transfer Items state (G5)
  const [transferItemsTargetId, setTransferItemsTargetId] = useState<string>("");
  const [transferQtyByItemId, setTransferQtyByItemId] = useState<Record<string, number>>({});

  const activeUnpaidOrders = useMemo(
    () => orders.filter((o) => isActiveUnpaidOrder(o) && !isUnapprovedQrOrder(o)),
    [orders],
  );

  const effectiveSourceOrder = activeOrder ?? activeUnpaidOrders[0] ?? null;

  const occupiedTableIds = useMemo(() => {
    const set = new Set<string>();
    for (const o of orders) {
      if (!isActiveUnpaidOrder(o)) continue;
      if (o.tableId && !o.splitParentOrderId) set.add(o.tableId);
      for (const lt of o.linkedTables ?? []) {
        set.add(lt.id);
      }
    }
    return set;
  }, [orders]);

  const availableTransferTables = useMemo(
    () =>
      tables.filter(
        (t) =>
          (!effectiveSourceOrder || !orderHasTable(effectiveSourceOrder, t.id)) &&
          !occupiedTableIds.has(t.id),
      ),
    [effectiveSourceOrder, occupiedTableIds, tables],
  );

  const effectiveMergeSourceId = mergeSourceId || effectiveSourceOrder?.id || "";
  const mergeTargetCandidates = useMemo(
    () =>
      activeUnpaidOrders.filter(
        (o) => o.id !== effectiveMergeSourceId && o.paymentStatus === "UNPAID",
      ),
    [activeUnpaidOrders, effectiveMergeSourceId],
  );

  const transferItemsTargetCandidates = useMemo(
    () =>
      activeUnpaidOrders.filter(
        (o) =>
          effectiveSourceOrder &&
          o.id !== effectiveSourceOrder.id &&
          o.paymentStatus === "UNPAID",
      ),
    [activeUnpaidOrders, effectiveSourceOrder],
  );

  const activeOrderItems = useMemo(
    () => (effectiveSourceOrder?.items ?? []).filter((i) => i.status !== "CANCELLED"),
    [effectiveSourceOrder],
  );

  const totalActiveUnits = useMemo(
    () => activeOrderItems.reduce((s, i) => s + i.quantity, 0),
    [activeOrderItems],
  );

  const selectedSplitUnits = useMemo(
    () => Object.values(splitQtyByItemId).reduce((s, q) => s + Math.max(0, q), 0),
    [splitQtyByItemId],
  );

  const selectedTransferItemsCount = useMemo(
    () => Object.values(transferQtyByItemId).filter((q) => q > 0).length,
    [transferQtyByItemId],
  );

  const currentLinkedTables = useMemo<PosLinkedTable[]>(() => {
    if (!effectiveSourceOrder) return [];
    if (effectiveSourceOrder.linkedTables && effectiveSourceOrder.linkedTables.length > 0) {
      return effectiveSourceOrder.linkedTables;
    }
    if (effectiveSourceOrder.table) {
      return [
        {
          id: effectiveSourceOrder.table.id,
          name: effectiveSourceOrder.table.name,
          group: effectiveSourceOrder.table.group ?? "",
          capacity: effectiveSourceOrder.table.capacity ?? 4,
          isPrimary: true,
        },
      ];
    }
    return [];
  }, [effectiveSourceOrder]);

  const attachableTables = useMemo(() => {
    const linkedIds = new Set(currentLinkedTables.map((t) => t.id));
    return tables.filter(
      (t) => t.status === "AVAILABLE" && !occupiedTableIds.has(t.id) && !linkedIds.has(t.id),
    );
  }, [currentLinkedTables, occupiedTableIds, tables]);

  if (!open) return null;

  async function handleTransfer() {
    if (!effectiveSourceOrder || !targetTableId) return;
    setError(null);
    setSubmitting(true);
    const fromTableName = getOrderLocationLabel(effectiveSourceOrder);
    const fallbackDestName = tables.find((t) => t.id === targetTableId)?.name ?? "bàn mới";

    try {
      const res = await fetch("/api/pos/tables/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          orderId: effectiveSourceOrder.id,
          targetTableId,
          ...(effectiveSourceOrder.version !== undefined
            ? { expectedVersion: effectiveSourceOrder.version }
            : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        order?: PosOrder;
        targetTable?: { id: string; name: string };
        error?: string;
      };
      if (!res.ok) {
        setError(extractApiError(body, `Chuyển bàn thất bại (${res.status}).`));
        return;
      }
      const destName = body.targetTable?.name ?? fallbackDestName;
      await onSuccess(`Đã chuyển đơn sang ${destName}.`, targetTableId, effectiveSourceOrder.id);
      if (autoPrintTransferSlip && onPrintTransferSlip) {
        onPrintTransferSlip({
          fromTableName,
          toTableName: destName,
          orderId: effectiveSourceOrder.id,
        });
      }
      onClose();
    } catch {
      setError("Không thể kết nối máy chủ khi chuyển bàn.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleMerge() {
    if (!effectiveMergeSourceId || !mergeTargetId) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/pos/tables/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          sourceOrderId: effectiveMergeSourceId,
          targetOrderId: mergeTargetId,
          keepSourceTableLinked,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        targetOrder?: PosOrder;
        movedItemCount?: number;
        error?: string;
      };
      if (!res.ok) {
        setError(extractApiError(body, `Gộp bàn/đơn thất bại (${res.status}).`));
        return;
      }
      await onSuccess(
        `Đã gộp ${body.movedItemCount ?? 0} món vào đơn #${mergeTargetId.slice(0, 8).toUpperCase()}${
          keepSourceTableLinked ? " (đã giữ ghép bàn nguồn)" : ""
        }.`,
        body.targetOrder?.tableId ?? null,
        body.targetOrder?.id ?? mergeTargetId,
      );
      onClose();
    } catch {
      setError("Không thể kết nối máy chủ khi gộp bàn.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSplit() {
    if (!effectiveSourceOrder) return;
    setError(null);

    if (splitMode === "BY_ITEMS") {
      const items = Object.entries(splitQtyByItemId)
        .filter(([, qty]) => qty > 0)
        .map(([orderItemId, quantity]) => ({
          orderItemId,
          quantity: Number(quantity.toFixed(3)),
        }));
      if (items.length === 0) {
        setError("Vui lòng chọn ít nhất 1 món để tách sang đơn mới.");
        return;
      }
      if (selectedSplitUnits >= totalActiveUnits - 1e-6) {
        setError("Đơn gốc phải giữ lại ít nhất 1 món.");
        return;
      }
    }

    setSubmitting(true);
    try {
      const payload =
        splitMode === "BY_ITEMS"
          ? {
              mode: "BY_ITEMS" as const,
              items: Object.entries(splitQtyByItemId)
                .filter(([, qty]) => qty > 0)
                .map(([orderItemId, quantity]) => ({
                  orderItemId,
                  quantity: Number(quantity.toFixed(3)),
                })),
              ...(splitTargetTableId ? { targetTableId: splitTargetTableId } : {}),
            }
          : {
              mode: "EQUAL" as const,
              splitCount,
            };

      const res = await fetch(
        `/api/pos/orders/${encodeURIComponent(effectiveSourceOrder.id)}/split`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(payload),
        },
      );
      const body = (await res.json().catch(() => ({}))) as {
        childOrders?: PosOrder[];
        error?: string;
      };
      if (!res.ok) {
        setError(extractApiError(body, `Tách đơn thất bại (${res.status}).`));
        return;
      }
      const createdCount = body.childOrders?.length ?? 1;
      await onSuccess(
        splitMode === "EQUAL"
          ? `Đã chia đều đơn thành ${splitCount} phần bằng nhau.`
          : `Đã tách thành công sang ${createdCount} đơn mới.`,
        splitTargetTableId || effectiveSourceOrder.tableId,
        effectiveSourceOrder.id,
      );
      onClose();
    } catch {
      setError("Không thể kết nối máy chủ khi tách đơn.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTransferItems() {
    if (!effectiveSourceOrder || !transferItemsTargetId) return;
    const items = Object.entries(transferQtyByItemId)
      .filter(([, qty]) => qty > 0)
      .map(([orderItemId, quantity]) => ({
        orderItemId,
        quantity: Number(quantity.toFixed(3)),
      }));
    if (items.length === 0) {
      setError("Vui lòng chọn ít nhất 1 món để chuyển sang đơn đích.");
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/pos/orders/${encodeURIComponent(effectiveSourceOrder.id)}/transfer-items`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            targetOrderId: transferItemsTargetId,
            items,
            ...(effectiveSourceOrder.version !== undefined
              ? { expectedVersion: effectiveSourceOrder.version }
              : {}),
          }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as {
        targetOrder?: PosOrder;
        sourceCancelled?: boolean;
        error?: string;
      };
      if (!res.ok) {
        setError(extractApiError(body, `Chuyển món lẻ thất bại (${res.status}).`));
        return;
      }

      const targetLabel = body.targetOrder
        ? getOrderLocationLabel(body.targetOrder)
        : `#${transferItemsTargetId.slice(0, 8).toUpperCase()}`;
      await onSuccess(
        `Đã chuyển ${items.length} dòng món sang ${targetLabel}${
          body.sourceCancelled ? " (đơn nguồn đã tự động đóng)" : ""
        }.`,
        body.targetOrder?.tableId ?? null,
        body.targetOrder?.id ?? transferItemsTargetId,
      );
      onClose();
    } catch {
      setError("Không thể kết nối máy chủ khi chuyển món lẻ.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAttachTable(tableId: string) {
    if (!effectiveSourceOrder) return;
    setError(null);
    setBusyTableId(tableId);
    try {
      const res = await fetch(
        `/api/pos/orders/${encodeURIComponent(effectiveSourceOrder.id)}/tables`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ tableId }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as {
        order?: PosOrder;
        table?: { id: string; name: string };
        error?: string;
      };
      if (!res.ok) {
        setError(extractApiError(body, `Ghép bàn thất bại (${res.status}).`));
        return;
      }
      await onSuccess(
        `Đã ghép bàn ${body.table?.name ?? ""} vào đơn #${effectiveSourceOrder.id.slice(0, 8).toUpperCase()}.`,
        effectiveSourceOrder.tableId,
        effectiveSourceOrder.id,
      );
    } catch {
      setError("Không thể kết nối máy chủ khi ghép bàn.");
    } finally {
      setBusyTableId(null);
    }
  }

  async function handleDetachTable(tableId: string, tableName: string) {
    if (!effectiveSourceOrder) return;
    setError(null);
    setBusyTableId(tableId);
    try {
      const res = await fetch(
        `/api/pos/orders/${encodeURIComponent(effectiveSourceOrder.id)}/tables?tableId=${encodeURIComponent(tableId)}`,
        {
          method: "DELETE",
          credentials: "include",
        },
      );
      const body = (await res.json().catch(() => ({}))) as {
        order?: PosOrder;
        error?: string;
      };
      if (!res.ok) {
        setError(extractApiError(body, `Tách bàn ghép thất bại (${res.status}).`));
        return;
      }
      await onSuccess(
        `Đã tách bàn ${tableName} khỏi đơn #${effectiveSourceOrder.id.slice(0, 8).toUpperCase()}.`,
        effectiveSourceOrder.tableId,
        effectiveSourceOrder.id,
      );
    } catch {
      setError("Không thể kết nối máy chủ khi tách bàn.");
    } finally {
      setBusyTableId(null);
    }
  }

  const tabs: Array<{ key: SmtTab; label: string; icon: React.ReactNode }> = [
    { key: "TRANSFER", label: "Chuyển bàn", icon: <ArrowRightLeft size={13} /> },
    { key: "MERGE", label: "Gộp đơn", icon: <Merge size={13} /> },
    { key: "SPLIT", label: "Tách đơn", icon: <SplitSquareHorizontal size={13} /> },
    { key: "TRANSFER_ITEMS", label: "Chuyển món lẻ", icon: <MoveRight size={13} /> },
    { key: "LINK_TABLES", label: "Ghép bàn vật lý", icon: <Link2 size={13} /> },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="smt-modal-title"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="min-w-0">
            <h2 id="smt-modal-title" className="text-base font-black text-slate-900 truncate">
              Chuyển bàn · Gộp / Tách · Ghép bàn vật lý
            </h2>
            {effectiveSourceOrder && (
              <p className="text-xs font-semibold text-slate-600 truncate">
                Đơn hiện tại: #{effectiveSourceOrder.id.slice(0, 8).toUpperCase()} ·{" "}
                {getOrderLocationLabel(effectiveSourceOrder)} ·{" "}
                {formatVnd(effectiveSourceOrder.totalAmount)}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-200"
          >
            <X size={18} />
          </button>
        </div>

        {/* 5 Operational Tabs */}
        <div className="flex gap-1 overflow-x-auto no-scrollbar border-b border-slate-200 bg-slate-100 p-1.5 shrink-0">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => {
                setTab(t.key);
                setError(null);
              }}
              className={`flex h-9 shrink-0 flex-1 items-center justify-center gap-1 rounded-lg px-2.5 text-[11px] font-bold transition whitespace-nowrap ${
                tab === t.key
                  ? "bg-[#0066cc] text-white shadow-xs"
                  : "bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {!effectiveSourceOrder ? (
            <div className="rounded-xl border border-dashed border-slate-300 py-8 text-center text-xs font-semibold text-slate-500">
              Chưa có đơn hàng nào đã gửi bếp để thực hiện Chuyển / Gộp / Tách / Ghép bàn.
            </div>
          ) : tab === "TRANSFER" ? (
            <div className="space-y-3">
              <div className="text-xs font-bold text-slate-700">
                Chọn bàn trống để chuyển đơn #{effectiveSourceOrder.id.slice(0, 8).toUpperCase()}:
              </div>
              {availableTransferTables.length === 0 ? (
                <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-xs font-semibold text-amber-900">
                  Hiện không còn bàn trống nào trong chi nhánh. Hãy dùng tab &ldquo;Gộp đơn&rdquo;
                  hoặc &ldquo;Chuyển món lẻ&rdquo;.
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {availableTransferTables.map((t) => {
                    const selected = targetTableId === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setTargetTableId(t.id)}
                        className={`rounded-xl border p-3 text-left transition ${
                          selected
                            ? "border-[#0066cc] bg-blue-50 ring-2 ring-blue-100"
                            : "border-slate-200 bg-white hover:border-blue-300"
                        }`}
                      >
                        <div className="text-sm font-black text-slate-900">{t.name}</div>
                        <div className="mt-0.5 text-[11px] font-semibold text-slate-500">
                          {t.group || "Khu chung"} · {t.capacity ?? 4} chỗ
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {onPrintTransferSlip && (
                <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-bold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoPrintTransferSlip}
                    onChange={(e) => setAutoPrintTransferSlip(e.target.checked)}
                    className="h-4 w-4 accent-[#0066cc]"
                  />
                  <Printer size={14} className="text-[#0066cc]" />
                  <span>Tự động mở phiếu báo chuyển bàn (TABLE_TRANSFER) cho bếp</span>
                </label>
              )}
            </div>
          ) : tab === "MERGE" ? (
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="merge-source-select"
                  className="block text-xs font-bold text-slate-700 mb-1"
                >
                  Đơn nguồn (sẽ chuyển toàn bộ món đi và đóng đơn này)
                </label>
                <select
                  id="merge-source-select"
                  value={effectiveMergeSourceId}
                  onChange={(e) => {
                    setMergeSourceId(e.target.value);
                    if (e.target.value === mergeTargetId) setMergeTargetId("");
                  }}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-900"
                >
                  {activeUnpaidOrders
                    .filter((o) => o.paymentStatus === "UNPAID")
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {getOrderLocationLabel(o)} · #{o.id.slice(0, 8).toUpperCase()} ·{" "}
                        {formatVnd(o.totalAmount)}
                      </option>
                    ))}
                </select>
              </div>

              <label className="flex items-start gap-2.5 rounded-xl border border-blue-200 bg-blue-50/70 p-3 text-xs font-bold text-blue-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={keepSourceTableLinked}
                  onChange={(e) => setKeepSourceTableLinked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[#0066cc]"
                />
                <span>
                  Giữ bàn nguồn ghép chung vào hóa đơn đích (khách đoàn)
                  <span className="block text-[11px] font-medium text-blue-800 mt-0.5">
                    Bàn nguồn vẫn giữ trạng thái Đang phục vụ và hiển thị dạng T01 + T02 trên cùng
                    một hóa đơn.
                  </span>
                </span>
              </label>

              <div>
                <div className="text-xs font-bold text-slate-700 mb-1.5">
                  Chọn đơn đích để gộp vào:
                </div>
                {mergeTargetCandidates.length === 0 ? (
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-xs font-semibold text-slate-600">
                    Cần ít nhất 2 đơn hàng chưa thanh toán để gộp bàn/đơn.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {mergeTargetCandidates.map((o) => {
                      const selected = mergeTargetId === o.id;
                      const activeCount = (o.items ?? []).filter(
                        (i) => i.status !== "CANCELLED",
                      ).length;
                      return (
                        <button
                          key={o.id}
                          type="button"
                          onClick={() => setMergeTargetId(o.id)}
                          className={`flex w-full items-center justify-between rounded-xl border p-3 text-left transition ${
                            selected
                              ? "border-[#0066cc] bg-blue-50 ring-2 ring-blue-100"
                              : "border-slate-200 bg-white hover:border-blue-300"
                          }`}
                        >
                          <div>
                            <div className="text-sm font-black text-slate-900">
                              {getOrderLocationLabel(o)} · #{o.id.slice(0, 8).toUpperCase()}
                            </div>
                            <div className="text-xs font-semibold text-slate-500">
                              {activeCount} dòng món đang phục vụ
                            </div>
                          </div>
                          <span className="text-sm font-black text-[#0066cc]">
                            {formatVnd(o.totalAmount)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : tab === "SPLIT" ? (
            <div className="space-y-4">
              {/* Sub-mode switcher */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setSplitMode("BY_ITEMS")}
                  className={`h-9 rounded-xl border text-xs font-bold transition ${
                    splitMode === "BY_ITEMS"
                      ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                      : "border-slate-200 bg-white text-slate-700"
                  }`}
                >
                  Tách theo món
                </button>
                <button
                  type="button"
                  onClick={() => setSplitMode("EQUAL")}
                  className={`h-9 rounded-xl border text-xs font-bold transition ${
                    splitMode === "EQUAL"
                      ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                      : "border-slate-200 bg-white text-slate-700"
                  }`}
                >
                  Chia đều hóa đơn
                </button>
              </div>

              {splitMode === "BY_ITEMS" ? (
                <div className="space-y-3">
                  <div className="text-xs font-semibold text-slate-600">
                    Chọn số lượng từng món cần tách sang đơn mới (đơn gốc phải còn ít nhất 1 món):
                  </div>

                  <div className="space-y-2 max-h-56 overflow-y-auto">
                    {activeOrderItems.map((item) => {
                      const picked = splitQtyByItemId[item.id] ?? 0;
                      const isDecimal = Boolean(item.variant?.product?.allowDecimalQty);
                      const step = isDecimal ? 0.1 : 1;
                      return (
                        <div
                          key={item.id}
                          className={`flex items-center justify-between gap-2 rounded-xl border p-2.5 ${
                            picked > 0 ? "border-[#0066cc] bg-blue-50/40" : "border-slate-200 bg-white"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-bold text-slate-900">
                              {item.variant?.product?.name}
                              {item.variant?.name ? ` (${item.variant.name})` : ""}
                            </div>
                            <div className="text-[11px] font-semibold text-slate-500">
                              Hiện có: {formatQty(item.quantity)}
                              {isDecimal ? ` ${item.variant?.product?.unit || "kg"}` : ""} ·{" "}
                              {formatVnd(item.unitPrice ?? 0)}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setSplitQtyByItemId((prev) => ({
                                  ...prev,
                                  [item.id]: Math.max(
                                    0,
                                    Number(((prev[item.id] ?? 0) - step).toFixed(3)),
                                  ),
                                }))
                              }
                              className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white"
                            >
                              <Minus size={12} />
                            </button>
                            <span className="w-10 text-center text-xs font-black text-slate-900 tabular-nums">
                              {formatQty(picked)}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setSplitQtyByItemId((prev) => ({
                                  ...prev,
                                  [item.id]: Math.min(
                                    item.quantity,
                                    Number(((prev[item.id] ?? 0) + step).toFixed(3)),
                                  ),
                                }))
                              }
                              className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#0066cc] text-white"
                            >
                              <Plus size={12} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div>
                    <label
                      htmlFor="split-target-table"
                      className="block text-xs font-bold text-slate-700 mb-1"
                    >
                      Bàn đích cho đơn tách (để trống = tách tại cùng bàn)
                    </label>
                    <select
                      id="split-target-table"
                      value={splitTargetTableId}
                      onChange={(e) => setSplitTargetTableId(e.target.value)}
                      className="h-9 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-900"
                    >
                      <option value="">Giữ tại cùng bàn hiện tại</option>
                      {tables
                        .filter((t) => t.id !== effectiveSourceOrder.tableId)
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name} ({t.status === "OCCUPIED" ? "Có khách" : "Trống"})
                          </option>
                        ))}
                    </select>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="text-xs font-semibold text-slate-600">
                    Chia đều tổng hóa đơn{" "}
                    <span className="font-black text-slate-900">
                      {formatVnd(effectiveSourceOrder.totalAmount)}
                    </span>{" "}
                    thành nhiều phiếu con bằng nhau (tổng cộng khớp chính xác từng đồng):
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {[2, 3, 4, 5, 6, 8, 10].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setSplitCount(n)}
                        className={`h-10 min-w-12 rounded-xl border px-3 text-sm font-black transition ${
                          splitCount === n
                            ? "border-[#0066cc] bg-[#0066cc] text-white"
                            : "border-slate-200 bg-white text-slate-700 hover:border-blue-300"
                        }`}
                      >
                        {n} phần
                      </button>
                    ))}
                  </div>

                  <div className="rounded-xl border border-blue-200 bg-blue-50 p-3.5 text-xs font-bold text-blue-900">
                    Dự kiến mỗi phần:{" "}
                    <span className="text-base font-black text-[#0066cc]">
                      ~{formatVnd(Math.floor(effectiveSourceOrder.totalAmount / splitCount))}
                    </span>{" "}
                    × {splitCount} phiếu
                  </div>
                </div>
              )}
            </div>
          ) : tab === "TRANSFER_ITEMS" ? (
            <div className="space-y-4">
              <div>
                <div className="text-xs font-bold text-slate-700 mb-1.5">
                  1. Chọn đơn đang phục vụ (chưa thanh toán) để chuyển món sang:
                </div>
                {transferItemsTargetCandidates.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs font-semibold text-slate-600">
                    Cần ít nhất một đơn hàng UNPAID khác đang phục vụ để chuyển món lẻ.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {transferItemsTargetCandidates.map((o) => {
                      const selected = transferItemsTargetId === o.id;
                      return (
                        <button
                          key={o.id}
                          type="button"
                          onClick={() => setTransferItemsTargetId(o.id)}
                          className={`flex items-center justify-between rounded-xl border p-3 text-left transition ${
                            selected
                              ? "border-[#0066cc] bg-blue-50 ring-2 ring-blue-100"
                              : "border-slate-200 bg-white hover:border-blue-300"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-black text-slate-900 truncate">
                              {getOrderLocationLabel(o)}
                            </div>
                            <div className="text-[11px] font-semibold text-slate-500">
                              #{o.id.slice(0, 8).toUpperCase()}
                            </div>
                          </div>
                          <span className="shrink-0 text-xs font-black text-[#0066cc]">
                            {formatVnd(o.totalAmount)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <div className="text-xs font-bold text-slate-700 mb-1.5">
                  2. Chọn món và số lượng cần chuyển (tự động đóng đơn nguồn nếu chuyển hết món):
                </div>
                <div className="space-y-2 max-h-56 overflow-y-auto">
                  {activeOrderItems.map((item) => {
                    const picked = transferQtyByItemId[item.id] ?? 0;
                    const checked = picked > 0;
                    const isDecimal = Boolean(item.variant?.product?.allowDecimalQty);
                    const step = isDecimal ? 0.1 : 1;
                    return (
                      <div
                        key={item.id}
                        className={`flex items-center justify-between gap-2 rounded-xl border p-2.5 transition ${
                          checked
                            ? "border-[#0066cc] bg-blue-50/40"
                            : "border-slate-200 bg-white"
                        }`}
                      >
                        <label className="flex min-w-0 flex-1 items-center gap-2.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setTransferQtyByItemId((prev) => ({
                                ...prev,
                                [item.id]: e.target.checked ? item.quantity : 0,
                              }));
                            }}
                            className="h-4 w-4 shrink-0 accent-[#0066cc]"
                          />
                          <div className="min-w-0">
                            <div className="truncate text-xs font-bold text-slate-900">
                              {item.variant?.product?.name}
                              {item.variant?.name ? ` (${item.variant.name})` : ""}
                            </div>
                            <div className="text-[11px] font-semibold text-slate-500">
                              Hiện có: {formatQty(item.quantity)}
                              {isDecimal ? ` ${item.variant?.product?.unit || "kg"}` : ""} ·{" "}
                              {formatVnd(item.unitPrice ?? 0)}
                            </div>
                          </div>
                        </label>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setTransferQtyByItemId((prev) => ({
                                ...prev,
                                [item.id]: Math.max(
                                  0,
                                  Number(((prev[item.id] ?? 0) - step).toFixed(3)),
                                ),
                              }))
                            }
                            className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white"
                          >
                            <Minus size={12} />
                          </button>
                          <span className="w-10 text-center text-xs font-black text-slate-900 tabular-nums">
                            {formatQty(picked)}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setTransferQtyByItemId((prev) => ({
                                ...prev,
                                [item.id]: Math.min(
                                  item.quantity,
                                  Number(((prev[item.id] ?? 0) + step).toFixed(3)),
                                ),
                              }))
                            }
                            className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#0066cc] text-white"
                          >
                            <Plus size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Currently Linked Tables */}
              <div>
                <div className="text-xs font-bold text-slate-700 mb-2">
                  Các bàn đang ghép chung vào đơn #{effectiveSourceOrder.id.slice(0, 8).toUpperCase()}:
                </div>
                {currentLinkedTables.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs font-semibold text-slate-500">
                    Đơn hàng mang đi / chưa gắn bàn vật lý.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {currentLinkedTables.map((lt) => (
                      <div
                        key={lt.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/50 px-3.5 py-2.5"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-sm font-black text-slate-900">{lt.name}</span>
                          <span className="text-xs font-semibold text-slate-500">
                            {lt.group || "Khu chung"} · {lt.capacity} chỗ
                          </span>
                          {lt.isPrimary && (
                            <span className="rounded-md bg-[#0066cc] px-2 py-0.5 text-[10px] font-black text-white">
                              Bàn chính
                            </span>
                          )}
                        </div>
                        {!lt.isPrimary && (
                          <button
                            type="button"
                            disabled={busyTableId === lt.id}
                            onClick={() => void handleDetachTable(lt.id, lt.name)}
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 text-xs font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                          >
                            <Unlink size={13} />
                            <span>{busyTableId === lt.id ? "Đang tách..." : "Tách bàn"}</span>
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Attachable Available Tables */}
              <div>
                <div className="text-xs font-bold text-slate-700 mb-2">
                  Ghép thêm bàn trống vào đơn này (khách đoàn):
                </div>
                {attachableTables.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs font-semibold text-slate-600">
                    Không còn bàn trống khả dụng để ghép thêm.
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {attachableTables.map((t) => (
                      <div
                        key={t.id}
                        className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-3"
                      >
                        <div>
                          <div className="text-sm font-black text-slate-900">{t.name}</div>
                          <div className="text-[11px] font-semibold text-slate-500">
                            {t.group || "Khu chung"} · {t.capacity ?? 4} chỗ
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busyTableId === t.id}
                          onClick={() => void handleAttachTable(t.id)}
                          className="mt-2.5 inline-flex h-8 w-full items-center justify-center gap-1 rounded-lg bg-[#0066cc] text-xs font-black text-white hover:bg-[#0052a3] disabled:opacity-50 transition"
                        >
                          <Link2 size={13} />
                          <span>{busyTableId === t.id ? "Đang ghép..." : "Ghép vào đơn"}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700"
            >
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex gap-2 border-t border-slate-200 bg-slate-50 p-4">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
          >
            Đóng
          </button>
          {effectiveSourceOrder && tab === "TRANSFER" && (
            <button
              type="button"
              disabled={submitting || !targetTableId}
              onClick={() => void handleTransfer()}
              className="flex-1 rounded-xl bg-[#0066cc] px-4 py-2.5 text-xs font-black text-white hover:bg-[#0052a3] disabled:opacity-45 transition"
            >
              {submitting ? "Đang chuyển bàn..." : "Xác nhận chuyển bàn"}
            </button>
          )}
          {effectiveSourceOrder && tab === "MERGE" && (
            <button
              type="button"
              disabled={submitting || !effectiveMergeSourceId || !mergeTargetId}
              onClick={() => void handleMerge()}
              className="flex-1 rounded-xl bg-[#0066cc] px-4 py-2.5 text-xs font-black text-white hover:bg-[#0052a3] disabled:opacity-45 transition"
            >
              {submitting ? "Đang gộp đơn..." : "Xác nhận gộp bàn/đơn"}
            </button>
          )}
          {effectiveSourceOrder && tab === "SPLIT" && (
            <button
              type="button"
              disabled={
                submitting ||
                (splitMode === "BY_ITEMS" &&
                  (selectedSplitUnits <= 0 || selectedSplitUnits >= totalActiveUnits - 1e-6))
              }
              onClick={() => void handleSplit()}
              className="flex-1 rounded-xl bg-[#0066cc] px-4 py-2.5 text-xs font-black text-white hover:bg-[#0052a3] disabled:opacity-45 transition"
            >
              {submitting
                ? "Đang tách đơn..."
                : splitMode === "EQUAL"
                  ? `Xác nhận chia ${splitCount} phần`
                  : `Xác nhận tách ${formatQty(selectedSplitUnits)} món`}
            </button>
          )}
          {effectiveSourceOrder && tab === "TRANSFER_ITEMS" && (
            <button
              type="button"
              disabled={submitting || !transferItemsTargetId || selectedTransferItemsCount === 0}
              onClick={() => void handleTransferItems()}
              className="flex-1 rounded-xl bg-[#0066cc] px-4 py-2.5 text-xs font-black text-white hover:bg-[#0052a3] disabled:opacity-45 transition"
            >
              {submitting
                ? "Đang chuyển món..."
                : `Chuyển ${selectedTransferItemsCount} dòng món`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
