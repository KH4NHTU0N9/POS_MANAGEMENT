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

