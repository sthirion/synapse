# Story Plan: 103 — Answer and reveal a quiz question live

## Branch

`feature/103-answer-reveal-quiz-live`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 102` — restored when the whole `--auto` run ends

## Context

`.github/memorybank/stories/103/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Frontend (`apps/web`, `e2e`)

## Summary

Quiz answering and reveal on phone, big screen, display link, presenter view and remote.

## Acceptance Criteria

Approved in the tracker (AC-1 to AC-10); copied verbatim into `requirements.md`.

## Assumptions

- 14 assumptions in `requirements.md`. Open questions: none.

## Requirements (from phase 1)

- AC-1 Answer a question with one correct option
- AC-2 Answer a question with several correct options
- AC-3 The answer is confirmed and final
- AC-4 An earlier slide does not block the current one
- AC-5 Countdown
- AC-6 Big screen
- AC-7 Reveal on the phone
- AC-8 Presenter view and remote
- AC-9 Letters, shapes, size and layout
- AC-10 Keyboard, screen reader, texts and robustness
- Required matrix: frontend unit, E2E, accessibility, i18n, security
- Tracker update: Not needed

## Implementation Notes

### Frontend

- `apps/web/src/slides/quiz/`: live views with answering (`respond` with `{ optionIds }`), results and feedback
- Uses the live definition from #102 and the late-ack fix from #98
- No server change expected

## Test Strategy

- Unit tests: phone states, answering, reveal, big screen, presenter, remote
- E2E tests: a live quiz round across phone, big screen, display link, presenter and remote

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
| requirements   | 1       | 4      | APPROVE | @requirements-review | Should Fix (BDD gaps, cover as tests): AC-1/2/8/10 component cases; AC-9 and keyboard in E2E |
| implementation | 1       | 3      | REFINE  | @code-review         | Must Fix: result hidden at reveal after already_answered (AC-7) |
| implementation | 1       | 3      | REFINE  | @test-review (unit)  | Must Fix: same defect untested; pending/refused guards and per-slide refused lock untested |
| implementation | 2       | 4      | APPROVE | @code-review         | Defect fixed; impacted 1681, created 348 passed. Consider: accepted can override a stored answer |
| implementation | 2       | 3      | REFINE  | @test-review (unit)  | Must Fix: no test proves the late already_answered guard in respond |
| implementation | 3       | 5      | APPROVE | @code-review         | Impacted 1681, created 350, lint passed |
| implementation | 3       | 3      | REFINE  | @test-review (unit)  | Retries used up, run stopped. Must Fix: no test deselects a checkbox (AC-2, QuizSlideViews.tsx:133-134). Should Fix: invalid_ack half of unreplied untested (useLiveSession.ts:324); pseudo-language test covers the quiz only on the phone |
| implementation | 4       | 4      | APPROVE | @test-review (unit)  | Attempt approved by the user. Deselect test added. Should Fix from attempt 3 still open (invalid_ack case, pseudo-language on host views) |
| tests          | 1       | 4      | APPROVE | @test-review (int/E2E) | Product defect found by E2E (label mismatch) fixed. Should Fix: no console-error watch on host pages; 320 px reveal not checked with both marks or several answers; 3:1 not measured on all views |
| tests          | 1       | 3      | REFINE  | @code-review (test code) | Must Fix: single-answer button about 40 px high (AC-9 needs 44); E2E measures the row, not the button |
| tests          | 2       | 4      | APPROVE | @test-review (int/E2E) | Should Fix: 3:1 not measured on presenter and remote |
| tests          | 2       | 4      | APPROVE | @code-review (test code) | Both Must Fix closed; impacted 1681, lint passed. Should Fix: duplicated contrast helper in quiz-live.spec.ts; one long round test |
