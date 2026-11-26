import "dotenv/config";
import crypto from "node:crypto";
import {
  CashEntryStatus,
  CashEntryType,
  DocumentStatus,
  DocumentType,
  KitchenStation,
  PrismaClient,
} from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { hashPassword } from "../src/lib/auth/password";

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

