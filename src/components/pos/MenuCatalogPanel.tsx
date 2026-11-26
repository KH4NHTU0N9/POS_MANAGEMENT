"use client";

import { useMemo, useState, type RefObject } from "react";
import { Ban, CheckCircle2, ChefHat, Plus, Search, X } from "lucide-react";
import { formatVnd } from "@/lib/format";
import type { PosProduct, PosVariant, ResolvedDraftLine } from "./types";

type MenuCatalogPanelProps = {
  products: PosProduct[];
  draftLines: ResolvedDraftLine[];
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  loadingData: boolean;
  visible: boolean;
  canManage86: boolean;
  toggling86Id: string | null;
  onProductClick: (product: PosProduct) => void;
  onSkuEnterAdd: (skuOrQuery: string) => void;
  onToggleVariant86: (variant: PosVariant, productName: string) => void;
};

