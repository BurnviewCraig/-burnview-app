import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { calibrate } from "@/lib/calibration";

// Capped so a long range (e.g. 30 days at a ~60s push interval) can't pull
// back tens of thousands of rows — the chart doesn't need more points than
// it can usefully draw, and evenly thinning keeps the shape of the trend
// instead of just truncating to its most recent slice.
const MAX_POINTS = 1000;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { searchParams } = new URL(req.url);
  const metric = searchParams.get("metric");
  const hours = Number(searchParams.get("hours") ?? "24");
  if (!metric) return NextResponse.json({ error: "metric is required" }, { status: 400 });

  const device = await prisma.telemetryDevice.findUnique({ where: { id } });
  if (!device) return NextResponse.json({ error: "not found" }, { status: 404 });

  const since = new Date(Date.now() - hours * 60 * 60 * 1000);
  const rows = await prisma.telemetryReading.findMany({
    where: { deviceId: id, metric, recordedAt: { gte: since } },
    orderBy: { recordedAt: "asc" },
    select: { recordedAt: true, value: true },
  });

  const step = Math.max(1, Math.ceil(rows.length / MAX_POINTS));
  const thinned = rows.filter((_, i) => i % step === 0);

  const points = thinned.map((r) => ({
    date: r.recordedAt.toISOString(),
    value: calibrate(r.value, device.calibrationScale, device.calibrationOffset, device.calibrationPoints),
  }));

  return NextResponse.json({ points });
}
