-- Add optional dish image URL to Product
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;
