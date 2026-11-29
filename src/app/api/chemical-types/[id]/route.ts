import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json();
  const { unit, costPerUnit }: { unit?: string; costPerUnit?: number } = body;
  const type = await prisma.chemicalType.update({
    where: { id },
    data: {
      ...(unit?.trim() ? { unit: unit.trim() } : {}),
      costPerUnit: Number(costPerUnit) || 0,
    },
  });
  return NextResponse.json({ type });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await prisma.chemicalType.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
