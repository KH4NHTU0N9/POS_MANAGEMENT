"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { Socket } from "socket.io-client";
import {
  getSocket,
  joinBranch,
  resetSocketForSession,
  subscribeBfcacheResync,
} from "@/lib/socketClient";
import { toNumber } from "@/lib/format";
import {
  buildDraftDiscountInput,
  buildOrderPricingPreview,
  createClientUuid,
  createInitialDraft,
  DEFAULT_SESSION_SETTINGS,
  extractApiCode,
  extractApiError,
  isActiveUnpaidOrder,
  isUnapprovedQrOrder,
  makeLineKey,
  playPaymentChime,
  readOfflineQueue,
  WALKIN_CUSTOMER,
  writeOfflineQueue,
  type CourseHoldState,
  type DraftLine,
  type DraftSale,
  type MobilePanel,
  type OfflineQueuedOrder,
  type OverridePromptRequest,
  type PosAuthUser,
  type PosBranch,
  type PosCustomer,
  type PosOrder,
  type PosOrderItem,
  type PosProduct,
  type PosPromotion,
  type PosSessionContext,
  type PosSessionSettings,
  type PosShift,
  type PosTable,
  type PosVariant,
  type PosVoidReason,
  type PrintBillMeta,
  type QrServiceRequestAlert,
  type ResolvedDraftLine,
  type SaleMode,
  type ToastMessage,
} from "./types";

export function extractDraftPricingPatchFromOrder(order: PosOrder | null): Partial<DraftSale> {
  if (!order) {
    return {
      customerId: WALKIN_CUSTOMER.id,
      guestCount: 1,
      note: "",
      discountType: "VND",
      discountValue: 0,
      surcharge: 0,
      promoCode: "",
      linkedOrderId: null,
    };
  }
  const disc = order.pricing?.orderDiscount;
  return {
    customerId: order.customer?.id ?? WALKIN_CUSTOMER.id,
    guestCount: Math.max(1, order.guestCount ?? 1),
    note: order.note ?? "",
    discountType: disc?.type === "PERCENT" ? "PERCENT" : "VND",
    discountValue: disc && disc.type !== "NONE" ? toNumber(disc.value, 0) : 0,
    surcharge: Math.max(0, toNumber(order.pricing?.surcharge, 0)),
    promoCode: order.pricing?.promoCode ?? "",
    linkedOrderId: order.id,
  };
}

type PosSnapshot = {
  currentUser: PosAuthUser | null;
  branchList: PosBranch[];
  resolvedBranch: string;
  products: PosProduct[] | null;
  requiresAuth: boolean;
  sessionContext: PosSessionContext | null;
  fallbackShift: PosShift | null;
  tables: PosTable[] | null;
  orders: PosOrder[] | null;
  customers: PosCustomer[] | null;
};

