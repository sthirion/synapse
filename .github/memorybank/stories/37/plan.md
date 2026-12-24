# Story Plan: 37 — Answers, results and feedback

## Branch

`feature/37-answers-results-feedback`

## Role

--auto — typed by the command

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 37` — restored when the whole run ends

## Context

`.github/memorybank/stories/37/context.md` — story text, comments, related items (snapshot; do not edit). Refined AC in `requirements.md`.

## Scope

Backend — response intake, batched writes, aggregators, results and feedback (`apps/server`, `packages/shared` as needed). No web changes.

## Summary

Participants' answers are validated, stored and confirmed; hosts and displays get throttled counts and results; participants get feedback on reveal.

## Acceptance Criteria

As in `context.md`, approved; copied verbatim into `requirements.md`.

## Assumptions

- Carried from #36 review: `respond` must re-check participant status (queued packets reach the socket after a disconnect); `safe-error` could log the driver code from `error.cause`.

## Implementation Notes

### Backend

- Design specs in `.github/memorybank/features/live-session-engine/`. Fixture slide type that accepts answers already exists (`live/live-runtime-test-support.ts`).

## Test Strategy

- Unit tests: validation, aggregation, throttling, batching.
- Integration tests: real socket clients.
- E2E tests: none (#42).

## Requirements (from phase 1)

- Acceptance criteria: AC-1 Answering; AC-2 My answer in state; AC-3 Changing an answer; AC-4 Batches; AC-5 Answers that cannot be stored; AC-6 counts; AC-7 results for hosts and displays; AC-8 Reveal; AC-9 On connect; AC-10 Remove and restore; AC-11 Failures and privacy; AC-12 Fixture slide types
- Test Awareness Matrix: Required backend unit, API integration, authorization, security; Recommended performance
- Tracker update: Not needed
- Review Should Fix to test: sharing type receiving answers while open/closed gives participants no results (data exposure); removal during results updates participants; type without feedback; removed participant late message gets forbidden (handler level); counts after a join incl. lobby

Full text: `requirements.md` in this folder.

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

| Phase | Attempt | Rating | Verdict | Reviewer | Notes |
| --- | --- | --- | --- | --- | --- |
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix: scenario gaps, carried to implementation and tests |
| implementation | 1 | 2 | REFINE | @code-review | Must Fix: outdated join assertion in session-runtime.test.ts |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: 250 ms windows, results on slide return, parsed payload |
| implementation | 2 | 4 | APPROVE | @test-review (unit) | All fixed; counts gap closed after |
| implementation | 2 | 5 | APPROVE | @code-review | Stale results for a mid-window connect found and fixed |
| tests | 1 | 3 | REFINE | @test-review (int) | Must Fix: earlier-session answers, others' feedback, deleted-workspace no-ack |
| tests | 1 | 3 | REFINE | @code-review (test code) | Must Fix: polling cases ran websocket; 200 ms arrival gap |
| tests | 2 | 5 | APPROVE | @test-review (int) | All fixed |
| tests | 2 | 4 | APPROVE | @code-review (test code) | Should Fix open: unfenced tab in the unshared-results test (socket-results.spec.ts:269) |
