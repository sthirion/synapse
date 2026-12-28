# Story Plan: 106 — Quiz journeys, load check and docs

## Branch

`feature/106-quiz-journeys-load-check-docs`

## Role

--auto — set from the command flag

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 104` — restored when the whole run (104 105 106) ends

## Context

`.github/memorybank/stories/106/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Full-stack tests and docs (story marked `[test]`): E2E (`e2e/`), server integration tests (`apps/server/src/live/`), `README.md`, `.github/memorybank/decisions.md`. No production code is planned.

## Summary

Proves the quiz end to end (journeys, reload, lost connection, restart, 320 px, 500 answers, no early `correct`) and documents it.

## Acceptance Criteria

The approved AC-1 to AC-7 and "Stability and authorization" in `context.md`, copied verbatim into `requirements.md` by phase 1.

## Assumptions

The eleven assumptions in `requirements.md` (journey sets a 120 s limit; Ada/Grace order after question 1 is free; the remote journey closes the AC-4 gap with the "Hide podium" state; all outdated README lines are corrected; decisions entry uses the UTC date written).

Open questions: none blocking. CHANGELOG: the README asks for a line under `## Unreleased` for user-visible changes and it is empty, so the docs task adds one line for the quiz (decided by /story from the project rule; the AC do not name the file).

Facts: `ownServer` fixture (`e2e/support/own-server.ts`) restarts a separate server; only AC-4 gap is the 320 px remote while the podium shows; `createWorld` needs the production `slideRegistry`; connect the 500 sockets in small groups and bound the ack wait.

Requirements gate Should Fix: AC-1 absence checks must first assert the page updated ("Show leaderboard" visible, or the open question shown); operate Show/Hide podium by keyboard in one AC-1 journey; `test-api` checks whether `state` precedes `feedback` at reveal before attributing messages by phase; README lines 180-183 (shared unit tests list) also need `score` and `acceptsResponse`.

## Implementation Notes

- Implementation phase: docs only (`README.md`, `.github/memorybank/decisions.md`)
- Tests phase: `test-api` (AC-5, AC-6) and `test-e2e` (AC-1 to AC-4)
- A product defect found by a test goes to `code-backend` or `code-frontend`

## Test Strategy

- Integration tests: 500-participant load check, no `correct` before the reveal
- E2E tests: whole quiz from presenter view and remote, reload and lost connection, server restart, missing 320 px checks

## Requirements (from phase 1)

- AC-1 Whole quiz from presenter view and remote; AC-2 Reload and lost connection; AC-3 Server restart; AC-4 Phones at 320 px; AC-5 500 participants within 2 s; AC-6 No `correct` before reveal; AC-7 README and decisions; Stability and authorization
- Test Awareness Matrix Required: API integration (AC-5, AC-6), E2E (AC-1..3), accessibility (AC-4), security (AC-6)
- Tracker update: Not needed

## Agent Sequence

1. `requirements` (Approved AC mode), gated by `requirements-review`
2. `general-purpose` for docs, gated by `code-review`
3. `test-api` and `test-e2e` in parallel, gated by `test-review` and `code-review`
4. `pr-create`, CI, merge

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (docs)
[x] Code reviewed (docs)
[x] Integration tests written
[x] E2E tests written
[x] Code reviewed (test code)
[ ] PR ready

## Review Gate Status

| Phase | Attempt | Rating | Verdict | Reviewer | Notes |
| --- | --- | --- | --- | --- | --- |
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix items passed to docs and test agents |
| implementation (docs) | 1 | 3 | REFINE | @code-review | Must Fix: README line 313 misplaces the Remote view |
| implementation (docs) | 2 | 5 | APPROVE | @code-review | All findings addressed |
| tests | 1 | 4 | APPROVE | @test-review | Should Fix S1-S5, applied anyway (S1 restart check, S3 timeout cause) |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Should Fix: unbounded second-answer acks, timeout causes |
| tests | 2 | 5 | APPROVE | @code-review (test code) | All findings addressed |
