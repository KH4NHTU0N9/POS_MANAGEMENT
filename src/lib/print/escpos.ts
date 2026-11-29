export type PrintStation = "HOT" | "COLD" | "BAR" | "CASHIER";
export type PrintMode = "BROWSER" | "ESCPOS_BRIDGE";
export type PaperWidth = 58 | 80;

export type PrintTicketLine = {
  name: string;
  quantity: number;
  price: number;
  lineTotal?: number;
  note?: string | null;
  course?: number;
  holdState?: "NONE" | "HELD" | "FIRED";
  seatLabel?: string | null;
  station?: string | null;
};

export type PrintDocumentInput = {
  orderId: string;
  mode: "BILL" | "KITCHEN_DOCKET" | "KITCHEN_VOID" | "TABLE_TRANSFER";
  printType?: "PRE_BILL" | "RECEIPT" | "REPRINT" | "KITCHEN_VOID";
  station?: PrintStation;
  branchName?: string;
  tableName?: string;
  cashierName?: string;
  customerName?: string;
  printSeq?: number | null;
  createdAt?: string;
  fromTableName?: string;
  toTableName?: string;
  voidReasonLabel?: string;
  items: PrintTicketLine[];
  subtotal?: number;
  discount?: number;
  serviceCharge?: number;
  surcharge?: number;
  tax?: number;
  taxInclusive?: boolean;
  totalAmount?: number;
  paidAmount?: number;
  changeAmount?: number;
  paymentStatus?: string;
};

export type PrinterTargetConfig = {
  id?: string;
  name: string;
  station: PrintStation;
  mode: PrintMode;
  bridgeUrl?: string | null;
  ipAddress?: string | null;
  port?: number;
  paperWidth?: PaperWidth;
  copies?: number;
};

export type EscPosBuildResult = {
  bytes: Uint8Array;
  base64: string;
  previewText: string;
  lineWidth: number;
  byteLength: number;
};

export type PrintDispatchResult = {
  ok: boolean;
  simulated: boolean;
  mode: PrintMode;
  driver: "BROWSER_POPUP" | "SANDBOX_SIMULATION" | "HTTP_BRIDGE";
  station: PrintStation;
  printerName: string;
  target: string;
  jobId: string;
  byteLength: number;
  rawBase64?: string;
  previewText: string;
  dispatchedAt: string;
  error?: string;
  code?: "BRIDGE_UNREACHABLE" | "INVALID_BRIDGE_URL" | "HTTP_ERROR";
};

export interface PrintAdapter {
  readonly mode: PrintMode;
  dispatch(
    doc: PrintDocumentInput,
    config: PrinterTargetConfig,
    opts?: { sandbox?: boolean },
  ): Promise<PrintDispatchResult>;
}

export const ESC_INIT = [0x1b, 0x40] as const;
export const ALIGN_LEFT = [0x1b, 0x61, 0x00] as const;
export const ALIGN_CENTER = [0x1b, 0x61, 0x01] as const;
export const ALIGN_RIGHT = [0x1b, 0x61, 0x02] as const;
export const BOLD_ON = [0x1b, 0x45, 0x01] as const;
export const BOLD_OFF = [0x1b, 0x45, 0x00] as const;
export const SIZE_NORMAL = [0x1d, 0x21, 0x00] as const;
export const SIZE_DOUBLE = [0x1d, 0x21, 0x11] as const;
export const FEED_AND_CUT = [0x1b, 0x64, 0x04, 0x1d, 0x56, 0x42, 0x00] as const;

export function toEscPosAscii(text: string): string {
  return String(text ?? "")
    .replaceAll("đ", "d")
    .replaceAll("Đ", "D")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, " ");
}

function formatMoneyPlain(amount: number): string {
  const rounded = Math.round(Number.isFinite(amount) ? amount : 0);
  return `${rounded.toLocaleString("en-US")}d`;
}

function formatQtyPlain(qty: number): string {
  const safe = Number.isFinite(qty) ? Math.max(0, Number(qty.toFixed(3))) : 0;
  return Number.isInteger(safe) ? String(safe) : safe.toString();
}

function wrapText(text: string, width: number): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      if (word.length <= width) {
        current = word;
      } else {
        for (let i = 0; i < word.length; i += width) {
          lines.push(word.slice(i, i + width));
        }
      }
      continue;
    }
    if (current.length + 1 + word.length <= width) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      if (word.length <= width) {
        current = word;
      } else {
        current = "";
        for (let i = 0; i < word.length; i += width) {
          const chunk = word.slice(i, i + width);
          if (i + width >= word.length) current = chunk;
          else lines.push(chunk);
        }
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function formatLeftRight(left: string, right: string, width: number): string {
  const cleanLeft = left.trim();
  const cleanRight = right.trim();
  if (cleanLeft.length + cleanRight.length + 1 <= width) {
    const gap = width - cleanLeft.length - cleanRight.length;
    return `${cleanLeft}${" ".repeat(gap)}${cleanRight}`;
  }
  const maxLeft = Math.max(4, width - cleanRight.length - 1);
  return `${cleanLeft.slice(0, maxLeft)} ${cleanRight}`;
}

function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function getHeadingLabel(doc: PrintDocumentInput): string {
  if (doc.mode === "KITCHEN_DOCKET") {
    const st = doc.station ?? "HOT";
    return st === "BAR"
      ? "PHIEU QUAY BAR"
      : st === "COLD"
        ? "PHIEU BEP LANH"
        : "PHIEU BEP NONG";
  }
  if (doc.mode === "KITCHEN_VOID") return "PHIEU HUY MON BEP";
  if (doc.mode === "TABLE_TRANSFER") return "PHIEU CHUYEN BAN";
  return doc.paymentStatus === "PAID" || doc.printType === "RECEIPT"
    ? "HOA DON THANH TOAN"
    : "PHIEU TAM TINH";
}

function getUtf8HeadingLabel(doc: PrintDocumentInput): string {
  if (doc.mode === "KITCHEN_DOCKET") {
    const st = doc.station ?? "HOT";
    return st === "BAR"
      ? "PHIẾU QUẦY BAR"
      : st === "COLD"
        ? "PHIẾU BẾP LẠNH"
        : "PHIẾU BẾP NÓNG";
  }
  if (doc.mode === "KITCHEN_VOID") return "PHIẾU HỦY MÓN BẾP";
  if (doc.mode === "TABLE_TRANSFER") return "PHIẾU CHUYỂN BÀN";
  return doc.paymentStatus === "PAID" || doc.printType === "RECEIPT"
    ? "HÓA ĐƠN THANH TOÁN"
    : "PHIẾU TẠM TÍNH";
}

export function buildEscPosTicket(
  doc: PrintDocumentInput,
  opts?: { paperWidth?: PaperWidth; copies?: number },
): EscPosBuildResult {
  const paperWidth: PaperWidth = opts?.paperWidth === 58 ? 58 : 80;
  const lineWidth = paperWidth === 58 ? 32 : 48;
  const copies = Math.min(10, Math.max(1, Math.floor(opts?.copies ?? 1)));
  const divider = "-".repeat(lineWidth);
  const shortOrder = String(doc.orderId || "ORDER").slice(0, 8).toUpperCase();

  const previewLines: string[] = [];
  const byteChunks: number[] = [];

  const pushBytes = (arr: readonly number[]) => {
    for (const b of arr) byteChunks.push(b);
  };
  const pushAsciiLine = (line: string) => {
    const ascii = toEscPosAscii(line);
    for (let i = 0; i < ascii.length; i += 1) {
      byteChunks.push(ascii.charCodeAt(i));
    }
    byteChunks.push(0x0a);
  };

  pushBytes(ESC_INIT);
  pushBytes(ALIGN_CENTER);
  pushBytes(BOLD_ON);
  if (doc.branchName) {
    previewLines.push(doc.branchName);
    pushAsciiLine(doc.branchName);
  }
  pushBytes(SIZE_DOUBLE);
  previewLines.push(getUtf8HeadingLabel(doc));
  pushAsciiLine(getHeadingLabel(doc));
  pushBytes(SIZE_NORMAL);
  pushBytes(BOLD_OFF);

  pushBytes(ALIGN_LEFT);
  previewLines.push(divider);
  pushAsciiLine(divider);

  const metaLines: string[] = [
    `Đơn: #${shortOrder}${doc.printSeq ? ` (Lần #${doc.printSeq})` : ""}`,
    `Bàn/Khu: ${doc.tableName || "Tại quầy"}`,
  ];
  if (doc.cashierName) metaLines.push(`NV: ${doc.cashierName}`);
  if (doc.customerName) metaLines.push(`Khách: ${doc.customerName}`);
  if (doc.createdAt) {
    const dt = new Date(doc.createdAt);
    if (Number.isFinite(dt.getTime())) {
      metaLines.push(
        `Giờ: ${dt.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false })} ${dt.toLocaleDateString("vi-VN")}`,
      );
    }
  }
  if (doc.mode === "TABLE_TRANSFER" && (doc.fromTableName || doc.toTableName)) {
    metaLines.push(`Chuyển: ${doc.fromTableName ?? "?"} -> ${doc.toTableName ?? "?"}`);
  }
  if (doc.mode === "KITCHEN_VOID" && doc.voidReasonLabel) {
    metaLines.push(`Lý do hủy: ${doc.voidReasonLabel}`);
  }

  for (const ml of metaLines) {
    for (const wrapped of wrapText(ml, lineWidth)) {
      previewLines.push(wrapped);
      pushAsciiLine(wrapped);
    }
  }

  previewLines.push(divider);
  pushAsciiLine(divider);

  for (const item of doc.items) {
    const qtyStr = formatQtyPlain(item.quantity);
    const total =
      item.lineTotal !== undefined
        ? item.lineTotal
        : Math.round(item.quantity * Math.max(0, item.price));

    if (doc.mode === "BILL") {
      const label = `${qtyStr}x ${item.name}`;
      const right = formatMoneyPlain(total);
      const wrapped = wrapText(label, Math.max(12, lineWidth - right.length - 1));
      if (wrapped.length === 0) {
        const line = formatLeftRight(label, right, lineWidth);
        previewLines.push(line);
        pushAsciiLine(line);
      } else {
        const first = formatLeftRight(wrapped[0]!, right, lineWidth);
        previewLines.push(first);
        pushAsciiLine(first);
        for (let i = 1; i < wrapped.length; i += 1) {
          previewLines.push(wrapped[i]!);
          pushAsciiLine(wrapped[i]!);
        }
      }
    } else {
      const tags = [
        item.course && item.course > 1 ? `[M${item.course}]` : "",
        item.holdState === "HELD" ? "[GIỮ]" : "",
        item.seatLabel ? `[${item.seatLabel}]` : "",
      ]
        .filter(Boolean)
        .join(" ");
      const label = `${qtyStr} x ${item.name}${tags ? ` ${tags}` : ""}`;
      for (const wrapped of wrapText(label, lineWidth)) {
        previewLines.push(wrapped);
        pushAsciiLine(wrapped);
      }
    }

    if (item.note) {
      for (const noteLine of wrapText(`  * ${item.note}`, lineWidth)) {
        previewLines.push(noteLine);
        pushAsciiLine(noteLine);
      }
    }
  }

  if (doc.mode === "BILL") {
    previewLines.push(divider);
    pushAsciiLine(divider);

    const summaryPairs: Array<[string, number]> = [];
    if (doc.subtotal !== undefined) summaryPairs.push(["Tạm tính:", doc.subtotal]);
    if (doc.discount && doc.discount > 0) summaryPairs.push(["Giảm giá:", -doc.discount]);
    if (doc.serviceCharge && doc.serviceCharge > 0) {
      summaryPairs.push(["Phí phục vụ:", doc.serviceCharge]);
    }
    if (doc.surcharge && doc.surcharge > 0) summaryPairs.push(["Phụ thu:", doc.surcharge]);
    if (doc.tax && doc.tax > 0) {
      summaryPairs.push([doc.taxInclusive ? "VAT (đã gồm):" : "VAT:", doc.tax]);
    }
    for (const [k, v] of summaryPairs) {
      const line = formatLeftRight(
        k,
        v < 0 ? `-${formatMoneyPlain(Math.abs(v))}` : formatMoneyPlain(v),
        lineWidth,
      );
      previewLines.push(line);
      pushAsciiLine(line);
    }

    pushBytes(BOLD_ON);
    const totalLine = formatLeftRight(
      "TỔNG CỘNG:",
      formatMoneyPlain(doc.totalAmount ?? 0),
      lineWidth,
    );
    previewLines.push(totalLine);
    pushAsciiLine(totalLine);
    pushBytes(BOLD_OFF);

    if (doc.paidAmount !== undefined && doc.paidAmount > 0) {
      const paidLine = formatLeftRight("Khách đưa:", formatMoneyPlain(doc.paidAmount), lineWidth);
      previewLines.push(paidLine);
      pushAsciiLine(paidLine);
      if (doc.changeAmount && doc.changeAmount > 0) {
        const chgLine = formatLeftRight("Tiền thừa:", formatMoneyPlain(doc.changeAmount), lineWidth);
        previewLines.push(chgLine);
        pushAsciiLine(chgLine);
      }
    }
  }

  previewLines.push(divider);
  pushAsciiLine(divider);
  pushBytes(ALIGN_CENTER);
  const footer =
    doc.mode === "BILL" ? "Cảm ơn quý khách!" : `Trạm: ${doc.station ?? "HOT"}`;
  previewLines.push(footer);
  pushAsciiLine(footer);
  pushBytes(FEED_AND_CUT);

  const singleCopyBytes = new Uint8Array(byteChunks);
  let bytes: Uint8Array;
  if (copies === 1) {
    bytes = singleCopyBytes;
  } else {
    bytes = new Uint8Array(singleCopyBytes.length * copies);
    for (let c = 0; c < copies; c += 1) {
      bytes.set(singleCopyBytes, c * singleCopyBytes.length);
    }
  }

  return {
    bytes,
    base64: toBase64(bytes),
    previewText: previewLines.join("\n"),
    lineWidth,
    byteLength: bytes.length,
  };
}

export function splitKitchenTicketByStation(
  doc: PrintDocumentInput,
): Array<{ station: "HOT" | "COLD" | "BAR"; doc: PrintDocumentInput }> {
  const stations: Array<"HOT" | "COLD" | "BAR"> = ["HOT", "COLD", "BAR"];
  const grouped = new Map<"HOT" | "COLD" | "BAR", PrintTicketLine[]>();
  for (const st of stations) grouped.set(st, []);

  for (const item of doc.items) {
    const upper = (item.station ?? "").trim().toUpperCase();
    const key: "HOT" | "COLD" | "BAR" =
      upper === "COLD" ? "COLD" : upper === "BAR" ? "BAR" : "HOT";
    grouped.get(key)!.push(item);
  }

  return stations
    .map((station) => ({
      station,
      items: grouped.get(station)!,
    }))
    .filter((g) => g.items.length > 0)
    .map((g) => ({
      station: g.station,
      doc: {
        ...doc,
        station: g.station,
        items: g.items,
      },
    }));
}

export function isSandboxBridgeUrl(bridgeUrl: string | null | undefined): boolean {
  const trimmed = (bridgeUrl ?? "").trim();
  if (!trimmed) return true;
  if (trimmed.toUpperCase() === "SANDBOX") return true;
  return trimmed.toLowerCase().startsWith("sandbox://");
}

export function validateBridgeUrl(
  rawUrl: string,
): { ok: true; url: string; isSandbox: boolean } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed || isSandboxBridgeUrl(trimmed)) {
    return {
      ok: true,
      url: trimmed || "sandbox://thermal-relay",
      isSandbox: true,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Địa chỉ Print Bridge URL không hợp lệ" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      error: "Print Bridge chỉ hỗ trợ giao thức http://, https:// hoặc sandbox://",
    };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: "Print Bridge URL không được chứa thông tin xác thực nhúng" };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "0.0.0.0" ||
    host === "169.254.169.254" ||
    host.startsWith("169.254.") ||
    host === "metadata.google.internal" ||
    host === "metadata"
  ) {
    return { ok: false, error: "Địa chỉ máy chủ Print Bridge bị từ chối vì lý do an toàn (SSRF)" };
  }

  return { ok: true, url: parsed.toString(), isSandbox: false };
}

function createJobId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${rand}`;
}

export class BrowserPrintAdapter implements PrintAdapter {
  readonly mode: PrintMode = "BROWSER";

  async dispatch(
    doc: PrintDocumentInput,
    config: PrinterTargetConfig,
  ): Promise<PrintDispatchResult> {
    const built = buildEscPosTicket(doc, {
      paperWidth: config.paperWidth ?? 80,
      copies: config.copies ?? 1,
    });
    return {
      ok: true,
      simulated: false,
      mode: "BROWSER",
      driver: "BROWSER_POPUP",
      station: config.station,
      printerName: config.name,
      target: "browser-window-print",
      jobId: createJobId("BRW"),
      byteLength: built.byteLength,
      rawBase64: built.base64,
      previewText: built.previewText,
      dispatchedAt: new Date().toISOString(),
    };
  }
}

export class EscPosBridgeAdapter implements PrintAdapter {
  readonly mode: PrintMode = "ESCPOS_BRIDGE";

  async dispatch(
    doc: PrintDocumentInput,
    config: PrinterTargetConfig,
    opts?: { sandbox?: boolean },
  ): Promise<PrintDispatchResult> {
    const built = buildEscPosTicket(doc, {
      paperWidth: config.paperWidth ?? 80,
      copies: config.copies ?? 1,
    });
    const dispatchedAt = new Date().toISOString();
    const forceSandbox =
      opts?.sandbox === true ||
      process.env["PRINT_BRIDGE_SANDBOX"] === "true" ||
      isSandboxBridgeUrl(config.bridgeUrl);

    if (forceSandbox) {
      const target =
        config.bridgeUrl?.trim() ||
        (config.ipAddress ? `sandbox://${config.ipAddress}:${config.port ?? 9100}` : "sandbox://thermal-relay");
      return {
        ok: true,
        simulated: true,
        mode: "ESCPOS_BRIDGE",
        driver: "SANDBOX_SIMULATION",
        station: config.station,
        printerName: config.name,
        target,
        jobId: createJobId("SBX"),
        byteLength: built.byteLength,
        rawBase64: built.base64,
        previewText: built.previewText,
        dispatchedAt,
      };
    }

    const urlCheck = validateBridgeUrl(config.bridgeUrl ?? "");
    if (!urlCheck.ok) {
      return {
        ok: false,
        simulated: false,
        mode: "ESCPOS_BRIDGE",
        driver: "HTTP_BRIDGE",
        station: config.station,
        printerName: config.name,
        target: config.bridgeUrl ?? "",
        jobId: createJobId("ERR"),
        byteLength: built.byteLength,
        rawBase64: built.base64,
        previewText: built.previewText,
        dispatchedAt,
        error: urlCheck.error,
        code: "INVALID_BRIDGE_URL",
      };
    }

    const jobId = createJobId("LAN");
    try {
      const res = await fetch(urlCheck.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId,
          orderId: doc.orderId,
          station: config.station,
          printerName: config.name,
          ipAddress: config.ipAddress ?? null,
          port: config.port ?? 9100,
          paperWidth: config.paperWidth ?? 80,
          copies: config.copies ?? 1,
          rawBase64: built.base64,
          previewText: built.previewText,
        }),
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) {
        return {
          ok: false,
          simulated: false,
          mode: "ESCPOS_BRIDGE",
          driver: "HTTP_BRIDGE",
          station: config.station,
          printerName: config.name,
          target: urlCheck.url,
          jobId,
          byteLength: built.byteLength,
          rawBase64: built.base64,
          previewText: built.previewText,
          dispatchedAt,
          error: `Print Bridge trả về HTTP ${res.status}`,
          code: "HTTP_ERROR",
        };
      }
      return {
        ok: true,
        simulated: false,
        mode: "ESCPOS_BRIDGE",
        driver: "HTTP_BRIDGE",
        station: config.station,
        printerName: config.name,
        target: urlCheck.url,
        jobId,
        byteLength: built.byteLength,
        rawBase64: built.base64,
        previewText: built.previewText,
        dispatchedAt,
      };
    } catch (error) {
      return {
        ok: false,
        simulated: false,
        mode: "ESCPOS_BRIDGE",
        driver: "HTTP_BRIDGE",
        station: config.station,
        printerName: config.name,
        target: urlCheck.url,
        jobId,
        byteLength: built.byteLength,
        rawBase64: built.base64,
        previewText: built.previewText,
        dispatchedAt,
        error:
          error instanceof Error
            ? `Không kết nối được Print Bridge: ${error.message}`
            : "Không kết nối được Print Bridge",
        code: "BRIDGE_UNREACHABLE",
      };
    }
  }
}

export function getPrintAdapter(mode: PrintMode): PrintAdapter {
  return mode === "ESCPOS_BRIDGE" ? new EscPosBridgeAdapter() : new BrowserPrintAdapter();
}
