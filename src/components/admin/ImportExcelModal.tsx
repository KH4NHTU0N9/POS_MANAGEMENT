"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import {
  downloadWorkbookBuffer,
  generateTemplateBuffer,
  parseAndValidateWorkbook,
  type ExcelColumnDef,
  type ExcelParseResult,
  type ExcelRowError,
} from "@/lib/excel";

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_ROWS = 2000;

export type ImportExcelModalProps<T extends Record<string, unknown>> = {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  templateFilename: string;
  sheetName?: string;
  columns: readonly ExcelColumnDef<T>[];
  exampleRows?: readonly Partial<T>[];
  validateRow?: (row: Partial<T>, rowNumber: number) => ExcelRowError[];
  onCommit: (validRows: T[]) => Promise<{ message?: string } | void>;
};

export function ImportExcelModal<T extends Record<string, unknown>>({
  open,
  onClose,
  title,
  subtitle,
  templateFilename,
  sheetName = "Dữ liệu",
  columns,
  exampleRows = [],
  validateRow,
  onCommit,
}: ImportExcelModalProps<T>) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [dragging, setDragging] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [parseResult, setParseResult] = useState<ExcelParseResult<T> | null>(null);
  const [filterMode, setFilterMode] = useState<"ALL" | "VALID" | "ERRORS">("ALL");
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !committing) {
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, committing, onClose]);

  const previewColumns = useMemo(() => columns.slice(0, 6), [columns]);

  const filteredRows = useMemo(() => {
    if (!parseResult) return [];
    if (filterMode === "VALID") return parseResult.rows.filter((r) => r.valid);
    if (filterMode === "ERRORS") return parseResult.rows.filter((r) => !r.valid);
    return parseResult.rows;
  }, [parseResult, filterMode]);

  if (!open) return null;

  function resetState() {
    setFileName(null);
    setParseResult(null);
    setFilterMode("ALL");
    setError(null);
    setSuccessMsg(null);
  }

  async function handleDownloadTemplate() {
    try {
      setError(null);
      const bytes = await generateTemplateBuffer({
        sheetName,
        columns,
        exampleRows,
      });
      downloadWorkbookBuffer(templateFilename, bytes);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tạo tệp mẫu Excel.");
    }
  }

  async function processFile(file: File) {
    setError(null);
    setSuccessMsg(null);
    setParseResult(null);

    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      setError("Chỉ hỗ trợ tệp Excel định dạng .xlsx.");
      return;
    }
    if (file.size > MAX_FILE_SIZE_BYTES) {
      setError("Dung lượng tệp vượt quá giới hạn tối đa 5 MB.");
      return;
    }

    setFileName(file.name);
    setParsing(true);
    try {
      const buffer = await file.arrayBuffer();
      const result = await parseAndValidateWorkbook<T>({
        data: buffer,
        columns,
        sheetName,
        validateRow,
        maxRows: MAX_IMPORT_ROWS + 1,
      });

      if (result.rows.length > MAX_IMPORT_ROWS) {
        setError(`Tệp vượt quá giới hạn ${MAX_IMPORT_ROWS} dòng mỗi lần nhập.`);
        return;
      }

      if (result.missingRequiredHeaders.length > 0) {
        setError(
          `Thiếu cột bắt buộc trong tệp Excel: ${result.missingRequiredHeaders.join(", ")}. Vui lòng tải tệp mẫu để đối chiếu.`,
        );
      }

      setParseResult(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể đọc tệp .xlsx. Tệp có thể bị hỏng.");
    } finally {
      setParsing(false);
    }
  }

  async function handleCommit() {
    if (!parseResult || parseResult.validRows.length === 0 || committing) return;
    setCommitting(true);
    setError(null);
    try {
      const res = await onCommit(parseResult.validRows);
      setSuccessMsg(
        res?.message || `Đã nhập thành công ${parseResult.validRows.length} dòng dữ liệu hợp lệ.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể lưu dữ liệu nhập từ Excel.");
    } finally {
      setCommitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-excel-modal-title"
      className="fixed inset-0 z-[80] flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
        onClick={() => {
          if (!committing) onClose();
        }}
      />
      <div className="relative z-10 flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-[#0066cc]">
              <FileSpreadsheet size={20} />
            </div>
            <div>
              <h2 id="import-excel-modal-title" className="text-lg font-black text-slate-900">
                {title}
              </h2>
              {subtitle && <p className="text-xs font-medium text-slate-600">{subtitle}</p>}
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!committing) onClose();
            }}
            aria-label="Đóng hộp thoại nhập Excel"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-100 bg-blue-50/70 px-4 py-3">
            <div className="text-xs font-medium text-slate-700">
              Bước 1: Tải tệp mẫu chuẩn (`.xlsx`) có sẵn hướng dẫn &amp; danh sách giá trị hợp lệ.
            </div>
            <button
              type="button"
              onClick={() => void handleDownloadTemplate()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white border border-blue-200 px-3 py-1.5 text-xs font-bold text-[#0066cc] hover:bg-blue-50 shadow-2xs"
            >
              <Download size={14} />
              Tải tệp mẫu .xlsx
            </button>
          </div>

          {/* Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const file = e.dataTransfer.files?.[0];
              if (file) void processFile(file);
            }}
            className={`rounded-xl border-2 border-dashed p-6 text-center transition ${
              dragging
                ? "border-[#0066cc] bg-blue-50/60"
                : "border-slate-300 bg-slate-50/60 hover:border-blue-300"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void processFile(file);
              }}
              className="hidden"
            />
            <Upload size={26} className="mx-auto text-[#0066cc]" />
            <p className="mt-2 text-sm font-bold text-slate-800">
              {fileName ? `Đã chọn: ${fileName}` : "Kéo thả tệp .xlsx vào đây hoặc bấm để chọn tệp"}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Tối đa 5 MB · 2.000 dòng · Tự động kiểm tra lỗi từng dòng trước khi lưu
            </p>
            <div className="mt-3 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={parsing || committing}
                className="rounded-lg bg-[#0066cc] px-4 py-2 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
              >
                {parsing ? "Đang phân tích..." : "Chọn tệp .xlsx"}
              </button>
              {parseResult && (
                <button
                  type="button"
                  onClick={resetState}
                  disabled={committing}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  Chọn lại
                </button>
              )}
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800"
            >
              <AlertCircle size={18} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800"
            >
              <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {parseResult && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                  <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-slate-700">
                    Tổng: {parseResult.rows.length} dòng
                  </span>
                  <span className="rounded-lg bg-emerald-100 px-2.5 py-1 text-emerald-800">
                    Hợp lệ: {parseResult.validRows.length}
                  </span>
                  <span className="rounded-lg bg-rose-100 px-2.5 py-1 text-rose-800">
                    Lỗi: {parseResult.invalidCount}
                  </span>
                </div>

                <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 text-xs font-bold">
                  {(
                    [
                      { key: "ALL", label: "Tất cả" },
                      { key: "VALID", label: "Hợp lệ" },
                      { key: "ERRORS", label: "Có lỗi" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setFilterMode(tab.key)}
                      className={`rounded-md px-2.5 py-1 transition ${
                        filterMode === tab.key
                          ? "bg-white text-[#0066cc] shadow-2xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="max-h-72 overflow-auto rounded-xl border border-slate-200">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2 font-black text-slate-600">Dòng</th>
                      <th className="px-3 py-2 font-black text-slate-600">Trạng thái</th>
                      {previewColumns.map((col) => (
                        <th key={col.key} className="px-3 py-2 font-black text-slate-600">
                          {col.header}
                        </th>
                      ))}
                      <th className="px-3 py-2 font-black text-slate-600">Chi tiết lỗi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredRows.slice(0, 200).map((row) => (
                      <tr key={row.rowNumber} className={row.valid ? "bg-white" : "bg-rose-50/40"}>
                        <td className="px-3 py-2 font-bold text-slate-500">#{row.rowNumber}</td>
                        <td className="px-3 py-2">
                          {row.valid ? (
                            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 font-bold text-emerald-700">
                              <CheckCircle2 size={12} /> Hợp lệ
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-md bg-rose-100 px-2 py-0.5 font-bold text-rose-700">
                              <XCircle size={12} /> Lỗi
                            </span>
                          )}
                        </td>
                        {previewColumns.map((col) => {
                          const v = row.data[col.key];
                          return (
                            <td key={col.key} className="px-3 py-2 text-slate-800 max-w-[160px] truncate">
                              {v === undefined || v === null ? "—" : String(v)}
                            </td>
                          );
                        })}
                        <td className="px-3 py-2 text-rose-700 font-medium">
                          {row.errors.length > 0
                            ? row.errors.map((e) => e.message).join("; ")
                            : "—"}
                        </td>
                      </tr>
                    ))}
                    {filteredRows.length === 0 && (
                      <tr>
                        <td
                          colSpan={previewColumns.length + 3}
                          className="px-4 py-6 text-center text-slate-500 font-semibold"
                        >
                          Không có dòng dữ liệu nào trong mục này.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button
            type="button"
            onClick={() => {
              if (!committing) onClose();
            }}
            disabled={committing}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            Đóng
          </button>
          <button
            type="button"
            onClick={() => void handleCommit()}
            disabled={
              committing ||
              parsing ||
              !parseResult ||
              parseResult.validRows.length === 0 ||
              parseResult.missingRequiredHeaders.length > 0
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 py-2 text-xs font-black text-white hover:bg-[#0052a3] disabled:opacity-50 shadow-sm"
          >
            {committing && <Loader2 size={14} className="animate-spin" />}
            Xác nhận nhập ({parseResult?.validRows.length ?? 0} dòng hợp lệ)
          </button>
        </div>
      </div>
    </div>
  );
}
