import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export async function GET() {
  const bands = await prisma.ruraflexBand.findMany({
    orderBy: [{ season: "asc" }, { dayType: "asc" }, { startTime: "asc" }],
  });
  return NextResponse.json({ bands });
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const { season, dayType, period, startTime, endTime } = body as {
    season?: string; dayType?: string; period?: string; startTime?: string; endTime?: string;
  };
  if (!season || !dayType || !period || !startTime || !endTime) {
    return NextResponse.json({ error: "season, dayType, period, startTime and endTime are required" }, { status: 400 });
  }
  const band = await prisma.ruraflexBand.create({
    data: { season: season as never, dayType: dayType as never, period: period as never, startTime, endTime },
  });
  return NextResponse.json({ band });
}
