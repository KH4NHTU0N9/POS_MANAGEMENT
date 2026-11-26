"use client";

import { useState } from "react";
import Link from "next/link";
import { KeyRound, ShieldAlert, X } from "lucide-react";
import { extractApiError, type PosBranch } from "./types";

type PosLoginModalProps = {
  open: boolean;
  canDismiss: boolean;
  branches: PosBranch[];
  defaultBranchId: string;
  onClose: () => void;
  onLoginSuccess: () => Promise<void>;
};

