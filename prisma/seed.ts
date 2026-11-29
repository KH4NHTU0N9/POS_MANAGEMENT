import "dotenv/config";
import crypto from "node:crypto";
import {
  CashEntryStatus,
  CashEntryType,
  DocumentStatus,
  DocumentType,
  KitchenStation,
  PaymentMethod,
  PrinterMode,
  PrinterStation,
  PrismaClient,
  ReservationStatus,
  Role,
} from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { hashPassword } from "../src/lib/auth/password";
import {
  ALL_PERMISSIONS,
  LOCKED_ADMIN_PERMISSIONS,
  listPermissions,
} from "../src/lib/auth/rbac";

if (process.env["NODE_ENV"] === "production") {
  console.error("Refusing to run prisma/seed.ts in production environment.");
  process.exit(1);
}

function decodePrismaDevApiKeyToDatabaseUrl(apiKey: string): string | null {
  try {
    const json = Buffer.from(apiKey, "base64url").toString("utf8");
    const parsed = JSON.parse(json) as { databaseUrl?: unknown };
    if (typeof parsed?.databaseUrl === "string") {
      return parsed.databaseUrl.replace("localhost", "127.0.0.1");
    }
    return null;
  } catch {
    return null;
  }
}

function resolvePgConnectionString(): string | null {
  const pgUrl = process.env["PG_DATABASE_URL"];
  if (pgUrl) return pgUrl;
  const dbUrl = process.env["DATABASE_URL"];
  if (!dbUrl) return null;
  if (dbUrl.startsWith("postgres://") || dbUrl.startsWith("postgresql://")) return dbUrl;
  if (dbUrl.startsWith("prisma+postgres://") || dbUrl.startsWith("prisma+postgresql://")) {
    try {
      const url = new URL(dbUrl);
      const apiKey = url.searchParams.get("api_key");
      if (!apiKey) return null;
      return decodePrismaDevApiKeyToDatabaseUrl(apiKey);
    } catch {
      return null;
    }
  }
  return null;
}

const connectionString = resolvePgConnectionString();
if (!connectionString) {
  throw new Error("No usable Postgres URL found. Set DATABASE_URL or PG_DATABASE_URL.");
}

const prisma = new PrismaClient({
  adapter: new PrismaPg(new Pool({ connectionString })),
});

async function upsertBomItem(variantId: string, materialId: string, quantity: number) {
  const existing = await prisma.bOM.findFirst({
    where: { variantId, materialId, childVariantId: null },
    select: { id: true },
  });
  if (existing) {
    await prisma.bOM.update({
      where: { id: existing.id },
      data: { quantity },
    });
  } else {
    await prisma.bOM.create({
      data: { variantId, materialId, quantity },
    });
  }
}

function computeSeedQrToken(tableName: string): string {
  if (process.env["SEED_DEV_SHORT_QR"] === "true") {
    return tableName;
  }
  return crypto
    .createHash("sha256")
    .update(`krinnt-seed-qr:${tableName}`)
    .digest()
    .subarray(0, 16)
    .toString("base64url");
}

function slugifyBranchName(name: string): string {
  const normalized = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || "branch";
}

async function main() {
  console.log("Seeding POSmangement demo data (idempotent)...");

  // 1. Hierarchy
  const hq = await prisma.hQ.upsert({
    where: { name: "POSmangement Group" },
    update: {},
    create: { name: "POSmangement Group" },
  });

  const region = await prisma.region.upsert({
    where: { hqId_name: { hqId: hq.id, name: "Vietnam South" } },
    update: {},
    create: { hqId: hq.id, name: "Vietnam South" },
  });

  const branch = await prisma.branch.upsert({
    where: { name: "Main Branch" },
    update: {
      slug: "main-branch",
      regionId: region.id,
      timezone: "Asia/Ho_Chi_Minh",
      currency: "VND",
      taxRate: 0.08,
      serviceChargeRate: 0,
      isActive: true,
      archivedAt: null,
    },
    create: {
      name: "Main Branch",
      slug: "main-branch",
      address: "123 Nguyễn Huệ, Quận 1, TP. HCM",
      regionId: region.id,
      timezone: "Asia/Ho_Chi_Minh",
      currency: "VND",
      taxRate: 0.08,
      serviceChargeRate: 0,
      isActive: true,
      archivedAt: null,
    },
  });

  // Backfill deterministic slugs for any existing branches without a slug
  const branchesWithoutSlug = await prisma.branch.findMany({
    where: { slug: null },
    select: { id: true, name: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (branchesWithoutSlug.length > 0) {
    const existingSlugRows = await prisma.branch.findMany({
      where: { slug: { not: null } },
      select: { slug: true },
    });
    const usedSlugs = new Set(existingSlugRows.map((b) => b.slug).filter((s): s is string => Boolean(s)));
    for (const b of branchesWithoutSlug) {
      const base = slugifyBranchName(b.name);
      let candidate = base;
      let suffix = 1;
      while (usedSlugs.has(candidate)) {
        suffix += 1;
        candidate = `${base}-${suffix}`;
      }
      usedSlugs.add(candidate);
      await prisma.branch.update({
        where: { id: b.id },
        data: { slug: candidate },
      });
    }
  }

  // 2. Roles (5 standard roles) & Dynamic RBAC Matrix (Permission + RolePermission)
  const roleNames = ["ADMIN", "MANAGER", "CASHIER", "WAITER", "CHEF"] as const;
  const rolesByName = new Map<string, { id: string; name: string }>();
  for (const name of roleNames) {
    const role = await prisma.userRole.upsert({
      where: { name },
      update: {},
      create: { name },
    });
    rolesByName.set(name, role);
  }

  const permissionByCode = new Map<string, string>();
  for (const code of ALL_PERMISSIONS) {
    const perm = await prisma.permission.upsert({
      where: { code },
      update: {},
      create: { code },
    });
    permissionByCode.set(code, perm.id);
  }

  const existingRolePermissionCount = await prisma.rolePermission.count();
  if (existingRolePermissionCount === 0) {
    for (const roleName of roleNames) {
      const role = rolesByName.get(roleName)!;
      const defaultPerms = listPermissions(Role[roleName]);
      const links = defaultPerms
        .map((code) => permissionByCode.get(code))
        .filter((permissionId): permissionId is string => Boolean(permissionId))
        .map((permissionId) => ({ roleId: role.id, permissionId }));
      if (links.length > 0) {
        await prisma.rolePermission.createMany({
          data: links,
          skipDuplicates: true,
        });
      }
    }
  } else {
    const adminRole = rolesByName.get("ADMIN");
    if (adminRole) {
      const lockedAdminLinks = LOCKED_ADMIN_PERMISSIONS
        .map((code) => permissionByCode.get(code))
        .filter((permissionId): permissionId is string => Boolean(permissionId))
        .map((permissionId) => ({ roleId: adminRole.id, permissionId }));
      if (lockedAdminLinks.length > 0) {
        await prisma.rolePermission.createMany({
          data: lockedAdminLinks,
          skipDuplicates: true,
        });
      }
    }
  }

  // 3. Seed 5 sample accounts (strong >=12-char passwords for Admin/Manager, non-weak 6-digit PINs)
  const [
    adminPasswordHash,
    adminPinHash,
    managerPasswordHash,
    managerPinHash,
    cashierPinHash,
    chefPinHash,
    waiterPinHash,
  ] = await Promise.all([
    hashPassword("Admin@123456"),
    hashPassword("246890"),
    hashPassword("Manager@1234"),
    hashPassword("258091"),
    hashPassword("135790"),
    hashPassword("468020"),
    hashPassword("357910"),
  ]);

  const pinChangedAt = new Date("2026-01-01T00:00:00.000Z");

  await prisma.user.upsert({
    where: { phone: "0900000000" },
    update: {
      email: "admin@krinnt.local",
      name: "Quản trị Hệ thống",
      roleId: rolesByName.get("ADMIN")!.id,
      branchId: branch.id,
      passwordHash: adminPasswordHash,
      passcode: adminPinHash,
      isActive: true,
      failedAttempts: 0,
      lockedUntil: null,
    },
    create: {
      phone: "0900000000",
      email: "admin@krinnt.local",
      name: "Quản trị Hệ thống",
      roleId: rolesByName.get("ADMIN")!.id,
      branchId: branch.id,
      passwordHash: adminPasswordHash,
      passcode: adminPinHash,
      isActive: true,
      pinChangedAt,
    },
  });

  await prisma.user.upsert({
    where: { phone: "0900000002" },
    update: {
      email: "manager@krinnt.local",
      name: "Quản lý Chi nhánh",
      roleId: rolesByName.get("MANAGER")!.id,
      branchId: branch.id,
      passwordHash: managerPasswordHash,
      passcode: managerPinHash,
      isActive: true,
      failedAttempts: 0,
      lockedUntil: null,
    },
    create: {
      phone: "0900000002",
      email: "manager@krinnt.local",
      name: "Quản lý Chi nhánh",
      roleId: rolesByName.get("MANAGER")!.id,
      branchId: branch.id,
      passwordHash: managerPasswordHash,
      passcode: managerPinHash,
      isActive: true,
      pinChangedAt,
    },
  });

  await prisma.user.upsert({
    where: { phone: "0900000001" },
    update: {
      name: "Thu ngân Minh",
      roleId: rolesByName.get("CASHIER")!.id,
      branchId: branch.id,
      passcode: cashierPinHash,
      isActive: true,
      failedAttempts: 0,
      lockedUntil: null,
    },
    create: {
      phone: "0900000001",
      name: "Thu ngân Minh",
      roleId: rolesByName.get("CASHIER")!.id,
      branchId: branch.id,
      passcode: cashierPinHash,
      isActive: true,
      pinChangedAt,
    },
  });

  await prisma.user.upsert({
    where: { phone: "0900000003" },
    update: {
      name: "Bếp trưởng Hùng",
      roleId: rolesByName.get("CHEF")!.id,
      branchId: branch.id,
      passcode: chefPinHash,
      isActive: true,
      failedAttempts: 0,
      lockedUntil: null,
    },
    create: {
      phone: "0900000003",
      name: "Bếp trưởng Hùng",
      roleId: rolesByName.get("CHEF")!.id,
      branchId: branch.id,
      passcode: chefPinHash,
      isActive: true,
      pinChangedAt,
    },
  });

  await prisma.user.upsert({
    where: { phone: "0900000004" },
    update: {
      name: "Phục vụ Lan",
      roleId: rolesByName.get("WAITER")!.id,
      branchId: branch.id,
      passcode: waiterPinHash,
      isActive: true,
      failedAttempts: 0,
      lockedUntil: null,
    },
    create: {
      phone: "0900000004",
      name: "Phục vụ Lan",
      roleId: rolesByName.get("WAITER")!.id,
      branchId: branch.id,
      passcode: waiterPinHash,
      isActive: true,
      pinChangedAt,
    },
  });

  // 4. Tax Category & Tax Rule
  const taxFood = await prisma.taxCategory.upsert({
    where: { name: "Food" },
    update: {},
    create: { name: "Food" },
  });

  await prisma.taxRule.upsert({
    where: { regionId_taxCategoryId: { regionId: region.id, taxCategoryId: taxFood.id } },
    update: { rate: 0.08 },
    create: { regionId: region.id, taxCategoryId: taxFood.id, rate: 0.08 },
  });

  // 5. Generic Demo Materials, InventoryBalance & StockBatches (FEFO)
  const materialDefs = [
    { name: "Coffee beans", unit: "g", qty: 10000, minThreshold: 1500, unitCost: 350 },
    { name: "Sữa đặc", unit: "ml", qty: 8000, minThreshold: 1000, unitCost: 80 },
    { name: "Trân châu đen", unit: "g", qty: 5000, minThreshold: 800, unitCost: 120 },
    { name: "Ức gà", unit: "g", qty: 12000, minThreshold: 2000, unitCost: 180 },
  ] as const;

  const materialsByName = new Map<string, { id: string; name: string }>();
  for (const m of materialDefs) {
    const material = await prisma.material.upsert({
      where: { name: m.name },
      update: { unit: m.unit },
      create: { name: m.name, unit: m.unit },
    });
    materialsByName.set(m.name, material);

    await prisma.inventoryBalance.upsert({
      where: { branchId_materialId: { branchId: branch.id, materialId: material.id } },
      update: { minThreshold: m.minThreshold },
      create: {
        branchId: branch.id,
        materialId: material.id,
        quantity: m.qty,
        minThreshold: m.minThreshold,
      },
    });

    const existingBatch = await prisma.stockBatch.findFirst({
      where: { branchId: branch.id, materialId: material.id },
      select: { id: true },
    });
    if (!existingBatch) {
      await prisma.stockBatch.create({
        data: {
          branchId: branch.id,
          materialId: material.id,
          initialQty: m.qty,
          remainingQty: m.qty,
          unitCost: m.unitCost,
          expiryDate: new Date("2027-12-31T00:00:00.000Z"),
        },
      });
    }
  }

  // 6. Generic Demo Categories, Products, Variants, PriceBook & Modifiers (100% deterministic VND prices)
  const catBev = await prisma.category.upsert({
    where: { name: "Beverage" },
    update: {},
    create: { name: "Beverage" },
  });
  const catFood = await prisma.category.upsert({
    where: { name: "Food" },
    update: {},
    create: { name: "Food" },
  });

  let priceBook = await prisma.priceBook.findFirst({
    where: { branchId: branch.id, name: "Standard Price Book" },
  });
  if (!priceBook) {
    priceBook = await prisma.priceBook.create({
      data: { name: "Standard Price Book", branchId: branch.id, isActive: true },
    });
  } else if (!priceBook.isActive) {
    priceBook = await prisma.priceBook.update({
      where: { id: priceBook.id },
      data: { isActive: true },
    });
  }

  const productDefs = [
    {
      name: "Cà phê sữa",
      description: "Cà phê phin truyền thống kết hợp sữa đặc béo ngậy",
      categoryId: catBev.id,
      station: KitchenStation.BAR,
      unit: "Ly",
      variants: [
        {
          sku: "SKU-CAPHESUA-STD",
          name: "Standard",
          price: 35000,
          bom: [
            { material: "Coffee beans", qty: 20 },
            { material: "Sữa đặc", qty: 30 },
          ],
        },
        {
          sku: "SKU-CAPHESUA-LRG",
          name: "Large",
          price: 45000,
          bom: [
            { material: "Coffee beans", qty: 28 },
            { material: "Sữa đặc", qty: 45 },
          ],
        },
      ],
    },
    {
      name: "Americano",
      description: "Espresso đậm vị pha loãng thanh mát",
      categoryId: catBev.id,
      station: KitchenStation.BAR,
      unit: "Ly",
      variants: [
        {
          sku: "SKU-AMERICANO-STD",
          name: "Standard",
          price: 35000,
          bom: [{ material: "Coffee beans", qty: 18 }],
        },
        {
          sku: "SKU-AMERICANO-LRG",
          name: "Large",
          price: 45000,
          bom: [{ material: "Coffee beans", qty: 26 }],
        },
      ],
    },
    {
      name: "Trà đào cam sả",
      description: "Trà đen ủ lạnh hòa quyện đào ngâm, cam vàng và sả tươi",
      categoryId: catBev.id,
      station: KitchenStation.COLD,
      unit: "Ly",
      // Zero-BOM variant used by integration/concurrency suites
      variants: [
        { sku: "SKU-TRADAO-STD", name: "Standard", price: 42000, bom: [] },
        { sku: "SKU-TRADAO-LRG", name: "Large", price: 52000, bom: [] },
      ],
    },
    {
      name: "Gà chiên",
      description: "Ức gà chiên giòn rụm kèm sốt mật ong",
      categoryId: catFood.id,
      station: KitchenStation.HOT,
      unit: "Phần",
      variants: [
        {
          sku: "SKU-GACHIEN-STD",
          name: "Standard",
          price: 55000,
          bom: [{ material: "Ức gà", qty: 150 }],
        },
        {
          sku: "SKU-GACHIEN-LRG",
          name: "Large",
          price: 75000,
          bom: [{ material: "Ức gà", qty: 250 }],
        },
      ],
    },
  ];

  const productsByName = new Map<string, { id: string }>();

  for (const p of productDefs) {
    const product = await prisma.product.upsert({
      where: { name: p.name },
      update: {
        description: p.description,
        categoryId: p.categoryId,
        taxCategoryId: taxFood.id,
        kitchenStation: p.station,
        unit: p.unit,
        isActive: true,
      },
      create: {
        name: p.name,
        description: p.description,
        categoryId: p.categoryId,
        taxCategoryId: taxFood.id,
        kitchenStation: p.station,
        unit: p.unit,
        isActive: true,
      },
    });
    productsByName.set(p.name, product);

    for (const v of p.variants) {
      const variant = await prisma.productVariant.upsert({
        where: { sku: v.sku },
        update: { productId: product.id, name: v.name, isActive: true, isAvailable: true },
        create: {
          productId: product.id,
          sku: v.sku,
          name: v.name,
          isActive: true,
          isAvailable: true,
        },
      });

      await prisma.priceBookEntry.upsert({
        where: { priceBookId_variantId: { priceBookId: priceBook.id, variantId: variant.id } },
        update: { price: v.price },
        create: { priceBookId: priceBook.id, variantId: variant.id, price: v.price },
      });

      for (const b of v.bom) {
        const mat = materialsByName.get(b.material);
        if (mat) {
          await upsertBomItem(variant.id, mat.id, b.qty);
        }
      }
    }
  }

  // ModifierGroup ("Topping") + 3 ModifierOptions on "Cà phê sữa"
  const coffeeProduct = productsByName.get("Cà phê sữa")!;
  let toppingGroup = await prisma.modifierGroup.findFirst({
    where: { productId: coffeeProduct.id, name: "Topping" },
  });
  if (!toppingGroup) {
    toppingGroup = await prisma.modifierGroup.create({
      data: {
        productId: coffeeProduct.id,
        name: "Topping",
        minSelect: 0,
        maxSelect: 3,
      },
    });
  }

  const toppingOptions = [
    {
      name: "Ít đá",
      extraPrice: 0,
      materialId: null as string | null,
      materialAmount: null as number | null,
    },
    {
      name: "Trân châu",
      extraPrice: 5000,
      materialId: materialsByName.get("Trân châu đen")?.id ?? null,
      materialAmount: 30,
    },
    {
      name: "Thêm shot espresso",
      extraPrice: 10000,
      materialId: materialsByName.get("Coffee beans")?.id ?? null,
      materialAmount: 18,
    },
  ];

  for (const opt of toppingOptions) {
    const existingOpt = await prisma.modifierOption.findFirst({
      where: { modifierGroupId: toppingGroup.id, name: opt.name },
      select: { id: true },
    });
    if (existingOpt) {
      await prisma.modifierOption.update({
        where: { id: existingOpt.id },
        data: {
          extraPrice: opt.extraPrice,
          materialId: opt.materialId,
          materialAmount: opt.materialAmount,
          isAvailable: true,
        },
      });
    } else {
      await prisma.modifierOption.create({
        data: {
          modifierGroupId: toppingGroup.id,
          name: opt.name,
          extraPrice: opt.extraPrice,
          materialId: opt.materialId,
          materialAmount: opt.materialAmount,
          isAvailable: true,
          isDefault: false,
        },
      });
    }
  }

  // 7. Tables (T01..T04) with deterministic 128-bit base64url qrToken, matched idempotently by (branchId, name)
  const tableDefs = [
    { name: "T01", group: "Tầng 1", capacity: 4, note: "Gần cửa sổ" },
    { name: "T02", group: "Tầng 1", capacity: 4, note: "Khu trung tâm" },
    { name: "T03", group: "Tầng 2", capacity: 6, note: "Ban công" },
    { name: "T04", group: "VIP", capacity: 8, note: "Phòng riêng VIP" },
  ];
  for (const t of tableDefs) {
    const qrToken = computeSeedQrToken(t.name);
    const existingTable = await prisma.table.findFirst({
      where: { branchId: branch.id, name: t.name },
      select: { id: true },
    });
    if (existingTable) {
      await prisma.table.update({
        where: { id: existingTable.id },
        data: {
          qrToken,
          group: t.group,
          capacity: t.capacity,
          note: t.note,
        },
      });
    } else {
      await prisma.table.create({
        data: {
          branchId: branch.id,
          name: t.name,
          qrToken,
          group: t.group,
          capacity: t.capacity,
          note: t.note,
        },
      });
    }
  }

  // 8. Sample Customers
  const customerDefs = [
    { code: "KH001", name: "Nguyễn Minh Anh", phone: "0912345678", group: "VIP", points: 250, debt: 0 },
    { code: "KH002", name: "Trần Quốc Bảo", phone: "0987654321", group: "Thường", points: 40, debt: 0 },
  ];
  for (const c of customerDefs) {
    await prisma.customer.upsert({
      where: { branchId_code: { branchId: branch.id, code: c.code } },
      update: { name: c.name, phone: c.phone, group: c.group },
      create: { branchId: branch.id, ...c },
    });
  }

  // 9. Global VoidReasons (branchId: null -> matched via findFirst + update/create)
  const voidReasonDefs = [
    {
      code: "OUT_OF_STOCK",
      label: "Hết món / Hết nguyên liệu",
      restoresInventory: false,
      requiresManagerPin: false,
    },
    {
      code: "GUEST_CHANGED_MIND",
      label: "Khách đổi ý / Hủy món",
      restoresInventory: true,
      requiresManagerPin: true,
    },
    {
      code: "KITCHEN_ERROR",
      label: "Lỗi chế biến bếp / Quầy bar",
      restoresInventory: false,
      requiresManagerPin: true,
    },
    {
      code: "WRONG_ENTRY",
      label: "Nhân viên nhập nhầm món",
      restoresInventory: true,
      requiresManagerPin: true,
    },
  ] as const;

  for (const vr of voidReasonDefs) {
    const existingVr = await prisma.voidReason.findFirst({
      where: { branchId: null, code: vr.code },
      select: { id: true },
    });
    if (existingVr) {
      await prisma.voidReason.update({
        where: { id: existingVr.id },
        data: {
          label: vr.label,
          restoresInventory: vr.restoresInventory,
          requiresManagerPin: vr.requiresManagerPin,
          isActive: true,
        },
      });
    } else {
      await prisma.voidReason.create({
        data: {
          branchId: null,
          code: vr.code,
          label: vr.label,
          restoresInventory: vr.restoresInventory,
          requiresManagerPin: vr.requiresManagerPin,
          isActive: true,
        },
      });
    }
  }

  // 10. Sample Promotions (HQ/global branchId: null -> findFirst + update/create)
  const promotionDefs = [
    {
      code: "WELCOME10",
      name: "Giảm 10% hóa đơn từ 100.000 đ",
      scope: "Theo hóa đơn",
      discountType: "PERCENT",
      discountValue: 10,
      status: "Đang chạy",
      stackingRule: "EXCLUSIVE",
      priority: 10,
      startDate: new Date("2026-01-01T00:00:00.000Z"),
      endDate: new Date("2027-12-31T23:59:59.000Z"),
      rules: {
        conditions: { minCartValue: 100000, branchIds: [branch.id] },
        action: { type: "PERCENT_DISCOUNT", value: 10 },
      },
    },
    {
      code: "GIAM50K",
      name: "Giảm 50.000 đ hóa đơn từ 300.000 đ",
      scope: "Theo hóa đơn",
      discountType: "FIXED",
      discountValue: 50000,
      status: "Đang chạy",
      stackingRule: "EXCLUSIVE",
      priority: 20,
      startDate: new Date("2026-01-01T00:00:00.000Z"),
      endDate: new Date("2027-12-31T23:59:59.000Z"),
      rules: {
        conditions: { minCartValue: 300000, branchIds: [branch.id] },
        action: { type: "FIXED_DISCOUNT", value: 50000 },
      },
    },
  ];

  for (const promoDef of promotionDefs) {
    const existingPromo = await prisma.promotion.findFirst({
      where: { branchId: null, code: promoDef.code },
      select: { id: true },
    });
    const promo = existingPromo
      ? await prisma.promotion.update({
          where: { id: existingPromo.id },
          data: {
            name: promoDef.name,
            scope: promoDef.scope,
            discountType: promoDef.discountType,
            discountValue: promoDef.discountValue,
            status: promoDef.status,
            stackingRule: promoDef.stackingRule,
            priority: promoDef.priority,
            startDate: promoDef.startDate,
            endDate: promoDef.endDate,
            rules: promoDef.rules,
          },
        })
      : await prisma.promotion.create({
          data: {
            branchId: null,
            ...promoDef,
          },
        });

    await prisma.branchPromotion.upsert({
      where: { branchId_promotionId: { branchId: branch.id, promotionId: promo.id } },
      update: {},
      create: { branchId: branch.id, promotionId: promo.id },
    });
  }

  // 11. Sample BranchSettings
  const settingDefs = [
    { group: "Cửa hàng", key: "store.name", name: "Tên chi nhánh", value: "POSmangement Main Branch", enabled: true },
    { group: "Cửa hàng", key: "store.phone", name: "Số điện thoại liên hệ", value: "0900 000 000", enabled: true },
    { group: "Thuế & Phí", key: "tax.vat_rate", name: "Thuế suất VAT (%)", value: "8", enabled: true },
    { group: "Thuế & Phí", key: "tax.inclusive", name: "Giá bán đã bao gồm thuế VAT", value: "false", enabled: false },
    { group: "In ấn", key: "printer.auto_kds", name: "Tự động gửi bếp khi xác nhận đơn", value: "true", enabled: true },
    {
      group: "In ấn",
      key: "bill.max_pre_bill_prints",
      name: "Số lần in tạm tính tối đa trước khi cần duyệt",
      value: "2",
      enabled: true,
    },
    { group: "Kho", key: "inventory.allow_negative", name: "Cho phép bán âm kho", value: "false", enabled: false },
    {
      group: "QR Order",
      key: "qr.require_staff_approval",
      name: "Yêu cầu nhân viên duyệt đơn QR tại bàn",
      value: "true",
      enabled: true,
    },
    {
      group: "Khuyến mại",
      key: "discount.override_threshold_pct",
      name: "Ngưỡng giảm giá (%) yêu cầu Quản lý duyệt",
      value: "10",
      enabled: true,
    },
    {
      group: "Tích điểm",
      key: "loyalty.earn_vnd_per_point",
      name: "Số tiền chi tiêu (VNĐ) để tích 1 điểm",
      value: "10000",
      enabled: true,
    },
    {
      group: "Tích điểm",
      key: "loyalty.redeem_vnd_per_point",
      name: "Giá trị quy đổi 1 điểm (VNĐ)",
      value: "1000",
      enabled: true,
    },
    {
      group: "Tích điểm",
      key: "loyalty.max_redeem_pct",
      name: "Tỷ lệ tối đa hóa đơn được trừ bằng điểm (%)",
      value: "50",
      enabled: true,
    },
    {
      group: "Tích điểm",
      key: "loyalty.tier_thresholds",
      name: "Ngưỡng tự động nâng hạng thành viên (VNĐ)",
      value: JSON.stringify({ Thường: 0, Bạc: 2000000, Vàng: 10000000, VIP: 30000000 }),
      enabled: true,
    },
    {
      group: "Đặt bàn",
      key: "reservation.alert_minutes",
      name: "Cảnh báo trước giờ khách đặt bàn đến (phút)",
      value: "60",
      enabled: true,
    },
  ];
  for (const s of settingDefs) {
    await prisma.branchSetting.upsert({
      where: { branchId_key: { branchId: branch.id, key: s.key } },
      update: { group: s.group, name: s.name, value: s.value, enabled: s.enabled },
      create: { branchId: branch.id, ...s },
    });
  }

  // 12. Sample CashEntry (append-only table: NEVER use upsert which may trigger BEFORE UPDATE)
  const existingInitCash = await prisma.cashEntry.findUnique({
    where: { branchId_code: { branchId: branch.id, code: "PT-INIT-001" } },
    select: { id: true },
  });
  if (!existingInitCash) {
    await prisma.cashEntry.create({
      data: {
        branchId: branch.id,
        code: "PT-INIT-001",
        type: CashEntryType.INCOME,
        category: "Tiền quỹ đầu ca",
        partner: "Nội bộ",
        amount: 2000000,
        createdDate: "2026-01-01",
        note: "Quỹ tiền mặt khởi tạo chi nhánh",
        status: CashEntryStatus.ACTIVE,
      },
    });
  }

  // 13. Sample Suppliers & InventoryDocument + InventoryDocumentLines
  const supplier = await prisma.supplier.upsert({
    where: { branchId_code: { branchId: branch.id, code: "NCC-001" } },
    update: {
      name: "NCC Nguyên liệu F&B",
      phone: "02838001122",
      email: "supply@posmangement.local",
      address: "45 Điện Biên Phủ, Quận 1, TP. HCM",
      taxCode: "0316001122",
      isActive: true,
    },
    create: {
      branchId: branch.id,
      code: "NCC-001",
      name: "NCC Nguyên liệu F&B",
      phone: "02838001122",
      email: "supply@posmangement.local",
      address: "45 Điện Biên Phủ, Quận 1, TP. HCM",
      taxCode: "0316001122",
      isActive: true,
    },
  });

  await prisma.supplier.upsert({
    where: { branchId_code: { branchId: branch.id, code: "NCC-002" } },
    update: {
      name: "NCC Thực phẩm Tươi sống",
      phone: "02838002233",
      email: "fresh@posmangement.local",
      address: "120 Nguyễn Văn Linh, Quận 7, TP. HCM",
      taxCode: "0317002233",
      note: "Giao hàng sáng mỗi ngày",
      isActive: true,
    },
    create: {
      branchId: branch.id,
      code: "NCC-002",
      name: "NCC Thực phẩm Tươi sống",
      phone: "02838002233",
      email: "fresh@posmangement.local",
      address: "120 Nguyễn Văn Linh, Quận 7, TP. HCM",
      taxCode: "0317002233",
      note: "Giao hàng sáng mỗi ngày",
      isActive: true,
    },
  });

  // 14. Global 1-tap QuickNote chips (KiotViet G5)
  const quickNoteLabels = [
    "Ít cay",
    "Không cay",
    "Cay nhiều",
    "Không hành",
    "Không tỏi",
    "Không bột ngọt",
    "Đem ra trước",
    "Đồ sống để riêng",
    "Ít đá",
    "Đá riêng",
  ];
  for (let i = 0; i < quickNoteLabels.length; i += 1) {
    const label = quickNoteLabels[i]!;
    const existingNote = await prisma.quickNote.findFirst({
      where: { branchId: null, categoryId: null, label },
      select: { id: true },
    });
    if (existingNote) {
      await prisma.quickNote.update({
        where: { id: existingNote.id },
        data: { sortOrder: i, isActive: true },
      });
    } else {
      await prisma.quickNote.create({
        data: {
          branchId: null,
          categoryId: null,
          label,
          sortOrder: i,
          isActive: true,
        },
      });
    }
  }

  // 15. Sample Reservations for today (idempotent by branchId + code)
  const tableVip = await prisma.table.findFirst({
    where: { branchId: branch.id, name: "T04" },
    select: { id: true },
  });
  const customerVip = await prisma.customer.findUnique({
    where: { branchId_code: { branchId: branch.id, code: "KH001" } },
    select: { id: true, name: true, phone: true },
  });
  const chickenVariant = await prisma.productVariant.findUnique({
    where: { sku: "SKU-GACHIEN-LRG" },
    select: { id: true },
  });
  const nowSeed = new Date();
  const in45Min = new Date(nowSeed.getTime() + 45 * 60 * 1000);
  const in3Hours = new Date(nowSeed.getTime() + 180 * 60 * 1000);

  await prisma.reservation.upsert({
    where: { branchId_code: { branchId: branch.id, code: "DB-SEED-001" } },
    update: {
      customerId: customerVip?.id ?? null,
      customerName: customerVip?.name ?? "Nguyễn Minh Anh",
      customerPhone: customerVip?.phone ?? "0912345678",
      guestCount: 6,
      tableId: tableVip?.id ?? null,
      status: ReservationStatus.CONFIRMED,
      depositAmount: 200000,
      depositMethod: PaymentMethod.TRANSFER,
      preOrderItems: chickenVariant
        ? [{ variantId: chickenVariant.id, qty: 2, note: "Chuẩn bị sẵn khi khách tới" }]
        : [],
      note: "Đặt phòng VIP nhóm 6 khách, đã cọc chuyển khoản 200k",
    },
    create: {
      branchId: branch.id,
      code: "DB-SEED-001",
      customerId: customerVip?.id ?? null,
      customerName: customerVip?.name ?? "Nguyễn Minh Anh",
      customerPhone: customerVip?.phone ?? "0912345678",
      guestCount: 6,
      reservedAt: in45Min,
      durationMinutes: 120,
      tableId: tableVip?.id ?? null,
      status: ReservationStatus.CONFIRMED,
      depositAmount: 200000,
      depositMethod: PaymentMethod.TRANSFER,
      preOrderItems: chickenVariant
        ? [{ variantId: chickenVariant.id, qty: 2, note: "Chuẩn bị sẵn khi khách tới" }]
        : [],
      note: "Đặt phòng VIP nhóm 6 khách, đã cọc chuyển khoản 200k",
    },
  });

  await prisma.reservation.upsert({
    where: { branchId_code: { branchId: branch.id, code: "DB-SEED-002" } },
    update: {
      customerName: "Khách đoàn buổi tối",
      customerPhone: "0901112233",
      guestCount: 8,
      status: ReservationStatus.PENDING,
      depositAmount: 0,
      note: "Yêu cầu ghép 2 bàn Tầng 1 gần cửa sổ",
    },
    create: {
      branchId: branch.id,
      code: "DB-SEED-002",
      customerName: "Khách đoàn buổi tối",
      customerPhone: "0901112233",
      guestCount: 8,
      reservedAt: in3Hours,
      durationMinutes: 150,
      status: ReservationStatus.PENDING,
      depositAmount: 0,
      note: "Yêu cầu ghép 2 bàn Tầng 1 gần cửa sổ",
    },
  });

  const initDoc = await prisma.inventoryDocument.upsert({
    where: { branchId_code: { branchId: branch.id, code: "PN-INIT-001" } },
    update: {
      supplier: supplier.name,
      supplierId: supplier.id,
      itemCount: materialDefs.length,
      totalAmount: 6900000,
    },
    create: {
      branchId: branch.id,
      code: "PN-INIT-001",
      type: DocumentType.GRN,
      status: DocumentStatus.COMPLETED,
      supplier: supplier.name,
      supplierId: supplier.id,
      warehouse: "Kho trung tâm",
      itemCount: materialDefs.length,
      totalAmount: 6900000,
      variance: 0,
      createdDate: "2026-01-01",
      metadata: { seeded: true },
    },
  });

  for (const m of materialDefs) {
    const mat = materialsByName.get(m.name);
    if (!mat) continue;
    const existingLine = await prisma.inventoryDocumentLine.findFirst({
      where: { documentId: initDoc.id, materialId: mat.id },
      select: { id: true },
    });
    if (existingLine) {
      await prisma.inventoryDocumentLine.update({
        where: { id: existingLine.id },
        data: {
          quantity: m.qty,
          unitCost: m.unitCost,
          batchCode: "BATCH-INIT-001",
          expiryDate: new Date("2027-12-31T00:00:00.000Z"),
        },
      });
    } else {
      await prisma.inventoryDocumentLine.create({
        data: {
          documentId: initDoc.id,
          materialId: mat.id,
          quantity: m.qty,
          unitCost: m.unitCost,
          batchCode: "BATCH-INIT-001",
          expiryDate: new Date("2027-12-31T00:00:00.000Z"),
        },
      });
    }
  }

  // 16. Default WorkShiftTemplates & PrinterConfigs (idempotent by branchId + name)
  const shiftTemplateDefs = [
    { name: "Ca sáng", startTime: "07:00", endTime: "15:00", breakMinutes: 30, standardWorkUnits: 1, graceLateMinutes: 5, latePenaltyPerUnit: 50000, color: "#0ea5e9" },
    { name: "Ca chiều", startTime: "15:00", endTime: "23:00", breakMinutes: 30, standardWorkUnits: 1, graceLateMinutes: 5, latePenaltyPerUnit: 50000, color: "#f59e0b" },
    { name: "Ca Full-time", startTime: "08:00", endTime: "17:30", breakMinutes: 60, standardWorkUnits: 1, graceLateMinutes: 10, latePenaltyPerUnit: 50000, color: "#10b981" },
  ];
  for (const tpl of shiftTemplateDefs) {
    const existingTpl = await prisma.workShiftTemplate.findFirst({
      where: { branchId: branch.id, name: tpl.name },
      select: { id: true },
    });
    if (!existingTpl) {
      await prisma.workShiftTemplate.create({
        data: { branchId: branch.id, ...tpl, isActive: true },
      });
    }
  }

  const printerDefs = [
    { name: "Máy in Thu ngân", station: PrinterStation.CASHIER, mode: PrinterMode.BROWSER, paperWidth: 80 },
    { name: "Máy in Bếp nóng", station: PrinterStation.HOT, mode: PrinterMode.BROWSER, paperWidth: 80 },
    { name: "Máy in Bếp lạnh", station: PrinterStation.COLD, mode: PrinterMode.BROWSER, paperWidth: 80 },
    { name: "Máy in Quầy bar", station: PrinterStation.BAR, mode: PrinterMode.BROWSER, paperWidth: 80 },
  ];
  for (const pr of printerDefs) {
    const existingPr = await prisma.printerConfig.findFirst({
      where: { branchId: branch.id, name: pr.name },
      select: { id: true },
    });
    if (!existingPr) {
      await prisma.printerConfig.create({
        data: { branchId: branch.id, ...pr, port: 9100, copies: 1, isActive: true },
      });
    }
  }

  console.log("Seed completed successfully.");
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
