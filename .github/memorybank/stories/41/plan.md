# Story Plan: 41 — Web big screen and display link

## Branch

`feature/41-web-big-screen-display-link`

## Role

--auto

## Set-aside changes

original branch `test/live-image-route-gaps`, stash `adlc: set aside for story 39` — restored when the whole run ends

## Context

`.github/memorybank/stories/41/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Frontend (scope line of the story)

## Summary

A big-screen view with join code, QR code, lobby, slides, results, countdown and blank mode, at `/w/:workspaceId/s/:sessionId/screen` for the host and `/display/:token` for venue PCs.

## Acceptance Criteria

The approved AC in `context.md`, copied verbatim into `requirements.md`.

## Assumptions

11 in `requirements.md`. Main ones: "out of date" replaces the whole screen; the full-screen button shows on every state; the host page's sign-in check also needs one `h1` and 32 px text; AC-9's "until #38" wording is outdated, the image failure rules stay. No open questions.

## Implementation Notes

### Frontend

- Code in `apps/web`; strings in `i18n/en.ts`; types from `@synapse/shared`
- Reuse `useLiveSession`, the live view registry, `Countdown` (`announce={false}`), `HeadingScreen`, `ConnectionBanners` (#39, #40, merged)
- #40 already links to the screen route ("Open big screen (new window)") and copies display links

## Test Strategy

- Unit tests: pages, banner, lobby, views, blank mode, display link states
- E2E tests: host screen and display link journeys, layout and contrast (journeys with several devices are in #42)

## Requirements (from phase 1)

- AC-1 Host page; AC-2 Display link; AC-3 Link replaced or session ended; AC-4 Join area; AC-5 Lobby; AC-6 Slides and results; AC-7 Countdown; AC-8 Blank; AC-9 Images; AC-10 Sizes and contrast; AC-11 Everything fits; AC-12 Full screen; AC-13 Connection, structure and texts
- Test Awareness Matrix (Required): frontend unit, E2E, accessibility, i18n, authorization, security
- Implementer notes: add `qrcode` and `@types/qrcode`, then audit; routes outside `Layout` and `WorkspaceLayout`; `HostSession` and `useSessionAnnouncement` cannot be reused; check the live view exists before `registry.live()`; `content` `BigScreen` needs image fallback and big-screen sizes; fixed light colors on the blank screen. E2E: `presenter.spec.ts:549` expects "Page not found" and must change
- Tracker update: Not needed

Full text: `requirements.md` in this folder. Keep only this summary here.

## Agent Sequence

1. `@requirements` (Approved AC mode), gate `@requirements-review`
2. `@code-frontend`, gate `@code-review` + `@test-review`
3. `@test-e2e`, gate `@test-review` + `@code-review`
4. `@pr-create`, then CI and merge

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
| requirements | 1 | 4 | APPROVE | @requirements-review | Add: full screen kept across changes; 16 px floor for full-screen button, refusal alert, "Reconnecting..."; all four viewports incl. 1024x768; focus on black 3:1 in both themes; unit cases for handshake `session_ended`, host refused on reconnect, alert cleared on next attempt |
| implementation | 1 | 4 | APPROVE | @code-review | Should Fix: slide view remounts on every reconnect; "Reconnecting..." can cover slide text without full-screen support; unused `signal`; blank case parameter |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: two tests (display config not reduced twice; view without definition) pass with their branch removed |
| implementation | 2 | 4 | APPROVE | @code-review | All findings fixed. Consider: `imageRetry` also on audience props; unused `.bigscreen:focus` rule; "slide" test case naming |
| implementation | 2 | 4 | APPROVE | @test-review (unit) | Should Fix: no test for blank while in the lobby |
| tests | 1 | 4 | APPROVE | @test-review (E2E) | Should Fix: lobby title check hides the clamp; focus-refetch step does nothing; countdown fit. Lobby title clamp is not an AC defect; `h1` with an alert span is optional to change |
| tests | 1 | 3 | REFINE | @code-review (test code) | Must Fix: body-line checks under a 150-character title depend on the machine's font and would likely fail on Linux |
| tests | 2 | 4 | APPROVE | @code-review (test code) | Font dependence fixed. Should Fix: `session.close()` skipped on failure in one test |
| tests | 2 | 3 | REFINE | @test-review (E2E) | Must Fix: nothing fails if the 150-character slide title stops wrapping |
| tests | 3 | 4 | APPROVE | @code-review (test code) | Consider: `session?.close()` if session setup throws |
| tests | 3 | 5 | APPROVE | @test-review (E2E) | All findings closed |
