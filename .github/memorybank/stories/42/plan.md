# Story Plan: 42 — End-to-end live journeys and docs

## Branch

`feature/42-e2e-live-journeys-docs`

## Role

--auto — set from the command flag

## Set-aside changes

original branch `test/live-image-route-gaps`, stash `adlc: set aside for story 42` — restored when the run ends

## Context

`.github/memorybank/stories/42/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Test and documentation (handled as Frontend scope: E2E tests, no product code). A defect the journeys find is fixed in the code that owns it, by that code's agent.

## Summary

Adds multi-context Playwright journeys that follow one live session through the real server (including a restart journey on its own server), plus layout and accessibility checks of the live pages, and documents the engine in the README, `decisions.md` and `project-config.md`.

## Acceptance Criteria

AC-1 to AC-12 of the tracker story, approved 2026-12-24; verbatim in `context.md` and `requirements.md`.

## Assumptions

See `requirements.md`.

## Implementation Notes

- Documentation (AC-11, AC-12): `README.md`, `decisions.md`, `.github/project-config.md`; every name checked against the merged code.
- E2E (AC-1 to AC-10): `e2e/live-*.spec.ts` with helpers in `e2e/helpers/`; waits on visible state, never fixed times (except the 60 seconds of AC-3).

## Test Strategy

- Unit tests: none (no product code).
- Integration tests: none.
- E2E tests: AC-1 to AC-10, several browser contexts, `--scope created --repeat 3`.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 Everyone follows the host; AC-2 Host controls and end; AC-3 Offline for 60 seconds; AC-4 Remove and restore; AC-5 Display link replaced; AC-6 Server restart; AC-7 Phone layout; AC-8 Presenter, remote and dialog layout; AC-9 Accessibility and keyboard; AC-10 Stable tests; AC-11 README; AC-12 Decisions and deployment
- Test Awareness Matrix: E2E, Accessibility, Authorization, Security required; documentation review recommended
- Tracker update: Not needed
- Open (non-blocking): AC-10's human `--scope all --repeat 3` run before the PR does not happen in this automated run; the PR lists it as open and CI's single full run gates the merge
- Review Should Fix for `@test-e2e`: the AC bind where scenarios are shorter (AC-1 all steps and clients; AC-5 new link read from the clipboard; AC-8 full Given; AC-10 cleanup and isolation). Helpers live in `e2e/support/` and `e2e/helpers/`
- Review Should Fix for docs: README must say `/socket.io` is proxied too (AC-11)

Full text: `requirements.md` in this folder.

## Agent Sequence

1. `@requirements` (Approved AC mode), gated by `@requirements-review`
2. `general-purpose`: documentation, gated by `@code-review`
3. `@test-e2e`: live journeys, gated by `@test-review` and `@code-review`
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
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix: some scenarios shorter than their AC (passed to implementers) |
| implementation | 1 | 4 | APPROVE | @code-review (docs) | Should Fix (being fixed): old `X-Forwarded-For` sentence in decisions.md contradicts the new entry; stray line break in README |
| tests | 1 | 4 | APPROVE | @test-review (E2E) | Open Should Fix: blank "phones do not change" weak (AC-2); "stay connected" only checked on the host window (AC-5); own-server dispose not asserted (AC-10) |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Open Should Fix: live-layout on the 30 s default limit; no error handler on the port blocker in live-restart; duplicated axe theme loop |
