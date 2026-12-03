"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Banknote,
  ChefHat,
  CheckCircle2,
  ExternalLink,
  History,
  Image as ImageIcon,
  Loader2,
  Lock,
  Package,
  Pencil,
  Plus,
  Printer,
  Scale,
  Store,
  Trash2,
  Users,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { formatVnd, getVnDateKey } from "@/lib/format";

export type StudioSettingRow = {
  id: string;
  key: string;
  group: string;
  name: string;
  value: string;
  enabled: boolean;
  adminOnly?: boolean;
};

type GroupId = "store" | "product" | "table_pos" | "transaction" | "partner" | "history";

type SurchargeRule = {
  id: string;
  name: string;
  ratePct: number;
  fixedAmount: number;
  autoApplyDineIn: boolean;
  enabled: boolean;
};

type CashCategoryItem = {
  id: string;
  type: "INCOME" | "EXPENSE";
  name: string;
};

type DisplaySlideItem = {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  imageUrl: string;
};

type ModalKind =
  | "surcharge"
  | "expenses_other"
  | "cancel_reasons"
  | "processing_sectors"
  | "display_slides"
  | "scale_config"
  | "period_lock"
  | "trial_reset"
  | null;

const GROUPS: Array<{ id: GroupId; label: string; icon: React.ReactNode; desc: string }> = [
  { id: "store", label: "Cửa hàng", icon: <Store size={15} />, desc: "Thông tin, phần cứng, màn hình phụ, khóa sổ" },
  { id: "product", label: "Hàng hóa", icon: <Package size={15} />, desc: "Kho âm, cảnh báo FEFO, đơn vị & cân" },
  { id: "table_pos", label: "Phòng bàn, bán hàng", icon: <UtensilsCrossed size={15} />, desc: "Khu vực bếp, lý do hủy món, phí thu khác, in ấn" },
  { id: "transaction", label: "Giao dịch", icon: <Banknote size={15} />, desc: "Loại thu/chi, thanh toán VietQR, khuyến mại" },
  { id: "partner", label: "Đối tác", icon: <Users size={15} />, desc: "GrabFood, ShopeeFood, gọi món QR & E-Menu" },
  { id: "history", label: "Lịch sử thao tác", icon: <History size={15} />, desc: "Kiểm toán, hủy món sau báo bếp & két tiền" },
];

function parseJsonSafe<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function PosParameterStudio({
  settingsRows,
  isAdmin,
  withBranchParam,
  onSaved,
}: {
  settingsRows: StudioSettingRow[];
  isAdmin: boolean;
  withBranchParam: (url: string) => string;
  onSaved: (message: string) => Promise<void> | void;
}) {
  const [activeGroup, setActiveGroup] = useState<GroupId>("store");
  const [modal, setModal] = useState<ModalKind>(null);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

