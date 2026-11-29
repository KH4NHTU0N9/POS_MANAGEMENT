"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  FlaskConical,
  Loader2,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Trash2,
  Wifi,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";

type PrinterStation = "CASHIER" | "HOT" | "COLD" | "BAR";
type PrinterMode = "BROWSER" | "ESCPOS_BRIDGE";

type PrinterConfigRow = {
  id: string;
  branchId: string;
  name: string;
  station: PrinterStation;
  mode: PrinterMode;
  bridgeUrl: string | null;
  ipAddress: string | null;
  port: number;
  paperWidth: number;
  copies: number;
  isActive: boolean;
  updatedAt: string;
};

type TestPrintResult = {
  ok: boolean;
  simulated: boolean;
  mode: PrinterMode;
  driver: string;
  station: PrinterStation;
  printerName: string;
  target: string;
  jobId: string;
  byteLength: number;
  previewText: string;
  dispatchedAt: string;
  error?: string;
  code?: string;
};

const STATION_META: Record<PrinterStation, { label: string; badge: string }> = {
  CASHIER: { label: "Thu ngân (CASHIER)", badge: "bg-blue-100 text-[#0066cc]" },
  HOT: { label: "Bếp nóng (HOT)", badge: "bg-orange-100 text-orange-800" },
  COLD: { label: "Bếp lạnh (COLD)", badge: "bg-cyan-100 text-cyan-800" },
  BAR: { label: "Quầy bar (BAR)", badge: "bg-purple-100 text-purple-800" },
};

const STATIONS: PrinterStation[] = ["CASHIER", "HOT", "COLD", "BAR"];

export default function PrintersSettingsPage() {
  const { withBranchParam, effectiveBranchId } = useAdminBranch();

  const [printers, setPrinters] = useState<PrinterConfigRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create / Edit Modal
  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [editingPrinter, setEditingPrinter] = useState<PrinterConfigRow | null>(null);
  const [name, setName] = useState("");
  const [station, setStation] = useState<PrinterStation>("HOT");
  const [mode, setMode] = useState<PrinterMode>("BROWSER");
  const [bridgeUrl, setBridgeUrl] = useState("");
  const [ipAddress, setIpAddress] = useState("");
  const [port, setPort] = useState("9100");
  const [paperWidth, setPaperWidth] = useState<58 | 80>(80);
  const [copies, setCopies] = useState("1");
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Test Print Preview Drawer
  const [sandboxTestMode, setSandboxTestMode] = useState(true);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<TestPrintResult | null>(null);

  const loadPrinters = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/printers"), {
        credentials: "include",
        cache: "no-store",
      });
      const body = (await res.json().catch(() => ({}))) as {
        printers?: PrinterConfigRow[];
        error?: string;
      };
      if (!res.ok) {
        setError(body.error || "Không thể tải danh sách máy in.");
        return;
      }
      setPrinters(Array.isArray(body.printers) ? body.printers : []);
    } catch {
      setError("Lỗi kết nối máy chủ khi tải cấu hình máy in.");
    } finally {
      setLoading(false);
    }
  }, [withBranchParam]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadPrinters();
    });
    return () => {
      active = false;
    };
  }, [loadPrinters]);

  const countsByStation = useMemo(() => {
    const map: Record<PrinterStation, { total: number; active: number }> = {
      CASHIER: { total: 0, active: 0 },
      HOT: { total: 0, active: 0 },
      COLD: { total: 0, active: 0 },
      BAR: { total: 0, active: 0 },
    };
    for (const p of printers) {
      map[p.station].total += 1;
      if (p.isActive) map[p.station].active += 1;
    }
    return map;
  }, [printers]);

  function openCreate(defaultStation: PrinterStation = "HOT") {
    setEditingPrinter(null);
    setName("");
    setStation(defaultStation);
    setMode("ESCPOS_BRIDGE");
    setBridgeUrl("sandbox://thermal-relay");
    setIpAddress("192.168.1.50");
    setPort("9100");
    setPaperWidth(80);
    setCopies("1");
    setIsActive(true);
    setFormError(null);
    setModalMode("create");
  }

  function openEdit(row: PrinterConfigRow) {
    setEditingPrinter(row);
    setName(row.name);
    setStation(row.station);
    setMode(row.mode);
    setBridgeUrl(row.bridgeUrl ?? "");
    setIpAddress(row.ipAddress ?? "");
    setPort(String(row.port));
    setPaperWidth(row.paperWidth === 58 ? 58 : 80);
    setCopies(String(row.copies));
    setIsActive(row.isActive);
    setFormError(null);
    setModalMode("edit");
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setFormError(null);

    const parsedPort = Number(port);
    const parsedCopies = Number(copies);
    if (!name.trim()) {
      setFormError("Vui lòng nhập tên máy in.");
      return;
    }
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setFormError("Cổng TCP phải nằm trong khoảng 1–65535.");
      return;
    }
    if (!Number.isInteger(parsedCopies) || parsedCopies < 1 || parsedCopies > 10) {
      setFormError("Số liên in phải từ 1 đến 10.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        ...(editingPrinter ? { id: editingPrinter.id } : {}),
        ...(effectiveBranchId && !editingPrinter ? { branchId: effectiveBranchId } : {}),
        name: name.trim(),
        station,
        mode,
        bridgeUrl: mode === "ESCPOS_BRIDGE" ? bridgeUrl.trim() || null : null,
        ipAddress: mode === "ESCPOS_BRIDGE" ? ipAddress.trim() || null : null,
        port: parsedPort,
        paperWidth,
        copies: parsedCopies,
        isActive,
      };

      const res = await fetch("/api/admin/printers", {
        method: modalMode === "edit" ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setFormError(body.error || "Không thể lưu cấu hình máy in.");
        return;
      }

      setModalMode(null);
      setNotice(
        modalMode === "edit"
          ? `Đã cập nhật máy in "${name.trim()}".`
          : `Đã thêm máy in "${name.trim()}".`,
      );
      await loadPrinters();
    } catch {
      setFormError("Lỗi kết nối máy chủ khi lưu cấu hình máy in.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(row: PrinterConfigRow) {
    if (!window.confirm(`Xóa cấu hình máy in "${row.name}"?`)) return;
    try {
      const res = await fetch(`/api/admin/printers?id=${encodeURIComponent(row.id)}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error || "Không thể xóa máy in.");
        return;
      }
      setNotice(`Đã xóa máy in "${row.name}".`);
      await loadPrinters();
    } catch {
      setError("Lỗi kết nối khi xóa máy in.");
    }
  }

  async function handleTestPrint(row: PrinterConfigRow) {
    setTestingId(row.id);
    setError(null);
    try {
      const res = await fetch("/api/admin/printers/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          printerId: row.id,
          sandbox: sandboxTestMode,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        result?: TestPrintResult;
        error?: string;
      };
      if (body.result) {
        setTestResult(body.result);
      } else if (!res.ok) {
        setError(body.error || "In thử thất bại.");
      }
    } catch {
      setError("Lỗi kết nối khi gửi lệnh in thử.");
    } finally {
      setTestingId(null);
    }
  }

  return (
    <AppShell
      title="Máy in Bếp / Bar & Print Bridge"
      subtitle="Cấu hình in hóa đơn & phiếu bếp đa thiết bị (Browser Print hoặc LAN Thermal ESC/POS Print Bridge + Sandbox mô phỏng)."
      right={
        <div className="flex items-center gap-2">
          <Link
            href="/admin/settings"
            className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
          >
            <ArrowLeft size={15} />
            <span className="hidden sm:inline">Thiết lập chung</span>
          </Link>
          <button
            type="button"
            onClick={() => void loadPrinters()}
            disabled={loading}
            aria-label="Tải lại danh sách máy in"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300"
          >
            <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            onClick={() => openCreate("HOT")}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3]"
          >
            <Plus size={16} />
            <span>Thêm máy in</span>
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        {notice && (
          <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-semibold text-emerald-800">
            <span className="flex items-center gap-2">
              <CheckCircle2 size={16} />
              {notice}
            </span>
            <button type="button" onClick={() => setNotice(null)} aria-label="Đóng">
              <X size={15} />
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-center justify-between rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-semibold text-rose-800"
          >
            <span className="flex items-center gap-2">
              <AlertCircle size={16} />
              {error}
            </span>
            <button type="button" onClick={() => setError(null)} aria-label="Đóng">
              <X size={15} />
            </button>
          </div>
        )}

        {/* Station Summary Cards */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {STATIONS.map((st) => (
            <div
              key={st}
              className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs space-y-2"
            >
              <div className="flex items-center justify-between">
                <span className={`rounded-md px-2 py-0.5 text-xs font-black ${STATION_META[st].badge}`}>
                  {st}
                </span>
                <button
                  type="button"
                  onClick={() => openCreate(st)}
                  className="text-xs font-bold text-[#0066cc] hover:underline"
                >
                  + Thêm
                </button>
              </div>
              <div className="text-sm font-bold text-slate-900">{STATION_META[st].label}</div>
              <div className="text-xs font-medium text-slate-500">
                {countsByStation[st].active}/{countsByStation[st].total} đang hoạt động
              </div>
            </div>
          ))}
        </div>

        {/* Sandbox Mode Toggle Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
            <FlaskConical size={16} className="text-purple-700" />
            <span>
              <strong>Chế độ In thử:</strong> Bật Sandbox để mô phỏng ESC/POS mà không cần kết nối
              relay phần cứng thật.
            </span>
          </div>
          <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-800">
            <input
              type="checkbox"
              checked={sandboxTestMode}
              onChange={(e) => setSandboxTestMode(e.target.checked)}
              className="h-4 w-4 accent-[#0066cc]"
            />
            Mô phỏng Sandbox khi bấm In thử
          </label>
        </div>

        {/* Printers Table */}
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-bold uppercase text-slate-600">
                <tr>
                  <th className="px-4 py-3">Tên máy in</th>
                  <th className="px-4 py-3">Trạm</th>
                  <th className="px-4 py-3">Chế độ</th>
                  <th className="px-4 py-3">Bridge URL / LAN IP:Port</th>
                  <th className="px-4 py-3">Khổ / Liên</th>
                  <th className="px-4 py-3">Trạng thái</th>
                  <th className="px-4 py-3 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && printers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                      <Loader2 size={20} className="mx-auto animate-spin text-[#0066cc]" />
                    </td>
                  </tr>
                ) : printers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-500 font-medium">
                      Chưa có cấu hình máy in nào cho chi nhánh này.
                    </td>
                  </tr>
                ) : (
                  printers.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-bold text-slate-900">{row.name}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded px-2 py-0.5 text-xs font-black ${STATION_META[row.station].badge}`}
                        >
                          {row.station}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs font-bold">
                        {row.mode === "ESCPOS_BRIDGE" ? (
                          <span className="inline-flex items-center gap-1 rounded bg-indigo-50 px-2 py-0.5 text-indigo-800">
                            <Wifi size={12} />
                            ESC/POS Bridge
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 text-slate-700">
                            <Printer size={12} />
                            Browser Print
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs font-mono text-slate-600">
                        {row.mode === "ESCPOS_BRIDGE" ? (
                          <div>
                            <div className="truncate max-w-[240px]">
                              {row.bridgeUrl || "sandbox://thermal-relay"}
                            </div>
                            {row.ipAddress && (
                              <div className="text-[11px] text-slate-400">
                                {row.ipAddress}:{row.port}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">Hộp thoại in trình duyệt</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs font-bold text-slate-700">
                        {row.paperWidth}mm · {row.copies} liên
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded px-2 py-0.5 text-xs font-bold ${
                            row.isActive
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-slate-100 text-slate-500"
                          }`}
                        >
                          {row.isActive ? "Đang bật" : "Tạm tắt"}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={testingId === row.id}
                            onClick={() => void handleTestPrint(row)}
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 text-xs font-bold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                          >
                            <Printer size={13} />
                            <span>{testingId === row.id ? "Đang gửi..." : "In thử"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openEdit(row)}
                            aria-label={`Sửa ${row.name}`}
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDelete(row)}
                            aria-label={`Xóa ${row.name}`}
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Create / Edit Modal */}
      {modalMode && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModalMode(null);
          }}
        >
          <form
            onSubmit={handleSave}
            className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <h2 className="text-base font-black text-slate-900">
                {modalMode === "edit" ? "Chỉnh sửa máy in" : "Thêm máy in mới"}
              </h2>
              <button
                type="button"
                onClick={() => setModalMode(null)}
                aria-label="Đóng"
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {formError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                >
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold uppercase text-slate-700 mb-1">
                    Tên máy in *
                  </label>
                  <input
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="VD: Máy in Bếp Nóng Epson TM-T82"
                    className="h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700 mb-1">
                    Trạm (Station)
                  </label>
                  <select
                    value={station}
                    onChange={(e) => setStation(e.target.value as PrinterStation)}
                    className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold"
                  >
                    {STATIONS.map((st) => (
                      <option key={st} value={st}>
                        {STATION_META[st].label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700 mb-1">
                    Chế độ in
                  </label>
                  <select
                    value={mode}
                    onChange={(e) => setMode(e.target.value as PrinterMode)}
                    className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold"
                  >
                    <option value="BROWSER">Browser Print (PC/Mobile)</option>
                    <option value="ESCPOS_BRIDGE">LAN ESC/POS Print Bridge</option>
                  </select>
                </div>

                {mode === "ESCPOS_BRIDGE" && (
                  <>
                    <div className="sm:col-span-2 space-y-1">
                      <div className="flex items-center justify-between">
                        <label className="block text-xs font-bold uppercase text-slate-700">
                          Print Bridge URL
                        </label>
                        <button
                          type="button"
                          onClick={() => setBridgeUrl("sandbox://thermal-relay")}
                          className="text-[11px] font-bold text-purple-700 hover:underline"
                        >
                          Dùng Sandbox mô phỏng
                        </button>
                      </div>
                      <input
                        value={bridgeUrl}
                        onChange={(e) => setBridgeUrl(e.target.value)}
                        placeholder="http://192.168.1.50:9101/print hoặc sandbox://thermal-relay"
                        className="h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-mono outline-none focus:border-[#0066cc]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold uppercase text-slate-700 mb-1">
                        IP máy in LAN (tùy chọn)
                      </label>
                      <input
                        value={ipAddress}
                        onChange={(e) => setIpAddress(e.target.value)}
                        placeholder="192.168.1.50"
                        className="h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-mono"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold uppercase text-slate-700 mb-1">
                        Cổng TCP (mặc định 9100)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={port}
                        onChange={(e) => setPort(e.target.value)}
                        className="h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-bold"
                      />
                    </div>
                  </>
                )}

                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700 mb-1">
                    Khổ giấy
                  </label>
                  <select
                    value={paperWidth}
                    onChange={(e) => setPaperWidth(Number(e.target.value) === 58 ? 58 : 80)}
                    className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold"
                  >
                    <option value={80}>80mm (48 ký tự)</option>
                    <option value={58}>58mm (32 ký tự)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700 mb-1">
                    Số liên in
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={copies}
                    onChange={(e) => setCopies(e.target.value)}
                    className="h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-bold"
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="h-4 w-4 accent-[#0066cc]"
                />
                Kích hoạt máy in này
              </label>
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3">
              <button
                type="button"
                onClick={() => setModalMode(null)}
                className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={saving}
                className="h-10 rounded-lg bg-[#0066cc] px-5 text-xs font-black text-white hover:bg-[#0052a3] disabled:opacity-50"
              >
                {saving ? "Đang lưu..." : "Lưu cấu hình"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Thermal Preview Drawer / Modal */}
      {testResult && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setTestResult(null);
          }}
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
              <div>
                <h3 className="text-sm font-black text-slate-900">
                  Kết quả In thử ESC/POS · {testResult.station}
                </h3>
                <p className="text-[11px] font-semibold text-slate-500">
                  {testResult.driver} · Job {testResult.jobId} · {testResult.byteLength} bytes
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTestResult(null)}
                aria-label="Đóng"
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X size={17} />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <div
                className={`rounded-lg px-3 py-2 text-xs font-bold ${
                  testResult.ok
                    ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                    : "bg-rose-50 text-rose-800 border border-rose-200"
                }`}
              >
                {testResult.ok
                  ? testResult.simulated
                    ? "Mô phỏng Sandbox thành công! Khổ giấy & ESC/POS payload hợp lệ."
                    : "Đã gửi lệnh in thành công tới LAN Print Bridge."
                  : testResult.error || "Không thể kết nối Print Bridge."}
              </div>

              <pre className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-slate-950 p-3 text-[11px] leading-relaxed text-emerald-300 font-mono whitespace-pre-wrap">
                {testResult.previewText}
              </pre>
            </div>

            <div className="flex justify-end border-t border-slate-100 bg-slate-50 px-4 py-3">
              <button
                type="button"
                onClick={() => setTestResult(null)}
                className="h-9 rounded-lg bg-[#0066cc] px-4 text-xs font-black text-white"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
