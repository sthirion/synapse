# Story Plan: 43 — Load test for 500 participants

## Branch

`feature/43-load-test-500-participants`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 43` — restored when the run ends

## Context

`.github/memorybank/stories/43/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Frontend path in the ADLC sense, test-only in practice: everything new is under `e2e/` (load script and its pure functions), plus `.github/workflows/load-test.yml`, `e2e/package.json`, the lockfile and `decisions.md`. Nothing under `apps/` or `packages/` changes.

## Summary

A Node load script that starts the built server with a load-only slide type, runs one session with 500 participants, checks answers are stored and slide changes are fast enough, runs locally or from a manual workflow, and records the first numbers.

## Acceptance Criteria

1. AC-1: Built server, load-only slide type, 500 participants
2. AC-2: 500 answers within 2 seconds
3. AC-3: 20 slide changes
4. AC-4: Same report locally and from the manual workflow
5. AC-5: First run recorded

## Assumptions

Approved by Sven on 2026-12-26: built server run with `NODE_ENV=test`; independent of quiz slides; first run on the development machine before the PR; ack p95 over 300 ms is reported as "missed" and does not fail the run (deviation from design.md and tasks.md, record in `decisions.md`); `e2e/package.json` and the lockfile may change with no package new to the repository.

The uncommitted `decisions.md` entry "2026-12-26: Weighted voting belongs to ranking" is committed with this story (Sven, 2026-12-26). It is already on this branch.

## Implementation Notes

- `e2e/load/live-load.mjs`, `.github/workflows/load-test.yml` (`workflow_dispatch` only).
- See `requirements.md` (Codebase Findings, Definitions) for the server option `slideRegistry`, limits and setup steps.
- The AC-5 first run is part of implementation: run the script after `npm run build` and record its numbers in `decisions.md`.

## Test Strategy

- A browserless spec for the percentile, pass/fail and report functions. It never starts the load run.

## Requirements (from phase 1)

- Acceptance criteria: see above
- Test Awareness Matrix: Required E2E (browserless spec)
- Tracker update: Needed — Applied

Full text: `requirements.md` in this folder. Keep only this summary here.

## Agent Sequence

1. `@requirements` (Approved AC mode), `@requirements-review`
2. `@code-frontend` (load script, workflow, first run), then `@code-review` + `@test-review`
3. `@test-e2e`, then `@test-review` + `@code-review`
4. `@pr-create`, CI, merge

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (app code + unit tests)
[x] Code reviewed (app code)
[x] E2E tests written
[x] Code reviewed (test code)
[ ] PR ready

## Review Gate Status

| Phase | Attempt | Rating | Verdict | Reviewer | Notes |
| --- | --- | --- | --- | --- | --- |
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix passed to implementation: testable build check and time limit, `globalThis.fetch`; a refused-ack / wrong-option scenario for the spec writer. Implementation agent is @code-backend (Node script) instead of @code-frontend |
| implementation | 1 | 4 | APPROVE | @code-review | Should Fix: connected count, duplicate OPTIONS, raw stack trace. Being fixed; the phase 4 code review checks the fixes |
| implementation | 1 | 4 | APPROVE | @test-review (unit) | Should Fix: setup-complete and answer-error decisions not reachable by specs. Being fixed |
| tests | 1 | 4 | APPROVE | @test-review (int/E2E) | Should Fix: missed-state and time-limit cases. Being added |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Earlier findings fixed. Should Fix: error label for a log line without msg, server start codes lost. Being fixed |
