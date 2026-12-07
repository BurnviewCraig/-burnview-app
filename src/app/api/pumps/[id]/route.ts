import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { currentUserId } from "@/lib/session";

export const dynamic = "force-dynamic";

const RURAFLEX_MODES = new Set(["ALL_HOURS", "GREEN_ORANGE", "GREEN_ONLY"]);

// Only ruraflexMode is editable here — everything else about a Pump comes
// from its paired TelemetryDevice or the worker's run-confirmation input.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const { ruraflexMode } = body as { ruraflexMode?: string };
  if (!ruraflexMode || !RURAFLEX_MODES.has(ruraflexMode)) {
    return NextResponse.json({ error: "ruraflexMode must be one of ALL_HOURS, GREEN_ORANGE, GREEN_ONLY" }, { status: 400 });
  }

  const pump = await prisma.pump.update({ where: { id }, data: { ruraflexMode: ruraflexMode as never } });

  // "All hours" means start right now rather than waiting for a cheap
  // Ruraflex window — same PENDING-command path a manual Start tap uses, so
  // the worker picks it up and publishes it the same way.
  if (ruraflexMode === "ALL_HOURS" && !pump.running) {
    const userId = await currentUserId();
    await prisma.pumpCommand.create({ data: { pumpId: pump.id, action: "START", source: "MANUAL", requestedById: userId } });
  }

  return NextResponse.json({ pump });
}
