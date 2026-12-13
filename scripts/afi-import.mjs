// Nightly AFI import — reads the CSVs AFI drops into shared OneDrive folders
// and writes per-group averages / milk-sold rows into the app's DB.
//
// Run with:  node --env-file=.env scripts/afi-import.mjs [source]
// (the --env-file flag loads DATABASE_URL the same way Next.js does, since
// this runs standalone outside the Next.js server)
//
// [source] is optional — "burnview" or "stockton" runs just that source's
// import; omit it to run all sources (used for manual catch-up runs).
//
// Two separate AFI parlor systems feed this, each on its own schedule since
// their exports land at different times of night: Burnview/Everfair share
// one (synced into this PC's personal OneDrive as "Report Export", run at
// 9pm — moved here from the old "OneDrive - Burnview" business account sync
// on 2026-09-22 since that sync had stopped working), Stockton runs its own
// separate system (synced into this PC's personal OneDrive as "Report
// Exports", run at 11pm since its export lands later, around 10pm). Each
// gets its own group/tank mapping below since group and tank numbers are
// local to each system, not global.
//
// Safe to re-run: group readings are upserted per (group, date), and
// milk-sold rows are deduped by AFI's own invoice number (sourceRef), so a
// shipment entered into AFI late and re-exported the next night won't be
// double-counted.
//
// Self-catches-up: a small state file (afi-import-state.json, not committed
// — it's per-machine runtime bookkeeping, not app data) remembers the newest
// file timestamp already processed per source/report-type, so a night (or
// several) where this PC was off, or the OneDrive sync feeding one of these
// folders stalled, gets every file in between processed next time this runs
// rather than just the latest one — without re-walking the whole history
// every night once caught up.

import { readdirSync, readFileSync, writeFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { PrismaClient } from "@prisma/client";

const STATE_PATH = join(dirname(fileURLToPath(import.meta.url)), "afi-import-state.json");

function loadState() {
  if (!existsSync(STATE_PATH)) return {};
  try { return JSON.parse(readFileSync(STATE_PATH, "utf-8")); } catch { return {}; }
}

function saveState(state) {
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

const SOURCES = [
  {
    key: "burnview",
    name: "Burnview/Everfair",
    exportDir: process.env.AFI_EXPORT_DIR || "C:\\Users\\craig\\OneDrive\\Report Export",
    // AFI group number -> which farm + which CattleGroup.name it is. 70/71
    // are the Burnview/Everfair hospital pens — tracked as their own group
    // per farm so sick/fresh cows' milk counts toward the farm average
    // instead of being silently dropped.
    groupMap: {
      1: { farmSlug: "burnview", groupName: "A" },
      2: { farmSlug: "burnview", groupName: "B" },
      3: { farmSlug: "burnview", groupName: "C" },
      4: { farmSlug: "everfair", groupName: "EA" },
      70: { farmSlug: "burnview", groupName: "Hospital" },
      71: { farmSlug: "everfair", groupName: "Hospital" },
    },
    tankFarm: { 1: "burnview", 2: "everfair" },
    // No prefix — matches the sourceRef format already used for every
    // Burnview/Everfair shipment imported so far, so re-running doesn't
    // create duplicates of existing rows.
    sourceTag: null,
  },
  {
    key: "stockton",
    name: "Stockton",
    exportDir: process.env.AFI_STOCKTON_EXPORT_DIR || "C:\\Users\\craig\\OneDrive\\Report Exports",
    // Group 70 is Stockton's hospital pen, tracked the same as Burnview's.
    groupMap: {
      1: { farmSlug: "stockton", groupName: "SA" },
      2: { farmSlug: "stockton", groupName: "SB" },
      70: { farmSlug: "stockton", groupName: "Hospital" },
    },
    tankFarm: { 1: "stockton" },
    // Prefixed so an invoice number from this separate AFI system can never
    // collide with one from the Burnview/Everfair system.
    sourceTag: "stockton",
  },
];

const prisma = new PrismaClient();

function allFiles(exportDir, prefix) {
  const files = readdirSync(exportDir).filter((f) => f.startsWith(prefix) && f.endsWith(".csv"));
  // "Prefix - DD-MM-YYYY HH-MM.csv" — sort by that timestamp, not just mtime,
  // so this is correct even if OneDrive re-touches file times on sync.
  return files
    .map((f) => {
      const m = f.match(/(\d{2})-(\d{2})-(\d{4}) (\d{2})-(\d{2})\.csv$/);
      if (!m) return null;
      const [, dd, mm, yyyy, hh, min] = m;
      return { file: f, ts: new Date(`${yyyy}-${mm}-${dd}T${hh}:${min}:00`) };
    })
    .filter(Boolean)
    .sort((a, b) => a.ts.getTime() - b.ts.getTime());
}

function ddmmyyyyToIso(d) {
  const [dd, mm, yyyy] = d.split(/[-/]/);
  return `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
}

// Groups 3 (Burnview C), 4 (Everfair EA) and 71 (Everfair Hospital) only ever
// exist in the Burnview/Everfair groupMap — Stockton's own exports never
// contain them. Since 2026-12-11, AFI has been misconfigured and drops
// Burnview/Everfair's Craig Report into Stockton's export folder instead of
// its own (and may keep doing this until AFI's export settings are fixed), so
// a file's *folder* can no longer be trusted — only its content tells you
// which farm system it's really from.
const BURNVIEW_ONLY_GROUPS = new Set([3, 4, 71]);

function isBurnviewCraigReport(dir, filename) {
  const text = readFileSync(join(dir, filename), "utf-8");
  const lines = text.split(/\r?\n/).slice(3).filter((l) => l.trim());
  return lines.some((line) => BURNVIEW_ONLY_GROUPS.has(Number(line.split(",")[2])));
}

async function importCraigReport(source, found, dir = source.exportDir) {
  const { groupMap } = source;
  const date = `${found.ts.getFullYear()}-${String(found.ts.getMonth() + 1).padStart(2, "0")}-${String(found.ts.getDate()).padStart(2, "0")}`;
  console.log(`\nCraig Report: ${found.file} (in ${dir}) -> date ${date}`);

  const text = readFileSync(join(dir, found.file), "utf-8");
  const lines = text.split(/\r?\n/).slice(3).filter((l) => l.trim());

  const byGroup = {}; // grp -> { count, yieldSum, yieldN, weightSum, weightN, feedSum, feedN, dimSum, dimN }
  for (const line of lines) {
    const cols = line.split(",");
    const grp = Number(cols[2]);
    if (!groupMap[grp]) continue; // skip hospital pens and anything unexpected
    const alloc = cols[3] === "--" || cols[3] === "" ? null : Number(cols[3]);
    const yield_ = cols[4] === "--" || cols[4] === "" ? null : Number(cols[4]);
    const weight = cols[5] === "--" || cols[5] === "" ? null : Number(cols[5]);
    // "After calving" — AFI's days-since-calving column, i.e. days in milk.
    // Not every export includes it, in which case cols[6] is just undefined
    // and dim stays null throughout.
    const dim = cols[6] === "--" || cols[6] === "" || cols[6] == null ? null : Number(cols[6]);

    const g = (byGroup[grp] ??= { count: 0, yieldSum: 0, yieldN: 0, weightSum: 0, weightN: 0, feedSum: 0, feedN: 0, dimSum: 0, dimN: 0 });
    g.count++;
    if (yield_ != null && !Number.isNaN(yield_)) { g.yieldSum += yield_; g.yieldN++; }
    if (weight != null && !Number.isNaN(weight)) { g.weightSum += weight; g.weightN++; }
    if (alloc != null && !Number.isNaN(alloc)) { g.feedSum += alloc; g.feedN++; }
    if (dim != null && !Number.isNaN(dim)) { g.dimSum += dim; g.dimN++; }
  }

  for (const [grpStr, stats] of Object.entries(byGroup)) {
    const grp = Number(grpStr);
    const { farmSlug, groupName } = groupMap[grp];
    const group = await prisma.cattleGroup.findFirst({ where: { name: groupName, farm: { slug: farmSlug } } });
    if (!group) { console.warn(`  ! No CattleGroup found for ${farmSlug} ${groupName} — skipping group ${grp}`); continue; }

    const avgYield = stats.yieldN ? Math.round((stats.yieldSum / stats.yieldN) * 10) / 10 : null;
    const avgWeight = stats.weightN ? Math.round((stats.weightSum / stats.weightN) * 10) / 10 : null;
    const avgFeed = stats.feedN ? Math.round((stats.feedSum / stats.feedN) * 10) / 10 : null;
    const avgDim = stats.dimN ? Math.round((stats.dimSum / stats.dimN) * 10) / 10 : null;

    console.log(`  ${farmSlug} ${groupName}: ${stats.count} cows, yield ${avgYield ?? "—"} L/cow, weight ${avgWeight ?? "—"} kg, dairy meal ${avgFeed ?? "—"} kg, DIM ${avgDim ?? "—"} days`);

    await prisma.cattleCountEntry.upsert({
      where: { groupId_date: { groupId: group.id, date: new Date(date) } },
      update: { count: stats.count },
      create: { groupId: group.id, date: new Date(date), count: stats.count },
    });
    if (avgYield != null) {
      await prisma.milkProductionEntry.upsert({
        where: { groupId_date: { groupId: group.id, date: new Date(date) } },
        update: { litresPerCow: avgYield },
        create: { groupId: group.id, date: new Date(date), litresPerCow: avgYield },
      });
    }
    if (avgWeight != null) {
      await prisma.groupWeightEntry.upsert({
        where: { groupId_date: { groupId: group.id, date: new Date(date) } },
        update: { avgWeightKg: avgWeight },
        create: { groupId: group.id, date: new Date(date), avgWeightKg: avgWeight },
      });
    }
    if (avgFeed != null) {
      await prisma.groupFeedEntry.upsert({
        where: { groupId_date: { groupId: group.id, date: new Date(date) } },
        update: { dairyMealKg: avgFeed },
        create: { groupId: group.id, date: new Date(date), dairyMealKg: avgFeed },
      });
    }
    if (avgDim != null) {
      await prisma.groupDimEntry.upsert({
        where: { groupId_date: { groupId: group.id, date: new Date(date) } },
        update: { avgDaysInMilk: avgDim },
        create: { groupId: group.id, date: new Date(date), avgDaysInMilk: avgDim },
      });
    }
  }
}

async function importMilkShipments(source, found) {
  const { exportDir, tankFarm, sourceTag } = source;
  console.log(`\nPrimary Milk Shipment Report: ${found.file}`);

  const text = readFileSync(join(exportDir, found.file), "utf-8");
  const lines = text.split(/\r?\n/).slice(2).filter((l) => l.trim());

  const farms = {};
  for (const slug of Object.values(tankFarm)) {
    farms[slug] = await prisma.farm.findUnique({ where: { slug } });
  }

  let imported = 0;
  let adopted = 0;
  let skipped = 0;
  for (const line of lines) {
    const cols = line.split(",");
    const invoice = cols[1];
    if (!invoice || invoice === "--" || cols[0] === "Sum") continue;
    const date = ddmmyyyyToIso(cols[2]);
    const tank = Number(cols[4]);
    const quantity = Number(cols[5]);
    const creamery = cols[6];
    const farmSlug = tankFarm[tank];
    if (!farmSlug || !farms[farmSlug]) { console.warn(`  ! Unknown tank ${tank} on invoice ${invoice} — skipping`); skipped++; continue; }
    if (!quantity || Number.isNaN(quantity)) { skipped++; continue; }

    const sourceRef = sourceTag ? `${sourceTag}-${invoice}` : invoice;
    const farmId = farms[farmSlug].id;
    const entryDate = new Date(date);

    const existing = await prisma.milkSaleEntry.findUnique({ where: { sourceRef } });
    if (existing) {
      await prisma.milkSaleEntry.update({
        where: { sourceRef },
        data: { farmId, date: entryDate, litres: quantity, takenBy: creamery || null },
      });
    } else {
      // The report always covers a rolling window of recent days, so a
      // shipment can get logged manually (no sourceRef) before AFI's own
      // export of it ever syncs through. Adopt that row instead of
      // inserting a second one for the same real-world load.
      const orphan = await prisma.milkSaleEntry.findFirst({
        where: { farmId, date: entryDate, litres: quantity, sourceRef: null },
      });
      if (orphan) {
        await prisma.milkSaleEntry.update({ where: { id: orphan.id }, data: { sourceRef, takenBy: creamery || null } });
        adopted++;
      } else {
        await prisma.milkSaleEntry.create({ data: { farmId, date: entryDate, litres: quantity, takenBy: creamery || null, sourceRef } });
      }
    }
    imported++;
  }
  console.log(`  Upserted ${imported} shipment(s) (${adopted} adopted from manual entries), skipped ${skipped}.`);
}

async function main() {
  const filterKey = process.argv[2];
  const sources = filterKey ? SOURCES.filter((s) => s.key === filterKey) : SOURCES;
  if (filterKey && !sources.length) {
    throw new Error(`Unknown source "${filterKey}" — expected one of: ${SOURCES.map((s) => s.key).join(", ")}`);
  }
  const state = loadState();

  // Collect Craig Report candidates from BOTH export folders up front, so a
  // misdirected file is found and classified by content no matter which
  // folder it landed in (see isBurnviewCraigReport above).
  const allCraigCandidates = SOURCES.flatMap((s) =>
    allFiles(s.exportDir, "Craig Report").map((f) => ({ ...f, dir: s.exportDir }))
  );

  for (const source of sources) {
    console.log(`\n=== ${source.name} — folder: ${source.exportDir} ===`);
    const s = (state[source.key] ??= {});

    const craigFiles = allCraigCandidates
      .filter((f) => !s.craigReport || f.ts.getTime() > s.craigReport)
      .filter((f) => (isBurnviewCraigReport(f.dir, f.file) ? "burnview" : "stockton") === source.key)
      .sort((a, b) => a.ts.getTime() - b.ts.getTime());
    if (!craigFiles.length) console.log("No new Craig Report files.");
    for (const found of craigFiles) {
      await importCraigReport(source, found, found.dir);
      s.craigReport = found.ts.getTime();
      saveState(state);
    }

    const shipmentFiles = allFiles(source.exportDir, "Primary Milk Shipment Report")
      .filter((f) => !s.shipment || f.ts.getTime() > s.shipment);
    if (!shipmentFiles.length) console.log("No new Primary Milk Shipment Report files.");
    for (const found of shipmentFiles) {
      await importMilkShipments(source, found);
      s.shipment = found.ts.getTime();
      saveState(state);
    }
  }
  console.log("\nDone.");
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
