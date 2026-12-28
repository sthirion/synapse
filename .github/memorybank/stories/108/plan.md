# Story Plan: 108 — Vote in a poll and see the results live

## Branch

`feature/108-poll-voting-live-results`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 108` — restored when the whole run ends

## Context

`.github/memorybank/stories/108/context.md` (snapshot; do not edit). Refined AC live in `requirements.md`.

## Scope

Full-stack. Product code is the web client; the server engine is unchanged and gets integration tests.

## Summary

Participants vote in a live poll from their phone, and the big screen, display link and presenter view show the results.

## Acceptance Criteria

The approved AC-1 to AC-15 of issue 108 (refined and marked 2026-12-26). Full text in `context.md`.

## Assumptions

- The AC are approved and are not to be reworded.

## Implementation Notes

### Backend

- No engine change expected; integration tests in `apps/server/src/live/*.spec.ts`

### Frontend

- `apps/web/src/slides/poll/`; result bars shared with quiz
- Do the AC-14 static big-screen fit check first
- From the #107 code review: move neutral helpers (`quizQuestion`, `quizOptions`, `QuizPreview`) and shared issue codes to a choices module where it helps; `letteredOptions` stops at 6

## Test Strategy

- Unit tests: phone voting states, result views, unreadable values
- Integration tests: votes, disclosure, removal, restart, standings on polls
- E2E tests: voting, results, hidden results, size and accessibility

## Requirements (from phase 1)

- Acceptance criteria: AC-1 to AC-15, verbatim from the issue
- Test Awareness Matrix: all 8 categories Required
- Tracker update: Not needed
- Open questions (non-blocking, verbatim from phase 1): OQ-1 (AC-15): change `displayConfig` and its #107 test so a missing or non-boolean `hideResults` hides results; saving still defaults to `false`. OQ-2 (AC-5): the presenter view and remote also say "Voting is open" and "Voting is closed" for polls.

Full text: `requirements.md` in this folder. Keep only this summary here.

Review Should Fix items: "sent once" means once per activation, the existing ack-timeout repeat stays; `packages/shared/src/slides/poll.ts` and its test are in scope; AC-15 last bullet means an old page shows "This page is out of date" (existing tests); cover the alert that stays while a `state` holds the old vote, a failed first vote, closed without a vote; check that a removal lowers the shown numbers, also on phones in `results`. #107 AC-8 says nothing about `hideResults` or host phase texts, which settles the reviewer's question.

## Agent Sequence

1. `@requirements` → `@requirements-review`
2. `@code-frontend` → `@code-review` + `@test-review`
3. `@test-api` + `@test-e2e` → `@test-review` + `@code-review`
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

| Phase | Attempt | Rating | Verdict | Reviewer | Notes |
| --- | --- | --- | --- | --- | --- |
| requirements | 1 | 4 | APPROVE | @requirements-review | Confidence MEDIUM. Should Fix items listed above |
| implementation | 1 | 4 | APPROVE | @code-review | Should Fix: unreadable stored vote test is weak |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: poll i18n and number format untested; selection restore on remount while sending untested |
| implementation | 2 | 4 | APPROVE | @code-review | Consider: split one big-screen test; move quiz helpers to choices |
| implementation | 2 | 5 | APPROVE | @test-review (unit) | All findings addressed |
| tests | 1 | 4 | APPROVE | @test-review (int/E2E) | Confidence MEDIUM. Should Fix (add in #109): E2E leave and return before reveal (AC-9) and after reveal (AC-7); contrast check on the presenter view (AC-14) |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Should Fix (add in #109): expectMarked should require the name to end with Your vote; poll-live duplicates poll-views exports |
