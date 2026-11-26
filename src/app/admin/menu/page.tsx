"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  FlaskConical,
  Layers,
  Loader2,
  Lock,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { buildCsv } from "@/lib/csv";
import { formatVnd, getVnDateKey, toNumber } from "@/lib/format";

type KitchenStation = "HOT" | "COLD" | "BAR";
type MenuTab = "products" | "modifiers" | "bom" | "pricing";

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

