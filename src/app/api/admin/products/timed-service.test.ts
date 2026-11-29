import { KitchenStation, ProductType, Role } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  categoryFindFirst: vi.fn(),
  taxCategoryFindFirst: vi.fn(),
  productCreate: vi.fn(),
  productUpdate: vi.fn(),
  productFindUnique: vi.fn(),
  productVariantFindUnique: vi.fn(),
  productVariantCreate: vi.fn(),
  priceBookFindFirst: vi.fn(),
  priceBookEntryUpsert: vi.fn(),
  auditLogCreate: vi.fn(),
}));

vi.mock("@/lib/auth/guard", () => ({
  requirePermission: mocks.requirePermission,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
      fn({
        category: { findFirst: mocks.categoryFindFirst, create: vi.fn() },
        taxCategory: { findFirst: mocks.taxCategoryFindFirst },
        product: {
          create: mocks.productCreate,
          update: mocks.productUpdate,
          findUnique: mocks.productFindUnique,
        },
        productVariant: {
          findUnique: mocks.productVariantFindUnique,
          create: mocks.productVariantCreate,
          update: vi.fn(),
          updateMany: vi.fn(),
        },
        priceBook: { findFirst: mocks.priceBookFindFirst, create: vi.fn() },
        priceBookEntry: { upsert: mocks.priceBookEntryUpsert },
        auditLog: { create: mocks.auditLogCreate },
      }),
  },
}));

import { PATCH, POST } from "@/app/api/admin/products/route";

describe("/api/admin/products TIMED_SERVICE config", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue({
      ok: true,
      auth: { userId: "admin-1", role: Role.ADMIN, branchId: null },
    });
    mocks.categoryFindFirst.mockResolvedValue({ id: "cat-svc" });
    mocks.taxCategoryFindFirst.mockResolvedValue({ id: "tax-1" });
    mocks.priceBookFindFirst.mockResolvedValue({ id: "pb-1" });
    mocks.priceBookEntryUpsert.mockResolvedValue({ id: "pbe-1", price: 120000 });
    mocks.auditLogCreate.mockResolvedValue({ id: "aud-1" });
  });

  it("blocks MANAGER from creating TIMED_SERVICE products with 403 HQ_ADMIN_ONLY", async () => {
    mocks.requirePermission.mockResolvedValueOnce({
      ok: true,
      auth: { userId: "mgr-1", role: Role.MANAGER, branchId: "b1" },
    });

    const res = await POST(
      new Request("http://localhost/api/admin/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Bàn Bida VIP",
          productType: ProductType.TIMED_SERVICE,
          hourlyRate: 120000,
        }),
      }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("HQ_ADMIN_ONLY");
  });

  it("rejects invalid billingUnitMinutes <= 0 or roundingMinutes <= 0 with 400", async () => {
    const badUnit = await POST(
      new Request("http://localhost/api/admin/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Karaoke VIP",
          productType: ProductType.TIMED_SERVICE,
          hourlyRate: 200000,
          billingUnitMinutes: 0,
        }),
      }),
    );
    expect(badUnit.status).toBe(400);

    const badRound = await POST(
      new Request("http://localhost/api/admin/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Karaoke VIP",
          productType: ProductType.TIMED_SERVICE,
          hourlyRate: 200000,
          roundingMinutes: -5,
        }),
      }),
    );
    expect(badRound.status).toBe(400);
  });

  it("creates and updates TIMED_SERVICE product with billingUnitMinutes, hourlyRate, minChargeMinutes, roundingMinutes", async () => {
    mocks.productCreate.mockResolvedValueOnce({
      id: "prod-timed-1",
      name: "Bàn Bida Lỗ 01",
      description: null,
      imageUrl: null,
      unit: "Giờ",
      allowDecimalQty: false,
      isOpenPrice: false,
      productType: ProductType.TIMED_SERVICE,
      billingUnitMinutes: 15,
      hourlyRate: 120000,
      minChargeMinutes: 30,
      roundingMinutes: 15,
      categoryId: "cat-svc",
      category: { id: "cat-svc", name: "Dịch vụ" },
      taxCategoryId: "tax-1",
      taxCategory: { id: "tax-1", name: "VAT 8%" },
      kitchenStation: KitchenStation.BAR,
      isActive: true,
    });
    mocks.productVariantCreate.mockResolvedValueOnce({
      id: "var-timed-1",
      productId: "prod-timed-1",
      sku: "BIDA-01",
      name: "Standard",
      isActive: true,
      isAvailable: true,
    });

    const createRes = await POST(
      new Request("http://localhost/api/admin/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Bàn Bida Lỗ 01",
          productType: ProductType.TIMED_SERVICE,
          hourlyRate: 120000,
          billingUnitMinutes: 15,
          minChargeMinutes: 30,
          roundingMinutes: 15,
          station: KitchenStation.BAR,
          price: 120000,
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const createdJson = await createRes.json();
    expect(createdJson.product).toMatchObject({
      productType: ProductType.TIMED_SERVICE,
      hourlyRate: 120000,
      billingUnitMinutes: 15,
      minChargeMinutes: 30,
      roundingMinutes: 15,
    });

    // PATCH update by productId
    mocks.productVariantFindUnique.mockResolvedValueOnce(null);
    mocks.productFindUnique.mockResolvedValueOnce({
      id: "prod-timed-1",
      name: "Bàn Bida Lỗ 01",
      unit: "Giờ",
      allowDecimalQty: false,
      isOpenPrice: false,
      productType: ProductType.TIMED_SERVICE,
      billingUnitMinutes: 15,
      hourlyRate: 120000,
      minChargeMinutes: 30,
      roundingMinutes: 15,
      isActive: true,
      variants: [{ id: "var-timed-1", sku: "BIDA-01" }],
    });
    mocks.productUpdate.mockResolvedValueOnce({
      id: "prod-timed-1",
      name: "Bàn Bida Lỗ 01",
      unit: "Giờ",
      allowDecimalQty: false,
      isOpenPrice: false,
      productType: ProductType.TIMED_SERVICE,
      billingUnitMinutes: 10,
      hourlyRate: 150000,
      minChargeMinutes: 60,
      roundingMinutes: 10,
      isActive: true,
    });

    const patchRes = await PATCH(
      new Request("http://localhost/api/admin/products", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "prod-timed-1",
          productType: ProductType.TIMED_SERVICE,
          hourlyRate: 150000,
          billingUnitMinutes: 10,
          minChargeMinutes: 60,
          roundingMinutes: 10,
        }),
      }),
    );
    expect(patchRes.status).toBe(200);
    const patchedJson = await patchRes.json();
    expect(patchedJson.item).toMatchObject({
      productType: ProductType.TIMED_SERVICE,
      hourlyRate: 150000,
      billingUnitMinutes: 10,
      minChargeMinutes: 60,
      roundingMinutes: 10,
    });
  });
});
