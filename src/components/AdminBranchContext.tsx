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
  twoFactorEnabled?: boolean;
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

export function AdminBranchProvider({
  initialUser,
  initialBranches,
  children,
}: {
  initialUser: AdminShellUser | null;
  initialBranches: AdminBranchOption[];
  children: React.ReactNode;
}): React.ReactElement {
  const pathname = usePathname();
  const browserSnapshot = useSyncExternalStore(
    subscribeBranchStore,
    getClientBranchSnapshot,
    getServerBranchSnapshot,
  );

  const branchIds = useMemo(
    () => new Set(initialBranches.map((branch) => branch.id)),
    [initialBranches],
  );
  const firstBranchId = initialBranches[0]?.id ?? null;
  const userBranchId = initialUser?.branchId ?? null;
  const isHqAdmin = Boolean(initialUser?.role === "ADMIN" && !userBranchId);
  const allowAggregateOnRoute = isAggregateSupportedPath(pathname);

  const activeBranchId = useMemo<string | null>(() => {
    // 1. Branch-locked account (e.g. MANAGER) always stays scoped to their assigned branch.
    if (userBranchId) {
      return userBranchId;
    }

    // Non-HQ user without branchId falls back to first branch if any.
    if (!isHqAdmin) {
      return firstBranchId;
    }

    // During SSR hydration pass, default deterministically to first branch.
    if (browserSnapshot === SSR_SNAPSHOT) {
      return firstBranchId;
    }

    const sepIdx = browserSnapshot.indexOf(SNAPSHOT_SEP);
    const urlBranch = sepIdx >= 0 ? browserSnapshot.slice(0, sepIdx) : "";
    const storedBranch = sepIdx >= 0 ? browserSnapshot.slice(sepIdx + 1) : "";

    // 2. URL ?branchId= takes priority when valid (or "ALL" on aggregate-enabled routes).
    if (urlBranch) {
      if (urlBranch.toUpperCase() === "ALL") {
        return allowAggregateOnRoute ? null : firstBranchId;
      }
      if (branchIds.has(urlBranch)) {
        return urlBranch;
      }
    }

    // 3. Fallback to persisted localStorage preference.
    if (storedBranch) {
      if (storedBranch.toUpperCase() === "ALL") {
        return allowAggregateOnRoute ? null : firstBranchId;
      }
      if (branchIds.has(storedBranch)) {
        return storedBranch;
      }
    }

    // 4. Final default: first active branch.
    return firstBranchId;
  }, [
    allowAggregateOnRoute,
    branchIds,
    browserSnapshot,
    firstBranchId,
    isHqAdmin,
    userBranchId,
  ]);

  const effectiveBranchId = useMemo<string | null>(() => {
    if (activeBranchId && activeBranchId !== "ALL") {
      return activeBranchId;
    }
    return userBranchId ?? firstBranchId;
  }, [activeBranchId, firstBranchId, userBranchId]);

  const isHqAggregate = Boolean(isHqAdmin && activeBranchId === null);

  const setActiveBranchId = useCallback(
    (branchId: string | null) => {
      // Branch-locked accounts cannot switch branch scope.
      if (userBranchId) {
        return;
      }

      const cleaned =
        typeof branchId === "string" && branchId.trim().length > 0
          ? branchId.trim()
          : null;
      const isAll = cleaned === null || cleaned.toUpperCase() === "ALL";
      const nextStored = isAll ? "ALL" : cleaned;

      if (!isAll && !branchIds.has(nextStored)) {
        return;
      }

      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(STORAGE_KEY, nextStored);
        } catch {
          // Ignore storage quota or private-browsing exceptions
        }

        try {
          const url = new URL(window.location.href);
          url.searchParams.set("branchId", nextStored);
          const nextRelative = `${url.pathname}${url.search}${url.hash}`;
          window.history.replaceState(window.history.state, "", nextRelative);
        } catch {
          // Ignore History API exceptions
        }
      }

      emitBranchStoreChange();
    },
    [branchIds, userBranchId],
  );

  const withBranchParam = useCallback(
    (url: string, options?: { allowAggregate?: boolean }): string => {
      const allowAggregate = options?.allowAggregate === true;
      const targetBranch =
        allowAggregate && isHqAggregate ? "ALL" : effectiveBranchId;
      if (!targetBranch) {
        return url;
      }
      return appendOrReplaceBranchParam(url, targetBranch);
    },
    [effectiveBranchId, isHqAggregate],
  );

  const value = useMemo<AdminBranchContextValue>(
    () => ({
      user: initialUser,
      branches: initialBranches,
      activeBranchId,
      effectiveBranchId,
      isHqAggregate,
      setActiveBranchId,
      withBranchParam,
    }),
    [
      activeBranchId,
      effectiveBranchId,
      initialBranches,
      initialUser,
      isHqAggregate,
      setActiveBranchId,
      withBranchParam,
    ],
  );

  return (
    <AdminBranchContext.Provider value={value}>
      {children}
    </AdminBranchContext.Provider>
  );
}

export function useAdminBranch(): AdminBranchContextValue {
  return useContext(AdminBranchContext);
}
