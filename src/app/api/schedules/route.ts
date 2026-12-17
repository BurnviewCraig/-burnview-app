import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const scheduleInclude = {
  groups: { orderBy: { sortOrder: "asc" as const }, include: { triggers: { orderBy: { sortOrder: "asc" as const } } } },
  pumps: { include: { pump: { select: { id: true, name: true } } } },
};

// farmId narrows to one farm's schedules (used by a pump's own quick
// schedule view); omitted, returns every farm's — used by the top-level
// Schedules manager, which links pumps across every farm.
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const farmId = searchParams.get("farmId");
  const schedules = await prisma.schedule.findMany({
    where: farmId ? { farmId } : undefined,
    orderBy: { sortOrder: "asc" },
    include: scheduleInclude,
  });
  return NextResponse.json({ schedules });
}

type GroupInput = { enabled?: boolean; daysOfWeek: number[]; months: number[]; triggers: { action: "START" | "STOP"; time: string }[] };

// Creates a schedule with its recurring groups/triggers and its linked pumps
// (each starting disabled — turning one on for a particular pump happens
// from that pump's own quick schedule view, not here) all in one request.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const { farmId, name, pumpIds, groups } = body as { farmId?: string; name?: string; pumpIds?: string[]; groups?: GroupInput[] };
  if (!farmId || !name?.trim() || !groups?.length) {
    return NextResponse.json({ error: "farmId, name and at least one group are required" }, { status: 400 });
  }

  const schedule = await prisma.schedule.create({
    data: {
      farmId,
      name: name.trim(),
      groups: {
        create: groups.map((g, i) => ({
          enabled: g.enabled ?? true,
          daysOfWeek: g.daysOfWeek ?? [],
          months: g.months ?? [],
          sortOrder: i,
          triggers: { create: (g.triggers ?? []).map((t, j) => ({ action: t.action, time: t.time, sortOrder: j })) },
        })),
      },
      pumps: { create: (pumpIds ?? []).map((pumpId) => ({ pumpId })) },
    },
    include: scheduleInclude,
  });
  return NextResponse.json({ schedule });
}
