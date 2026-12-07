"use client";

import { useMemo, useState } from "react";
import { Trash2 } from "lucide-react";
import { Header } from "@/components/Header";
import { Spinner } from "@/components/Spinner";
import { useApi } from "@/lib/useApi";
import type { RuraflexBand, RuraflexSeason, RuraflexDayType, RuraflexPeriod } from "@/lib/types";

const SEASON_OPTIONS: { value: RuraflexSeason; label: string }[] = [
  { value: "HIGH_DEMAND", label: "High-demand (Jun–Aug)" },
  { value: "LOW_DEMAND", label: "Low-demand (Sep–May)" },
];
const DAY_TYPE_OPTIONS: { value: RuraflexDayType; label: string }[] = [
  { value: "WEEKDAY", label: "Weekday" },
  { value: "SATURDAY", label: "Saturday" },
  { value: "SUNDAY", label: "Sunday" },
];
const PERIOD_OPTIONS: { value: RuraflexPeriod; label: string }[] = [
  { value: "PEAK", label: "Peak (Red)" },
  { value: "STANDARD", label: "Standard (Yellow)" },
  { value: "OFF_PEAK", label: "Off-peak (Green)" },
];
const PERIOD_LABEL: Record<RuraflexPeriod, string> = { PEAK: "Red", STANDARD: "Yellow", OFF_PEAK: "Green" };

export default function RuraflexSettingsPage() {
  const { data, loading, refetch } = useApi<{ bands: RuraflexBand[] }>("/api/ruraflex-bands");
  const bands = data?.bands ?? [];

  const [season, setSeason] = useState<RuraflexSeason>("HIGH_DEMAND");
  const [dayType, setDayType] = useState<RuraflexDayType>("WEEKDAY");
  const [period, setPeriod] = useState<RuraflexPeriod>("OFF_PEAK");
  const [startTime, setStartTime] = useState("00:00");
  const [endTime, setEndTime] = useState("06:00");
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const grouped = useMemo(() => {
    const groups: { season: RuraflexSeason; dayType: RuraflexDayType; bands: RuraflexBand[] }[] = [];
    for (const s of SEASON_OPTIONS) {
      for (const d of DAY_TYPE_OPTIONS) {
        groups.push({
          season: s.value,
          dayType: d.value,
          bands: bands.filter((b) => b.season === s.value && b.dayType === d.value).sort((a, b) => a.startTime.localeCompare(b.startTime)),
        });
      }
    }
    return groups;
  }, [bands]);

  const handleAdd = async () => {
    setSaving(true);
    setErrorMsg(null);
    const res = await fetch("/api/ruraflex-bands", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ season, dayType, period, startTime, endTime }),
    });
    setSaving(false);
    if (!res.ok) { setErrorMsg("Couldn't add that band — check it doesn't overlap an existing start time for this season/day type."); return; }
    refetch();
  };

  const handleDelete = async (id: string) => {
    await fetch(`/api/ruraflex-bands/${id}`, { method: "DELETE" });
    refetch();
  };

  if (loading) return <div className="screen"><Header title="Ruraflex timer bands" backHref="/settings" /><Spinner /></div>;

  return (
    <div className="screen">
      <Header title="Ruraflex timer bands" backHref="/settings" />
      <p className="ds-note" style={{ padding: "12px 18px 0" }}>
        These hours drive the Green+Orange / Green only pump timer modes — type them straight from your Eskom
        tariff booklet&apos;s Ruraflex time-of-use chart (Peak=Red, Standard=Yellow, Off-peak=Green). Eskom revises
        these most years, so this is editable rather than hardcoded.
      </p>

      <div className="form" style={{ padding: "12px 18px", gap: 10 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <label className="field" style={{ flex: 1, minWidth: 130 }}>
            <span className="field-label">Season</span>
            <select className="field-input small" value={season} onChange={(e) => setSeason(e.target.value as RuraflexSeason)}>
              {SEASON_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="field" style={{ flex: 1, minWidth: 110 }}>
            <span className="field-label">Day type</span>
            <select className="field-input small" value={dayType} onChange={(e) => setDayType(e.target.value as RuraflexDayType)}>
              {DAY_TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="field" style={{ flex: 1, minWidth: 130 }}>
            <span className="field-label">Period</span>
            <select className="field-input small" value={period} onChange={(e) => setPeriod(e.target.value as RuraflexPeriod)}>
              {PERIOD_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <label className="field" style={{ flex: 1 }}>
            <span className="field-label">Start</span>
            <input className="field-input small" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
          </label>
          <label className="field" style={{ flex: 1 }}>
            <span className="field-label">End</span>
            <input className="field-input small" type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
          </label>
        </div>
        <button className="save-btn small" onClick={handleAdd} disabled={saving}>{saving ? "Adding…" : "Add band"}</button>
        {errorMsg && <p className="error-note">{errorMsg}</p>}
      </div>

      <div className="no-print" style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        {grouped.map((g) => (
          <div key={`${g.season}-${g.dayType}`}>
            <p className="field-label" style={{ padding: "10px 18px 0" }}>
              {SEASON_OPTIONS.find((o) => o.value === g.season)?.label} · {DAY_TYPE_OPTIONS.find((o) => o.value === g.dayType)?.label}
            </p>
            <div className="menu-list">
              {g.bands.length === 0 && <p className="ds-note" style={{ padding: "0 18px" }}>No bands set yet for this day type.</p>}
              {g.bands.map((b) => (
                <div key={b.id} className="settings-row">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span className="mr-sub">{b.startTime}–{b.endTime} · {PERIOD_LABEL[b.period]} ({b.period})</span>
                    <button className="link-btn" onClick={() => handleDelete(b.id)} aria-label="Remove band">
                      <Trash2 size={15} strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
