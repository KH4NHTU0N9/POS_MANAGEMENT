"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  KiotWorkspaceLayout,
  type KiotColumnDef,
} from "@/components/admin/KiotWorkspaceLayout";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Ban,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Download,
  FlaskConical,
  FolderPlus,
  ImagePlus,
  Layers,
  Loader2,
  Lock,
  MessageSquareText,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Scale,
  Search,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { buildCsv } from "@/lib/csv";
import { ImportExcelModal } from "@/components/admin/ImportExcelModal";
import {
  downloadWorkbookBuffer,
  exportWorkbookBuffer,
  type ExcelColumnDef,
} from "@/lib/excel";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";
import { calculateTimedServiceCharge } from "@/lib/pos/timed-service";

type KitchenStation = "HOT" | "COLD" | "BAR";
type ProductType = "STANDARD" | "COMBO" | "TIMED_SERVICE";
type MenuSection = "menu" | "quick-notes";
type MenuTab = "products" | "modifiers" | "bom" | "pricing" | "quick-notes";

type QuickNoteDto = {
  id: string;
  branchId: string | null;
  categoryId: string | null;
  label: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  category: { id: string; name: string } | null;
  branch: { id: string; name: string } | null;
};

const UNIT_PRESETS = ["Phần", "Đĩa", "Nồi", "Kg", "Ly", "Chai", "Giờ"] as const;

type MenuExcelRow = {
  name: string;
  categoryName?: string;
  unit?: string;
  price: number;
  sku?: string;
  station?: "HOT" | "COLD" | "BAR";
  productType?: "STANDARD" | "COMBO" | "TIMED_SERVICE";
};

const MENU_EXCEL_COLUMNS: readonly ExcelColumnDef<MenuExcelRow>[] = [
  { key: "name", header: "Tên món / Dịch vụ", required: true, width: 28 },
  { key: "categoryName", header: "Nhóm hàng", defaultValue: "Món chính", width: 18 },
  { key: "unit", header: "Đơn vị tính", defaultValue: "Phần", width: 12 },
  { key: "price", header: "Giá bán (VNĐ)", required: true, type: "number", width: 16 },
  { key: "sku", header: "Mã SKU (tùy chọn)", width: 18 },
  {
    key: "station",
    header: "Trạm bếp (HOT/COLD/BAR)",
    type: "enum",
    enumValues: ["HOT", "COLD", "BAR"],
    defaultValue: "HOT",
    width: 20,
  },
  {
    key: "productType",
    header: "Loại hàng (STANDARD/COMBO/TIMED_SERVICE)",
    type: "enum",
    enumValues: ["STANDARD", "COMBO", "TIMED_SERVICE"],
    defaultValue: "STANDARD",
    width: 30,
  },
];

type CategoryOption = { id: string; name: string };
type TaxCategoryOption = { id: string; name: string; productsCount?: number };
type MaterialOption = { id: string; name: string; unit: string };
type RegionOption = { id: string; name: string };
type BranchOption = { id: string; name: string; regionId?: string };

type BomLineDto = {
  id: string;
  variantId: string;
  materialId: string | null;
  childVariantId: string | null;
  quantity: number;
  variant?: {
    id: string;
    sku: string;
    name: string | null;
    product: { id: string; name: string };
  };
  material: MaterialOption | null;
  childVariant: {
    id: string;
    sku: string;
    name: string | null;
    product: { id: string; name: string };
  } | null;
};

type ModifierOptionDto = {
  id: string;
  modifierGroupId: string;
  name: string;
  extraPrice: number;
  isDefault: boolean;
  isAvailable: boolean;
  materialId: string | null;
  materialAmount: number | null;
  material: MaterialOption | null;
};

type ModifierGroupDto = {
  id: string;
  productId: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  product?: { id: string; name: string };
  options: ModifierOptionDto[];
};

type ProductVariantDto = {
  id: string;
  productId: string;
  sku: string;
  name: string | null;
  isActive: boolean;
  variantIsActive?: boolean;
  isAvailable: boolean;
  price: number;
  bomItems?: BomLineDto[];
};

type ProductDto = {
  id: string;
  name: string;
  description: string | null;
  imageUrl?: string | null;
  unit?: string;
  allowDecimalQty?: boolean;
  isOpenPrice?: boolean;
  productType?: ProductType;
  billingUnitMinutes?: number | null;
  hourlyRate?: number | null;
  minChargeMinutes?: number | null;
  roundingMinutes?: number | null;
  categoryId: string;
  category: CategoryOption;
  taxCategoryId: string;
  taxCategory: TaxCategoryOption;
  kitchenStation: KitchenStation;
  isActive: boolean;
  variants: ProductVariantDto[];
  modifierGroups: ModifierGroupDto[];
};

type TaxRuleDto = {
  id: string;
  regionId: string;
  taxCategoryId: string;
  rate: number;
  region: RegionOption;
  taxCategory: { id: string; name: string };
};

type PriceBookEntryDto = {
  id: string;
  priceBookId: string;
  variantId: string;
  price: number;
  variant: {
    id: string;
    sku: string;
    name: string | null;
    isActive: boolean;
    product: { id: string; name: string };
  };
};

type PriceBookDto = {
  id: string;
  name: string;
  branchId: string | null;
  branch: { id: string; name: string } | null;
  isActive: boolean;
  entriesCount: number;
  entries: PriceBookEntryDto[];
};

type CatalogVariantOption = {
  id: string;
  sku: string;
  name: string | null;
  isActive: boolean;
  product: { id: string; name: string };
};

type VariantDraftRow = {
  key: string;
  name: string;
  sku: string;
  price: string;
};

const STATION_LABELS: Record<KitchenStation, string> = {
  HOT: "Bếp nóng",
  COLD: "Bếp lạnh",
  BAR: "Quầy bar",
};

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error && body.error.trim()) return body.error;
  } catch {
    // Ignore non-JSON body
  }
  if (res.status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (res.status === 403) return "Bạn không có quyền thực hiện thao tác này.";
  return `${fallback} (HTTP ${res.status})`;
}

function formatVariantLabel(
  productName: string,
  variantName: string | null | undefined,
  sku: string,
): string {
  return variantName ? `${productName} (${variantName}) · ${sku}` : `${productName} · ${sku}`;
}

function MenuSearchParamsSync({
  onSync,
}: {
  onSync: (section: MenuSection, tab: MenuTab) => void;
}) {
  const searchParams = useSearchParams();

  useEffect(() => {
    const sec = searchParams?.get("section") ?? null;
    const tab = searchParams?.get("tab") ?? null;
    if (sec === "quick-notes" || tab === "quick-notes") {
      onSync("quick-notes", "quick-notes");
      return;
    }
    const nextTab: MenuTab =
      tab === "products" || tab === "modifiers" || tab === "bom" || tab === "pricing"
        ? tab
        : "products";
    onSync("menu", nextTab);
  }, [searchParams, onSync]);

  return null;
}

export default function EnterpriseMenuPage() {
  const { user, branches: contextBranches, effectiveBranchId, withBranchParam } = useAdminBranch();
  const isHqAdmin = user?.role === "ADMIN";
  const isBranchManager = Boolean(user && user.role !== "ADMIN");

  const [activeTab, setActiveTab] = useState<MenuTab>("products");
  const menuSection: MenuSection = activeTab === "quick-notes" ? "quick-notes" : "menu";

  const handleSearchParamsSync = useCallback((section: MenuSection, tab: MenuTab) => {
    setActiveTab(section === "quick-notes" ? "quick-notes" : tab);
  }, []);
  const [notice, setNotice] = useState<string | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [importExcelOpen, setImportExcelOpen] = useState(false);

  // --- SECTION 2: QUICK NOTES (G8) ---
  const [quickNotes, setQuickNotes] = useState<QuickNoteDto[]>([]);
  const [quickNotesLoading, setQuickNotesLoading] = useState(false);
  const [qnSearch, setQnSearch] = useState("");
  const [qnCategoryFilter, setQnCategoryFilter] = useState("");
  const [qnStatusFilter, setQnStatusFilter] = useState<"" | "active" | "inactive">("");
  const [qnModalMode, setQnModalMode] = useState<"create" | "edit" | null>(null);
  const [editingQuickNote, setEditingQuickNote] = useState<QuickNoteDto | null>(null);
  const [qnLabel, setQnLabel] = useState("");
  const [qnCategoryId, setQnCategoryId] = useState("");
  const [qnSortOrder, setQnSortOrder] = useState("0");
  const [qnIsActive, setQnIsActive] = useState(true);
  const [qnIsGlobalScope, setQnIsGlobalScope] = useState(true);
  const [qnSaving, setQnSaving] = useState(false);
  const [qnBusyId, setQnBusyId] = useState<string | null>(null);
  const [qnFormError, setQnFormError] = useState<string | null>(null);
  const [deletingQuickNote, setDeletingQuickNote] = useState<QuickNoteDto | null>(null);

  // --- TAB 1: PRODUCTS & VARIANTS ---
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [allCatalogProducts, setAllCatalogProducts] = useState<ProductDto[]>([]);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [taxCategories, setTaxCategories] = useState<TaxCategoryOption[]>([]);
  const [productsLoading, setProductsLoading] = useState(true);

  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | "active" | "inactive">("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalProducts, setTotalProducts] = useState(0);
  const [totalPages, setTotalPages] = useState(1);

  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<"info" | "variants" | "bom">("info");
  const [productTypeFilter, setProductTypeFilter] = useState<
    "" | "STANDARD" | "COMBO" | "TIMED_SERVICE" | "PROCESSED"
  >("");
  const [stationFilter, setStationFilter] = useState<"" | KitchenStation>("");
  const [stock86Filter, setStock86Filter] = useState<"" | "available" | "out86">("");
  const [skuAdvFilter, setSkuAdvFilter] = useState("");
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [newCatName, setNewCatName] = useState("");
  const [newCatParentId, setNewCatParentId] = useState("");
  const [savingCategory, setSavingCategory] = useState(false);
  const [categoryTree, setCategoryTree] = useState<Record<string, string>>({});
  const [busy86Id, setBusy86Id] = useState<string | null>(null);

  // Inline Add Variant form per product
  const [addingVariantProductId, setAddingVariantProductId] = useState<string | null>(null);
  const [newVariantName, setNewVariantName] = useState("");
  const [newVariantSku, setNewVariantSku] = useState("");
  const [newVariantPrice, setNewVariantPrice] = useState("0");
  const [savingVariant, setSavingVariant] = useState(false);

  // Inline Edit Variant modal
  const [editingVariant, setEditingVariant] = useState<{
    productName: string;
    variant: ProductVariantDto;
  } | null>(null);
  const [editVarName, setEditVarName] = useState("");
  const [editVarSku, setEditVarSku] = useState("");
  const [editVarPrice, setEditVarPrice] = useState("0");
  const [editVarActive, setEditVarActive] = useState(true);

  // Create / Edit Product Modal
  const [productModalMode, setProductModalMode] = useState<"create" | "edit" | null>(null);
  const [editingProduct, setEditingProduct] = useState<ProductDto | null>(null);
  const [prodName, setProdName] = useState("");
  const [prodDesc, setProdDesc] = useState("");
  const [prodImageUrl, setProdImageUrl] = useState<string | null>(null);
  const [uploadingProdImage, setUploadingProdImage] = useState(false);
  const [prodCategoryId, setProdCategoryId] = useState("");
  const [prodNewCategory, setProdNewCategory] = useState("");
  const [prodTaxCategoryId, setProdTaxCategoryId] = useState("");
  const [prodStation, setProdStation] = useState<KitchenStation>("HOT");
  const [prodUnit, setProdUnit] = useState("Phần");
  const [prodAllowDecimalQty, setProdAllowDecimalQty] = useState(false);
  const [prodIsOpenPrice, setProdIsOpenPrice] = useState(false);
  const [prodType, setProdType] = useState<ProductType>("STANDARD");
  const [prodHourlyRate, setProdHourlyRate] = useState("100000");
  const [prodBillingUnitMinutes, setProdBillingUnitMinutes] = useState("15");
  const [prodMinChargeMinutes, setProdMinChargeMinutes] = useState("0");
  const [prodRoundingMinutes, setProdRoundingMinutes] = useState("15");
  const [prodActive, setProdActive] = useState(true);
  const [draftVariants, setDraftVariants] = useState<VariantDraftRow[]>([
    { key: "v1", name: "Size M", sku: "", price: "0" },
  ]);
  const [prodFormError, setProdFormError] = useState<string | null>(null);
  const [savingProduct, setSavingProduct] = useState(false);

  const [deletingProduct, setDeletingProduct] = useState<ProductDto | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  // --- TAB 2: MODIFIERS ---
  const [modifierGroups, setModifierGroups] = useState<ModifierGroupDto[]>([]);
  const [materials, setMaterials] = useState<MaterialOption[]>([]);
  const [modifiersLoading, setModifiersLoading] = useState(false);
  const [modifierProductFilter, setModifierProductFilter] = useState("");

  // Create / Edit ModifierGroup
  const [groupModalMode, setGroupModalMode] = useState<"create" | "edit" | null>(null);
  const [editingGroup, setEditingGroup] = useState<ModifierGroupDto | null>(null);
  const [grpProductId, setGrpProductId] = useState("");
  const [grpName, setGrpName] = useState("");
  const [grpMin, setGrpMin] = useState("0");
  const [grpMax, setGrpMax] = useState("1");
  const [savingGroup, setSavingGroup] = useState(false);

  // Create / Edit ModifierOption
  const [optionModalMode, setOptionModalMode] = useState<"create" | "edit" | null>(null);
  const [optionTargetGroupId, setOptionTargetGroupId] = useState("");
  const [editingOption, setEditingOption] = useState<ModifierOptionDto | null>(null);
  const [optName, setOptName] = useState("");
  const [optExtraPrice, setOptExtraPrice] = useState("0");
  const [optIsDefault, setOptIsDefault] = useState(false);
  const [optIsAvailable, setOptIsAvailable] = useState(true);
  const [optMaterialId, setOptMaterialId] = useState("");
  const [optMaterialAmount, setOptMaterialAmount] = useState("");
  const [savingOption, setSavingOption] = useState(false);

  // --- TAB 3: BOM ---
  const [bomItems, setBomItems] = useState<BomLineDto[]>([]);
  const [bomLoading, setBomLoading] = useState(false);
  const [selectedBomVariantId, setSelectedBomVariantId] = useState("");
  const [bomVariantSearch, setBomVariantSearch] = useState("");
  const [bomEntryMode, setBomEntryMode] = useState<"material" | "childVariant">("material");
  const [bomMaterialId, setBomMaterialId] = useState("");
  const [bomChildVariantId, setBomChildVariantId] = useState("");
  const [bomQuantity, setBomQuantity] = useState("1");
  const [savingBom, setSavingBom] = useState(false);

  // --- TAB 4: PRICING CONFIG (TAX & PRICEBOOK) ---
  const [regions, setRegions] = useState<RegionOption[]>([]);
  const [pricingTaxCategories, setPricingTaxCategories] = useState<TaxCategoryOption[]>([]);
  const [taxRules, setTaxRules] = useState<TaxRuleDto[]>([]);
  const [priceBooks, setPriceBooks] = useState<PriceBookDto[]>([]);
  const [pricingBranches, setPricingBranches] = useState<BranchOption[]>([]);
  const [catalogVariants, setCatalogVariants] = useState<CatalogVariantOption[]>([]);
  const [pricingLoading, setPricingLoading] = useState(false);

  // Tax inline edits & create
  const [taxRateDrafts, setTaxRateDrafts] = useState<Record<string, string>>({});
  const [newTaxCategoryName, setNewTaxCategoryName] = useState("");
  const [newTaxRuleRegionId, setNewTaxRuleRegionId] = useState("");
  const [newTaxRuleCatId, setNewTaxRuleCatId] = useState("");
  const [newTaxRulePct, setNewTaxRulePct] = useState("8");
  const [savingTax, setSavingTax] = useState(false);

  // PriceBook inline edits & create
  const [selectedPriceBookId, setSelectedPriceBookId] = useState("");
  const [priceBookSearch, setPriceBookSearch] = useState("");
  const [priceEntryDrafts, setPriceEntryDrafts] = useState<Record<string, string>>({});
  const [savingPriceEntryId, setSavingPriceEntryId] = useState<string | null>(null);
  const [showCreatePriceBook, setShowCreatePriceBook] = useState(false);
  const [newPriceBookName, setNewPriceBookName] = useState("");
  const [newPriceBookBranchId, setNewPriceBookBranchId] = useState<string>("");
  const [savingPriceBook, setSavingPriceBook] = useState(false);

  // --- DATA LOADERS ---
  const loadProducts = useCallback(
    async (signal?: AbortSignal) => {
      const params = new URLSearchParams();
      params.set("page", String(page));
      params.set("pageSize", String(pageSize));
      if (appliedSearch) params.set("search", appliedSearch);
      if (categoryFilter) params.set("categoryId", categoryFilter);
      if (statusFilter) params.set("status", statusFilter);

      const url = withBranchParam(`/api/admin/products?${params.toString()}`);
      const res = await fetch(url, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải danh mục sản phẩm"));
      }
      const data = (await res.json()) as {
        products?: ProductDto[];
        categories?: CategoryOption[];
        taxCategories?: TaxCategoryOption[];
        total?: number;
        totalPages?: number;
      };
      return {
        products: Array.isArray(data.products) ? data.products : [],
        categories: Array.isArray(data.categories) ? data.categories : [],
        taxCategories: Array.isArray(data.taxCategories) ? data.taxCategories : [],
        total: toNumber(data.total, 0),
        totalPages: Math.max(1, toNumber(data.totalPages, 1)),
      };
    },
    [page, pageSize, appliedSearch, categoryFilter, statusFilter, withBranchParam],
  );

  const loadAllCatalogProducts = useCallback(
    async (signal?: AbortSignal) => {
      const url = withBranchParam("/api/admin/products?page=1&pageSize=200");
      const res = await fetch(url, { signal, cache: "no-store" });
      if (!res.ok) return [] as ProductDto[];
      const data = (await res.json()) as { products?: ProductDto[] };
      return Array.isArray(data.products) ? data.products : [];
    },
    [withBranchParam],
  );

  const loadModifiers = useCallback(
    async (signal?: AbortSignal) => {
      const qs = modifierProductFilter
        ? `?productId=${encodeURIComponent(modifierProductFilter)}`
        : "";
      const res = await fetch(`/api/admin/modifiers${qs}`, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải nhóm Topping / Modifiers"));
      }
      const data = (await res.json()) as {
        groups?: ModifierGroupDto[];
        materials?: MaterialOption[];
      };
      return {
        groups: Array.isArray(data.groups) ? data.groups : [],
        materials: Array.isArray(data.materials) ? data.materials : [],
      };
    },
    [modifierProductFilter],
  );

  const loadBom = useCallback(async (signal?: AbortSignal) => {
    const res = await fetch("/api/admin/bom", { signal, cache: "no-store" });
    if (!res.ok) {
      throw new Error(await extractError(res, "Không thể tải công thức định lượng (BOM)"));
    }
    const data = (await res.json()) as {
      items?: BomLineDto[];
      materials?: MaterialOption[];
    };
    return {
      items: Array.isArray(data.items) ? data.items : [],
      materials: Array.isArray(data.materials) ? data.materials : [],
    };
  }, []);

  const loadPricingConfig = useCallback(
    async (signal?: AbortSignal) => {
      const url = withBranchParam("/api/admin/pricing-config");
      const res = await fetch(url, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải cấu hình bảng giá & thuế"));
      }
      const data = (await res.json()) as {
        regions?: RegionOption[];
        taxCategories?: TaxCategoryOption[];
        taxRules?: TaxRuleDto[];
        priceBooks?: PriceBookDto[];
        branches?: BranchOption[];
        variants?: CatalogVariantOption[];
      };
      return {
        regions: Array.isArray(data.regions) ? data.regions : [],
        taxCategories: Array.isArray(data.taxCategories) ? data.taxCategories : [],
        taxRules: Array.isArray(data.taxRules) ? data.taxRules : [],
        priceBooks: Array.isArray(data.priceBooks) ? data.priceBooks : [],
        branches: Array.isArray(data.branches) ? data.branches : [],
        variants: Array.isArray(data.variants) ? data.variants : [],
      };
    },
    [withBranchParam],
  );

  const loadQuickNotes = useCallback(
    async (signal?: AbortSignal) => {
      const url = withBranchParam("/api/admin/quick-notes?includeInactive=true");
      const res = await fetch(url, { signal, cache: "no-store" });
      if (!res.ok) {
        throw new Error(await extractError(res, "Không thể tải danh sách ghi chú nhanh"));
      }
      const data = (await res.json()) as { quickNotes?: QuickNoteDto[] };
      return Array.isArray(data.quickNotes) ? data.quickNotes : [];
    },
    [withBranchParam],
  );

  // Sync Tab 1 products
  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    async function run() {
      try {
        const res = await loadProducts(controller.signal);
        if (!alive) return;
        setProducts(res.products);
        setCategories(res.categories);
        setTaxCategories(res.taxCategories);
        setTotalProducts(res.total);
        setTotalPages(res.totalPages);
        setGlobalError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setGlobalError(err instanceof Error ? err.message : "Lỗi tải danh mục sản phẩm.");
      } finally {
        if (alive) setProductsLoading(false);
      }
    }
    void run();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [loadProducts, effectiveBranchId]);

  // Load full catalog when entering Tab 2 or Tab 3
  useEffect(() => {
    if (activeTab !== "modifiers" && activeTab !== "bom") return;
    const controller = new AbortController();
    let alive = true;
    async function run() {
      const list = await loadAllCatalogProducts(controller.signal);
      if (!alive) return;
      setAllCatalogProducts(list);
      if (activeTab === "bom" && !selectedBomVariantId) {
        const firstVariant = list.flatMap((p) => p.variants)[0];
        if (firstVariant) setSelectedBomVariantId(firstVariant.id);
      }
    }
    void run();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [activeTab, loadAllCatalogProducts, selectedBomVariantId]);

  // Sync Tab 2 modifiers
  useEffect(() => {
    if (activeTab !== "modifiers") return;
    const controller = new AbortController();
    let alive = true;
    async function run() {
      setModifiersLoading(true);
      try {
        const res = await loadModifiers(controller.signal);
        if (!alive) return;
        setModifierGroups(res.groups);
        setMaterials(res.materials);
        setGlobalError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setGlobalError(err instanceof Error ? err.message : "Lỗi tải nhóm Topping.");
      } finally {
        if (alive) setModifiersLoading(false);
      }
    }
    void run();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [activeTab, loadModifiers]);

  // Sync Tab 3 BOM
  useEffect(() => {
    if (activeTab !== "bom") return;
    const controller = new AbortController();
    let alive = true;
    async function run() {
      setBomLoading(true);
      try {
        const res = await loadBom(controller.signal);
        if (!alive) return;
        setBomItems(res.items);
        setMaterials(res.materials);
        if (res.materials.length > 0) {
          setBomMaterialId((prev) => prev || res.materials[0]!.id);
        }
        setGlobalError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setGlobalError(err instanceof Error ? err.message : "Lỗi tải định lượng BOM.");
      } finally {
        if (alive) setBomLoading(false);
      }
    }
    void run();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [activeTab, loadBom]);

  // Sync Tab 4 Pricing Config
  useEffect(() => {
    if (activeTab !== "pricing") return;
    const controller = new AbortController();
    let alive = true;
    async function run() {
      setPricingLoading(true);
      try {
        const res = await loadPricingConfig(controller.signal);
        if (!alive) return;
        setRegions(res.regions);
        setPricingTaxCategories(res.taxCategories);
        setTaxRules(res.taxRules);
        setPriceBooks(res.priceBooks);
        setPricingBranches(res.branches);
        setCatalogVariants(res.variants);

        const nextTaxDrafts: Record<string, string> = {};
        for (const r of res.taxRules) {
          nextTaxDrafts[r.id] = String(Number((r.rate * 100).toFixed(2)));
        }
        setTaxRateDrafts(nextTaxDrafts);

        if (res.regions.length > 0) {
          setNewTaxRuleRegionId((prev) => prev || res.regions[0]!.id);
        }
        if (res.taxCategories.length > 0) {
          setNewTaxRuleCatId((prev) => prev || res.taxCategories[0]!.id);
        }

        if (res.priceBooks.length > 0) {
          setSelectedPriceBookId((prev) => {
            if (prev && res.priceBooks.some((pb) => pb.id === prev)) return prev;
            const branchBook = res.priceBooks.find((pb) => pb.branchId === effectiveBranchId);
            return branchBook?.id ?? res.priceBooks[0]!.id;
          });
        }
        setGlobalError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setGlobalError(err instanceof Error ? err.message : "Lỗi tải cấu hình giá & thuế.");
      } finally {
        if (alive) setPricingLoading(false);
      }
    }
    void run();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [activeTab, loadPricingConfig, effectiveBranchId]);

  // Sync Quick Notes section (G8)
  useEffect(() => {
    if (menuSection !== "quick-notes") return;
    const controller = new AbortController();
    let alive = true;
    async function run() {
      setQuickNotesLoading(true);
      try {
        const list = await loadQuickNotes(controller.signal);
        if (!alive) return;
        setQuickNotes(list);
        setGlobalError(null);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setGlobalError(err instanceof Error ? err.message : "Lỗi tải ghi chú nhanh.");
      } finally {
        if (alive) setQuickNotesLoading(false);
      }
    }
    void run();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [menuSection, loadQuickNotes, effectiveBranchId]);

  const reloadActiveTab = useCallback(async () => {
    setRefreshing(true);
    try {
      if (menuSection === "quick-notes") {
        const list = await loadQuickNotes();
        setQuickNotes(list);
        setGlobalError(null);
        return;
      }

      const prodRes = await loadProducts();
      setProducts(prodRes.products);
      setCategories(prodRes.categories);
      setTaxCategories(prodRes.taxCategories);
      setTotalProducts(prodRes.total);
      setTotalPages(prodRes.totalPages);

      if (activeTab === "modifiers") {
        const [modRes, catList] = await Promise.all([loadModifiers(), loadAllCatalogProducts()]);
        setModifierGroups(modRes.groups);
        setMaterials(modRes.materials);
        setAllCatalogProducts(catList);
      } else if (activeTab === "bom") {
        const [bomRes, catList] = await Promise.all([loadBom(), loadAllCatalogProducts()]);
        setBomItems(bomRes.items);
        setMaterials(bomRes.materials);
        setAllCatalogProducts(catList);
      } else if (activeTab === "pricing") {
        const prRes = await loadPricingConfig();
        setRegions(prRes.regions);
        setPricingTaxCategories(prRes.taxCategories);
        setTaxRules(prRes.taxRules);
        setPriceBooks(prRes.priceBooks);
        setPricingBranches(prRes.branches);
        setCatalogVariants(prRes.variants);
        const nextTaxDrafts: Record<string, string> = {};
        for (const r of prRes.taxRules) {
          nextTaxDrafts[r.id] = String(Number((r.rate * 100).toFixed(2)));
        }
        setTaxRateDrafts(nextTaxDrafts);
      }
      setGlobalError(null);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Không thể làm mới dữ liệu.");
    } finally {
      setRefreshing(false);
    }
  }, [
    menuSection,
    activeTab,
    loadQuickNotes,
    loadProducts,
    loadModifiers,
    loadAllCatalogProducts,
    loadBom,
    loadPricingConfig,
  ]);

  // --- TAB 1 HANDLERS ---
  async function handleToggle86(
    targetType: "VARIANT" | "MODIFIER_OPTION",
    targetId: string,
    currentAvailable: boolean,
    label: string,
  ) {
    if (busy86Id) return;
    setBusy86Id(targetId);
    setGlobalError(null);
    try {
      const res = await fetch("/api/pos/menu/availability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetType,
          targetId,
          isAvailable: !currentAvailable,
          ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
        }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể cập nhật trạng thái Báo hết món (86)"));
        return;
      }
      await reloadActiveTab();
      setNotice(
        !currentAvailable
          ? `Đã mở bán lại "${label}" trên POS & QR.`
          : `Đã báo hết món (86) "${label}" — đồng bộ tức thì tới POS & QR.`,
      );
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setBusy86Id(null);
    }
  }

  function openCreateProductModal(preset?: { productType?: ProductType }) {
    setCreateMenuOpen(false);
    setEditingProduct(null);
    setProdName("");
    setProdDesc("");
    setProdImageUrl(null);
    setProdCategoryId(categories[0]?.id ?? "__NEW__");
    setProdNewCategory("");
    setProdTaxCategoryId(taxCategories[0]?.id ?? "");
    setProdStation("HOT");
    setProdUnit(preset?.productType === "TIMED_SERVICE" ? "Giờ" : "Phần");
    setProdAllowDecimalQty(false);
    setProdIsOpenPrice(false);
    setProdType(preset?.productType ?? "STANDARD");
    setProdHourlyRate("100000");
    setProdBillingUnitMinutes("15");
    setProdMinChargeMinutes("0");
    setProdRoundingMinutes("15");
    setProdActive(true);
    setDraftVariants([{ key: `v-${Date.now()}`, name: "Mặc định", sku: "", price: "35000" }]);
    setProdFormError(null);
    setProductModalMode("create");
  }

  async function handleCreateCategory(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = newCatName.trim();
    if (!cleanName || savingCategory) return;
    setSavingCategory(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/products", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create_category", name: cleanName }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể tạo nhóm hàng mới"));
        return;
      }
      const data = (await res.json()) as { category?: CategoryOption };
      const createdCat = data.category;
      if (createdCat && newCatParentId) {
        const nextTree = { ...categoryTree, [createdCat.id]: newCatParentId };
        setCategoryTree(nextTree);
        await fetch(withBranchParam("/api/admin/settings"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            upsert: true,
            group: "MENU",
            key: "menu.category_tree",
            name: "Cây phân cấp nhóm thực đơn",
            value: JSON.stringify(nextTree),
            enabled: true,
          }),
        }).catch(() => undefined);
      }
      setCategoryModalOpen(false);
      setNewCatName("");
      setNewCatParentId("");
      await reloadActiveTab();
      setNotice(`Đã tạo nhóm món "${cleanName}".`);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSavingCategory(false);
    }
  }

  function openEditProductModal(product: ProductDto) {
    setEditingProduct(product);
    setProdName(product.name);
    setProdDesc(product.description ?? "");
    setProdImageUrl(product.imageUrl ?? null);
    setProdCategoryId(product.categoryId || categories[0]?.id || "__NEW__");
    setProdNewCategory("");
    setProdTaxCategoryId(product.taxCategoryId || taxCategories[0]?.id || "");
    setProdStation(product.kitchenStation);
    setProdUnit(product.unit?.trim() || "Phần");
    setProdAllowDecimalQty(Boolean(product.allowDecimalQty));
    setProdIsOpenPrice(Boolean(product.isOpenPrice));
    setProdType(product.productType ?? "STANDARD");
    setProdHourlyRate(
      String(product.hourlyRate ?? product.variants[0]?.price ?? 100000),
    );
    setProdBillingUnitMinutes(String(product.billingUnitMinutes ?? 15));
    setProdMinChargeMinutes(String(product.minChargeMinutes ?? 0));
    setProdRoundingMinutes(String(product.roundingMinutes ?? product.billingUnitMinutes ?? 15));
    setProdActive(product.isActive);
    setProdFormError(null);
    setProductModalMode("edit");
  }

  async function handleProductImageUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setProdFormError("Ảnh tối đa 2 MB. Vui lòng chọn ảnh nhẹ hơn.");
      return;
    }
    setUploadingProdImage(true);
    setProdFormError(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/admin/uploads/menu", {
        method: "POST",
        credentials: "include",
        body: formData,
      });
      if (!res.ok) {
        setProdFormError(await extractError(res, "Không thể tải ảnh món ăn lên máy chủ"));
        return;
      }
      const data = (await res.json()) as { imageUrl?: string };
      if (data.imageUrl) {
        setProdImageUrl(data.imageUrl);
      }
    } catch (err) {
      setProdFormError(err instanceof Error ? err.message : "Lỗi kết nối khi tải ảnh.");
    } finally {
      setUploadingProdImage(false);
    }
  }

  async function handleSaveProduct(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!productModalMode || savingProduct) return;

    const trimmedName = prodName.trim();
    if (trimmedName.length < 2) {
      setProdFormError("Tên sản phẩm phải có ít nhất 2 ký tự.");
      return;
    }

    const creatingNewCat = prodCategoryId === "__NEW__" || !prodCategoryId;
    if (creatingNewCat && !prodNewCategory.trim()) {
      setProdFormError("Vui lòng chọn nhóm hàng hoặc nhập tên nhóm hàng mới.");
      return;
    }

    const isTimedProduct = prodType === "TIMED_SERVICE";
    const parsedHourlyRate = Math.round(Number(prodHourlyRate));
    const parsedBillingUnit = Math.floor(Number(prodBillingUnitMinutes));
    const parsedMinCharge = Math.floor(Number(prodMinChargeMinutes));
    const parsedRounding = Math.floor(Number(prodRoundingMinutes));

    if (isTimedProduct) {
      if (!Number.isFinite(parsedHourlyRate) || parsedHourlyRate < 0) {
        setProdFormError("Đơn giá theo giờ phải là số không âm.");
        return;
      }
      if (!Number.isFinite(parsedBillingUnit) || parsedBillingUnit <= 0) {
        setProdFormError("Block tính giờ phải >= 1 phút.");
        return;
      }
      if (!Number.isFinite(parsedMinCharge) || parsedMinCharge < 0) {
        setProdFormError("Thời gian tối thiểu không được âm.");
        return;
      }
      if (!Number.isFinite(parsedRounding) || parsedRounding <= 0) {
        setProdFormError("Bước làm tròn phải >= 1 phút.");
        return;
      }
    }

    setSavingProduct(true);
    setProdFormError(null);
    try {
      if (productModalMode === "create") {
        const parsedVariants = draftVariants.map((row) => {
          const p = Number(row.price);
          return {
            name: row.name.trim() || null,
            sku: row.sku.trim() || undefined,
            price: Number.isFinite(p) && p >= 0 ? p : -1,
            isActive: prodActive,
          };
        });

        if (parsedVariants.length === 0) {
          setProdFormError("Sản phẩm phải có ít nhất 1 biến thể.");
          setSavingProduct(false);
          return;
        }
        if (parsedVariants.some((v) => v.price < 0)) {
          setProdFormError("Giá bán của tất cả biến thể phải là số không âm hợp lệ.");
          setSavingProduct(false);
          return;
        }

        const payload: Record<string, unknown> = {
          name: trimmedName,
          description: prodDesc.trim() || null,
          imageUrl: prodImageUrl,
          unit: prodUnit.trim() || (isTimedProduct ? "Giờ" : "Phần"),
          allowDecimalQty: prodAllowDecimalQty,
          isOpenPrice: prodIsOpenPrice,
          productType: prodType,
          ...(isTimedProduct
            ? {
                hourlyRate: parsedHourlyRate,
                billingUnitMinutes: parsedBillingUnit,
                minChargeMinutes: parsedMinCharge,
                roundingMinutes: parsedRounding,
              }
            : {}),
          station: prodStation,
          isActive: prodActive,
          variants: parsedVariants,
          ...(creatingNewCat
            ? { categoryName: prodNewCategory.trim() }
            : { categoryId: prodCategoryId }),
          ...(prodTaxCategoryId ? { taxCategoryId: prodTaxCategoryId } : {}),
        };

        const res = await fetch("/api/admin/products", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          setProdFormError(await extractError(res, "Không thể tạo sản phẩm mới"));
          return;
        }
        setProductModalMode(null);
        await reloadActiveTab();
        setNotice(`Đã tạo sản phẩm "${trimmedName}" với ${parsedVariants.length} biến thể.`);
      } else if (editingProduct) {
        const payload: Record<string, unknown> = {
          id: editingProduct.id,
          productName: trimmedName,
          description: prodDesc.trim() || null,
          imageUrl: prodImageUrl,
          unit: prodUnit.trim() || (isTimedProduct ? "Giờ" : "Phần"),
          allowDecimalQty: prodAllowDecimalQty,
          isOpenPrice: prodIsOpenPrice,
          productType: prodType,
          ...(isTimedProduct
            ? {
                hourlyRate: parsedHourlyRate,
                billingUnitMinutes: parsedBillingUnit,
                minChargeMinutes: parsedMinCharge,
                roundingMinutes: parsedRounding,
              }
            : {
                hourlyRate: null,
                billingUnitMinutes: null,
                minChargeMinutes: null,
                roundingMinutes: null,
              }),
          station: prodStation,
          isActive: prodActive,
          ...(creatingNewCat && prodNewCategory.trim()
            ? { categoryName: prodNewCategory.trim() }
            : prodCategoryId && prodCategoryId !== "__NEW__"
              ? { categoryId: prodCategoryId }
              : {}),
          ...(prodTaxCategoryId ? { taxCategoryId: prodTaxCategoryId } : {}),
        };

        const res = await fetch("/api/admin/products", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          setProdFormError(await extractError(res, "Không thể cập nhật sản phẩm"));
          return;
        }
        setProductModalMode(null);
        setEditingProduct(null);
        await reloadActiveTab();
        setNotice(`Đã cập nhật sản phẩm "${trimmedName}".`);
      }
    } catch (err) {
      setProdFormError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setSavingProduct(false);
    }
  }

  async function handleConfirmDeleteProduct() {
    if (!deletingProduct || deletingBusy) return;
    setDeletingBusy(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/products", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: deletingProduct.id }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể xóa sản phẩm"));
        return;
      }
      const data = (await res.json()) as { message?: string };
      setDeletingProduct(null);
      await reloadActiveTab();
      setNotice(data.message || `Đã xóa sản phẩm "${deletingProduct.name}".`);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối khi xóa sản phẩm.");
    } finally {
      setDeletingBusy(false);
    }
  }

  async function handleAddVariantSubmit(productId: string) {
    if (savingVariant) return;
    const parsedPrice = Number(newVariantPrice);
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      setGlobalError("Giá bán biến thể phải là số không âm hợp lệ.");
      return;
    }

    setSavingVariant(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/products", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add_variant",
          productId,
          name: newVariantName.trim() || null,
          sku: newVariantSku.trim() || undefined,
          price: parsedPrice,
          ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
        }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể thêm biến thể"));
        return;
      }
      setAddingVariantProductId(null);
      setNewVariantName("");
      setNewVariantSku("");
      setNewVariantPrice("0");
      await reloadActiveTab();
      setNotice("Đã thêm biến thể (Size) mới thành công.");
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setSavingVariant(false);
    }
  }

  async function handleSaveVariantEdit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingVariant || savingVariant) return;
    const parsedPrice = Number(editVarPrice);
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      setGlobalError("Giá bán biến thể không hợp lệ.");
      return;
    }

    setSavingVariant(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/products", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_variant",
          variantId: editingVariant.variant.id,
          name: editVarName.trim() || null,
          sku: editVarSku.trim() || undefined,
          price: parsedPrice,
          isActive: editVarActive,
          ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
        }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể cập nhật biến thể"));
        return;
      }
      setEditingVariant(null);
      await reloadActiveTab();
      setNotice("Đã cập nhật biến thể sản phẩm.");
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setSavingVariant(false);
    }
  }

  async function handleDeleteVariant(variant: ProductVariantDto) {
    if (savingVariant) return;
    setSavingVariant(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/products", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_variant", variantId: variant.id }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể xóa biến thể"));
        return;
      }
      const data = (await res.json()) as { message?: string };
      await reloadActiveTab();
      setNotice(data.message || `Đã gỡ biến thể "${variant.sku}".`);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setSavingVariant(false);
    }
  }

  function exportProductsCsv() {
    const headers = [
      "SKU",
      "Tên sản phẩm",
      "Biến thể",
      "Nhóm hàng",
      "Nhóm thuế",
      "Trạm bếp",
      "Giá bán (VND)",
      "Trạng thái bán",
      "Báo hết (86)",
    ];
    const rows = products.flatMap((p) =>
      p.variants.map((v) => [
        v.sku,
        p.name,
        v.name ?? "",
        p.category.name,
        p.taxCategory.name,
        STATION_LABELS[p.kitchenStation] ?? p.kitchenStation,
        v.price,
        v.isActive ? "Đang bán" : "Tạm dừng",
        v.isAvailable ? "Còn hàng" : "Hết món (86)",
      ]),
    );
    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `thuc-don-bien-the-${getVnDateKey()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${rows.length} dòng biến thể ra tệp CSV.`);
  }

  async function exportProductsExcel() {
    const exportRows = products.flatMap((p) =>
      p.variants.map((v) => ({
        sku: v.sku,
        name: p.name,
        variantName: v.name ?? "",
        categoryName: p.category.name,
        unit: p.unit,
        taxCategoryName: p.taxCategory.name,
        station: STATION_LABELS[p.kitchenStation] ?? p.kitchenStation,
        price: v.price,
        status: v.isActive ? "Đang bán" : "Tạm dừng",
        availability: v.isAvailable ? "Còn hàng" : "Hết món (86)",
      })),
    );
    const bytes = await exportWorkbookBuffer({
      sheetName: "Thực đơn",
      columns: [
        { key: "sku", header: "Mã SKU", width: 16 },
        { key: "name", header: "Tên sản phẩm", width: 26 },
        { key: "variantName", header: "Biến thể", width: 16 },
        { key: "categoryName", header: "Nhóm hàng", width: 18 },
        { key: "unit", header: "ĐVT", width: 10 },
        { key: "taxCategoryName", header: "Thuế", width: 14 },
        { key: "station", header: "Trạm bếp", width: 14 },
        { key: "price", header: "Giá bán (VNĐ)", type: "number", width: 16 },
        { key: "status", header: "Trạng thái bán", width: 14 },
        { key: "availability", header: "Tình trạng", width: 14 },
      ],
      rows: exportRows,
    });
    downloadWorkbookBuffer(`thuc-don-${getVnDateKey()}.xlsx`, bytes);
    setNotice(`Đã xuất ${exportRows.length} dòng thực đơn ra file Excel.`);
  }

  async function handleImportMenuExcel(validRows: MenuExcelRow[]) {
    let createdCount = 0;
    const errors: string[] = [];
    for (let i = 0; i < validRows.length; i += 1) {
      const row = validRows[i]!;
      const res = await fetch("/api/admin/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: row.name.trim(),
          categoryName: row.categoryName?.trim() || "Món chính",
          unit: row.unit?.trim() || "Phần",
          price: Math.max(0, Number(row.price ?? 0)),
          ...(row.sku?.trim() ? { sku: row.sku.trim() } : {}),
          station: row.station || "HOT",
          productType: row.productType || "STANDARD",
        }),
      });
      if (!res.ok) {
        errors.push(`Dòng ${i + 1} (${row.name}): ${await extractError(res, "lỗi lưu món")}`);
      } else {
        createdCount += 1;
      }
    }
    if (createdCount === 0 && errors.length > 0) {
      throw new Error(errors[0]!);
    }
    await reloadActiveTab();
    const msg =
      errors.length > 0
        ? `Đã nhập ${createdCount} món (${errors.length} dòng bỏ qua: ${errors[0]})`
        : `Đã nhập thành công ${createdCount} món từ Excel.`;
    setNotice(msg);
    return { message: msg };
  }

  // --- TAB 2 HANDLERS (MODIFIERS) ---
  function openCreateGroupModal() {
    setEditingGroup(null);
    setGrpProductId(modifierProductFilter || allCatalogProducts[0]?.id || products[0]?.id || "");
    setGrpName("");
    setGrpMin("0");
    setGrpMax("1");
    setGroupModalMode("create");
  }

  function openEditGroupModal(group: ModifierGroupDto) {
    setEditingGroup(group);
    setGrpProductId(group.productId);
    setGrpName(group.name);
    setGrpMin(String(group.minSelect));
    setGrpMax(String(group.maxSelect));
    setGroupModalMode("edit");
  }

  async function handleSaveGroup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!groupModalMode || savingGroup) return;
    const min = Number.parseInt(grpMin, 10);
    const max = Number.parseInt(grpMax, 10);
    if (!grpName.trim()) {
      setGlobalError("Tên nhóm topping không được để trống.");
      return;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max < 1 || min > max) {
      setGlobalError("Giới hạn chọn không hợp lệ (0 <= tối thiểu <= tối đa, tối đa >= 1).");
      return;
    }

    setSavingGroup(true);
    setGlobalError(null);
    try {
      if (groupModalMode === "create") {
        if (!grpProductId) {
          setGlobalError("Vui lòng chọn sản phẩm áp dụng nhóm topping.");
          setSavingGroup(false);
          return;
        }
        const res = await fetch("/api/admin/modifiers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            entity: "group",
            productId: grpProductId,
            name: grpName.trim(),
            minSelect: min,
            maxSelect: max,
          }),
        });
        if (!res.ok) {
          setGlobalError(await extractError(res, "Không thể tạo nhóm topping"));
          return;
        }
        setGroupModalMode(null);
        await reloadActiveTab();
        setNotice(`Đã tạo nhóm topping "${grpName.trim()}".`);
      } else if (editingGroup) {
        const res = await fetch("/api/admin/modifiers", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            entity: "group",
            id: editingGroup.id,
            name: grpName.trim(),
            minSelect: min,
            maxSelect: max,
          }),
        });
        if (!res.ok) {
          setGlobalError(await extractError(res, "Không thể cập nhật nhóm topping"));
          return;
        }
        setGroupModalMode(null);
        setEditingGroup(null);
        await reloadActiveTab();
        setNotice(`Đã cập nhật nhóm topping "${grpName.trim()}".`);
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setSavingGroup(false);
    }
  }

  async function handleDeleteGroup(group: ModifierGroupDto) {
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/modifiers", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entity: "group", id: group.id }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể xóa nhóm topping"));
        return;
      }
      await reloadActiveTab();
      setNotice(`Đã xóa nhóm topping "${group.name}".`);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    }
  }

  function openCreateOptionModal(groupId: string) {
    setEditingOption(null);
    setOptionTargetGroupId(groupId);
    setOptName("");
    setOptExtraPrice("0");
    setOptIsDefault(false);
    setOptIsAvailable(true);
    setOptMaterialId("");
    setOptMaterialAmount("");
    setOptionModalMode("create");
  }

  function openEditOptionModal(option: ModifierOptionDto) {
    setEditingOption(option);
    setOptionTargetGroupId(option.modifierGroupId);
    setOptName(option.name);
    setOptExtraPrice(String(option.extraPrice));
    setOptIsDefault(option.isDefault);
    setOptIsAvailable(option.isAvailable);
    setOptMaterialId(option.materialId ?? "");
    setOptMaterialAmount(option.materialAmount !== null ? String(option.materialAmount) : "");
    setOptionModalMode("edit");
  }

  async function handleSaveOption(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!optionModalMode || savingOption) return;
    const price = Number(optExtraPrice);
    if (!optName.trim()) {
      setGlobalError("Tên tùy chọn topping không được trống.");
      return;
    }
    if (!Number.isFinite(price) || price < 0) {
      setGlobalError("Giá phụ thu phải >= 0.");
      return;
    }
    const hasMat = Boolean(optMaterialId);
    const matAmount = hasMat ? Number(optMaterialAmount) : null;
    if (hasMat && (!Number.isFinite(matAmount) || (matAmount ?? 0) <= 0)) {
      setGlobalError("Khi liên kết nguyên liệu, định lượng trừ kho phải > 0.");
      return;
    }

    setSavingOption(true);
    setGlobalError(null);
    try {
      const payload =
        optionModalMode === "create"
          ? {
              entity: "option",
              modifierGroupId: optionTargetGroupId,
              name: optName.trim(),
              extraPrice: price,
              isDefault: optIsDefault,
              isAvailable: optIsAvailable,
              materialId: hasMat ? optMaterialId : null,
              materialAmount: hasMat ? matAmount : null,
            }
          : {
              entity: "option",
              id: editingOption!.id,
              name: optName.trim(),
              extraPrice: price,
              isDefault: optIsDefault,
              isAvailable: optIsAvailable,
              materialId: hasMat ? optMaterialId : null,
              materialAmount: hasMat ? matAmount : null,
            };

      const res = await fetch("/api/admin/modifiers", {
        method: optionModalMode === "create" ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể lưu tùy chọn topping"));
        return;
      }
      setOptionModalMode(null);
      setEditingOption(null);
      await reloadActiveTab();
      setNotice(`Đã lưu tùy chọn "${optName.trim()}".`);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setSavingOption(false);
    }
  }

  async function handleDeleteOption(option: ModifierOptionDto) {
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/modifiers", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entity: "option", id: option.id }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể xóa tùy chọn topping"));
        return;
      }
      await reloadActiveTab();
      setNotice(`Đã xóa tùy chọn "${option.name}".`);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    }
  }

  // --- TAB 3 HANDLERS (BOM) ---
  const allFlattenedVariants = useMemo(() => {
    const source = allCatalogProducts.length > 0 ? allCatalogProducts : products;
    return source.flatMap((p) =>
      p.variants.map((v) => ({
        id: v.id,
        sku: v.sku,
        name: v.name,
        productName: p.name,
        categoryName: p.category.name,
        isActive: v.isActive,
      })),
    );
  }, [allCatalogProducts, products]);

  const bomCountByVariant = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of bomItems) {
      map.set(item.variantId, (map.get(item.variantId) ?? 0) + 1);
    }
    return map;
  }, [bomItems]);

  const filteredBomVariants = useMemo(() => {
    const q = bomVariantSearch.trim().toLowerCase();
    if (!q) return allFlattenedVariants;
    return allFlattenedVariants.filter((v) =>
      `${v.productName} ${v.name ?? ""} ${v.sku}`.toLowerCase().includes(q),
    );
  }, [allFlattenedVariants, bomVariantSearch]);

  const selectedBomVariant = useMemo(
    () => allFlattenedVariants.find((v) => v.id === selectedBomVariantId) ?? null,
    [allFlattenedVariants, selectedBomVariantId],
  );

  const activeVariantBomLines = useMemo(
    () => bomItems.filter((item) => item.variantId === selectedBomVariantId),
    [bomItems, selectedBomVariantId],
  );

  async function handleAddBomLine(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedBomVariantId || savingBom) return;

    const qty = Number(bomQuantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      setGlobalError("Định lượng (BOM) phải là số lớn hơn 0.");
      return;
    }

    if (bomEntryMode === "material" && !bomMaterialId) {
      setGlobalError("Vui lòng chọn nguyên liệu.");
      return;
    }
    if (bomEntryMode === "childVariant" && !bomChildVariantId) {
      setGlobalError("Vui lòng chọn biến thể con (combo).");
      return;
    }

    setSavingBom(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/bom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          variantId: selectedBomVariantId,
          materialId: bomEntryMode === "material" ? bomMaterialId : null,
          childVariantId: bomEntryMode === "childVariant" ? bomChildVariantId : null,
          quantity: qty,
        }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể thêm dòng định lượng"));
        return;
      }
      setBomQuantity("1");
      await reloadActiveTab();
      setNotice("Đã thêm dòng định lượng (BOM) thành công.");
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setSavingBom(false);
    }
  }

  async function handleDeleteBomLine(bomId: string) {
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/bom", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: bomId }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể xóa dòng định lượng"));
        return;
      }
      await reloadActiveTab();
      setNotice("Đã xóa dòng định lượng (BOM).");
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    }
  }

  // --- TAB 4 HANDLERS (PRICING & TAX) ---
  const selectedPriceBook = useMemo(
    () => priceBooks.find((pb) => pb.id === selectedPriceBookId) ?? null,
    [priceBooks, selectedPriceBookId],
  );

  const globalPriceMap = useMemo(() => {
    const map = new Map<string, number>();
    const hqBook = priceBooks.find((pb) => pb.branchId === null && pb.isActive);
    if (hqBook) {
      for (const e of hqBook.entries) {
        map.set(e.variantId, e.price);
      }
    }
    return map;
  }, [priceBooks]);

  const selectedBookEntryMap = useMemo(() => {
    const map = new Map<string, PriceBookEntryDto>();
    if (selectedPriceBook) {
      for (const e of selectedPriceBook.entries) {
        map.set(e.variantId, e);
      }
    }
    return map;
  }, [selectedPriceBook]);

  const canEditSelectedPriceBook = selectedPriceBook
    ? isHqAdmin || Boolean(user?.branchId && selectedPriceBook.branchId === user.branchId)
    : false;

  const filteredPricingVariants = useMemo(() => {
    const q = priceBookSearch.trim().toLowerCase();
    if (!q) return catalogVariants;
    return catalogVariants.filter((v) =>
      `${v.product.name} ${v.name ?? ""} ${v.sku}`.toLowerCase().includes(q),
    );
  }, [catalogVariants, priceBookSearch]);

  async function handleCreateTaxCategory(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingTax || !newTaxCategoryName.trim()) return;
    setSavingTax(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/pricing-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entity: "tax_category", name: newTaxCategoryName.trim() }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể tạo nhóm thuế"));
        return;
      }
      setNewTaxCategoryName("");
      await reloadActiveTab();
      setNotice("Đã tạo nhóm thuế mới.");
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setSavingTax(false);
    }
  }

  async function handleUpsertTaxRule(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingTax || !newTaxRuleRegionId || !newTaxRuleCatId) return;
    const pct = Number(newTaxRulePct);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      setGlobalError("Thuế suất phải nằm trong khoảng 0% đến 100%.");
      return;
    }
    setSavingTax(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/pricing-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entity: "tax_rule",
          regionId: newTaxRuleRegionId,
          taxCategoryId: newTaxRuleCatId,
          rate: Number((pct / 100).toFixed(4)),
        }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể lưu quy tắc thuế"));
        return;
      }
      await reloadActiveTab();
      setNotice("Đã lưu biểu thuế suất (TaxRule).");
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setSavingTax(false);
    }
  }

  async function handleSaveInlineTaxRule(rule: TaxRuleDto) {
    const rawPct = taxRateDrafts[rule.id];
    const pct = Number(rawPct);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      setGlobalError("Thuế suất phải nằm trong khoảng 0% đến 100%.");
      return;
    }
    setSavingTax(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/pricing-config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entity: "tax_rule",
          id: rule.id,
          rate: Number((pct / 100).toFixed(4)),
        }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể cập nhật thuế suất"));
        return;
      }
      await reloadActiveTab();
      setNotice(`Đã cập nhật thuế suất ${rule.region.name} · ${rule.taxCategory.name} thành ${pct}%.`);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setSavingTax(false);
    }
  }

  async function handleCreatePriceBook(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingPriceBook || newPriceBookName.trim().length < 2) {
      setGlobalError("Tên bảng giá tối thiểu 2 ký tự.");
      return;
    }
    setSavingPriceBook(true);
    setGlobalError(null);
    try {
      const targetBranchId = isHqAdmin
        ? newPriceBookBranchId || null
        : (user?.branchId ?? effectiveBranchId ?? null);

      const res = await fetch("/api/admin/pricing-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entity: "price_book",
          name: newPriceBookName.trim(),
          branchId: targetBranchId,
          isActive: true,
        }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể tạo bảng giá mới"));
        return;
      }
      const created = (await res.json()) as { priceBook?: PriceBookDto };
      setShowCreatePriceBook(false);
      setNewPriceBookName("");
      await reloadActiveTab();
      if (created.priceBook?.id) {
        setSelectedPriceBookId(created.priceBook.id);
      }
      setNotice("Đã tạo bảng giá mới thành công.");
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setSavingPriceBook(false);
    }
  }

  async function handleSavePriceBookEntry(variantId: string) {
    if (!selectedPriceBook || savingPriceEntryId) return;
    const draftKey = `${selectedPriceBook.id}:${variantId}`;
    const existingEntry = selectedBookEntryMap.get(variantId);
    const rawVal =
      priceEntryDrafts[draftKey] ??
      String(existingEntry?.price ?? globalPriceMap.get(variantId) ?? 0);
    const parsedPrice = Number(rawVal);
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      setGlobalError("Giá bán phải là số không âm hợp lệ.");
      return;
    }

    setSavingPriceEntryId(variantId);
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/pricing-config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entity: "price_book_entry",
          priceBookId: selectedPriceBook.id,
          variantId,
          price: parsedPrice,
        }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể lưu giá bán"));
        return;
      }
      await reloadActiveTab();
      setNotice(`Đã cập nhật giá bán thành ${formatVnd(parsedPrice)}.`);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setSavingPriceEntryId(null);
    }
  }

  async function handleDeletePriceBookEntry(entry: PriceBookEntryDto) {
    if (savingPriceEntryId) return;
    setSavingPriceEntryId(entry.variantId);
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/pricing-config", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entity: "price_book_entry", id: entry.id }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể gỡ giá ghi đè chi nhánh"));
        return;
      }
      await reloadActiveTab();
      setNotice("Đã gỡ giá ghi đè chi nhánh (tự động áp dụng lại giá HQ).");
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setSavingPriceEntryId(null);
    }
  }

  // --- SECTION 2 HANDLERS (QUICK NOTES - G8) ---
  const filteredQuickNotes = useMemo(() => {
    const q = qnSearch.trim().toLowerCase();
    return quickNotes.filter((item) => {
      if (qnStatusFilter === "active" && !item.isActive) return false;
      if (qnStatusFilter === "inactive" && item.isActive) return false;
      if (qnCategoryFilter === "GLOBAL" && item.categoryId !== null) return false;
      if (qnCategoryFilter && qnCategoryFilter !== "GLOBAL" && item.categoryId !== qnCategoryFilter) {
        return false;
      }
      if (!q) return true;
      return `${item.label} ${item.category?.name ?? "Tất cả danh mục"} ${item.branch?.name ?? "Toàn hệ thống"}`
        .toLowerCase()
        .includes(q);
    });
  }, [quickNotes, qnSearch, qnCategoryFilter, qnStatusFilter]);

  function openCreateQuickNoteModal() {
    setEditingQuickNote(null);
    setQnLabel("");
    setQnCategoryId(
      qnCategoryFilter && qnCategoryFilter !== "GLOBAL" ? qnCategoryFilter : "",
    );
    const maxSort = quickNotes.reduce((max, n) => Math.max(max, n.sortOrder), -1);
    setQnSortOrder(String(Math.min(10000, maxSort + 1)));
    setQnIsActive(true);
    setQnIsGlobalScope(isHqAdmin);
    setQnFormError(null);
    setQnModalMode("create");
  }

  function openEditQuickNoteModal(item: QuickNoteDto) {
    setEditingQuickNote(item);
    setQnLabel(item.label);
    setQnCategoryId(item.categoryId ?? "");
    setQnSortOrder(String(item.sortOrder));
    setQnIsActive(item.isActive);
    setQnIsGlobalScope(item.branchId === null);
    setQnFormError(null);
    setQnModalMode("edit");
  }

  async function handleSaveQuickNote(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!qnModalMode || qnSaving) return;

    const cleanLabel = qnLabel.trim();
    const parsedSort = Number.parseInt(qnSortOrder, 10);
    if (!cleanLabel) {
      setQnFormError("Nội dung ghi chú nhanh không được để trống.");
      return;
    }
    if (!Number.isFinite(parsedSort) || parsedSort < 0 || parsedSort > 10000) {
      setQnFormError("Thứ tự hiển thị phải là số nguyên từ 0 đến 10.000.");
      return;
    }

    setQnSaving(true);
    setQnFormError(null);
    try {
      if (qnModalMode === "create") {
        const targetBranchId = isHqAdmin
          ? qnIsGlobalScope
            ? null
            : effectiveBranchId
          : (user?.branchId ?? effectiveBranchId ?? null);

        const res = await fetch("/api/admin/quick-notes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            branchId: targetBranchId,
            categoryId: qnCategoryId || null,
            label: cleanLabel,
            sortOrder: parsedSort,
            isActive: qnIsActive,
          }),
        });
        if (!res.ok) {
          setQnFormError(await extractError(res, "Không thể tạo ghi chú nhanh"));
          return;
        }
        setQnModalMode(null);
        const list = await loadQuickNotes();
        setQuickNotes(list);
        setNotice(`Đã thêm ghi chú nhanh "${cleanLabel}".`);
      } else if (editingQuickNote) {
        const res = await fetch("/api/admin/quick-notes", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: editingQuickNote.id,
            categoryId: qnCategoryId || null,
            label: cleanLabel,
            sortOrder: parsedSort,
            isActive: qnIsActive,
          }),
        });
        if (!res.ok) {
          setQnFormError(await extractError(res, "Không thể cập nhật ghi chú nhanh"));
          return;
        }
        setQnModalMode(null);
        setEditingQuickNote(null);
        const list = await loadQuickNotes();
        setQuickNotes(list);
        setNotice(`Đã cập nhật ghi chú nhanh "${cleanLabel}".`);
      }
    } catch (err) {
      setQnFormError(err instanceof Error ? err.message : "Lỗi kết nối máy chủ.");
    } finally {
      setQnSaving(false);
    }
  }

  async function handleToggleQuickNoteActive(item: QuickNoteDto) {
    if (qnBusyId) return;
    setQnBusyId(item.id);
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/quick-notes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, isActive: !item.isActive }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể thay đổi trạng thái ghi chú nhanh"));
        return;
      }
      const list = await loadQuickNotes();
      setQuickNotes(list);
      setNotice(
        !item.isActive
          ? `Đã bật ghi chú nhanh "${item.label}".`
          : `Đã ẩn ghi chú nhanh "${item.label}".`,
      );
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setQnBusyId(null);
    }
  }

  async function handleMoveQuickNote(item: QuickNoteDto, direction: "up" | "down") {
    if (qnBusyId) return;
    const idx = filteredQuickNotes.findIndex((n) => n.id === item.id);
    const neighborIdx = direction === "up" ? idx - 1 : idx + 1;
    if (idx < 0 || neighborIdx < 0 || neighborIdx >= filteredQuickNotes.length) return;

    const neighbor = filteredQuickNotes[neighborIdx]!;
    const canEditNeighbor = isHqAdmin || neighbor.branchId !== null;
    const nextItemSort =
      item.sortOrder === neighbor.sortOrder
        ? direction === "up"
          ? Math.max(0, item.sortOrder - 1)
          : Math.min(10000, item.sortOrder + 1)
        : neighbor.sortOrder;
    const nextNeighborSort =
      item.sortOrder === neighbor.sortOrder ? item.sortOrder : item.sortOrder;

    setQnBusyId(item.id);
    setGlobalError(null);
    try {
      const updates: Array<Promise<Response>> = [
        fetch("/api/admin/quick-notes", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: item.id, sortOrder: nextItemSort }),
        }),
      ];
      if (canEditNeighbor && item.sortOrder !== neighbor.sortOrder) {
        updates.push(
          fetch("/api/admin/quick-notes", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: neighbor.id, sortOrder: nextNeighborSort }),
          }),
        );
      }

      const responses = await Promise.all(updates);
      const failed = responses.find((r) => !r.ok);
      if (failed) {
        setGlobalError(await extractError(failed, "Không thể sắp xếp thứ tự ghi chú nhanh"));
        return;
      }
      const list = await loadQuickNotes();
      setQuickNotes(list);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setQnBusyId(null);
    }
  }

  async function handleConfirmDeleteQuickNote() {
    if (!deletingQuickNote || qnBusyId) return;
    setQnBusyId(deletingQuickNote.id);
    setGlobalError(null);
    try {
      const res = await fetch("/api/admin/quick-notes", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: deletingQuickNote.id }),
      });
      if (!res.ok) {
        setGlobalError(await extractError(res, "Không thể xóa ghi chú nhanh"));
        return;
      }
      const removedLabel = deletingQuickNote.label;
      setDeletingQuickNote(null);
      const list = await loadQuickNotes();
      setQuickNotes(list);
      setNotice(`Đã xóa ghi chú nhanh "${removedLabel}".`);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setQnBusyId(null);
    }
  }

  const totalVariantsOnPage = useMemo(
    () => products.reduce((sum, p) => sum + p.variants.length, 0),
    [products],
  );
  const unavailableCountOnPage = useMemo(
    () => products.reduce((sum, p) => sum + p.variants.filter((v) => !v.isAvailable).length, 0),
    [products],
  );

  const filteredProducts = useMemo(() => {
    const skuQ = skuAdvFilter.trim().toLowerCase();
    return products.filter((p) => {
      if (stationFilter && p.kitchenStation !== stationFilter) return false;
      if (productTypeFilter === "PROCESSED") {
        if (!p.variants.some((v) => (v.bomItems?.length ?? 0) > 0)) return false;
      } else if (productTypeFilter && (p.productType ?? "STANDARD") !== productTypeFilter) {
        return false;
      }
      if (stock86Filter === "out86" && !p.variants.some((v) => !v.isAvailable)) return false;
      if (stock86Filter === "available" && p.variants.every((v) => !v.isAvailable)) return false;
      if (skuQ) {
        const hit =
          p.name.toLowerCase().includes(skuQ) ||
          (p.unit ?? "").toLowerCase().includes(skuQ) ||
          p.variants.some(
            (v) =>
              v.sku.toLowerCase().includes(skuQ) || (v.name ?? "").toLowerCase().includes(skuQ),
          );
        if (!hit) return false;
      }
      return true;
    });
  }, [productTypeFilter, products, skuAdvFilter, stationFilter, stock86Filter]);

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === selectedProductId) ?? null,
    [products, selectedProductId],
  );

  const activeProductFilterCount =
    (categoryFilter ? 1 : 0) +
    (statusFilter ? 1 : 0) +
    (productTypeFilter ? 1 : 0) +
    (stationFilter ? 1 : 0) +
    (stock86Filter ? 1 : 0) +
    (skuAdvFilter.trim() ? 1 : 0);

  const productColumns: KiotColumnDef<ProductDto>[] = useMemo(
    () => [
      {
        key: "name",
        label: "Tên món / Hàng hóa",
        hideable: false,
        render: (p) => (
          <div className="flex items-center gap-2.5 min-w-[200px]">
            <div className="h-9 w-9 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
              {p.imageUrl ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={p.imageUrl}
                  alt={p.name}
                  loading="lazy"
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-slate-400">
                  <ImagePlus size={14} />
                </div>
              )}
            </div>
            <div className="min-w-0">
              <div className="font-bold text-slate-900 truncate">{p.name}</div>
              <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-500">
                <span>{p.variants.length} size</span>
                <span>· {p.unit || "Phần"}</span>
                {p.productType === "COMBO" && (
                  <span className="rounded bg-blue-50 px-1 font-bold text-[#0066cc]">Combo</span>
                )}
                {p.productType === "TIMED_SERVICE" && (
                  <span className="rounded bg-teal-50 px-1 font-bold text-teal-800">Tính giờ</span>
                )}
                {p.isOpenPrice && (
                  <span className="rounded bg-purple-50 px-1 font-bold text-purple-700">
                    Thời giá
                  </span>
                )}
              </div>
            </div>
          </div>
        ),
      },
      {
        key: "sku",
        label: "Mã hàng / SKU",
        render: (p) => (
          <div className="font-mono text-xs text-slate-700">
            {p.variants[0]?.sku ?? "—"}
            {p.variants.length > 1 && (
              <span className="ml-1 text-[10px] text-slate-400">+{p.variants.length - 1}</span>
            )}
          </div>
        ),
      },
      {
        key: "category",
        label: "Nhóm hàng",
        render: (p) => (
          <span className="rounded bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-[#0066cc]">
            {p.category.name}
          </span>
        ),
      },
      {
        key: "kitchenStation",
        label: "Trạm bếp",
        render: (p) => (
          <span className="text-xs font-semibold text-slate-700">
            {STATION_LABELS[p.kitchenStation] ?? p.kitchenStation}
          </span>
        ),
      },
      {
        key: "price",
        label: "Giá bán",
        align: "right",
        render: (p) => {
          const prices = p.variants.map((v) => v.price);
          const minPrice = prices.length ? Math.min(...prices) : 0;
          const maxPrice = prices.length ? Math.max(...prices) : 0;
          return (
            <div className="font-bold tabular-nums text-[#0066cc]">
              {p.productType === "TIMED_SERVICE"
                ? `${formatVnd(p.hourlyRate ?? minPrice)}/g`
                : minPrice === maxPrice
                  ? formatVnd(minPrice)
                  : `${formatVnd(minPrice)} – ${formatVnd(maxPrice)}`}
            </div>
          );
        },
      },
      {
        key: "availability",
        label: "Báo hết (86)",
        render: (p) => {
          const v0 = p.variants[0];
          const allOut = p.variants.length > 0 && p.variants.every((v) => !v.isAvailable);
          const someOut = p.variants.some((v) => !v.isAvailable);
          return (
            <button
              type="button"
              disabled={!v0 || busy86Id === v0.id}
              onClick={(e) => {
                e.stopPropagation();
                if (!v0) return;
                void handleToggle86("VARIANT", v0.id, v0.isAvailable, p.name);
              }}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-bold transition ${
                allOut
                  ? "bg-rose-600 text-white hover:bg-rose-700"
                  : someOut
                    ? "bg-amber-100 text-amber-800 hover:bg-amber-200"
                    : "bg-emerald-100 text-emerald-800 hover:bg-emerald-200"
              }`}
            >
              {allOut ? "Hết (86)" : someOut ? "Hết 1 phần" : "Còn hàng"}
            </button>
          );
        },
      },
      {
        key: "isActive",
        label: "Trạng thái",
        render: (p) => (
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
              p.isActive ? "bg-emerald-50 text-emerald-700" : "bg-amber-100 text-amber-800"
            }`}
          >
            {p.isActive ? "Đang bán" : "Tạm dừng"}
          </span>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [busy86Id],
  );

  return (
    <AppShell
      title="Trung tâm Thực đơn & Master Data"
      subtitle="Quản lý danh mục món ăn đa biến thể, nhóm Topping, định lượng NVL (BOM), bảng giá, biểu thuế và ghi chú nhanh 1 chạm."
      right={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void reloadActiveTab()}
            disabled={refreshing}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
            title="Làm mới dữ liệu"
            aria-label="Làm mới dữ liệu thực đơn"
          >
            <RefreshCw size={16} className={refreshing ? "animate-spin" : ""} />
          </button>
          {activeTab === "quick-notes" ? (
            <button
              type="button"
              onClick={openCreateQuickNoteModal}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#0066cc] px-3.5 text-xs font-bold text-white hover:bg-[#0052a3]"
            >
              <Plus size={16} />
              Thêm ghi chú nhanh
            </button>
          ) : (
            activeTab === "products" && (
              <>
                <button
                  type="button"
                  onClick={exportProductsCsv}
                  disabled={products.length === 0}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
                >
                  <Download size={14} />
                  Xuất CSV
                </button>
                <button
                  type="button"
                  onClick={() => void exportProductsExcel()}
                  disabled={products.length === 0}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-50"
                >
                  <Download size={14} />
                  Xuất Excel
                </button>
                <button
                  type="button"
                  onClick={() => setImportExcelOpen(true)}
                  disabled={!isHqAdmin}
                  title={
                    isHqAdmin
                      ? "Nhập danh sách món từ file Excel"
                      : "Chỉ Quản trị HQ (ADMIN) mới được nhập món toàn hệ thống"
                  }
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Upload size={14} />
                  Nhập Excel
                </button>
                {isHqAdmin && (
                  <button
                    type="button"
                    onClick={() => setCategoryModalOpen(true)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                  >
                    <FolderPlus size={14} />
                    Tạo nhóm món
                  </button>
                )}
                <div className="relative">
                  <div className="inline-flex overflow-hidden rounded-lg bg-[#0066cc] shadow-2xs">
                    <button
                      type="button"
                      onClick={() => openCreateProductModal({ productType: "STANDARD" })}
                      disabled={!isHqAdmin}
                      title={
                        isHqAdmin
                          ? "Thêm món mới"
                          : "Chỉ Quản trị HQ (ADMIN) mới được thêm sản phẩm toàn hệ thống"
                      }
                      className="inline-flex h-9 items-center gap-1.5 px-3.5 text-xs font-bold text-white hover:bg-[#0052a3] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Plus size={15} />
                      Món mới
                    </button>
                    {isHqAdmin && (
                      <button
                        type="button"
                        aria-label="Chọn loại món mới"
                        onClick={() => setCreateMenuOpen((prev) => !prev)}
                        className="inline-flex h-9 items-center border-l border-white/25 px-2 text-white hover:bg-[#0052a3]"
                      >
                        <ChevronDown size={14} />
                      </button>
                    )}
                  </div>
                  {createMenuOpen && (
                    <div className="absolute right-0 z-40 mt-1.5 w-56 rounded-xl border border-slate-200 bg-white py-1 text-xs shadow-lg">
                      <button
                        type="button"
                        onClick={() => openCreateProductModal({ productType: "STANDARD" })}
                        className="flex w-full items-center justify-between px-3 py-2 text-left font-semibold text-slate-700 hover:bg-blue-50 hover:text-[#0066cc]"
                      >
                        <span>1. Hàng hóa (Món thường)</span>
                        <Package size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCreateMenuOpen(false);
                          openCreateProductModal({ productType: "STANDARD" });
                          setProdDesc("Món chế biến theo định lượng BOM");
                        }}
                        className="flex w-full items-center justify-between px-3 py-2 text-left font-semibold text-slate-700 hover:bg-blue-50 hover:text-[#0066cc]"
                      >
                        <span>2. Món chế biến (BOM)</span>
                        <FlaskConical size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => openCreateProductModal({ productType: "COMBO" })}
                        className="flex w-full items-center justify-between px-3 py-2 text-left font-semibold text-slate-700 hover:bg-blue-50 hover:text-[#0066cc]"
                      >
                        <span>3. Combo / Đóng gói</span>
                        <Layers size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => openCreateProductModal({ productType: "TIMED_SERVICE" })}
                        className="flex w-full items-center justify-between px-3 py-2 text-left font-semibold text-slate-700 hover:bg-blue-50 hover:text-[#0066cc]"
                      >
                        <span>4. Dịch vụ tính giờ</span>
                        <Clock3 size={13} />
                      </button>
                    </div>
                  )}
                </div>
              </>
            )
          )}
        </div>
      }
    >
      <Suspense fallback={null}>
        <MenuSearchParamsSync onSync={handleSearchParamsSync} />
      </Suspense>
      <div className="space-y-4">
        {/* Unified 5-Tab Bar (KiotViet standard — replaces double menuSection + activeTab switch) */}
        <div
          role="tablist"
          aria-label="Phân hệ dữ liệu gốc thực đơn"
          className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xs"
        >
          {(
            [
              { id: "products", label: "Thực đơn", icon: Package },
              { id: "modifiers", label: "Topping / Modifiers", icon: SlidersHorizontal },
              { id: "bom", label: "Định lượng BOM", icon: FlaskConical },
              { id: "pricing", label: "Bảng giá & Thuế", icon: Tag },
              { id: "quick-notes", label: "Ghi chú nhanh", icon: MessageSquareText },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
                  active
                    ? "bg-[#0066cc] text-white shadow-2xs"
                    : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <Icon size={15} />
                {tab.label}
                {tab.id === "quick-notes" && quickNotes.length > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-black tabular-nums ${
                      active ? "bg-white/20 text-white" : "bg-slate-100 text-slate-700"
                    }`}
                  >
                    {quickNotes.length}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Single-Branch Manager Read-Only Notice */}
        {menuSection === "menu" && isBranchManager && activeTab !== "pricing" && (
          <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900">
            <Lock size={16} className="mt-0.5 shrink-0 text-amber-700" />
            <div>
              Danh mục sản phẩm, nhóm topping và định lượng (BOM) toàn hệ thống thuộc quyền{" "}
              <strong className="font-black">Quản trị HQ (ADMIN)</strong>. Quản lý chi nhánh có thể
              bật/tắt <strong className="font-black">Báo hết món (86)</strong> ngay tại đây hoặc tùy
              chỉnh giá bán riêng cho chi nhánh ở tab{" "}
              <button
                type="button"
                onClick={() => setActiveTab("pricing")}
                className="underline hover:text-[#0066cc]"
              >
                Bảng giá & Thuế
              </button>
              .
            </div>
          </div>
        )}

        {globalError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800"
          >
            <div className="flex items-center gap-2">
              <AlertCircle size={18} className="shrink-0" />
              <span>{globalError}</span>
            </div>
            <button
              type="button"
              onClick={() => setGlobalError(null)}
              className="rounded p-1 text-rose-700 hover:bg-rose-100"
              aria-label="Đóng cảnh báo lỗi"
            >
              <X size={16} />
            </button>
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="flex items-center justify-between rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-semibold text-[#0066cc]"
          >
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Đóng thông báo"
              className="rounded p-1 text-[#0066cc] hover:bg-blue-100"
            >
              <X size={16} />
            </button>
          </div>
        )}

        {/* ==================== SECTION 2: QUICK NOTES (G8) ==================== */}
        {menuSection === "quick-notes" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs shadow-2xs">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                <span>
                  <span className="text-slate-500">Tổng ghi chú:</span>{" "}
                  <strong className="text-slate-900">{quickNotes.length}</strong>
                </span>
                <span>
                  <span className="text-slate-500">Đang hiển thị POS &amp; QR:</span>{" "}
                  <strong className="text-emerald-700">
                    {quickNotes.filter((n) => n.isActive).length}
                  </strong>
                </span>
                <span>
                  <span className="text-slate-500">Dùng chung mọi nhóm:</span>{" "}
                  <strong className="text-[#0066cc]">
                    {quickNotes.filter((n) => n.categoryId === null).length}
                  </strong>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-400">Mẫu nhanh:</span>
                {["Không hành", "Ít đá", "Ít đường", "Không cay", "Để riêng nước dùng"].map(
                  (preset) => {
                    const exists = quickNotes.some(
                      (n) => n.label.trim().toLowerCase() === preset.toLowerCase(),
                    );
                    return (
                      <button
                        key={preset}
                        type="button"
                        disabled={exists}
                        onClick={() => {
                          setEditingQuickNote(null);
                          setQnLabel(preset);
                          setQnCategoryId("");
                          setQnSortOrder(String(quickNotes.length + 1));
                          setQnIsActive(true);
                          setQnIsGlobalScope(isHqAdmin);
                          setQnFormError(null);
                          setQnModalMode("create");
                        }}
                        className={`rounded-full px-2 py-0.5 text-[11px] font-bold transition ${
                          exists
                            ? "bg-emerald-50 text-emerald-700 opacity-70"
                            : "bg-slate-100 text-slate-700 hover:bg-blue-50 hover:text-[#0066cc]"
                        }`}
                      >
                        {exists ? `✓ ${preset}` : `+ ${preset}`}
                      </button>
                    );
                  },
                )}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
                <div className="relative flex-1">
                  <Search
                    size={16}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                  />
                  <input
                    type="search"
                    value={qnSearch}
                    onChange={(e) => setQnSearch(e.target.value)}
                    placeholder="Tìm nội dung ghi chú nhanh (VD: Không hành, Ít đá, Ít cay...)"
                    className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <select
                    aria-label="Lọc theo danh mục áp dụng"
                    value={qnCategoryFilter}
                    onChange={(e) => setQnCategoryFilter(e.target.value)}
                    className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800 outline-none focus:border-[#0066cc]"
                  >
                    <option value="">Tất cả danh mục</option>
                    <option value="GLOBAL">Chỉ ghi chú dùng chung mọi danh mục</option>
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        Danh mục: {cat.name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Lọc theo trạng thái bật/tắt"
                    value={qnStatusFilter}
                    onChange={(e) =>
                      setQnStatusFilter(e.target.value as "" | "active" | "inactive")
                    }
                    className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800 outline-none focus:border-[#0066cc]"
                  >
                    <option value="">Tất cả trạng thái</option>
                    <option value="active">Đang bật</option>
                    <option value="inactive">Đang ẩn</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-sm">
                  <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                    <tr>
                      <th className="whitespace-nowrap px-4 py-3 font-black">Thứ tự</th>
                      <th className="whitespace-nowrap px-4 py-3 font-black">
                        Nội dung ghi chú (Chip 1 chạm)
                      </th>
                      <th className="whitespace-nowrap px-4 py-3 font-black">Danh mục áp dụng</th>
                      <th className="whitespace-nowrap px-4 py-3 font-black">Phạm vi</th>
                      <th className="whitespace-nowrap px-4 py-3 font-black">Trạng thái</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-black">
                        Thao tác
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {quickNotesLoading ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-12 text-center text-slate-600">
                          <span className="inline-flex items-center gap-2 font-semibold">
                            <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                            Đang tải danh sách ghi chú nhanh...
                          </span>
                        </td>
                      </tr>
                    ) : filteredQuickNotes.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="px-4 py-12 text-center text-sm font-semibold text-slate-600"
                        >
                          Chưa có ghi chú nhanh nào. Nhấn &quot;Thêm ghi chú nhanh&quot; để tạo
                          phím bấm 1 chạm cho thu ngân & bếp.
                        </td>
                      </tr>
                    ) : (
                      filteredQuickNotes.map((item, idx) => {
                        const canEdit = isHqAdmin || item.branchId !== null;
                        const isBusy = qnBusyId === item.id;
                        return (
                          <tr key={item.id} className="hover:bg-blue-50/30">
                            <td className="whitespace-nowrap px-4 py-3">
                              <div className="inline-flex items-center gap-1">
                                <span className="inline-flex h-7 min-w-8 items-center justify-center rounded bg-slate-100 px-2 font-mono text-xs font-black text-slate-700">
                                  {item.sortOrder}
                                </span>
                                {canEdit && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={isBusy || idx === 0}
                                      onClick={() => void handleMoveQuickNote(item, "up")}
                                      title="Đưa lên trước"
                                      aria-label="Đưa lên trước"
                                      className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-35"
                                    >
                                      <ArrowUp size={12} />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isBusy || idx === filteredQuickNotes.length - 1}
                                      onClick={() => void handleMoveQuickNote(item, "down")}
                                      title="Đưa xuống sau"
                                      aria-label="Đưa xuống sau"
                                      className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-[#0066cc] disabled:opacity-35"
                                    >
                                      <ArrowDown size={12} />
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>

                            <td className="px-4 py-3">
                              <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-bold text-[#0066cc]">
                                <MessageSquareText size={12} />
                                {item.label}
                              </span>
                            </td>

                            <td className="whitespace-nowrap px-4 py-3 text-xs font-bold text-slate-700">
                              {item.category ? (
                                <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-800">
                                  {item.category.name}
                                </span>
                              ) : (
                                <span className="rounded bg-indigo-50 px-2 py-0.5 text-indigo-700">
                                  Tất cả danh mục
                                </span>
                              )}
                            </td>

                            <td className="whitespace-nowrap px-4 py-3 text-xs font-semibold text-slate-600">
                              {item.branch ? item.branch.name : "Toàn hệ thống (HQ)"}
                            </td>

                            <td className="whitespace-nowrap px-4 py-3">
                              <button
                                type="button"
                                disabled={!canEdit || isBusy}
                                onClick={() => void handleToggleQuickNoteActive(item)}
                                title={
                                  canEdit
                                    ? "Nhấn để bật/ẩn ghi chú nhanh"
                                    : "Chỉ ADMIN mới chỉnh sửa ghi chú toàn hệ thống"
                                }
                                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-bold transition disabled:opacity-50 ${
                                  item.isActive
                                    ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200"
                                    : "bg-slate-200 text-slate-700 hover:bg-slate-300"
                                }`}
                              >
                                {isBusy ? (
                                  <Loader2 size={12} className="animate-spin" />
                                ) : item.isActive ? (
                                  <CheckCircle2 size={12} />
                                ) : (
                                  <Ban size={12} />
                                )}
                                {item.isActive ? "Đang bật" : "Đang ẩn"}
                              </button>
                            </td>

                            <td className="whitespace-nowrap px-4 py-3 text-right">
                              {canEdit ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => openEditQuickNoteModal(item)}
                                    title="Sửa ghi chú nhanh"
                                    className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                                  >
                                    <Pencil size={13} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setDeletingQuickNote(item)}
                                    title="Xóa ghi chú nhanh"
                                    className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-rose-700 hover:border-rose-300 hover:bg-rose-50"
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                </div>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-400">
                                  <Lock size={12} />
                                  Chỉ HQ
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ==================== TAB 1: PRODUCTS & VARIANTS (KIOT FLAT WORKSPACE + DRAWER) ==================== */}
        {menuSection === "menu" && activeTab === "products" && (
          <KiotWorkspaceLayout<ProductDto>
            storageKey="admin_menu_products"
            defaultDensity="compact"
            summaryStrip={
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                  <span>
                    <span className="text-slate-500">Tổng mặt hàng:</span>{" "}
                    <strong className="text-slate-900">{totalProducts}</strong>
                  </span>
                  <span>
                    <span className="text-slate-500">Biến thể trên trang:</span>{" "}
                    <strong className="text-[#0066cc]">{totalVariantsOnPage}</strong>
                  </span>
                  <span>
                    <span className="text-slate-500">Đang báo hết (86):</span>{" "}
                    <strong
                      className={unavailableCountOnPage > 0 ? "text-rose-700" : "text-emerald-700"}
                    >
                      {unavailableCountOnPage}
                    </strong>
                  </span>
                </div>
                {isHqAdmin && (
                  <button
                    type="button"
                    onClick={() => setCategoryModalOpen(true)}
                    className="inline-flex items-center gap-1 font-bold text-[#0066cc] hover:underline"
                  >
                    <FolderPlus size={13} /> Tạo nhóm món
                  </button>
                )}
              </div>
            }
            filters={
              <div className="space-y-3">
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-xs font-bold text-slate-700">Nhóm hàng</label>
                    {isHqAdmin && (
                      <button
                        type="button"
                        onClick={() => setCategoryModalOpen(true)}
                        className="text-[11px] font-bold text-[#0066cc] hover:underline"
                      >
                        + Nhóm
                      </button>
                    )}
                  </div>
                  <select
                    value={categoryFilter}
                    aria-label="Lọc nhóm hàng"
                    onChange={(event) => {
                      setCategoryFilter(event.target.value);
                      setPage(1);
                    }}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
                  >
                    <option value="">Tất cả nhóm hàng</option>
                    {categories.map((cat) => {
                      const parentName = categoryTree[cat.id]
                        ? categories.find((c) => c.id === categoryTree[cat.id])?.name
                        : null;
                      return (
                        <option key={cat.id} value={cat.id}>
                          {parentName ? `↳ ${cat.name} (${parentName})` : cat.name}
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Loại thực đơn</label>
                  <select
                    value={productTypeFilter}
                    onChange={(e) =>
                      setProductTypeFilter(
                        e.target.value as "" | "STANDARD" | "COMBO" | "TIMED_SERVICE" | "PROCESSED",
                      )
                    }
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
                  >
                    <option value="">Tất cả loại món</option>
                    <option value="STANDARD">Hàng hóa (Món thường)</option>
                    <option value="PROCESSED">Món chế biến (có BOM)</option>
                    <option value="COMBO">Combo / Đóng gói</option>
                    <option value="TIMED_SERVICE">Dịch vụ tính giờ</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Trạm chế biến</label>
                  <select
                    value={stationFilter}
                    onChange={(e) => setStationFilter(e.target.value as "" | KitchenStation)}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
                  >
                    <option value="">Tất cả bếp / bar</option>
                    <option value="HOT">Bếp nóng</option>
                    <option value="COLD">Bếp lạnh</option>
                    <option value="BAR">Quầy bar</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Tình trạng (86)</label>
                  <select
                    value={stock86Filter}
                    onChange={(e) =>
                      setStock86Filter(e.target.value as "" | "available" | "out86")
                    }
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
                  >
                    <option value="">Tất cả</option>
                    <option value="available">Còn hàng trên POS</option>
                    <option value="out86">Đang báo hết (86)</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Kinh doanh</label>
                  <select
                    value={statusFilter}
                    aria-label="Lọc trạng thái kinh doanh"
                    onChange={(event) => {
                      setStatusFilter(event.target.value as "" | "active" | "inactive");
                      setPage(1);
                    }}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800 outline-none focus:border-[#0066cc]"
                  >
                    <option value="">Tất cả trạng thái</option>
                    <option value="active">Đang kinh doanh</option>
                    <option value="inactive">Tạm dừng</option>
                  </select>
                </div>
              </div>
            }
            activeFilterCount={activeProductFilterCount}
            onResetFilters={() => {
              setCategoryFilter("");
              setStatusFilter("");
              setProductTypeFilter("");
              setStationFilter("");
              setStock86Filter("");
              setSkuAdvFilter("");
              setSearchInput("");
              setAppliedSearch("");
              setPage(1);
            }}
            searchValue={searchInput}
            onSearchChange={(val) => {
              setSearchInput(val);
              setAppliedSearch(val);
              setPage(1);
            }}
            searchPlaceholder="Tìm theo tên món, SKU, biến thể, nhóm hàng..."
            advancedSearch={
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-bold text-slate-600">
                    Tìm theo SKU / ĐVT / Size
                  </label>
                  <input
                    value={skuAdvFilter}
                    onChange={(e) => setSkuAdvFilter(e.target.value)}
                    placeholder="VD: Size L, PHO, Ly, Kg..."
                    className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
                  />
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    onClick={() => {
                      setPage(1);
                      setAppliedSearch(searchInput.trim());
                    }}
                    className="h-8 rounded-lg bg-[#0066cc] px-3 text-xs font-bold text-white"
                  >
                    Áp dụng tìm kiếm
                  </button>
                </div>
              </div>
            }
            columns={productColumns}
            rows={filteredProducts}
            rowKey={(p) => p.id}
            loading={productsLoading}
            emptyMessage="Không có sản phẩm nào phù hợp điều kiện lọc."
            onRowClick={(p) => {
              setSelectedProductId(p.id);
              setDrawerTab("info");
              setAddingVariantProductId(null);
            }}
            renderActions={(product) => (
              <div
                className="flex items-center justify-end gap-1"
                onClick={(e) => e.stopPropagation()}
              >
                {isHqAdmin && (
                  <>
                    <button
                      type="button"
                      onClick={() => openEditProductModal(product)}
                      title="Sửa sản phẩm"
                      aria-label={`Sửa ${product.name}`}
                      className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeletingProduct(product)}
                      title="Xóa sản phẩm"
                      aria-label={`Xóa ${product.name}`}
                      className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-rose-700 hover:border-rose-300 hover:bg-rose-50"
                    >
                      <Trash2 size={13} />
                    </button>
                  </>
                )}
              </div>
            )}
            extraActions={
              <select
                aria-label="Số sản phẩm mỗi trang"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700"
              >
                <option value={20}>20 / trang</option>
                <option value={50}>50 / trang</option>
                <option value={100}>100 / trang</option>
              </select>
            }
            pagination={{
              page,
              totalPages,
              total: totalProducts,
              onPageChange: (next) => setPage(next),
            }}
            detailItem={selectedProduct}
            onCloseDetail={() => setSelectedProductId(null)}
            detailTitle={selectedProduct ? selectedProduct.name : ""}
            detailSubtitle={
              selectedProduct
                ? `${selectedProduct.category.name} · ${STATION_LABELS[selectedProduct.kitchenStation] ?? selectedProduct.kitchenStation}`
                : ""
            }
            renderDetail={(product) => (
              <div className="space-y-4 text-xs">
                <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
                  {[
                    { id: "info" as const, label: "Thông tin" },
                    { id: "variants" as const, label: `Biến thể (${product.variants.length})` },
                    {
                      id: "bom" as const,
                      label: `BOM & Topping (${product.modifierGroups.length})`,
                    },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setDrawerTab(tab.id)}
                      className={`flex-1 rounded-md px-2.5 py-1.5 font-bold transition ${
                        drawerTab === tab.id
                          ? "bg-white text-[#0066cc] shadow-2xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {drawerTab === "info" && (
                  <div className="space-y-3">
                    <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white">
                        {product.imageUrl ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={product.imageUrl}
                            alt={product.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-slate-400">
                            <ImagePlus size={20} />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="text-sm font-black text-slate-900">{product.name}</div>
                        <div className="text-slate-600">
                          ĐVT: <b>{product.unit || "Phần"}</b> · Thuế: <b>{product.taxCategory.name}</b>
                        </div>
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {product.allowDecimalQty && (
                            <span className="inline-flex items-center gap-1 rounded bg-cyan-100 px-1.5 py-0.5 text-[10px] font-bold text-cyan-900">
                              <Scale size={10} /> Bán theo cân
                            </span>
                          )}
                          {product.isOpenPrice && (
                            <span className="inline-flex items-center gap-1 rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-bold text-purple-800">
                              <Sparkles size={10} /> Thời giá
                            </span>
                          )}
                          {product.productType === "TIMED_SERVICE" && (
                            <span className="inline-flex items-center gap-1 rounded bg-teal-100 px-1.5 py-0.5 text-[10px] font-bold text-teal-900">
                              <Clock3 size={10} /> {formatVnd(product.hourlyRate ?? 0)}/giờ · Block{" "}
                              {product.billingUnitMinutes ?? 15}p
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    {product.description && (
                      <div className="rounded-xl border border-slate-200 p-3 text-slate-700">
                        <div className="mb-1 text-[11px] font-bold uppercase text-slate-400">
                          Mô tả món
                        </div>
                        {product.description}
                      </div>
                    )}
                    {isHqAdmin && (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => openEditProductModal(product)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#0066cc] px-3 font-bold text-white"
                        >
                          <Pencil size={13} /> Chỉnh sửa thông tin
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingProduct(product)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 font-bold text-rose-700"
                        >
                          <Trash2 size={13} /> Xóa / Ngừng bán
                        </button>
                      </div>
                    )}
                  </div>
                )}

                  return (
                    <div
                      key={product.id}
                      className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/70 px-4 py-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedProductIds((prev) => ({
                                ...prev,
                                [product.id]: !prev[product.id],
                              }))
                            }
                            aria-label={isCollapsed ? "Mở rộng biến thể" : "Thu gọn biến thể"}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                          >
                            {isCollapsed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
                          </button>
                          <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white">
                            {product.imageUrl ? (
                              /* eslint-disable-next-line @next/next/no-img-element */
                              <img
                                src={product.imageUrl}
                                alt={product.name}
                                loading="lazy"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center bg-slate-100 text-slate-400">
                                <ImagePlus size={16} />
                              </div>
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-base font-black text-slate-900">
                                {product.name}
                              </span>
                              <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-bold text-[#0066cc]">
                                {product.category.name}
                              </span>
                              <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                                {STATION_LABELS[product.kitchenStation] ?? product.kitchenStation}
                              </span>
                              <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                                Thuế: {product.taxCategory.name}
                              </span>
                              <span className="rounded bg-indigo-50 px-2 py-0.5 text-xs font-bold text-indigo-700">
                                ĐVT: {product.unit || "Phần"}
                              </span>
                              {product.allowDecimalQty && (
                                <span className="inline-flex items-center gap-1 rounded bg-cyan-100 px-2 py-0.5 text-xs font-bold text-cyan-900">
                                  <Scale size={11} />
                                  Kg / Thập phân
                                </span>
                              )}
                              {product.isOpenPrice && (
                                <span className="inline-flex items-center gap-1 rounded bg-purple-100 px-2 py-0.5 text-xs font-bold text-purple-800">
                                  <Sparkles size={11} />
                                  Thời giá
                                </span>
                              )}
                              {product.productType === "TIMED_SERVICE" && (
                                <span className="inline-flex items-center gap-1 rounded bg-teal-100 px-2 py-0.5 text-xs font-bold text-teal-900">
                                  <Clock3 size={11} />
                                  Tính giờ · {formatVnd(product.hourlyRate ?? 0)}/giờ · Block{" "}
                                  {product.billingUnitMinutes ?? 15}p
                                </span>
                              )}
                              <span
                                className={`rounded px-2 py-0.5 text-xs font-bold ${
                                  product.isActive
                                    ? "bg-emerald-100 text-emerald-800"
                                    : "bg-amber-100 text-amber-800"
                                }`}
                              >
                                {product.isActive ? "Đang bán" : "Tạm dừng"}
                              </span>
                            </div>
                            <div className="mt-0.5 text-xs font-medium text-slate-500">
                              {product.variants.length} biến thể · {product.modifierGroups.length}{" "}
                              nhóm topping
                              {product.description ? ` · ${product.description}` : ""}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {isHqAdmin && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setCollapsedProductIds((prev) => ({
                                    ...prev,
                                    [product.id]: false,
                                  }));
                                  setAddingVariantProductId(isAddingVar ? null : product.id);
                                  setNewVariantName("");
                                  setNewVariantSku("");
                                  setNewVariantPrice(String(product.variants[0]?.price ?? 0));
                                }}
                                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2.5 text-xs font-bold text-[#0066cc] hover:bg-blue-100"
                              >
                                <Plus size={14} />
                                Thêm biến thể (Size)
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditProductModal(product)}
                                title="Sửa sản phẩm"
                                aria-label={`Sửa ${product.name}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                              >
                                <Pencil size={14} />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeletingProduct(product)}
                                title="Xóa sản phẩm"
                                aria-label={`Xóa ${product.name}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-rose-700 hover:border-rose-300 hover:bg-rose-50"
                              >
                                <Trash2 size={14} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {!isCollapsed && (
                        <div className="overflow-x-auto">
                          <table className="min-w-full text-left text-sm">
                            <thead className="bg-white text-[11px] uppercase tracking-wider text-slate-500 border-b border-slate-100">
                              <tr>
                                <th className="px-4 py-2 font-black">SKU</th>
                                <th className="px-4 py-2 font-black">Biến thể / Size</th>
                                <th className="px-4 py-2 text-right font-black">Giá hiện hành</th>
                                <th className="px-4 py-2 font-black">Định lượng BOM</th>
                                <th className="px-4 py-2 font-black">Báo hết món (86)</th>
                                <th className="px-4 py-2 font-black">Trạng thái</th>
                                <th className="px-4 py-2 text-right font-black">Thao tác</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {product.variants.map((variant) => {
                                const bomCount = variant.bomItems?.length ?? 0;
                                return (
                                  <tr
                                    key={variant.id}
                                    className={
                                      !variant.isAvailable
                                        ? "bg-rose-50/40"
                                        : "hover:bg-blue-50/30"
                                    }
                                  >
                                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs font-semibold text-slate-700">
                                      {variant.sku}
                                    </td>
                                    <td className="whitespace-nowrap px-4 py-2.5 font-bold text-slate-900">
                                      {variant.name || "Mặc định"}
                                    </td>
                                    <td className="whitespace-nowrap px-4 py-2.5 text-right font-bold tabular-nums text-[#0066cc]">
                                      {formatVnd(variant.price)}
                                    </td>
                                    <td className="whitespace-nowrap px-4 py-2.5">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setSelectedBomVariantId(variant.id);
                                          setActiveTab("bom");
                                        }}
                                        className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700 hover:bg-blue-50 hover:text-[#0066cc]"
                                      >
                                        <Layers size={12} />
                                        {bomCount} thành phần
                                      </button>
                                    </td>
                                    <td className="whitespace-nowrap px-4 py-2.5">
                                      <button
                                        type="button"
                                        disabled={busy86Id === variant.id}
                                        onClick={() =>
                                          void handleToggle86(
                                            "VARIANT",
                                            variant.id,
                                            variant.isAvailable,
                                            `${product.name}${variant.name ? ` (${variant.name})` : ""}`,
                                          )
                                        }
                                        className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-bold transition disabled:opacity-50 ${
                                          variant.isAvailable
                                            ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200"
                                            : "bg-rose-600 text-white hover:bg-rose-700"
                                        }`}
                                      >
                                        {busy86Id === variant.id ? (
                                          <Loader2 size={12} className="animate-spin" />
                                        ) : variant.isAvailable ? (
                                          <CheckCircle2 size={12} />
                                        ) : (
                                          <Ban size={12} />
                                        )}
                                        {variant.isAvailable ? "Còn hàng" : "Hết món (86)"}
                                      </button>
                                    </td>
                                    <td className="whitespace-nowrap px-4 py-2.5">
                                      <span
                                        className={`rounded px-2 py-0.5 text-xs font-bold ${
                                          variant.isActive
                                            ? "bg-emerald-50 text-emerald-700"
                                            : "bg-amber-100 text-amber-800"
                                        }`}
                                      >
                                        {variant.isActive ? "Đang bán" : "Tạm dừng"}
                                      </span>
                                    </td>
                                    <td className="whitespace-nowrap px-4 py-2.5 text-right">
                                      {isHqAdmin ? (
                                        <div className="inline-flex items-center gap-1">
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setEditingVariant({
                                                productName: product.name,
                                                variant,
                                              });
                                              setEditVarName(variant.name ?? "");
                                              setEditVarSku(variant.sku);
                                              setEditVarPrice(String(variant.price));
                                              setEditVarActive(variant.isActive);
                                            }}
                                            title="Sửa biến thể"
                                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                                          >
                                            <Pencil size={13} />
                                          </button>
                                          {product.variants.length > 1 && (
                                            <button
                                              type="button"
                                              onClick={() => void handleDeleteVariant(variant)}
                                              title="Xóa biến thể"
                                              className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-rose-700 hover:border-rose-300 hover:bg-rose-50"
                                            >
                                              <Trash2 size={13} />
                                            </button>
                                          )}
                                        </div>
                                      ) : (
                                        <span className="text-xs font-semibold text-slate-400">
                                          Chỉ xem
                                        </span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}

                              {isAddingVar && isHqAdmin && (
                                <tr className="bg-blue-50/50">
                                  <td className="px-4 py-2.5">
                                    <input
                                      value={newVariantSku}
                                      onChange={(e) => setNewVariantSku(e.target.value)}
                                      placeholder="SKU tự sinh nếu trống"
                                      className="h-8 w-36 rounded border border-slate-300 bg-white px-2 font-mono text-xs font-semibold outline-none focus:border-[#0066cc]"
                                    />
                                  </td>
                                  <td className="px-4 py-2.5">
                                    <input
                                      value={newVariantName}
                                      onChange={(e) => setNewVariantName(e.target.value)}
                                      placeholder="VD: Size L, Nóng..."
                                      className="h-8 w-40 rounded border border-slate-300 bg-white px-2 text-xs font-semibold outline-none focus:border-[#0066cc]"
                                    />
                                  </td>
                                  <td className="px-4 py-2.5 text-right">
                                    <input
                                      type="number"
                                      min={0}
                                      value={newVariantPrice}
                                      onChange={(e) => setNewVariantPrice(e.target.value)}
                                      className="h-8 w-28 rounded border border-slate-300 bg-white px-2 text-right text-xs font-semibold outline-none focus:border-[#0066cc]"
                                    />
                                  </td>
                                  <td colSpan={4} className="px-4 py-2.5 text-right">
                                    <div className="inline-flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        disabled={savingVariant}
                                        onClick={() => void handleAddVariantSubmit(product.id)}
                                        className="inline-flex h-8 items-center gap-1 rounded bg-[#0066cc] px-3 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                                      >
                                        {savingVariant ? (
                                          <Loader2 size={13} className="animate-spin" />
                                        ) : (
                                          <Save size={13} />
                                        )}
                                        Lưu biến thể
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setAddingVariantProductId(null)}
                                        className="h-8 rounded border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                                      >
                                        Hủy
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs font-bold text-slate-700 shadow-sm">
              <div>
                Trang <span className="text-slate-900">{page}</span> /{" "}
                <span className="text-slate-900">{totalPages}</span> · Tổng{" "}
                <span className="text-[#0066cc]">{totalProducts}</span> sản phẩm
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Số sản phẩm mỗi trang"
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="h-8 rounded border border-slate-300 bg-white px-2 text-xs font-bold"
                >
                  <option value={20}>20 / trang</option>
                  <option value={50}>50 / trang</option>
                  <option value={100}>100 / trang</option>
                </select>
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex h-8 items-center gap-1 rounded border border-slate-300 bg-white px-2.5 hover:bg-slate-50 disabled:opacity-40"
                >
                  <ChevronLeft size={14} />
                  Trước
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex h-8 items-center gap-1 rounded border border-slate-300 bg-white px-2.5 hover:bg-slate-50 disabled:opacity-40"
                >
                  Sau
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== TAB 2: MODIFIERS / TOPPINGS ==================== */}
        {menuSection === "menu" && activeTab === "modifiers" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="mod-prod-filter"
                  className="text-xs font-bold uppercase text-slate-600"
                >
                  Lọc theo sản phẩm:
                </label>
                <select
                  id="mod-prod-filter"
                  value={modifierProductFilter}
                  onChange={(e) => setModifierProductFilter(e.target.value)}
                  className="h-10 min-w-[220px] rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-slate-800 outline-none focus:border-[#0066cc]"
                >
                  <option value="">Tất cả sản phẩm</option>
                  {(allCatalogProducts.length > 0 ? allCatalogProducts : products).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                disabled={!isHqAdmin}
                onClick={openCreateGroupModal}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Plus size={16} />
                Thêm nhóm Topping
              </button>
            </div>

            {modifiersLoading ? (
              <div className="rounded-lg border border-slate-200 bg-white py-14 text-center text-slate-600">
                <span className="inline-flex items-center gap-2 font-semibold">
                  <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                  Đang tải nhóm Topping / Modifiers...
                </span>
              </div>
            ) : modifierGroups.length === 0 ? (
              <div className="rounded-lg border border-slate-200 bg-white py-14 text-center text-sm font-semibold text-slate-600">
                Chưa có nhóm Topping nào.
              </div>
            ) : (
              <div className="space-y-4">
                {modifierGroups.map((group) => (
                  <div
                    key={group.id}
                    className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-base font-black text-slate-900">{group.name}</span>
                        {group.product && (
                          <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-bold text-[#0066cc]">
                            Món: {group.product.name}
                          </span>
                        )}
                        <span className="rounded bg-slate-200/80 px-2 py-0.5 text-xs font-bold text-slate-700">
                          Chọn: {group.minSelect} – {group.maxSelect}
                        </span>
                      </div>

                      {isHqAdmin && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openCreateOptionModal(group.id)}
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 text-xs font-bold text-[#0066cc] hover:bg-blue-100"
                          >
                            <Plus size={14} />
                            Thêm tùy chọn
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditGroupModal(group)}
                            title="Sửa nhóm topping"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteGroup(group)}
                            title="Xóa nhóm topping"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-rose-700 hover:border-rose-300 hover:bg-rose-50"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="overflow-x-auto">
                      <table className="min-w-full text-left text-sm">
                        <thead className="bg-white text-[11px] uppercase tracking-wider text-slate-500 border-b border-slate-100">
                          <tr>
                            <th className="px-4 py-2 font-black">Tùy chọn</th>
                            <th className="px-4 py-2 text-right font-black">Phụ thu</th>
                            <th className="px-4 py-2 font-black">Mặc định</th>
                            <th className="px-4 py-2 font-black">Trừ kho nguyên liệu</th>
                            <th className="px-4 py-2 font-black">Trạng thái (86)</th>
                            <th className="px-4 py-2 text-right font-black">Thao tác</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {group.options.length === 0 ? (
                            <tr>
                              <td
                                colSpan={6}
                                className="px-4 py-6 text-center text-xs font-semibold text-slate-500"
                              >
                                Nhóm chưa có tùy chọn nào.
                              </td>
                            </tr>
                          ) : (
                            group.options.map((opt) => (
                              <tr key={opt.id} className="hover:bg-blue-50/30">
                                <td className="whitespace-nowrap px-4 py-2.5 font-bold text-slate-900">
                                  {opt.name}
                                </td>
                                <td className="whitespace-nowrap px-4 py-2.5 text-right font-bold tabular-nums text-[#0066cc]">
                                  +{formatVnd(opt.extraPrice)}
                                </td>
                                <td className="whitespace-nowrap px-4 py-2.5">
                                  {opt.isDefault ? (
                                    <span className="rounded bg-blue-100 px-2 py-0.5 text-xs font-bold text-[#0066cc]">
                                      Mặc định
                                    </span>
                                  ) : (
                                    <span className="text-xs text-slate-400">—</span>
                                  )}
                                </td>
                                <td className="whitespace-nowrap px-4 py-2.5 text-xs font-semibold text-slate-700">
                                  {opt.material
                                    ? `${opt.material.name} (${opt.materialAmount ?? 0} ${opt.material.unit})`
                                    : "Không trừ kho"}
                                </td>
                                <td className="whitespace-nowrap px-4 py-2.5">
                                  <button
                                    type="button"
                                    disabled={busy86Id === opt.id}
                                    onClick={() =>
                                      void handleToggle86(
                                        "MODIFIER_OPTION",
                                        opt.id,
                                        opt.isAvailable,
                                        `${group.name}: ${opt.name}`,
                                      )
                                    }
                                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-bold ${
                                      opt.isAvailable
                                        ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200"
                                        : "bg-rose-600 text-white hover:bg-rose-700"
                                    }`}
                                  >
                                    {opt.isAvailable ? "Còn hàng" : "Hết (86)"}
                                  </button>
                                </td>
                                <td className="whitespace-nowrap px-4 py-2.5 text-right">
                                  {isHqAdmin ? (
                                    <div className="inline-flex gap-1">
                                      <button
                                        type="button"
                                        onClick={() => openEditOptionModal(opt)}
                                        className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-700 hover:border-blue-300 hover:text-[#0066cc]"
                                      >
                                        <Pencil size={13} />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleDeleteOption(opt)}
                                        className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-rose-700 hover:border-rose-300 hover:bg-rose-50"
                                      >
                                        <Trash2 size={13} />
                                      </button>
                                    </div>
                                  ) : (
                                    <span className="text-xs text-slate-400">Chỉ xem</span>
                                  )}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ==================== TAB 3: BOM RECIPES ==================== */}
        {menuSection === "menu" && activeTab === "bom" && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[340px_1fr]">
            {/* Variant Picker */}
            <div className="flex flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
              <div className="border-b border-slate-200 p-4">
                <h2 className="text-sm font-black uppercase tracking-wider text-slate-800">
                  Chọn biến thể sản phẩm
                </h2>
                <div className="relative mt-2.5">
                  <Search
                    size={15}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                  />
                  <input
                    type="search"
                    value={bomVariantSearch}
                    onChange={(e) => setBomVariantSearch(e.target.value)}
                    placeholder="Tìm món hoặc SKU..."
                    className="h-9 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-xs font-semibold outline-none focus:border-[#0066cc]"
                  />
                </div>
              </div>
              <div className="max-h-[540px] divide-y divide-slate-100 overflow-y-auto">
                {filteredBomVariants.map((v) => {
                  const selected = v.id === selectedBomVariantId;
                  const count = bomCountByVariant.get(v.id) ?? 0;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setSelectedBomVariantId(v.id)}
                      className={`flex w-full items-center justify-between gap-2 px-4 py-3 text-left transition ${
                        selected ? "bg-blue-50 border-l-4 border-[#0066cc]" : "hover:bg-slate-50"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-sm font-bold text-slate-900">
                          {v.productName} {v.name ? `(${v.name})` : ""}
                        </div>
                        <div className="font-mono text-[11px] font-semibold text-slate-500">
                          {v.sku} · {v.categoryName}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${
                          count > 0
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-slate-100 text-slate-500"
                        }`}
                      >
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Selected Variant BOM Detail & Editor */}
            <div className="space-y-4">
              <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <div>
                    <div className="text-xs font-bold uppercase text-[#0066cc]">
                      Công thức định lượng (BOM)
                    </div>
                    <h2 className="text-lg font-black text-slate-900">
                      {selectedBomVariant
                        ? formatVariantLabel(
                            selectedBomVariant.productName,
                            selectedBomVariant.name,
                            selectedBomVariant.sku,
                          )
                        : "Chọn một biến thể ở danh sách bên trái"}
                    </h2>
                  </div>
                </div>

                {bomLoading ? (
                  <div className="py-10 text-center text-slate-600">
                    <Loader2 size={18} className="mx-auto animate-spin text-[#0066cc]" />
                  </div>
                ) : !selectedBomVariant ? (
                  <p className="py-8 text-center text-sm font-semibold text-slate-500">
                    Chưa chọn biến thể sản phẩm.
                  </p>
                ) : (
                  <div className="mt-4 space-y-5">
                    <div className="overflow-x-auto rounded-lg border border-slate-200">
                      <table className="min-w-full text-left text-sm">
                        <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                          <tr>
                            <th className="px-4 py-2.5 font-black">Loại</th>
                            <th className="px-4 py-2.5 font-black">Thành phần</th>
                            <th className="px-4 py-2.5 text-right font-black">Định lượng</th>
                            <th className="px-4 py-2.5 text-right font-black">Thao tác</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {activeVariantBomLines.length === 0 ? (
                            <tr>
                              <td
                                colSpan={4}
                                className="px-4 py-8 text-center text-xs font-semibold text-slate-500"
                              >
                                Biến thể này chưa được cấu hình định lượng NVL / Combo.
                              </td>
                            </tr>
                          ) : (
                            activeVariantBomLines.map((line) => (
                              <tr key={line.id} className="hover:bg-blue-50/30">
                                <td className="whitespace-nowrap px-4 py-2.5">
                                  {line.material ? (
                                    <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">
                                      Nguyên liệu
                                    </span>
                                  ) : (
                                    <span className="rounded bg-purple-100 px-2 py-0.5 text-xs font-bold text-purple-800">
                                      Combo / Bán thành phẩm
                                    </span>
                                  )}
                                </td>
                                <td className="px-4 py-2.5 font-bold text-slate-900">
                                  {line.material
                                    ? line.material.name
                                    : line.childVariant
                                      ? formatVariantLabel(
                                          line.childVariant.product.name,
                                          line.childVariant.name,
                                          line.childVariant.sku,
                                        )
                                      : "—"}
                                </td>
                                <td className="whitespace-nowrap px-4 py-2.5 text-right font-bold tabular-nums text-[#0066cc]">
                                  {line.quantity.toLocaleString("vi-VN")}{" "}
                                  {line.material ? line.material.unit : "phần"}
                                </td>
                                <td className="whitespace-nowrap px-4 py-2.5 text-right">
                                  {isHqAdmin ? (
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteBomLine(line.id)}
                                      className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-rose-700 hover:border-rose-300 hover:bg-rose-50"
                                      title="Xóa dòng định lượng"
                                    >
                                      <Trash2 size={13} />
                                    </button>
                                  ) : (
                                    <span className="text-xs text-slate-400">Chỉ xem</span>
                                  )}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>

                    {isHqAdmin && (
                      <form
                        onSubmit={(e) => void handleAddBomLine(e)}
                        className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-sm font-black text-slate-900">
                            Thêm thành phần định lượng
                          </h3>
                          <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5 text-xs font-bold">
                            <button
                              type="button"
                              onClick={() => setBomEntryMode("material")}
                              className={`rounded px-2.5 py-1 ${
                                bomEntryMode === "material"
                                  ? "bg-[#0066cc] text-white"
                                  : "text-slate-700"
                              }`}
                            >
                              Nguyên liệu (NVL)
                            </button>
                            <button
                              type="button"
                              onClick={() => setBomEntryMode("childVariant")}
                              className={`rounded px-2.5 py-1 ${
                                bomEntryMode === "childVariant"
                                  ? "bg-[#0066cc] text-white"
                                  : "text-slate-700"
                              }`}
                            >
                              Biến thể con (Combo)
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px_auto]">
                          {bomEntryMode === "material" ? (
                            <select
                              value={bomMaterialId}
                              onChange={(e) => setBomMaterialId(e.target.value)}
                              aria-label="Chọn nguyên liệu"
                              className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                            >
                              <option value="">-- Chọn nguyên liệu --</option>
                              {materials.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name} ({m.unit})
                                </option>
                              ))}
                            </select>
                          ) : (
                            <select
                              value={bomChildVariantId}
                              onChange={(e) => setBomChildVariantId(e.target.value)}
                              aria-label="Chọn biến thể con"
                              className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                            >
                              <option value="">-- Chọn biến thể con (Combo) --</option>
                              {allFlattenedVariants
                                .filter((v) => v.id !== selectedBomVariantId)
                                .map((v) => (
                                  <option key={v.id} value={v.id}>
                                    {formatVariantLabel(v.productName, v.name, v.sku)}
                                  </option>
                                ))}
                            </select>
                          )}

                          <input
                            type="number"
                            min={0.0001}
                            step="any"
                            required
                            value={bomQuantity}
                            onChange={(e) => setBomQuantity(e.target.value)}
                            placeholder="Định lượng"
                            aria-label="Số lượng định lượng"
                            className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#0066cc]"
                          />

                          <button
                            type="submit"
                            disabled={savingBom}
                            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-[#0066cc] px-4 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                          >
                            {savingBom ? (
                              <Loader2 size={14} className="animate-spin" />
                            ) : (
                              <Plus size={14} />
                            )}
                            Thêm dòng
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ==================== TAB 4: PRICEBOOK & TAX RULES ==================== */}
        {menuSection === "menu" && activeTab === "pricing" && (
          <div className="space-y-6">
            {pricingLoading ? (
              <div className="rounded-lg border border-slate-200 bg-white py-14 text-center text-slate-600">
                <span className="inline-flex items-center gap-2 font-semibold">
                  <Loader2 size={18} className="animate-spin text-[#0066cc]" />
                  Đang tải cấu hình bảng giá & biểu thuế...
                </span>
              </div>
            ) : (
              <>
                {/* Section A: Regional TaxRule & TaxCategory */}
                <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-black text-slate-900">
                        Biểu thuế suất theo Khu vực (TaxRule & TaxCategory)
                      </h2>
                      <p className="text-xs font-medium text-slate-600">
                        Cấu hình VAT theo nhóm thuế (VD: Đồ ăn 8%, Đồ uống có cồn 10%) cho từng khu
                        vực.
                      </p>
                    </div>
                    {!isHqAdmin && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-600">
                        <Lock size={13} />
                        Chỉ ADMIN HQ chỉnh sửa
                      </span>
                    )}
                  </div>

                  {isHqAdmin && (
                    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                      <form
                        onSubmit={(e) => void handleCreateTaxCategory(e)}
                        className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3"
                      >
                        <input
                          value={newTaxCategoryName}
                          onChange={(e) => setNewTaxCategoryName(e.target.value)}
                          placeholder="Thêm nhóm thuế mới (VD: Đồ uống có cồn)..."
                          className="h-9 flex-1 rounded border border-slate-300 bg-white px-3 text-xs font-semibold outline-none focus:border-[#0066cc]"
                        />
                        <button
                          type="submit"
                          disabled={savingTax || !newTaxCategoryName.trim()}
                          className="inline-flex h-9 items-center gap-1 rounded bg-slate-800 px-3 text-xs font-bold text-white hover:bg-slate-900 disabled:opacity-50"
                        >
                          <Plus size={14} />
                          Tạo nhóm thuế
                        </button>
                      </form>

                      <form
                        onSubmit={(e) => void handleUpsertTaxRule(e)}
                        className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3"
                      >
                        <select
                          value={newTaxRuleRegionId}
                          onChange={(e) => setNewTaxRuleRegionId(e.target.value)}
                          aria-label="Chọn khu vực"
                          className="h-9 flex-1 rounded border border-slate-300 bg-white px-2.5 text-xs font-bold"
                        >
                          {regions.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                        </select>
                        <select
                          value={newTaxRuleCatId}
                          onChange={(e) => setNewTaxRuleCatId(e.target.value)}
                          aria-label="Chọn nhóm thuế"
                          className="h-9 flex-1 rounded border border-slate-300 bg-white px-2.5 text-xs font-bold"
                        >
                          {pricingTaxCategories.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step="0.5"
                            value={newTaxRulePct}
                            onChange={(e) => setNewTaxRulePct(e.target.value)}
                            className="h-9 w-20 rounded border border-slate-300 bg-white px-2 text-right text-xs font-bold"
                          />
                          <span className="text-xs font-bold text-slate-600">%</span>
                        </div>
                        <button
                          type="submit"
                          disabled={savingTax}
                          className="inline-flex h-9 items-center gap-1 rounded bg-[#0066cc] px-3 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                        >
                          <Save size={13} />
                          Áp dụng
                        </button>
                      </form>
                    </div>
                  )}

                  <div className="overflow-x-auto rounded-lg border border-slate-200">
                    <table className="min-w-full text-left text-sm">
                      <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                        <tr>
                          <th className="px-4 py-2.5 font-black">Khu vực</th>
                          <th className="px-4 py-2.5 font-black">Nhóm thuế</th>
                          <th className="px-4 py-2.5 text-right font-black">Thuế suất VAT (%)</th>
                          <th className="px-4 py-2.5 text-right font-black">Thao tác</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {taxRules.length === 0 ? (
                          <tr>
                            <td
                              colSpan={4}
                              className="px-4 py-6 text-center text-xs font-semibold text-slate-500"
                            >
                              Chưa có quy tắc thuế (TaxRule) nào.
                            </td>
                          </tr>
                        ) : (
                          taxRules.map((rule) => (
                            <tr key={rule.id} className="hover:bg-blue-50/30">
                              <td className="px-4 py-2.5 font-bold text-slate-900">
                                {rule.region.name}
                              </td>
                              <td className="px-4 py-2.5 font-semibold text-slate-700">
                                {rule.taxCategory.name}
                              </td>
                              <td className="px-4 py-2.5 text-right">
                                {isHqAdmin ? (
                                  <div className="inline-flex items-center gap-1">
                                    <input
                                      type="number"
                                      min={0}
                                      max={100}
                                      step="0.5"
                                      value={
                                        taxRateDrafts[rule.id] ??
                                        String(Number((rule.rate * 100).toFixed(2)))
                                      }
                                      onChange={(e) =>
                                        setTaxRateDrafts((prev) => ({
                                          ...prev,
                                          [rule.id]: e.target.value,
                                        }))
                                      }
                                      className="h-8 w-20 rounded border border-slate-300 px-2 text-right text-xs font-bold tabular-nums outline-none focus:border-[#0066cc]"
                                    />
                                    <span className="text-xs font-bold text-slate-600">%</span>
                                  </div>
                                ) : (
                                  <span className="font-bold tabular-nums text-[#0066cc]">
                                    {Number((rule.rate * 100).toFixed(2))}%
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-2.5 text-right">
                                {isHqAdmin ? (
                                  <button
                                    type="button"
                                    disabled={savingTax}
                                    onClick={() => void handleSaveInlineTaxRule(rule)}
                                    className="inline-flex h-8 items-center gap-1 rounded bg-[#0066cc] px-3 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                                  >
                                    <Save size={13} />
                                    Lưu
                                  </button>
                                ) : (
                                  <span className="text-xs text-slate-400">Chỉ xem</span>
                                )}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Section B: PriceBooks & Variant Prices */}
                <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-black text-slate-900">
                        Bảng giá Toàn hệ thống & Chi nhánh (PriceBook)
                      </h2>
                      <p className="text-xs font-medium text-slate-600">
                        Giá chi nhánh sẽ ưu tiên ghi đè giá chung toàn hệ thống (HQ).
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setNewPriceBookName("");
                        setNewPriceBookBranchId(
                          isHqAdmin ? (effectiveBranchId ?? "") : (user?.branchId ?? ""),
                        );
                        setShowCreatePriceBook((prev) => !prev);
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0066cc] px-3.5 text-xs font-bold text-white hover:bg-[#0052a3]"
                    >
                      <Plus size={15} />
                      Tạo bảng giá mới
                    </button>
                  </div>

                  {showCreatePriceBook && (
                    <form
                      onSubmit={(e) => void handleCreatePriceBook(e)}
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50/60 p-3"
                    >
                      <input
                        value={newPriceBookName}
                        onChange={(e) => setNewPriceBookName(e.target.value)}
                        placeholder="Tên bảng giá (VD: Bảng giá Quận 1 - Cuối tuần)"
                        className="h-9 min-w-[240px] flex-1 rounded border border-slate-300 bg-white px-3 text-xs font-semibold outline-none focus:border-[#0066cc]"
                      />
                      {isHqAdmin && (
                        <select
                          value={newPriceBookBranchId}
                          onChange={(e) => setNewPriceBookBranchId(e.target.value)}
                          className="h-9 rounded border border-slate-300 bg-white px-2.5 text-xs font-bold"
                        >
                          <option value="">Toàn hệ thống (HQ)</option>
                          {(pricingBranches.length > 0 ? pricingBranches : contextBranches).map(
                            (b) => (
                              <option key={b.id} value={b.id}>
                                Chi nhánh: {b.name}
                              </option>
                            ),
                          )}
                        </select>
                      )}
                      <button
                        type="submit"
                        disabled={savingPriceBook}
                        className="inline-flex h-9 items-center gap-1 rounded bg-[#0066cc] px-3.5 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                      >
                        {savingPriceBook ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <Save size={13} />
                        )}
                        Tạo
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowCreatePriceBook(false)}
                        className="h-9 rounded border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700"
                      >
                        Hủy
                      </button>
                    </form>
                  )}

                  {/* PriceBook Tabs */}
                  <div className="flex flex-wrap gap-2">
                    {priceBooks.map((pb) => {
                      const active = pb.id === selectedPriceBookId;
                      return (
                        <button
                          key={pb.id}
                          type="button"
                          onClick={() => setSelectedPriceBookId(pb.id)}
                          className={`flex flex-col items-start rounded-lg border px-3.5 py-2 text-left transition ${
                            active
                              ? "border-[#0066cc] bg-blue-50 text-[#0066cc]"
                              : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                          }`}
                        >
                          <span className="text-xs font-black">{pb.name}</span>
                          <span className="text-[11px] font-semibold opacity-80">
                            {pb.branch ? `CN: ${pb.branch.name}` : "Toàn hệ thống (HQ)"} ·{" "}
                            {pb.entriesCount} mức giá
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {selectedPriceBook && (
                    <div className="space-y-3">
                      {!canEditSelectedPriceBook && (
                        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                          <Lock size={14} />
                          Bảng giá chung HQ ở chế độ chỉ đọc đối với Quản lý chi nhánh. Hãy chọn
                          hoặc tạo bảng giá riêng của chi nhánh để điều chỉnh giá bán.
                        </div>
                      )}

                      <div className="relative max-w-md">
                        <Search
                          size={15}
                          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                        />
                        <input
                          type="search"
                          value={priceBookSearch}
                          onChange={(e) => setPriceBookSearch(e.target.value)}
                          placeholder="Tìm món ăn hoặc SKU trong bảng giá..."
                          className="h-9 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-xs font-semibold outline-none focus:border-[#0066cc]"
                        />
                      </div>

                      <div className="overflow-x-auto rounded-lg border border-slate-200">
                        <table className="min-w-full text-left text-sm">
                          <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-600">
                            <tr>
                              <th className="px-4 py-2.5 font-black">SKU</th>
                              <th className="px-4 py-2.5 font-black">Sản phẩm / Biến thể</th>
                              <th className="px-4 py-2.5 text-right font-black">Giá chuẩn HQ</th>
                              <th className="px-4 py-2.5 text-right font-black">
                                Giá bảng giá này (VND)
                              </th>
                              <th className="px-4 py-2.5 text-right font-black">Thao tác</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {filteredPricingVariants.map((variant) => {
                              const entry = selectedBookEntryMap.get(variant.id);
                              const hqPrice = globalPriceMap.get(variant.id) ?? 0;
                              const draftKey = `${selectedPriceBook.id}:${variant.id}`;
                              const inputValue =
                                priceEntryDrafts[draftKey] ??
                                (entry ? String(entry.price) : String(hqPrice));

                              return (
                                <tr key={variant.id} className="hover:bg-blue-50/30">
                                  <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs font-semibold text-slate-600">
                                    {variant.sku}
                                  </td>
                                  <td className="whitespace-nowrap px-4 py-2.5 font-bold text-slate-900">
                                    {variant.product.name}
                                    {variant.name ? ` (${variant.name})` : ""}
                                  </td>
                                  <td className="whitespace-nowrap px-4 py-2.5 text-right font-semibold tabular-nums text-slate-600">
                                    {formatVnd(hqPrice)}
                                  </td>
                                  <td className="whitespace-nowrap px-4 py-2.5 text-right">
                                    {canEditSelectedPriceBook ? (
                                      <div className="inline-flex items-center gap-1.5">
                                        {selectedPriceBook.branchId && entry && (
                                          <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-[#0066cc]">
                                            Ghi đè
                                          </span>
                                        )}
                                        <input
                                          type="number"
                                          min={0}
                                          step="500"
                                          value={inputValue}
                                          onChange={(e) =>
                                            setPriceEntryDrafts((prev) => ({
                                              ...prev,
                                              [draftKey]: e.target.value,
                                            }))
                                          }
                                          className="h-8 w-32 rounded border border-slate-300 px-2 text-right text-xs font-bold tabular-nums outline-none focus:border-[#0066cc]"
                                        />
                                      </div>
                                    ) : (
                                      <span className="font-bold tabular-nums text-[#0066cc]">
                                        {formatVnd(entry ? entry.price : hqPrice)}
                                      </span>
                                    )}
                                  </td>
                                  <td className="whitespace-nowrap px-4 py-2.5 text-right">
                                    {canEditSelectedPriceBook ? (
                                      <div className="inline-flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          disabled={savingPriceEntryId === variant.id}
                                          onClick={() => void handleSavePriceBookEntry(variant.id)}
                                          className="inline-flex h-8 items-center gap-1 rounded bg-[#0066cc] px-2.5 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                                        >
                                          {savingPriceEntryId === variant.id ? (
                                            <Loader2 size={12} className="animate-spin" />
                                          ) : (
                                            <Save size={12} />
                                          )}
                                          Lưu
                                        </button>
                                        {selectedPriceBook.branchId && entry && (
                                          <button
                                            type="button"
                                            disabled={savingPriceEntryId === variant.id}
                                            onClick={() => void handleDeletePriceBookEntry(entry)}
                                            title="Gỡ ghi đè chi nhánh, quay về giá HQ"
                                            className="inline-flex h-8 items-center rounded border border-slate-200 px-2 text-xs font-bold text-rose-700 hover:bg-rose-50"
                                          >
                                            Gỡ
                                          </button>
                                        )}
                                      </div>
                                    ) : (
                                      <span className="text-xs text-slate-400">Chỉ xem</span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* ==================== MODAL: CREATE / EDIT PRODUCT ==================== */}
      {productModalMode && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="prod-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingProduct) setProductModalMode(null);
          }}
        >
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 id="prod-modal-title" className="text-lg font-black text-slate-900">
                {productModalMode === "create"
                  ? "Thêm sản phẩm & biến thể mới"
                  : `Cập nhật: ${editingProduct?.name ?? ""}`}
              </h2>
              <button
                type="button"
                disabled={savingProduct}
                onClick={() => setProductModalMode(null)}
                aria-label="Đóng hộp thoại sản phẩm"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleSaveProduct(e)}
              noValidate
              className="flex flex-col overflow-y-auto"
            >
              <div className="space-y-4 p-5">
                {prodFormError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                  >
                    {prodFormError}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="prod-name"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Tên sản phẩm <span className="text-rose-600">*</span>
                    </label>
                    <input
                      id="prod-name"
                      required
                      value={prodName}
                      onChange={(e) => setProdName(e.target.value)}
                      placeholder="VD: Trà Đào Cam Sả"
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="prod-cat"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Nhóm hàng
                    </label>
                    <select
                      id="prod-cat"
                      value={prodCategoryId}
                      onChange={(e) => setProdCategoryId(e.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    >
                      {categories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                        </option>
                      ))}
                      <option value="__NEW__">+ Tạo nhóm hàng mới...</option>
                    </select>
                  </div>

                  {prodCategoryId === "__NEW__" && (
                    <div>
                      <label
                        htmlFor="prod-new-cat"
                        className="block text-xs font-bold uppercase text-slate-700"
                      >
                        Tên nhóm hàng mới <span className="text-rose-600">*</span>
                      </label>
                      <input
                        id="prod-new-cat"
                        value={prodNewCategory}
                        onChange={(e) => setProdNewCategory(e.target.value)}
                        placeholder="VD: Trà trái cây"
                        className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                      />
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="prod-tax"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Nhóm thuế (TaxCategory)
                    </label>
                    <select
                      id="prod-tax"
                      value={prodTaxCategoryId}
                      onChange={(e) => setProdTaxCategoryId(e.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    >
                      {taxCategories.map((tc) => (
                        <option key={tc.id} value={tc.id}>
                          {tc.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="prod-station"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Trạm bếp / KDS
                    </label>
                    <select
                      id="prod-station"
                      value={prodStation}
                      onChange={(e) => setProdStation(e.target.value as KitchenStation)}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    >
                      <option value="HOT">Bếp nóng</option>
                      <option value="COLD">Bếp lạnh</option>
                      <option value="BAR">Quầy bar</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="prod-unit"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Đơn vị tính (ĐVT)
                    </label>
                    <input
                      id="prod-unit"
                      list="product-unit-options"
                      value={prodUnit}
                      onChange={(e) => setProdUnit(e.target.value)}
                      placeholder="VD: Phần, Đĩa, Nồi, Kg, Ly, Chai..."
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    />
                    <datalist id="product-unit-options">
                      {UNIT_PRESETS.map((u) => (
                        <option key={u} value={u} />
                      ))}
                    </datalist>
                  </div>

                  <div>
                    <label
                      htmlFor="prod-type"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Loại hàng hóa / dịch vụ
                    </label>
                    <select
                      id="prod-type"
                      value={prodType}
                      onChange={(e) => {
                        const next = e.target.value as ProductType;
                        setProdType(next);
                        if (next === "TIMED_SERVICE" && (!prodUnit || prodUnit === "Phần")) {
                          setProdUnit("Giờ");
                        }
                      }}
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    >
                      <option value="STANDARD">Hàng hóa / Món ăn chuẩn</option>
                      <option value="COMBO">Combo / Set menu</option>
                      <option value="TIMED_SERVICE">Dịch vụ tính giờ (Bida / Karaoke / Phòng VIP)</option>
                    </select>
                  </div>

                  {prodType === "TIMED_SERVICE" && (
                    <div className="sm:col-span-2 rounded-xl border border-teal-200 bg-teal-50/70 p-3.5 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-black uppercase text-teal-900">
                          <Clock3 size={14} />
                          Cấu hình tính tiền theo giờ (Block phút)
                        </span>
                        <span className="text-[11px] font-bold text-teal-800">
                          VD 25 phút:{" "}
                          {formatVnd(
                            calculateTimedServiceCharge({
                              startedAt: "2026-06-15T10:00:00.000Z",
                              now: "2026-06-15T10:25:00.000Z",
                              hourlyRate: Number(prodHourlyRate) || 0,
                              billingUnitMinutes: Number(prodBillingUnitMinutes) || 15,
                              minChargeMinutes: Number(prodMinChargeMinutes) || 0,
                              roundingMinutes: Number(prodRoundingMinutes) || 15,
                            }).totalAmount,
                          )}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        <div>
                          <label
                            htmlFor="prod-hourly-rate"
                            className="block text-[11px] font-bold text-slate-700"
                          >
                            Đơn giá / giờ (đ)
                          </label>
                          <input
                            id="prod-hourly-rate"
                            type="number"
                            min={0}
                            value={prodHourlyRate}
                            onChange={(e) => setProdHourlyRate(e.target.value)}
                            className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-bold outline-none focus:border-teal-600"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="prod-billing-unit"
                            className="block text-[11px] font-bold text-slate-700"
                          >
                            Block tính (phút)
                          </label>
                          <input
                            id="prod-billing-unit"
                            type="number"
                            min={1}
                            max={1440}
                            value={prodBillingUnitMinutes}
                            onChange={(e) => setProdBillingUnitMinutes(e.target.value)}
                            className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-bold outline-none focus:border-teal-600"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="prod-min-charge"
                            className="block text-[11px] font-bold text-slate-700"
                          >
                            Tối thiểu (phút)
                          </label>
                          <input
                            id="prod-min-charge"
                            type="number"
                            min={0}
                            max={1440}
                            value={prodMinChargeMinutes}
                            onChange={(e) => setProdMinChargeMinutes(e.target.value)}
                            className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-bold outline-none focus:border-teal-600"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="prod-rounding-min"
                            className="block text-[11px] font-bold text-slate-700"
                          >
                            Làm tròn (phút)
                          </label>
                          <input
                            id="prod-rounding-min"
                            type="number"
                            min={1}
                            max={1440}
                            value={prodRoundingMinutes}
                            onChange={(e) => setProdRoundingMinutes(e.target.value)}
                            className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-bold outline-none focus:border-teal-600"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="sm:col-span-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 cursor-pointer hover:border-cyan-300">
                      <input
                        type="checkbox"
                        checked={prodAllowDecimalQty}
                        onChange={(e) => setProdAllowDecimalQty(e.target.checked)}
                        className="mt-0.5 h-4 w-4 accent-[#0066cc]"
                      />
                      <div>
                        <div className="flex items-center gap-1.5 text-xs font-black text-slate-900">
                          <Scale size={13} className="text-cyan-700" />
                          Bán theo cân / số thập phân
                        </div>
                        <p className="mt-0.5 text-[11px] font-medium text-slate-600">
                          Cho phép nhập số lượng lẻ trên POS (VD: 1.25 kg hải sản, lẩu theo cân).
                        </p>
                      </div>
                    </label>

                    <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 cursor-pointer hover:border-purple-300">
                      <input
                        type="checkbox"
                        checked={prodIsOpenPrice}
                        onChange={(e) => setProdIsOpenPrice(e.target.checked)}
                        className="mt-0.5 h-4 w-4 accent-[#0066cc]"
                      />
                      <div>
                        <div className="flex items-center gap-1.5 text-xs font-black text-slate-900">
                          <Sparkles size={13} className="text-purple-700" />
                          Món thời giá (Open Price)
                        </div>
                        <p className="mt-0.5 text-[11px] font-medium text-slate-600">
                          Thu ngân nhập giá bán trực tiếp theo ngày ngay trên POS không cần mã PIN.
                        </p>
                      </div>
                    </label>
                  </div>

                  <div className="sm:col-span-2">
                    <label
                      htmlFor="prod-desc"
                      className="block text-xs font-bold uppercase text-slate-700"
                    >
                      Mô tả ngắn
                    </label>
                    <input
                      id="prod-desc"
                      value={prodDesc}
                      onChange={(e) => setProdDesc(e.target.value)}
                      placeholder="Ghi chú hương vị, thành phần hiển thị trên QR..."
                      className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                    />
                  </div>

                  {/* Dish Image Upload & Preview */}
                  <div className="sm:col-span-2">
                    <span className="block text-xs font-bold uppercase text-slate-700">
                      Hình ảnh món ăn (JPG / PNG / WebP · tối đa 2 MB)
                    </span>
                    <div className="mt-1.5 flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <div className="h-16 w-20 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white">
                        {prodImageUrl ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={prodImageUrl}
                            alt={prodName || "Ảnh món ăn"}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-slate-400">
                            <ImagePlus size={20} />
                          </div>
                        )}
                      </div>
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <label
                          htmlFor="prod-image-upload"
                          className={`inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-3 text-xs font-bold text-[#0066cc] hover:bg-blue-50 ${
                            uploadingProdImage ? "pointer-events-none opacity-60" : ""
                          }`}
                        >
                          {uploadingProdImage ? (
                            <Loader2 size={14} className="animate-spin" />
                          ) : (
                            <Upload size={14} />
                          )}
                          {uploadingProdImage
                            ? "Đang tải lên..."
                            : prodImageUrl
                              ? "Đổi ảnh món"
                              : "Tải ảnh lên"}
                        </label>
                        <input
                          id="prod-image-upload"
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          disabled={uploadingProdImage}
                          onChange={(e) => void handleProductImageUpload(e)}
                          className="sr-only"
                        />
                        {prodImageUrl && (
                          <button
                            type="button"
                            onClick={() => setProdImageUrl(null)}
                            className="inline-flex h-9 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-bold text-rose-700 hover:bg-rose-100"
                          >
                            <Trash2 size={13} />
                            Xóa ảnh
                          </button>
                        )}
                        <p className="w-full text-[11px] font-medium text-slate-500">
                          Ảnh hiển thị trực tiếp trên màn hình POS, QR gọi món tại bàn và quản lý thực đơn.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                {productModalMode === "create" && (
                  <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-4">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-black uppercase text-slate-700">
                        Danh sách biến thể (Size / Phân loại)
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setDraftVariants((prev) => [
                            ...prev,
                            {
                              key: `v-${Date.now()}-${prev.length}`,
                              name: prev.length === 1 ? "Size L" : "",
                              sku: "",
                              price: prev[0]?.price ?? "0",
                            },
                          ])
                        }
                        className="inline-flex items-center gap-1 rounded bg-blue-100 px-2.5 py-1 text-xs font-bold text-[#0066cc] hover:bg-blue-200"
                      >
                        <Plus size={13} />
                        Thêm biến thể
                      </button>
                    </div>

                    <div className="space-y-2">
                      {draftVariants.map((row, idx) => (
                        <div
                          key={row.key}
                          className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_130px_36px]"
                        >
                          <input
                            value={row.name}
                            onChange={(e) =>
                              setDraftVariants((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)),
                              )
                            }
                            placeholder="Tên biến thể (VD: Size M)"
                            className="h-9 rounded border border-slate-300 bg-white px-2.5 text-xs font-semibold outline-none focus:border-[#0066cc]"
                          />
                          <input
                            value={row.sku}
                            onChange={(e) =>
                              setDraftVariants((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, sku: e.target.value } : r)),
                              )
                            }
                            placeholder="SKU (tự sinh nếu trống)"
                            className="h-9 rounded border border-slate-300 bg-white px-2.5 font-mono text-xs font-semibold outline-none focus:border-[#0066cc]"
                          />
                          <input
                            type="number"
                            min={0}
                            value={row.price}
                            onChange={(e) =>
                              setDraftVariants((prev) =>
                                prev.map((r, i) =>
                                  i === idx ? { ...r, price: e.target.value } : r,
                                ),
                              )
                            }
                            placeholder="Giá bán"
                            className="h-9 rounded border border-slate-300 bg-white px-2.5 text-right text-xs font-semibold outline-none focus:border-[#0066cc]"
                          />
                          <button
                            type="button"
                            disabled={draftVariants.length <= 1}
                            onClick={() =>
                              setDraftVariants((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="inline-flex h-9 w-9 items-center justify-center rounded border border-slate-200 bg-white text-rose-600 hover:bg-rose-50 disabled:opacity-40"
                            aria-label="Xóa dòng biến thể"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <label className="inline-flex items-center gap-2 text-sm font-bold text-slate-800">
                  <input
                    type="checkbox"
                    checked={prodActive}
                    onChange={(e) => setProdActive(e.target.checked)}
                  />
                  Đang kinh doanh trên POS & QR
                </label>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
                <button
                  type="button"
                  disabled={savingProduct}
                  onClick={() => setProductModalMode(null)}
                  className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={savingProduct}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0066cc] px-4 text-sm font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                >
                  {savingProduct ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : (
                    <Save size={16} />
                  )}
                  {productModalMode === "create" ? "Tạo sản phẩm" : "Lưu thay đổi"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: EDIT VARIANT ==================== */}
      {editingVariant && (
        <div
          className="fixed inset-0 z-[105] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingVariant) setEditingVariant(null);
          }}
        >
          <div className="w-full max-w-md overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <div className="text-xs font-bold uppercase text-[#0066cc]">Cập nhật biến thể</div>
                <h2 className="text-base font-black text-slate-900">
                  {editingVariant.productName}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setEditingVariant(null)}
                className="inline-flex h-8 w-8 items-center justify-center rounded bg-slate-100 text-slate-700"
              >
                <X size={16} />
              </button>
            </div>
            <form onSubmit={(e) => void handleSaveVariantEdit(e)} className="space-y-4 p-5">
              <div>
                <label className="block text-xs font-bold uppercase text-slate-700">
                  Tên biến thể / Size
                </label>
                <input
                  value={editVarName}
                  onChange={(e) => setEditVarName(e.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold"
                />
              </div>
              <div>
                <label className="block text-xs font-bold uppercase text-slate-700">SKU</label>
                <input
                  value={editVarSku}
                  onChange={(e) => setEditVarSku(e.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 font-mono text-sm font-semibold"
                />
              </div>
              <div>
                <label className="block text-xs font-bold uppercase text-slate-700">
                  Giá bán (VND)
                </label>
                <input
                  type="number"
                  min={0}
                  value={editVarPrice}
                  onChange={(e) => setEditVarPrice(e.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-sm font-bold text-slate-800">
                <input
                  type="checkbox"
                  checked={editVarActive}
                  onChange={(e) => setEditVarActive(e.target.checked)}
                />
                Đang kinh doanh
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingVariant(null)}
                  className="h-9 rounded-lg border border-slate-300 px-4 text-xs font-bold text-slate-700"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={savingVariant}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 text-xs font-bold text-white"
                >
                  {savingVariant ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Save size={14} />
                  )}
                  Lưu biến thể
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: DELETE PRODUCT ==================== */}
      {deletingProduct && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-lg font-black text-slate-900">Xác nhận xóa sản phẩm</h2>
            </div>
            <div className="p-5 text-sm text-slate-700">
              Bạn có chắc chắn muốn xóa sản phẩm{" "}
              <strong className="font-black text-slate-900">{deletingProduct.name}</strong>? Nếu sản
              phẩm đã phát sinh lịch sử đơn hàng hoặc nằm trong combo, hệ thống sẽ tự động chuyển
              sang trạng thái <strong>Tạm dừng</strong> để bảo toàn đối soát.
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                disabled={deletingBusy}
                onClick={() => setDeletingProduct(null)}
                className="h-9 rounded-lg border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={deletingBusy}
                onClick={() => void handleConfirmDeleteProduct()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-4 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {deletingBusy ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Trash2 size={14} />
                )}
                Xác nhận xóa
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: MODIFIER GROUP ==================== */}
      {groupModalMode && (
        <div
          className="fixed inset-0 z-[105] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-black text-slate-900">
                {groupModalMode === "create" ? "Thêm nhóm Topping" : "Cập nhật nhóm Topping"}
              </h2>
              <button
                type="button"
                onClick={() => setGroupModalMode(null)}
                className="inline-flex h-8 w-8 items-center justify-center rounded bg-slate-100 text-slate-700"
              >
                <X size={16} />
              </button>
            </div>
            <form onSubmit={(e) => void handleSaveGroup(e)} className="space-y-4 p-5">
              {groupModalMode === "create" && (
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Sản phẩm áp dụng
                  </label>
                  <select
                    required
                    value={grpProductId}
                    onChange={(e) => setGrpProductId(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold"
                  >
                    {(allCatalogProducts.length > 0 ? allCatalogProducts : products).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block text-xs font-bold uppercase text-slate-700">
                  Tên nhóm Topping
                </label>
                <input
                  required
                  value={grpName}
                  onChange={(e) => setGrpName(e.target.value)}
                  placeholder="VD: Mức đường, Topping thêm..."
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Chọn tối thiểu
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={grpMin}
                    onChange={(e) => setGrpMin(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Chọn tối đa
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={grpMax}
                    onChange={(e) => setGrpMax(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setGroupModalMode(null)}
                  className="h-9 rounded-lg border border-slate-300 px-4 text-xs font-bold text-slate-700"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={savingGroup}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 text-xs font-bold text-white"
                >
                  {savingGroup ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Save size={14} />
                  )}
                  Lưu nhóm
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: MODIFIER OPTION ==================== */}
      {optionModalMode && (
        <div
          className="fixed inset-0 z-[105] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-black text-slate-900">
                {optionModalMode === "create"
                  ? "Thêm tùy chọn Topping"
                  : "Cập nhật tùy chọn Topping"}
              </h2>
              <button
                type="button"
                onClick={() => setOptionModalMode(null)}
                className="inline-flex h-8 w-8 items-center justify-center rounded bg-slate-100 text-slate-700"
              >
                <X size={16} />
              </button>
            </div>
            <form onSubmit={(e) => void handleSaveOption(e)} className="space-y-4 p-5">
              <div>
                <label className="block text-xs font-bold uppercase text-slate-700">
                  Tên tùy chọn
                </label>
                <input
                  required
                  value={optName}
                  onChange={(e) => setOptName(e.target.value)}
                  placeholder="VD: Trân châu trắng, Ít đá..."
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold"
                />
              </div>
              <div>
                <label className="block text-xs font-bold uppercase text-slate-700">
                  Phụ thu (VND)
                </label>
                <input
                  type="number"
                  min={0}
                  step="500"
                  value={optExtraPrice}
                  onChange={(e) => setOptExtraPrice(e.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Trừ kho nguyên liệu (tùy chọn)
                  </label>
                  <select
                    value={optMaterialId}
                    onChange={(e) => setOptMaterialId(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold"
                  >
                    <option value="">-- Không trừ kho --</option>
                    {materials.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.unit})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Định lượng trừ
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    disabled={!optMaterialId}
                    value={optMaterialAmount}
                    onChange={(e) => setOptMaterialAmount(e.target.value)}
                    placeholder="VD: 30"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold disabled:bg-slate-100"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-4">
                <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-800">
                  <input
                    type="checkbox"
                    checked={optIsDefault}
                    onChange={(e) => setOptIsDefault(e.target.checked)}
                  />
                  Chọn sẵn mặc định
                </label>
                <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-800">
                  <input
                    type="checkbox"
                    checked={optIsAvailable}
                    onChange={(e) => setOptIsAvailable(e.target.checked)}
                  />
                  Còn hàng (không 86)
                </label>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setOptionModalMode(null)}
                  className="h-9 rounded-lg border border-slate-300 px-4 text-xs font-bold text-slate-700"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={savingOption}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 text-xs font-bold text-white"
                >
                  {savingOption ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Save size={14} />
                  )}
                  Lưu tùy chọn
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: CREATE / EDIT QUICK NOTE (G8) ==================== */}
      {qnModalMode && (
        <div
          className="fixed inset-0 z-[105] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !qnSaving) setQnModalMode(null);
          }}
        >
          <div className="w-full max-w-md overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <div className="text-xs font-bold uppercase text-[#0066cc]">
                  Ghi chú nhanh 1 chạm (POS & QR)
                </div>
                <h2 className="text-base font-black text-slate-900">
                  {qnModalMode === "create"
                    ? "Thêm ghi chú nhanh mới"
                    : "Cập nhật ghi chú nhanh"}
                </h2>
              </div>
              <button
                type="button"
                disabled={qnSaving}
                onClick={() => setQnModalMode(null)}
                className="inline-flex h-8 w-8 items-center justify-center rounded bg-slate-100 text-slate-700"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveQuickNote(e)} className="space-y-4 p-5">
              {qnFormError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                >
                  {qnFormError}
                </div>
              )}

              <div>
                <label className="block text-xs font-bold uppercase text-slate-700">
                  Nội dung ghi chú <span className="text-rose-600">*</span>
                </label>
                <input
                  required
                  maxLength={120}
                  value={qnLabel}
                  onChange={(e) => setQnLabel(e.target.value)}
                  placeholder="VD: Không hành, Ít đá, Mang về, Ít cay..."
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-semibold outline-none focus:border-[#0066cc]"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Danh mục áp dụng
                  </label>
                  <select
                    value={qnCategoryId}
                    onChange={(e) => setQnCategoryId(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold outline-none focus:border-[#0066cc]"
                  >
                    <option value="">Tất cả danh mục</option>
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700">
                    Thứ tự hiển thị
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={10000}
                    value={qnSortOrder}
                    onChange={(e) => setQnSortOrder(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-bold outline-none focus:border-[#0066cc]"
                  />
                </div>
              </div>

              {qnModalMode === "create" && isHqAdmin && (
                <label className="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={qnIsGlobalScope}
                    onChange={(e) => setQnIsGlobalScope(e.target.checked)}
                  />
                  Áp dụng toàn hệ thống (bỏ chọn để chỉ áp dụng chi nhánh đang chọn)
                </label>
              )}

              <label className="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={qnIsActive}
                  onChange={(e) => setQnIsActive(e.target.checked)}
                />
                Hiển thị trên màn hình gọi món POS & QR
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={qnSaving}
                  onClick={() => setQnModalMode(null)}
                  className="h-9 rounded-lg border border-slate-300 px-4 text-xs font-bold text-slate-700"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={qnSaving}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 text-xs font-bold text-white hover:bg-[#0052a3] disabled:opacity-50"
                >
                  {qnSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                  {qnModalMode === "create" ? "Thêm ghi chú" : "Lưu thay đổi"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: DELETE QUICK NOTE ==================== */}
      {deletingQuickNote && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md overflow-hidden rounded-lg bg-white shadow-2xl">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-black text-slate-900">Xác nhận xóa ghi chú nhanh</h2>
            </div>
            <div className="p-5 text-sm text-slate-700">
              Bạn có chắc chắn muốn xóa ghi chú nhanh{" "}
              <strong className="font-black text-slate-900">
                &quot;{deletingQuickNote.label}&quot;
              </strong>
              ?
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                disabled={qnBusyId === deletingQuickNote.id}
                onClick={() => setDeletingQuickNote(null)}
                className="h-9 rounded-lg border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={qnBusyId === deletingQuickNote.id}
                onClick={() => void handleConfirmDeleteQuickNote()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-4 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {qnBusyId === deletingQuickNote.id ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Trash2 size={14} />
                )}
                Xóa ghi chú
              </button>
            </div>
          </div>
        </div>
      )}
      <ImportExcelModal<MenuExcelRow>
        open={importExcelOpen}
        onClose={() => setImportExcelOpen(false)}
        title="Nhập thực đơn từ Excel"
        subtitle="Tải file mẫu, điền danh sách món ăn / đồ uống / dịch vụ tính giờ rồi nhập hàng loạt."
        templateFilename="mau-thuc-don.xlsx"
        sheetName="Thực đơn"
        columns={MENU_EXCEL_COLUMNS}
        exampleRows={[
          {
            name: "Phở Bò Đặc Biệt",
            categoryName: "Món chính",
            unit: "Tô",
            price: 65000,
            sku: "PHO-DB",
            station: "HOT",
            productType: "STANDARD",
          },
        ]}
        onCommit={handleImportMenuExcel}
      />
    </AppShell>
  );
}
