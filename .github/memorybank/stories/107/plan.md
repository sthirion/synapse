# Story Plan: 107 — Author a poll slide

## Branch

`feature/107-author-poll-slide`

## Role

--full — set from the command flag (`107 108 109 --full`)

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 107` — restored when the run ends

## Context

`.github/memorybank/stories/107/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Full-stack

## Summary

The `poll` slide type: shared contract, live definition, editor, previews and basic live views. No voting UI or result bars (that is #108).

## Acceptance Criteria

The approved AC-1 to AC-9 of issue 107 (refined and marked 2026-12-26). Full text in `context.md`.

## Assumptions

- The AC are approved by the host of the repository and are not to be reworded.

## Implementation Notes

### Backend

- `packages/shared/src/slides/poll.ts`, registered in the shared and server slide-type registries
- Server fixture type `poll` gets another name (AC-9)

### Frontend

- `apps/web/src/slides/poll/`: editor, previews, live views; reuse the quiz option rows

## Test Strategy

- Unit tests: config schema, readiness, live definition, editor and views
- Integration tests: save validation, authorization, copy and reorder, live responses and role configs
- E2E tests: authoring a poll and the basic live views, 320 px

## Requirements (from phase 1)

- Acceptance criteria: AC-1 to AC-9, verbatim from the issue
- Test Awareness Matrix: all 8 categories Required
- Tracker update: Not needed

Full text: `requirements.md` in this folder. Keep only this summary here.

Review Should Fix items (extra test cases, no AC change): AC-6 long text and live host edits, markup in the question; AC-8 image on the big screen, markup in live views, interim phone announcement; AC-7 one id with `multiple` on, and run the 9 ids and repeated id cases with `multiple` on; AC-4 several issues at once; AC-9 name the existing suites as evidence; AC-2 missing `options[].id` (path `config.options.N.id`).

## Agent Sequence

1. `@requirements` → `@requirements-review`
2. `@code-backend` then `@code-frontend` → `@code-review` + `@test-review`
3. `@test-api` + `@test-e2e` → `@test-review` + `@code-review`
4. `@pr-create`

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (app code + unit tests)
[x] Code reviewed (app code)
[x] Integration tests written
[x] E2E tests written
[x] Code reviewed (test code)
[ ] PR ready

## Review Gate Status

| Phase | Attempt | Rating | Verdict | Reviewer | Notes |
| --- | --- | --- | --- | --- | --- |
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix: missing scenarios, listed above |
| implementation | 1 | 4 | APPROVE | @code-review | Consider: move shared issue codes and neutral quiz helpers to choices module (#108) |
| implementation | 1 | 4 | APPROVE | @test-review (unit) | Should Fix: turning a setting off untested; no-image-on-phone not asserted; imageRetry uncovered; duplicate registry test |
| tests | 1 | 4 | APPROVE | @test-review (int/E2E) | Should Fix: phase assertions weak in socket-poll.spec.ts role configs and poll-live.spec.ts |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Includes the PreviewFrame fix. Should Fix: poll deck seeder copies the quiz one |
