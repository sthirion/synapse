# Story Plan: 100 — Scored answers: slide check, answer time and points

## Branch

`feature/100-scored-answers-timing-points`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 100` — restored when the whole `--auto` run ends

## Context

`.github/memorybank/stories/100/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend (`apps/server`, `packages/shared`) plus the test-suite config for AC-9 (`.github/scripts/test/suites/`)

## Summary

The type-neutral engine part of scored slides: a live definition can refuse an answer and score it from the server-measured answer time; score and time are stored and passed to feedback. No shipped slide type uses it yet. Also makes a shared-only change select tests.

## Acceptance Criteria

Approved in the tracker (AC-1 to AC-9); copied verbatim into `requirements.md`.

## Assumptions

- ASSUMPTION-1 to 9: see `requirements.md`. Negative integer scores are stored (no engine range); AC-9 "depend on" means run-time imports and is proven by a recorded runner run.
- Open questions: none.
- Out of scope, discovered: the `unit` suite does not select server unit tests for a shared-only change.

## Requirements (from phase 1)

- AC-1 A slide can refuse a well-formed answer
- AC-2 An accepted answer is scored and stored with its score
- AC-3 Answer time comes from the server only
- AC-4 A changed answer replaces its score and time
- AC-5 Answer time and scores survive a restart
- AC-6 Feedback gets the stored score
- AC-7 The migration keeps existing data
- AC-8 Types without the new members behave as before
- AC-9 A shared-only change selects tests
- Required matrix: backend unit, API integration, role-based, security (test tooling check: Recommended)
- Tracker update: Not needed

## Implementation Notes

### Backend

- `packages/shared/src/slides/live.ts`: optional `acceptsResponse`, `score`, `feedback` third argument
- `apps/server/src/live/session-responses.ts`, `response-repository.ts`, one Drizzle migration after `0004_flashy_bulldozer` adding `responses.response_ms`
- Test with a test slide type from the server test fixtures
- AC-9: `sourceGlobs` in `.github/scripts/test/suites/{integration,frontend}.json` omit `packages/shared/src`. Both apps import shared from `dist`, so widening the globs may not be enough (untested): verify with `--scope impacted`

## Test Strategy

- Unit tests: refusal, scoring, elapsed time boundaries, answer change, feedback
- Integration tests: socket flows for AC-1 to AC-8, restart, migration
- E2E tests: none (backend only)

## Agent Sequence

1. `@requirements` (Approved AC mode), gate `@requirements-review`
2. `@code-backend`, gate `@code-review` + `@test-review`
3. `@test-api`, gate `@test-review` + `@code-review`
4. `@pr-create`, CI, merge

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (app code + unit tests)
[x] Code reviewed (app code)
[x] Integration tests written
[x] Code reviewed (test code)
[ ] PR ready

## Review Gate Status

| Phase          | Attempt | Rating | Verdict | Reviewer             | Notes |
| -------------- | ------- | ------ | ------- | -------------------- | ----- |
| requirements   | 1       | 4      | APPROVE | @requirements-review | Fixed the matrix row for AC-9 (Recommended, manual run with baseline) |
| implementation | 1       | 4      | APPROVE | @code-review         | unit 1613, integration 2411 (3 skipped), frontend 1605 passed; lint, audit PASS. Should Fix: restore-sessions.test.ts save helper lacks score/responseMs |
| implementation | 1       | 4      | APPROVE | @test-review (unit)  | Should Fix: ZodError from acceptsResponse, deadline-null with limit, stored-nothing at deadline (all added in tests phase) |
| tests          | 1       | 4      | APPROVE | @test-review (int)   | Should Fix: no empty-counts assertion for extra keys; no test that a successful answer time stays out of logs |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | Should Fix: two migration tests assume 0005 is the newest migration (scoring-restart.spec.ts, session-schema.spec.ts) |

## AC-9 selection record (`--scope impacted`, implementer)

| Change | integration files / tests | frontend files / tests |
| --- | --- | --- |
| Before config change: `live/join-code.ts`, `services/theme.ts` | 70 / 2461 | 37 / 1367 |
| After config change: same edits | 70 / 2461, identical list | 37 / 1367, identical list |
| README.md only | 0 | 0 |
| `packages/shared/src` only | 71 / 2485 | 47 / 1605 |
