# Story Plan: 38 — Session time limits, restart recovery and live images

## Branch

`feature/38-session-limits-recovery-images`

## Role

--auto — typed by the command

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 38` — restored when the whole run ends

## Context

`.github/memorybank/stories/38/context.md` — story text, comments, related items (snapshot; do not edit). Refined AC in `requirements.md`.

## Scope

Backend — endings, restore at startup, graceful shutdown, live image route (`apps/server`, `packages/shared` as needed). No web changes.

## Summary

Sessions survive a restart, end themselves when abandoned or after 8 hours, stop cleanly, and serve their images to the three roles.

## Acceptance Criteria

AC-1 to AC-10 in `context.md`, approved; copied verbatim into `requirements.md`.

## Assumptions

- Carried from #36 and #37 reviews: a host who loses rights keeps receiving state, counts and results until their next command (AC-3 check covers it).

## Implementation Notes

### Backend

- Restore runs after migrations and before listening. Design specs in `.github/memorybank/features/live-session-engine/`.
- Run a security review of the image route and shutdown path.

## Test Strategy

- Unit tests: endings with fake timers, restore, shutdown order, image access.
- Integration tests: real restart for recovery, image route, socket clients.
- E2E tests: none (#42).

## Requirements (from phase 1)

- Acceptance criteria: AC-1 No host 30 min; AC-2 Eight hours; AC-3 Around an automatic ending; AC-4 Restore; AC-5 Time passed while down; AC-6 Cannot be restored; AC-7 Clean stop; AC-8 Live image; AC-9 Image refused; AC-10 Deletions and logs
- Test Awareness Matrix: Required backend unit, API integration, authorization, security
- Tracker update: Not needed
- Review Should Fix: test new connection/command after stop began, stop during image cleanup pass, restored deadline from slideStates; AC-10 log fields strict on stop/restore paths (live_response_failed, live_aggregator_failed); disconnect clients with namespace disconnect after acks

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
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix carried to implementation |
| implementation | 1 | 4 | APPROVE | @code-review | Should Fix: SyntaxError log fragment; check interval left running on listen error |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: handshake-during-stop test, check-error catches, answer stored on automatic ending |
| implementation | 2 | 4 | APPROVE | @code-review | All Should Fix closed |
| implementation | 2 | 4 | APPROVE | @test-review (unit) | Should Fix carried to integration: restored flags and feedback (AC-4) |
| tests | 1 | 4 | APPROVE | @test-review (int) | Should Fix open: signed-out or expired host cookie and another session's display token on the image route; weaker AC-7/AC-10 assertions |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Should Fix open: bare timeouts in server-process.spec, missing cleanup in one main() test, duplicated spec helpers |
