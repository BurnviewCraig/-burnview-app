# Burnview — orientation for a fresh session

Farm management + pump automation app for three real farms (Burnview, Everfair,
Stockton). This file is the "what you'd otherwise have to re-learn" doc — repo
layout and conventions are discoverable by reading the code; this covers the
stuff that isn't visible from the code alone (external systems, scheduled jobs
on Craig's own PC, known data issues, decisions already made and why).

**Confidential**: this is real production farm data (yields, financials,
device locations). Never post it to external tools/services, never include it
in anything published outside this conversation.

## The three systems

- **`burnview-app`** (this repo) — Next.js 15 (App Router) + Prisma + Postgres,
  deployed to **Vercel**. The UI everyone uses, plus all `/api/*` routes. Only
  runs when someone hits it — no long-running process here.
- **`burnview-telemetry-worker`** (sibling repo, `C:\Users\craig\burnview-telemetry-worker`)
  — always-on Node worker deployed to **Railway**. Polls devices, writes
  telemetry, runs pump schedules/triggers, actually turns pumps on/off. This is
  the thing that has to stay up 24/7; the app doesn't.
- **`hivemq4`** — self-hosted MQTT broker, also on Railway. The TRB141/TRB145
  routers at each farm publish to it; the worker subscribes.

All three share **one Neon Postgres database** (this repo's `prisma/schema.prisma`
is the source of truth for its shape). Because the worker queries the DB every
5–30s via several `setInterval` loops, the DB effectively never auto-suspends —
that's a structural fact worth remembering before diagnosing any Neon compute
usage question.

## Farms & cattle groups

Real farm slugs (`src/lib/constants.ts`): `burnview`, `everfair`, `stockton`.
Milking groups per farm (`CATTLE_GROUPS_BY_FARM_SLUG`): Burnview `A,B,C`,
Everfair `EA`, Stockton `SA,SB` — plus every farm also has a `Hospital` group
(sick/fresh-cow pen) that exists in the DB but isn't in that constant on
purpose, since it's not a "milking group" for wedge/grazing purposes.

## Telemetry / pump automation

- `TelemetryDevice.modbusGateway` (shape `{serial, deviceId, slaveId, reads, coil?}`)
  marks a device as reached via a shared **TRB145 Modbus gateway** (polled by
  the worker on a fixed interval — currently 60s, was 15s; see "Decisions" below).
  Devices without that field are **TRB141 push-based** — each with its own
  router/SIM, pushing readings to MQTT on its own schedule (configured in that
  router's own RutOS web UI under Services → Data to Server, not in any repo).
- `PumpTrigger` rows are what make a reading latency-sensitive. Before changing
  any polling/push interval, check whether anything actually triggers off it —
  slowing a read with no trigger attached costs nothing; slowing one that does
  directly slows pump reaction time.
- **Every new or newly-touched Teltonika TRB145/TRB141 — do this at bring-up,
  without being asked:**
  1. **Disable RMS.** Services → Cloud Solutions → RMS → Connection type →
     **Disabled** → Save & Apply. Confirm via Status → Overview that
     "Remote Management System" shows Disabled.
  2. **Lower MQTT QoS to the minimum (0 or 1)** on whichever feature the unit
     actually uses:
     - A unit pushing its own telemetry (e.g. a TRB141 reading a tank-level
       sensor) → Services → Data to Server → check that collection's QoS.
     - A unit paired with an external Modbus RS485 module (the pump-house
       TRB145 + Waveshare I/O) → Services → MQTT → MQTT Modbus Gateway →
       check its QoS. (Worker-side request QoS is already 1 in
       `burnview-telemetry-worker/worker.mjs` — the *response* side is a
       router setting, not something in that code.)
  3. **Never assume a factory-default QoS value** — always read the live
     setting on the device itself before deciding whether to change it.

  Why: RMS and QoS 2 both generate handshake/keepalive traffic on top of
  whatever the actual automation needs, billed as metered cellular SIM data,
  with no reliability benefit the app's own retry logic doesn't already cover.

## Import scripts (`scripts/*.mjs`)

These are **not** run by the Vercel app or the Railway worker — they run via
**Windows Task Scheduler on Craig's own PC** (the same machine Claude Code runs
on in this project), because they depend on OneDrive-synced folders local to
that PC. If data looks stale, the first thing to check is whether the
underlying source files landed in the right OneDrive folder, not the app.

- **`clover-import.mjs`** — weekly Clover quality-card PDFs (butterfat, protein,
  lactose, bactoscan, SCC, MUN, alizarol + daily litres) dropped by hand into
  `Desktop\Clover Quality Cards`, plus a cheese-factory Excel from the same
  folder. Tank numbers are global, not per-farm: tank 1,2 = Burnview, 3 =
  Everfair, 4 = Stockton, 5 = synthetic "Burnview → Creighton Cheese Factory"
  line (`FARM_TANKS` in `src/lib/milkQuality.ts`). Burnview's displayed
  butterfat/protein/etc. is tanks 1+2+5 combined, **litres-weighted** (not a
  plain average) since the tanks carry very different volumes. Safe to re-run;
  upserts per (tank, date). Run by hand with
  `node --env-file=.env scripts/clover-import.mjs` whenever new cards/exports
  land — there's no automatic trigger for this one, Craig says when he's got
  new tests back.
- **`afi-import.mjs`** — **nightly**, scheduled task, reads CSVs AFI drops into
  two OneDrive folders and writes `CattleCountEntry` / **`MilkProductionEntry`**
  (yes — AFI *does* feed the per-group litres/cow figure, via its "Craig
  Report" export; it is not purely hand-typed) / `GroupWeightEntry` /
  `GroupFeedEntry` / `GroupDimEntry`, plus `MilkSaleEntry` (litres **sold**,
  deduped by AFI's own invoice number) from a separate "Primary Milk Shipment
  Report" export. Two independent AFI parlor systems feed this:
  - Burnview/Everfair → `C:\Users\craig\OneDrive\Report Export`
  - Stockton → `C:\Users\craig\OneDrive\Report Exports` (note the plural —
    easy to misread)
  Self-catches-up via `afi-import-state.json` (per-machine, gitignored) — but
  only if the source CSV still exists; AFI's own export is a rolling window of
  recent days, so a night that's missed for long enough becomes permanently
  unrecoverable, not just delayed.
- **`eskom-import.mjs`** — Eskom electricity-bill PDFs from a local folder,
  upserted by Eskom's own tax invoice number. Whole folder tree rescanned
  every run (cheap, a few hundred small PDFs) rather than state-tracked.
- **`backup-db.mjs`** — nightly logical backup, dumps every table to JSON under
  `OneDrive\Backups\burnview-db`, 30-day retention. Also a Task Scheduler job
  ("DB Backup"), alongside the AFI import tasks.

### Known issue: AFI folder mix-up (ongoing as of Dec 2026)

Since **2026-12-11**, AFI has been misconfigured and drops **both** systems'
"Craig Report" exports into Stockton's OneDrive folder instead of each going to
its own. `afi-import.mjs` already works around this by classifying each file
by its **content** (which group numbers appear in it), not by which folder it
was found in — see `isBurnviewCraigReport` / `BURNVIEW_ONLY_GROUPS`. This means:

- Burnview/Everfair's own `Report Export` folder has **received nothing since
  2026-12-08** — that sync is dead — but Burnview/Everfair data has stayed
  current anyway because it's been arriving via Stockton's folder instead.
  **This is fragile**: if AFI's export destination ever gets "fixed," Burnview
  goes dark again unless the original OneDrive sync is fixed *first*.
- Stockton no longer has an independent folder in practice — if Stockton's own
  nightly export fails to land (separate from the misdirection bug), there's
  no longer a second chance that night. This has already caused real gaps:
  2026-12-11, -21, -23 (only the misdirected Burnview file arrived; Stockton's
  own never did). Earlier gaps 2026-12-02, -05, -07 predate the mix-up and were
  a different, unexplained one-off failure. All six are confirmed
  unrecoverable (no source file exists for those dates any more).
- Worth periodically checking the scheduled task is actually still firing —
  it was found stalled for ~1.5 days around 2026-12-25/26 (files were sitting
  on disk unprocessed); re-running `node --env-file=.env scripts/afi-import.mjs`
  by hand catches it up safely (idempotent/upsert) whenever that happens.

## Milk quality — reading the numbers

- `aggregateFarmQuality` / `rollingAverage` (`src/lib/milkQuality.ts`): Clover
  only samples a couple of times a week, so **any single "latest" reading can
  be a one-off outlier** — don't display or compute off it directly. Both the
  Milk Quality page's trend chart and the Cattle dashboard's Butterfat/Protein
  tiles (and the ECM/cow figure, which depends on them) use a **14-day rolling
  average**, not the raw latest sample. If a number there looks like it
  "jumped," that's new data pulling a multi-day average, not a single spike
  passed straight through.
- AFI feeds `MilkProductionEntry.litresPerCow` (see afi-import.mjs above) —
  AFI does **not** feed `MilkQualityEntry` (that's Clover/cheese-factory only).
  AFI **does** feed `MilkSaleEntry` (litres sold) via its own invoice-numbered
  export, separately from the per-group litres/cow figure.
- `MilkSaleEntry` is deliberately separate from `MilkProductionEntry` — sold
  litres don't have to reconcile with what the groups produced that day.

## Maize

`/farm/maize/history` (every season ever logged, forever) and
`/farm/maize/current` (just the season currently underway) share one
component, `src/components/maize/MaizeSheet.tsx`, parameterized by
`mode: "history" | "current"`. "Current" isn't date-based — it's whichever
season string is the latest one with any logged entry, business-wide, so it
keeps showing last season's results until the *first* field anywhere logs a
planting for the next one, then rolls over automatically.

## Infra / billing notes

- **Neon**: Launch plan (usage-based, no flat fee — `$0.106/CU-hr` compute,
  `$0.35/GB-month` storage). Bills on the **1st of the month**. ~$15/mo at
  current usage; adding more devices won't move this much since it's driven by
  active-hours (already ~24/7 from the worker's constant polling), not data
  volume or device count.
- **Railway**: Hobby plan, $5/mo base **includes** $5 of usage credit, pay-as-you-go
  beyond that (not a fixed/exhaustible pool like a trial). Current cycle is
  **the 21st to the 21st**. Cost is dominated by the worker's memory ×
  always-on uptime. Check Railway's own "Estimated bill" figure on the Usage
  page rather than extrapolating from one day's number — a naive linear
  extrapolation overshot badly last time this was checked.

## Working conventions from past sessions

- For one-off DB investigation, write a disposable `_check-*.mjs` (or similar)
  script to the repo root, run with `node --env-file=.env <script>.mjs`, then
  delete it — don't leave these committed.
- Prisma gotchas hit before: a `Json`-typed field filtered with
  `{ not: null }` throws `PrismaClientValidationError` — fetch unfiltered and
  filter in plain JS instead. `CattleGroup` has no `code` field, only `name`.
- Type-check with `npx tsc --noEmit -p tsconfig.json` after any edit — fast,
  catches most mistakes before running anything.
- When asked to "check usage/billing," read it live from the Neon/Railway
  console rather than estimating — both have been wrong in the past when
  guessed from partial data.
