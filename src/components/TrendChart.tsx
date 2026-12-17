"use client";

import { LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer } from "recharts";
import { COLORS, MILK_CHART_RANGES } from "@/lib/constants";
import { withinRange } from "@/lib/utils";

export type TrendPoint = { date: string; value: number };
export type ChartRange = (typeof MILK_CHART_RANGES)[number]["id"];

// Shared trend line for milk figures — sold litres per farm, litres/cow per
// group — with a 1 month / 3 months / year-to-date range selector by
// default. A caller with coarser (e.g. monthly) data can pass its own
// `ranges` list instead (e.g. NUTRIENT_RANGES) via the generic R.
export function TrendChart<R extends string = ChartRange>({
  points,
  range,
  onRangeChange,
  unit,
  yLabel,
  height = 160,
  title,
  ranges,
  tickFormatter,
  yDomain,
  dotMode = "all",
}: {
  points: TrendPoint[];
  range: R;
  onRangeChange: (r: R) => void;
  unit: string;
  yLabel: string;
  height?: number;
  title?: string;
  ranges?: readonly { id: R; label: string }[];
  // Defaults to slicing a "YYYY-MM-DD" date down to "MM-DD" — pass one that
  // formats a time instead for an intraday range (e.g. hour:minute), since
  // every point sharing the same date makes month-day ticks meaningless.
  tickFormatter?: (d: string) => string;
  // Fixed y-axis range (e.g. [0, 100] for a percentage) instead of
  // auto-scaling to the data's own min/max — lets a reading that's
  // currently hovering near one end still read against its full range.
  yDomain?: [number, number];
  // "all" (default, unchanged for existing callers): a dot at every point.
  // "endpoint": just the line, with one dot marking the latest reading —
  // for a dense, frequently-sampled series where per-point dots are noise.
  // "none": no dots at all.
  dotMode?: "all" | "endpoint" | "none";
}) {
  const rangeOptions = ranges ?? (MILK_CHART_RANGES as unknown as readonly { id: R; label: string }[]);
  const filtered = points.filter((p) => withinRange(p.date, range)).sort((a, b) => a.date.localeCompare(b.date));
  const tickInterval = Math.max(0, Math.ceil(filtered.length / 8) - 1);
  const formatTick = tickFormatter ?? ((d: string) => d.slice(5));
  const lastIndex = filtered.length - 1;
  const dot =
    dotMode === "none" ? false :
    dotMode === "endpoint"
      ? (props: { cx?: number; cy?: number; index?: number }) =>
          props.index === lastIndex
            ? <circle key="endpoint" cx={props.cx} cy={props.cy} r={4} fill={COLORS.normal} stroke={COLORS.card} strokeWidth={2} />
            : <circle key={props.index} cx={props.cx} cy={props.cy} r={0} />
      : { r: 2 };

  return (
    <div className="chart-card">
      <h3 className="chart-card-title">{title ?? yLabel}</h3>
      <div className="chip-wrap" style={{ marginBottom: 8 }}>
        {rangeOptions.map((r) => (
          <button key={r.id} className={`range-chip${range === r.id ? " on" : ""}`} onClick={() => onRangeChange(r.id)}>
            {r.label}
          </button>
        ))}
      </div>
      {filtered.length === 0 ? (
        <p className="ds-note">No data in this range yet.</p>
      ) : (
        <div style={{ width: "100%", height }}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={filtered} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={COLORS.paperDeep} />
              <XAxis dataKey="date" tick={{ fontSize: 9, fill: COLORS.inkSoft }} tickFormatter={formatTick} interval={tickInterval} />
              <YAxis width={34} tick={{ fontSize: 9, fill: COLORS.inkSoft }} domain={yDomain ?? ["auto", "auto"]} />
              <Tooltip
                formatter={(v: number) => [`${v}${unit}`, yLabel]}
                contentStyle={{ fontSize: 11, background: COLORS.card, border: `1px solid ${COLORS.paperDeep}` }}
              />
              <Line type="monotone" dataKey="value" stroke={COLORS.normal} strokeWidth={1.75} dot={dot} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
