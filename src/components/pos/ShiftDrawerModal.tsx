"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowDownCircle,
  ArrowUpCircle,
  Banknote,
  CheckCircle2,
  Clock3,
  KeyRound,
  Lock,
  RefreshCw,
  Vault,
  X,
} from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";
import {
  extractApiCode,
  extractApiError,
  parseNonNegativeNumber,
  type CashDrawerEventType,
  type OverridePromptRequest,
  type PosShift,
  type PosShiftTenderSummary,
} from "./types";

type ShiftDrawerModalProps = {
  open: boolean;
  branchId: string;
  onClose: () => void;
  onShiftChanged: (activeShift: PosShift | null) => void;
  onRequestOverride: (req: OverridePromptRequest) => void;
};

type ClosedZReport = {
  shift: PosShift;
  expectedCash: number;
  countedCash: number;
  cashVariance: number;
  tenderSummary: PosShiftTenderSummary;
};

const DRAWER_EVENT_LABELS: Record<CashDrawerEventType, string> = {
  OPEN_SALE: "Mở két bán hàng",
  NO_SALE: "Mở két không bán hàng",
  PAY_IN: "Nộp quỹ (Pay-In)",
  PAY_OUT: "Chi quỹ (Pay-Out)",
  CASH_DROP: "Rút két an toàn (Cash Drop)",
};

