import { useEffect, useState } from "react";
import { SettingsDialog } from "./components/SettingsDialog";
import { formatUsd } from "./lib/format";
import { useSettings } from "./lib/useSettings";
import { Chat } from "./components/Chat";
import { ProjectBar } from "./components/ProjectBar";
import { Workspace } from "./components/Workspace";
import { useProject } from "./lib/useProject";
import { useProjects } from "./lib/useProjects";

/** The open project lives in the address (#/p/<id>), so a reload comes back to the same place. */
function useRoute(): [string | undefined, (id: string | undefined) => void] {
  const read = () => /^#\/p\/([\w-]+)/.exec(location.hash)?.[1];
  const [id, setId] = useState(read);
  useEffect(() => {
    const on = () => setId(read());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return [id, (next) => (location.hash = next ? `#/p/${next}` : "#/")];
}

export function App() {
  const [projectId, setProjectId] = useRoute();
  const live = useProject(projectId);
  const { projects, error, refresh } = useProjects();
  const [showSettings, setShowSettings] = useState(false);
  const { settings, set: setSettings } = useSettings(live.state.running);
  const spend = settings?.spend;
  const current = projects?.find((p) => p.id === projectId);
  const disabledReason =
    current?.status === "creating" ? "Setting up the project (install and checks). You can chat as soon as it is ready."
    : current?.status === "failed" ? "Setup of this project failed. Details are in the Terminal tab. Create a new project to try again."
    : undefined;
  const keyMissing = settings && !settings.apiKeySet;

  return (
    <div className="app">
      <header className="topbar">
        <h1>Harness</h1>
        <ProjectBar projects={projects} loadError={error} current={projectId} onOpen={setProjectId} onCreated={() => void refresh()} />
        <span className="spacer" />
        {spend && (
          <span className={`pill${spend.blocked ? " offline" : spend.warn ? " warnpill" : ""}`} title="Model spend this month against your ceiling">
            {formatUsd(spend.spentUsd)} of {formatUsd(spend.ceilingUsd)} this month
          </span>
        )}
        <button className="btn" onClick={() => setShowSettings(true)}>Settings</button>
        {projectId && <span className={`pill ${live.status}`}>{live.status === "live" ? "Connected" : live.status === "offline" ? "Reconnecting…" : "Connecting…"}</span>}
      </header>
      {projectId && live.status === "offline" && <div className="banner bad">Lost the connection to the server. Reconnecting… nothing is lost; the page catches up when it is back.</div>}
      {keyMissing && (
        <div className="banner warn">
          Add your Anthropic API key to start building. <button className="link" onClick={() => setShowSettings(true)}>Open Settings</button>
        </div>
      )}
      {spend?.blocked && (
        <div className="banner bad">
          You have used the monthly ceiling ({formatUsd(spend.spentUsd)} of {formatUsd(spend.ceilingUsd)}). New runs are blocked. <button className="link" onClick={() => setShowSettings(true)}>Raise it in Settings</button>
        </div>
      )}
      {spend?.warn && <div className="banner warn">You have used {Math.round(spend.fraction * 100)}% of the monthly ceiling.</div>}
      {live.rejected && <div className="banner bad">{live.rejected}</div>}
      <main className="panes">
        <section className="pane" aria-label="Chat">
          {projectId ? <Chat live={live} disabledReason={disabledReason} /> : <div className="empty">Open or create a project to start.</div>}
        </section>
        <section className="pane" aria-label="Workspace">
          {projectId ? <Workspace live={live} projectId={projectId} /> : <div className="empty">Your app will show up here as the agent builds it.</div>}
        </section>
      </main>
      {showSettings && settings && <SettingsDialog settings={settings} onSaved={setSettings} onClose={() => setShowSettings(false)} />}
    </div>
  );
}
