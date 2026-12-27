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

- **Run stopped 2026-12-27 at Phase 1, blocking open question:** AC-4 refers to a "Readiness issues" table that is not in the approved AC in the tracker. It exists under "Contract" in the local refinement (`.github/scratch/refine/102/requirements.md`). `requirements.md` here is written on that table; the user has to confirm it. Requirements are not yet reviewed by `@requirements-review`.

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
[ ] Requirements clear
[ ] Tracker story updated (or confirmed not needed)
[ ] Implementation complete (app code + unit tests)
[ ] Code reviewed (app code)
[ ] Integration tests written
[ ] E2E tests written
[ ] Code reviewed (test code)
[ ] PR ready

## Review Gate Status

| Phase          | Attempt | Rating | Verdict | Reviewer             | Notes |
| -------------- | ------- | ------ | ------- | -------------------- | ----- |
| requirements   | 1       | —      | —       | @requirements-review |       |
