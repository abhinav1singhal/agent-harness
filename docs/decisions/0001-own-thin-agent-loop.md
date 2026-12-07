# ADR 0001: Build our own thin agent loop

- Linear issue: SOC-26 (D1)
- Status: accepted
- Date: 2026-12-07

## Context

The harness needs an agent loop: call the model, run the tools it asks for, feed results back, and decide when the run may end. We can write that loop ourselves on the model's tool-use API, or embed Anthropic's Agent SDK, which runs the Claude Code engine with built-in tools, permissions, sessions and hooks.

Constraints that shape the choice:

- Generated code and commands must run in a per-project Docker container that holds no secrets, so the model key never enters the sandbox.
- A run may end as "done" only after a fresh passing verify run (FR-6).
- Model spend is capped at $10 per month, so prompt size, tool schemas and caching need tight control.
- The builder is solo, so time to a working demo matters.

## Decision

Build our own thin loop in `packages/agent-core`, on the model's tool-use API, behind the provider interface (FR-17). All tools are ours and call the sandbox adapter. The loop enforces the verify gate, the per-run budgets and the permission tiers itself.

## Alternatives considered

- **Agent SDK.** Faster start, with sessions, permissions and compaction included. Its built-in file and shell tools act on the machine it runs on, so keeping the no-secrets rule would mean replacing them all with custom tools that call the container. That removes much of its advantage. Its default prompt and tool set may also cost more tokens per turn; we have not measured this.
- **Spike both first.** Rejected as not worth the time and spend for a decision that is reversible behind the provider interface.

## Consequences

- We write retries, streaming, context trimming and compaction ourselves. Compaction is scheduled for the Hardening milestone.
- Prompt caching is our job: keep the prompt prefix (base prompt, Stack Pack fragment, tool schemas) identical across turns, and record cache hits and token counts on every model call.
- The agent loop stays small and testable, and runs headless for evals (FR-20).
- The SDK can be added later as a second adapter behind the same interface if the own loop proves too costly to maintain. Revisit after the MVP gate, using measured tokens per run.
