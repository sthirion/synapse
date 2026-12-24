# Story Plan: 34 — Live contract and session tables

## Branch

`feature/34-live-contract-session-tables`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 34` (one stash for the whole run of 34 and 35) — restored when the run ends

## Context

`.github/memorybank/stories/34/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend: `packages/shared` and `apps/server`.

## Summary

The shared live contract for slide types (with the `content` live definition), schemas for the live HTTP routes and socket events, new error codes, the four session tables with their migration, and the image reference provider that keeps session images.

## Acceptance Criteria

The tracker AC-1 to AC-12 (approved) are used verbatim: see `context.md` and `requirements.md`.

## Assumptions

- Filled from phase 1.

## Implementation Notes

- Shared: `packages/shared/src/slides/` and `packages/shared/src/live/`, pure functions.
- Server: Drizzle tables with a drizzle-kit migration; image reference provider registered in `startServer`.
- Design: `.github/memorybank/features/live-session-engine/design.md`.

## Test Strategy

- Unit tests: schemas (accept and reject), live definitions, nickname key, provider.
- Integration tests: migration, constraints, deletes, cleanup job with session images.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 live part of a slide type; AC-2 content live definition; AC-3 join code; AC-4 nickname; AC-5 HTTP schemas; AC-6 socket commands and acks; AC-7 role views; AC-8 other events, error codes, constants; AC-9 tables and migration; AC-10 uniqueness; AC-11 deletes; AC-12 session images kept.
- Test Awareness Matrix: Required: unit (backend), API integration, role-based, security.
- Tracker update: Not needed
- Open questions: none.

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
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix: some approved clauses lack a scenario; passed to implementer |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: nullable live-view fields, strict lobby views and extra-key rejects untested |
| implementation | 1 | 4 | APPROVE | @code-review | Should Fix (left for Sven, changes approved AC-4 steps): second NFKC after removing invisible characters in `nicknameKey` |
| implementation | 2 | 4 | APPROVE | @test-review (unit) | Should Fix: extra-key rows for a few nested objects and variants |
| implementation | 2 | 4 | APPROVE | @code-review | Only unit tests changed (`views.ts` rewritten by the break check, content unchanged) |
| tests | 1 | 5 | APPROVE | @test-review (integration) | |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Should Fix (fixed before PR): poll budget in `session-images.spec.ts`; upgrade test stops at 0004 |
