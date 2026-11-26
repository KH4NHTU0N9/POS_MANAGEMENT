"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  Pencil,
  Printer,
  QrCode,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useAdminBranch } from "@/components/AdminBranchContext";
import { AppShell } from "@/components/AppShell";
import { toNumber } from "@/lib/format";

type TableStatus = "AVAILABLE" | "OCCUPIED";

type TableRecord = {
  id: string;
  name: string;
  qrToken: string;
  qrVersion: number;
  status: TableStatus;
  group: string;
  capacity: number;
  note: string | null;
  branchId?: string;
};

const DEFAULT_GROUPS = ["Tầng 1", "Tầng 2", "VIP"] as const;
const QR_TOKEN_REGEX = /^[a-zA-Z0-9_-]+$/;
const PAGE_SIZE = 100;

function formatTableStatusLabel(status: TableStatus): string {
  return status === "OCCUPIED" ? "Đang phục vụ" : "Bàn trống";
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// --- Pure-TS ISO/IEC 18004 QR Code (Byte Mode, Error Correction Level L, Versions 1..6) ---
// Generates 100% deterministic offline SVG matrices with zero external image domains (strict CSP safe).
const QR_VERSIONS_L: ReadonlyArray<{
  version: number;
  size: number;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: number;
  align: readonly number[];
}> = [
  { version: 1, size: 21, dataCodewords: 19, ecPerBlock: 7, blocks: 1, align: [] },
  { version: 2, size: 25, dataCodewords: 34, ecPerBlock: 10, blocks: 1, align: [6, 18] },
  { version: 3, size: 29, dataCodewords: 55, ecPerBlock: 15, blocks: 1, align: [6, 22] },
  { version: 4, size: 33, dataCodewords: 80, ecPerBlock: 20, blocks: 1, align: [6, 26] },
  { version: 5, size: 37, dataCodewords: 108, ecPerBlock: 26, blocks: 1, align: [6, 30] },
  { version: 6, size: 41, dataCodewords: 136, ecPerBlock: 18, blocks: 2, align: [6, 34] },
];

function gfMul(a: number, b: number): number {
  let x = a;
  let y = b;
  let res = 0;
  while (y > 0) {
    if (y & 1) res ^= x;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
    y >>= 1;
  }
  return res;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  let gen = new Uint8Array([1]);
  let alphaPow = 1;
  for (let i = 0; i < ecCount; i += 1) {
    const next = new Uint8Array(gen.length + 1);
    for (let j = 0; j < gen.length; j += 1) {
      next[j] ^= gen[j]!;
      next[j + 1] ^= gfMul(gen[j]!, alphaPow);
    }
    gen = next;
    alphaPow = gfMul(alphaPow, 2);
  }

  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i]! ^ rem[0]!;
    for (let j = 0; j < ecCount - 1; j += 1) {
      rem[j] = rem[j + 1]!;
    }
    rem[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j += 1) {
      rem[j] ^= gfMul(gen[j + 1]!, factor);
    }
  }
  return rem;
}

function computeFormatBitsLevelL(mask: number): number {
  // EC Level L indicator = 01 (binary) -> 5-bit payload = (0b01 << 3) | mask
  const data = (0b01 << 3) | (mask & 0x7);
  let rem = data << 10;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem >> bit) & 1) {
      rem ^= 0x537 << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function qrMaskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function generateQrMatrix(text: string): boolean[][] | null {
  const bytes = new TextEncoder().encode(text);
  // Byte mode overhead: 4-bit mode + 8-bit length + up to 4-bit terminator = 2 codewords
  const spec = QR_VERSIONS_L.find((v) => bytes.length <= v.dataCodewords - 2);
  if (!spec) return null;

  const { size, dataCodewords, ecPerBlock, blocks, align } = spec;

  // Build bitstream: mode (0100), byte count (8 bits), raw bytes, terminator, pad bytes
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >> i) & 1);
    }
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = dataCodewords * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = new Uint8Array(dataCodewords);
  for (let i = 0; i < bits.length / 8; i += 1) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) {
      val = (val << 1) | bits[i * 8 + b]!;
    }
    dataBytes[i] = val;
  }
  const padPattern = [0xec, 0x11];
  let padIdx = 0;
  for (let i = bits.length / 8; i < dataCodewords; i += 1) {
    dataBytes[i] = padPattern[padIdx % 2]!;
    padIdx += 1;
  }

  // Split into RS blocks & interleave
  const blockLen = dataCodewords / blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < blocks; b += 1) {
    const slice = dataBytes.subarray(b * blockLen, (b + 1) * blockLen);
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEc(slice, ecPerBlock));
  }

  const finalCodewords: number[] = [];
  for (let i = 0; i < blockLen; i += 1) {
    for (let b = 0; b < blocks; b += 1) {
      finalCodewords.push(dataBlocks[b]![i]!);
    }
  }
  for (let i = 0; i < ecPerBlock; i += 1) {
    for (let b = 0; b < blocks; b += 1) {
      finalCodewords.push(ecBlocks[b]![i]!);
    }
  }

  // Construct base matrix + function mask
  const base: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const isFunc: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    base[r]![c] = dark;
    isFunc[r]![c] = true;
  };

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const isInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (isBorder || isInner));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  for (const rCenter of align) {
    for (const cCenter of align) {
      const overlapsTopLeft = rCenter < 9 && cCenter < 9;
      const overlapsTopRight = rCenter < 9 && cCenter > size - 9;
      const overlapsBottomLeft = rCenter > size - 9 && cCenter < 9;
      if (overlapsTopLeft || overlapsTopRight || overlapsBottomLeft) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(rCenter + dr, cCenter + dc, dist === 2 || dist === 0);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i <= size - 9; i += 1) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Reserve format info & dark module
  for (let i = 0; i <= 8; i += 1) {
    if (!isFunc[8]![i]) setFunc(8, i, false);
    if (!isFunc[i]![8]) setFunc(i, 8, false);
  }
  for (let i = size - 8; i < size; i += 1) {
    setFunc(8, i, false);
  }
  for (let i = size - 7; i < size; i += 1) {
    setFunc(i, 8, false);
  }
  setFunc(size - 8, 8, true);

  // Place data bits in zig-zag order
  let bitIdx = 0;
  const totalDataBits = finalCodewords.length * 8;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset += 1) {
        const c = col - offset;
        if (isFunc[r]![c]) continue;
        let dark = false;
        if (bitIdx < totalDataBits) {
          const cw = finalCodewords[bitIdx >> 3]!;
          dark = ((cw >> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx += 1;
        }
        base[r]![c] = dark;
      }
    }
    upward = !upward;
  }

  // Pick optimal mask (0..7) minimizing visual run-length & balance penalty
  let bestMatrix: boolean[][] | null = null;
  let bestPenalty = Number.POSITIVE_INFINITY;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = base.map((row, r) =>
      row.map((val, c) => (isFunc[r]![c] ? val : qrMaskCondition(mask, r, c) ? !val : val)),
    );

    // Stamp 15-bit format info around top-left and split edges
    const fmt = computeFormatBitsLevelL(mask);
    const fmtBit = (i: number) => ((fmt >> i) & 1) === 1;
    // Bit 14 -> (8,0) .. bit 0 -> (0,8)
    const tlCoords: Array<[number, number]> = [
      [8, 0],
      [8, 1],
      [8, 2],
      [8, 3],
      [8, 4],
      [8, 5],
      [8, 7],
      [8, 8],
      [7, 8],
      [5, 8],
      [4, 8],
      [3, 8],
      [2, 8],
      [1, 8],
      [0, 8],
    ];
    for (let i = 0; i < 15; i += 1) {
      const [r, c] = tlCoords[i]!;
      candidate[r]![c] = fmtBit(14 - i);
    }
    for (let i = 0; i < 7; i += 1) {
      candidate[size - 1 - i]![8] = fmtBit(14 - i);
    }
    for (let i = 0; i < 8; i += 1) {
      candidate[8]![size - 8 + i] = fmtBit(7 - i);
    }

    // Score penalty (adjacent runs + 2x2 blocks + dark ratio balance)
    let penalty = 0;
    let darkCount = 0;
    for (let r = 0; r < size; r += 1) {
      let runLen = 1;
      for (let c = 0; c < size; c += 1) {
        if (candidate[r]![c]) darkCount += 1;
        if (c > 0 && candidate[r]![c] === candidate[r]![c - 1]) {
          runLen += 1;
          if (runLen === 5) penalty += 3;
          else if (runLen > 5) penalty += 1;
        } else {
          runLen = 1;
        }
        if (
          r < size - 1 &&
          c < size - 1 &&
          candidate[r]![c] === candidate[r]![c + 1] &&
          candidate[r]![c] === candidate[r + 1]![c] &&
          candidate[r]![c] === candidate[r + 1]![c + 1]
        ) {
          penalty += 3;
        }
      }
    }
    for (let c = 0; c < size; c += 1) {
      let runLen = 1;
      for (let r = 1; r < size; r += 1) {
        if (candidate[r]![c] === candidate[r - 1]![c]) {
          runLen += 1;
          if (runLen === 5) penalty += 3;
          else if (runLen > 5) penalty += 1;
        } else {
          runLen = 1;
        }
      }
    }
    const darkPct = (darkCount * 100) / (size * size);
    penalty += Math.floor(Math.abs(darkPct - 50) / 5) * 10;

    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMatrix = candidate;
    }
  }

  return bestMatrix;
}

function buildQrSvgPath(matrix: boolean[][]): string {
  const quiet = 4;
  const parts: string[] = [];
  for (let r = 0; r < matrix.length; r += 1) {
    const row = matrix[r]!;
    for (let c = 0; c < row.length; c += 1) {
      if (row[c]) {
        parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }
  return parts.join("");
}

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền quản lý phòng/bàn.";
  if (res.status === 409) return "Mã QR token đã tồn tại hoặc bàn đang có đơn hàng hoạt động.";
  return `${fallback} (HTTP ${res.status})`;
}

export default function AdminTablesPage() {
  const { branches, effectiveBranchId, withBranchParam } = useAdminBranch();

  const [tables, setTables] = useState<TableRecord[]>([]);
  const [pageState, setPageState] = useState<{ scope: string; page: number }>({
    scope: "",
    page: 1,
  });
  const [total, setTotal] = useState(0);

  const pageScope = effectiveBranchId ?? "";
  const page = pageState.scope === pageScope ? pageState.page : 1;
  const setPage = useCallback(
    (updater: number | ((prev: number) => number)) => {
      setPageState((prev) => {
        const current = prev.scope === pageScope ? prev.page : 1;
        const next = typeof updater === "function" ? updater(current) : updater;
        return { scope: pageScope, page: next };
      });
    },
    [pageScope],
  );
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("Sẵn sàng điều phối phòng/bàn");

  const [search, setSearch] = useState("");
  const [groupFilter, setGroupFilter] = useState("Tất cả");
  const [statusFilter, setStatusFilter] = useState<"Tất cả" | TableStatus>("Tất cả");

  const [draft, setDraft] = useState({
    name: "",
    qrToken: "",
    group: "Tầng 1",
    capacity: "4",
    note: "",
  });
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [editing, setEditing] = useState<TableRecord | null>(null);
  const [editCapacity, setEditCapacity] = useState("4");
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [deletingTable, setDeletingTable] = useState<TableRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [standeeTable, setStandeeTable] = useState<TableRecord | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const standeeSvgRef = useRef<SVGSVGElement | null>(null);

  const origin = useSyncExternalStore(
    () => () => {},
    () => window.location.origin,
    () => "",
  );

  const activeBranchName = useMemo(() => {
    const found = branches.find((b) => b.id === effectiveBranchId);
    return found?.name ?? "KRINNT POS";
  }, [branches, effectiveBranchId]);

  const fetchTables = useCallback(
    async (targetPage: number, signal?: AbortSignal) => {
      const params = new URLSearchParams({
        page: String(targetPage),
        pageSize: String(PAGE_SIZE),
      });
      const url = withBranchParam(`/api/admin/tables?${params.toString()}`);
      const res = await fetch(url, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải danh sách phòng/bàn"));
      }
      const data = (await res.json()) as { tables?: Partial<TableRecord>[]; total?: number };
      const list = (Array.isArray(data.tables) ? data.tables : []).map((item) => ({
        id: String(item.id ?? ""),
        name: String(item.name ?? ""),
        qrToken: String(item.qrToken ?? ""),
        qrVersion: Math.max(1, Math.round(toNumber(item.qrVersion, 1))),
        status: (item.status === "OCCUPIED" ? "OCCUPIED" : "AVAILABLE") as TableStatus,
        group: item.group && item.group.trim() ? item.group : "Tầng 1",
        capacity: Math.max(1, Math.round(toNumber(item.capacity, 4))),
        note: item.note ?? "",
        branchId: item.branchId,
      }));
      return {
        tables: list,
        total: typeof data.total === "number" ? data.total : list.length,
      };
    },
    [withBranchParam],
  );

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;

    async function init() {
      try {
        const result = await fetchTables(page, controller.signal);
        if (!alive) return;
        setTables(result.tables);
        setTotal(result.total);
        setError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Không thể tải danh sách phòng/bàn.");
      } finally {
        if (alive) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }

    void init();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [effectiveBranchId, fetchTables, page]);

  useEffect(() => {
    if (!editing && !deletingTable && !standeeTable) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (deletingTable && !deleting) {
        setDeletingTable(null);
        setDeleteError(null);
      } else if (editing && !savingEdit) {
        setEditing(null);
        setEditError(null);
      } else if (standeeTable) {
        setStandeeTable(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, deletingTable, standeeTable, deleting, savingEdit]);

  const groupOptions = useMemo(() => {
    const set = new Set<string>(DEFAULT_GROUPS);
    for (const t of tables) {
      if (t.group) set.add(t.group);
    }
    return [...set];
  }, [tables]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tables.filter((table) => {
      const byText =
        !q || `${table.name} ${table.qrToken} ${table.note ?? ""}`.toLowerCase().includes(q);
      const byGroup = groupFilter === "Tất cả" || table.group === groupFilter;
      const byStatus = statusFilter === "Tất cả" || table.status === statusFilter;
      return byText && byGroup && byStatus;
    });
  }, [groupFilter, search, statusFilter, tables]);

  const summary = useMemo(
    () => ({
      all: filtered.length,
      available: filtered.filter((item) => item.status === "AVAILABLE").length,
      occupied: filtered.filter((item) => item.status === "OCCUPIED").length,
    }),
    [filtered],
  );

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const standeeOrderPath = standeeTable ? `/order/${encodeURIComponent(standeeTable.qrToken)}` : "";
  const standeeFullUrl = standeeTable
    ? origin
      ? `${origin}${standeeOrderPath}`
      : standeeOrderPath
    : "";

  const standeeQr = useMemo(() => {
    if (!standeeTable) return null;
    const targetText = standeeFullUrl || standeeOrderPath;
    const matrix = generateQrMatrix(targetText) ?? generateQrMatrix(standeeOrderPath);
    if (!matrix) return null;
    return {
      size: matrix.length + 8,
      path: buildQrSvgPath(matrix),
    };
  }, [standeeTable, standeeFullUrl, standeeOrderPath]);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const result = await fetchTables(page);
      setTables(result.tables);
      setTotal(result.total);
      setError(null);
      setNotice("Đã đồng bộ danh sách phòng/bàn mới nhất");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tải lại phòng/bàn.");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;

    const name = draft.name.trim();
    const qrToken = draft.qrToken.trim();
    const capacity = Math.round(Number(draft.capacity));
    if (!name) {
      setCreateError("Vui lòng nhập tên bàn.");
      return;
    }
    if (qrToken.length > 0 && qrToken.length < 2) {
      setCreateError("QR token phải có ít nhất 2 ký tự (hoặc để trống để tự sinh mã 128-bit).");
      return;
    }
    if (qrToken.length > 0 && !QR_TOKEN_REGEX.test(qrToken)) {
      setCreateError("QR token chỉ được chứa chữ cái, chữ số, dấu '-' và '_'.");
      return;
    }
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100) {
      setCreateError("Sức chứa phải là số nguyên từ 1 đến 100.");
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      const url = withBranchParam("/api/admin/tables");
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          ...(qrToken ? { qrToken } : {}),
          group: draft.group,
          capacity,
          note: draft.note.trim() || undefined,
        }),
      });
      if (!res.ok) {
        setCreateError(await extractError(res, "Không thể tạo bàn mới"));
        return;
      }

      const result = await fetchTables(page);
      setTables(result.tables);
      setTotal(result.total);
      setDraft({ name: "", qrToken: "", group: "Tầng 1", capacity: "4", note: "" });
      setNotice(`Đã tạo bàn "${name}" với mã QR bảo mật 128-bit`);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setCreating(false);
    }
  }

  async function handleUpdate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || savingEdit) return;

    const name = editing.name.trim();
    const qrToken = editing.qrToken.trim();
    const capacity = Math.round(Number(editCapacity));
    if (!name) {
      setEditError("Tên bàn không được để trống.");
      return;
    }
    if (qrToken.length < 2) {
      setEditError("QR token phải có ít nhất 2 ký tự.");
      return;
    }
    if (!QR_TOKEN_REGEX.test(qrToken)) {
      setEditError("QR token chỉ được chứa chữ cái, chữ số, dấu '-' và '_'.");
      return;
    }
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100) {
      setEditError("Sức chứa phải là số nguyên từ 1 đến 100.");
      return;
    }

    setSavingEdit(true);
    setEditError(null);
    try {
      const url = withBranchParam("/api/admin/tables");
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editing.id,
          name,
          qrToken,
          group: editing.group,
          capacity,
          note: (editing.note ?? "").trim() || null,
          status: editing.status,
        }),
      });
      if (!res.ok) {
        setEditError(await extractError(res, "Không thể cập nhật bàn"));
        return;
      }

      const result = await fetchTables(page);
      setTables(result.tables);
      setTotal(result.total);
      setEditing(null);
      setNotice(`Đã cập nhật ${name}`);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSavingEdit(false);
    }
  }

  async function toggleStatus(table: TableRecord) {
    if (togglingId) return;
    const nextStatus: TableStatus = table.status === "AVAILABLE" ? "OCCUPIED" : "AVAILABLE";
    setTogglingId(table.id);
    setError(null);
    try {
      const url = withBranchParam("/api/admin/tables");
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: table.id, status: nextStatus }),
      });
      if (!res.ok) {
        setError(await extractError(res, "Không thể đổi trạng thái bàn"));
        return;
      }
      const result = await fetchTables(page);
      setTables(result.tables);
      setTotal(result.total);
      setNotice(`Đã chuyển ${table.name} sang trạng thái ${formatTableStatusLabel(nextStatus)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi kết nối khi cập nhật trạng thái.");
    } finally {
      setTogglingId(null);
    }
  }

  async function handleRotateQr(table: TableRecord) {
    if (rotatingId) return;
    setRotatingId(table.id);
    setError(null);
    try {
      const url = withBranchParam("/api/admin/tables");
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: table.id, rotateQr: true }),
      });
      if (!res.ok) {
        setError(await extractError(res, "Không thể đổi mã QR bàn"));
        return;
      }
      const body = (await res.json()) as { table?: Partial<TableRecord> };
      const result = await fetchTables(page);
      setTables(result.tables);
      setTotal(result.total);
      if (standeeTable && standeeTable.id === table.id && body.table?.qrToken) {
        setStandeeTable({
          ...table,
          qrToken: String(body.table.qrToken),
          qrVersion: Math.max(1, Math.round(toNumber(body.table.qrVersion, table.qrVersion + 1))),
        });
      }
      setNotice(`Đã cấp mới mã QR 128-bit cho ${table.name} (phiên bản v${body.table?.qrVersion ?? table.qrVersion + 1})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi kết nối khi đổi mã QR.");
    } finally {
      setRotatingId(null);
    }
  }

  async function confirmDelete() {
    if (!deletingTable || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const url = withBranchParam("/api/admin/tables");
      const res = await fetch(url, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: deletingTable.id }),
      });
      if (!res.ok) {
        setDeleteError(await extractError(res, "Không thể xóa bàn"));
        return;
      }
      const result = await fetchTables(page);
      setTables(result.tables);
      setTotal(result.total);
      setNotice(`Đã xóa "${deletingTable.name}" khỏi danh sách điều phối`);
      setDeletingTable(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Lỗi kết nối khi xóa bàn.");
    } finally {
      setDeleting(false);
    }
  }

  async function copyStandeeLink() {
    if (!standeeFullUrl) return;
    try {
      await navigator.clipboard.writeText(standeeFullUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      setError("Không thể sao chép liên kết vào bộ nhớ tạm.");
    }
  }

  function printStandeeCard() {
    if (!standeeTable) return;
    const svgHtml = standeeSvgRef.current ? standeeSvgRef.current.outerHTML : "";
    const w = window.open("", "_blank", "width=460,height=680");
    if (!w) {
      setError("Trình duyệt đang chặn cửa sổ in (popup). Vui lòng cho phép popup rồi thử lại.");
      return;
    }

    const safeBranch = escapeHtml(activeBranchName);
    const safeName = escapeHtml(standeeTable.name);
    const safeGroup = escapeHtml(`${standeeTable.group} · ${standeeTable.capacity} khách`);
    const safeUrl = escapeHtml(standeeFullUrl || standeeOrderPath);

    w.document.open();
    w.document.write(`<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>Standee QR - ${safeName}</title>
  <style>
    @page { size: A6 portrait; margin: 8mm; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      display: flex;
      justify-content: center;
      align-items: center;
      min-height: 100vh;
      background: #fff;
      color: #0f172a;
      padding: 16px;
    }
    .standee {
      width: 92mm;
      border: 2px solid #0066cc;
      border-radius: 16px;
      padding: 18px 14px;
      text-align: center;
    }
    .brand { font-size: 12px; font-weight: 800; letter-spacing: 1px; text-transform: uppercase; color: #0066cc; }
    .title { font-size: 26px; font-weight: 900; margin-top: 6px; color: #0f172a; }
    .meta { font-size: 12px; font-weight: 600; color: #475569; margin-top: 2px; }
    .cta {
      display: inline-block;
      margin-top: 10px;
      background: #eff6ff;
      color: #0066cc;
      font-size: 12px;
      font-weight: 800;
      padding: 4px 12px;
      border-radius: 999px;
    }
    .qr-wrap {
      margin: 14px auto 10px;
      width: 210px;
      height: 210px;
      padding: 8px;
      border: 1px solid #cbd5e1;
      border-radius: 12px;
      background: #fff;
    }
    .qr-wrap svg { width: 100%; height: 100%; display: block; }
    .url { font-family: monospace; font-size: 10px; color: #475569; word-break: break-all; margin-top: 6px; }
    .footer { font-size: 11px; color: #64748b; margin-top: 10px; border-top: 1px dashed #cbd5e1; padding-top: 8px; }
  </style>
</head>
<body>
  <div class="standee">
    <div class="brand">${safeBranch}</div>
    <div class="title">${safeName}</div>
    <div class="meta">${safeGroup}</div>
    <div class="cta">QUÉT MÃ QR ĐỂ GỌI MÓN TẠI BÀN</div>
    <div class="qr-wrap">${svgHtml}</div>
    <div class="url">${safeUrl}</div>
    <div class="footer">Mở Camera điện thoại hoặc Zalo để quét mã · Phiên bản QR v${standeeTable.qrVersion}</div>
  </div>
</body>
</html>`);
    w.document.close();
    window.setTimeout(() => {
      if (!w.closed) {
        w.focus();
        w.print();
      }
    }, 200);
  }

  return (
    <AppShell
      title="Phòng/Bàn"
      subtitle="Điều phối bàn theo khu vực, trạng thái phục vụ, mã QR 128-bit đặt món tại bàn và in standee QR."
      right={
        <button
          type="button"
          onClick={() => void handleRefresh()}
          disabled={refreshing}
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
          title="Làm mới danh sách bàn"
          aria-label="Làm mới danh sách phòng/bàn"
        >
          <RefreshCw size={17} className={refreshing ? "animate-spin" : ""} />
        </button>
      }
    >
      <div className="space-y-4">
        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800"
          >
            <div className="flex items-center gap-2">
              <AlertCircle size={18} className="shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              className="rounded-md bg-rose-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-800"
            >
              Thử lại
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Tổng bàn</div>
            <div className="mt-2 text-2xl font-black text-slate-900">{summary.all}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Bàn trống</div>
            <div className="mt-2 text-2xl font-black text-emerald-700">{summary.available}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Đang phục vụ</div>
            <div className="mt-2 text-2xl font-black text-amber-700">{summary.occupied}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600">Thông báo</div>
            <div className="mt-2 text-sm font-bold text-[#0066cc]">{notice}</div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[340px_1fr]">
          <form
            onSubmit={(event) => void handleCreate(event)}
            noValidate
            className="h-fit rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
          >
            <h3 className="text-base font-black text-slate-900">Tạo phòng/bàn mới</h3>
            <p className="mt-1 text-xs font-medium text-slate-600">
              Để trống QR token để hệ thống tự sinh mã bảo mật 128-bit ngẫu nhiên.
            </p>
            <div className="mt-4 space-y-3">
              {createError && (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                >
                  <AlertCircle size={15} className="shrink-0" />
                  <span>{createError}</span>
                </div>
              )}

              <div>
                <label htmlFor="table-create-name" className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                  Tên bàn <span className="text-rose-600">*</span>
                </label>
                <input
                  id="table-create-name"
                  required
                  value={draft.name}
                  onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
                  placeholder="VD: Bàn 05"
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                />
              </div>

              <div>
                <label htmlFor="table-create-qr" className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                  QR token (tùy chọn)
                </label>
                <input
                  id="table-create-qr"
                  value={draft.qrToken}
                  onChange={(event) => setDraft((prev) => ({ ...prev, qrToken: event.target.value }))}
                  placeholder="Tự sinh mã 128-bit nếu để trống"
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="table-create-group" className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                    Khu vực
                  </label>
                  <select
                    id="table-create-group"
                    value={draft.group}
                    onChange={(event) => setDraft((prev) => ({ ...prev, group: event.target.value }))}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  >
                    {groupOptions.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="table-create-cap" className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                    Sức chứa
                  </label>
                  <input
                    id="table-create-cap"
                    type="number"
                    min={1}
                    max={100}
                    value={draft.capacity}
                    onChange={(event) => setDraft((prev) => ({ ...prev, capacity: event.target.value }))}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="table-create-note" className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                  Ghi chú
                </label>
                <input
                  id="table-create-note"
                  value={draft.note}
                  onChange={(event) => setDraft((prev) => ({ ...prev, note: event.target.value }))}
                  placeholder="Gần cửa sổ, có ổ cắm..."
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                />
              </div>

              <button
                type="submit"
                disabled={creating}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#0066cc] text-sm font-black text-white hover:bg-[#0052a3] disabled:opacity-50"
              >
                {creating && <Loader2 size={16} className="animate-spin" />}
