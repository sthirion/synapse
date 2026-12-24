# Story Plan: 36 — Real-time connection and host controls

## Branch

`feature/36-realtime-connection-host-controls`

## Role

--auto — typed by the command

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 36` — restored when the whole run ends

## Context

`.github/memorybank/stories/36/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend — Socket.IO server, session runtime and host controls (`apps/server`, `packages/shared` contract from #34 where needed). No web changes.

## Summary

Attaches Socket.IO (`/live` namespace) to the Hono server with authenticated handshake per role, rooms, role views, a persisted session state machine with `seq`, and every host control.

## Acceptance Criteria

AC-1 to AC-17 in `context.md`, approved and copied verbatim into `requirements.md`.

## Assumptions

- Specs in `.github/memorybank/features/live-session-engine/` (local, gitignored) describe the design; the approved AC win on conflict.

## Implementation Notes

### Backend

- Commands run to completion without `await` between check and change. Role views are built only in `views.ts`.
- Authorization: host socket needs session host, membership and `session.run`; participant and display cookies per session.
- Run a security review of the socket server (story note).

## Test Strategy

- Unit tests: state machine, views, rate limit, origin rule.
- Integration tests: real socket clients against a started server for handshake, controls, events, endings.
- E2E tests: none (backend scope; #42 covers journeys).

## Requirements (from phase 1)

- Acceptance criteria: AC-1 One server; AC-2 Origin; AC-3 Handshake per role; AC-4 Changes during handshake; AC-5 Role views; AC-6 Who may control; AC-7 Order of a change; AC-8 Start and navigate; AC-9 Phases; AC-10 Time limit; AC-11 Join lock, banner, blank, remove, restore; AC-12 Participant list; AC-13 End; AC-14 New display link; AC-15 Workspace or account deleted; AC-16 Message limits; AC-17 Failures and logs
- Test Awareness Matrix: Required backend unit, API integration, authorization, security; Recommended performance (50 connections from one address: treat as Required, AC-3)
- Tracker update: Not needed
- Contract changes: `hostStateView.nextSlide.title` nullable; `liveConnectErrorCode` gains `unavailable`
- Review Should Fix for tests: session_ended ack scenario; setBanner/setBlank and repeated remove/restore; closeAnswers/revealResults in lobby; start when slide 0 cannot be built; participant list content per role

Full text: `requirements.md` in this folder.

## Agent Sequence

1. `@requirements` (Approved AC mode), gate `@requirements-review`
2. `@code-backend`, gate `@code-review` + `@test-review`
3. `@test-api`, gate `@test-review` + `@code-review`
4. `@pr-create`, CI, merge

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
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix: scenario gaps, carried to test phases |
| implementation | 1 | 4 | APPROVE | @code-review | Should Fix: single clock read per change; AC-15 rows not held in memory; socket-server test names |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: phase passed to configs, restore list, AC-6 check order, timers on close |
| implementation | 2 | 4 | APPROVE | @test-review (unit) | Should Fix carried to @test-api: endWithoutHost leaves ended rows alone; retry stop; session_ended when not held; replaced display link; participant id tie-break; info log fields; foreign participant id; second socket not limited; size limit boundary; app wiring for join and deletions |
| implementation | 2 | 5 | APPROVE | @code-review | All findings resolved |
| tests | 1 | 3 | REFINE | @test-review (int) | Must Fix: restore when full (AC-11); Should Fix: restore list, write-failure limit |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Should Fix: wall-clock margins in lifecycle and controls specs, unbounded waits |
| tests | 2 | 4 | APPROVE | @test-review (int) | Should Fix open: restore test no longer asserts seq unchanged (AC-7/AC-11) |
| tests | 2 | 4 | APPROVE | @code-review (test code) | Timing and wait findings fixed |
