import type { MilkQualityEntry } from "./types";

// Clover's tank numbers are global across the business, not per-farm —
// Burnview has two bulk tanks, Everfair and Stockton one each. Tank 5 is a
// synthetic entry for Burnview's milk sold to Creighton Cheese Factory
// (out of the same two physical tanks as Clover, but tested separately by
// the cheese factory's own lab) — see scripts/clover-import.mjs.
export const FARM_TANKS: Record<string, number[]> = {
  burnview: [1, 2, 5],
  everfair: [3],
  stockton: [4],
};

export const QUALITY_METRIC_FIELDS = [
  "butterfatPct",
  "proteinPct",
  "lactosePct",
  "bactoscanCountPerMl",
  "somaticCellCountPerMl",
  "munMgPer100ml",
  "alizarolPct",
] as const;
export type QualityMetricField = (typeof QUALITY_METRIC_FIELDS)[number];

export type FarmQualityRow = { date: string } & Record<QualityMetricField, number | null>;

function average(values: number[]) {
  return values.reduce((s, v) => s + v, 0) / values.length;
}

// Combines the given tanks' readings into one per-date series. When more
// than one tank has a reading for the same date (Burnview's two tanks),
// they're combined weighted by that day's litres rather than a plain
// average, since the two tanks can carry very different volumes.
export function aggregateFarmQuality(entries: MilkQualityEntry[], tanks: number[]): FarmQualityRow[] {
  const byDate = new Map<string, Partial<Record<QualityMetricField, { value: number; litres: number | null }[]>>>();

  for (const e of entries) {
    if (!tanks.includes(e.tankNumber)) continue;
    const date = e.date.slice(0, 10);
    const row = byDate.get(date) ?? {};
    for (const field of QUALITY_METRIC_FIELDS) {
      const v = e[field];
      if (v == null) continue;
      const list = row[field] ?? [];
      list.push({ value: v, litres: e.litres ?? null });
      row[field] = list;
    }
    byDate.set(date, row);
  }

  const rows: FarmQualityRow[] = [];
  for (const [date, values] of byDate.entries()) {
    const row = { date } as FarmQualityRow;
    for (const field of QUALITY_METRIC_FIELDS) {
      const list = values[field];
      if (!list || list.length === 0) { row[field] = null; continue; }
      const weighted = list.filter((v) => v.litres != null && v.litres > 0);
      if (weighted.length > 0) {
        const totalLitres = weighted.reduce((s, v) => s + (v.litres as number), 0);
        row[field] = totalLitres > 0
          ? weighted.reduce((s, v) => s + v.value * (v.litres as number), 0) / totalLitres
          : average(list.map((v) => v.value));
      } else {
        row[field] = average(list.map((v) => v.value));
      }
    }
    rows.push(row);
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

// Energy Corrected Milk — standardizes raw litres to a common 3.5%
// fat / 3.2% protein basis (Tyrrell & Reid), so yield is comparable across
// farms (or cows) even when their milk tests differently. Treats 1 litre
// as 1 kg, the usual approximation in farm-level reporting.
export function ecmPerLitre(fatPct: number, proteinPct: number) {
  return 0.327 + 0.116 * fatPct + 0.06 * proteinPct;
}

// Combines a litres trend (e.g. litres/cow) with quality readings into an
// ECM trend, forward-filling the latest known butterfat/protein onto each
// litres date since Clover doesn't sample every day.
export function ecmTrend(litresTrend: { date: string; value: number }[], qualityRows: FarmQualityRow[]) {
  let fat: number | null = null;
  let protein: number | null = null;
  let qi = 0;
  const result: { date: string; value: number }[] = [];
  for (const point of litresTrend) {
    while (qi < qualityRows.length && qualityRows[qi].date <= point.date) {
      if (qualityRows[qi].butterfatPct != null) fat = qualityRows[qi].butterfatPct;
      if (qualityRows[qi].proteinPct != null) protein = qualityRows[qi].proteinPct;
      qi++;
    }
    if (fat == null || protein == null) continue;
    result.push({ date: point.date, value: Math.round(point.value * ecmPerLitre(fat, protein) * 100) / 100 });
  }
  return result;
}

function addDays(dateStr: string, days: number) {
  const d = new Date(dateStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Clover only samples a couple of times a week, so a raw day-to-day line is
// mostly noise. This re-expresses each actual sample as the average of every
// sample in the trailing `windowDays` calendar days (not a fixed sample
// count), which is what actually shows whether a metric is trending up or
// down rather than just jumping between individual readings.
export function rollingAverage(rows: FarmQualityRow[], field: QualityMetricField, windowDays = 14) {
  const samples = rows.filter((r) => r[field] != null).map((r) => ({ date: r.date, value: r[field] as number }));
  const result: { date: string; value: number }[] = [];
  for (const sample of samples) {
    const windowStart = addDays(sample.date, -(windowDays - 1));
    const inWindow = samples.filter((s) => s.date >= windowStart && s.date <= sample.date);
    const avg = inWindow.reduce((s, v) => s + v.value, 0) / inWindow.length;
    result.push({ date: sample.date, value: Math.round(avg * 100) / 100 });
  }
  return result;
}

// Which tanks' tests belong to which buyer, per farm. Burnview's Clover
// tanks (1, 2) and its Creighton Cheese line (tank 5) are tested by
// different labs and take very different volumes.
export const FARM_BUYERS: Record<string, { tanks: number[]; buyer: RegExp }[]> = {
  burnview: [
    { tanks: [1, 2], buyer: /clover/i },
    { tanks: [5], buyer: /cheese/i },
  ],
  everfair: [{ tanks: [3], buyer: /clover/i }],
  stockton: [{ tanks: [4], buyer: /clover/i }],
};

export type SaleLitres = { farmSlug: string; date: string; takenBy: string | null; litres: number };

// The 14-day figure the way the milk is actually paid for: for each buyer,
// the plain average of its tests in the window, weighted by the litres
// actually sent to that buyer over the same window (AFI's shipment export,
// exact to the litre), not by how many test days each buyer happened to
// have. E.g. 10 L to Clover at 2% and 3 L to the cheese factory at 5% comes
// out at (2×10 + 5×3) / 13 = 2.7%, not 3.5%. A buyer with no test in the
// window drops out (its fat isn't known); if no buyer has any litres
// recorded, the buyers' averages are averaged plainly. One point per date
// that has any test, like rollingAverage.
export function volumeWeightedRolling(
  entries: MilkQualityEntry[],
  sales: SaleLitres[],
  farmSlugs: string[],
  field: QualityMetricField,
  windowDays = 14,
) {
  const groups = farmSlugs.flatMap((slug) => (FARM_BUYERS[slug] ?? []).map((g) => ({ ...g, slug })));
  const tests = groups.map((g) =>
    entries
      .filter((e) => g.tanks.includes(e.tankNumber) && e[field] != null)
      .map((e) => ({ date: e.date.slice(0, 10), value: e[field] as number })),
  );
  const litres = groups.map((g) =>
    sales.filter((s) => s.farmSlug === g.slug && g.buyer.test(s.takenBy ?? "")).map((s) => ({ date: s.date, litres: s.litres })),
  );
  const dates = [...new Set(tests.flat().map((t) => t.date))].sort();

  return dates.map((date) => {
    const start = addDays(date, -(windowDays - 1));
    const parts: { avg: number; litres: number }[] = [];
    groups.forEach((_, i) => {
      const inWindow = tests[i].filter((t) => t.date >= start && t.date <= date);
      if (!inWindow.length) return;
      parts.push({
        avg: average(inWindow.map((t) => t.value)),
        litres: litres[i].filter((l) => l.date >= start && l.date <= date).reduce((s, l) => s + l.litres, 0),
      });
    });
    const totalLitres = parts.reduce((s, p) => s + p.litres, 0);
    const value = totalLitres > 0
      ? parts.reduce((s, p) => s + p.avg * p.litres, 0) / totalLitres
      : average(parts.map((p) => p.avg));
    return { date, value: Math.round(value * 100) / 100 };
  });
}

// ECM per litre needs butterfat and protein on the same dates: merges the
// two weighted series into rows ecmTrend can forward-fill from.
export function weightedQualityRows(fat: { date: string; value: number }[], protein: { date: string; value: number }[]) {
  const byDate = new Map<string, { butterfatPct: number | null; proteinPct: number | null }>();
  for (const p of fat) byDate.set(p.date, { butterfatPct: p.value, proteinPct: null });
  for (const p of protein) byDate.set(p.date, { butterfatPct: byDate.get(p.date)?.butterfatPct ?? null, proteinPct: p.value });
  return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, v]) => {
    const row = { date } as FarmQualityRow;
    for (const f of QUALITY_METRIC_FIELDS) row[f] = null;
    row.butterfatPct = v.butterfatPct;
    row.proteinPct = v.proteinPct;
    return row;
  });
}

export function latestQualityValue(rows: FarmQualityRow[], field: QualityMetricField) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const v = rows[i][field];
    if (v != null) return { value: v, date: rows[i].date };
  }
  return null;
}
