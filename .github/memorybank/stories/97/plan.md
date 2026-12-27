# Story Plan: 97 — Some look-alike nicknames are not treated as the same

## Branch

`feature/97-nickname-key-normalize`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 98` — restored when the whole run ends

## Context

`.github/memorybank/stories/97/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend (`packages/shared`, server integration tests). The function is shared with the web, but no web code changes.

## Summary

`nicknameKey` normalizes again after lowercasing, so look-alike nicknames get the same key.

## Acceptance Criteria

1. AC-1: the nickname key is normalized again
2. AC-2: a look-alike nickname cannot be taken a second time
3. AC-3: a removed participant's nickname stays reserved for look-alikes
4. AC-4: participants stored before the fix keep their seat

## Assumptions

- "Look-alike" means only what the AC-1 steps make equal (not other scripts, not U+00DF vs `SS`).
- #34's text and the local `live-session-engine` design notes are not edited.

## Implementation Notes

### Backend

- `packages/shared/src/live/nickname.ts`: add a second `.normalize('NFKC')` between `toLowerCase()` and `trim()`.
- No migration.

## Test Strategy

- Unit tests: `nicknameKey` table of AC-1.
- Integration tests: join refusals and existing participants (AC-2 to AC-4).

## Requirements (from phase 1)

- Acceptance criteria: AC-1 key normalized again; AC-2 look-alike refused; AC-3 removed names stay reserved; AC-4 earlier participants keep their seat
- Test Awareness Matrix: Required unit (backend), API integration, security
- Tracker update: Not needed

Full text: `requirements.md` in this folder. For the integration tests (review): cover the removed-participant look-alike over HTTP or state the existing row covers it; assert the other-session join returns the nickname as typed and that an old `nickname_key` is unchanged after a return.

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
| ----- | ------- | ------ | ------- | -------- | ----- |
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix: two matrix gaps (passed to the test phase) |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: no test fails if the first NFKC is removed (U+210C row) |
| implementation | 1 | 3 | REFINE | @code-review | No code defect; integration/frontend impacted runs selected nothing (runner globs omit packages/shared) |
| implementation | 2 | 5 | APPROVE | @test-review (unit) | U+210C row added |
| implementation | 2 | 3 | REFINE | @code-review | Same evidence gap; not fixable by the producer. Run stopped for a human decision |
| implementation | 2 | - | CLOSED BY HUMAN | Sven | Ran the full frontend and integration suites (all pass) and closed the evidence finding |
| tests | 1 | 5 | APPROVE | @test-review (int/E2E) | |
| tests | 1 | 5 | APPROVE | @code-review (test code) | |
