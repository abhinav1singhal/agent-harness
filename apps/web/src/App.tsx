import { useEffect, useState } from "react";
import { Chat } from "./components/Chat";
import { Workspace } from "./components/Workspace";
import { useProject } from "./lib/useProject";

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
  const [projectId] = useRoute();
  const live = useProject(projectId);

  return (
    <div className="app">
      <header className="topbar">
        <h1>Harness</h1>
        <span className="spacer" />
        {projectId && <span className={`pill ${live.status}`}>{live.status === "live" ? "Connected" : live.status === "offline" ? "Reconnecting…" : "Connecting…"}</span>}
      </header>
      {projectId && live.status === "offline" && <div className="banner bad">Lost the connection to the server. Reconnecting… nothing is lost; the page catches up when it is back.</div>}
      {live.rejected && <div className="banner bad">{live.rejected}</div>}
      <main className="panes">
        <section className="pane" aria-label="Chat">
          {projectId ? <Chat live={live} /> : <div className="empty">Open or create a project to start.</div>}
        </section>
        <section className="pane" aria-label="Workspace">
          {projectId ? <Workspace live={live} projectId={projectId} /> : <div className="empty">Your app will show up here as the agent builds it.</div>}
        </section>
      </main>
    </div>
  );
}
