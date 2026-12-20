import { useState, type ReactNode } from "react";
import type { ProjectLive } from "../lib/useProject";
import { Code } from "./Code";
import { Preview } from "./Preview";
import { Terminal } from "./Terminal";

interface Tab {
  id: string;
  label: string;
  render: (live: ProjectLive, projectId: string) => ReactNode;
}

const TABS: Tab[] = [
  { id: "preview", label: "Preview", render: (live) => <Preview state={live.state} /> },
  { id: "code", label: "Code", render: (live, projectId) => <Code projectId={projectId} state={live.state} /> },
  { id: "terminal", label: "Terminal", render: (live) => <Terminal chunks={live.state.terminal} /> },
];

/** The right pane: Preview, Code and Terminal only (ADR 0006). */
export function Workspace({ live, projectId }: { live: ProjectLive; projectId: string }) {
  const [active, setActive] = useState(TABS[0]!.id);
  const tab = TABS.find((t) => t.id === active) ?? TABS[0]!;
  return (
    <div className="workspace">
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={t.id === active} className={t.id === active ? "tab active" : "tab"} onClick={() => setActive(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="tab-body" role="tabpanel">{tab.render(live, projectId)}</div>
    </div>
  );
}
