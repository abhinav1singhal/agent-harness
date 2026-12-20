# ADR 0005: WebSocket with replay from the last sequence number

- Linear issue: SOC-30 (D5)
- Status: accepted
- Date: 2026-12-08

## Context

The browser must show agent output, tool calls, file changes and terminal output as they happen. The user must also be able to stop a run and answer approval prompts, and those messages must reach the server quickly and in order with the events they affect. A page reload or dropped connection must not lose history.

## Decision

Use one WebSocket per project, carrying events from server to browser and commands (send message, Stop, approve or deny) from browser to server.

- Every event in the append-only event log (FR-13) has a per-project sequence number.
- On connect, the browser sends the last sequence number it has. The server replays everything after it, then streams live events.
- Messages on the channel are validated with the shared Zod schemas in `packages/protocol`.
- The server binds to localhost only (ADR 0002).

## Alternatives considered

- **Server-sent events plus POST for commands.** Simpler, and reconnect is built in. Rejected because Stop and approvals would travel on a separate channel from the events they affect, which makes ordering and acknowledgement harder to reason about. Replay by sequence number would still be needed.

## Consequences

- We implement reconnect with backoff and replay ourselves. The event log makes replay a simple query.
- The server must handle slow or disconnected clients without blocking the run. Events are persisted first, so a missed event can always be replayed.
- Duplicate delivery is possible after a reconnect, so the browser must drop events with a sequence number it has already applied.
- Fastify with a WebSocket plugin keeps this inside the chosen stack (ADR 0003).
- Revisit if the harness is hosted behind infrastructure that restricts long-lived connections.
