# Story Plan: 149 — Require a sign-up code or an invitation for new accounts

## Branch

`feature/149-signup-code-or-invitation`

## Role

--full — set from the command flag

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 149` — restored when the run ends

## Context

`.github/memorybank/stories/149/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Full-stack — new server setting, endpoint and check (`apps/server`, `packages/shared`) and sign-up form changes (`apps/web`).

## Summary

An optional server setting `SIGNUP_CODE` limits account creation to people who have the code or a pending invitation. Without it, sign-up stays open.

## Acceptance Criteria

See the tracker story in `context.md` (16 criteria); the refined version is in `requirements.md`.

## Assumptions

- None recorded yet; the story passes the Clarity Gate.

## Implementation Notes

### Backend

- `apps/server/src/config.ts`: `SIGNUP_CODE` (12 to 100 characters, not padded; start fails with the name only)
- `apps/server/src/auth/` (`auth-routes.ts`, `limits.ts`): check before the auth library, constant-time compare, own per-IP counter for refused codes
- `apps/server/src/workspaces/invitation-service.ts`: pending invitation for the same email replaces the code
- `GET /api/sign-up-options` (public, `no-store`); `packages/shared`: request schema and `sign_up_code_invalid`
- Authorization: public routes; the code or invitation token is the credential

### Frontend

- `apps/web/src/pages/SignUpPage.tsx`, `services/auth.ts`, `i18n/`: conditional required code field, error at the field, focus and announcement

## Test Strategy

- Unit tests: config validation, code check, limiter, sign-up page states
- Integration tests: order of checks, refusals, rate limit, invitation path, logs
- E2E tests: server with a code — refused, accepted, invited without a code; axe and 320 px

## Requirements (from phase 1)

- Acceptance criteria:
  - AC-001 Open sign-up without a code
  - AC-002 Code field on the sign-up page
  - AC-003 Right code
  - AC-004 Wrong or missing code
  - AC-005 No account disclosure
  - AC-006 Limit on refused codes
  - AC-007 Invitation instead of a code
  - AC-008 Unusable invitation
  - AC-009 Existing accounts
  - AC-010 Invalid setting
  - AC-011 Logs
  - AC-012 Startup log
  - AC-013 Options request fails or is slow
  - AC-014 Accessibility
  - AC-015 E2E coverage
  - AC-016 Documentation
- Test Awareness Matrix: all eight categories Required
- Tracker update: Needed — Applied (approved 2026-12-29)
- Open question (non-blocking, assumed yes): should a missing code count toward the 10 refusals (AC-006)?

Full text: `requirements.md` in this folder.

## Agent Sequence

1. `@requirements`, gated by `@requirements-review`
2. `@code-backend`, then `@code-frontend`, gated by `@code-review` and `@test-review`
3. `@test-api` and `@test-e2e` in parallel, gated by `@test-review` and `@code-review`
4. `@pr-create`

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (app code + unit tests)
[x] Code reviewed (app code)
[x] Integration tests written
[x] E2E tests written
[x] Code reviewed (test code)
[ ] PR ready

## Review Gate Status

| Phase | Attempt | Rating | Verdict | Confidence | Reviewer | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| requirements | 1 | 4 | APPROVE | HIGH | @requirements-review | 4 Should Fix on wording, fixed in one extra pass (not re-gated) |
| implementation | 1 | 4 | APPROVE | HIGH | @code-review | unit, integration, frontend, lint, audit pass. Consider: limiter helpers live under workspaces/ |
| implementation | 1 | 4 | APPROVE | MEDIUM | @test-review (unit) | Should Fix: limit of 10 / 900 s not pinned with literals; code in the retried request not asserted; used invitation not tested; two weak status-only assertions; log test has no positive check |
| implementation | 1 | 5 | APPROVE | MEDIUM | @security-review | No threat model. Confirm the production proxy overwrites X-Forwarded-For |
| tests | 1 | 3 | REFINE | HIGH | @test-review (int/E2E) | Must Fix: the test for "a 429 does not extend the wait" cannot fail |
| tests | 1 | 4 | APPROVE | HIGH | @code-review (test code) | Should Fix: duplicated invited-person setup in sign-up-code.spec.ts (E2E) |
| tests | 2 | 5 | APPROVE | HIGH | @test-review (int/E2E) | Must Fix fixed; break check fails as expected |
| tests | 2 | 4 | APPROVE | HIGH | @code-review (test code) | Should Fix still open: duplicated E2E setup |
