import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PlanItem } from "@harness/protocol";
import { formatDuration, formatUsd, RUN_END_TEXT, splitBlocks, toolSummary } from "../lib/format";
import type { ChatItem, ToolItem, ViewState } from "../lib/state";
import type { ProjectLive } from "../lib/useProject";

export function Chat({ live, disabledReason }: { live: ProjectLive; disabledReason?: string }) {
  const { state } = live;
  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // Follow new output only while the reader is at the bottom; scrolling up pauses it.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  return (
    <div className="chat">
      <PlanCard plan={state.plan} />
      <div
        className="chat-list"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {state.items.length === 0 && <div className="empty">Tell the agent what to build. It writes the code, runs the checks and shows you the app.</div>}
        {state.items.map((it) => (
          <Item key={`${it.kind}-${it.seq}`} item={it} live={live} />
        ))}
        {state.running && <div className="working">Working…</div>}
      </div>
      <Meter state={state} />
      <Composer live={live} disabledReason={disabledReason} />
    </div>
  );
}

function PlanCard({ plan }: { plan: PlanItem[] }) {
  if (!plan.length) return null;
  const done = plan.filter((p) => p.status === "done").length;
  return (
    <details className="plan" open>
      <summary>
        Plan <span className="muted">{done} of {plan.length} done</span>
      </summary>
      <ul>
        {plan.map((p) => (
          <li key={p.id} className={p.status}>
            <span aria-hidden>{p.status === "done" ? "✓" : p.status === "in_progress" ? "▸" : "○"}</span> {p.text}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Item({ item, live }: { item: ChatItem; live: ProjectLive }) {
  switch (item.kind) {
    case "user":
      return <div className="msg user">{item.text}</div>;
    case "assistant":
      return (
        <div className="msg assistant">
          {splitBlocks(item.text).map((b, i) =>
            b.kind === "code" ? (
              <pre key={i} className="codeblock">{b.text}</pre>
            ) : (
              <p key={i}>{b.text.trim()}</p>
            ),
          )}
        </div>
      );
    case "tool":
      return <ToolCard t={item} />;
    case "verify":
      return (
        <details className={`card ${item.ok ? "ok" : "failed"}`}>
          <summary>{item.ok ? "✓ Checks passed" : "✗ Checks failed"}</summary>
          <pre className="out">{item.output || "(no output)"}</pre>
        </details>
      );
    case "approval":
      return (
        <div className="card approval">
          <div><strong>Needs your OK:</strong> {item.reason}</div>
          <code className="cmd">{item.command}</code>
          {item.decision ? (
            <div className="muted">{item.decision === "approved" ? "You approved this." : "You denied this."}</div>
          ) : (
            <div className="row">
              <button className="btn primary" onClick={() => live.approve(item.approvalId)}>Approve</button>
              <button className="btn" onClick={() => live.deny(item.approvalId)}>Deny</button>
            </div>
          )}
        </div>
      );
    case "commit":
      return <div className="note">Saved to git · {item.sha.slice(0, 7)} · {item.message.split("\n")[0]}</div>;
    case "run_end":
      return (
        <div className={`runend ${item.status}`}>
          <strong>{RUN_END_TEXT[item.status] ?? item.status}</strong>
          {item.summary && <p>{item.summary}</p>}
        </div>
      );
    case "error":
      return <div className="banner bad">{item.message}</div>;
  }
}

function ToolCard({ t }: { t: ToolItem }) {
  const icon = t.status === "running" ? "…" : t.status === "ok" ? "✓" : "✗";
  return (
    <details className={`card tool ${t.status}`}>
      <summary>
        <span className="icon" aria-label={t.status}>{icon}</span> <strong>{t.name}</strong> <span className="muted">{toolSummary(t)}</span>
        {t.durationMs !== undefined && <span className="muted right">{formatDuration(t.durationMs)}</span>}
      </summary>
      <div className="label">Input</div>
      <pre className="out">{JSON.stringify(t.args, null, 2)}</pre>
      {t.output !== undefined && (
        <>
          <div className="label">Output{t.truncated ? " (shortened)" : ""}</div>
          <pre className="out">{t.output || "(empty)"}</pre>
        </>
      )}
    </details>
  );
}

function Meter({ state }: { state: ViewState }) {
  const u = state.usage;
  if (!u) return null;
  const b = u.budget;
  const frac = b ? Math.min(1, u.usage.costUsd / b.maxCostUsd) : 0;
  return (
    <div className="meter" title="Cost of the latest run against its limit">
      <span>{formatUsd(u.usage.costUsd)}{b ? ` of ${formatUsd(b.maxCostUsd)}` : ""}</span>
      <span className="muted">{u.usage.turns} steps</span>
      {b && <span className="bar"><span style={{ width: `${frac * 100}%` }} className={frac > 0.8 ? "hot" : ""} /></span>}
    </div>
  );
}

function Composer({ live, disabledReason }: { live: ProjectLive; disabledReason?: string }) {
  const [text, setText] = useState("");
  const [note, setNote] = useState<string>();
  const ta = useRef<HTMLTextAreaElement>(null);
  const running = live.state.running;
  const offline = live.status !== "live";

  useEffect(() => {
    if (!running) setNote(undefined);
  }, [running]);

  const submit = () => {
    const t = text.trim();
    if (!t) return;
    if (!live.sendMessage(t)) return setNote("Not connected yet. Your message was not sent.");
    setText("");
    setNote(running ? "Sent. The agent reads it at its next step." : undefined);
    ta.current?.focus();
  };

  return (
    <div className="composer">
      {note && <div className="muted small">{note}</div>}
      {disabledReason && <div className="muted small">{disabledReason}</div>}
      <div className="row">
        <textarea
          ref={ta}
          value={text}
          rows={2}
          placeholder={running ? "Add to what the agent is doing…" : "What should we build?"}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          disabled={!!disabledReason}
        />
        <div className="col">
          <button className="btn primary" onClick={submit} disabled={!text.trim() || offline || !!disabledReason}>Send</button>
          {running && <button className="btn danger" onClick={() => live.stop()}>Stop</button>}
        </div>
      </div>
    </div>
  );
}
