import { useLayoutEffect, useMemo, useRef } from "react";
import { parseAnsi, type Span } from "../lib/ansi";
import type { TerminalChunk } from "../lib/state";

function cls(s: Span, stderr: boolean): string {
  return [s.fg ? `fg-${s.fg}` : "", s.bold ? "b" : "", s.dim ? "d" : "", s.italic ? "i" : "", s.underline ? "u" : "", stderr && !s.fg ? "err" : ""].filter(Boolean).join(" ");
}

/** Read-only output of everything that ran in the project, in the order it happened (FR-10). */
export function Terminal({ chunks }: { chunks: TerminalChunk[] }) {
  const ref = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  const rendered = useMemo(() => {
    let style = {};
    return chunks.map((c) => {
      const r = parseAnsi(c.data, style);
      style = r.end;
      return { seq: c.seq, stderr: c.stream === "stderr", spans: r.spans };
    });
  }, [chunks]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  return (
    <div className="terminal-wrap">
      <div className="muted small terminal-note">Output of what the agent ran. Read-only: ask the agent to run something.</div>
      <pre
        className="terminal"
        ref={ref}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {rendered.length === 0 && <span className="muted">Nothing has run yet.</span>}
        {rendered.map((c) =>
          c.spans.map((s, i) => (
            <span key={`${c.seq}-${i}`} className={cls(s, c.stderr)}>{s.text}</span>
          )),
        )}
      </pre>
    </div>
  );
}
