# Story Plan: 20 — Workspace guard, management and members

## Branch

`feature/20-workspace-guard-management-members`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 19` — restored when the whole run ends

## Context

`.github/memorybank/stories/20/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend (`apps/server`, `packages/shared` for any contract additions)

## Summary

Adds the `requireWorkspace(action)` guard on a sub-router that holds every `:workspaceId` route, plus workspace read, rename, delete, transfer and leave, and member list, role change and removal, with the six #20 error classes.

## Acceptance Criteria

AC-1 to AC-15 as approved in the tracker (see `context.md`; copied verbatim into `requirements.md`).

## Assumptions

Approved AC mode (`--auto`): AC are approved; `@requirements` derives scenarios, matrix and assumptions against the current code (story 19 is merged on `main`). Clarity Gate: not triggered.

## Implementation Notes

### Backend

- Guard `requireWorkspace(action)` exported for later features; sub-router for all `:workspaceId` routes
- Routes: GET/PATCH/DELETE workspace, leave, transfer, members list, role change, removal
- Error classes for the six #20 codes; `409` added to `ErrorStatus`

## Test Strategy

- Unit tests: guard, service logic, error classes
- Integration tests: role matrix per route, 404 route walk, personal workspace refusals, changes on next request, logging

## Requirements (from phase 1)

- Acceptance criteria: AC-1 to AC-15 (verbatim, approved): six error classes, requireWorkspace guard and sub-router, 404 route walk, role matrix, personal refusals, read, rename, delete, leave, transfer, member list, role change, member removal, changes on next request, logging
- Test Awareness Matrix: Required: backend unit, API integration, role-based authorization, security. Not applicable: frontend unit, E2E (#25), accessibility, i18n
- Tracker update: Not needed

Full text: `requirements.md` in this folder. Keep only this summary here.

Assumptions (10 in requirements.md): leave route declares `workspace.view` (owner would otherwise get 403 instead of 409; overrides design.md:239); lean guard query on the membership primary key; hook registered before sub-router mount (Hono copies routes at mount); transfer demotes before promoting in one transaction. Open questions: none.

## Agent Sequence

1. `@requirements` (approved AC mode), gate `@requirements-review`
2. `@code-backend`, gates `@code-review` and `@test-review` (unit)
3. `@test-api`, gates `@test-review` and `@code-review` (test code)
4. `@pr-create`, then CI and merge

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

| Phase          | Attempt | Rating | Verdict | Reviewer             | Notes |
| -------------- | ------- | ------ | ------- | -------------------- | ----- |
| implementation | 1       | 4      | APPROVE | @code-review         | Should Fix: guard reaches repository via request variable (consider factory); split 3-outcome test in workspace-sub-routes.test.ts |
| implementation | 1       | 4      | APPROVE | @test-review (unit)  | Should Fix: assert error codes on several 400/403 tests; assert details on PATCH 400; "ids only" log assertion; explicit removeMember admin case |
| tests          | 1       | 3      | REFINE  | @test-review (int/E2E) | Must Fix: AC-3 no Origin/foreign-Origin walk over state-changing routes; other user's personal id missing from 404 walk; walk excludes hook-registered test route |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | Should Fix: assert status of AC-14 setup calls; AC-5 shares one personal workspace; conditional in AC-8 table |
| tests          | 2       | 4      | APPROVE | @test-review (int/E2E) | All Must Fix resolved. Should Fix: invitations not in snapshot(); padded confirmName not covered over HTTP |
| tests          | 2       | 4      | APPROVE | @code-review (test code) | Should Fix: AC-7 updated_at comparison uses real clock (same-ms flake risk) |
| requirements   | 1       | 4      | APPROVE | @requirements-review | Should Fix: state leave overrides design.md:239; transfer target order (member, then self); route-walk filters middleware entries; no onError on sub-router; add unknown-UUID row to AC-13 |
