import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

const scheduleInclude = {
  groups: { orderBy: { sortOrder: "asc" as const }, include: { triggers: { orderBy: { sortOrder: "asc" as const } } } },
  pumps: { include: { pump: { select: { id: true, name: true } } } },
};

type GroupInput = { enabled?: boolean; daysOfWeek: number[]; months: number[]; triggers: { action: "START" | "STOP"; time: string }[] };

// Full replace of name/groups/linked pumps — the editor always saves the
// whole schedule at once rather than diffing individual groups/triggers.
// A pump that's still linked afterwards keeps whatever on/off (enabled) it
// already had on its SchedulePump row; only newly-linked pumps start
// disabled, same as POST.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const { name, pumpIds, groups } = body as { name?: string; pumpIds?: string[]; groups?: GroupInput[] };

  await prisma.$transaction(async (tx) => {
    if (name !== undefined) {
      await tx.schedule.update({ where: { id }, data: { name: name.trim() } });
    }
    if (groups !== undefined) {
      await tx.scheduleGroup.deleteMany({ where: { scheduleId: id } });
      for (const [i, g] of groups.entries()) {
        await tx.scheduleGroup.create({
          data: {
            scheduleId: id,
            enabled: g.enabled ?? true,
            daysOfWeek: g.daysOfWeek ?? [],
            months: g.months ?? [],
            sortOrder: i,
            triggers: { create: (g.triggers ?? []).map((t, j) => ({ action: t.action, time: t.time, sortOrder: j })) },
          },
        });
      }
    }
    if (pumpIds !== undefined) {
      const existing = await tx.schedulePump.findMany({ where: { scheduleId: id } });
      const existingIds = new Set(existing.map((p) => p.pumpId));
      await tx.schedulePump.deleteMany({ where: { scheduleId: id, pumpId: { notIn: pumpIds } } });
      for (const pumpId of pumpIds) {
        if (!existingIds.has(pumpId)) {
          await tx.schedulePump.create({ data: { scheduleId: id, pumpId } });
        }
      }
    }
  });

  const schedule = await prisma.schedule.findUnique({ where: { id }, include: scheduleInclude });
  return NextResponse.json({ schedule });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await prisma.schedule.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
