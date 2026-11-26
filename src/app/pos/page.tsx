"use client";

import { useMemo } from "react";
import { AlertCircle, CheckCircle2, ChefHat, ReceiptText, Table2, X } from "lucide-react";
import { PrintBill } from "@/components/PrintBill";
import { toNumber } from "@/lib/format";
import { PosTopBar } from "@/components/pos/PosTopBar";
import { TableFloorPanel } from "@/components/pos/TableFloorPanel";
import { MenuCatalogPanel } from "@/components/pos/MenuCatalogPanel";
import { OrderCartPanel } from "@/components/pos/OrderCartPanel";
import { VariantModifierModal } from "@/components/pos/VariantModifierModal";
import { SplitMergeTransferModal } from "@/components/pos/SplitMergeTransferModal";
import { MultiTenderCheckoutModal } from "@/components/pos/MultiTenderCheckoutModal";
import { ShiftDrawerModal } from "@/components/pos/ShiftDrawerModal";
import { OverridePinModal } from "@/components/pos/OverridePinModal";
import { QrApprovalDrawer } from "@/components/pos/QrApprovalDrawer";
import { OfflineQueueDrawer } from "@/components/pos/OfflineQueueDrawer";
import { PosLoginModal } from "@/components/pos/PosLoginModal";
import {
  extractDraftPricingPatchFromOrder,
  usePosWorkspace,
} from "@/components/pos/usePosWorkspace";
import {
  getOrderLocationLabel,
  isActiveUnpaidOrder,
  WALKIN_CUSTOMER,
  writeOfflineQueue,
} from "@/components/pos/types";

