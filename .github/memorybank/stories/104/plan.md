# Story Plan: 104 — Leaderboard and podium standings on the server

## Branch

`feature/104-leaderboard-podium-standings-server`

## Role

--auto — set from the command flag

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 104` — restored when the whole run (104 105 106) ends

## Context

`.github/memorybank/stories/104/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend (`apps/server`, `packages/shared`): the story is marked `[backend]`; the screens are #105.

## Summary

Server totals, ranking, the `showStandings` host command and the `standings` events, for any scored slide type.

## Acceptance Criteria

The approved AC-1 to AC-8 in `context.md`, copied verbatim into `requirements.md` by phase 1.

## Assumptions

1. A slide is scored when its live definition accepts responses and has `score`; an unreadable type is not scored.
2. `allowedStandings` is an array in the order `leaderboard`, `podium`; `[]` when neither is accepted (also in the lobby); never lists `hidden`.
3. With no active participants, `entries` is `[]`.
4. `standings` comes after `state`; its order relative to `feedback`, `results` and `counts` is not fixed.
5. Sends after remove/restore may be throttled within the 1 second; a delayed send uses the state at send time.
6. A missing stored `standings` parses as `hidden`, so no database migration.
7. One error line per command or connect with a failed query (`live_*_failed` events).
8. `state.standings` is in every role's view, also in the lobby.

Open questions: none.

Notes for implementers: web test fixtures (`apps/web/src/test/hostFixtures.ts`, `liveFixtures.ts`, `bigScreenFixtures.ts`) need the new strict-schema fields (no web behavior change); sort `nickname_key` in JavaScript with `<`; refuse `hidden` in the lobby before the already-set rule; `Slides.at()` can throw, so catch per slide.

Requirements gate Should Fix (approved clauses without a scenario; cover them straight from the AC): AC-5 return to revealed slide and late joiner total 0; AC-4 `null` score / `response_ms` count 0; AC-2 unreadable type excluded from totals and other commands work; AC-3 `next` on last slide keeps view without resending, and `hidden` when already hidden; AC-6 no `standings` on unscored/unrevealed slide, restore while hidden; AC-1 host connecting while shown; AC-7 new session stores `hidden`; AC-8 recovery by reconnect and connect while query fails.

## Implementation Notes

### Backend

- `apps/server/src/live/standings.ts` (new), `state-machine.ts`, `session-runtime.ts`, `packages/shared/src/live/`
- Authorization: existing `control` checks (host with `session.run`); participants and displays get `forbidden`
- Data: `state.standings`, `state.allowedStandings` (host only), `standings` event (staff and participant shapes)

## Test Strategy

- Unit tests: ranking, allowed views, state machine transitions
- Integration tests: command acks, event delivery per role, remove/restore, restart, failures, 500-player timing

## Requirements (from phase 1)

- AC-1 The host shows the leaderboard; AC-2 Podium for the last scored slide; AC-3 Hiding, navigation and refused commands; AC-4 Totals and ranks; AC-5 Participant's own standing; AC-6 Removing and restoring; AC-7 Restart and older sessions; AC-8 Speed and failures; Authorization, validation and logging
- Test Awareness Matrix Required: backend unit, frontend unit (fixtures only), API integration, authorization, security, performance
- Tracker update: Not needed

## Agent Sequence

1. `requirements` (Approved AC mode), gated by `requirements-review`
2. `code-backend`, gated by `code-review` and `test-review`
3. `test-api`, gated by `test-review` and `code-review`
4. `pr-create`, CI, merge

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (app code + unit tests)
[x] Code reviewed (app code)
[x] Integration tests written
[x] Code reviewed (test code)
[ ] PR ready

## Review Gate Status

| Phase | Attempt | Rating | Verdict | Reviewer | Notes |
| --- | --- | --- | --- | --- | --- |
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix: some approved clauses lack a scenario; passed to implementers |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: no test that standings exclude another session's participants |
| implementation | 1 | 2 | REFINE | @code-review | Must Fix: inline host view in useLiveSession.test.tsx misses allowedStandings |
| implementation | 2 | 4 | APPROVE | @code-review | Should Fix: run integration --scope created for edited specs in test phase. Consider: 500 reconnects run 500 totals queries |
| implementation | 2 | 4 | APPROVE | @test-review (unit) | Should Fix: tie-break test cannot tell nickname from nickname_key |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Should Fix: unscored-slide setup at socket-standings.spec.ts:508 ignores a refused command |
| tests | 1 | 3 | REFINE | @test-review (int) | Must Fix: no revealed-but-unscored slide case |
| tests | 2 | 5 | APPROVE | @test-review (int) | All findings addressed |
| tests | 2 | 4 | APPROVE | @code-review (test code) | Consider: message-limit test discards the 20 acks |
