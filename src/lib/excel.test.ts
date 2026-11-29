import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  exportWorkbookBuffer,
  generateTemplateBuffer,
  parseAndValidateWorkbook,
  sanitizeExcelCell,
  unwrapCellValue,
  type ExcelColumnDef,
} from "@/lib/excel";

type SampleRow = {
  sku: string;
  name: string;
  price: number;
  active: boolean;
  station: "HOT" | "COLD" | "BAR";
};

const COLUMNS: readonly ExcelColumnDef<SampleRow>[] = [
  { key: "sku", header: "Mã SKU", required: true, type: "string" },
  { key: "name", header: "Tên món", aliases: ["Ten mon"], required: true, type: "string" },
  { key: "price", header: "Giá bán", required: true, type: "integer" },
  { key: "active", header: "Đang bán", type: "boolean", defaultValue: true },
  {
    key: "station",
    header: "Khu vực",
    required: true,
    type: "enum",
    enumValues: ["HOT", "COLD", "BAR"],
  },
];

describe("Excel .xlsx Engine (excel.ts)", () => {
  it("sanitizes formula-injection strings while preserving numeric negative numbers", () => {
    expect(sanitizeExcelCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(sanitizeExcelCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(sanitizeExcelCell("-1+1")).toBe("'-1+1");
    expect(sanitizeExcelCell("@evil")).toBe("'@evil");
    expect(sanitizeExcelCell("  =HYPERLINK()")).toBe("'  =HYPERLINK()");
    expect(sanitizeExcelCell(-50000)).toBe(-50000);
    expect(sanitizeExcelCell("Cà phê sữa đá")).toBe("Cà phê sữa đá");
  });

  it("unwraps ExcelJS formula, richText, and hyperlink cell objects safely", () => {
    expect(unwrapCellValue({ formula: "1+1", result: 2 })).toBe(2);
    expect(unwrapCellValue({ formula: "CMD|calc", result: undefined })).toBe("");
    expect(unwrapCellValue({ formula: "1/0", result: { error: "#DIV/0!" } })).toBe("");
    expect(unwrapCellValue({ richText: [{ text: "Trà " }, { text: "đào" }] })).toBe("Trà đào");
    expect(unwrapCellValue({ text: "POSmangement", hyperlink: "https://example.com" })).toBe(
      "POSmangement",
    );
    expect(
      unwrapCellValue({
        text: { richText: [{ text: "Phở " }, { text: "tái" }] } as unknown as string,
        hyperlink: "https://example.com",
      }),
    ).toBe("Phở tái");
  });

  it("exports and round-trip parses Vietnamese UTF-8 rows accurately", async () => {
    const inputRows: SampleRow[] = [
      { sku: "SKU-001", name: "Phở bò đặc biệt", price: 65000, active: true, station: "HOT" },
      { sku: "SKU-002", name: "Cà phê sữa đá", price: 35000, active: false, station: "BAR" },
    ];

    const buffer = await exportWorkbookBuffer({
      sheetName: "Thực đơn",
      columns: COLUMNS,
      rows: inputRows,
    });
    expect(buffer.byteLength).toBeGreaterThan(1000);

    const parsed = await parseAndValidateWorkbook<SampleRow>({
      data: buffer,
      columns: COLUMNS,
      sheetName: "Thực đơn",
    });

    expect(parsed.missingRequiredHeaders).toEqual([]);
    expect(parsed.invalidCount).toBe(0);
    expect(parsed.validRows).toEqual(inputRows);
  });

  it("generates 2-sheet template workbook with data and guide sheets", async () => {
    const templateBytes = await generateTemplateBuffer({
      sheetName: "Thực đơn",
      columns: COLUMNS,
      exampleRows: [
        { sku: "SKU-DEMO", name: "Trà sen vàng", price: 45000, active: true, station: "COLD" },
      ],
    });

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(templateBytes.slice().buffer);

    expect(wb.worksheets.map((s) => s.name)).toEqual(["Thực đơn", "Hướng dẫn"]);
    const dataSheet = wb.getWorksheet("Thực đơn")!;
    expect(String(dataSheet.getCell(1, 1).value)).toContain("Mã SKU (*)");
    expect(String(dataSheet.getCell(2, 2).value)).toBe("Trà sen vàng");

    const parsed = await parseAndValidateWorkbook<SampleRow>({
      data: templateBytes,
      columns: COLUMNS,
      sheetName: "Thực đơn",
    });
    expect(parsed.validRows).toHaveLength(1);
    expect(parsed.validRows[0]?.sku).toBe("SKU-DEMO");
  });

  it("matches header aliases and reports row-level validation & missing required header errors", async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet("Import");
    sheet.addRow(["Mã SKU", "Ten mon", "Giá bán", "Đang bán", "Khu vực"]);
    sheet.addRow(["SKU-OK", "Bánh mì", "25000", "Có", "hot"]);
    sheet.addRow(["", "Thiếu SKU", "abc", "không", "INVALID_STATION"]);
    sheet.addRow(["SKU-NEG", "Âm giá", -100, "false", "BAR"]);

    const bytes = new Uint8Array(await wb.xlsx.writeBuffer());
    const result = await parseAndValidateWorkbook<SampleRow>({
      data: bytes,
      columns: COLUMNS,
      validateRow: (row, rowNumber) => {
        if (typeof row.price === "number" && row.price < 0) {
          return [{ rowNumber, field: "price", message: "Giá bán không được âm" }];
        }
        return [];
      },
    });

    expect(result.missingRequiredHeaders).toEqual([]);
    expect(result.validRows).toEqual([
      { sku: "SKU-OK", name: "Bánh mì", price: 25000, active: true, station: "HOT" },
    ]);
    expect(result.invalidCount).toBe(2);
    expect(result.errors.some((e) => e.rowNumber === 3 && e.field === "sku")).toBe(true);
    expect(result.errors.some((e) => e.rowNumber === 3 && e.field === "price")).toBe(true);
    expect(result.errors.some((e) => e.rowNumber === 3 && e.field === "station")).toBe(true);
    expect(result.errors.some((e) => e.rowNumber === 4 && e.field === "price")).toBe(true);
  });

  it("rejects calendar overflow dates like 2026-02-31 while accepting valid YYYY-MM-DD dates", async () => {
    type DateRow = { code: string; joinedAt: Date };
    const dateCols: readonly ExcelColumnDef<DateRow>[] = [
      { key: "code", header: "Mã", required: true, type: "string" },
      { key: "joinedAt", header: "Ngày tạo", required: true, type: "date" },
    ];

    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet("Dates");
    sheet.addRow(["Mã", "Ngày tạo"]);
    sheet.addRow(["D-OK", "2026-05-01"]);
    sheet.addRow(["D-LEAP", "2024-02-29"]);
    sheet.addRow(["D-OVERFLOW", "2026-02-31"]);
    sheet.addRow(["D-NONLEAP", "2026-02-29"]);

    const bytes = new Uint8Array(await wb.xlsx.writeBuffer());
    const result = await parseAndValidateWorkbook<DateRow>({
      data: bytes,
      columns: dateCols,
    });

    expect(result.validRows).toHaveLength(2);
    expect(result.validRows.map((r) => r.code)).toEqual(["D-OK", "D-LEAP"]);
    expect(result.invalidCount).toBe(2);
    expect(result.errors.some((e) => e.rowNumber === 4 && e.field === "joinedAt")).toBe(true);
    expect(result.errors.some((e) => e.rowNumber === 5 && e.field === "joinedAt")).toBe(true);
  });

  it("enforces maxRows and maxScanRows bounds on large or sparse workbooks", async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet("Sparse");
    sheet.addRow(["Mã SKU", "Tên món", "Giá bán", "Đang bán", "Khu vực"]);
    sheet.addRow(["SKU-1", "Món 1", 10000, true, "HOT"]);
    sheet.addRow(["SKU-2", "Món 2", 20000, true, "COLD"]);
    sheet.addRow(["SKU-3", "Món 3", 30000, true, "BAR"]);
    // Simulate a crafted sparse formatting cell far past maxScanRows
    sheet.getCell(50000, 1).value = " ";

    const bytes = new Uint8Array(await wb.xlsx.writeBuffer());
    const bounded = await parseAndValidateWorkbook<SampleRow>({
      data: bytes,
      columns: COLUMNS,
      maxRows: 2,
      maxScanRows: 100,
    });

    expect(bounded.rows).toHaveLength(2);
    expect(bounded.validRows.map((r) => r.sku)).toEqual(["SKU-1", "SKU-2"]);
  });
});
