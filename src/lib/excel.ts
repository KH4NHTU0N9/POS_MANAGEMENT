import ExcelJS from "exceljs";

export type ExcelColumnType = "string" | "number" | "integer" | "boolean" | "date" | "enum";

export type ExcelColumnDef<T extends Record<string, unknown> = Record<string, unknown>> = {
  key: keyof T & string;
  header: string;
  aliases?: readonly string[];
  type?: ExcelColumnType;
  required?: boolean;
  width?: number;
  enumValues?: readonly string[];
  description?: string;
  defaultValue?: unknown;
  transform?: (row: T) => unknown;
};

export type ExcelRowError = {
  rowNumber: number;
  field: string;
  message: string;
};

export type ExcelParsedRow<T> = {
  rowNumber: number;
  data: Partial<T>;
  errors: ExcelRowError[];
  valid: boolean;
};

export type ExcelParseResult<T> = {
  rows: ExcelParsedRow<T>[];
  validRows: T[];
  errors: ExcelRowError[];
  invalidCount: number;
  headersFound: string[];
  missingRequiredHeaders: string[];
};

const FORMULA_PREFIX_RE = /^\s*[=+\-@\t\r]/;

export function sanitizeExcelCell(val: unknown): string | number | boolean | Date | null {
  if (val === null || val === undefined) return "";
  if (typeof val === "number") {
    return Number.isFinite(val) ? val : "";
  }
  if (typeof val === "boolean" || val instanceof Date) {
    return val;
  }
  const str = String(val);
  if (FORMULA_PREFIX_RE.test(str)) {
    return `'${str}`;
  }
  return str;
}

export function unwrapCellValue(cellValue: ExcelJS.CellValue): unknown {
  if (cellValue === null || cellValue === undefined) {
    return "";
  }
  if (
    typeof cellValue === "string" ||
    typeof cellValue === "number" ||
    typeof cellValue === "boolean" ||
    cellValue instanceof Date
  ) {
    return cellValue;
  }
  if (typeof cellValue === "object") {
    if ("formula" in cellValue || "sharedFormula" in cellValue) {
      const result = (cellValue as { result?: unknown }).result;
      if (result === undefined || result === null) {
        return "";
      }
      if (typeof result === "object" && result !== null && "error" in result) {
        return "";
      }
      return unwrapCellValue(result as ExcelJS.CellValue);
    }
    if ("richText" in cellValue && Array.isArray((cellValue as { richText?: unknown }).richText)) {
      return (cellValue as { richText: Array<{ text?: string }> }).richText
        .map((part) => (typeof part.text === "string" ? part.text : ""))
        .join("");
    }
    if ("text" in cellValue) {
      const innerText = (cellValue as { text?: unknown }).text;
      if (typeof innerText === "string") {
        return innerText;
      }
      if (innerText !== null && innerText !== undefined && innerText !== cellValue) {
        return unwrapCellValue(innerText as ExcelJS.CellValue);
      }
    }
    if ("error" in cellValue) {
      return "";
    }
  }
  return String(cellValue);
}

function normalizeHeader(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/\s*\(\*\)\s*$/g, "")
    .replace(/\*+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export async function exportWorkbookBuffer<T extends Record<string, unknown>>({
  sheetName = "Dữ liệu",
  columns,
  rows,
}: {
  sheetName?: string;
  columns: readonly ExcelColumnDef<T>[];
  rows: readonly T[];
}): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "POSmangement";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(sheetName, {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  sheet.columns = columns.map((col) => ({
    header: col.header,
    key: col.key,
    width: col.width ?? Math.max(16, Math.min(40, col.header.length + 6)),
  }));

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
  headerRow.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF0066CC" },
  };
  headerRow.alignment = { vertical: "middle", horizontal: "left" };
  headerRow.height = 24;

  for (const row of rows) {
    const rowObj: Record<string, unknown> = {};
    for (const col of columns) {
      const raw = col.transform ? col.transform(row) : row[col.key];
      rowObj[col.key] = sanitizeExcelCell(raw);
    }
    sheet.addRow(rowObj);
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer);
}

export function downloadWorkbookBuffer(filename: string, bytes: Uint8Array): void {
  if (typeof window === "undefined") return;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename.endsWith(".xlsx") ? filename : `${filename}.xlsx`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export async function generateTemplateBuffer<T extends Record<string, unknown>>({
  sheetName = "Dữ liệu",
  columns,
  exampleRows = [],
}: {
  sheetName?: string;
  columns: readonly ExcelColumnDef<T>[];
  exampleRows?: readonly Partial<T>[];
}): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "POSmangement";
  workbook.created = new Date();

  const dataSheet = workbook.addWorksheet(sheetName, {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  dataSheet.columns = columns.map((col) => ({
    header: col.required ? `${col.header} (*)` : col.header,
    key: col.key,
    width: col.width ?? Math.max(18, Math.min(40, col.header.length + 8)),
  }));

  const headerRow = dataSheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
  headerRow.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF0066CC" },
  };
  headerRow.height = 24;

  for (const example of exampleRows) {
    const rowObj: Record<string, unknown> = {};
    for (const col of columns) {
      const val = example[col.key] ?? col.defaultValue ?? "";
      rowObj[col.key] = sanitizeExcelCell(val);
    }
    dataSheet.addRow(rowObj);
  }

  // Apply Excel list dropdown data validation for enum columns on rows 2..500
  columns.forEach((col, colIndex) => {
    if (col.enumValues && col.enumValues.length > 0) {
      const listFormula = `"${col.enumValues.join(",")}"`;
      const colNumber = colIndex + 1;
      for (let r = 2; r <= 200; r += 1) {
        dataSheet.getCell(r, colNumber).dataValidation = {
          type: "list",
          allowBlank: !col.required,
          formulae: [listFormula],
          showErrorMessage: true,
          errorTitle: "Giá trị không hợp lệ",
          error: `Vui lòng chọn một trong: ${col.enumValues.join(", ")}`,
        };
      }
    }
  });

  // Sheet 2: Instructions
  const guideSheet = workbook.addWorksheet("Hướng dẫn");
  guideSheet.columns = [
    { header: "Tên cột", key: "header", width: 26 },
    { header: "Mã trường", key: "key", width: 20 },
    { header: "Bắt buộc", key: "required", width: 14 },
    { header: "Kiểu dữ liệu", key: "type", width: 16 },
    { header: "Giá trị hợp lệ", key: "validValues", width: 34 },
    { header: "Ghi chú", key: "description", width: 45 },
  ];

  const guideHeader = guideSheet.getRow(1);
  guideHeader.font = { bold: true, color: { argb: "FFFFFFFF" } };
  guideHeader.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF0F172A" },
  };

  for (const col of columns) {
    guideSheet.addRow({
      header: col.header,
      key: col.key,
      required: col.required ? "Bắt buộc" : "Tùy chọn",
      type: col.type ?? "string",
      validValues: col.enumValues ? col.enumValues.join(", ") : "",
      description: col.description ?? "",
    });
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer);
}

const ISO_DATE_PREFIX_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

function parseStrictCalendarDate(input: string): Date | null {
  const trimmed = input.trim();
  const match = ISO_DATE_PREFIX_RE.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return null;
  }

  if (!match[4]) {
    return utcDate;
  }

  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  if (hour > 23 || minute > 59 || second > 59) return null;

  const full = new Date(trimmed);
  return Number.isNaN(full.getTime()) ? null : full;
}

function coerceCellValue<T extends Record<string, unknown>>(
  raw: unknown,
  col: ExcelColumnDef<T>,
): { ok: true; value: unknown } | { ok: false; message: string } {
  const isBlank =
    raw === null ||
    raw === undefined ||
    (typeof raw === "string" && raw.trim() === "");

  if (isBlank) {
    if (col.defaultValue !== undefined) {
      return { ok: true, value: col.defaultValue };
    }
    if (col.required) {
      return { ok: false, message: `Thiếu giá trị bắt buộc cho cột "${col.header}"` };
    }
    return { ok: true, value: undefined };
  }

  const colType = col.type ?? "string";

  if (colType === "string") {
    const s = String(raw).trim();
    const cleaned = s.startsWith("'") && FORMULA_PREFIX_RE.test(s.slice(1)) ? s.slice(1) : s;
    const safe = FORMULA_PREFIX_RE.test(cleaned) ? `'${cleaned}` : cleaned;
    return { ok: true, value: safe };
  }

  if (colType === "number" || colType === "integer") {
    const normalized =
      typeof raw === "number"
        ? raw
        : Number(String(raw).trim().replace(/,/g, ""));
    if (!Number.isFinite(normalized)) {
      return { ok: false, message: `"${col.header}" phải là số hợp lệ` };
    }
    if (colType === "integer" && !Number.isInteger(normalized)) {
      return { ok: false, message: `"${col.header}" phải là số nguyên` };
    }
    return { ok: true, value: normalized };
  }

  if (colType === "boolean") {
    if (typeof raw === "boolean") return { ok: true, value: raw };
    const text = String(raw).trim().toLowerCase();
    if (["true", "1", "yes", "có", "co", "bật", "bat", "x"].includes(text)) {
      return { ok: true, value: true };
    }
    if (["false", "0", "no", "không", "khong", "tắt", "tat"].includes(text)) {
      return { ok: true, value: false };
    }
    return { ok: false, message: `"${col.header}" phải là Có/Không hoặc true/false` };
  }

  if (colType === "date") {
    if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
      return { ok: true, value: raw };
    }
    const parsed = parseStrictCalendarDate(String(raw));
    if (!parsed) {
      return { ok: false, message: `"${col.header}" phải là ngày hợp lệ (YYYY-MM-DD)` };
    }
    return { ok: true, value: parsed };
  }

  if (colType === "enum") {
    const text = String(raw).trim();
    if (col.enumValues && col.enumValues.length > 0) {
      const matched = col.enumValues.find((v) => v.toLowerCase() === text.toLowerCase());
      if (!matched) {
        return {
          ok: false,
          message: `"${col.header}" phải thuộc: ${col.enumValues.join(", ")}`,
        };
      }
      return { ok: true, value: matched };
    }
    return { ok: true, value: text };
  }

  return { ok: true, value: raw };
}

export async function parseAndValidateWorkbook<T extends Record<string, unknown>>({
  data,
  columns,
  sheetName,
  validateRow,
  maxRows,
  maxScanRows = 10000,
}: {
  data: ArrayBuffer | Uint8Array;
  columns: readonly ExcelColumnDef<T>[];
  sheetName?: string;
  validateRow?: (row: Partial<T>, rowNumber: number) => ExcelRowError[];
  maxRows?: number;
  maxScanRows?: number;
}): Promise<ExcelParseResult<T>> {
  const workbook = new ExcelJS.Workbook();
  const loadBytes = data instanceof Uint8Array ? data.slice().buffer : data;
  await workbook.xlsx.load(loadBytes);

  const worksheet = sheetName
    ? workbook.getWorksheet(sheetName) ?? workbook.worksheets[0]
    : workbook.worksheets[0];

  if (!worksheet) {
    return {
      rows: [],
      validRows: [],
      errors: [{ rowNumber: 1, field: "_file", message: "Tệp Excel không có sheet dữ liệu nào" }],
      invalidCount: 1,
      headersFound: [],
      missingRequiredHeaders: columns.filter((c) => c.required).map((c) => c.header),
    };
  }

  const headerRow = worksheet.getRow(1);
  const headersFound: string[] = [];
  const colIndexByKey = new Map<string, number>();

  headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    const rawHeader = String(unwrapCellValue(cell.value) ?? "").trim();
    if (!rawHeader) return;
    headersFound.push(rawHeader);
    const norm = normalizeHeader(rawHeader);

    for (const col of columns) {
      if (colIndexByKey.has(col.key)) continue;
      const candidates = [
        normalizeHeader(col.header),
        normalizeHeader(col.key),
        ...(col.aliases ?? []).map((a) => normalizeHeader(a)),
      ];
      if (candidates.includes(norm)) {
        colIndexByKey.set(col.key, colNumber);
      }
    }
  });

  const missingRequiredHeaders = columns
    .filter((c) => c.required && !colIndexByKey.has(c.key))
    .map((c) => c.header);

  const parsedRows: ExcelParsedRow<T>[] = [];
  const validRows: T[] = [];
  const allErrors: ExcelRowError[] = [];

  const normalizedMaxScan = Math.max(1, Math.trunc(maxScanRows));
  const lastRowToScan = Math.min(worksheet.rowCount, normalizedMaxScan + 1);
  const normalizedMaxRows =
    typeof maxRows === "number" && Number.isFinite(maxRows)
      ? Math.max(1, Math.trunc(maxRows))
      : null;

  for (let rowNumber = 2; rowNumber <= lastRowToScan; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    let hasAnyValue = false;
    const rawValues = new Map<string, unknown>();

    for (const col of columns) {
      const colIdx = colIndexByKey.get(col.key);
      if (!colIdx) {
        rawValues.set(col.key, undefined);
        continue;
      }
      const cell = row.getCell(colIdx);
      const val = unwrapCellValue(cell.value);
      if (val !== null && val !== undefined && String(val).trim() !== "") {
        hasAnyValue = true;
      }
      rawValues.set(col.key, val);
    }

    if (!hasAnyValue) {
      continue;
    }

    const rowData: Partial<T> = {};
    const rowErrors: ExcelRowError[] = [];

    for (const col of columns) {
      const coerced = coerceCellValue(rawValues.get(col.key), col);
      if (!coerced.ok) {
        rowErrors.push({
          rowNumber,
          field: col.key,
          message: coerced.message,
        });
      } else if (coerced.value !== undefined) {
        (rowData as Record<string, unknown>)[col.key] = coerced.value;
      }
    }

    if (validateRow) {
      const extraErrors = validateRow(rowData, rowNumber);
      if (Array.isArray(extraErrors) && extraErrors.length > 0) {
        rowErrors.push(...extraErrors);
      }
    }

    const isValid = rowErrors.length === 0;
    parsedRows.push({
      rowNumber,
      data: rowData,
      errors: rowErrors,
      valid: isValid,
    });

    if (isValid) {
      validRows.push(rowData as T);
    } else {
      allErrors.push(...rowErrors);
    }

    if (normalizedMaxRows !== null && parsedRows.length >= normalizedMaxRows) {
      break;
    }
  }

  return {
    rows: parsedRows,
    validRows,
    errors: allErrors,
    invalidCount: parsedRows.filter((r) => !r.valid).length,
    headersFound,
    missingRequiredHeaders,
  };
}
