import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

// Flips a schedule on/off for one specific pump it's linked to — the quick
// toggle from a pump's own schedule view. Creating/removing the link itself
// (which pumps can even see this schedule) only happens from the schedule
// editor (PATCH /api/schedules/[id]).
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const { enabled } = body as { enabled?: boolean };
  if (enabled === undefined) return NextResponse.json({ error: "enabled is required" }, { status: 400 });
  const link = await prisma.schedulePump.update({ where: { id }, data: { enabled } });
  return NextResponse.json({ link });
}
