"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Header } from "@/components/Header";
import { Spinner } from "@/components/Spinner";
import { useApi } from "@/lib/useApi";
import { CHEMICAL_UNITS } from "@/lib/constants";
import type { ChemicalType } from "@/lib/types";

export default function ChemicalsSettingsPage() {
  const { data, loading, refetch } = useApi<{ types: ChemicalType[] }>("/api/chemical-types");
  const types = data?.types ?? [];

  const [name, setName] = useState("");
  const [unit, setUnit] = useState(CHEMICAL_UNITS[0]);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [editing, setEditing] = useState<Record<string, { unit: string; cost: string }>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const startEdit = (t: ChemicalType) => setEditing((prev) => ({ ...prev, [t.id]: { unit: t.unit, cost: String(t.costPerUnit) } }));
  const cancelEdit = (id: string) => setEditing((prev) => { const next = { ...prev }; delete next[id]; return next; });
  const handleSaveEdit = async (t: ChemicalType) => {
    const vals = editing[t.id];
    if (!vals) return;
    setSavingId(t.id);
    await fetch(`/api/chemical-types/${t.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ unit: vals.unit, costPerUnit: Number(vals.cost) }),
    });
    setSavingId(null);
    cancelEdit(t.id);
    refetch();
  };

  const handleAdd = async () => {
    if (!name.trim()) return;
    setSaving(true);
    setErrorMsg(null);
    const res = await fetch("/api/chemical-types", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim(), unit }),
    });
    setSaving(false);
    if (!res.ok) {
      setErrorMsg("Couldn't add that chemical — it may already be in the list.");
      return;
    }
    setName("");
    refetch();
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    await fetch(`/api/chemical-types/${id}`, { method: "DELETE" });
    setDeletingId(null);
    refetch();
  };

  if (loading) return <div className="screen"><Header title="Chemicals" backHref="/settings" /><Spinner /></div>;

  return (
    <div className="screen">
      <Header title="Chemicals" backHref="/settings" />
      <p className="ds-note" style={{ padding: "12px 18px 0" }}>
        The spray chemical list used on the Spraying form. Add every product you use — each one gets its
        own rate per hectare when logging a spray.
      </p>

      <div className="form" style={{ padding: "12px 18px" }}>
        <label className="field">
          <span className="field-label">Add a chemical</span>
          <input
            className="field-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Roundup"
          />
        </label>
        <label className="field">
          <span className="field-label">Rate unit</span>
          <select className="field-input" value={unit} onChange={(e) => setUnit(e.target.value)}>
            {CHEMICAL_UNITS.map((u) => (
              <option key={u} value={u}>{u}</option>
            ))}
          </select>
        </label>
        <button className="save-btn small" onClick={handleAdd} disabled={!name.trim() || saving}>
          {saving ? "Adding…" : "Add chemical"}
        </button>
        {errorMsg && <p className="error-note">{errorMsg}</p>}
      </div>

      <div className="menu-list">
        {types.length === 0 && (
          <p className="ds-note" style={{ padding: "0 18px" }}>No chemicals yet — add your first one above.</p>
        )}
        {types.map((t) => {
          const edit = editing[t.id];
          return (
            <div key={t.id} className="settings-row">
              <div className="settings-row-head">
                <span className="settings-row-title">{t.name}</span>
              </div>
              {edit ? (
                <>
                  <div className="nutrient-edit-grid">
                    <label>Rate unit
                      <select className="field-input small" value={edit.unit} onChange={(e) => setEditing((p) => ({ ...p, [t.id]: { ...p[t.id], unit: e.target.value } }))}>
                        {CHEMICAL_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                      </select>
                    </label>
                    <label>Cost (R/{edit.unit.split("/")[0]})
                      <input className="field-input small" type="number" value={edit.cost} onChange={(e) => setEditing((p) => ({ ...p, [t.id]: { ...p[t.id], cost: e.target.value } }))} />
                    </label>
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                    <button className="save-btn small" onClick={() => handleSaveEdit(t)} disabled={savingId === t.id}>
                      {savingId === t.id ? "Saving…" : "Save"}
                    </button>
                    <button className="link-btn" onClick={() => cancelEdit(t.id)}>Cancel</button>
                  </div>
                </>
              ) : (
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span className="mr-sub">{t.unit}{t.costPerUnit > 0 ? ` · R${t.costPerUnit}/${t.unit.split("/")[0]}` : ""}</span>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <button className="link-btn" onClick={() => startEdit(t)}>Edit</button>
                    <button
                      className="link-btn"
                      onClick={() => handleDelete(t.id)}
                      disabled={deletingId === t.id}
                      aria-label={`Remove ${t.name}`}
                    >
                      <Trash2 size={16} strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
