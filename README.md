# Agent Harness

A two-pane web app for building software with an AI agent. A chat with the agent sits on the left. A live workspace (preview, code, terminal) sits on the right. The MVP agent builds small, tested, running full-stack web apps on one stack: TypeScript, React + Vite, Fastify, SQLite.

Status: planning is done, build has not started.

## Where things live

| What | Where |
| --- | --- |
| Requirements and system design | [PRD and system design doc](https://claude.ai/artifact/3ZJR3m9uav1LELPg7WYBR8) |
| Work tracking | Linear project "Agent Harness" (issue keys look like `SOC-5`) |
| How to contribute | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Change-management evidence | [docs/COMPLIANCE.md](docs/COMPLIANCE.md) |
| Decision records | [docs/decisions](docs/decisions) |

## The one rule

Every change starts as a Linear issue and ships as one pull request that names it. No pull request, no merge. See CONTRIBUTING.md for the exact steps.

## Planned layout

The monorepo layout from the design doc. Each package arrives with its own Linear issue.

- `apps/web`: the two-pane UI.
- `apps/server`: HTTP and WebSocket API, run manager, sandbox adapter, event store.
- `packages/agent-core`: loop, tool registry, permission policy, context manager, provider interface.
- `packages/protocol`: event, command and tool schemas shared by everyone.
- `packages/stack-packs`: templates, conventions, verify scripts, prompt fragments.
- `packages/evals`: benchmark prompts, graders, runner CLI.
