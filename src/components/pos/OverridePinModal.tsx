"use client";

import { useState } from "react";
import { KeyRound, ShieldCheck, X } from "lucide-react";
import { extractApiError, type OverridePromptRequest } from "./types";

type OverridePinModalProps = {
  request: OverridePromptRequest | null;
  onClose: () => void;
};

