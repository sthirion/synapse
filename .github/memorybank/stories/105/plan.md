# Story Plan: 105 — Show leaderboard and podium

## Branch

`feature/105-show-leaderboard-and-podium`

## Role

--auto — set from the command flag

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 104` — restored when the whole run (104 105 106) ends

## Context

`.github/memorybank/stories/105/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Frontend (`apps/web`): the story is marked `[frontend]`; the server side was delivered by #104.

## Summary

Leaderboard and podium on the big screen, host buttons on presenter view and remote, and total and rank on the phone.

## Acceptance Criteria

The approved AC-1 to AC-8 in `context.md`, copied verbatim into `requirements.md` by phase 1.

## Assumptions

The nine assumptions in `requirements.md`. Key ones: the server sends at most 3 podium entries, but the layout must fit 5 (E2E injects via `tapLiveSocket(...).emit('standings', ...)`); `standings` events carry no slide id, so the web links them to the last readable `state`; total and rank stand beside the #103 result, outside its live region; "Showing the ..." host text is not announced.

Open questions: none.

Watch out: `.quiz-result` is a `role="status"` region and `e2e/quiz-live.spec.ts` selects `.quiz-result p`, so the standing announcement needs its own always-mounted region; a `state` that only changes blank, banner or lock keeps the entries; key the standings buttons so a reused element does not keep focus under a new meaning; `tapLiveSocket` cannot be combined with `watchCommandAcks`.

Requirements gate Should Fix: add a focus row for a focused "Hide leaderboard" when another device switches to podium (target "Hide podium"). For E2E: bounding-box checks (podium ranks 1,2,3 and 1,1,3; move buttons unmoved), axe light and dark on the presenter keyboard flow, and contrast of "Waiting for the standings..." and "No participants to show." in both themes.

## Implementation Notes

### Frontend

- `apps/web/src/components/bigscreen/`, `components/live/`, `hooks/useLiveSession.ts`, translations
- API calls: socket `control` `showStandings`; `state.standings`, `state.allowedStandings`, `standings` events (shared schemas)

## Test Strategy

- Unit tests: component and hook tests with mocked socket and fetch
- E2E tests: as the Test Awareness Matrix decides (quiz journeys are #106)

## Requirements (from phase 1)

- AC-1 Leaderboard on big screen; AC-2 Podium; AC-3 Blank, changes, missing entries; AC-4 Host buttons; AC-5 Refused commands and focus; AC-6 Total and rank on phone; AC-7 Announcements; AC-8 Structure, texts, size, contrast; Authorization and validation
- Test Awareness Matrix Required: frontend unit, E2E (narrow), accessibility, i18n, authorization (unit), security (unit)
- Tracker update: Not needed

## Agent Sequence

1. `requirements` (Approved AC mode), gated by `requirements-review`
2. `code-frontend`, gated by `code-review` and `test-review`
3. `test-e2e`, gated by `test-review` and `code-review`
4. `pr-create`, CI, merge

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
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix: focus row and E2E layout/contrast checks, passed on |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: no standings test on the host big screen window |
| implementation | 1 | 3 | REFINE | @code-review | Must Fix: AC-7 announcement can be skipped when moving between revealed slides |
| implementation | 2 | 4 | APPROVE | @code-review | Consider: a leave-and-return within one render would stay silent |
| implementation | 2 | 4 | APPROVE | @test-review (unit) | Should Fix: AC-4 test does not assert the current slide still shows |
| tests | 1 | 4 | APPROVE | @test-review (E2E) | Should Fix: phone total matcher accepts 0 points and the verdict is not asserted |
| tests | 1 | 3 | REFINE | @code-review (test code) | Must Fix: podium test measures boxes before the new ranks render |
| tests | 2 | 5 | APPROVE | @test-review (E2E) | All findings addressed |
| tests | 2 | 4 | APPROVE | @code-review (test code) | Consider: luminance code repeated in two in-page helpers |
