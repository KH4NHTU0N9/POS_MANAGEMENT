"use client";

import { useMemo, useState } from "react";
import { ArrowRightLeft, Merge, Minus, Plus, SplitSquareHorizontal, X } from "lucide-react";
import { formatVnd } from "@/lib/format";
import {
  extractApiError,
  getOrderLocationLabel,
  isActiveUnpaidOrder,
  isUnapprovedQrOrder,
  type PosOrder,
  type PosTable,
} from "./types";

type SplitMergeTransferModalProps = {
  open: boolean;
  activeOrder: PosOrder | null;
  orders: PosOrder[];
  tables: PosTable[];
  onClose: () => void;
  onSuccess: (message: string, focusTableId?: string | null, focusOrderId?: string | null) => Promise<void>;
};

