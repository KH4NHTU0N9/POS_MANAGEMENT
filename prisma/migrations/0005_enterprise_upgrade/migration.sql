-- Enterprise Upgrade (Phases 1-5): Timed Service, 2FA TOTP, Internal Use, Delivery Partners,
-- Batch Vouchers, HR Suite (Schedules, Attendance, Commissions, Payroll), E-Invoice, Marketing, Printers

-- 1. Extend existing enums (NOTE: do not reference 'INTERNAL_USE' in defaults/checks/DML in this transaction)
ALTER TYPE "TransactionType" ADD VALUE IF NOT EXISTS 'INTERNAL_USE';
ALTER TYPE "DocumentType" ADD VALUE IF NOT EXISTS 'INTERNAL_USE';

-- 2. Create new enums
CREATE TYPE "ProductType" AS ENUM ('STANDARD', 'COMBO', 'TIMED_SERVICE');
CREATE TYPE "CustomerType" AS ENUM ('INDIVIDUAL', 'COMPANY');
CREATE TYPE "SalaryType" AS ENUM ('HOURLY', 'SHIFT', 'DAILY', 'MONTHLY');
CREATE TYPE "VoucherCodeStatus" AS ENUM ('AVAILABLE', 'REDEEMED', 'EXPIRED', 'DISABLED');
CREATE TYPE "WorkScheduleStatus" AS ENUM ('SCHEDULED', 'CONFIRMED', 'ABSENT', 'COMPLETED', 'CANCELLED');
CREATE TYPE "AttendanceMethod" AS ENUM ('QR', 'PIN', 'MANUAL', 'DEVICE');
CREATE TYPE "AttendanceStatus" AS ENUM ('PRESENT', 'LATE', 'EARLY_LEAVE', 'LATE_AND_EARLY', 'HALF_DAY', 'ABSENT', 'ON_LEAVE');
CREATE TYPE "CommissionScope" AS ENUM ('ORDER_REVENUE', 'PRODUCT_ITEM', 'SERVICE_PERFORMED');
CREATE TYPE "PaysheetStatus" AS ENUM ('DRAFT', 'FINALIZED', 'PAID', 'CANCELLED');
CREATE TYPE "EInvoiceProvider" AS ENUM ('SANDBOX', 'MISA_MEINVOICE', 'VNPT_INVOICE', 'VIETTEL_SINVOICE');
CREATE TYPE "EInvoiceStatus" AS ENUM ('DRAFT', 'ISSUED', 'CANCELLED', 'ERROR');
CREATE TYPE "MarketingChannel" AS ENUM ('ZALO_ZNS', 'SMS', 'EMAIL');
CREATE TYPE "MarketingSegment" AS ENUM ('BIRTHDAY', 'VIP', 'INACTIVE_30D', 'EXPIRING_POINTS', 'ALL_CUSTOMERS', 'CUSTOM');
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'SENT', 'FAILED');
CREATE TYPE "DeliveryLogStatus" AS ENUM ('QUEUED', 'SENT', 'DELIVERED', 'FAILED', 'SANDBOX_PREVIEW');
CREATE TYPE "PrinterStation" AS ENUM ('HOT', 'COLD', 'BAR', 'CASHIER');
CREATE TYPE "PrinterMode" AS ENUM ('BROWSER', 'ESCPOS_BRIDGE');

-- 3. Alter existing tables
ALTER TABLE "Branch"
  ADD COLUMN "slug" TEXT;

ALTER TABLE "User"
  ADD COLUMN "twoFactorEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "twoFactorSecretEnc" TEXT,
  ADD COLUMN "twoFactorBackupCodesHash" JSONB,
  ADD COLUMN "baseSalary" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "salaryType" "SalaryType" NOT NULL DEFAULT 'MONTHLY',
  ADD COLUMN "attendanceCode" TEXT,
  ADD COLUMN "department" TEXT,
  ADD COLUMN "jobTitle" TEXT;

ALTER TABLE "Product"
  ADD COLUMN "productType" "ProductType" NOT NULL DEFAULT 'STANDARD',
  ADD COLUMN "billingUnitMinutes" INTEGER,
  ADD COLUMN "hourlyRate" INTEGER,
  ADD COLUMN "minChargeMinutes" INTEGER,
  ADD COLUMN "roundingMinutes" INTEGER;

ALTER TABLE "Customer"
  ADD COLUMN "email" TEXT,
  ADD COLUMN "birthday" TIMESTAMP(3),
  ADD COLUMN "address" TEXT,
  ADD COLUMN "taxCode" TEXT,
  ADD COLUMN "customerType" "CustomerType" NOT NULL DEFAULT 'INDIVIDUAL',
  ADD COLUMN "creditLimit" INTEGER,
  ADD COLUMN "debtDueDate" TIMESTAMP(3);

ALTER TABLE "Order"
  ADD COLUMN "deliveryPartnerId" TEXT,
  ADD COLUMN "externalOrderCode" TEXT,
  ADD COLUMN "deliveryFee" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "commissionAmount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "sellerUserId" TEXT,
  ADD COLUMN "customerPhone" TEXT,
  ADD COLUMN "customerAddress" TEXT,
  ADD COLUMN "orderSource" TEXT;

ALTER TABLE "OrderItem"
  ADD COLUMN "startedAt" TIMESTAMP(3),
  ADD COLUMN "endedAt" TIMESTAMP(3),
  ADD COLUMN "pausedAt" TIMESTAMP(3),
  ADD COLUMN "pausedSeconds" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "isTimedService" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "servedByUserId" TEXT;

-- 4. Deterministic backfill for Branch.slug before unique index creation
DO $$
DECLARE
  rec RECORD;
  base_slug TEXT;
  candidate TEXT;
  suffix INTEGER;
BEGIN
  FOR rec IN SELECT "id", "name" FROM "Branch" WHERE "slug" IS NULL ORDER BY "createdAt" ASC, "id" ASC LOOP
    base_slug := lower(translate(
      rec."name",
      'áàảãạăắằẳẵặâấầẩẫậđéèẻẽẹêếềểễệíìỉĩịóòỏõọôốồổỗộơớờởỡợúùủũụưứừửữựýỳỷỹỵÁÀẢÃẠĂẮẰẲẴẶÂẤẦẨẪẬĐÉÈẺẼẸÊẾỀỂỄỆÍÌỈĨỊÓÒỎÕỌÔỐỒỔỖỘƠỚỜỞỠỢÚÙỦŨỤƯỨỪỬỮỰÝỲỶỸỴ',
      'aaaaaaaaaaaaaaaaadeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyaaaaaaaaaaaaaaaaadeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyy'
    ));
    base_slug := regexp_replace(base_slug, '[^a-z0-9]+', '-', 'g');
    base_slug := trim(both '-' from base_slug);
    IF base_slug = '' OR base_slug IS NULL THEN
      base_slug := 'branch';
    END IF;
    candidate := base_slug;
    suffix := 1;
    WHILE EXISTS (SELECT 1 FROM "Branch" WHERE "slug" = candidate AND "id" <> rec."id") LOOP
      suffix := suffix + 1;
      candidate := base_slug || '-' || suffix::TEXT;
    END LOOP;
    UPDATE "Branch" SET "slug" = candidate WHERE "id" = rec."id";
  END LOOP;
END $$;

-- 5. Create new tables
CREATE TABLE "DeliveryPartner" (
  "id" TEXT NOT NULL,
  "branchId" TEXT,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "commissionRate" DECIMAL(7,4) NOT NULL DEFAULT 0,
  "debt" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "webhookSecret" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "configJson" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "DeliveryPartner_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "VoucherBatch" (
  "id" TEXT NOT NULL,
  "hqId" TEXT,
  "branchId" TEXT,
  "name" TEXT NOT NULL,
  "prefix" TEXT NOT NULL,
  "discountType" TEXT NOT NULL DEFAULT 'PERCENT',
  "discountValue" INTEGER NOT NULL,
  "maxDiscount" INTEGER,
  "minOrderAmount" INTEGER NOT NULL DEFAULT 0,
  "usageLimitPerCode" INTEGER NOT NULL DEFAULT 1,
  "targetGroup" TEXT,
  "totalCodes" INTEGER NOT NULL DEFAULT 0,
  "startAt" TIMESTAMP(3) NOT NULL,
  "endAt" TIMESTAMP(3),
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdByUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "VoucherBatch_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "VoucherCode" (
  "id" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "status" "VoucherCodeStatus" NOT NULL DEFAULT 'AVAILABLE',
  "usedCount" INTEGER NOT NULL DEFAULT 0,
  "redeemedAt" TIMESTAMP(3),
  "orderId" TEXT,
  "customerId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "VoucherCode_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "WorkShiftTemplate" (
  "id" TEXT NOT NULL,
  "branchId" TEXT,
  "name" TEXT NOT NULL,
  "startTime" TEXT NOT NULL,
  "endTime" TEXT NOT NULL,
  "breakMinutes" INTEGER NOT NULL DEFAULT 0,
  "standardWorkUnits" DECIMAL(4,2) NOT NULL DEFAULT 1,
  "graceLateMinutes" INTEGER NOT NULL DEFAULT 5,
  "latePenaltyPerUnit" INTEGER NOT NULL DEFAULT 0,
  "color" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "WorkShiftTemplate_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "WorkSchedule" (
  "id" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "shiftTemplateId" TEXT,
  "workDate" DATE NOT NULL,
  "shiftName" TEXT NOT NULL,
  "startTime" TEXT NOT NULL,
  "endTime" TEXT NOT NULL,
  "status" "WorkScheduleStatus" NOT NULL DEFAULT 'SCHEDULED',
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "WorkSchedule_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AttendanceLog" (
  "id" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "scheduleId" TEXT,
  "workDate" DATE NOT NULL,
  "checkInAt" TIMESTAMP(3),
  "checkOutAt" TIMESTAMP(3),
  "method" "AttendanceMethod" NOT NULL DEFAULT 'QR',
  "status" "AttendanceStatus" NOT NULL DEFAULT 'PRESENT',
  "lateMinutes" INTEGER NOT NULL DEFAULT 0,
  "earlyLeaveMinutes" INTEGER NOT NULL DEFAULT 0,
  "overtimeMinutes" INTEGER NOT NULL DEFAULT 0,
  "workUnits" DECIMAL(4,2) NOT NULL DEFAULT 1,
  "penaltyAmount" INTEGER NOT NULL DEFAULT 0,
  "overtimePay" INTEGER NOT NULL DEFAULT 0,
  "deviceRef" TEXT,
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "AttendanceLog_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CommissionRule" (
  "id" TEXT NOT NULL,
  "branchId" TEXT,
  "name" TEXT NOT NULL,
  "scope" "CommissionScope" NOT NULL DEFAULT 'ORDER_REVENUE',
  "roleName" TEXT,
  "productId" TEXT,
  "categoryId" TEXT,
  "ratePercent" DECIMAL(6,4) NOT NULL DEFAULT 0,
  "fixedAmount" INTEGER NOT NULL DEFAULT 0,
  "minOrderAmount" INTEGER NOT NULL DEFAULT 0,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "CommissionRule_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Paysheet" (
  "id" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "periodMonth" INTEGER NOT NULL,
  "periodYear" INTEGER NOT NULL,
  "periodStart" TIMESTAMP(3) NOT NULL,
  "periodEnd" TIMESTAMP(3) NOT NULL,
  "status" "PaysheetStatus" NOT NULL DEFAULT 'DRAFT',
  "totalAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "paidAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "finalizedAt" TIMESTAMP(3),
  "paidAt" TIMESTAMP(3),
  "createdByUserId" TEXT,
  "cashEntryId" TEXT,
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "Paysheet_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Payslip" (
  "id" TEXT NOT NULL,
  "paysheetId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "baseSalary" INTEGER NOT NULL DEFAULT 0,
  "workUnits" DECIMAL(6,2) NOT NULL DEFAULT 0,
  "workedHours" DECIMAL(8,2) NOT NULL DEFAULT 0,
  "basePay" INTEGER NOT NULL DEFAULT 0,
  "overtimeMinutes" INTEGER NOT NULL DEFAULT 0,
  "overtimePay" INTEGER NOT NULL DEFAULT 0,
  "commissionPay" INTEGER NOT NULL DEFAULT 0,
  "bonus" INTEGER NOT NULL DEFAULT 0,
  "latePenalty" INTEGER NOT NULL DEFAULT 0,
  "earlyLeavePenalty" INTEGER NOT NULL DEFAULT 0,
  "advanceDeduction" INTEGER NOT NULL DEFAULT 0,
  "otherDeductions" INTEGER NOT NULL DEFAULT 0,
  "netPay" INTEGER NOT NULL DEFAULT 0,
  "breakdown" JSONB,
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "Payslip_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EInvoiceRecord" (
  "id" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "provider" "EInvoiceProvider" NOT NULL DEFAULT 'SANDBOX',
  "status" "EInvoiceStatus" NOT NULL DEFAULT 'DRAFT',
  "invoiceNo" TEXT,
  "serial" TEXT,
  "templateCode" TEXT,
  "lookupCode" TEXT,
  "lookupUrl" TEXT,
  "buyerName" TEXT,
  "buyerTaxCode" TEXT,
  "buyerAddress" TEXT,
  "buyerEmail" TEXT,
  "subtotalAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "taxAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "totalAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "payloadXml" TEXT,
  "providerResponse" JSONB,
  "errorMessage" TEXT,
  "issuedAt" TIMESTAMP(3),
  "cancelledAt" TIMESTAMP(3),
  "createdByUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "EInvoiceRecord_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MarketingCampaign" (
  "id" TEXT NOT NULL,
  "branchId" TEXT,
  "name" TEXT NOT NULL,
  "channel" "MarketingChannel" NOT NULL DEFAULT 'ZALO_ZNS',
  "segment" "MarketingSegment" NOT NULL DEFAULT 'ALL_CUSTOMERS',
  "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
  "subject" TEXT,
  "templateContent" TEXT NOT NULL,
  "voucherBatchId" TEXT,
  "targetCount" INTEGER NOT NULL DEFAULT 0,
  "sentCount" INTEGER NOT NULL DEFAULT 0,
  "failedCount" INTEGER NOT NULL DEFAULT 0,
  "scheduledAt" TIMESTAMP(3),
  "sentAt" TIMESTAMP(3),
  "createdByUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "MarketingCampaign_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MarketingDeliveryLog" (
  "id" TEXT NOT NULL,
  "campaignId" TEXT NOT NULL,
  "customerId" TEXT,
  "channel" "MarketingChannel" NOT NULL,
  "recipient" TEXT NOT NULL,
  "renderedBody" TEXT NOT NULL,
  "status" "DeliveryLogStatus" NOT NULL DEFAULT 'QUEUED',
  "providerRef" TEXT,
  "errorMessage" TEXT,
  "sentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "MarketingDeliveryLog_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PrinterConfig" (
  "id" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "station" "PrinterStation" NOT NULL,
  "mode" "PrinterMode" NOT NULL DEFAULT 'BROWSER',
  "bridgeUrl" TEXT,
  "ipAddress" TEXT,
  "port" INTEGER NOT NULL DEFAULT 9100,
  "paperWidth" INTEGER NOT NULL DEFAULT 80,
  "copies" INTEGER NOT NULL DEFAULT 1,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "PrinterConfig_pkey" PRIMARY KEY ("id")
);

-- 6. Create unique & non-unique indexes
CREATE UNIQUE INDEX "Branch_slug_key" ON "Branch"("slug");
CREATE UNIQUE INDEX "User_attendanceCode_key" ON "User"("attendanceCode");
CREATE INDEX "Product_productType_idx" ON "Product"("productType");
CREATE INDEX "Customer_branchId_debtDueDate_idx" ON "Customer"("branchId", "debtDueDate");
CREATE INDEX "Customer_branchId_birthday_idx" ON "Customer"("branchId", "birthday");
CREATE INDEX "Order_deliveryPartnerId_idx" ON "Order"("deliveryPartnerId");
CREATE INDEX "Order_sellerUserId_idx" ON "Order"("sellerUserId");
CREATE INDEX "Order_branchId_externalOrderCode_idx" ON "Order"("branchId", "externalOrderCode");
CREATE INDEX "OrderItem_servedByUserId_idx" ON "OrderItem"("servedByUserId");

CREATE UNIQUE INDEX "DeliveryPartner_branchId_code_key" ON "DeliveryPartner"("branchId", "code");
CREATE INDEX "DeliveryPartner_branchId_isActive_idx" ON "DeliveryPartner"("branchId", "isActive");

CREATE INDEX "VoucherBatch_branchId_isActive_idx" ON "VoucherBatch"("branchId", "isActive");
CREATE INDEX "VoucherBatch_hqId_idx" ON "VoucherBatch"("hqId");
CREATE INDEX "VoucherBatch_startAt_endAt_idx" ON "VoucherBatch"("startAt", "endAt");

CREATE UNIQUE INDEX "VoucherCode_code_key" ON "VoucherCode"("code");
CREATE INDEX "VoucherCode_batchId_status_idx" ON "VoucherCode"("batchId", "status");
CREATE INDEX "VoucherCode_orderId_idx" ON "VoucherCode"("orderId");
CREATE INDEX "VoucherCode_customerId_idx" ON "VoucherCode"("customerId");

CREATE INDEX "WorkShiftTemplate_branchId_isActive_idx" ON "WorkShiftTemplate"("branchId", "isActive");
CREATE INDEX "WorkSchedule_branchId_workDate_idx" ON "WorkSchedule"("branchId", "workDate");
CREATE INDEX "WorkSchedule_userId_workDate_idx" ON "WorkSchedule"("userId", "workDate");
CREATE INDEX "WorkSchedule_shiftTemplateId_idx" ON "WorkSchedule"("shiftTemplateId");

CREATE INDEX "AttendanceLog_branchId_workDate_idx" ON "AttendanceLog"("branchId", "workDate");
CREATE INDEX "AttendanceLog_userId_workDate_idx" ON "AttendanceLog"("userId", "workDate");
CREATE INDEX "AttendanceLog_scheduleId_idx" ON "AttendanceLog"("scheduleId");

CREATE INDEX "CommissionRule_branchId_isActive_idx" ON "CommissionRule"("branchId", "isActive");
CREATE INDEX "CommissionRule_productId_idx" ON "CommissionRule"("productId");
CREATE INDEX "CommissionRule_categoryId_idx" ON "CommissionRule"("categoryId");

CREATE UNIQUE INDEX "Paysheet_branchId_code_key" ON "Paysheet"("branchId", "code");
CREATE INDEX "Paysheet_branchId_periodYear_periodMonth_idx" ON "Paysheet"("branchId", "periodYear", "periodMonth");

CREATE UNIQUE INDEX "Payslip_paysheetId_userId_key" ON "Payslip"("paysheetId", "userId");
CREATE INDEX "Payslip_userId_idx" ON "Payslip"("userId");

CREATE INDEX "EInvoiceRecord_branchId_status_createdAt_idx" ON "EInvoiceRecord"("branchId", "status", "createdAt");
CREATE INDEX "EInvoiceRecord_orderId_idx" ON "EInvoiceRecord"("orderId");
CREATE INDEX "EInvoiceRecord_lookupCode_idx" ON "EInvoiceRecord"("lookupCode");

CREATE INDEX "MarketingCampaign_branchId_status_createdAt_idx" ON "MarketingCampaign"("branchId", "status", "createdAt");
CREATE INDEX "MarketingCampaign_voucherBatchId_idx" ON "MarketingCampaign"("voucherBatchId");

CREATE INDEX "MarketingDeliveryLog_campaignId_status_idx" ON "MarketingDeliveryLog"("campaignId", "status");
CREATE INDEX "MarketingDeliveryLog_customerId_idx" ON "MarketingDeliveryLog"("customerId");

CREATE INDEX "PrinterConfig_branchId_station_isActive_idx" ON "PrinterConfig"("branchId", "station", "isActive");

-- Partial unique indexes for nullable composite keys
CREATE UNIQUE INDEX "DeliveryPartner_global_code_uidx"
  ON "DeliveryPartner" ("code")
  WHERE "branchId" IS NULL;

CREATE UNIQUE INDEX "Order_partner_external_code_uidx"
  ON "Order" ("branchId", "deliveryPartnerId", "externalOrderCode")
  WHERE "deliveryPartnerId" IS NOT NULL AND "externalOrderCode" IS NOT NULL;

-- 7. Add Foreign Keys
ALTER TABLE "Order"
  ADD CONSTRAINT "Order_deliveryPartnerId_fkey"
  FOREIGN KEY ("deliveryPartnerId") REFERENCES "DeliveryPartner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Order"
  ADD CONSTRAINT "Order_sellerUserId_fkey"
  FOREIGN KEY ("sellerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "OrderItem"
  ADD CONSTRAINT "OrderItem_servedByUserId_fkey"
  FOREIGN KEY ("servedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "DeliveryPartner"
  ADD CONSTRAINT "DeliveryPartner_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "VoucherBatch"
  ADD CONSTRAINT "VoucherBatch_hqId_fkey"
  FOREIGN KEY ("hqId") REFERENCES "HQ"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "VoucherBatch"
  ADD CONSTRAINT "VoucherBatch_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "VoucherCode"
  ADD CONSTRAINT "VoucherCode_batchId_fkey"
  FOREIGN KEY ("batchId") REFERENCES "VoucherBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "VoucherCode"
  ADD CONSTRAINT "VoucherCode_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "VoucherCode"
  ADD CONSTRAINT "VoucherCode_customerId_fkey"
  FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "WorkShiftTemplate"
  ADD CONSTRAINT "WorkShiftTemplate_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "WorkSchedule"
  ADD CONSTRAINT "WorkSchedule_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "WorkSchedule"
  ADD CONSTRAINT "WorkSchedule_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "WorkSchedule"
  ADD CONSTRAINT "WorkSchedule_shiftTemplateId_fkey"
  FOREIGN KEY ("shiftTemplateId") REFERENCES "WorkShiftTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "AttendanceLog"
  ADD CONSTRAINT "AttendanceLog_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AttendanceLog"
  ADD CONSTRAINT "AttendanceLog_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AttendanceLog"
  ADD CONSTRAINT "AttendanceLog_scheduleId_fkey"
  FOREIGN KEY ("scheduleId") REFERENCES "WorkSchedule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "CommissionRule"
  ADD CONSTRAINT "CommissionRule_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "CommissionRule"
  ADD CONSTRAINT "CommissionRule_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "CommissionRule"
  ADD CONSTRAINT "CommissionRule_categoryId_fkey"
  FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Paysheet"
  ADD CONSTRAINT "Paysheet_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Payslip"
  ADD CONSTRAINT "Payslip_paysheetId_fkey"
  FOREIGN KEY ("paysheetId") REFERENCES "Paysheet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Payslip"
  ADD CONSTRAINT "Payslip_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "EInvoiceRecord"
  ADD CONSTRAINT "EInvoiceRecord_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "EInvoiceRecord"
  ADD CONSTRAINT "EInvoiceRecord_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MarketingCampaign"
  ADD CONSTRAINT "MarketingCampaign_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "MarketingCampaign"
  ADD CONSTRAINT "MarketingCampaign_voucherBatchId_fkey"
  FOREIGN KEY ("voucherBatchId") REFERENCES "VoucherBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "MarketingDeliveryLog"
  ADD CONSTRAINT "MarketingDeliveryLog_campaignId_fkey"
  FOREIGN KEY ("campaignId") REFERENCES "MarketingCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MarketingDeliveryLog"
  ADD CONSTRAINT "MarketingDeliveryLog_customerId_fkey"
  FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PrinterConfig"
  ADD CONSTRAINT "PrinterConfig_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 8. CHECK Constraints
ALTER TABLE "Product"
  ADD CONSTRAINT "Product_billingUnitMinutes_positive_chk" CHECK ("billingUnitMinutes" IS NULL OR "billingUnitMinutes" > 0),
  ADD CONSTRAINT "Product_hourlyRate_non_negative_chk" CHECK ("hourlyRate" IS NULL OR "hourlyRate" >= 0),
  ADD CONSTRAINT "Product_minChargeMinutes_non_negative_chk" CHECK ("minChargeMinutes" IS NULL OR "minChargeMinutes" >= 0),
  ADD CONSTRAINT "Product_roundingMinutes_positive_chk" CHECK ("roundingMinutes" IS NULL OR "roundingMinutes" > 0);

ALTER TABLE "OrderItem"
  ADD CONSTRAINT "OrderItem_pausedSeconds_non_negative_chk" CHECK ("pausedSeconds" >= 0);

ALTER TABLE "Customer"
  ADD CONSTRAINT "Customer_creditLimit_non_negative_chk" CHECK ("creditLimit" IS NULL OR "creditLimit" >= 0);

ALTER TABLE "User"
  ADD CONSTRAINT "User_baseSalary_non_negative_chk" CHECK ("baseSalary" >= 0);

ALTER TABLE "Order"
  ADD CONSTRAINT "Order_deliveryFee_non_negative_chk" CHECK ("deliveryFee" >= 0),
  ADD CONSTRAINT "Order_commissionAmount_non_negative_chk" CHECK ("commissionAmount" >= 0);

ALTER TABLE "DeliveryPartner"
  ADD CONSTRAINT "DeliveryPartner_debt_non_negative_chk" CHECK ("debt" >= 0),
  ADD CONSTRAINT "DeliveryPartner_commissionRate_non_negative_chk" CHECK ("commissionRate" >= 0);

ALTER TABLE "VoucherBatch"
  ADD CONSTRAINT "VoucherBatch_discountValue_non_negative_chk" CHECK ("discountValue" >= 0),
  ADD CONSTRAINT "VoucherBatch_maxDiscount_non_negative_chk" CHECK ("maxDiscount" IS NULL OR "maxDiscount" >= 0),
  ADD CONSTRAINT "VoucherBatch_minOrderAmount_non_negative_chk" CHECK ("minOrderAmount" >= 0),
  ADD CONSTRAINT "VoucherBatch_usageLimitPerCode_positive_chk" CHECK ("usageLimitPerCode" > 0),
  ADD CONSTRAINT "VoucherBatch_totalCodes_non_negative_chk" CHECK ("totalCodes" >= 0);

ALTER TABLE "VoucherCode"
  ADD CONSTRAINT "VoucherCode_usedCount_non_negative_chk" CHECK ("usedCount" >= 0);

ALTER TABLE "WorkShiftTemplate"
  ADD CONSTRAINT "WorkShiftTemplate_breakMinutes_non_negative_chk" CHECK ("breakMinutes" >= 0),
  ADD CONSTRAINT "WorkShiftTemplate_standardWorkUnits_positive_chk" CHECK ("standardWorkUnits" > 0),
  ADD CONSTRAINT "WorkShiftTemplate_graceLateMinutes_non_negative_chk" CHECK ("graceLateMinutes" >= 0),
  ADD CONSTRAINT "WorkShiftTemplate_latePenaltyPerUnit_non_negative_chk" CHECK ("latePenaltyPerUnit" >= 0);

ALTER TABLE "AttendanceLog"
  ADD CONSTRAINT "AttendanceLog_lateMinutes_non_negative_chk" CHECK ("lateMinutes" >= 0),
  ADD CONSTRAINT "AttendanceLog_earlyLeaveMinutes_non_negative_chk" CHECK ("earlyLeaveMinutes" >= 0),
  ADD CONSTRAINT "AttendanceLog_overtimeMinutes_non_negative_chk" CHECK ("overtimeMinutes" >= 0),
  ADD CONSTRAINT "AttendanceLog_workUnits_non_negative_chk" CHECK ("workUnits" >= 0),
  ADD CONSTRAINT "AttendanceLog_penaltyAmount_non_negative_chk" CHECK ("penaltyAmount" >= 0),
  ADD CONSTRAINT "AttendanceLog_overtimePay_non_negative_chk" CHECK ("overtimePay" >= 0);

ALTER TABLE "CommissionRule"
  ADD CONSTRAINT "CommissionRule_ratePercent_non_negative_chk" CHECK ("ratePercent" >= 0),
  ADD CONSTRAINT "CommissionRule_fixedAmount_non_negative_chk" CHECK ("fixedAmount" >= 0),
  ADD CONSTRAINT "CommissionRule_minOrderAmount_non_negative_chk" CHECK ("minOrderAmount" >= 0);

ALTER TABLE "Paysheet"
  ADD CONSTRAINT "Paysheet_periodMonth_range_chk" CHECK ("periodMonth" BETWEEN 1 AND 12),
  ADD CONSTRAINT "Paysheet_totalAmount_non_negative_chk" CHECK ("totalAmount" >= 0),
  ADD CONSTRAINT "Paysheet_paidAmount_non_negative_chk" CHECK ("paidAmount" >= 0);

ALTER TABLE "PrinterConfig"
  ADD CONSTRAINT "PrinterConfig_port_range_chk" CHECK ("port" BETWEEN 1 AND 65535),
  ADD CONSTRAINT "PrinterConfig_paperWidth_chk" CHECK ("paperWidth" IN (58, 80)),
  ADD CONSTRAINT "PrinterConfig_copies_positive_chk" CHECK ("copies" > 0);
