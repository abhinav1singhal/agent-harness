# ADR 0004: Docker, one container per project

- Linear issue: SOC-29 (D4)
- Status: accepted
- Date: 2026-12-08

## Context

The agent writes files and runs commands on behalf of the user. That code must not reach the host, the model key or the open internet. The harness runs locally (ADR 0002) and monthly spend is capped at $10.

## Decision

Each project gets its own Docker container, created and driven through the Docker Engine API by a sandbox adapter (FR-11). Rules:

- A persistent volume holds the project workspace. The container can be stopped and restarted without losing work.
- No secrets enter the container. The model key lives only in the harness server.
- Outbound network access goes through an allowlist proxy (package registries only by default).
- CPU, memory, disk and per-command time limits are set on every container and command.
- The agent reaches the sandbox only through the adapter interface, so the implementation can change.

## Alternatives considered

- **Hosted microVM provider.** Stronger isolation and scale, but it adds cost, a vendor and a network dependency, and fits a hosted harness better than a local one. It stays a candidate for a later phase, behind the same adapter interface.
- **Run commands on the host.** Rejected. No isolation, so one bad command could damage the user's machine.

## Consequences

- Docker must be installed and running. Setup instructions belong in the README.
- Containers share the host kernel, so isolation is weaker than a microVM. This is acceptable for one trusted user running the agent's own output, and must be revisited before any second user or hosted use.
- The egress proxy and resource limits are part of the MVP, not later hardening, because they back the no-secrets rule.
- A prebuilt base image with Node and pnpm keeps project start-up fast and cheap (ADR 0003).
- The adapter must have a fake implementation so the agent loop and evals can run without Docker.
