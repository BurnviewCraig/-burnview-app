import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

// Read-only — these rows come from the weekly Clover quality card import
// (scripts/clover-import.mjs), not from anything in the app itself.
//
// saleLitres: litres sent per farm, day and buyer (AFI's shipment export,
// MilkSaleEntry.takenBy e.g. "Clover" / "Creighton Cheese"), so the 14-day
// quality figures can weight each buyer's tests by the volume it actually
// took — see volumeWeightedRolling in src/lib/milkQuality.ts.
export async function GET() {
  const [entries, sales, farms] = await Promise.all([
    prisma.milkQualityEntry.findMany({ orderBy: { date: "asc" } }),
    prisma.milkSaleEntry.groupBy({ by: ["farmId", "date", "takenBy"], _sum: { litres: true } }),
    prisma.farm.findMany({ select: { id: true, slug: true } }),
  ]);
  const slugById = new Map(farms.map((f) => [f.id, f.slug]));
  const saleLitres = sales.map((s) => ({
    farmSlug: slugById.get(s.farmId) ?? "",
    date: s.date.toISOString().slice(0, 10),
    takenBy: s.takenBy,
    litres: s._sum.litres ?? 0,
  }));
  return NextResponse.json({ entries, saleLitres });
}
