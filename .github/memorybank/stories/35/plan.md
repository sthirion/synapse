# Story Plan: 35 — Start sessions and join with a code

## Branch

`feature/35-start-sessions-join-code`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 34` (one stash for the whole run of 34 and 35) — restored when the run ends

## Context

`.github/memorybank/stories/35/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend: `apps/server` (and `packages/shared` only if the contract lacks something).

## Summary

Session service and repository, `SessionManager` registration, host routes (start, list, read, end, display link), public join routes (code lookup, join, display exchange), per-session cookies, join limits.

## Acceptance Criteria

The tracker AC-1 to AC-14 (approved) are used verbatim: see `context.md` and `requirements.md`.

## Assumptions

- Filled from phase 1.

## Implementation Notes

- Builds on #34 (shared live contract, tables) and #28 (`snapshot()`).
- `snapshot()` returns extra fields (`version`, `archivedAt`, `position`, `ready`, `issues`) and `title`; map it to the strict `sessionContentSnapshot` (`presentationTitle`).
- Design: `.github/memorybank/features/live-session-engine/design.md`.

## Test Strategy

- Unit tests: join code picking, limiter, service rules.
- Integration tests: every route with its check order, concurrency, capacity, limits, logs and privacy.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 start; AC-2 join code; AC-3 start refused; AC-4 list; AC-5 read; AC-6 end; AC-7 display link; AC-8 code lookup; AC-9 join; AC-10 join refused; AC-11 capacity; AC-12 display exchange; AC-13 failed-try limits; AC-14 privacy and logs.
- Test Awareness Matrix: Required: unit (backend), API integration, role-based, security.
- Tracker update: Not needed
- Open questions: none.
- Discovered, out of scope: workspace delete does not tell `SessionManager`; a deleted or demoted host leaves a session nobody can end until #38 time limits.

Full text: `requirements.md` in this folder. Keep only this summary here.

## Agent Sequence

1. `@requirements` (Approved AC mode), gated by `@requirements-review`
2. `@code-backend`, gated by `@code-review` and `@test-review`
3. `@test-api`, gated by `@test-review` and `@code-review`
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
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix: boundary scenarios; passed to implementer and test-api |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: no two-session tests for per-session scoping |
| implementation | 1 | 4 | APPROVE | @code-review | Consider only: move `SlidingWindows` to a neutral module |
| implementation | 2 | 4 | APPROVE | @test-review (unit) | Should Fix: display-link renewal across two sessions; passed to test-api |
| implementation | 2 | 4 | APPROVE | @code-review | No production change since attempt 1 |
| tests | 1 | 3 | REFINE | @test-review (integration) | Must Fix: routes not tested on a `live` session |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Should Fix: order-dependent code fixture and under-asserted log test |
| tests | 2 | 4 | APPROVE | @test-review (integration) | Should Fix: code held by a `live` session in the pick-again test |
| tests | 2 | 4 | APPROVE | @code-review (test code) | Consider only |
