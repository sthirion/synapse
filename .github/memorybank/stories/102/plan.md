# Story Plan: 102 — Author a quiz question slide

## Branch

`feature/102-author-quiz-question-slide`

## Role

--auto (the user typed `--full` with a list; they chose `--auto` when asked)

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 102` — restored when the whole run ends

## Context

`.github/memorybank/stories/102/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Full-stack (`packages/shared`, `apps/server`, `apps/web`, `e2e`)

## Summary

The `quiz` slide type with its editor, previews, live definition and basic (read-only) live views. Answering from the phone comes in #103.

## Acceptance Criteria

Approved in the tracker (AC-1 to AC-11); copied verbatim into `requirements.md`.

## Assumptions

- The "Readiness issues" table was missing from the approved AC; the run stopped, the user approved the table (2026-12-27), it was added to AC-4 in the tracker and the story re-marked refined, and the run resumed.
- Further assumptions: see `requirements.md`. Open questions: none.

## Requirements (from phase 1)

- AC-1 Add a quiz slide
- AC-2 Only valid configs are stored
- AC-3 Edit the question, options and time limit
- AC-4 Readiness (with the Readiness issues table)
- AC-5 Copy, duplicate and reorder
- AC-6 Previews
- AC-7 What each role receives
- AC-8 Answers that do not fit are refused
- AC-9 Scoring and feedback
- AC-10 Basic live views
- AC-11 Texts and existing behavior
- Required matrix: backend unit, frontend unit, API integration, E2E, accessibility, i18n, authorization, security
- Tracker update: Needed — Applied
- Implementer notes: #101 labels an unsaved `config.title` "Unsaved title of slide n", and `registry.test.ts` rejects a `title` rule with own labels (ASSUMPTION-14: additive label member on the editor module); reset an invalid time-limit entry explicitly (`SlideEditor` is keyed by slide id); no `crypto.randomUUID` in `defaultConfig()` on plain http; server fixture type `quiz` is used in 7 test files and gets another name

## Implementation Notes

### Backend

- `packages/shared/src/slides/quiz.ts`, server slide registry: validation, readiness, role configs, answer check, scoring, feedback (uses #100)
- The server fixture type `quiz` gets another name

### Frontend

- `apps/web/src/slides/quiz/`: editor (uses #101), previews, basic live views; option rows a separate component (polls reuse it)

## Test Strategy

- Unit tests: config schema, readiness, role configs, scoring, editor, views
- Integration tests: API validation and authorization, copy/duplicate, live role messages, answers
- E2E tests: host authors a quiz slide, presents it; phone, big screen, display

## Agent Sequence

1. `@requirements` (Approved AC mode), gate `@requirements-review`
2. `@code-backend` then `@code-frontend`, gate `@code-review` + `@test-review`
3. `@test-api` + `@test-e2e`, gate `@test-review` + `@code-review`
4. `@pr-create`, CI, merge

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

| Phase          | Attempt | Rating | Verdict | Reviewer             | Notes |
| -------------- | ------- | ------ | ------- | -------------------- | ----- |
| requirements   | 1       | 4      | APPROVE | @requirements-review | Should Fix (scenario gaps, pass to test agents): AC-7 reconnect and return, display results, zero answers; AC-10 big-screen image and remote title; AC-6 long text scrolls; AC-11 traceability |
| implementation | 1       | 4      | APPROVE | @code-review         | unit 401, integration 2382, frontend 1858 passed; lint, audit PASS |
| implementation | 1       | 3      | REFINE  | @test-review (unit)  | Must Fix: unchanged question not asserted absent from unsaved texts |
| implementation | 2       | 4      | APPROVE | @test-review (unit)  | Should Fix: phone in-session test does not check the question; time limit field issue branch untested |
| implementation | 2       | 4      | APPROVE | @code-review         | frontend impacted 1858 passed |
| tests          | 1       | 4      | APPROVE | @test-review (int/E2E) | Should Fix: E2E closed and results phases do not assert the phase was reached (quiz-authoring.spec.ts) |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | Should Fix: duplicated session helpers in quiz-authoring.spec.ts, one very long E2E test, not keyboard-only as titled, weak log control in presentation-quiz.spec.ts |
