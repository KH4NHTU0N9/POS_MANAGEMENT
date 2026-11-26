"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  Clock3,
  RefreshCw,
  Table2,
  Users,
} from "lucide-react";
import { formatVnd } from "@/lib/format";
import {
  formatElapsedTimer,
  isActiveUnpaidOrder,
  isUnapprovedQrOrder,
  type DraftSale,
  type PosOrder,
  type PosTable,
} from "./types";

type TableFloorPanelProps = {
  tables: PosTable[];
  orders: PosOrder[];
  drafts: DraftSale[];
  activeDraft: DraftSale | undefined;
  loadingData: boolean;
  visible: boolean;
  onSelectTable: (tableId: string) => void;
  onRefresh: () => void;
  onOpenSplitMergeTransfer: () => void;
};

