# ADR 0006: Right pane has Preview, Code and Terminal only

- Linear issue: SOC-31 (D6)
- Status: accepted
- Date: 2026-12-20

## Context

The right pane shows what the agent is building. The PRD lists several candidate tabs: Preview, Code, Terminal, a database browser, a diff view and a trace viewer. The builder is solo and wants the MVP quickly.

## Decision

The MVP right pane has three tabs: Preview (the running app in an iframe), Code (file tree and highlighted viewer) and Terminal (read-only stream of the agent's commands). The maintainer asked on 2026-12-20 to finish the MVP without further questions, so the recommended option from the PRD is taken.

## Alternatives considered

- **Add a database browser and a per-run diff view now.** Both help the data-layer goal, but neither is needed to prove the loop works. They are P1 or later.

## Consequences

- Schema and migration work is visible through the Code tab (migration files) and the Terminal tab (migration output) until a database browser exists.
- The trace is available as a JSONL export (FR-19); the trace viewer UI follows in Hardening.
- Adding a tab later is cheap: tabs are components that read from the same event stream.
