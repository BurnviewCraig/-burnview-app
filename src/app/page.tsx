"use client";

import Link from "next/link";
import { useSession, signOut } from "next-auth/react";
import { Milk, Settings, LogOut, ClipboardList, Hash, BellRing } from "lucide-react";
import { useMemo } from "react";
import { useApi } from "@/lib/useApi";
import { todayStr } from "@/lib/utils";
import { addDays, eventsFromCalendarData, type RawActivity, type RawWalk, type RawGrazing, type RawMilkSale } from "@/lib/calendarFormat";
import { dueLabel } from "@/lib/diaryFormat";
import { CalendarColorIcon, FarmColorIcon, CattleColorIcon, GrassColorIcon, StocksColorIcon, DieselColorIcon, IrrigationColorIcon } from "@/components/HomeIcons";
import { TankGauge } from "@/components/TankGauge";
import type { DiaryEntry, TelemetryDevice } from "@/lib/types";

const WIDGET_DAYS = 4; // today + previous 3 — fits comfortably in the card's width

export default function HomePage() {
  const { data: session } = useSession();
  const today = todayStr();
  const start = addDays(today, -(WIDGET_DAYS - 1));
  const { data: diaryData } = useApi<{ diaryEntries: DiaryEntry[] }>("/api/diary-entries");
  // Already sorted by dueDate asc from the API — the first (undone) entry is
  // simply whatever's next, overdue or not.
  const nextEntry = (diaryData?.diaryEntries ?? [])[0] ?? null;
  const { data: calendarData } = useApi<{ activities: RawActivity[]; walks: RawWalk[]; grazing: RawGrazing[]; milkSales: RawMilkSale[] }>(
    `/api/calendar?start=${start}&end=${today}`
  );
  const eventsByDate = useMemo(() => {
    const map = new Map<string, ReturnType<typeof eventsFromCalendarData>>();
    eventsFromCalendarData(calendarData ?? null).forEach((e) => {
      const d = e.raw.date.slice(0, 10);
      map.set(d, [...(map.get(d) ?? []), e]);
    });
    return map;
  }, [calendarData]);
  const widgetDays = useMemo(() => {
    const list: string[] = [];
    for (let i = 0; i < WIDGET_DAYS; i++) list.push(addDays(start, i));
    return list;
  }, [start]);

  // Stock tank levels — the ones that matter most day to day — shown right
  // on the home screen, not just inside Irrigation, so they're visible
  // whatever else you opened the app to do. Excludes anything tagged to a
  // pivot (e.g. a tower/center-box pressure sensor) even though it shares
  // the same TANK_SENSOR kind (level/pressure only, no control output) —
  // those belong to a pivot card inside Irrigation, not the home preview.
  const { data: telemetryData } = useApi<{ devices: TelemetryDevice[] }>("/api/telemetry-devices");
  const stockTanks = (telemetryData?.devices ?? []).filter((d) => d.active && d.kind === "TANK_SENSOR" && !d.pivotId);

  return (
    <div className="screen home">
      <div className="brand">
        <div className="brand-left">
          <Milk size={22} strokeWidth={1.75} />
          <span>Burnview Farming</span>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <Link href="/settings" style={{ color: "inherit", display: "flex" }} title="Settings">
            <Settings size={18} strokeWidth={1.75} />
          </Link>
          <button
            onClick={() => signOut({ callbackUrl: "/login" })}
            style={{ background: "none", border: "none", color: "inherit", display: "flex", cursor: "pointer", padding: 0 }}
            title={`Sign out${session?.user?.name ? ` (${session.user.name})` : ""}`}
          >
            <LogOut size={18} strokeWidth={1.75} />
          </button>
        </div>
      </div>
      <div className="home-cards">
        <Link className="home-card" href="/diary">
          <BellRing size={30} strokeWidth={1.5} />
          <span className="hc-title">Diary</span>
          {nextEntry ? (
            <span className="hc-sub">
              {nextEntry.title}
              <span className={`diary-due diary-due-${dueLabel(nextEntry.dueDate, today).tone}`} style={{ display: "block" }}>
                {dueLabel(nextEntry.dueDate, today).text}
              </span>
            </span>
          ) : (
            <span className="hc-sub">Nothing due — add a reminder</span>
          )}
        </Link>

        <Link className="home-card calendar-widget" href="/calendar">
          <div className="calendar-widget-head">
            <CalendarColorIcon size={20} />
            <span className="hc-title">Calendar</span>
          </div>
          <div className="calendar-widget-days">
            {widgetDays.map((day) => {
              const events = eventsByDate.get(day) ?? [];
              const dt = new Date(day + "T00:00:00");
              const isToday = day === today;
              return (
                <div key={day} className={`calendar-widget-day${isToday ? " today" : ""}`}>
                  <span className="calendar-widget-day-label">
                    {isToday ? "Today" : dt.toLocaleDateString(undefined, { weekday: "short" })}
                  </span>
                  {events.length === 0 && <span className="calendar-widget-empty">—</span>}
                  {events.slice(0, 2).map((e) => (
                    <span key={e.id} className="calendar-widget-event">{e.label}</span>
                  ))}
                  {events.length > 2 && <span className="hc-sub">+{events.length - 2} more</span>}
                </div>
              );
            })}
          </div>
        </Link>

        <Link className="home-card" href="/farm">
          <FarmColorIcon size={30} />
          <span className="hc-title">Farm</span>
          <span className="hc-sub">Map &amp; field activities</span>
        </Link>
        <Link className="home-card irrigation-widget" href="/farm/irrigation">
          <div className="irrigation-widget-head">
            <IrrigationColorIcon size={20} />
            <span className="hc-title">Irrigation</span>
          </div>
          {stockTanks.length > 0 ? (
            <div className="irrigation-widget-tanks">
              {stockTanks.map((d) => {
                const level = d.latest?.level_pct;
                return (
                  <div key={d.id} className="irrigation-widget-tank">
                    {level ? <TankGauge pct={level.value} size="small" /> : <span className="tm-no-data">No data</span>}
                    <span className="irrigation-widget-tank-name">{d.name.replace(" Stock Tank", "")}</span>
                  </div>
                );
              })}
            </div>
          ) : (
            <span className="hc-sub">Pivot schedule &amp; mm/week</span>
          )}
        </Link>
        <Link className="home-card" href="/cattle">
          <CattleColorIcon size={30} />
          <span className="hc-title">Cattle</span>
          <span className="hc-sub">Herds &amp; movements</span>
        </Link>
        <Link className="home-card" href="/food">
          <GrassColorIcon size={30} />
          <span className="hc-title">Grass</span>
          <span className="hc-sub">Grazing &amp; the wedge</span>
        </Link>
        <Link className="home-card" href="/stocks">
          <StocksColorIcon size={30} />
          <span className="hc-title">Stocks</span>
          <span className="hc-sub">Fertilizer, diesel &amp; inputs</span>
        </Link>
        <Link className="home-card" href="/timebook">
          <ClipboardList size={30} strokeWidth={1.5} />
          <span className="hc-title">Time book</span>
          <span className="hc-sub">Weekly attendance per farm</span>
        </Link>
        <Link className="home-card" href="/order-numbers">
          <Hash size={30} strokeWidth={1.5} />
          <span className="hc-title">Order numbers</span>
          <span className="hc-sub">CS numbers for purchases</span>
        </Link>
        <Link className="home-card" href="/diesel">
          <DieselColorIcon size={30} />
          <span className="hc-title">Diesel</span>
          <span className="hc-sub">Logbook for SARS rebates</span>
        </Link>
      </div>
    </div>
  );
}
