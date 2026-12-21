# Story Plan: 14 — Account management endpoints

## Branch

`feature/14-account-management-endpoints`

## Role

--full — set from the command flag

## Set-aside changes

none. The untracked story folders of earlier stories (1 to 13) were left in place: untracked files do not block the branch switch, and `pr-create` must stage only this story's files.

## Context

`.github/memorybank/stories/14/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend. The story is tagged `[backend]` and delivers five auth routes, three mail templates (`change-email-approve`, `change-email-verify`, `account-deleted`) and allowlist changes.

## Summary

A signed-in presenter can change their password, display name and email, and delete their account. Every endpoint requires a session. Changing the password signs out the other sessions; changing the email needs approval from the current address and then verification of the new one; deleting needs the current password and works on sessions older than one day.

## Acceptance Criteria

1. Wrong current password on change-password: `400 invalid_current_password`.
2. Correct current password and an acceptable new one: other sessions signed out, current session keeps working.
3. New display name via update-user: `GET /api/me` returns it; any other field in the body gives `400 validation_failed`.
4. Email change: `200 {}`, current address gets `change-email-approve`; after approval the new address gets `change-email-verify`; only after following that link does `GET /api/me` show the new email.
5. Wrong password on delete-user: `400 invalid_current_password`.
6. Correct password on delete-user (also on a session older than one day): user, sessions and identities are gone, cookie cleared, `account-deleted` mail sent.
7. No session on any of the four: `401 unauthenticated`.

## Assumptions

- Routes: `POST /api/auth/change-password`, `POST /api/auth/update-user`, `POST /api/auth/change-email`, `GET /api/auth/verify-email` (change-email tokens), `POST /api/auth/delete-user`; codes `invalid_current_password`, `password_rejected`, `validation_failed`, `unauthenticated` (design.md).
- If the library refuses delete on an older session, set `session.freshAge: 0` and note it in the PR (design.md).
- Story 13 is merged: the reset routes, the `loggablePath` redaction in `middleware.ts`, the `invalid_token` mapping scoped to the reset route, and the password policy and rate limits (stories 11 and 12) already cover `/change-password` and `/change-email`.
- Non-blocking open questions, each written on the assumed answer (details in `requirements.md`):
  1. Change-email redirects: approve link to `/account?email=approved`, verify link to `/account?email=changed`, failures to `/account?error=<CODE>` (design.md only names `/account?email=changed`).
  2. A taken new address gets the same `200 {}` and no mail at all; the missing approve mail in the caller's inbox is an accepted side channel.
  3. A new address equal to the current one gets `400 validation_failed` on `newEmail`.
  4. Every change-email mail counts against its recipient in the existing per-email limiter (3 per hour).
  5. New per-IP rules of 5 per 60 s on `/change-password` and `/delete-user`, like sign-in. This adds two rows to design.md's rate-limit table, which keeps the library default of 100 per 10 s.
  6. `401 unauthenticated` comes before body validation.
  7. The approve mail template is unchanged and does not show the new address.
  8. A change-email link is accepted only when the token's `requestType` matches the callback; a mismatch redirects to that callback's error location with `INVALID_TOKEN`.
- `delete-user` with a password skips the library's `freshAge` check, so `session.freshAge: 0` is not expected to be needed.
- `change-password` replaces the caller's session token, so integration tests must take the new cookie from `Set-Cookie`.

## Implementation Notes

### Backend

- Add the four new routes to the allowlist in `apps/server/src/auth/auth.ts`; `verify-email` is already allowed and now also serves change-email tokens.
- Mail: `change-email-approve`, `change-email-verify`, `account-deleted` templates in `apps/server/src/mail/templates.ts`, with the library hooks that send them.
- Body validation at the route boundary (strict schemas; `update-user` accepts only the display name).
- Rewrite library errors to `invalid_current_password`, `password_rejected`, `validation_failed`, `unauthenticated`.
- Never log tokens, emails or passwords; tokens redacted from request-log paths if a token appears in a path.

## Test Strategy

- Unit tests: route schemas, error mapping, mail templates, hooks.
- Integration tests: the five routes with the AC scenarios above, including sessions, cookie clearing and the mail outbox.
- E2E tests: not applicable (backend only).

## Requirements (from phase 1)

- Acceptance criteria: AC-001 wrong current password; AC-002 correct current password signs out other sessions (new cookie); AC-003 password policy on change-password; AC-004 update display name only; AC-005 request an email change; AC-006 approve link; AC-007 verify link completes the change; AC-008 broken or stale change-email links, callback bound to the token type; AC-009 enumeration safety and same-address answer; AC-010 delete with wrong password; AC-011 delete with correct password; AC-012 no session; AC-013 Origin check; AC-014 own account only; AC-015 rate limits; AC-016 nothing sensitive in logs or bodies; AC-017 route allowlist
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
| requirements   | 1       | 4      | APPROVE | @requirements-review | Confidence HIGH. Should Fix (callback bound to token type, same-address check in the wrapper, named library callbacks and flags, conditional freshAge clause, four missing BDD scenarios) applied in one extra @requirements pass, not re-gated |
| implementation | 1       | 3      | REFINE  | @code-review         | Must Fix: change-email link answered with a non-redirect library response (e.g. 500 from the unique-email race) is redirected without an `auth_library_error` log (AC-016). Should Fix: `email_send_limited` from the mail callbacks has no `requestId` |
| implementation | 1       | 4      | APPROVE | @test-review (unit)  | Should Fix: assert callback kinds and limiter wiring through `createAuthOptions`; add change-password `too_long` case; test repeated `callbackURL` on a change-email link |
| implementation | 2       | 5      | APPROVE | @code-review         | Must Fix and Should Fix of attempt 1 fixed; impacted unit (123), impacted integration (442) and created integration (223) pass |
| implementation | 2       | 4      | APPROVE | @test-review (unit)  | Open Should Fix: no unit test pins the forwarded `X-Request-Id` independently of a client-supplied id (verifyEmail and postRoute); no test for a change-email token with one unknown `callbackURL` (goes to `/verify-email?error=INVALID_TOKEN`) |
| tests          | 2       | 5      | APPROVE | @test-review (int/E2E) | All findings of attempt 1 fixed; 464 integration tests pass. Note: AC-016 says `auth_library_error` holds `requestId`, `status` and `libraryCode` only, but the logger also writes `errorName` |
| tests          | 2       | 4      | APPROVE | @code-review (test code) | Open Should Fix: change-email and sign-up tokens are leak-checked only in `expectRefusedBeforeLibrary`, not in the other `auth-account-email-links.spec.ts` tests |
| tests          | 1       | 3      | REFINE  | @test-review (int/E2E) | Must Fix: the over-2048 token and empty token tests are refused by the type check, so they cannot fail on the length cap or `!token` guard; no integration test for an unmapped library failure on the four POST routes (AC-016) |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | Should Fix: leak-guard lists miss passwords, tokens and long addresses; misnamed "breached password" test; `adaWithSession` defined six times; two weak assertions in access spec |
