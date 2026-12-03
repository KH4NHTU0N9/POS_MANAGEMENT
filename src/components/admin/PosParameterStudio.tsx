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

  const rowMap = useMemo(() => {
    const map = new Map<string, StudioSettingRow>();
    for (const r of settingsRows) {
      map.set(r.key.trim().toLowerCase(), r);
    }
    return map;
  }, [settingsRows]);

  const getBool = (key: string, defaultVal = false) => {
    const hit = rowMap.get(key.toLowerCase());
    if (!hit) return defaultVal;
    return hit.enabled && hit.value.trim().toLowerCase() !== "false";
  };

  // Sub-modal draft states
  const [surcharges, setSurcharges] = useState<SurchargeRule[]>([]);
  const [newSurchargeName, setNewSurchargeName] = useState("");
  const [newSurchargeRate, setNewSurchargeRate] = useState(5);

  const [cashCategories, setCashCategories] = useState<CashCategoryItem[]>([]);
  const [newCashType, setNewCashType] = useState<"INCOME" | "EXPENSE">("EXPENSE");
  const [newCashName, setNewCashName] = useState("");

  const [cancelReasons, setCancelReasons] = useState<string[]>([]);
  const [newReasonText, setNewReasonText] = useState("");

  const [sectors, setSectors] = useState<string[]>([]);
  const [newSectorText, setNewSectorText] = useState("");

  const [slides, setSlides] = useState<DisplaySlideItem[]>([]);
  const [slideDraft, setSlideDraft] = useState({ title: "", subtitle: "", badge: "ƯU ĐÃI", imageUrl: "" });

  const [scaleCfg, setScaleCfg] = useState({ enabled: false, barcodePrefix: "21", weightDigits: 5, comPort: "COM3" });
  const [lockDate, setLockDate] = useState(() => getVnDateKey());
  const [resetConfirmText, setResetConfirmText] = useState("");

  async function upsertSetting(key: string, group: string, name: string, value: string, enabled = true) {
    setSaving(true);
    setErrMsg(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/settings"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ upsert: true, group, key, name, value, enabled }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(json.error || `Lỗi lưu "${name}" (HTTP ${res.status})`);
      }
      await onSaved(`Đã cập nhật thiết lập "${name}".`);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Không thể lưu thiết lập.");
    } finally {
      setSaving(false);
    }
  }

  function openModal(kind: Exclude<ModalKind, null>) {
    setErrMsg(null);
    if (kind === "surcharge") {
      const def: SurchargeRule[] = [
        { id: "sc-1", name: "Phí phục vụ (Service Charge)", ratePct: 5, fixedAmount: 0, autoApplyDineIn: false, enabled: true },
        { id: "sc-2", name: "Phụ thu phòng VIP", ratePct: 0, fixedAmount: 100000, autoApplyDineIn: false, enabled: true },
      ];
      setSurcharges(parseJsonSafe(rowMap.get("surcharges.config")?.value, def));
    } else if (kind === "expenses_other") {
      const def: CashCategoryItem[] = [
        { id: "cc-1", type: "EXPENSE", name: "Chi mua đá / nguyên liệu phát sinh" },
        { id: "cc-2", type: "EXPENSE", name: "Chi điện nước, mặt bằng" },
        { id: "cc-3", type: "INCOME", name: "Thu tiền boa / phụ phí khác" },
      ];
      setCashCategories(parseJsonSafe(rowMap.get("cashflow.custom_categories")?.value, def));
    } else if (kind === "cancel_reasons") {
      setCancelReasons(
        parseJsonSafe(rowMap.get("pos.cancel_dish_reasons")?.value, [
          "Khách đổi món",
          "Bếp báo hết nguyên liệu",
          "Order nhầm số lượng",
          "Chờ lâu khách hủy",
        ]),
      );
    } else if (kind === "processing_sectors") {
      setSectors(
        parseJsonSafe(rowMap.get("kds.processing_sectors")?.value, [
          "Bếp Nóng",
          "Bếp Lạnh / Salad",
          "Quầy Bar / Pha chế",
          "Bếp Bánh",
        ]),
      );
    } else if (kind === "display_slides") {
      setSlides(parseJsonSafe(rowMap.get("display.slides")?.value, []));
    } else if (kind === "scale_config") {
      setScaleCfg(
        parseJsonSafe(rowMap.get("hardware.scale_config")?.value, {
          enabled: false,
          barcodePrefix: "21",
          weightDigits: 5,
          comPort: "COM3",
        }),
      );
