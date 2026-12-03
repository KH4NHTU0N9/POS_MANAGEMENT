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
    } else if (kind === "period_lock") {
      setLockDate(rowMap.get("accounting.period_lock_date")?.value || getVnDateKey());
    } else if (kind === "trial_reset") {
      setResetConfirmText("");
    }
    setModal(kind);
  }

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-4 py-3">
        <div>
          <h2 className="text-sm font-black text-slate-900">
            Trung tâm Thiết lập Cửa hàng (6 nhóm chuẩn KiotViet F&amp;B)
          </h2>
          <p className="text-[11px] font-medium text-slate-500">
            Quản lý nhanh toàn bộ tham số vận hành, bếp, thu/chi, phụ phí, máy in và kết nối thiết bị
          </p>
        </div>
      </div>

      {errMsg && (
        <div className="mx-4 mt-3 flex items-center justify-between rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
          <span>{errMsg}</span>
          <button type="button" onClick={() => setErrMsg(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-12">
        {/* Left 6-group menu */}
        <aside className="border-b border-slate-200 bg-slate-50/50 p-2 md:col-span-4 md:border-b-0 md:border-r lg:col-span-3">
          <div className="flex gap-1 overflow-x-auto md:flex-col">
            {GROUPS.map((grp) => {
              const active = activeGroup === grp.id;
              return (
                <button
                  key={grp.id}
                  type="button"
                  onClick={() => setActiveGroup(grp.id)}
                  className={`flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2.5 text-left transition ${
                    active
                      ? "bg-[#0066cc] text-white shadow-sm"
                      : "text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  <span className={active ? "text-white" : "text-slate-500"}>{grp.icon}</span>
                  <div>
                    <div className="text-xs font-bold leading-tight">{grp.label}</div>
                    <div className={`hidden text-[10px] md:block ${active ? "text-blue-100" : "text-slate-500"}`}>
                      {grp.desc}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Right interactive controls */}
        <div className="p-4 md:col-span-8 lg:col-span-9">
          {activeGroup === "store" && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-slate-200 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-xs font-extrabold text-slate-900">
                    <ImageIcon size={15} className="text-[#0066cc]" /> Slide Màn hình phụ (/display)
                  </span>
                  <button
                    type="button"
                    onClick={() => openModal("display_slides")}
                    className="inline-flex h-7 items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-bold text-[#0066cc]"
                  >
                    <Pencil size={12} /> Tùy chỉnh
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  Cấu hình banner & ảnh xoay vòng hiển thị khi màn hình phụ ở trạng thái chờ.
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-xs font-extrabold text-slate-900">
                    <Scale size={15} className="text-[#0066cc]" /> Kết nối cân điện tử
                  </span>
                  <button
                    type="button"
                    onClick={() => openModal("scale_config")}
                    className="inline-flex h-7 items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-bold text-[#0066cc]"
                  >
                    <Pencil size={12} /> Cấu hình
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  Đọc mã vạch trọng lượng cho món tính ký (hải sản, buffet cân nặng).
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-xs font-extrabold text-slate-900">
                    <Lock size={15} className="text-amber-600" /> Khóa sổ kế toán theo kỳ
                  </span>
                  <button
                    type="button"
                    disabled={!isAdmin}
                    onClick={() => openModal("period_lock")}
                    className="inline-flex h-7 items-center gap-1 rounded border border-slate-200 px-2.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    Chọn ngày
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  Ngày khóa hiện tại:{" "}
                  <strong className="text-slate-800">
                    {rowMap.get("accounting.period_lock_date")?.value || "Chưa khóa"}
                  </strong>
                </p>
              </div>

              <div className="rounded-lg border border-rose-200 bg-rose-50/30 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-xs font-extrabold text-rose-800">
                    <AlertTriangle size={15} /> Xóa dữ liệu dùng thử / Ghi nhận reset
                  </span>
                  <button
                    type="button"
                    disabled={!isAdmin}
                    onClick={() => openModal("trial_reset")}
                    className="inline-flex h-7 items-center gap-1 rounded border border-rose-300 bg-white px-2.5 text-[11px] font-bold text-rose-700 disabled:opacity-40"
                  >
                    Thao tác
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-rose-700/80">
                  Chỉ Quản trị viên HQ thực hiện trước khi bàn giao vận hành chính thức.
                </p>
              </div>
            </div>
          )}

          {activeGroup === "product" && (
            <div className="space-y-3">
              {[
                {
                  key: "inventory.allow_negative",
                  group: "Kho",
                  name: "Cho phép bán hàng / chế biến khi tồn kho bằng 0 (Xuất âm kho)",
                  desc: "Tắt để chặn thanh toán khi nguyên liệu định lượng đã hết (ADMIN)",
                  adminOnly: true,
                },
                {
                  key: "pos.merge_same_dish_lines",
                  group: "Hàng hóa",
                  name: "Tự động gộp dòng món trùng tên & topping trên hóa đơn POS",
                  desc: "Gọn danh sách order khi khách gọi thêm cùng một món",
                  adminOnly: false,
                },
                {
                  key: "inventory.warn_expiry_14d",
                  group: "Kho",
                  name: "Cảnh báo lô nguyên liệu FEFO sắp hết hạn trong 14 ngày",
                  desc: "Hiển thị trên Health Strip Tổng quan & màn hình Tồn kho",
                  adminOnly: false,
                },
              ].map((item) => {
                const checked = getBool(item.key, item.key === "inventory.warn_expiry_14d");
                const disabled = (item.adminOnly && !isAdmin) || saving;
                return (
                  <label
                    key={item.key}
                    className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 p-3.5 hover:bg-slate-50"
                  >
                    <div>
                      <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                        {item.name}
                        {item.adminOnly && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                            ADMIN
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">{item.desc}</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={(e) =>
                        void upsertSetting(item.key, item.group, item.name, String(e.target.checked), e.target.checked)
                      }
                      className="h-4 w-4 accent-[#0066cc]"
                    />
                  </label>
                );
              })}
            </div>
          )}

          {activeGroup === "table_pos" && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-slate-200 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
                      <ChefHat size={15} className="text-[#0066cc]" /> Khu vực chế biến bếp
                    </span>
                    <button
                      type="button"
                      onClick={() => openModal("processing_sectors")}
                      className="inline-flex h-7 items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-bold text-[#0066cc]"
                    >
                      Thiết lập
                    </button>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Định tuyến món in về Bếp Nóng, Bếp Lạnh hay Quầy Bar.
                  </p>
                </div>

                <div className="rounded-lg border border-slate-200 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold text-slate-900">Lý do hủy món</span>
                    <button
                      type="button"
                      onClick={() => openModal("cancel_reasons")}
                      className="inline-flex h-7 items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-bold text-[#0066cc]"
                    >
                      Quản lý danh mục
                    </button>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Bắt buộc thu ngân chọn lý do khi hủy món đã báo bếp KDS.
                  </p>
                </div>

                <div className="rounded-lg border border-slate-200 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold text-slate-900">Phí thu khác (Surcharge)</span>
                    <button
                      type="button"
                      onClick={() => openModal("surcharge")}
                      className="inline-flex h-7 items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-bold text-[#0066cc]"
                    >
                      Danh sách phí
                    </button>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Phí phục vụ %, phụ thu phòng VIP, phụ thu mang đồ uống ngoài.
                  </p>
                </div>

                <div className="rounded-lg border border-slate-200 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
                      <Printer size={15} className="text-[#0066cc]" /> Mẫu in hóa đơn & Máy in
                    </span>
                    <div className="flex gap-1.5">
                      <Link
                        href="/admin/settings/print-templates"
                        className="rounded border border-slate-200 px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                      >
                        Mẫu K80/A4
                      </Link>
                      <Link
                        href="/admin/settings/printers"
                        className="rounded border border-slate-200 px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                      >
                        Máy in
                      </Link>
                    </div>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Cấu hình khổ giấy 80mm, A4, logo & phiếu chế biến từng trạm.
                  </p>
                </div>
              </div>

              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 p-3 text-xs font-bold text-slate-800">
                <span>Tự động mở Thực đơn sau khi Thu ngân chọn bàn trên POS</span>
                <input
                  type="checkbox"
                  checked={getBool("pos.auto_open_menu_on_table_click", true)}
                  onChange={(e) =>
                    void upsertSetting(
                      "pos.auto_open_menu_on_table_click",
                      "Bán hàng",
                      "Tự động mở thực đơn khi chọn bàn trên POS",
                      String(e.target.checked),
                      e.target.checked,
                    )
                  }
                  className="h-4 w-4 accent-[#0066cc]"
                />
              </label>
            </div>
          )}

          {activeGroup === "transaction" && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-slate-200 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-slate-900">Loại thu / Loại chi sổ quỹ</span>
                  <button
                    type="button"
                    onClick={() => openModal("expenses_other")}
                    className="inline-flex h-7 items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-bold text-[#0066cc]"
                  >
                    Thiết lập
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  Thêm lý do thu/chi phụ ngoài hóa đơn bán hàng (tiền điện, tiếp khách, boa...).
                </p>
              </div>

              <Link
                href="/admin/payment"
                className="flex items-center justify-between rounded-lg border border-slate-200 p-3.5 hover:bg-slate-50"
              >
                <div>
                  <div className="text-xs font-extrabold text-slate-900">Thanh toán VietQR & Ví điện tử</div>
                  <div className="text-[11px] text-slate-500">Cài đặt ngân hàng nhận QR động, MoMo, VNPay</div>
                </div>
                <ExternalLink size={14} className="text-[#0066cc]" />
              </Link>

              <Link
                href="/admin/promotions"
                className="flex items-center justify-between rounded-lg border border-slate-200 p-3.5 hover:bg-slate-50"
              >
                <div>
                  <div className="text-xs font-extrabold text-slate-900">Khuyến mại & Tích điểm Loyalty</div>
                  <div className="text-[11px] text-slate-500">Chương trình giảm giá, voucher & hạng thành viên</div>
                </div>
                <ExternalLink size={14} className="text-[#0066cc]" />
              </Link>

              <Link
                href="/admin/tax-declaration"
                className="flex items-center justify-between rounded-lg border border-slate-200 p-3.5 hover:bg-slate-50"
              >
                <div>
                  <div className="text-xs font-extrabold text-slate-900">Thuế GTGT & Kế toán HKD</div>
                  <div className="text-[11px] text-slate-500">Tỷ lệ VAT trực tiếp/khấu trừ & bảng kê 01</div>
                </div>
                <ExternalLink size={14} className="text-[#0066cc]" />
              </Link>
            </div>
          )}

          {activeGroup === "partner" && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Link
                href="/admin/delivery-partners"
                className="flex items-center justify-between rounded-lg border border-slate-200 p-3.5 hover:bg-slate-50"
              >
                <div>
                  <div className="text-xs font-extrabold text-slate-900">Đối tác giao hàng (GrabFood / ShopeeFood)</div>
                  <div className="text-[11px] text-slate-500">Phí chiết khấu sàn & đồng bộ đơn giao hàng</div>
                </div>
                <ExternalLink size={14} className="text-[#0066cc]" />
              </Link>

              <Link
                href="/admin/e-menu"
                className="flex items-center justify-between rounded-lg border border-slate-200 p-3.5 hover:bg-slate-50"
              >
                <div>
                  <div className="text-xs font-extrabold text-slate-900">Gọi món qua mã QR & Website Storefront</div>
                  <div className="text-[11px] text-slate-500">Kiểm duyệt đơn QR & tùy biến giao diện /store</div>
                </div>
                <ExternalLink size={14} className="text-[#0066cc]" />
              </Link>
            </div>
          )}

          {activeGroup === "history" && (
            <div className="space-y-3">
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4">
                <div className="text-xs font-extrabold text-slate-900">
                  Nhật ký kiểm toán & Kiểm soát gian lận thu ngân
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  Hệ thống tự động ghi dấu thời gian, tài khoản và IP mọi thao tác nhạy cảm: hủy món sau
                  khi gửi bếp, mở két tiền không hóa đơn, in tạm tính nhiều lần và thay đổi giá vốn.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Link
                    href="/admin/audit"
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#0066cc] px-3 text-xs font-bold text-white"
                  >
                    <History size={14} /> Mở Lịch sử thao tác (/admin/audit)
                  </Link>
                  <Link
                    href="/admin/staff/roles"
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700"
                  >
                    Ma trận Phân quyền
                  </Link>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Sub-modal editors */}
      {modal && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/45 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setModal(null);
          }}
        >
          <div className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-black text-slate-900">
                {modal === "surcharge" && "Quản lý Phí thu khác (Surcharge)"}
                {modal === "expenses_other" && "Quản lý Loại thu / Loại chi Sổ quỹ"}
                {modal === "cancel_reasons" && "Danh mục Lý do hủy món"}
                {modal === "processing_sectors" && "Khu vực chế biến Bếp / Bar"}
                {modal === "display_slides" && "Slide trình chiếu Màn hình phụ (/display)"}
                {modal === "scale_config" && "Kết nối cân điện tử siêu thị / F&B"}
                {modal === "period_lock" && "Khóa sổ kỳ kế toán"}
                {modal === "trial_reset" && "Xác nhận ghi nhận xóa dữ liệu dùng thử"}
              </h3>
              <button
                type="button"
                disabled={saving}
                onClick={() => setModal(null)}
                className="rounded-lg bg-slate-100 p-1.5 text-slate-600 hover:bg-slate-200"
              >
                <X size={15} />
              </button>
            </div>

            <div className="space-y-3 overflow-y-auto p-5 text-xs">
              {modal === "surcharge" && (
                <>
                  <div className="space-y-2">
                    {surcharges.map((s) => (
                      <div key={s.id} className="flex items-center justify-between rounded-lg border border-slate-200 p-2.5">
                        <div>
                          <div className="font-bold text-slate-900">{s.name}</div>
                          <div className="text-[11px] text-slate-500">
                            {s.ratePct > 0 ? `${s.ratePct}% hóa đơn` : formatVnd(s.fixedAmount)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setSurcharges((list) => list.filter((i) => i.id !== s.id))}
                          className="text-rose-600 hover:underline"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <input
                      placeholder="Tên loại phụ thu (VD: Phí phòng lạnh)"
                      value={newSurchargeName}
                      onChange={(e) => setNewSurchargeName(e.target.value)}
                      className="h-9 flex-1 rounded-lg border border-slate-200 px-2.5"
                    />
                    <input
                      type="number"
                      value={newSurchargeRate}
                      onChange={(e) => setNewSurchargeRate(Number(e.target.value) || 0)}
                      className="h-9 w-20 rounded-lg border border-slate-200 px-2 text-center font-bold"
                      title="% thu thêm"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newSurchargeName.trim()) return;
                        setSurcharges((list) => [
                          ...list,
                          {
                            id: `sc-${Date.now()}`,
                            name: newSurchargeName.trim(),
                            ratePct: newSurchargeRate,
                            fixedAmount: 0,
                            autoApplyDineIn: false,
                            enabled: true,
                          },
                        ]);
                        setNewSurchargeName("");
                      }}
                      className="inline-flex h-9 items-center gap-1 rounded-lg bg-slate-800 px-3 font-bold text-white"
                    >
                      <Plus size={13} /> Thêm
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={async () => {
                      await upsertSetting(
                        "surcharges.config",
                        "Thuế & Phí",
                        "Danh sách Phí thu khác (Surcharge)",
                        JSON.stringify(surcharges),
                        true,
                      );
                      setModal(null);
                    }}
                    className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-[#0066cc] font-bold text-white"
                  >
                    {saving && <Loader2 size={14} className="animate-spin" />} Lưu danh sách phụ thu
                  </button>
                </>
              )}

              {modal === "expenses_other" && (
                <>
                  <div className="space-y-1.5">
                    {cashCategories.map((c) => (
                      <div key={c.id} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2">
                        <span className="font-bold text-slate-800">
                          <span
                            className={`mr-2 rounded px-1.5 py-0.5 text-[10px] ${
                              c.type === "INCOME"
                                ? "bg-emerald-50 text-emerald-700"
                                : "bg-rose-50 text-rose-700"
                            }`}
                          >
                            {c.type === "INCOME" ? "Thu" : "Chi"}
                          </span>
                          {c.name}
                        </span>
                        <button
                          type="button"
                          onClick={() => setCashCategories((l) => l.filter((x) => x.id !== c.id))}
                          className="text-rose-600"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <select
                      value={newCashType}
                      onChange={(e) => setNewCashType(e.target.value as "INCOME" | "EXPENSE")}
                      className="h-9 rounded-lg border border-slate-200 px-2 font-bold"
                    >
                      <option value="EXPENSE">Chi</option>
                      <option value="INCOME">Thu</option>
                    </select>
                    <input
                      placeholder="Tên loại thu/chi mới"
                      value={newCashName}
                      onChange={(e) => setNewCashName(e.target.value)}
                      className="h-9 flex-1 rounded-lg border border-slate-200 px-2.5"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newCashName.trim()) return;
                        setCashCategories((l) => [
                          ...l,
                          { id: `cc-${Date.now()}`, type: newCashType, name: newCashName.trim() },
                        ]);
                        setNewCashName("");
                      }}
                      className="h-9 rounded-lg bg-slate-800 px-3 font-bold text-white"
                    >
                      Thêm
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={async () => {
                      await upsertSetting(
                        "cashflow.custom_categories",
                        "Thanh toán",
                        "Loại thu/chi sổ quỹ mở rộng",
                        JSON.stringify(cashCategories),
                        true,
                      );
                      setModal(null);
                    }}
                    className="h-9 w-full rounded-lg bg-[#0066cc] font-bold text-white"
                  >
                    Lưu loại thu/chi
                  </button>
                </>
              )}

              {modal === "cancel_reasons" && (
                <>
                  <div className="space-y-1.5">
                    {cancelReasons.map((r, idx) => (
                      <div key={r + idx} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 font-semibold text-slate-800">
                        <span>{r}</span>
                        <button
                          type="button"
                          onClick={() => setCancelReasons((l) => l.filter((_, i) => i !== idx))}
                          className="text-rose-600"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <input
                      placeholder="Nhập lý do hủy món..."
                      value={newReasonText}
                      onChange={(e) => setNewReasonText(e.target.value)}
                      className="h-9 flex-1 rounded-lg border border-slate-200 px-2.5"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newReasonText.trim()) return;
                        setCancelReasons((l) => [...l, newReasonText.trim()]);
                        setNewReasonText("");
                      }}
                      className="h-9 rounded-lg bg-slate-800 px-3 font-bold text-white"
                    >
                      Thêm
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={async () => {
                      await upsertSetting(
                        "pos.cancel_dish_reasons",
                        "Bán hàng",
                        "Lý do hủy món trên POS/Waiter",
                        JSON.stringify(cancelReasons),
                        true,
                      );
                      setModal(null);
                    }}
                    className="h-9 w-full rounded-lg bg-[#0066cc] font-bold text-white"
                  >
                    Lưu lý do hủy món
                  </button>
                </>
              )}

              {modal === "processing_sectors" && (
                <>
                  <div className="space-y-1.5">
                    {sectors.map((s, idx) => (
                      <div key={s + idx} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 font-bold text-slate-800">
                        <span>{s}</span>
                        <button
                          type="button"
                          onClick={() => setSectors((l) => l.filter((_, i) => i !== idx))}
                          className="text-rose-600"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <input
                      placeholder="Tên trạm chế biến (VD: Bếp Nướng)"
                      value={newSectorText}
                      onChange={(e) => setNewSectorText(e.target.value)}
                      className="h-9 flex-1 rounded-lg border border-slate-200 px-2.5"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newSectorText.trim()) return;
                        setSectors((l) => [...l, newSectorText.trim()]);
                        setNewSectorText("");
                      }}
                      className="h-9 rounded-lg bg-slate-800 px-3 font-bold text-white"
                    >
                      Thêm
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={async () => {
                      await upsertSetting(
                        "kds.processing_sectors",
                        "Bếp",
                        "Khu vực chế biến bếp",
                        JSON.stringify(sectors),
                        true,
                      );
                      setModal(null);
                    }}
                    className="h-9 w-full rounded-lg bg-[#0066cc] font-bold text-white"
                  >
                    Lưu khu vực chế biến
                  </button>
                </>
              )}

              {modal === "display_slides" && (
                <>
                  <div className="space-y-1.5">
                    {slides.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-slate-500">
                        Chưa có slide tùy chỉnh (đang hiển thị Khuyến mại đang chạy + Món nổi bật).
                      </div>
                    ) : (
                      slides.map((sl) => (
                        <div key={sl.id} className="flex items-center justify-between rounded-lg border border-slate-200 p-2.5">
                          <div>
                            <div className="font-bold text-slate-900">{sl.title}</div>
                            <div className="text-[11px] text-slate-500">{sl.subtitle}</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setSlides((l) => l.filter((x) => x.id !== sl.id))}
                            className="text-rose-600"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      placeholder="Tiêu đề slide"
                      value={slideDraft.title}
                      onChange={(e) => setSlideDraft((p) => ({ ...p, title: e.target.value }))}
                      className="h-9 rounded-lg border border-slate-200 px-2.5"
                    />
                    <input
                      placeholder="Nhãn (VD: HOT / COMBO)"
                      value={slideDraft.badge}
                      onChange={(e) => setSlideDraft((p) => ({ ...p, badge: e.target.value }))}
                      className="h-9 rounded-lg border border-slate-200 px-2.5"
                    />
                  </div>
                  <input
                    placeholder="Mô tả khuyến mãi / URL ảnh (nếu có)"
                    value={slideDraft.subtitle}
                    onChange={(e) => setSlideDraft((p) => ({ ...p, subtitle: e.target.value }))}
                    className="h-9 w-full rounded-lg border border-slate-200 px-2.5"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (!slideDraft.title.trim()) return;
                        setSlides((l) => [
                          ...l,
                          { id: `sl-${Date.now()}`, ...slideDraft, title: slideDraft.title.trim() },
                        ]);
                        setSlideDraft({ title: "", subtitle: "", badge: "ƯU ĐÃI", imageUrl: "" });
                      }}
                      className="h-9 flex-1 rounded-lg border border-slate-300 font-bold text-slate-700"
                    >
                      + Thêm vào danh sách
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={async () => {
                        await upsertSetting(
                          "display.slides",
                          "Cửa hàng",
                          "Slide Màn hình phụ (/display)",
                          JSON.stringify(slides),
                          true,
                        );
                        setModal(null);
                      }}
                      className="h-9 flex-1 rounded-lg bg-[#0066cc] font-bold text-white"
                    >
                      Lưu slide (/display)
                    </button>
                  </div>
                </>
              )}

              {modal === "scale_config" && (
                <>
                  <label className="flex items-center gap-2 font-bold text-slate-800">
                    <input
                      type="checkbox"
                      checked={scaleCfg.enabled}
                      onChange={(e) => setScaleCfg((p) => ({ ...p, enabled: e.target.checked }))}
                    />
                    Bật đọc mã vạch từ cân điện tử
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600">Tiền tố mã vạch</label>
                      <input
                        value={scaleCfg.barcodePrefix}
                        onChange={(e) => setScaleCfg((p) => ({ ...p, barcodePrefix: e.target.value }))}
                        className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600">Số chữ số cân</label>
                      <input
                        type="number"
                        value={scaleCfg.weightDigits}
                        onChange={(e) => setScaleCfg((p) => ({ ...p, weightDigits: Number(e.target.value) || 5 }))}
                        className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600">Cổng COM</label>
                      <input
                        value={scaleCfg.comPort}
                        onChange={(e) => setScaleCfg((p) => ({ ...p, comPort: e.target.value }))}
                        className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2"
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={async () => {
                      await upsertSetting(
                        "hardware.scale_config",
                        "Cửa hàng",
                        "Cấu hình kết nối cân điện tử",
                        JSON.stringify(scaleCfg),
                        scaleCfg.enabled,
                      );
                      setModal(null);
                    }}
                    className="h-9 w-full rounded-lg bg-[#0066cc] font-bold text-white"
                  >
                    Lưu cấu hình cân
                  </button>
                </>
              )}

              {modal === "period_lock" && (
                <>
                  <p className="text-slate-600">
                    Ngăn chỉnh sửa hóa đơn, phiếu thu/chi hoặc chứng từ kho có ngày tạo trước ngày khóa sổ:
                  </p>
                  <input
                    type="date"
                    value={lockDate}
                    onChange={(e) => setLockDate(e.target.value)}
                    className="h-10 w-full rounded-lg border border-slate-200 px-3 font-bold"
                  />
                  <button
                    type="button"
                    disabled={saving}
                    onClick={async () => {
                      await upsertSetting(
                        "accounting.period_lock_date",
                        "Cửa hàng",
                        "Ngày khóa sổ kế toán",
                        lockDate,
                        true,
                      );
                      setModal(null);
                    }}
                    className="h-9 w-full rounded-lg bg-[#0066cc] font-bold text-white"
                  >
                    <CheckCircle2 size={14} className="mr-1 inline" /> Lưu ngày khóa sổ
                  </button>
                </>
              )}

              {modal === "trial_reset" && (
                <>
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
                    Hệ thống bảo vệ dữ liệu hóa đơn & chứng từ lịch sử (bất biến kiểm toán). Nhập{" "}
                    <code className="font-mono font-bold">XAC NHAN</code> để đánh dấu mốc bàn giao
                    vận hành chính thức vào nhật ký chi nhánh.
                  </div>
                  <input
                    placeholder="Nhập XAC NHAN"
                    value={resetConfirmText}
                    onChange={(e) => setResetConfirmText(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 font-mono font-bold"
                  />
                  <button
                    type="button"
                    disabled={saving || resetConfirmText.trim().toUpperCase() !== "XAC NHAN"}
                    onClick={async () => {
                      await upsertSetting(
                        "system.trial_reset_at",
                        "Bảo mật",
                        "Mốc bàn giao kết thúc dùng thử",
                        new Date().toISOString(),
                        true,
                      );
                      setModal(null);
                    }}
                    className="h-9 w-full rounded-lg bg-rose-600 font-bold text-white disabled:opacity-40"
                  >
                    Ghi nhận mốc reset dùng thử
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
