# Story Plan: 19 — Workspace contract, tables and personal workspace

## Branch

`feature/19-workspace-contract-personal-workspace`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 19` — restored when the whole run ends

## Context

`.github/memorybank/stories/19/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend (shared package `packages/shared` and `apps/server`)

## Summary

Adds the workspace contract (roles, actions, `can()`, schemas, error codes) to `@synapse/shared`, the `workspaces`, `memberships` and `invitations` tables with a migration, and the personal workspace (sign-up hook, `GET /api/workspaces`, startup backfill) plus `POST /api/workspaces` with a rolling-window create limiter.

## Acceptance Criteria

AC-1 to AC-15 as approved in the tracker (see `context.md`; copied verbatim into `requirements.md`).

## Assumptions

Approved AC mode (`--auto`): AC are approved; `@requirements` derives scenarios, matrix and assumptions against the current code. Clarity Gate: not triggered.

## Implementation Notes

### Backend

- `packages/shared/src/workspaces/` contract, exported from `@synapse/shared`; new `ApiErrorCode` values
- Drizzle tables and drizzle-kit migration; `WorkspaceRepository`, `WorkspaceService`; `ensurePersonalWorkspace`
- better-auth `user.create.after` hook, `GET`/`POST /api/workspaces`, startup backfill, create limiter, `RateLimitedError`

## Test Strategy

- Unit tests: `can()`, schemas, service, limiter
- Integration tests: routes, hook, backfill, cascade, constraints

## Requirements (from phase 1)

- Acceptance criteria: AC-1 to AC-15 (verbatim, approved): can() map, name schema, request schemas, response schemas and error codes, migration and constraints, user-deletion cascade, personal workspace at sign-up, hook failure healed, ensurePersonalWorkspace idempotent, startup backfill, list, create, create rate limit, authentication, logging
- Test Awareness Matrix: Required: backend unit, API integration, role-based authorization, security. Not applicable: frontend unit, E2E (#25), accessibility, i18n
- Tracker update: Not needed

Full text: `requirements.md` in this folder. Keep only this summary here.

Assumptions (from requirements.md, 9 in total): limiter option on `createApp` takes an instance or `false`; the sign-up hook failure seam is an injected option; in AC-6 delete-user is not blocked by other members (that is #22); `declineInvitationRequest` is added next to accept. Open questions: none.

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
| implementation | 1       | 2      | REFINE  | @code-review         | Must Fix: backfill log line breaks main.test.ts, auth-password-startup.spec.ts, static.spec.ts; backfill queries users in database.spec.ts custom migration folders (3 tests) |
| implementation | 1       | 3      | REFINE  | @test-review (unit)  | Must Fix: no test for toDetails "Unrecognized field." (key name not echoed) |
| implementation | 2       | 5      | APPROVE | @code-review         | All attempt-1 findings fixed; unit 621 and integration 786 pass |
| implementation | 2       | 5      | APPROVE | @test-review (unit)  | toDetails redaction now tested |
| tests          | 1       | 4      | APPROVE | @test-review (int/E2E) | Should Fix: AC-8 compares body shape only; AC-12 integration 400 cases lack details path assertion; AC-13 400-not-counted only unit-tested |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | Should Fix: auth-tables.spec.ts hard-coded migration count 3 and stale test name; workspace-cascade.spec.ts interpolated ids |
| requirements   | 1       | 4      | APPROVE | @requirements-review | Should Fix (scenario format only): split the Gherkin block into one Feature each; add JSON examples; add missing Then steps in AC-4, AC-9 and AC-12 scenarios |
