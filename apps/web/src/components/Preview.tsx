import { useEffect, useState } from "react";
import { previewView } from "../lib/preview";
import type { ViewState } from "../lib/state";

/** The running app, in a frame. It reloads when the app restarts and shortly after files change (FR-8). */
export function Preview({ state }: { state: ViewState }) {
  const view = previewView(state.process);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (view.kind !== "running") return;
    const t = setTimeout(() => setNonce((n) => n + 1), 1500);
    return () => clearTimeout(t);
  }, [state.filesVersion, view.kind]);

  useEffect(() => setNonce((n) => n + 1), [state.processVersion]);

  if (view.kind === "none") return <div className="empty">Nothing is running yet. Ask the agent to build something and start it; the app shows up here.</div>;
  if (view.kind === "starting") return <div className="empty">Starting the app…</div>;
  if (view.kind === "stopped") return <div className="empty">The app is stopped. Ask the agent to start it again.</div>;
  if (view.kind === "crashed")
    return (
      <div className="empty">
        <strong>The app stopped unexpectedly.</strong>
        {view.detail && <pre className="out">{view.detail}</pre>}
        <p>The Terminal tab has the details. Ask the agent to fix it.</p>
      </div>
    );
  return (
    <div className="preview">
      <div className="preview-bar">
        <span className="muted small">{view.url}</span>
        <span className="spacer" />
        <button className="btn" onClick={() => setNonce((n) => n + 1)}>Reload</button>
        <a className="btn" href={view.url} target="_blank" rel="noreferrer">Open in a new tab</a>
      </div>
      <iframe key={nonce} title="App preview" src={view.url} sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals" />
    </div>
  );
}
