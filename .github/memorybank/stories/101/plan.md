# Story Plan: 101 — Slide editor saves structured values

## Branch

`feature/101-editor-saves-structured-values`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 100` — restored when the whole `--auto` run ends

## Context

`.github/memorybank/stories/101/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Frontend (`apps/web`)

## Summary

Widens the slide editor contract so panels can save lists, objects, numbers and booleans, with nested-field focus, limits, readiness issues, refusals and unsaved-text listing. Used later by quiz and poll slides.

## Acceptance Criteria

Approved in the tracker (AC-1 to AC-7); copied verbatim into `requirements.md`.

## Assumptions

- A-1 to A-11: see `requirements.md`. Notably: unsaved option texts are compared by option `id` (A-2); the slide type supplies the unsaved-text label (A-4); content fields keep showing readiness issues with "too long" (A-10); issues inside a list are hidden while that top-level field has unsaved changes (A-11).
- Open questions: none.

## Requirements (from phase 1)

- AC-1 Structured values are saved
- AC-2 A server answer does not overwrite nested edits
- AC-3 Length limits inside lists
- AC-4 Readiness issues at nested fields
- AC-5 A refused value shows at its field
- AC-6 Conflict and failed save
- AC-7 Content slides are unchanged
- Required matrix: frontend unit/component, E2E (content slides only), accessibility, i18n, role-based (existing tests unchanged), security; Recommended: manual screen reader check
- Tracker update: Not needed

## Implementation Notes

### Frontend

- `apps/web/src/slides/defineSlideEditor.ts`, `apps/web/src/components/editor/`
- `EditorPanelProps.onChange(name: string, value: unknown)`; no API change
- New texts go through i18n

## Test Strategy

- Unit tests: editor contract, save queue, limits, issues, refusals, conflict/failure lists
- E2E tests: content slides unchanged; structured-value behaviour needs a test type that the built app does not ship (to be judged in Phase 1)

## Agent Sequence

1. `@requirements` (Approved AC mode), gate `@requirements-review`
2. `@code-frontend`, gate `@code-review` + `@test-review`
3. `@test-e2e`, gate `@test-review` + `@code-review`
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

| Phase          | Attempt | Rating | Verdict | Reviewer             | Notes |
| -------------- | ------- | ------ | ------- | -------------------- | ----- |
| requirements   | 1       | 4      | APPROVE | @requirements-review | Should Fix (scenario gaps, stale nested issues) applied in one extra pass, not re-gated |
| implementation | 1       | 4      | APPROVE | @code-review         | frontend impacted 1779 passed; lint, audit PASS |
| implementation | 1       | 3      | REFINE  | @test-review (unit)  | Must Fix: 3 untested guards (non-text in unsavedTexts, undeclared/absent refusal path, content title too long with issue) |
| implementation | 2       | 5      | APPROVE | @test-review (unit)  | All findings addressed; 86 created tests passed |
| implementation | 2       | 4      | APPROVE | @code-review         | Confidence MEDIUM; Should Fix: two production files touched after attempt 1 (the break checks, restored by edit; build passed afterwards) |
| tests          | 1       | 4      | APPROVE | @test-review (E2E)   | Should Fix: accessibility spec repeats the conflict-dialog check of the journeys spec |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | No Must or Should Fix |
