import { Role, type Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { getClientIp } from "@/lib/auth/rate-limit";
import { MAX_BOM_DEPTH } from "@/lib/enterprise/inventory";
import { toNumber } from "@/lib/format";
import { parseJsonBody } from "@/lib/http";
import {
  ApiHttpError,
  handleAdminApiError,
  parseDeleteJsonOrQuery,
  parseTake,
  toAuditJson,
} from "@/app/api/admin/_helpers";

export const runtime = "nodejs";

const HQ_ADMIN_ONLY_ERROR =
  "Chỉ Quản trị HQ (ADMIN) mới được thay đổi công thức định lượng (BOM) toàn hệ thống.";

function requireHqAdmin(role: Role): Response | null {
  if (role !== Role.ADMIN) {
    return Response.json(
      { error: HQ_ADMIN_ONLY_ERROR, code: "HQ_ADMIN_ONLY" },
      { status: 403 },
    );
  }
  return null;
}

const CreateBomSchema = z.object({
  variantId: z.string().uuid("Mã biến thể không hợp lệ"),
  materialId: z.string().uuid("Mã nguyên liệu không hợp lệ").nullable().optional(),
  childVariantId: z.string().uuid("Mã biến thể con không hợp lệ").nullable().optional(),
  quantity: z.number().finite("Định lượng không hợp lệ").positive("Định lượng phải lớn hơn 0"),
});

const UpdateBomSchema = z.object({
  id: z.string().uuid("Mã định lượng không hợp lệ"),
  quantity: z.number().finite("Định lượng không hợp lệ").positive("Định lượng phải lớn hơn 0"),
});

const DeleteBomSchema = z.object({
  id: z.string().uuid("Mã định lượng không hợp lệ"),
});

const BOM_INCLUDE = {
  variant: {
    select: {
      id: true,
      sku: true,
      name: true,
      product: { select: { id: true, name: true } },
    },
  },
  material: {
    select: { id: true, name: true, unit: true },
  },
  childVariant: {
    select: {
      id: true,
      sku: true,
      name: true,
      product: { select: { id: true, name: true } },
    },
  },
} satisfies Prisma.BOMInclude;

type BomWithRelations = Prisma.BOMGetPayload<{ include: typeof BOM_INCLUDE }>;

function serializeBom(item: BomWithRelations) {
  return {
    id: item.id,
    variantId: item.variantId,
    materialId: item.materialId,
    childVariantId: item.childVariantId,
    quantity: toNumber(item.quantity, 0),
    variant: item.variant,
    material: item.material,
    childVariant: item.childVariant,
  };
}

/**
 * Verifies that adding directed edge `parentVariantId -> childVariantId` neither creates
 * a cycle (including self-loop) nor exceeds MAX_BOM_DEPTH.
 */
async function assertNoBomCycleAndDepth(
  tx: Prisma.TransactionClient,
  parentVariantId: string,
  childVariantId: string,
): Promise<void> {
  if (parentVariantId === childVariantId) {
    throw new ApiHttpError(
      400,
      "Không thể thêm chính biến thể này làm thành phần định lượng (tự tham chiếu).",
      "BOM_CYCLE_DETECTED",
    );
  }

  const edges = await tx.bOM.findMany({
    where: { childVariantId: { not: null } },
    select: { variantId: true, childVariantId: true },
  });

  const childrenMap = new Map<string, string[]>();
  const parentsMap = new Map<string, string[]>();

  for (const edge of edges) {
    if (!edge.childVariantId) continue;
    const cList = childrenMap.get(edge.variantId);
    if (cList) cList.push(edge.childVariantId);
    else childrenMap.set(edge.variantId, [edge.childVariantId]);

    const pList = parentsMap.get(edge.childVariantId);
    if (pList) pList.push(edge.variantId);
    else parentsMap.set(edge.childVariantId, [edge.variantId]);
  }

  // BFS downwards from childVariantId to detect if parentVariantId is reachable and find max descendant depth
  const visitedDown = new Set<string>([childVariantId]);
  const downQueue: Array<{ id: string; depth: number }> = [{ id: childVariantId, depth: 0 }];
  let maxDescendantDepth = 0;

  while (downQueue.length > 0) {
    const current = downQueue.shift()!;
    if (current.depth > maxDescendantDepth) {
      maxDescendantDepth = current.depth;
    }
    const nextChildren = childrenMap.get(current.id) ?? [];
    for (const nextId of nextChildren) {
      if (nextId === parentVariantId) {
        throw new ApiHttpError(
          400,
          "Phát hiện vòng lặp định lượng (Cyclic BOM): biến thể con đang tham chiếu ngược về biến thể cha.",
          "BOM_CYCLE_DETECTED",
        );
      }
      if (!visitedDown.has(nextId)) {
        visitedDown.add(nextId);
        downQueue.push({ id: nextId, depth: current.depth + 1 });
      }
    }
  }

  // BFS upwards from parentVariantId to measure max ancestor depth
  const visitedUp = new Set<string>([parentVariantId]);
  const upQueue: Array<{ id: string; depth: number }> = [{ id: parentVariantId, depth: 0 }];
  let maxAncestorDepth = 0;

  while (upQueue.length > 0) {
    const current = upQueue.shift()!;
    if (current.depth > maxAncestorDepth) {
      maxAncestorDepth = current.depth;
    }
    const nextParents = parentsMap.get(current.id) ?? [];
    for (const prevId of nextParents) {
      if (!visitedUp.has(prevId)) {
        visitedUp.add(prevId);
        upQueue.push({ id: prevId, depth: current.depth + 1 });
      }
    }
  }

  const resultingDepth = maxAncestorDepth + 1 + maxDescendantDepth;
  if (resultingDepth > MAX_BOM_DEPTH) {
    throw new ApiHttpError(
      400,
      `Độ sâu lồng ghép combo (BOM) vượt quá giới hạn tối đa ${MAX_BOM_DEPTH} cấp.`,
      "BOM_DEPTH_EXCEEDED",
    );
  }
}

export async function GET(request: Request) {
  let guard = await requirePermission("menu.read", { channel: "ADMIN" });
  if (!guard.ok && guard.response.status === 403) {
    guard = await requirePermission("inventory.read", { channel: "ADMIN" });
  }
  if (!guard.ok) return guard.response;

  try {
    const url = new URL(request.url);
    const variantId = url.searchParams.get("variantId")?.trim() || undefined;
    const take = parseTake(request, 300, 500);

    const [items, materials] = await Promise.all([
      prisma.bOM.findMany({
        where: variantId ? { variantId } : undefined,
        include: BOM_INCLUDE,
        orderBy: [{ variant: { sku: "asc" } }, { id: "asc" }],
        take,
      }),
      prisma.material.findMany({
        orderBy: { name: "asc" },
        select: { id: true, name: true, unit: true },
        take: 500,
      }),
    ]);

    return Response.json({
      items: items.map(serializeBom),
      materials,
    });
  } catch (error) {
    return handleAdminApiError(error, "admin.bom.GET");
  }
}

