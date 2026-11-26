"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  Ban,
  Calculator,
  CopyPlus,
  Flame,
  Home,
  Minus,
  MoreHorizontal,
  PauseCircle,
  Plus,
  Printer,
  Send,
  Tag,
  Trash2,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";
import {
  parseNonNegativeNumber,
  type CourseHoldState,
  type DraftLine,
  type DraftSale,
  type OrderPricingPreviewResult,
  type PosCustomer,
  type PosOrder,
  type PosOrderItem,
  type PosPromotion,
  type PosTable,
  type PosVoidReason,
  type ResolvedDraftLine,
} from "./types";

type OrderCartPanelProps = {
  activeDraft: DraftSale | undefined;
  activeTable: PosTable | null;
  activeOrder: PosOrder | null;
  tableOrders: PosOrder[];
  activeCustomer: PosCustomer;
  customerList: PosCustomer[];
  draftLines: ResolvedDraftLine[];
  pricingPreview: OrderPricingPreviewResult;
  activePromotions: PosPromotion[];
  voidReasons: PosVoidReason[];
  selectedLineKey: string | null;
  visible: boolean;
  submittingOrder: boolean;
  recalculatingPricing: boolean;
  firingItemId: string | null;
  voidingItemId: string | null;
  onSelectLineKey: (key: string | null) => void;
  onSelectOrderOnTable: (orderId: string) => void;
  onUpdateDraft: (next: Partial<DraftSale>) => void;
  onUpdateLine: (lineKey: string, next: Partial<DraftLine>) => void;
  onRemoveLine: (lineKey: string) => void;
  onRepeatLine: (line: ResolvedDraftLine) => void;
  onClearDraftCart: () => void;
  onApplyPricingToOrder: (overrides?: { promoCode?: string | null; clearPromo?: boolean }) => void;
  onSendToKitchen: () => void;
  onOpenCheckout: () => void;
  onOpenPreBill: () => void;
  onOpenKitchenDocket: () => void;
  onOpenSplitMergeTransfer: () => void;
  onCancelOrder: () => void;
  onFireItem: (item: PosOrderItem, holdState: "HELD" | "FIRED", fireCourse?: boolean) => void;
  onVoidItem: (item: PosOrderItem, voidReason: PosVoidReason, note: string) => Promise<boolean>;
};

function getItemStatusMeta(status: string): { label: string; className: string } {
  switch (status) {
    case "PENDING":
      return { label: "Chờ bếp", className: "bg-slate-100 text-slate-700" };
    case "PREPARING":
      return { label: "Đang làm", className: "bg-amber-100 text-amber-800" };
    case "READY":
      return { label: "Sẵn sàng", className: "bg-emerald-100 text-emerald-800" };
    case "SERVED":
      return { label: "Đã ra món", className: "bg-blue-100 text-blue-800" };
    case "CANCELLED":
      return { label: "Đã hủy", className: "bg-rose-100 text-rose-700" };
    default:
      return { label: status, className: "bg-slate-100 text-slate-700" };
  }
}

