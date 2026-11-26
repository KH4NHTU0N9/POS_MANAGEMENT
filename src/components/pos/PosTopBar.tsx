"use client";

import Link from "next/link";
import {
  BellRing,
  Bike,
  Building2,
  ChefHat,
  Clock3,
  CloudOff,
  FilePlus2,
  KeyRound,
  LogOut,
  ReceiptText,
  Table2,
  Truck,
  Wifi,
  X,
} from "lucide-react";
import type {
  DraftSale,
  PosAuthUser,
  PosBranch,
  PosShift,
  SaleMode,
} from "./types";

type PosTopBarProps = {
  authUser: PosAuthUser | null;
  branches: PosBranch[];
  activeBranchId: string;
  onSelectBranch: (branchId: string) => void;
  drafts: DraftSale[];
  activeDraftId: string;
  activeMode: SaleMode;
  onSelectMode: (mode: SaleMode) => void;
  onSelectDraft: (draftId: string) => void;
  onCloseDraft: (draftId: string) => void;
  onAddDraft: () => void;
  activeShift: PosShift | null;
  onOpenShiftDrawer: () => void;
  pendingQrCount: number;
  serviceRequestCount: number;
  onOpenQrDrawer: () => void;
  syncMode: "online" | "offline";
  offlineQueueCount: number;
  onOpenOfflineDrawer: () => void;
  onOpenStaffSwitch: () => void;
  onLogout: () => void;
  loggingOut?: boolean;
};

const SALE_MODES: Array<{
  value: SaleMode;
  label: string;
  shortLabel: string;
  icon: React.ReactNode;
}> = [
  { value: "DINE_IN", label: "Tại bàn", shortLabel: "Bàn", icon: <Table2 size={14} /> },
  { value: "TAKE_AWAY", label: "Bán nhanh · Mang đi", shortLabel: "Mang đi", icon: <Bike size={14} /> },
  { value: "DELIVERY", label: "Giao hàng", shortLabel: "Giao", icon: <Truck size={14} /> },
];

