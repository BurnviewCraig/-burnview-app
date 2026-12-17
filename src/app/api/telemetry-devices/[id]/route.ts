import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const { name, active, pumpName, calibrationOffset, calibrationScale, calibrationPoints, calibrationUnit, pivotId } = body as {
    name?: string; active?: boolean; pumpName?: string; calibrationOffset?: number; calibrationScale?: number;
    calibrationPoints?: { raw: number; value: number }[] | null; calibrationUnit?: "pct" | "bar" | null; pivotId?: string | null;
  };

  const data: Prisma.TelemetryDeviceUncheckedUpdateInput = {};
  if (name !== undefined) data.name = name.trim();
  if (active !== undefined) data.active = active;
  if (pumpName !== undefined) data.pump = { update: { name: pumpName.trim() } };
  if (calibrationOffset !== undefined) data.calibrationOffset = Number(calibrationOffset);
  if (calibrationScale !== undefined) data.calibrationScale = Number(calibrationScale);
  if (calibrationPoints !== undefined) data.calibrationPoints = calibrationPoints as Prisma.InputJsonValue | typeof Prisma.JsonNull;
  if (calibrationUnit !== undefined) data.calibrationUnit = calibrationUnit;
  if (pivotId !== undefined) data.pivotId = pivotId;

  const device = await prisma.telemetryDevice.update({
    where: { id },
    data,
    include: { farm: { select: { id: true, name: true } }, pump: true, pivot: { select: { id: true, name: true } } },
  });
  return NextResponse.json({ device });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await prisma.telemetryDevice.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
