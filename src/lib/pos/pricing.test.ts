import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeDiscount, computeLine, computeOrderPricing } from "@/lib/pos/pricing";

