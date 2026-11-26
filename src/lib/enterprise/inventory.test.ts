import { describe, expect, it, vi } from "vitest";
import { DocumentType, TransactionType } from "@prisma/client";
import {
  ExpiredInventoryError,
  InsufficientInventoryError,
  InventoryDocumentError,
  applyInventoryDocumentStockInTx,
  deductInventory,
  getFlattenedBOM,
  restoreInventory,
  type InventoryTx,
} from "@/lib/enterprise/inventory";

function flattenSqlStrings(sqlObj: unknown): string {
  if (sqlObj && typeof sqlObj === "object" && "strings" in sqlObj) {
    const strings = (sqlObj as { strings?: unknown }).strings;
    if (Array.isArray(strings)) {
      return strings.join("?");
    }
  }
  return String(sqlObj ?? "");
}

