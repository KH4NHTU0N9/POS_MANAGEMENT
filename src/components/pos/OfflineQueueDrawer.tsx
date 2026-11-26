"use client";

import { CloudOff, RefreshCw, Trash2, Wifi, X } from "lucide-react";
import { formatVnd } from "@/lib/format";
import type { OfflineQueuedOrder } from "./types";

type OfflineQueueDrawerProps = {
  open: boolean;
  syncMode: "online" | "offline";
  queue: OfflineQueuedOrder[];
  syncing: boolean;
  onClose: () => void;
  onToggleSyncMode: () => void;
  onRetrySingle: (queuedId: string) => void;
  onRetryAll: () => void;
  onDeleteItem: (queuedId: string) => void;
};

