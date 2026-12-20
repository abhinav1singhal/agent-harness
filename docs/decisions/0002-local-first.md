# ADR 0002: Run local-first

- Linear issue: SOC-27 (D2)
- Status: accepted
- Date: 2026-12-08

## Context

The harness could run on the builder's machine or as a hosted service from the first release.

Constraints that shape the choice:

- The first real user is the builder alone (PRD, Users).
- Monthly spend is capped at $10, so there is no budget for servers, a hosted sandbox or a database service.
- There are no engineers. Auth, billing and multi-tenant isolation are each a project of their own.
- Generated code runs in Docker (ADR 0004), which is available on a developer machine.

## Decision

Run the harness locally for the MVP. The web app and server run on the builder's machine, with Docker for project sandboxes. The server listens on localhost only. The model key is read from the server's environment and never sent to the browser or the sandbox.

Hosting stays possible later because every environment-specific piece sits behind an interface: the sandbox adapter (FR-11), the provider interface (FR-17) and the event store (FR-13). No MVP code may assume the browser and the server share a machine, except the localhost bind.

## Alternatives considered

- **Hosted from day one.** Rejected for the MVP. It adds login, billing, tenant isolation, abuse controls and an operations burden, all for a single user. It also puts a per-project sandbox cost on the monthly bill.

## Consequences

- No auth, accounts or billing work in the MVP. Anyone who can reach localhost can use the harness, so the server must not bind to other interfaces by default.
- Projects, the event log and the SQLite database live on the builder's disk. Backups are the builder's job; document where the data directory is.
- Docker must be installed locally. Setup instructions belong in the README.
- Moving to a hosted harness later will need auth, per-tenant storage and a hosted sandbox adapter. Those are new work, but should not require reshaping the core packages.
- Revisit when a second user exists.
