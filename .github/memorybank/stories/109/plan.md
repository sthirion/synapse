# Story Plan: 109 — Poll journeys and docs

## Branch

`feature/109-poll-journeys-docs`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 108` — restored when the whole run ends

## Context

`.github/memorybank/stories/109/context.md` (snapshot; do not edit). Refined AC live in `requirements.md`.

## Scope

Frontend only (E2E tests) plus docs (`README.md`, `.github/memorybank/decisions.md`). No app code is expected.

## Summary

End-to-end journeys prove polls with three participants, and the README and decision log describe them.

## Acceptance Criteria

The approved AC-1 to AC-5 of issue 109 (refined and marked 2026-12-26). Full text in `context.md`.

## Assumptions

- The AC are approved and are not to be reworded.

## Implementation Notes

- Docs: `README.md`, `.github/memorybank/decisions.md` (AC-5)
- E2E: `e2e/`; add only what is missing
- Carried over from the #108 reviews: E2E leave and return before the reveal (AC-9 of #108) and after it (AC-7 of #108); contrast check on the presenter view; `expectMarked` should require the name to end with "Your vote" (`e2e/support/poll-views.ts`); `poll-live.spec.ts` duplicates `PRESENTER` and `openPoll` from `poll-views.ts`

## Test Strategy

- Unit tests: none (no app code)
- Integration tests: none
- E2E tests: authoring and running journeys, hidden results, reload and lost connection, size and accessibility

## Requirements (from phase 1)

- Acceptance criteria: AC-1 to AC-5, verbatim from the issue
- Test Awareness Matrix: Required E2E, Accessibility, Responsive layout, Security
- Tracker update: Not needed
- Open questions (non-blocking): OQ-1: add one "Unreleased" line for polls to `CHANGELOG.md` (yes). OQ-2: restart E2E for polls: add one, as the reviewer recommends, because the README asks for it for each type with answers (a README convention, not part of AC-3)

Full text: `requirements.md` in this folder. Keep only this summary here.

Review Should Fix: one poll restart E2E with `ownServer` like `quiz-restart.spec.ts`; check phones show no results while poll 2 is open with votes too; hidden-results check must cover the whole page.

## Agent Sequence

1. `@requirements` → `@requirements-review`
2. Docs (`general-purpose`)
3. `@test-e2e` → `@test-review` + `@code-review` (test code and docs)
4. `@pr-create`, CI, merge

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (docs)
[x] Code reviewed (app code)
[x] E2E tests written
[x] Code reviewed (test code)
[ ] PR ready

## Review Gate Status

| Phase | Attempt | Rating | Verdict | Reviewer | Notes |
| --- | --- | --- | --- | --- | --- |
| requirements | 1 | 4 | APPROVE | @requirements-review | Confidence MEDIUM. Should Fix items listed above |
| tests | 1 | 4 | APPROVE | @test-review (int/E2E) | Should Fix: prove the offline tap is never sent later; check label attributes for counts |
| tests | 1 | 3 | REFINE | @code-review (test code and docs) | Must Fix: false sentence in decisions.md about result delivery. Should Fix: removed participants; duplicated closedText |
| tests | 2 | 5 | APPROVE | @test-review (int/E2E) | All findings addressed |
| tests | 2 | 4 | APPROVE | @code-review (test code and docs) | Consider: wrap a long line in decisions.md; comment on expectHidden; shared press helper |
