export type CalibrationPoint = { raw: number; value: number };

// Mirrors burnview-telemetry-worker's calibrate()/interpolateCalibration —
// keep the two in sync. calibrationPoints (2+ points) takes precedence:
// interpolated between points, extrapolated past either end using that
// end's segment slope. Falls back to the legacy single-line
// calibrationScale/calibrationOffset when there aren't at least 2 points.
export function calibrate(
  raw: number,
  calibrationScale: number,
  calibrationOffset: number,
  calibrationPoints?: unknown
): number {
  const points = Array.isArray(calibrationPoints) ? (calibrationPoints as CalibrationPoint[]) : null;
  if (points && points.length >= 2) return interpolateCalibration(points, raw);
  return raw * calibrationScale + calibrationOffset;
}

function interpolateCalibration(points: CalibrationPoint[], raw: number): number {
  const sorted = [...points].sort((a, b) => a.raw - b.raw);
  const last = sorted.length - 1;
  const [a, b] =
    raw <= sorted[0].raw ? [sorted[0], sorted[1]] :
    raw >= sorted[last].raw ? [sorted[last - 1], sorted[last]] :
    [sorted.findLast((p) => p.raw <= raw)!, sorted.find((p) => p.raw >= raw)!];
  const slope = (b.value - a.value) / (b.raw - a.raw);
  return a.value + slope * (raw - a.raw);
}
