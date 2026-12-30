"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Settings2, Trash2, X, Play, Square, Clock, Pencil, Zap, Leaf, CheckCircle2, LineChart as LineChartIcon } from "lucide-react";
import { Header } from "@/components/Header";
import { Spinner } from "@/components/Spinner";
import { AccessGate } from "@/components/AccessGate";
import { TankGauge } from "@/components/TankGauge";
import { TrendChart, type TrendPoint } from "@/components/TrendChart";
import { useApi } from "@/lib/useApi";
import { calibrate } from "@/lib/calibration";
import type { Pump, PumpRuraflexMode, ScheduleWithLinks, SchedulePumpLink, PumpTrigger, TelemetryDevice, TriggerComparison, PumpCommandAction } from "@/lib/types";

const METRIC_SUGGESTIONS = ["level_pct", "pressure_bar"];
const HISTORY_RANGES = [
  { id: "24h", label: "24h" },
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
] as const;
type HistoryRange = (typeof HISTORY_RANGES)[number]["id"];
const HISTORY_RANGE_HOURS: Record<HistoryRange, number> = { "24h": 24, "7d": 24 * 7, "30d": 24 * 30 };
// Every device here reports at least every 15s (TRB145 gateway poll) or on
// its own push interval, commonly around 60s for a TRB141 — this needs
// real margin above that or a device flips offline/online every cycle on
// ordinary timing jitter (a flat 60s threshold against a ~60s interval has
// none at all). 150s absorbs a missed cycle or two without flagging live
// equipment as offline, while still catching a genuinely unplugged/dead
// unit within 2-3 minutes instead of the old 5-minute wait.
const STALE_AFTER_MS = 150_000;
// A borehole TRB141 only pushes on change; the worker checks it every
// 15 minutes (modbusGateway.cycle.pollMinutes) and records a heartbeat, so
// it counts as offline only after missing two of those.
function staleAfterMs(device: TelemetryDevice): number {
  const cycle = device.modbusGateway?.cycle as { pollMinutes?: number } | undefined;
  return cycle ? ((cycle.pollMinutes ?? 15) * 2 + 5) * 60_000 : STALE_AFTER_MS;
}
const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// A compact one-line summary of a schedule's groups/triggers for the
// per-pump quick view, e.g. "Start 06:00, Stop 18:00 (every day, every
// month)" or, for a seasonal schedule, one clause per group joined by " · ".
function scheduleSummary(s: ScheduleWithLinks): string {
  return s.groups
    .map((g) => {
      const times = g.triggers.map((t) => `${t.action === "START" ? "Start" : "Stop"} ${t.time}`).join(", ") || "no times set";
      const days = g.daysOfWeek.length ? g.daysOfWeek.map((d) => DAY_LABELS[d]).join("/") : "every day";
      const months = g.months.length ? g.months.map((m) => MONTH_LABELS[m - 1]).join("/") : "every month";
      return `${times} (${days}, ${months})${g.enabled ? "" : " [group off]"}`;
    })
    .join(" · ");
}

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.round(ms / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min${mins === 1 ? "" : "s"} ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

// pump.running already flips the instant a command is sent (see the
// worker's fireCommand/pollManualCommands), so the Start/Stop button itself
// never needs to change — a pendingCommand only changes this label, to
// "Starting…"/"Stopping…" until the device's own run-confirmation agrees or
// the worker times it out after 2 minutes (checkStaleCommands), at which
// point pump.running reverts and this falls back to plain Running/Stopped.
function pumpStateLabel(pump: Pump, device?: TelemetryDevice): string {
  if (pump.pendingCommand?.action === "START") return "Starting…";
  if (pump.pendingCommand?.action === "STOP") return "Stopping…";
  if (device && boreholeCycle(device)?.resting) return "Borehole rest";
  return pump.running ? "Running" : "Stopped";
}

// The button follows a command in flight, not just pump.running: right after
// Start is pressed (and until the device confirms or the worker gives up) it
// shows Stop, so a Start that is still being delivered can always be cancelled.
function showStopButton(pump: { running: boolean; pendingCommand: { action: string } | null }) {
  return pump.pendingCommand ? pump.pendingCommand.action === "START" : pump.running;
}

function pumpStateClass(pump: Pump, device?: TelemetryDevice): string {
  if (pump.pendingCommand) return "pending";
  if (device && boreholeCycle(device)?.resting) return "pending";
  return pump.running ? "running" : "stopped";
}

// A borehole TRB141 (modbusGateway.cycle set) runs its own cycle on-board:
// pump.running is the "Run" flag the app switched on, and the device pushes
// pump_relay 1/0 each time it actually switches the pump. Run on + relay off
// = the device's own scheduled "Borehole rest", not a fault. `until` is the
// expected next switch (relay change time + run/rest length) — an estimate,
// since the device's own timer is the authority.
function boreholeCycle(device: TelemetryDevice): { resting: boolean; until: Date | null } | null {
  const cycle = device.modbusGateway?.cycle;
  if (!cycle || !device.pump?.running) return null;
  const relay = device.latest?.pump_relay;
  if (!relay) return { resting: false, until: null };
  const resting = relay.value <= 0;
  const hours = resting ? cycle.restHours : cycle.runHours;
  return { resting, until: new Date(new Date(relay.recordedAt).getTime() + hours * 3_600_000) };
}

function BoreholeCycleNote({ device }: { device: TelemetryDevice }) {
  const state = boreholeCycle(device);
  if (!state?.until || device.pump?.pendingCommand) return null;
  const at = state.until.toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Johannesburg" });
  return (
    <span className="tm-card-sub" style={{ color: state.resting ? "var(--water)" : "var(--normal)" }}>
      {state.resting ? `Resting the borehole — back on about ${at}` : `Pumping — rest starts about ${at}`}
    </span>
  );
}

// Metrics that drive the pump state label itself rather than being worth
// their own readout line.
const HIDDEN_METRICS = new Set(["pump_relay", "run_enabled", "heartbeat"]);

function metricLabel(metric: string): string {
  if (metric === "level_pct") return "Level";
  if (metric === "pressure_bar" || metric === "pressure") return "Pressure";
  if (metric === "run_confirm") return "Run confirm";
  return metric;
}

// unit, when given, overrides the metric-name guess — lets a device be
// shown in bar or percent regardless of what its metric happens to be
// called (set from the calibration sheet's own unit selector).
function formatValue(metric: string, value: number, unit?: "pct" | "bar" | null): string {
  if (unit === "bar") return `${value.toFixed(1)} bar`;
  if (unit === "pct") return `${value.toFixed(1)}%`;
  if (metric.endsWith("_pct")) return `${value.toFixed(1)}%`;
  if (metric.endsWith("_bar") || metric === "pressure") return `${value.toFixed(1)} bar`;
  if (metric === "run_confirm") return value > 0 ? "Running" : "Stopped";
  return String(value);
}

// run_confirm is just a confirmed-running signal, not a figure worth a
// label+value pair — a green tick when it's asserted, nothing when it isn't
// (there's already a Stop/Start button and status dot elsewhere for "off").
function MetricTag({ metric, value, unit, className = "tm-card-sub" }: { metric: string; value: number; unit?: "pct" | "bar" | null; className?: string }) {
  if (metric === "run_confirm") {
    if (value <= 0) return null;
    return (
      <span className={className} style={{ color: "var(--normal)", display: "inline-flex", alignItems: "center", gap: 4 }}>
        <CheckCircle2 size={13} strokeWidth={2} /> Run confirmed
      </span>
    );
  }
  return <span className={className}>{metricLabel(metric)}: {formatValue(metric, value, unit)}</span>;
}

export default function MonitoringPage() {
  const { data, loading, refetch } = useApi<{ devices: TelemetryDevice[] }>("/api/telemetry-devices");
  // Switched-off devices (Settings -> Telemetry, active=false) keep their
  // history but are hidden here — only the settings page lists them.
  const devices = (data?.devices ?? []).filter((d) => d.active);
  const [configuring, setConfiguring] = useState<TelemetryDevice | null>(null);
  // One global schedule manager (every pump, across every farm) opened from
  // the page's own Settings icon — not per-farm, not per-pump.
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  // The small clock icon on a pump's own card instead opens a read-only-ish
  // quick view of just that pump's schedules (toggle on/off only — creating
  // or deleting a schedule only happens from the global manager above).
  const [viewingSchedulesFor, setViewingSchedulesFor] = useState<Pump | null>(null);
  // A pump's own Triggers icon — unlike schedules, this is full add/edit/
  // delete right here (a trigger's "watch device" can be any device on the
  // same farm, but which pump it controls is fixed to whichever pump you
  // opened this from).
  const [viewingTriggersFor, setViewingTriggersFor] = useState<Pump | null>(null);
  // Ruraflex tariff mode (ALL_HOURS/GREEN_ORANGE/GREEN_ONLY) for one pump —
  // same small-sheet pattern as schedules/triggers above.
  const [viewingRuraflexFor, setViewingRuraflexFor] = useState<Pump | null>(null);
  // A device's own reading history as a line chart — any device (a tank, a
  // pivot's pressure sensor, a pump's run-confirm), not just pumps.
  const [viewingHistoryFor, setViewingHistoryFor] = useState<TelemetryDevice | null>(null);

  // Live monitoring, so keep pulling fresh readings/pump state on its own —
  // also what lets a Starting…/Stopping… label resolve into Running/Stopped
  // (or fall back to Start/Stop after the worker's 2-minute timeout)
  // without the user having to manually reload.
  useEffect(() => {
    const id = setInterval(refetch, 15_000);
    return () => clearInterval(id);
  }, [refetch]);

  const byFarm = useMemo(() => {
    const map = new Map<string, { farmName: string; devices: TelemetryDevice[] }>();
    devices.forEach((d) => {
      const g = map.get(d.farmId) ?? { farmName: d.farm?.name ?? "", devices: [] };
      g.devices.push(d);
      map.set(d.farmId, g);
    });
    return [...map.values()];
  }, [devices]);

  const allPumps = devices.filter((d): d is TelemetryDevice & { pump: Pump } => !!d.pump).map((d) => d.pump);

  // Within a farm, devices tagged with the same pivotId are shown as one
  // consolidated pivot card instead of a separate tile each (the pump on
  // that pivot still gets its own box inside that card). Devices with no
  // pivotId (e.g. stock tanks) keep showing individually, same as before.
  function groupPivots(farmDevices: TelemetryDevice[]) {
    const pivotMap = new Map<string, { pivotName: string; devices: TelemetryDevice[] }>();
    const standalone: TelemetryDevice[] = [];
    for (const d of farmDevices) {
      if (d.pivotId && d.pivot) {
        const g = pivotMap.get(d.pivotId) ?? { pivotName: d.pivot.name, devices: [] };
        g.devices.push(d);
        pivotMap.set(d.pivotId, g);
      } else {
        standalone.push(d);
      }
    }
    return { pivotGroups: [...pivotMap.entries()], standalone };
  }

  // Only the true first load (no data at all yet) should blank the whole
  // page — the 15s self-refresh above also flips `loading` on every tick,
  // and showing this full-screen spinner then was making the page flash
  // every cycle instead of just quietly updating in place.
  if (loading && !data) return (
    <AccessGate section="farm" title="Live monitoring">
      <div className="screen"><Header title="Live monitoring" backHref="/farm/irrigation" /><Spinner /></div>
    </AccessGate>
  );

  return (
    <AccessGate section="farm" title="Live monitoring">
      <div className="screen">
        <Header
          title="Live monitoring"
          backHref="/farm/irrigation"
          action={
            <button className="link-btn" onClick={() => setSchedulesOpen(true)} aria-label="Schedules">
              <Settings2 size={18} strokeWidth={1.75} />
            </button>
          }
        />
        {devices.length === 0 ? (
          <p className="ds-note" style={{ padding: "12px 18px" }}>
            No telemetry devices registered yet — add one in Settings → Telemetry devices.
          </p>
        ) : (
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
            {byFarm.map((f) => {
              const { pivotGroups, standalone } = groupPivots(f.devices);
              return (
                <div key={f.farmName}>
                  <p className="field-label" style={{ padding: "10px 18px 0" }}>{f.farmName}</p>
                  <div className="irrigation-grid">
                    {pivotGroups.map(([pivotId, g]) => (
                      <PivotCard
                        key={pivotId}
                        pivotName={g.pivotName}
                        devices={g.devices}
                        onChanged={refetch}
                        onConfigure={setConfiguring}
                        onSchedule={(d) => d.pump && setViewingSchedulesFor(d.pump)}
                        onTriggers={(d) => d.pump && setViewingTriggersFor(d.pump)}
                        onRuraflex={(d) => d.pump && setViewingRuraflexFor(d.pump)}
                        onHistory={setViewingHistoryFor}
                      />
                    ))}
                    {standalone.map((d) => (
                      <DeviceCard
                        key={d.id}
                        device={d}
                        onChanged={refetch}
                        onConfigure={() => setConfiguring(d)}
                        onSchedule={() => d.pump && setViewingSchedulesFor(d.pump)}
                        onTriggers={() => d.pump && setViewingTriggersFor(d.pump)}
                        onRuraflex={() => d.pump && setViewingRuraflexFor(d.pump)}
                        onHistory={() => setViewingHistoryFor(d)}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {configuring && (
        <DeviceConfigSheet
          device={configuring}
          onClose={() => setConfiguring(null)}
          onChanged={refetch}
        />
      )}

      {schedulesOpen && (
        <SchedulesSheet
          allPumps={allPumps}
          onClose={() => setSchedulesOpen(false)}
          onChanged={refetch}
        />
      )}

      {viewingSchedulesFor && (
        <PumpSchedulesQuickView
          pump={viewingSchedulesFor}
          onClose={() => setViewingSchedulesFor(null)}
          onChanged={refetch}
        />
      )}

      {viewingTriggersFor && (
        <PumpTriggersSheet
          pump={viewingTriggersFor}
          deviceOptions={devices.filter((d) => d.farmId === viewingTriggersFor.farmId)}
          onClose={() => setViewingTriggersFor(null)}
          onChanged={refetch}
        />
      )}

      {viewingRuraflexFor && (
        <RuraflexModeSheet
          pump={viewingRuraflexFor}
          onClose={() => setViewingRuraflexFor(null)}
          onChanged={refetch}
        />
      )}

      {viewingHistoryFor && (
        <DeviceHistorySheet
          device={viewingHistoryFor}
          onClose={() => setViewingHistoryFor(null)}
        />
      )}
    </AccessGate>
  );
}

function DeviceCard({
  device, onChanged, onConfigure, onSchedule, onTriggers, onRuraflex, onHistory,
}: {
  device: TelemetryDevice; onChanged: () => void; onConfigure: () => void; onSchedule: () => void; onTriggers: () => void; onRuraflex: () => void; onHistory: () => void;
}) {
  const [sending, setSending] = useState(false);
  const latestEntries = Object.values(device.latest ?? {});
  const mostRecent = latestEntries.sort((a, b) => (a.recordedAt < b.recordedAt ? 1 : -1))[0] ?? null;
  const isLive = mostRecent ? Date.now() - new Date(mostRecent.recordedAt).getTime() < staleAfterMs(device) : false;

  const sendCommand = async (action: PumpCommandAction) => {
    if (!device.pump) return;
    setSending(true);
    await fetch("/api/pump-commands", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pumpId: device.pump.id, action }),
    });
    setSending(false);
    onChanged();
  };

  const pctEntry = latestEntries.find((e) => e.metric.endsWith("_pct"));

  return (
    <div className="tm-card">
      <div className="tm-card-head">
        <span className={`tm-status-dot${mostRecent ? (isLive ? " live" : " stale") : ""}`} />
        <span className="tm-card-name" title={device.name}>{device.name}</span>
        {device.pump && (
          <>
            <button className="link-btn" onClick={onSchedule} aria-label={`${device.name} schedules`}>
              <Clock size={15} strokeWidth={1.75} />
            </button>
            <button className="link-btn" onClick={onTriggers} aria-label={`${device.name} triggers`}>
              <Zap size={15} strokeWidth={1.75} />
            </button>
            <button className="link-btn" onClick={onRuraflex} aria-label={`${device.name} Ruraflex mode`}>
              <Leaf size={15} strokeWidth={1.75} />
            </button>
          </>
        )}
        <button className="link-btn" onClick={onHistory} aria-label={`${device.name} history`}>
          <LineChartIcon size={15} strokeWidth={1.75} />
        </button>
        <button className="link-btn" onClick={onConfigure} aria-label={`Configure ${device.name}`}>
          <Settings2 size={15} strokeWidth={1.75} />
        </button>
      </div>

      <div className="tm-card-body">
        {pctEntry && (
          <button
            className="link-btn"
            onClick={onHistory}
            aria-label={`${device.name} history`}
            style={{ padding: 0, border: "none", background: "none", cursor: "pointer" }}
          >
            <TankGauge pct={pctEntry.value} />
          </button>
        )}
        <div className="tm-card-info">
          {device.pump ? (
            <span className={`tm-pump-state ${pumpStateClass(device.pump, device)}`}>
              {pumpStateLabel(device.pump, device)}
            </span>
          ) : !pctEntry && mostRecent ? (
            <span className="tm-pump-state">{formatValue(mostRecent.metric, mostRecent.value, device.calibrationUnit)}</span>
          ) : null}
          {pctEntry && <span className="tm-card-sub">Input {pctEntry.value.toFixed(2)}%</span>}
          {latestEntries.filter((e) => e !== pctEntry && !HIDDEN_METRICS.has(e.metric)).map((e) => (
            <MetricTag key={e.metric} metric={e.metric} value={e.value} unit={device.calibrationUnit} />
          ))}
          <span className="tm-card-sub">
            {mostRecent ? timeAgo(mostRecent.recordedAt) : "No data yet"}
            {mostRecent && !isLive && <span className="tm-offline-label"> · Offline</span>}
          </span>
          {device.pump?.requiresManualRestart && (
            <span className="tm-card-sub" style={{ color: "#B5533C" }}>
              Stopped itself — won&apos;t auto-restart until you tap Start
            </span>
          )}
          {device.pump && <BoreholeCycleNote device={device} />}
          {device.pump && <ActiveScheduleNote pump={device.pump} />}
        </div>
      </div>

      {device.pump && (
        <div className="tm-card-actions">
          {showStopButton(device.pump) ? (
            <button className="tm-pump-btn stop" onClick={() => sendCommand("STOP")} disabled={sending}>
              <Square size={13} /> Stop
            </button>
          ) : (
            <button className="tm-pump-btn" onClick={() => sendCommand("START")} disabled={sending}>
              <Play size={13} /> Start
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// One card per physical pivot, grouping every device tagged with that
// pivotId — the pivot's own sensors (tower/center-box pressure, level) show
// as small readouts, and if one of those devices has a paired Pump it gets
// its own boxed-off section with start/stop controls, since that's a
// distinct piece of equipment (the pump house) even though it reports
// through the same pivot.
function PivotCard({
  pivotName, devices, onChanged, onConfigure, onSchedule, onTriggers, onRuraflex, onHistory,
}: {
  pivotName: string; devices: TelemetryDevice[]; onChanged: () => void; onConfigure: (d: TelemetryDevice) => void;
  onSchedule: (d: TelemetryDevice) => void; onTriggers: (d: TelemetryDevice) => void; onRuraflex: (d: TelemetryDevice) => void;
  onHistory: (d: TelemetryDevice) => void;
}) {
  const pumpDevice = devices.find((d) => d.pump) ?? null;
  const sensorDevices = devices.filter((d) => d !== pumpDevice);

  const allLatest = devices.flatMap((d) => Object.values(d.latest ?? {}));
  const mostRecent = allLatest.sort((a, b) => (a.recordedAt < b.recordedAt ? 1 : -1))[0] ?? null;
  const isLive = mostRecent ? Date.now() - new Date(mostRecent.recordedAt).getTime() < Math.max(...devices.map(staleAfterMs)) : false;

  return (
    <div className="tm-pivot-card">
      <div className="tm-pivot-head">
        <span className={`tm-status-dot${mostRecent ? (isLive ? " live" : " stale") : ""}`} />
        <span className="tm-pivot-name" title={pivotName}>{pivotName}</span>
        {mostRecent && !isLive && <span className="tm-offline-label">Offline</span>}
      </div>

      {sensorDevices.length > 0 && (
        <div className="tm-pivot-sensors">
          {sensorDevices.map((d) => {
            const entries = Object.values(d.latest ?? {});
            return (
              <div key={d.id} className="tm-pivot-sensor">
                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <span className="tm-pivot-sensor-label" title={d.name}>{d.name}</span>
                  <button className="link-btn" onClick={() => onHistory(d)} aria-label={`${d.name} history`}>
                    <LineChartIcon size={12} strokeWidth={1.75} />
                  </button>
                  <button className="link-btn" onClick={() => onConfigure(d)} aria-label={`Configure ${d.name}`}>
                    <Settings2 size={12} strokeWidth={1.75} />
                  </button>
                </div>
                {entries.length === 0 ? (
                  <span className="tm-card-sub">No data yet</span>
                ) : (
                  entries.map((e) => (
                    <MetricTag key={e.metric} metric={e.metric} value={e.value} unit={d.calibrationUnit} className="tm-pivot-sensor-value" />
                  ))
                )}
              </div>
            );
          })}
        </div>
      )}

      {pumpDevice && (
        <PumpBox
          device={pumpDevice}
          onChanged={onChanged}
          onConfigure={() => onConfigure(pumpDevice)}
          onSchedule={() => onSchedule(pumpDevice)}
          onTriggers={() => onTriggers(pumpDevice)}
          onRuraflex={() => onRuraflex(pumpDevice)}
          onHistory={() => onHistory(pumpDevice)}
        />
      )}
    </div>
  );
}

// The pump box inside a PivotCard — same start/stop behaviour as a standalone
// pump DeviceCard, just nested so it reads as "this pivot's pump" rather than
// an unrelated tile. Also carries a Schedule button, since "when does this
// pump run" is the main day-to-day question
// for a pivot's pump specifically.
function PumpBox({
  device, onChanged, onConfigure, onSchedule, onTriggers, onRuraflex, onHistory,
}: {
  device: TelemetryDevice; onChanged: () => void; onConfigure: () => void; onSchedule: () => void; onTriggers: () => void; onRuraflex: () => void; onHistory: () => void;
}) {
  const [sending, setSending] = useState(false);
  if (!device.pump) return null;
  const pump = device.pump;
  const latestEntries = Object.values(device.latest ?? {});
  const mostRecent = latestEntries.sort((a, b) => (a.recordedAt < b.recordedAt ? 1 : -1))[0] ?? null;
  const isLive = mostRecent ? Date.now() - new Date(mostRecent.recordedAt).getTime() < staleAfterMs(device) : false;

  const sendCommand = async (action: PumpCommandAction) => {
    setSending(true);
    await fetch("/api/pump-commands", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pumpId: pump.id, action }),
    });
    setSending(false);
    onChanged();
  };

  return (
    <div className="tm-pivot-pump-box">
      <div className="tm-pivot-pump-head">
        <span className={`tm-pump-state ${pumpStateClass(pump, device)}`}>
          {pump.pendingCommand || boreholeCycle(device)?.resting ? pumpStateLabel(pump, device) : pump.running ? "Pump running" : "Pump stopped"}
        </span>
        <div style={{ display: "flex", gap: 6 }}>
          <button className="link-btn" onClick={onSchedule} aria-label={`${device.name} schedules`}>
            <Clock size={13} strokeWidth={1.75} />
          </button>
          <button className="link-btn" onClick={onTriggers} aria-label={`${device.name} triggers`}>
            <Zap size={13} strokeWidth={1.75} />
          </button>
          <button className="link-btn" onClick={onRuraflex} aria-label={`${device.name} Ruraflex mode`}>
            <Leaf size={13} strokeWidth={1.75} />
          </button>
          <button className="link-btn" onClick={onHistory} aria-label={`${device.name} history`}>
            <LineChartIcon size={13} strokeWidth={1.75} />
          </button>
          <button className="link-btn" onClick={onConfigure} aria-label={`Configure ${device.name}`}>
            <Settings2 size={13} strokeWidth={1.75} />
          </button>
        </div>
      </div>
      {latestEntries.filter((e) => !HIDDEN_METRICS.has(e.metric)).map((e) => (
        <MetricTag key={e.metric} metric={e.metric} value={e.value} unit={device.calibrationUnit} />
      ))}
      <span className="tm-card-sub">
        {mostRecent ? timeAgo(mostRecent.recordedAt) : "No data yet"}
        {mostRecent && !isLive && <span className="tm-offline-label"> · Offline</span>}
      </span>
      {pump.requiresManualRestart && (
        <span className="tm-card-sub" style={{ color: "#B5533C" }}>
          Stopped itself (not by a command from here) — won&apos;t auto-restart until you tap Start
        </span>
      )}

      <BoreholeCycleNote device={device} />
      <ActiveScheduleNote pump={pump} />

      <div className="tm-card-actions">
        {showStopButton(pump) ? (
          <button className="tm-pump-btn stop" onClick={() => sendCommand("STOP")} disabled={sending}>
            <Square size={13} /> Stop
          </button>
        ) : (
          <button className="tm-pump-btn" onClick={() => sendCommand("START")} disabled={sending}>
            <Play size={13} /> Start
          </button>
        )}
      </div>
    </div>
  );
}

// Whichever schedule(s) are actually switched on for this pump, shown right
// on the card — nothing shown at all when none are on, rather than listing
// every schedule this pump could use (that's what the clock icon's quick
// view is for).
function ActiveScheduleNote({ pump }: { pump: Pump }) {
  if (!pump.activeScheduleNames.length) return null;
  return <span className="tm-card-sub" style={{ color: "var(--normal)" }}>Schedule: {pump.activeScheduleNames.join(", ")}</span>;
}

// Opened via the gear icon on ANY device card, not just pumps — a tank
// sensor has no pump of its own, but you still need to (a) calibrate its
// reading and (b) set up triggers that watch IT and act on some pump
// elsewhere on the farm (e.g. "tank hits 99% -> stop the gravity pump
// feeding it"), which is why triggers/schedules here are scoped to the
// whole farm rather than to this one device.
function DeviceConfigSheet({ device, onClose, onChanged }: { device: TelemetryDevice; onClose: () => void; onChanged: () => void }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  return createPortal(
    <div className="detail-sheet-overlay" onClick={onClose}>
      <div className="detail-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="ds-head">
          <h2>{device.name}</h2>
          <button className="close" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>

        <CalibrationSection device={device} onChanged={onChanged} />
      </div>
    </div>,
    document.body
  );
}

type CalPointRow = { raw: string; value: string };

// Pre-fill the table from whatever's actually saved — calibrationPoints if
// this device already has 2+, otherwise reconstruct 2 rows from the legacy
// scale/offset so reopening the sheet never shows a blank table for a
// device that was already calibrated the old way. A truly never-calibrated
// device (scale 1, offset 0) gets the old friendly starting guess instead
// of a useless "4 -> 4" row.
function initialCalRows(device: TelemetryDevice): CalPointRow[] {
  if (device.calibrationPoints && device.calibrationPoints.length >= 2) {
    return device.calibrationPoints
      .slice()
      .sort((a, b) => a.raw - b.raw)
      .map((p) => ({ raw: String(p.raw), value: String(p.value) }));
  }
  if (device.calibrationScale === 1 && device.calibrationOffset === 0) {
    return [{ raw: "4", value: "0" }, { raw: "20", value: "" }];
  }
  const at = (raw: number) => String(raw * device.calibrationScale + device.calibrationOffset);
  return [{ raw: "4", value: at(4) }, { raw: "20", value: at(20) }];
}

function CalibrationSection({ device, onChanged }: { device: TelemetryDevice; onChanged: () => void }) {
  const [rows, setRows] = useState<CalPointRow[]>(() => initialCalRows(device));
  const [saving, setSaving] = useState(false);
  const firstMetric = Object.values(device.latest ?? {})[0]?.metric;
  const [unit, setUnit] = useState<"pct" | "bar">(
    device.calibrationUnit ?? (firstMetric === "pressure" || firstMetric?.endsWith("_bar") ? "bar" : "pct")
  );

  const validPoints = rows
    .filter((r) => r.raw !== "" && r.value !== "")
    .map((r) => ({ raw: Number(r.raw), value: Number(r.value) }))
    .filter((p) => !Number.isNaN(p.raw) && !Number.isNaN(p.value));
  const hasDupeRaw = new Set(validPoints.map((p) => p.raw)).size !== validPoints.length;
  const canSave = validPoints.length >= 2 && !hasDupeRaw;

  // Reversing today's raw sensor value out of the currently-saved reading
  // only works for the legacy linear form (scale/offset) — once a device
  // has real calibrationPoints, interpolation isn't reliably invertible, so
  // there's no raw figure to show or re-preview against the edited rows.
  const rawEntry = Object.values(device.latest ?? {})[0] ?? null;
  const usesLegacyCalibration = !(device.calibrationPoints && device.calibrationPoints.length >= 2);
  const rawValue = rawEntry && usesLegacyCalibration
    ? (rawEntry.value - device.calibrationOffset) / device.calibrationScale
    : null;
  const livePreview = rawValue != null && canSave
    ? calibrate(rawValue, 1, 0, [...validPoints].sort((a, b) => a.raw - b.raw))
    : null;

  const updateRow = (i: number, patch: Partial<CalPointRow>) =>
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const addRow = () => setRows((rs) => [...rs, { raw: "", value: "" }]);
  const removeRow = (i: number) => setRows((rs) => rs.filter((_, idx) => idx !== i));

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const sorted = validPoints.sort((a, b) => a.raw - b.raw);
    await fetch(`/api/telemetry-devices/${device.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ calibrationPoints: sorted, calibrationUnit: unit }),
    });
    setSaving(false);
    onChanged();
  };

  return (
    <div className="field" style={{ marginTop: 14 }}>
      <span className="field-label">Sensor calibration</span>
      <p className="ds-note">
        Two points are enough — e.g. a 4-20mA pressure transducer rated 0-10 bar: 4 reads as 0, 20 reads as 10.
        For a tank level probe: 4 reads as 0%, then fill the tank, note the mA reading, and set that as 100%.
        Add more points to correct a sensor that isn&apos;t perfectly linear, or to extend past 100% for overfill.
      </p>
      {rawValue != null && (
        <p className="ds-note">Raw sensor reading right now: {rawValue.toFixed(2)}{livePreview != null ? ` → shown as ${livePreview.toFixed(2)}${unit === "bar" ? " bar" : "%"}` : ""}</p>
      )}

      <div className="field" style={{ marginBottom: 10 }}>
        <span className="field-label">Shown as</span>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            className="save-btn small"
            style={unit === "pct" ? undefined : { background: "transparent", color: "var(--ink)", border: "1px solid var(--paper-deep)" }}
            onClick={() => setUnit("pct")}
            type="button"
          >
            Percent
          </button>
          <button
            className="save-btn small"
            style={unit === "bar" ? undefined : { background: "transparent", color: "var(--ink)", border: "1px solid var(--paper-deep)" }}
            onClick={() => setUnit("bar")}
            type="button"
          >
            Bar
          </button>
        </div>
      </div>

      <div style={{ display: "flex", gap: 8, marginBottom: 4 }}>
        <span className="field-label" style={{ flex: 1 }}>Raw</span>
        <span className="field-label" style={{ flex: 1 }}>Reads as</span>
        <span style={{ width: 28 }} />
      </div>
      {rows.map((r, i) => (
        <div key={i} style={{ display: "flex", gap: 8, marginBottom: 6, alignItems: "center" }}>
          <input className="field-input small" style={{ flex: 1 }} type="number" value={r.raw} onChange={(e) => updateRow(i, { raw: e.target.value })} />
          <input className="field-input small" style={{ flex: 1 }} type="number" value={r.value} onChange={(e) => updateRow(i, { value: e.target.value })} placeholder={i === 0 ? "e.g. 0" : "e.g. 100"} />
          <button className="link-btn" onClick={() => removeRow(i)} disabled={rows.length <= 2} aria-label="Remove point" style={{ width: 28, opacity: rows.length <= 2 ? 0.35 : 1 }}>
            <Trash2 size={14} strokeWidth={1.75} />
          </button>
        </div>
      ))}
      <button className="link-btn" onClick={addRow}>+ Add calibration point</button>
      {hasDupeRaw && <p className="ds-note" style={{ color: "var(--accent)" }}>Two points can&apos;t share the same raw value.</p>}

      <div style={{ marginTop: 10 }}>
        <button className="save-btn small" onClick={save} disabled={saving || !canSave}>{saving ? "Saving…" : "Save calibration"}</button>
      </div>
    </div>
  );
}

// Opened from the small lightning icon on a pump's own card — full add/
// edit/delete for that pump's triggers (unlike schedules, there's no
// separate global manager: a trigger only ever controls one pump, so it
// makes sense to manage it right from that pump). The "watch device" can be
// any device on the same farm (e.g. a tank's level sensor triggering a pump
// elsewhere), but which pump it controls is fixed to this one.
function PumpTriggersSheet({
  pump, deviceOptions, onClose, onChanged,
}: {
  pump: Pump; deviceOptions: TelemetryDevice[]; onClose: () => void; onChanged: () => void;
}) {
  const { data, refetch } = useApi<{ triggers: PumpTrigger[] }>(`/api/pump-triggers?pumpId=${pump.id}`);
  const triggers = data?.triggers ?? [];

  const [deviceId, setDeviceId] = useState(deviceOptions[0]?.id ?? "");
  const [metric, setMetric] = useState("level_pct");
  const [comparison, setComparison] = useState<TriggerComparison>("BELOW");
  const [threshold, setThreshold] = useState("");
  const [action, setAction] = useState<PumpCommandAction>("START");
  const [stableDelay, setStableDelay] = useState("0");
  const [respectSchedule, setRespectSchedule] = useState(false);
  const [overrideThreshold, setOverrideThreshold] = useState("");
  const [saving, setSaving] = useState(false);

  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  const refetchAll = () => {
    refetch();
    onChanged();
  };

  const add = async () => {
    if (threshold === "" || !deviceId) return;
    setSaving(true);
    await fetch("/api/pump-triggers", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pumpId: pump.id, deviceId, metric, comparison, threshold: Number(threshold), action,
        stableDelayMinutes: Number(stableDelay) || 0,
        respectSchedule,
        overrideThreshold: overrideThreshold !== "" ? Number(overrideThreshold) : null,
      }),
    });
    setSaving(false);
    setThreshold("");
    setOverrideThreshold("");
    refetchAll();
  };

  const toggleEnabled = async (t: PumpTrigger) => {
    await fetch(`/api/pump-triggers/${t.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: !t.enabled }) });
    refetchAll();
  };

  const remove = async (id: string) => {
    await fetch(`/api/pump-triggers/${id}`, { method: "DELETE" });
    refetchAll();
  };

  return createPortal(
    <div className="detail-sheet-overlay" onClick={onClose}>
      <div className="detail-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="ds-head">
          <h2>{pump.name} triggers</h2>
          <button className="close" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>

        {triggers.length === 0 && <p className="ds-note" style={{ marginTop: 14 }}>No triggers yet — this pump only runs manually or on a schedule.</p>}
        <div className="field" style={{ marginTop: 14 }}>
          {triggers.map((t) => {
            const d = deviceOptions.find((x) => x.id === t.deviceId);
            return (
              <div key={t.id} className="settings-row">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span className="mr-sub">
                    {d?.name ?? "device"} {metricLabel(t.metric)} {t.comparison === "BELOW" ? "<" : ">"} {t.threshold}
                    {" → "}{t.action === "START" ? "Start" : "Stop"}
                    {t.stableDelayMinutes > 0 ? ` (holds ${t.stableDelayMinutes}m)` : ""}
                    {t.respectSchedule ? " · off outside schedule" : ""}
                    {t.overrideThreshold != null ? `, unless past ${t.overrideThreshold} (overrides schedule + Ruraflex)` : ""}
                  </span>
                  <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    <button className="link-btn" onClick={() => toggleEnabled(t)}>{t.enabled ? "Enabled" : "Disabled"}</button>
                    <button className="link-btn" onClick={() => remove(t.id)} aria-label="Remove trigger"><Trash2 size={14} strokeWidth={1.75} /></button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
          <label className="field" style={{ flex: 1, minWidth: 120 }}>
            <span className="field-label">Watch device</span>
            <select className="field-input small" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
              {deviceOptions.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          <label className="field" style={{ flex: 1, minWidth: 100 }}>
            <span className="field-label">Metric</span>
            <input className="field-input small" list="metric-suggestions" value={metric} onChange={(e) => setMetric(e.target.value)} />
            <datalist id="metric-suggestions">{METRIC_SUGGESTIONS.map((m) => <option key={m} value={m} />)}</datalist>
          </label>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <label className="field" style={{ flex: 1, minWidth: 90 }}>
            <span className="field-label">When</span>
            <select className="field-input small" value={comparison} onChange={(e) => setComparison(e.target.value as TriggerComparison)}>
              <option value="BELOW">Drops below</option>
              <option value="ABOVE">Rises above</option>
            </select>
          </label>
          <label className="field" style={{ flex: 1, minWidth: 80 }}>
            <span className="field-label">Threshold</span>
            <input className="field-input small" type="number" value={threshold} onChange={(e) => setThreshold(e.target.value)} placeholder="e.g. 80" />
          </label>
          <label className="field" style={{ flex: 1, minWidth: 90 }}>
            <span className="field-label">Action</span>
            <select className="field-input small" value={action} onChange={(e) => setAction(e.target.value as PumpCommandAction)}>
              <option value="START">Start pump</option>
              <option value="STOP">Stop pump</option>
            </select>
          </label>
        </div>
        <label className="field">
          <span className="field-label">Stable delay (min)</span>
          <input className="field-input small" type="number" min={0} value={stableDelay} onChange={(e) => setStableDelay(e.target.value)} style={{ maxWidth: 100 }} />
        </label>

        {action === "START" && (
          <>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, marginTop: 6 }}>
              <input type="checkbox" checked={respectSchedule} onChange={(e) => setRespectSchedule(e.target.checked)} />
              Don&apos;t start outside this pump&apos;s active schedule window (only matters if a schedule is switched on for it)
            </label>
            <label className="field" style={{ marginTop: 6 }}>
              <span className="field-label">Start anyway past (optional safety floor)</span>
              <input className="field-input small" type="number" value={overrideThreshold} onChange={(e) => setOverrideThreshold(e.target.value)} placeholder="e.g. 60" style={{ maxWidth: 140 }} />
              <span className="ds-note">Forces a start even outside this pump&apos;s schedule window and even during a Ruraflex-restricted (Red/peak) period, whichever applies.</span>
            </label>
          </>
        )}

        <button className="save-btn small" onClick={add} disabled={saving || threshold === "" || !deviceId} style={{ marginTop: 10 }}>
          {saving ? "Adding…" : "Add trigger"}
        </button>
      </div>
    </div>,
    document.body
  );
}

// Opened from Live monitoring's own Settings icon — every pump across every
// farm is linkable here, since this is the one place schedules get created,
// named and assigned. Lists existing schedules (name + which pumps they're
// linked to) with Edit/Delete, plus "+ Add schedule"; the actual
// create/edit form is ScheduleEditorSheet below.
function SchedulesSheet({ allPumps, onClose, onChanged }: { allPumps: Pump[]; onClose: () => void; onChanged: () => void }) {
  const { data, refetch } = useApi<{ schedules: ScheduleWithLinks[] }>("/api/schedules");
  const schedules = data?.schedules ?? [];
  const [editing, setEditing] = useState<ScheduleWithLinks | "new" | null>(null);

  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  const refetchAll = () => {
    refetch();
    onChanged();
  };

  const remove = async (id: string) => {
    await fetch(`/api/schedules/${id}`, { method: "DELETE" });
    refetchAll();
  };

  if (editing) {
    return (
      <ScheduleEditorSheet
        schedule={editing === "new" ? null : editing}
        allPumps={allPumps}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          refetchAll();
        }}
      />
    );
  }

  return createPortal(
    <div className="detail-sheet-overlay" onClick={onClose}>
      <div className="detail-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="ds-head">
          <h2>Schedules</h2>
          <button className="close" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        {allPumps.length === 0 ? (
          <p className="ds-note" style={{ marginTop: 14 }}>
            No pump registered yet, so there&apos;s nothing to schedule — register one in
            Settings → Telemetry devices first.
          </p>
        ) : (
          <>
            {schedules.length === 0 && <p className="ds-note" style={{ marginTop: 14 }}>No schedules yet.</p>}
            <div className="field" style={{ marginTop: 14 }}>
              {schedules.map((s) => (
                <div key={s.id} className="settings-row">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span className="mr-sub">
                      {s.name} · linked to {s.pumps.length ? s.pumps.map((p) => p.pump.name).join(", ") : "no pumps"}
                    </span>
                    <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                      <button className="link-btn" onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`}><Pencil size={14} strokeWidth={1.75} /></button>
                      <button className="link-btn" onClick={() => remove(s.id)} aria-label={`Delete ${s.name}`}><Trash2 size={14} strokeWidth={1.75} /></button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <button className="save-btn small" onClick={() => setEditing("new")} style={{ marginTop: 8 }}>+ Add schedule</button>
          </>
        )}
      </div>
    </div>,
    document.body
  );
}

type EditableTrigger = { action: PumpCommandAction; time: string };
type EditableGroup = { enabled: boolean; daysOfWeek: number[]; months: number[]; triggers: EditableTrigger[] };

// The create/edit form for one schedule — name, which pumps can use it, and
// one or more Recurring Groups, each with its own days/months filter and
// its own list of Start/Stop times. Several groups is what lets one named
// schedule cover a whole Ruraflex tariff (different windows in different
// seasons) rather than needing a separate schedule per season.
function ScheduleEditorSheet({
  schedule, allPumps, onClose, onSaved,
}: {
  schedule: ScheduleWithLinks | null; allPumps: Pump[]; onClose: () => void; onSaved: () => void;
}) {
  const [name, setName] = useState(schedule?.name ?? "");
  const [pumpIds, setPumpIds] = useState<string[]>(schedule?.pumps.map((p) => p.pumpId) ?? []);
  const [groups, setGroups] = useState<EditableGroup[]>(
    schedule?.groups.map((g) => ({
      enabled: g.enabled,
      daysOfWeek: g.daysOfWeek,
      months: g.months,
      triggers: g.triggers.map((t) => ({ action: t.action, time: t.time })),
    })) ?? [{ enabled: true, daysOfWeek: [], months: [], triggers: [{ action: "START", time: "06:00" }, { action: "STOP", time: "18:00" }] }]
  );
  const [saving, setSaving] = useState(false);

  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  const togglePump = (id: string) => setPumpIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const updateGroup = (i: number, patch: Partial<EditableGroup>) => setGroups((prev) => prev.map((g, idx) => (idx === i ? { ...g, ...patch } : g)));
  const addGroup = () => setGroups((prev) => [...prev, { enabled: true, daysOfWeek: [], months: [], triggers: [{ action: "START", time: "06:00" }] }]);
  const removeGroup = (i: number) => setGroups((prev) => prev.filter((_, idx) => idx !== i));

  const updateTrigger = (gi: number, ti: number, patch: Partial<EditableTrigger>) =>
    setGroups((prev) => prev.map((g, idx) => (idx !== gi ? g : { ...g, triggers: g.triggers.map((t, j) => (j === ti ? { ...t, ...patch } : t)) })));
  const addTrigger = (gi: number) =>
    setGroups((prev) => prev.map((g, idx) => (idx !== gi ? g : { ...g, triggers: [...g.triggers, { action: "START" as PumpCommandAction, time: "06:00" }] })));
  const removeTrigger = (gi: number, ti: number) =>
    setGroups((prev) => prev.map((g, idx) => (idx !== gi ? g : { ...g, triggers: g.triggers.filter((_, j) => j !== ti) })));

  const toggleDay = (gi: number, d: number) => {
    const current = groups[gi].daysOfWeek;
    updateGroup(gi, { daysOfWeek: current.includes(d) ? current.filter((x) => x !== d) : [...current, d].sort((a, b) => a - b) });
  };
  const toggleMonth = (gi: number, m: number) => {
    const current = groups[gi].months;
    updateGroup(gi, { months: current.includes(m) ? current.filter((x) => x !== m) : [...current, m].sort((a, b) => a - b) });
  };

  const save = async () => {
    if (!name.trim() || !groups.length) return;
    setSaving(true);
    const farmId = allPumps.find((p) => pumpIds.includes(p.id))?.farmId ?? allPumps[0]?.farmId ?? "";
    const body = JSON.stringify({ farmId, name: name.trim(), pumpIds, groups });
    if (schedule) {
      await fetch(`/api/schedules/${schedule.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body });
    } else {
      await fetch("/api/schedules", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    }
    setSaving(false);
    onSaved();
  };

  return createPortal(
    <div className="detail-sheet-overlay" onClick={onClose}>
      <div className="detail-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="ds-head">
          <h2>{schedule ? "Edit schedule" : "Add schedule"}</h2>
          <button className="close" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>

        <label className="field" style={{ marginTop: 14 }}>
          <span className="field-label">Name</span>
          <input className="field-input small" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Ruraflex Green only" />
        </label>

        <div className="field" style={{ marginTop: 10 }}>
          <span className="field-label">Pumps that can use this schedule</span>
          <div className="chip-wrap">
            {allPumps.map((p) => (
              <button key={p.id} type="button" className={`paddock-chip fert-chip${pumpIds.includes(p.id) ? " on" : ""}`} onClick={() => togglePump(p.id)}>{p.name}</button>
            ))}
          </div>
        </div>

        {groups.map((g, gi) => (
          <div key={gi} className="field" style={{ marginTop: 14, border: "1px solid var(--paper-deep)", borderRadius: 10, padding: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span className="field-label">Group {gi + 1}</span>
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <button className="link-btn" onClick={() => updateGroup(gi, { enabled: !g.enabled })}>{g.enabled ? "On" : "Off"}</button>
                {groups.length > 1 && (
                  <button className="link-btn" onClick={() => removeGroup(gi)} aria-label="Remove group"><Trash2 size={14} strokeWidth={1.75} /></button>
                )}
              </div>
            </div>

            {g.triggers.map((t, ti) => (
              <div key={ti} style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center" }}>
                <select className="field-input small" value={t.action} onChange={(e) => updateTrigger(gi, ti, { action: e.target.value as PumpCommandAction })} style={{ width: 90 }}>
                  <option value="START">Start</option>
                  <option value="STOP">Stop</option>
                </select>
                <input className="field-input small" type="time" value={t.time} onChange={(e) => updateTrigger(gi, ti, { time: e.target.value })} style={{ flex: 1 }} />
                {g.triggers.length > 1 && (
                  <button className="link-btn" onClick={() => removeTrigger(gi, ti)} aria-label="Remove time"><Trash2 size={14} strokeWidth={1.75} /></button>
                )}
              </div>
            ))}
            <button className="link-btn" onClick={() => addTrigger(gi)} style={{ marginTop: 6 }}>+ Add start/stop time</button>

            <div style={{ marginTop: 10 }}>
              <span className="field-label">Days (none picked = every day)</span>
              <div className="chip-wrap">
                {DAY_LABELS.map((lbl, i) => (
                  <button key={i} type="button" className={`paddock-chip fert-chip${g.daysOfWeek.includes(i) ? " on" : ""}`} onClick={() => toggleDay(gi, i)}>{lbl}</button>
                ))}
              </div>
            </div>

            <div style={{ marginTop: 10 }}>
              <span className="field-label">Months (none picked = every month)</span>
              <div className="chip-wrap">
                {MONTH_LABELS.map((lbl, i) => (
                  <button key={i} type="button" className={`paddock-chip fert-chip${g.months.includes(i + 1) ? " on" : ""}`} onClick={() => toggleMonth(gi, i + 1)}>{lbl}</button>
                ))}
              </div>
            </div>
          </div>
        ))}

        <button className="link-btn" onClick={addGroup} style={{ marginTop: 10 }}>+ Add group</button>

        <button className="save-btn small" onClick={save} disabled={saving || !name.trim() || !groups.length} style={{ marginTop: 14 }}>
          {saving ? "Saving…" : "Save schedule"}
        </button>
      </div>
    </div>,
    document.body
  );
}

// Opened from the small clock icon on a pump's own card — just this pump's
// already-linked schedules (linked from ScheduleEditorSheet above), toggle
// on/off only. No add/remove/edit here on purpose: that always happens from
// the one global manager, this is just a quick look at what's already
// pointed at this particular pump.
function PumpSchedulesQuickView({ pump, onClose, onChanged }: { pump: Pump; onClose: () => void; onChanged: () => void }) {
  const { data, refetch } = useApi<{ schedules: ScheduleWithLinks[] }>(`/api/schedules?farmId=${pump.farmId}`);
  const schedules = (data?.schedules ?? []).filter((s) => s.pumps.some((p) => p.pumpId === pump.id));

  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  const toggleEnabled = async (link: SchedulePumpLink) => {
    await fetch(`/api/schedule-pumps/${link.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: !link.enabled }) });
    refetch();
    onChanged();
  };

  return createPortal(
    <div className="detail-sheet-overlay" onClick={onClose}>
      <div className="detail-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="ds-head">
          <h2>{pump.name} schedules</h2>
          <button className="close" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        {schedules.length === 0 ? (
          <p className="ds-note" style={{ marginTop: 14 }}>No schedule set — runs at all hours.</p>
        ) : (
          <div className="field" style={{ marginTop: 14 }}>
            {schedules.map((s) => {
              const link = s.pumps.find((p) => p.pumpId === pump.id)!;
              return (
                <div key={s.id} className="settings-row">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span className="mr-sub">{s.name} · {scheduleSummary(s)}</span>
                    <button className="link-btn" onClick={() => toggleEnabled(link)}>{link.enabled ? "On" : "Off"}</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

const RURAFLEX_MODE_OPTIONS: { value: PumpRuraflexMode; label: string; help: string }[] = [
  { value: "ALL_HOURS", label: "All hours", help: "Runs whenever triggers/schedules say to, no tariff restriction." },
  { value: "GREEN_ORANGE", label: "Green + Orange", help: "Runs in off-peak and standard hours, never in Red (peak) hours." },
  { value: "GREEN_ONLY", label: "Green only", help: "Only ever runs in the cheapest off-peak hours." },
];

// Ruraflex tariff mode for one pump. A START PumpTrigger's own "safety
// floor" (overrideThreshold) already forces a start regardless of Red/peak
// hours too, same as it does for a respectSchedule trigger — set that from
// this pump's Triggers sheet (the lightning-bolt icon), not here.
function RuraflexModeSheet({ pump, onClose, onChanged }: { pump: Pump; onClose: () => void; onChanged: () => void }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const [saving, setSaving] = useState(false);
  if (!mounted) return null;

  const setMode = async (mode: PumpRuraflexMode) => {
    if (mode === pump.ruraflexMode || saving) return;
    setSaving(true);
    await fetch(`/api/pumps/${pump.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ruraflexMode: mode }),
    });
    setSaving(false);
    onChanged();
    onClose();
  };

  return createPortal(
    <div className="detail-sheet-overlay" onClick={onClose}>
      <div className="detail-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="ds-head">
          <h2>{pump.name} &mdash; Ruraflex mode</h2>
          <button className="close" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <div className="field" style={{ marginTop: 14, gap: 10, display: "flex", flexDirection: "column" }}>
          {RURAFLEX_MODE_OPTIONS.map((opt) => (
            <label key={opt.value} className="settings-row" style={{ display: "flex", gap: 10, alignItems: "flex-start", cursor: "pointer" }}>
              <input
                type="radio"
                name="ruraflexMode"
                checked={pump.ruraflexMode === opt.value}
                onChange={() => setMode(opt.value)}
                disabled={saving}
                style={{ marginTop: 3 }}
              />
              <span>
                <span className="mr-sub" style={{ fontWeight: 600 }}>{opt.label}</span>
                <br />
                <span className="ds-note">{opt.help}</span>
              </span>
            </label>
          ))}
        </div>
        <p className="ds-note" style={{ marginTop: 14 }}>
          A tank running critically low still overrides this: give its Start trigger a safety-floor threshold
          (this pump&apos;s Triggers sheet) and it&apos;ll start regardless of the current tariff period.
        </p>
      </div>
    </div>,
    document.body
  );
}

// Opened from the small line-chart icon on any device — a tank, a pivot's
// pressure sensor, a pump's run-confirm — not just pumps, since any reading
// worth watching is worth seeing a trend for. run_confirm is excluded from
// the metric picker: it's a step between 0/1, not a trend worth charting.
function DeviceHistorySheet({ device, onClose }: { device: TelemetryDevice; onClose: () => void }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const availableMetrics = Object.keys(device.latest ?? {}).filter((m) => m !== "run_confirm");
  const [metric, setMetric] = useState(availableMetrics[0] ?? "");
  const [range, setRange] = useState<HistoryRange>("24h");
  const { data, refetch } = useApi<{ points: TrendPoint[] }>(
    metric ? `/api/telemetry-devices/${device.id}/history?metric=${encodeURIComponent(metric)}&hours=${HISTORY_RANGE_HOURS[range]}` : null
  );
  // Keep pulling fresh readings while the sheet's open, same as the main
  // page's own 15s self-refresh — otherwise the chart goes stale the moment
  // it's opened instead of tracking what's actually happening right now.
  useEffect(() => {
    const id = setInterval(refetch, 15_000);
    return () => clearInterval(id);
  }, [refetch]);
  if (!mounted) return null;

  const isPct = metric.endsWith("_pct") || device.calibrationUnit === "pct";
  const unit = device.calibrationUnit === "bar" ? " bar" : isPct ? "%" : "";
  const isIntraday = range === "24h";

  return createPortal(
    <div className="detail-sheet-overlay" onClick={onClose}>
      <div className="detail-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="ds-head">
          <h2>{device.name} history</h2>
          <button className="close" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>

        {availableMetrics.length > 1 && (
          <div className="field" style={{ marginTop: 14 }}>
            <span className="field-label">Metric</span>
            <select className="field-input small" value={metric} onChange={(e) => setMetric(e.target.value)}>
              {availableMetrics.map((m) => <option key={m} value={m}>{metricLabel(m)}</option>)}
            </select>
          </div>
        )}

        {!metric ? (
          <p className="ds-note" style={{ marginTop: 14 }}>No readings yet.</p>
        ) : !data ? (
          <Spinner />
        ) : (
          <TrendChart
            points={data.points}
            range={range}
            onRangeChange={setRange}
            ranges={HISTORY_RANGES}
            unit={unit}
            yLabel={metricLabel(metric)}
            height={200}
            dotMode="endpoint"
            // 0-100 normally, but stretched upward when a reading actually
            // overflows past 100% (e.g. a tank that kept filling while
            // telemetry was down) -- a fixed [0,100] domain would otherwise
            // just clip the line off instead of showing the overflow.
            yDomain={isPct ? [0, Math.max(100, ...data.points.map((p) => p.value))] : undefined}
            tickFormatter={isIntraday
              ? (d: string) => new Date(d).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
              : (d: string) => d.slice(5, 10)}
          />
        )}
      </div>
    </div>,
    document.body
  );
}
