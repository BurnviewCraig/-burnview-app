"use client";

import Link from "next/link";
import { Users, Sprout, FlaskConical, Leaf, Fuel, Droplets, Gauge, Radio, Zap, ChevronRight } from "lucide-react";
import { Header } from "@/components/Header";
import { useAccess } from "@/lib/useAccess";

export default function SettingsPage() {
  const { isAdmin } = useAccess();
  return (
    <div className="screen">
      <Header title="Settings" backHref="/" />
      <div className="menu-list">
        {isAdmin && (
          <Link className="menu-row" href="/settings/users">
            <Users size={18} strokeWidth={1.75} />
            <div className="menu-row-text">
              <span className="mr-title">Users</span>
              <span className="mr-sub">Add accounts, set passwords &amp; permissions</span>
            </div>
            <ChevronRight size={16} />
          </Link>
        )}
        <Link className="menu-row" href="/settings/fertilizer">
          <Sprout size={18} strokeWidth={1.75} />
          <div className="menu-row-text">
            <span className="mr-title">Fertilizer nutrients</span>
            <span className="mr-sub">N/P/K/S % per product — replace placeholders with real values</span>
          </div>
          <ChevronRight size={16} />
        </Link>
        <Link className="menu-row" href="/settings/chemicals">
          <FlaskConical size={18} strokeWidth={1.75} />
          <div className="menu-row-text">
            <span className="mr-title">Chemicals</span>
            <span className="mr-sub">Manage the spray chemical list used when logging spraying</span>
          </div>
          <ChevronRight size={16} />
        </Link>
        <Link className="menu-row" href="/settings/seed-varieties">
          <Leaf size={18} strokeWidth={1.75} />
          <div className="menu-row-text">
            <span className="mr-title">Seed varieties</span>
            <span className="mr-sub">Named cultivars for any crop, used in the Planting form</span>
          </div>
          <ChevronRight size={16} />
        </Link>
        <Link className="menu-row" href="/settings/diesel-activities">
          <Fuel size={18} strokeWidth={1.75} />
          <div className="menu-row-text">
            <span className="mr-title">Diesel activities</span>
            <span className="mr-sub">Activity options used when logging diesel use</span>
          </div>
          <ChevronRight size={16} />
        </Link>
        <Link className="menu-row" href="/settings/pivots">
          <Droplets size={18} strokeWidth={1.75} />
          <div className="menu-row-text">
            <span className="mr-title">Pivots</span>
            <span className="mr-sub">mm &amp; hours per full pass at 100% speed, per pivot</span>
          </div>
          <ChevronRight size={16} />
        </Link>
        <Link className="menu-row" href="/settings/water-meters">
          <Gauge size={18} strokeWidth={1.75} />
          <div className="menu-row-text">
            <span className="mr-title">Water meters</span>
            <span className="mr-sub">Name &amp; billing group for each water meter</span>
          </div>
          <ChevronRight size={16} />
        </Link>
        <Link className="menu-row" href="/settings/telemetry">
          <Radio size={18} strokeWidth={1.75} />
          <div className="menu-row-text">
            <span className="mr-title">Telemetry devices</span>
            <span className="mr-sub">Register TRB141 units and their pumps for remote monitoring/control</span>
          </div>
          <ChevronRight size={16} />
        </Link>
        <Link className="menu-row" href="/settings/ruraflex">
          <Zap size={18} strokeWidth={1.75} />
          <div className="menu-row-text">
            <span className="mr-title">Ruraflex timer bands</span>
            <span className="mr-sub">Peak/standard/off-peak hours that drive the pump Ruraflex timer modes</span>
          </div>
          <ChevronRight size={16} />
        </Link>
      </div>
    </div>
  );
}
