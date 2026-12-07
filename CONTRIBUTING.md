# Contributing

This repo uses one flow for every change, including changes made by an AI agent.

## The flow

1. **Pick a Linear issue.** Requirements are `FR-n` issues. Decisions are `D-n` issues. The issue holds the acceptance criteria.
2. **Branch from `main`.** In Linear, use "Copy git branch name" on the issue. The name contains the issue key, for example `abhinav1singhal/soc-5-fr-1-chat-streams-agent-text-and-shows`.
3. **Commit with the key.** Start each commit message with the key: `SOC-5: stream agent text to the chat pane`.
4. **Open one pull request per issue.** Title starts with the key: `SOC-5: FR-1 chat streams agent text`. The body must say `Closes SOC-5` and fill in the template.
5. **Wait for checks.** The `linear-traceability` check must pass. More required checks are added as code lands (build, tests, lint).
6. **Squash merge.** The squash commit keeps the issue key in its title. Delete the branch.

## Rules

- Never push to `main`. Branch protection enforces this.
- One issue per pull request. If the work grows, split the issue in Linear first.
- Acceptance criteria are checked off in the PR body, with how each was verified.
- A requirement with a P1 follow-up (for example FR-9, FR-12, FR-14) gets a separate issue and PR for the follow-up.
- A decision (`D-n`) is closed by an ADR in `docs/decisions` plus a comment on the Linear issue. The ADR is a pull request like any other change.
- If a change disagrees with the design doc, update the doc in the same sitting and say so in the PR.

## AI-assisted changes

Agent-written changes follow the same flow. Say so in the PR template ("AI assistance") and name the tool. A human reads and approves the diff before merge.

## Secrets

Never commit API keys or `.env` files. The model API key lives only in the harness server's environment and never enters a sandbox container.
