import { useState } from "react";
import { settingsApi, type PublicSettings, type SettingsPatch } from "../lib/api";
import { formatUsd } from "../lib/format";

/** API key, model and limits (FR-18). The key is sent to the server once and never shown again. */
export function SettingsDialog({ settings, onSaved, onClose }: { settings: PublicSettings; onSaved: (s: PublicSettings) => void; onClose: () => void }) {
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(settings.model);
  const [ceiling, setCeiling] = useState(String(settings.monthlyCeilingUsd));
  const [runCost, setRunCost] = useState(String(settings.perRun.maxCostUsd));
  const [turns, setTurns] = useState(String(settings.perRun.maxTurns));
  const [minutes, setMinutes] = useState(String(Math.round(settings.perRun.maxWallMs / 60_000)));
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const patch: SettingsPatch = {
      model,
      monthlyCeilingUsd: Number(ceiling),
      perRun: { maxCostUsd: Number(runCost), maxTurns: Number(turns), maxWallMs: Math.round(Number(minutes) * 60_000) },
    };
    if (apiKey.trim()) patch.apiKey = apiKey.trim();
    setSaving(true);
    setError(undefined);
    try {
      onSaved(await settingsApi.update(patch));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  };

  const clearKey = async () => {
    try {
      onSaved(await settingsApi.update({ clearApiKey: true }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not remove the key.");
    }
  };

  const s = settings.spend;
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Settings" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <form className="dialog" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <h2>Settings</h2>

        <label>
          Anthropic API key
          <input type="password" autoComplete="off" value={apiKey} placeholder={settings.apiKeySet ? `Saved (${settings.apiKeyHint}). Paste a new key to replace it.` : "sk-ant-…"} onChange={(e) => setApiKey(e.target.value)} />
        </label>
        <div className="muted small">
          Stored on this computer by the server and never sent back to the browser or into a project.
          {settings.apiKeySource === "environment" && " Currently using ANTHROPIC_API_KEY from the environment."}
          {settings.apiKeySet && settings.apiKeySource === "settings" && <> <button type="button" className="link" onClick={() => void clearKey()}>Remove saved key</button></>}
        </div>

        <label>
          Model
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            {[...new Set([...settings.models, settings.model])].map((m) => <option key={m}>{m}</option>)}
          </select>
        </label>
        <div className="muted small">Haiku is the cheapest and is the default. Use a larger model only for hard tasks.</div>

        <fieldset>
          <legend>Spending</legend>
          <div className={`spendline${s.blocked ? " bad" : s.warn ? " warn" : ""}`}>
            This month: {formatUsd(s.spentUsd)} of {formatUsd(s.ceilingUsd)}
            {s.blocked && " · new runs are blocked until you raise the ceiling"}
            {s.warn && " · nearly at the ceiling"}
          </div>
          <label>Monthly ceiling (USD)<input inputMode="decimal" value={ceiling} onChange={(e) => setCeiling(e.target.value)} /></label>
          <label>Most one run may cost (USD)<input inputMode="decimal" value={runCost} onChange={(e) => setRunCost(e.target.value)} /></label>
          <label>Most steps in one run<input inputMode="numeric" value={turns} onChange={(e) => setTurns(e.target.value)} /></label>
          <label>Longest a run may take (minutes)<input inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} /></label>
        </fieldset>

        {error && <div className="banner bad">{error}</div>}
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </div>
  );
}
