# Story Plan: 98 — A late failed answer can show its error on the next slide

## Branch

`feature/98-late-answer-error-slide`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 98` — restored when the whole run ends

## Context

`.github/memorybank/stories/98/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Frontend (`apps/web`). E2E applicability is decided by the Test Awareness Matrix in phase 1.

## Summary

An answer that fails after the host has moved on must not put its error on the new slide.

## Acceptance Criteria

1. AC-1: a late failure is not shown on another slide
2. AC-2: a failure on the current slide is still shown
3. AC-3: a late failure does not disturb answering on the new slide

## Assumptions

- "Current slide" is the last `state` the phone applied; after A, B, A the alert shows again (add a hook test).
- Record the answered slide in every phase (`openSlideId` is `null` outside `open`).
- `respond` still returns the real failure to its caller; `sending` staying `true` on the next slide is #103's scope.

## Implementation Notes

### Frontend

- `apps/web/src/hooks/useLiveSession.ts`, `respond`: only record an answer error when the answered slide is still current.

## Test Strategy

- Unit tests: hook/component tests for every failure path in AC-1 to AC-3.
- E2E tests: per the matrix from phase 1.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 late failure not shown on another slide; AC-2 failure on the current slide still shown; AC-3 late failure does not disturb the new slide
- Test Awareness Matrix: Required unit (frontend) and accessibility (covered by the `LivePage` unit test); E2E not applicable
- Tracker update: Not needed

Full text: `requirements.md` in this folder.

## Agent Sequence

1. `@requirements` (Approved AC mode), gate `@requirements-review`
2. `@code-frontend`, gate `@code-review` + `@test-review`
3. Tests phase if the matrix requires E2E
4. `@pr-create`, CI, merge

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (app code + unit tests)
[x] Code reviewed (app code)
[ ] PR ready

## Review Gate Status

| Phase | Attempt | Rating | Verdict | Reviewer | Notes |
| ----- | ------- | ------ | ------- | -------- | ----- |
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix: A-B-A case should be definite and tested (passed to implementer) |
| implementation | 1 | 5 | APPROVE | @code-review | |
| implementation | 1 | 5 | APPROVE | @test-review (unit) | |
