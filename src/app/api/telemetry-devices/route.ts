import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { slugify } from "@/lib/utils";
import { calibrate } from "@/lib/calibration";

export const dynamic = "force-dynamic";

const PUMP_KINDS = new Set(["PUMP_CONTROLLER", "PIVOT_CONTROLLER"]);
// Plain 0/1 states (run-confirmation, borehole pump relay / Run flag) — never calibrated.
const DIGITAL_METRICS = new Set(["run_confirm", "pump_relay", "run_enabled", "heartbeat"]);

export async function GET() {
  const devices = await prisma.telemetryDevice.findMany({
    orderBy: [{ farm: { sortOrder: "asc" } }, { sortOrder: "asc" }],
    include: { farm: { select: { id: true, name: true } }, pump: true, pivot: { select: { id: true, name: true } } },
  });

  // Latest reading per device+metric, fetched separately since Prisma can't
  // express "most recent row per group" in one findMany — fine at this
  // scale (a handful of devices, a handful of metrics each). Values are
  // calibrated here (raw * scale + offset) before going out — the stored
  // TelemetryReading.value is always the untouched raw figure.
  const latestByDevice = new Map<string, Record<string, unknown>>();
  for (const d of devices) {
    // The borehole's 15-minute "heartbeat" (worker pollBoreholes) is fetched
    // on its own so it can never push real metrics out of these 20 rows.
    const [metricRows, heartbeat] = await Promise.all([
      prisma.telemetryReading.findMany({
        where: { deviceId: d.id, metric: { not: "heartbeat" } },
        orderBy: { recordedAt: "desc" },
        take: 20, // small cushion in case a device reports more than one metric
      }),
      prisma.telemetryReading.findFirst({ where: { deviceId: d.id, metric: "heartbeat" }, orderBy: { recordedAt: "desc" } }),
    ]);
    const rows = heartbeat ? [...metricRows, heartbeat] : metricRows;
    const byMetric: Record<string, unknown> = {};
    for (const r of rows) {
      if (!byMetric[r.metric]) {
        // run_confirm is a digital 0/1 run-confirmation signal, not an
        // analog reading — a device's calibration is meant for its sensor
        // channel (e.g. pressure), so applying it here too would turn a
        // plain on/off into a meaningless calibrated number.
        const value = DIGITAL_METRICS.has(r.metric) ? r.value : calibrate(r.value, d.calibrationScale, d.calibrationOffset, d.calibrationPoints);
        byMetric[r.metric] = { ...r, value };
      }
    }
    latestByDevice.set(d.id, byMetric);
  }

  // A pump with a command still SENT (published, not yet CONFIRMED or
  // FAILED — see PumpCommand's schema comment and the worker's
  // checkStaleCommands) is "in flight": the app shows Starting…/Stopping…
  // instead of flipping straight to Stop/Start, until either the device's
  // own run-confirmation agrees or the worker times it out after 2 minutes.
  const pendingByPumpId = new Map<string, { action: string; sentAt: Date }>();
  const pumpIds = devices.map((d) => d.pump?.id).filter((id): id is string => !!id);
  if (pumpIds.length) {
    const pending = await prisma.pumpCommand.findMany({
      // PENDING too (pressed in the app, worker not yet through to the
      // device) — otherwise the app shows nothing happening for that time.
      where: { pumpId: { in: pumpIds }, status: { in: ["PENDING", "SENT"] } },
      orderBy: { requestedAt: "desc" },
    });
    for (const cmd of pending) {
      if (!pendingByPumpId.has(cmd.pumpId)) pendingByPumpId.set(cmd.pumpId, { action: cmd.action, sentAt: cmd.sentAt ?? cmd.requestedAt });
    }
  }

  // Which schedule(s) are actually switched on for this pump right now (its
  // SchedulePump.enabled), for the small on-card indicator — distinct from
  // merely being *linked* to a schedule, which only matters in the schedule
  // editor/quick-view.
  const activeByPumpId = new Map<string, string[]>();
  if (pumpIds.length) {
    const activeLinks = await prisma.schedulePump.findMany({
      where: { pumpId: { in: pumpIds }, enabled: true },
      include: { schedule: { select: { name: true } } },
    });
    for (const link of activeLinks) {
      const names = activeByPumpId.get(link.pumpId) ?? [];
      names.push(link.schedule.name);
      activeByPumpId.set(link.pumpId, names);
    }
  }

  return NextResponse.json({
    devices: devices.map((d) => ({
      ...d,
      latest: latestByDevice.get(d.id) ?? {},
      pump: d.pump
        ? { ...d.pump, pendingCommand: pendingByPumpId.get(d.pump.id) ?? null, activeScheduleNames: activeByPumpId.get(d.pump.id) ?? [] }
        : null,
    })),
  });
}

// Creates a device, and for a PUMP_CONTROLLER/PIVOT_CONTROLLER also its
// paired Pump row in the same request (pumpName required for those kinds).
// topicKey is generated from the farm+name rather than typed by hand, with
// a numeric suffix if that slug is already taken, since it just needs to be
// a stable, unique identifier to configure into the physical device later.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const { farmId, name, kind, pumpName, pivotId } = body as { farmId?: string; name?: string; kind?: string; pumpName?: string; pivotId?: string | null };
  if (!farmId || !name?.trim() || !kind) {
    return NextResponse.json({ error: "farmId, name and kind are required" }, { status: 400 });
  }
  if (PUMP_KINDS.has(kind) && !pumpName?.trim()) {
    return NextResponse.json({ error: "pumpName is required for a pump/pivot controller" }, { status: 400 });
  }

  const farm = await prisma.farm.findUnique({ where: { id: farmId }, select: { slug: true } });
  if (!farm) return NextResponse.json({ error: "Unknown farm" }, { status: 400 });

  const base = `${farm.slug}-${slugify(name.trim())}`;
  let topicKey = base;
  let n = 1;
  while (await prisma.telemetryDevice.findUnique({ where: { topicKey } })) {
    n += 1;
    topicKey = `${base}-${n}`;
  }

  const device = await prisma.telemetryDevice.create({
    data: {
      farmId,
      name: name.trim(),
      kind: kind as never,
      topicKey,
      ...(pivotId ? { pivotId } : {}),
      ...(PUMP_KINDS.has(kind)
        ? { pump: { create: { farmId, name: pumpName!.trim() } } }
        : {}),
    },
    include: { farm: { select: { id: true, name: true } }, pump: true },
  });

  return NextResponse.json({ device });
}
