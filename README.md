# Agent Harness

A two-pane web app for building software with an AI agent. A chat with the agent sits on the left. A live workspace (preview, code, terminal) sits on the right. The MVP agent builds small, tested, running full-stack web apps on one stack: TypeScript, React + Vite, Fastify, SQLite.

Status: the MVP is built. It has not yet been used with a real model key or a real Docker daemon (see "What is and is not proven").

## Run it

You need Node 22.13 or newer (with npm), Git and Docker. Your Anthropic API key goes in the app, not in a file.

```bash
npm install
docker build -t harness-sandbox -f docker/sandbox.Dockerfile docker
npm start
```

Run the `docker build` once. `npm start` builds the web app and starts the server. On Windows use PowerShell or cmd from the repository folder, with Docker Desktop running.


Open http://127.0.0.1:4317, click Settings, paste your Anthropic API key, then create a project and tell the agent what to build.

- The server only listens on 127.0.0.1 and refuses other hosts and origins. It is for one person on one computer.
- Each project runs in its own Docker container with no secrets in it. The key stays in the server. Containers reach the internet only through an allowlist proxy for the npm and pip registries (port 3128).
- Data (the event log database, and in local mode the workspaces) lives in `~/.harness`. Change it with `HARNESS_DATA`. Change the port with `HARNESS_PORT`.
- Spend: the default model is Haiku. The monthly ceiling defaults to $10: you are warned at 80% and new runs are blocked at 100% until you raise it in Settings. Every run is also capped (cost, steps, minutes) and can never spend more than what is left of the month.
- `HARNESS_SANDBOX=local npm start` (macOS/Linux) or `$env:HARNESS_SANDBOX="local"; npm start` (PowerShell) runs the agent's commands directly on your computer with no isolation. Use it only to develop the harness itself.
- Export code (top bar) gives a zip of the project. Unzip it and follow its README (`npm install`, `npm run dev` or `npm start`). Download trace gives the project's event log as JSONL.

Development: `npm test` (the end-to-end test installs real npm packages, so it needs network), `npm run typecheck`, and `npm run dev -w @harness/web` for the browser app with hot reload (start the server first).

## What is and is not proven

| Proven by tests in CI | Not yet proven |
| --- | --- |
| The agent loop, tools, verify gate, permissions, budgets, Stop, plan, commit, headless run (scripted model) | A real Anthropic response end to end. The provider is tested against recorded streaming shapes, not the live API |
| Create a project from the real template, run the real checks, build a feature, run the app, export, trace (scripted model, local sandbox) | Docker. The Docker sandbox is tested against a fake CLI runner only; build the image and try a project before trusting it |
| Reconnect and replay with no gaps or repeats; the key never reaches the project environment; spend ceiling | The browser UI is covered by logic tests and a production build, not by automated browser tests |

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
