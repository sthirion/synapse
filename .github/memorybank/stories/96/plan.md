# Story Plan: 96 — Editor keyboard drag test is flaky

## Branch

`feature/96-fix-flaky-keyboard-drag-test`

## Role

--full — set from the command flag (run is `/story 94 96 95 --full`)

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 94` — restored when the whole run ends

## Context

`.github/memorybank/stories/96/context.md`

## Scope

Frontend (determining whether the cause is in the E2E spec or the web app)

## Summary

Find the cause of the flaky drag announcement assertion in `e2e/editor-keyboard.spec.ts` and fix it, without raising time limits or adding retries first.

## Acceptance Criteria

AC-001 to AC-003 in `requirements.md` (approved and written to the issue on 2026-12-26).

## Assumptions

- The test is wrong, not the app. Only `e2e/editor-keyboard.spec.ts` changes; no app code, so no implementation phase.
- The AC-002 slowdown in `SlideList.tsx` is temporary and uncommitted.

## Requirements (from phase 1)

- AC-001 wait for the drop to finish; AC-002 cause proven by slowdown; AC-003 no masking
- Test Awareness Matrix (Required): E2E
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
| requirements | 1 | 4 | APPROVE | @requirements-review | Two testability notes folded into the AC before approval |
| tests | 1 | 5 | APPROVE | @test-review (E2E) | AC-002 proof: at 1500 ms drop animation the unfixed test fails on the announcement, the fixed one passes; app rebuilt after the revert, then repeat 3 passed |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Should Fix: record the AC-002 proof in the PR |
