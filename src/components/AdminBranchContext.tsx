"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from "react";
import { usePathname } from "next/navigation";

export type AdminBranchOption = {
  id: string;
  name: string;
  address?: string | null;
  taxRate?: number;
  serviceChargeRate?: number;
};

export type AdminShellUser = {
  id: string;
  name?: string;
  email: string | null;
  phone: string | null;
  branchId: string | null;
  channel: string;
  role: string;
  permissions: string[];
};

export type AdminBranchContextValue = {
  user: AdminShellUser | null;
  branches: AdminBranchOption[];
  activeBranchId: string | null;
  effectiveBranchId: string | null;
  isHqAggregate: boolean;
  setActiveBranchId: (branchId: string | null) => void;
  withBranchParam: (url: string, options?: { allowAggregate?: boolean }) => string;
};

const STORAGE_KEY = "krinnt_active_branch_id";
const SSR_SNAPSHOT = "__SSR__";
const SNAPSHOT_SEP = "\u0000";

const AGGREGATE_SUPPORTED_PATHS = new Set<string>(["/admin", "/admin/reports"]);

const DEFAULT_FALLBACK_VALUE: AdminBranchContextValue = {
  user: null,
  branches: [],
  activeBranchId: null,
  effectiveBranchId: null,
  isHqAggregate: false,
  setActiveBranchId: () => {},
  withBranchParam: (url: string) => url,
};

const AdminBranchContext = createContext<AdminBranchContextValue>(DEFAULT_FALLBACK_VALUE);

const storeListeners = new Set<() => void>();

function emitBranchStoreChange(): void {
  for (const listener of storeListeners) {
    listener();
  }
}

function subscribeBranchStore(callback: () => void): () => void {
  storeListeners.add(callback);

  if (typeof window === "undefined") {
    return () => {
      storeListeners.delete(callback);
    };
  }

  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === STORAGE_KEY) {
      callback();
    }
  };
  const handlePopState = () => {
    callback();
  };

  window.addEventListener("storage", handleStorage);
  window.addEventListener("popstate", handlePopState);

  return () => {
    storeListeners.delete(callback);
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener("popstate", handlePopState);
  };
}

function getServerBranchSnapshot(): string {
  return SSR_SNAPSHOT;
}

function getClientBranchSnapshot(): string {
  if (typeof window === "undefined") {
    return SSR_SNAPSHOT;
  }

  let urlBranch = "";
  try {
    urlBranch = new URLSearchParams(window.location.search).get("branchId")?.trim() ?? "";
  } catch {
    urlBranch = "";
  }

  let storedBranch = "";
  try {
    storedBranch = window.localStorage.getItem(STORAGE_KEY)?.trim() ?? "";
  } catch {
    storedBranch = "";
  }

  return `${urlBranch}${SNAPSHOT_SEP}${storedBranch}`;
}

export function isAggregateSupportedPath(pathname: string | null): boolean {
  if (!pathname) return false;
  return AGGREGATE_SUPPORTED_PATHS.has(pathname);
}

function appendOrReplaceBranchParam(url: string, branchValue: string): string {
  const hashIndex = url.indexOf("#");
  const baseAndQuery = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : "";

  const queryIndex = baseAndQuery.indexOf("?");
  const basePath = queryIndex >= 0 ? baseAndQuery.slice(0, queryIndex) : baseAndQuery;
  const existingQuery = queryIndex >= 0 ? baseAndQuery.slice(queryIndex + 1) : "";

  const params = new URLSearchParams(existingQuery);
  params.set("branchId", branchValue);
  const serialized = params.toString();

  return serialized ? `${basePath}?${serialized}${hash}` : `${basePath}${hash}`;
}

