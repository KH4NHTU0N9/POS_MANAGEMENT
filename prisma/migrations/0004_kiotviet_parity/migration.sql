-- CreateEnum
CREATE TYPE "ReservationStatus" AS ENUM ('PENDING', 'CONFIRMED', 'SEATED', 'CANCELLED', 'NO_SHOW');

-- AlterTable: Product (unit, allowDecimalQty, isOpenPrice for KiotViet G8)
ALTER TABLE "Product"
  ADD COLUMN "unit" TEXT NOT NULL DEFAULT 'Phần',
  ADD COLUMN "allowDecimalQty" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "isOpenPrice" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable: Supplier (accounts payable debt, taxCode, note for KiotViet G6)
ALTER TABLE "Supplier"
  ADD COLUMN "debt" DECIMAL(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN "taxCode" TEXT,
  ADD COLUMN "note" TEXT;

-- AlterTable: InventoryDocument (paidAmount for partial/credit PO & GRN)
ALTER TABLE "InventoryDocument"
  ADD COLUMN "paidAmount" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- AlterTable: Order (loyalty points redemption for KiotViet G2)
ALTER TABLE "Order"
  ADD COLUMN "pointsRedeemed" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "pointsDiscount" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- AlterTable: OrderItem (upgrade quantity Int -> DECIMAL(12,3) for decimal kg/weight sales G8)
ALTER TABLE "OrderItem"
  ALTER COLUMN "quantity" TYPE DECIMAL(12,3) USING "quantity"::DECIMAL(12,3);

-- AlterTable: CashEntry (optional supplierId link for supplier payable settlements)
ALTER TABLE "CashEntry"
  ADD COLUMN "supplierId" TEXT;

-- CreateTable: OrderTable (M:N physical table binding for group orders G9)
CREATE TABLE "OrderTable" (
  "orderId" TEXT NOT NULL,
  "tableId" TEXT NOT NULL,
  "isPrimary" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OrderTable_pkey" PRIMARY KEY ("orderId", "tableId")
);

-- CreateTable: Reservation (table booking, deposit & pre-orders G1)
CREATE TABLE "Reservation" (
  "id" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "customerId" TEXT,
  "customerName" TEXT NOT NULL,
  "customerPhone" TEXT NOT NULL,
  "guestCount" INTEGER NOT NULL DEFAULT 2,
  "reservedAt" TIMESTAMP(3) NOT NULL,
  "durationMinutes" INTEGER NOT NULL DEFAULT 120,
  "tableId" TEXT,
  "status" "ReservationStatus" NOT NULL DEFAULT 'CONFIRMED',
  "depositAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "depositMethod" "PaymentMethod",
  "preOrderItems" JSONB,
  "note" TEXT,
  "orderId" TEXT,
  "createdByUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "Reservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable: QuickNote (1-tap kitchen/order note chips per category G5)
CREATE TABLE "QuickNote" (
  "id" TEXT NOT NULL,
  "branchId" TEXT,
  "categoryId" TEXT,
  "label" TEXT NOT NULL,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "QuickNote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CashEntry_supplierId_idx" ON "CashEntry"("supplierId");
CREATE INDEX "OrderTable_tableId_idx" ON "OrderTable"("tableId");
CREATE UNIQUE INDEX "Reservation_orderId_key" ON "Reservation"("orderId");
CREATE UNIQUE INDEX "Reservation_branchId_code_key" ON "Reservation"("branchId", "code");
CREATE INDEX "Reservation_branchId_reservedAt_status_idx" ON "Reservation"("branchId", "reservedAt", "status");
CREATE INDEX "Reservation_tableId_reservedAt_idx" ON "Reservation"("tableId", "reservedAt");
CREATE INDEX "Reservation_customerId_idx" ON "Reservation"("customerId");
CREATE INDEX "QuickNote_branchId_categoryId_isActive_idx" ON "QuickNote"("branchId", "categoryId", "isActive");

-- AddForeignKey
ALTER TABLE "CashEntry"
  ADD CONSTRAINT "CashEntry_supplierId_fkey"
  FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "OrderTable"
  ADD CONSTRAINT "OrderTable_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "OrderTable"
  ADD CONSTRAINT "OrderTable_tableId_fkey"
  FOREIGN KEY ("tableId") REFERENCES "Table"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Reservation"
  ADD CONSTRAINT "Reservation_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Reservation"
  ADD CONSTRAINT "Reservation_customerId_fkey"
  FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Reservation"
  ADD CONSTRAINT "Reservation_tableId_fkey"
  FOREIGN KEY ("tableId") REFERENCES "Table"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Reservation"
  ADD CONSTRAINT "Reservation_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Reservation"
  ADD CONSTRAINT "Reservation_createdByUserId_fkey"
  FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "QuickNote"
  ADD CONSTRAINT "QuickNote_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "QuickNote"
  ADD CONSTRAINT "QuickNote_categoryId_fkey"
  FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CHECK Constraints: non-negative payables, deposits, loyalty & valid guest/duration ranges
ALTER TABLE "Supplier"
  ADD CONSTRAINT "Supplier_debt_non_negative_chk" CHECK ("debt" >= 0);

ALTER TABLE "InventoryDocument"
  ADD CONSTRAINT "InventoryDocument_paidAmount_non_negative_chk" CHECK ("paidAmount" >= 0);

ALTER TABLE "Order"
  ADD CONSTRAINT "Order_pointsRedeemed_non_negative_chk" CHECK ("pointsRedeemed" >= 0),
  ADD CONSTRAINT "Order_pointsDiscount_non_negative_chk" CHECK ("pointsDiscount" >= 0);

ALTER TABLE "Reservation"
  ADD CONSTRAINT "Reservation_depositAmount_non_negative_chk" CHECK ("depositAmount" >= 0),
  ADD CONSTRAINT "Reservation_guestCount_positive_chk" CHECK ("guestCount" > 0),
  ADD CONSTRAINT "Reservation_durationMinutes_positive_chk" CHECK ("durationMinutes" > 0);
