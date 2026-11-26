import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/guard";
import { isBranchScopeAllowed } from "@/lib/auth/policy";
import { mapPrismaError, parseJsonBody } from "@/lib/http";
import { emitBranchEvent, emitTableEvent, getIO } from "@/lib/realtime";

export const runtime = "nodejs";

const MenuAvailabilityBodySchema = z.object({
  targetType: z.enum(["VARIANT", "MODIFIER_OPTION"]),
  targetId: z.string().uuid(),
  isAvailable: z.boolean(),
  branchId: z.string().uuid().optional(),
});

class AvailabilityError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function POST(request: Request) {
  try {
    const guard = await requirePermission("menu.86");
    if (!guard.ok) return guard.response;
    const { auth } = guard;

    const parsedBody = await parseJsonBody(request, MenuAvailabilityBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const { targetType, targetId, isAvailable, branchId: requestedBranchId } = parsedBody.data;

    if (
      requestedBranchId &&
      !isBranchScopeAllowed({
        role: auth.role,
        userBranchId: auth.branchId,
        requestedBranchId,
      })
    ) {
      return Response.json({ error: "Forbidden", code: "FORBIDDEN" }, { status: 403 });
    }

    const effectiveBranchId = auth.branchId ?? requestedBranchId ?? null;
    if (effectiveBranchId) {
      const branch = await prisma.branch.findUnique({
        where: { id: effectiveBranchId },
        select: { id: true },
      });
      if (!branch) {
        return Response.json(
          { error: "Branch not found", code: "NOT_FOUND" },
          { status: 404 },
        );
      }
    }

    const updatedAt = new Date();

    const mutation = await prisma.$transaction(async (tx) => {
      if (targetType === "VARIANT") {
        const existing = await tx.productVariant.findUnique({
          where: { id: targetId },
          select: {
            id: true,
            name: true,
            sku: true,
            isAvailable: true,
            product: { select: { id: true, name: true } },
          },
        });
        if (!existing) {
          throw new AvailabilityError(404, "NOT_FOUND", "Không tìm thấy biến thể món ăn");
        }

        const updated = await tx.productVariant.update({
          where: { id: targetId },
          data: { isAvailable },
          select: { id: true, isAvailable: true },
        });

        const targetName = existing.name
          ? `${existing.product.name} (${existing.name})`
          : existing.product.name;

        await tx.auditLog.create({
          data: {
            branchId: effectiveBranchId,
            userId: auth.userId,
            action: "menu.86",
            entity: "ProductVariant",
            entityId: targetId,
            oldValue: { isAvailable: existing.isAvailable },
            newValue: {
              targetType,
              targetId,
              targetName,
              sku: existing.sku,
              isAvailable: updated.isAvailable,
            },
          },
        });

        return {
          previousIsAvailable: existing.isAvailable,
          isAvailable: updated.isAvailable,
          targetName,
        };
      }

      const existing = await tx.modifierOption.findUnique({
        where: { id: targetId },
        select: {
          id: true,
          name: true,
          isAvailable: true,
          group: { select: { id: true, name: true, productId: true } },
        },
      });
      if (!existing) {
        throw new AvailabilityError(404, "NOT_FOUND", "Không tìm thấy tùy chọn món ăn (modifier)");
      }

      const updated = await tx.modifierOption.update({
        where: { id: targetId },
        data: { isAvailable },
        select: { id: true, isAvailable: true },
      });

      const targetName = `${existing.group.name}: ${existing.name}`;

      await tx.auditLog.create({
        data: {
          branchId: effectiveBranchId,
          userId: auth.userId,
          action: "menu.86",
          entity: "ModifierOption",
          entityId: targetId,
          oldValue: { isAvailable: existing.isAvailable },
          newValue: {
            targetType,
            targetId,
            targetName,
            isAvailable: updated.isAvailable,
          },
        },
      });

      return {
        previousIsAvailable: existing.isAvailable,
        isAvailable: updated.isAvailable,
        targetName,
      };
    });

    const eventPayload = {
      targetType,
      targetId,
      isAvailable: mutation.isAvailable,
      branchId: effectiveBranchId,
      updatedAt: updatedAt.toISOString(),
    };

    // Broadcast to branch POS/KDS rooms and active branch table rooms
    const [targetBranches, tables] = effectiveBranchId
      ? await Promise.all([
          Promise.resolve([{ id: effectiveBranchId }]),
          prisma.table.findMany({
            where: { branchId: effectiveBranchId },
            select: { id: true },
          }),
        ])
      : await Promise.all([
          prisma.branch.findMany({
            where: { isActive: true },
            select: { id: true },
          }),
          prisma.table.findMany({
            where: { branch: { isActive: true } },
            select: { id: true },
          }),
        ]);

    const io = getIO();
    if (io) {
      let broadcast: ReturnType<typeof io.to> | null = null;
      const addRoom = (room: string) => {
        broadcast = broadcast ? broadcast.to(room) : io.to(room);
      };
      for (const b of targetBranches) {
        addRoom(`branch:${b.id}`);
        addRoom(`branch:${b.id}:pos`);
        addRoom(`branch:${b.id}:kds`);
      }
      for (const t of tables) {
        addRoom(`table:${t.id}`);
      }
      if (broadcast) {
        (broadcast as ReturnType<typeof io.to>).emit("menu:availability", eventPayload);
      }
    } else {
      for (const b of targetBranches) {
        emitBranchEvent(b.id, "menu:availability", eventPayload);
      }
      for (const t of tables) {
        emitTableEvent(t.id, "menu:availability", eventPayload);
      }
    }

    return Response.json({
      ok: true,
      availability: eventPayload,
      targetName: mutation.targetName,
    });
  } catch (error) {
    if (error instanceof AvailabilityError) {
      return Response.json(
        { error: error.message, code: error.code },
        { status: error.status },
      );
    }
    return mapPrismaError(error, "POST /api/pos/menu/availability");
  }
}
