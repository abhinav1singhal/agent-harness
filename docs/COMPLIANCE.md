# Change-management evidence

This repo is set up so every change leaves a traceable record from requirement to production. That record is useful evidence for a SOC 2 audit's change-management controls. It is not SOC 2 compliance on its own. SOC 2 is an audit of an organization's controls by an independent auditor, and it covers much more than a repo: access reviews, vendor management, incident response, risk assessment, policies and more.

## The evidence chain

| Step | Evidence | Where it lives |
| --- | --- | --- |
| Requirement | Linear issue with acceptance criteria and priority label | Linear |
| Design decision | ADR for each `D-n` decision | `docs/decisions` |
| Change | One branch and one pull request per issue, named by key | GitHub |
| Review | PR template with criteria checked off and how each was verified | GitHub PR |
| Automated check | `linear-traceability` required check, plus build and tests as they land | GitHub Actions |
| Approval and merge | Squash merge into protected `main`, key kept in the commit title | GitHub |
| History | Immutable git history; issue and PR links in both directions | GitHub and Linear |

## Required repo settings

Set these on `main` (Settings, Branches, or a ruleset). They are what make the chain enforceable instead of optional.

- Require a pull request before merging.
- Require status checks to pass, including `linear-traceability`.
- Require branches to be up to date before merging.
- Block force pushes and branch deletion on `main`.
- Include administrators in these rules, so the owner cannot bypass them silently.
- Allow squash merge only. Delete head branches after merge.
- Require signed commits (optional, stronger evidence of authorship).

## Known gap: separation of duties

A solo maintainer cannot approve their own pull request on GitHub, and an auditor will expect someone other than the author to review production changes. Until there is a second person:

- Require the PR and the passing checks, with zero required approvals.
- Record the compensating control in each PR: the AI assistance section, the criteria checked against tests, and the diff read in full.
- Add a second reviewer, and one required approval, as soon as a teammate joins.

### Decision on 2026-12-20: AI-reviewed self-merge during the MVP build

The maintainer authorized Claude to review and merge pull requests for the MVP build, to move fast. This is weaker than independent human review, because the same assistant writes and reviews the change. Compensating controls:

- Every PR still needs a Linear key, a filled-in criteria list and a passing `linear-traceability` check before Claude merges.
- Every PR carries an AI assistance statement saying who wrote and who merged it.
- Tests and typecheck run in CI on every PR (SOC-33). Claude does not merge on a red build.
- The maintainer made and confirmed every decision (D1 to D6) before it was built.
- Change areas with security impact (sandbox, permissions, secrets) have unit tests for the guarantees in the PRD, listed in each PR.

Revisit when a second person joins, or before any hosted use.

## Related controls this repo does not cover

Access management for GitHub, Linear and the model provider; secrets handling beyond "never commit them"; vendor risk review of those providers; backup and recovery; incident response. Track these as separate Linear issues when compliance becomes a goal.
