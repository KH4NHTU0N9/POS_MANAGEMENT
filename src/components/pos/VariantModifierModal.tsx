"use client";

import { useMemo, useState } from "react";
import { AlertCircle, Minus, PauseCircle, Plus, X } from "lucide-react";
import { formatVnd, toNumber } from "@/lib/format";
import {
  parseNonNegativeNumber,
  type CourseHoldState,
  type PosProduct,
} from "./types";

type VariantModifierModalProps = {
  product: PosProduct;
  onClose: () => void;
  onConfirm: (params: {
    variantId: string;
    quantity: number;
    note: string;
    course: number;
    holdState: CourseHoldState;
    seatLabel: string;
    modifierOptionIds: string[];
    modifierNames: string[];
    modifierExtraPrice: number;
  }) => void;
};

function computeInitialModifierIds(product: PosProduct): string[] {
  const initial: string[] = [];
  for (const group of product.modifierGroups ?? []) {
    let count = 0;
    for (const opt of group.options ?? []) {
      if (opt.isDefault === true && opt.isAvailable !== false) {
        if (group.maxSelect > 0 && count >= group.maxSelect) break;
        initial.push(opt.id);
        count += 1;
      }
    }
  }
  return initial;
}

