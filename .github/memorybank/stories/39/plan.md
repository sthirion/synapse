# Story Plan: 39 — Web join and audience

## Branch

`feature/39-web-join-and-audience`

## Role

--auto

## Set-aside changes

original branch `test/live-image-route-gaps`, stash `adlc: set aside for story 39` — restored when the whole run ends

## Context

`.github/memorybank/stories/39/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Frontend (scope line of the story; consumes live routes and the `/live` socket already on `main`)

## Summary

Participants join a live session from a phone with a code, link or QR code and follow it there: `useLiveSession`, the live view registry, the `content` live views, the countdown, and the pages `/join`, `/j/:code`, `/live/:sessionId`.

## Acceptance Criteria

The approved AC-1 to AC-15 in `context.md`, copied verbatim into `requirements.md`.

## Assumptions

See `requirements.md` (10 assumptions). Main ones: nickname error order is empty, too long, control characters (1); cookie lost while locked or full shows the AC-4 notice above the AC-2 message (3); title stays the `h1` during a slide and may be visually hidden (4); `not_connected` wins over `answers_closed` (7); `/live/:sessionId` layout and contrast checked in E2E here (10). No open questions.

## Implementation Notes

### Frontend

- Code in `apps/web`; strings in `i18n/en.ts`; API and socket types from `@synapse/shared`
- Check client URLs and socket events against `apps/server` (mocked `fetch` can hide a wrong URL)

## Test Strategy

- Unit tests: hook, registry, pages, countdown, announcements
- E2E tests: update the existing `/join` journeys; join pages with live routes mocked in the browser; layout and contrast of `/live/:sessionId` states on the real server (ASSUMPTION-10, `e2e` may need `socket.io-client`)

## Requirements (from phase 1)

- AC-1 Enter a code; AC-2 Look up the code; AC-3 Join with a nickname; AC-4 Return to a joined session; AC-5 Live connection; AC-6 Reconnect; AC-7 Answers and commands; AC-8 Live view registry and `content` views; AC-9 Lobby and slides; AC-10 Answer states, results and feedback; AC-11 Countdown; AC-12 Removed and ended; AC-13 Announcements; AC-14 Small screens, accessibility and texts; AC-15 Development setup
- Test Awareness Matrix (Required): frontend unit, E2E, accessibility, i18n, authorization, security. Backend unit and API integration not applicable
- Notes for implementation: one `/live` handshake per connection (new connection after every server `connect_error`); `unavailable` counts as a drop; add `socket.io-client` to `apps/web`; `JoinPage.test.tsx`, `vite.config.test.ts`, `e2e/journeys.spec.ts` must change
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
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix: E2E row misses some AC-14 states (connecting, reconnecting, not joined, out of date, 429, network, AC-4 notice); say how countdown and answer states get contrast/320 px checks (mocked socket); unit tests must cover all AC-2/AC-3 table rows, 30 s hidden, online/visible retry, focus on replaced heading, restored participant |
| implementation | 1 | 4 | APPROVE | @code-review | Should Fix: superseded answer retry can overwrite a newer one; focus lost on Try again and on join session_not_found |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: no test for a valid host/display state; no test for an ack arriving after the slide changed |
| implementation | 2 | 4 | APPROVE | @code-review | All findings fixed. Consider: before the first answering slide type, a late ack for A after a refused B shows the older answer until the next state |
| implementation | 2 | 4 | APPROVE | @test-review (unit) | Should Fix: assert `sending` stays true when an older answer settles; `Audience` receives `image`; `not_current_slide` after the new state |
| tests | 1 | 4 | APPROVE | @test-review (E2E) | Both Should Fix items fixed afterwards (hidden-announcer assertion, malformed code sends no request); 63 passed x3 |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Consider: class locators for banner and countdown, short countdown window |
