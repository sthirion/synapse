# Story Plan: 33 — End-to-end editor journeys and docs

## Branch

`feature/33-e2e-editor-journeys-and-docs`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 33` — restored when the run ends

## Context

`.github/memorybank/stories/33/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Frontend (E2E tests only) plus documentation. No production code under `apps/` or `packages/` changes.

## Summary

Playwright journeys with axe-core for the presentation editor and library, and docs: `decisions.md`, README (deploy note, "Adding a slide type") and `project-config.md`.

## Acceptance Criteria

The tracker AC-1 to AC-15 (approved, refined) are used verbatim: see `context.md` and `requirements.md`.

## Assumptions

- Filled from phase 1.

## Implementation Notes

- Documentation (AC-13, AC-14, AC-15): `.github/memorybank/decisions.md`, `README.md`, `.github/project-config.md`.
- E2E (AC-1 to AC-12): `e2e/` only (config `DATA_DIR`, fixtures, `support/presentations.ts`, six specs).
- A product failure found by a new spec is filed as a bug (AC-12), not fixed here without need.

## Test Strategy

- Unit tests: none (no production code changes).
- E2E tests: the 13 tests of the AC-12 table, run with `--scope created --repeat 3`.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 test data and helpers; AC-2 main editor journey; AC-3 keyboard editing; AC-4 breakpoint; AC-5 conflict dialog; AC-6 library journey; AC-7 keyboard library; AC-8 viewer read-only; AC-9 layout; AC-10 axe; AC-11 editor focus, targets, motion; AC-12 repetition; AC-13 decisions.md; AC-14 README; AC-15 project-config.
- Test Awareness Matrix: Required: E2E, Accessibility, Role-based, Security. Recommended: documentation.
- Tracker update: Not needed
- Open questions (non-blocking): rename existing helpers to AC-1 names and update callers (assumed yes); keep the #31/#32 specs (yes); outbox is near capacity per repeat (accepted).
- Reviewer Should Fix for @test-e2e: `seedPresentation` defaults its title to 'Quiz' (pass `uniquePresentationTitle()`); renaming helpers also re-runs the edited specs; AC-6 image-still-loads applies to the duplicate only; follow AC text where a scenario is missing (AC-2 announcement, AC-11 24 px targets).

Full text: `requirements.md` in this folder. Keep only this summary here.

## Agent Sequence

1. `@requirements` (Approved AC mode), gated by `@requirements-review`
2. `general-purpose`: documentation (AC-13 to AC-15), gated by `@code-review`
3. `@test-e2e`: AC-1 to AC-12, gated by `@test-review` and `@code-review`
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
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix: guidance for E2E tests (see Requirements) |
| implementation (docs) | 1 | 5 | APPROVE | @code-review | No unit test gate: no production code changed |
| tests | 1 | 3 | REFINE | @test-review (E2E) | Must Fix: AC-4 flush and AC-11 animation checks pass without the behaviour |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Should Fix: silent pass on missing CSS classes, duplicated helpers |
| tests | 2 | 5 | APPROVE | @test-review (E2E) | All findings fixed |
| tests | 2 | 4 | APPROVE | @code-review (test code) | Should Fix: `said` duplicate left in the unchanged `editor.spec.ts` |
