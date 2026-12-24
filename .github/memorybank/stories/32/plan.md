# Story Plan: 32 — Web presentation editor

## Branch

`feature/32-web-presentation-editor`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 31` — restored when the whole run ends

## Context

`.github/memorybank/stories/32/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Frontend (`[frontend]` in the story)

## Summary

An editor where hosts add, edit, reorder and preview slides that save themselves, with conflict handling and images with alt text.

## Acceptance Criteria

The approved AC in `context.md`; copied verbatim into `requirements.md` by phase 1.

## Assumptions

Filled by phase 1.

## Implementation Notes

### Frontend

- Slide editor registry and `content` module; editor page (slide list with dnd-kit reordering and Move buttons, slide editor, Big screen and Phone previews); save queue with status and conflict dialog; image field with alt text
- Builds on story 31 (merged): `services/presentations.ts`, `presentationErrors.ts`, query keys, `api.ts` `ifMatch`/`retryAfterSeconds`

## Test Strategy

- Unit tests: components, save queue, registry, with mocked `fetch`
- E2E tests: editor journeys with axe-core against the real server

## Requirements (from phase 1)

- Acceptance criteria: AC-1 Slide editor registry, AC-2 Open the editor, AC-3 Read-only mode, AC-4 Queue: debounce and merge, AC-5 Queue: order and versions, AC-6 Reconciling responses, AC-7 Failures that retry, AC-8 Failures that stop the queue, AC-9 Conflict dialog, AC-10 Leaving with unsaved changes, AC-11 Presentation title, AC-12 Slide list, AC-13 Reordering, AC-14 Content panel and issues, AC-15 Speaker notes, AC-16 Image field, AC-17 Previews, AC-18 Accessibility and i18n, AC-19 Client functions and dependencies
- Test Awareness Matrix: frontend unit, E2E (small set), accessibility, i18n, role-based, security
- Tracker update: Not needed

Full text: `requirements.md` in this folder. Keep only this summary here.

Open questions (all non-blocking), assumed: dnd-kit docs checked by the implementer; small E2E set here (keyboard journey, 767/768 px, conflict, upload, viewer), journeys stay in #33; control characters are sent as the AC say; signing out does not ask.

Implementer notes: editor query reads from the server with retries and refetch-on-focus/reconnect off; do not key the editor on access `epoch`; navigation blocker must let the 401 redirect through and ignore hash changes; only a rejected `fetch` is retried; conflict dialog is not `ConfirmDialog`; jsdom needs a `matchMedia` stand-in; `e2e/library.spec.ts` opens the editor route and must still pass.

## Agent Sequence

1. `@requirements` (Approved AC mode), `@requirements-review`
2. `@code-frontend`, `@code-review` + `@test-review`
3. `@test-e2e`, `@test-review` + `@code-review`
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

| Phase | Attempt | Rating | Verdict | Reviewer | Notes |
| --- | --- | --- | --- | --- | --- |
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix (scenario gaps, passed on): unit cases for AC-2 invalidation on leave, AC-6 deleted slide response, AC-11 120/121 boundary and trimming, AC-12 Duplicate, AC-16 all upload errors; E2E: axe in edit and read-only mode, one pointer drag |
| implementation | 1 | 3 | REFINE | @code-review | Must Fix: delete dialog survives Reload; alt blur can write old alt text to a replaced image; duplicate numbering of unsaved texts. Noted: AC-12 new slide is not focused if the host moved focus (deliberate) |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: title/body/alt limits untested with real registry; window online event; slide_limit_reached alert |
| implementation | 2 | 4 | APPROVE | @code-review | All fixed. Should Fix: initial selection follows slides[0] after a move (fixed afterwards, not re-gated) |
| implementation | 2 | 4 | APPROVE | @test-review (unit) | Should Fix: rename 428 title message; focused config field kept over a differing answer |
| implementation | 3 | — | REFINE | @test-e2e (defects) | Image upload posts to a route that does not exist (AC-16); drag pick-up never announced (AC-13). Fix sent to @code-frontend; reviewed in the tests gate |
| tests | 1 | 4 | APPROVE | @test-review (E2E) | Should Fix: writesOf misses upload paths (editor.spec.ts:35); narrowing flush timing; no real-browser axe on conflict dialog or attached image |
| tests | 1 | 4 | APPROVE | @code-review (test code + the two app fixes) | Both fixes match the server. Should Fix: writesOf blind spot |
