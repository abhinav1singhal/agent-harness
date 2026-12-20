import { useState } from "react";
import { api, type ProjectView } from "../lib/api";

interface Props {
  projects: ProjectView[] | undefined;
  loadError?: string;
  current?: string;
  onOpen: (id: string | undefined) => void;
  onCreated: () => void;
}

const STATUS_NOTE: Record<ProjectView["status"], string> = { creating: " (setting up…)", failed: " (setup failed)", ready: "" };

/** Switch between projects, create one, and take a project's code or trace out (FR-12). */
export function ProjectBar({ projects, loadError, current, onOpen, onCreated }: Props) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const p = await api.createProject(name);
      setName("");
      setCreating(false);
      onCreated();
      onOpen(p.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the project.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="projectbar">
      <select aria-label="Project" value={current ?? ""} onChange={(e) => onOpen(e.target.value || undefined)} disabled={!projects}>
        <option value="">{projects ? (projects.length ? "Choose a project…" : "No projects yet") : "Loading…"}</option>
        {projects?.map((p) => (
          <option key={p.id} value={p.id}>{p.name}{STATUS_NOTE[p.status]}</option>
        ))}
      </select>
      {creating ? (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <input autoFocus value={name} maxLength={80} placeholder="Project name" aria-label="Project name" onChange={(e) => setName(e.target.value)} />
          <button className="btn primary" disabled={busy || !name.trim()}>{busy ? "Creating…" : "Create"}</button>
          <button type="button" className="btn" onClick={() => { setCreating(false); setError(undefined); }}>Cancel</button>
        </form>
      ) : (
        <button className="btn" onClick={() => setCreating(true)}>New project</button>
      )}
      {error && <span className="err-text">{error}</span>}
      {loadError && <span className="err-text">Could not load projects: {loadError}</span>}
      {current && !creating && (
        <>
          <a className="btn" href={api.exportUrl(current)} download>Export code</a>
          <a className="btn" href={api.traceUrl(current)} download>Download trace</a>
        </>
      )}
    </div>
  );
}
