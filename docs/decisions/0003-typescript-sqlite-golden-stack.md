# ADR 0003: TypeScript and SQLite as the first golden stack

- Linear issue: SOC-28 (D3)
- Status: accepted
- Date: 2026-12-08

## Context

The MVP agent must be an expert in building simple software. One stack, done well, beats several done thinly. The stack also decides how heavy the data layer is at first, and the monthly spend ceiling is $10.

This ADR covers two stacks, which should not be confused:

- the stack the harness itself is written in, and
- the stack the harness generates for users, shipped as the first Stack Pack (`web-sqlite`).

## Decision

Both use TypeScript.

- **Harness:** TypeScript monorepo (npm workspaces), React + Vite for the web app, Node with Fastify for the server, SQLite for the event log and metadata. Shared schemas use Zod.
- **Generated apps (`web-sqlite` Stack Pack):** TypeScript, React + Vite, Fastify, SQLite. SQL migrations are plain files applied in order.

One language across the harness and the generated apps means one toolchain in the sandbox image, and prompts and templates that can share conventions.

PostgreSQL is the second Stack Pack, planned for the data-layer phase. It is added behind the same Stack Pack contract (template, conventions, verify script, prompt fragment), not by changing the loop.

## Alternatives considered

- **Python (FastAPI) with Postgres first.** Closer to the long-term data-layer goal. Rejected for the MVP because it needs a database server from day one, which adds setup and sandbox weight. It remains the likely second Stack Pack.
- **Several stacks in the MVP.** Rejected. Each stack needs its own template, verify script and evals, and this is a solo build.

## Consequences

- SQLite keeps the first data-layer work (schema design and migrations) light and fast to verify, with no server process.
- SQLite and Postgres differ in types, locking and migration behavior. The migration conventions in the first pack must avoid SQLite-only habits that would not carry over, and the Postgres pack will need its own verify script.
- The sandbox image needs Node and npm, and a prebuilt dependency cache so a new project starts from a working template without a slow install.
- Switching the harness language later would be expensive. Generated-app stacks stay cheap to add.
- Revisit the Postgres pack timing at the start of the data-layer phase.
