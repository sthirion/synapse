# Story Plan: 13 — Password reset

## Branch

`feature/13-password-reset-by-email`

## Role

--full — set from the command flag

## Set-aside changes

none. The untracked story folders of earlier stories (1-12) were left in place: untracked files do not block the branch switch, and `pr-create` must stage only this story's files.

## Context

`.github/memorybank/stories/13/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend. The story is tagged `[backend]` and delivers three auth routes, a mail template and an allowlist change.

## Summary

A presenter who forgot their password can request a reset by email, follow the link, and set a new password. The password policy applies, reset tokens are stored hashed, and every session from before the reset is revoked.

## Acceptance Criteria

1. Known or unknown email on reset request: both return `200 {}`; only the known address receives a `reset-password` message.
2. Valid reset link redirects to `/reset-password?token=<token>`; an invalid one to `/reset-password?error=INVALID_TOKEN`.
3. Valid token and acceptable password: `200 {}`, sign-in with the new password works, every earlier session is rejected.
4. Used token, or one older than 30 minutes: `400 invalid_token`.
5. Common or breached new password: `400 password_rejected`.

## Assumptions

- The password policy hook (story 11) and the rate limits (story 12) already cover `/reset-password` and `/request-password-reset`.
- Non-blocking open questions, each written on the assumed answer (details in `requirements.md`):
  1. Account words on reset: the hook loads the user from the token, so email, local part and display name are rejected as passwords (AC-010).
  2. Unverified accounts can reset; the reset does not mark the email verified.
  3. Password policy runs before the token check, so an invalid token with a weak password answers `password_rejected`.
  4. Other unused reset tokens of the same account stay valid until their own 30 minutes pass.
  5. New per-IP limit of 5 per 60 s on `POST /reset-password` (AC-014), because the policy and so HIBP run before the token check. This departs from design.md, which keeps the library default of 100 per 10 s.
- The per-email limit is checked before the per-IP limit, as in story 12.
- Single use of a token relies on the library's in-process lock; fine for one server process.

## Implementation Notes

### Backend

- Routes: `POST /api/auth/request-password-reset`, `GET /api/auth/reset-password/:token`, `POST /api/auth/reset-password`; add the three routes to the allowlist in `apps/server/src/auth/auth.ts`.
- Mail: `reset-password` template in `apps/server/src/mail/templates.ts`.
- Reset tokens stored hashed; error codes `invalid_token`, `password_rejected` (design.md).
- Sessions: revoke all sessions on reset.

## Test Strategy

- Unit tests: mail template, auth config hooks.
- Integration tests: the three routes, with the AC scenarios above.
- E2E tests: not applicable (backend only).

## Requirements (from phase 1)

- Acceptance criteria: AC-001 same answer for known and unknown email; AC-002 request body validation; AC-003 per-email limit (deferred from story 12); AC-004 per-IP limit on requests; AC-005 reset link redirects; AC-006 successful reset; AC-007 earlier sessions revoked; AC-008 invalid, used or expired token; AC-009 password policy on reset; AC-010 account words on reset; AC-011 reset body validation; AC-012 tokens hashed, nothing sensitive logged; AC-013 only the three routes mounted; AC-014 per-IP limit on reset submissions (new rule, 5 per 60 s)
- Test Awareness Matrix: Required: Unit (Backend), API Integration, Role-Based / Authorization, Security (OWASP). Not applicable: frontend unit, E2E, accessibility, i18n.
- Tracker update: Needed — Applied

Full text: `requirements.md` in this folder. Keep only this summary here.

## Agent Sequence

1. `@requirements`, gated by `@requirements-review`
2. `@code-backend`, gated by `@code-review` and `@test-review` (unit)
3. `@test-api`, gated by `@test-review` (integration) and `@code-review` (test code)
4. `@pr-create`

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
| requirements   | 1       | 4      | APPROVE | @requirements-review | Confidence MEDIUM. Should Fix (rate rule for reset submissions, concurrency, missing BDD negatives, limiter order) applied in one extra @requirements pass, not re-gated |
| implementation | 1       | 2      | REFINE  | @code-review         | Must Fix: `auth-password-policy.spec.ts:761` still expects 404 for `RESET_PASSWORD_PATH` (route now mounted). Should Fix: `INVALID_TOKEN` message is reset-specific on every route |
| implementation | 1       | 4      | APPROVE | @test-review (unit)  | Should Fix: assert exact `details` paths for AC-011; expiry equality case in hook test; `sendResetPassword` non-awaiting test |
| implementation | 2       | 5      | APPROVE | @code-review         | Must Fix and Should Fix of attempt 1 fixed; impacted unit (35) and integration (447) pass |
| implementation | 2       | 5      | APPROVE | @test-review (unit)  | All three Should Fix of attempt 1 addressed |
| tests          | 2       | 5      | APPROVE | @test-review (int/E2E) | All findings of attempt 1 fixed; 216 integration tests pass |
| tests          | 2       | 4      | APPROVE | @code-review (test code) | Open Should Fix: `TEST_PASSWORD` and `OTHER_PASSWORD` missing from the leak-guard lists of both new specs |
| tests          | 1       | 3      | REFINE  | @test-review (int/E2E) | Must Fix: AC-014/AC-009 "HIBP not called" test uses a common password, so it cannot fail on the limiter order. Should Fix: 128 code point and 256 char token boundaries; assert `validation_failed` and `libraryCalls` for non-JSON and wrong Content-Type; remove two duplicate tests |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | Should Fix: raw `UPDATE auth_rate_limits` key; leak-guard lists miss some passwords; duplicated fixtures; `breachedLookups` name. Also fixed in between: raw reset token was logged in the request log path (found by AC-012 test), fixed in `middleware.ts` |
