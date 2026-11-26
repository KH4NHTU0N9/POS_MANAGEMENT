"use client";

import { useState } from "react";
import { BellRing, Check, CreditCard, QrCode, Utensils, Wallet, X } from "lucide-react";
import { formatVnd } from "@/lib/format";
import {
  extractApiError,
  getOrderLocationLabel,
  type PosOrder,
  type QrServiceRequestAlert,
} from "./types";

type QrApprovalDrawerProps = {
  open: boolean;
  pendingQrOrders: PosOrder[];
  serviceRequests: QrServiceRequestAlert[];
  onClose: () => void;
  onApprovedOrRejected: (message: string) => Promise<void>;
  onJumpToTable: (tableId: string) => void;
  onDismissServiceRequest: (id: string) => void;
};

function getServiceRequestLabel(type: QrServiceRequestAlert["type"]): {
  label: string;
  icon: React.ReactNode;
  badgeClass: string;
} {
  switch (type) {
    case "CALL_WAITER":
      return {
        label: "Gọi nhân viên",
        icon: <BellRing size={13} />,
        badgeClass: "bg-amber-100 text-amber-900",
      };
    case "REQUEST_BILL_CASH":
      return {
        label: "Yêu cầu tính tiền (Tiền mặt)",
        icon: <Wallet size={13} />,
        badgeClass: "bg-emerald-100 text-emerald-900",
      };
    case "REQUEST_BILL_CARD":
      return {
        label: "Yêu cầu tính tiền (Thẻ)",
        icon: <CreditCard size={13} />,
        badgeClass: "bg-blue-100 text-blue-900",
      };
    case "REQUEST_BILL_VIETQR":
      return {
        label: "Yêu cầu tính tiền (VietQR)",
        icon: <QrCode size={13} />,
        badgeClass: "bg-indigo-100 text-indigo-900",
      };
  }
}

