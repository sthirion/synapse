# Story Plan: 40 — Web presenter view and phone remote

## Branch

`feature/40-web-presenter-view-remote`

## Role

--auto

## Set-aside changes

original branch `test/live-image-route-gaps`, stash `adlc: set aside for story 39` — restored when the whole run ends

## Context

`.github/memorybank/stories/40/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Frontend (scope line of the story; consumes host session routes and the `/live` socket already on `main`)

## Summary

Hosts start a session with "Present" from the library or editor, see an "Active sessions" strip, and run the session from a presenter view on the laptop and a remote on the phone.

## Acceptance Criteria

The approved AC in `context.md`, copied verbatim into `requirements.md`.

## Assumptions

13 in `requirements.md`. Main ones: "End session" uses HTTP; a failed image upload counts as refused saving; the presentation title is the only `h1` and may be visually hidden; "out of date" banner reused from #39; countdown keeps its own live region. No open questions.

## Implementation Notes

### Frontend

- Code in `apps/web`; strings in `i18n/en.ts`; types from `@synapse/shared`
- Reuse `useLiveSession('host', sessionId)` (returns `participants`, `counts`, `emitControl`), the live view registry and `Countdown` from #39 (merged)
- The big screen page is #41 (not built here)
- From the #39 review: a late ack for an older answer can show the previous answer (participant side only)

## Test Strategy

- Unit tests: pages, buttons, strip, commands and their failures, keyboard shortcuts
- E2E tests: "Present", dialogs, strip, `?slide=`, the 1024 px boundary, keyboard-only use, and layout, contrast and keyboard of the presenter and remote pages (real session, socket tap or `page.route`; extend `e2e/support/live.ts`). Journeys with several devices are in #42

## Requirements (from phase 1)

- AC-1 "Present", AC-2 unsaved changes, AC-3 slides not ready, AC-4 already running, AC-5 "Active sessions" strip, AC-6 open presenter/remote, AC-7 contents, AC-8 participant list, AC-9 slide moves, AC-10 answers and big-screen controls, AC-11 keyboard and clicker, AC-12 display link, AC-13 end session, AC-14 refused or lost commands, AC-15 phone remote, AC-16 narrow screen, AC-17 accessibility, frame and texts
- Test Awareness Matrix (Required): frontend unit, E2E, accessibility, i18n, authorization, security
- Implementer notes N-1 to N-17 in `requirements.md` (hook must expose the `ended` reason and needs a remount for "Try again"; announcer is participant-only; stale `counts` after a slide change; `report()` access notice on `403`; hide workspace frame; wait for image upload before "Present"; strip breaks some existing e2e mocks and Tab order)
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
| requirements | 1 | 4 | APPROVE | @requirements-review | Unit cases to add: unreadable active list, link create failure, cancel end, `forbidden` and `session_ended` command rows. E2E: big screen window reuse, no page scroll on Page Down/arrows, keyboard-only and dialog focus, remote connecting and last-slide states |
| implementation | 1 | 4 | APPROVE | @code-review | Should Fix: focus lost after "Start" and "Show presenter view anyway"; slide choice cleared when nothing moved; fake timers leak; two test names; unused export |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: start `401`/`workspace_not_found`; results of another slide; countdown and out-of-date on host pages; answer buttons per phase; `workspace_not_found` in a dialog; B while blank |
| implementation | 2 | 4 | APPROVE | @code-review | All findings fixed. Should Fix: focus not moved after a successful "Try again" in `HostSession`; one test name says "once" without proving it |
| implementation | 2 | 4 | APPROVE | @test-review (unit) | Should Fix: lobby absence of other controls; `ended` reason `host`; closed/results texts on host pages; `401` and double confirm on "End session" |
| tests | 1 | 4 | APPROVE | @test-review (E2E) | All three Should Fix items fixed afterwards |
| tests | 1 | 4 | APPROVE | @code-review (test code) | All five Should Fix items fixed afterwards; 61 passed x3; full suite 628 passed before the fixes |
