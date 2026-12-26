# Story Plan: 95 — Tighten the live journey tests

## Branch

`feature/95-tighten-live-journey-tests`

## Role

--full — set from the command flag (run is `/story 94 96 95 --full`)

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 94` — restored when the whole run ends

## Context

`.github/memorybank/stories/95/context.md`

## Scope

E2E test code only (`e2e/`), so no implementation phase.

## Summary

Strengthen the live journey specs and share one light/dark axe helper.

## Acceptance Criteria

AC-1 to AC-6 in `requirements.md` (approved and written to the issue on 2026-12-26).

## Assumptions

See `requirements.md`: one of two phones is enough; a brief drop is one the page notices; raised means 90 s;
saved-theme specs stay; `editor-journeys.spec.ts` is included.

## Requirements (from phase 1)

- AC-1 reload while blanked; AC-2 others stay connected; AC-3 disposal asserted; AC-4 layout time limit; AC-5 port blocker failure; AC-6 shared theme and axe helper
- Test Awareness Matrix (Required): E2E, Accessibility
- Tracker update: Needed — Applied

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] E2E tests written
[x] Code reviewed (test code)
[ ] PR ready

## Review Gate Status

| Phase | Attempt | Rating | Verdict | Reviewer | Notes |
| ----- | ------- | ------ | ------- | -------- | ----- |
| requirements | 1 | 4 | APPROVE | @requirements-review | Three testability notes folded into the AC before approval |
| tests | 1 | 5 | APPROVE | @test-review (E2E) | |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Confidence MEDIUM: removed axe loops not visible to the reviewer |
