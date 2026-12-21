// The fill itself is clamped to 0-100 (a CSS bar can't physically draw past
// full), but the printed number is only floored at 0, never capped at
// 100 -- a tank genuinely overflowing its calibrated "full" point (e.g. after
// the pump kept running while telemetry was down) should read e.g. "107%",
// not silently show "100%" and hide that it's overflowing.
export function TankGauge({ pct, size }: { pct: number; size?: "small" }) {
  const fillPct = Math.max(0, Math.min(100, pct));
  const displayPct = Math.max(0, pct);
  return (
    <div className={`tm-gauge${size === "small" ? " small" : ""}`} style={{ ["--tm-pct" as string]: fillPct }}>
      <span className="tm-gauge-value">{displayPct.toFixed(0)}%</span>
    </div>
  );
}
