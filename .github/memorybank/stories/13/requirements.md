# Requirements: 13 — Password reset

Tracker story: [#13](<https://github.com/sthirion/synapse/issues/13>). Scope: backend only.
Sources: `features/accounts-and-sign-in/design.md` (better-auth configuration outline, Password policy,
Rate limits, Mail, API Contracts, Security, Testing Strategy), `prd.md` (forgot password, tokens hashed,
single-use, short-lived), `tasks.md` (TASK-007, #13), the code merged in stories 10, 11 and 12, story 12's
deferral note in `stories/12/requirements.md`, and the installed better-auth
(`dist/api/routes/password.mjs`, `dist/utils/password.mjs`, `dist/db/verification-token-storage.mjs`).

## Story Summary

As a presenter who forgot my password, I want to reset it by email so that I can get back into my account.
The story mounts three library routes behind the existing allowlist, body pre-handler and error rewrite,
wires the `reset-password` mail, applies the password policy, revokes every session of the account on a
successful reset, and carries the per-email limit that story 12 deferred to this story.

## Linked Work Items

| Relation | ID | Title | Effect on scope |
| --- | --- | --- | --- |
| Predecessor | 10 | Sign up, verify email, sign in and out (closed) | Allowlist, body pre-handler, error rewrite, `sendWithoutWaiting`, `createAuthHarness`, `GET /api/me` |
| Predecessor | 11 | Password rules (closed) | `PasswordPolicy` and the hook already run on `/reset-password` (field `newPassword`) with an empty context; story 11 left "add the account's words on reset" to this story |
| Predecessor | 12 (merged, not linked on the tracker) | Rate limits and sign-in throttle | Per-IP rule for `/request-password-reset` exists (3 per 60 s). **Deferred to this story:** wiring `EmailSendLimiter` on `/request-password-reset` and its AC (AC-003 below) |
| Successor | 16 | Web password reset pages | Builds `/forgot-password` and `/reset-password`; consumes the redirects and error codes defined here. Out of scope |
| Successor | 18 | End-to-end auth journeys and docs | The forgot-and-reset journey through the outbox. Out of scope |

## What Stories 10 to 12 Already Built (facts this story builds on)

- **Allowlist**: `ALLOWED_AUTH_ROUTES` in `apps/server/src/auth/auth.ts` holds 5 exact-match routes.
  `findAllowedRoute` matches the raw path exactly, so `GET /reset-password/:token` (a path parameter) needs
  a pattern match; every other route stays exact.
- **Body schemas exist**: `requestPasswordResetRequest` (`email` via `emailSchema`, `redirectTo` literal
  `/reset-password`, strict) and `resetPasswordRequest` (`newPassword` via `passwordSchema`, `token` 1 to
  256 characters, strict) in `packages/shared/src/auth/requests.ts`. `invalid_token` is already an
  `ApiErrorCode`; `password_rejected` details already accept the path `newPassword`.
- **Length mapping gap**: `parseAuthBody` turns a length-only schema failure into `password_rejected` on
  sign-up only (`lengthReasonOf` checks `path[0] === 'password'`). On reset it would answer
  `validation_failed` today. AC-009 extends it to `newPassword` on `/reset-password`.
- **Rewrite gap**: `rewriteLibraryError` has no mapping for the library's `INVALID_TOKEN` or
  `USER_NOT_FOUND` on `400`; both would answer `500 internal_error` today. AC-008 adds the mapping.
- **Password hook**: `PASSWORD_ROUTES` already lists `/reset-password` -> `newPassword`; `contextFor`
  returns `{}` for reset, so only the word `synapse` applies. The library runs `hooks.before` before the
  endpoint checks the token (story 11 ASSUMPTION-9, confirmed by its tests).
- **Mail**: the `reset-password` kind, its template (`displayName`, `url`) and `LINK_KEYS` exist in
  `apps/server/src/mail/templates.ts`. `createMailCallbacks` has no `sendResetPassword` yet.
- **Library behaviour (installed version)**:
  - `POST /request-password-reset`: unknown email answers `200` after a dummy verification lookup and a
    library `warn` log; known email stores identifier `reset-password:<token>` (token `generateId(24)`,
    letters and digits) with `expiresAt = now + resetPasswordTokenExpiresIn` and calls
    `sendResetPassword({ user, url, token })`. Earlier tokens of the same user are not removed.
  - `GET /reset-password/:token?callbackURL=`: does not consume the token; redirects to
    `new URL(callbackURL, baseURL)` with `?token=` or `?error=INVALID_TOKEN`, so its `Location` is an
    **absolute** URL. Without `callbackURL` it redirects to `<baseURL>/error`.
  - `POST /reset-password`: `400 INVALID_TOKEN` when the token is missing, unknown or
    `expiresAt < now` (a read-only `findVerificationValue` check); `400 USER_NOT_FOUND` when the user is
    gone. Then `resetCredentialPassword` opens one transaction whose **first** step is
    `internalAdapter.consumeVerificationValue(id)`; when it returns `null` the endpoint throws
    `400 INVALID_TOKEN` inside the transaction, so no session is deleted and no hash is written. Only after
    a successful consume does it delete **all** sessions of the user (when `revokeSessionsOnPasswordReset`
    is on) and write the hash. It does not sign the caller in and does not set `emailVerified`. It reads
    the body token first and falls back to `?token=` from the query only when the body has none.
  - **Single use under concurrency** (`dist/db/internal-adapter.mjs`, `consumeVerificationValue`): the
    consume runs under an in-process lock keyed by the identifier (`withVerificationConsumeLock`) and its
    own transaction, reads the latest row and deletes it with `consumeOne`; its documented contract is
    "the first concurrent caller receives the latest row; every other caller racing against it receives
    `null`". Two concurrent resets can both pass the earlier read-only check and the HIBP hook, but only one
    can consume, so the other answers `400 INVALID_TOKEN` with nothing changed. The lock is per process,
    which holds for synapse (one Node process, one SQLite file). synapse adds no guard of its own;
    AC-006 pins the behaviour with an integration test so a library upgrade that drops it fails CI.
  - `verification.storeIdentifier: 'hashed'` (already set) hashes every identifier, so the reset token is
    stored hashed with no further change.
- **Per-IP rules**: `RATE_LIMIT_CUSTOM_RULES` in `apps/server/src/auth/limits.ts` already holds
  `/request-password-reset` (3 per 60 s) but has **no** entry for `/reset-password`, which therefore falls
  under `DEFAULT_RATE_RULE` (100 per 10 s). AC-014 adds a custom rule for it.
- **Limiter order** (story 12, `checkLimiters` in `apps/server/src/auth/auth-routes.ts`): the synapse
  per-email limiter answers in the wrapper **before** the library is called; the library's per-IP limiter
  runs inside the library call. A request refused by the per-email limiter never reaches the per-IP
  counter.
- **Story 12 test to update**: `auth-rate-limits.spec.ts` asserts that `POST /api/auth/request-password-reset`
  answers `404`; after this story only the `change-email` case of that `it.each` stays valid.

## Requirements

REQ-AUTH-013-01: The system shall accept a password reset request for any syntactically valid email, answer
`200 {}` in every case, and send a `reset-password` message only to an address that belongs to an account.

- Precondition: none (no session needed). Actor: anonymous client. Priority: Must. Tracker story: 13.

REQ-AUTH-013-02: The system shall redirect a followed reset link to `/reset-password?token=<token>` when the
token is valid, and to `/reset-password?error=INVALID_TOKEN` otherwise, and to no other location.

- Precondition: none. Actor: anonymous browser. Priority: Must. Tracker story: 13.

REQ-AUTH-013-03: The system shall set a new password for the account that owns a valid reset token, after the
password policy accepts it, consume the token, and revoke every session of that account.

- Precondition: an unused reset token issued at most 30 minutes ago. Actor: token holder (anonymous). Priority:
  Must. Tracker story: 13.

REQ-AUTH-013-04: The system shall refuse a reset with an unknown, used or expired token with
`400 invalid_token` and change nothing.

- Actor: anonymous client. Priority: Must. Tracker story: 13.

REQ-AUTH-013-05: The system shall limit reset requests to 3 per rolling hour per target email (silently) and
3 per 60 s per client IP (`429`), and reset submissions (`POST /reset-password`) to 5 per 60 s per client IP
(`429`).

- Actor: anonymous client. Priority: Must. Tracker story: 13 (deferred from 12).

REQ-AUTH-013-06: The system shall store reset tokens hashed and never write a reset token, email address,
password or reset link to the log outside the development outbox line.

- Actor: operator. Priority: Must. Tracker story: 13.

## API Contract

All three routes are relative to `/api/auth`, need no session, and are answered by the existing pre-handler
and rewrite. `POST` routes need the foundation's `Origin` check (`403 origin_rejected` without it). Order of
checks on `POST`: origin, body validation, per-email limit (request only), per-IP limit, password policy
(reset only), token.

The per-email limit before the per-IP limit is **intended**: it is the order story 12 built for
`/send-verification-email` (the wrapper's `checkLimiters` answers before the library, whose per-IP limiter
runs inside the call), and this story reuses it unchanged. Consequences `@code-backend` must keep:

- a request that breaks both limits answers `200 {}`, not `429`, so the answer never reveals the per-email
  limit;
- a request refused by the per-email limit does not count against the per-IP limit (the library is not
  called), and sends nothing.

### POST /api/auth/request-password-reset

```json
{ "email": "ada@example.com", "redirectTo": "/reset-password" }
```

Success (known, unknown or per-email limited): `200`, body `{}`, `Content-Type: application/json;
charset=UTF-8`, no `Set-Cookie`.

Email sent to a known address (kind `reset-password`, subject `Reset your password`), one link:

```text
<PUBLIC_ORIGIN>/api/auth/reset-password/<token>?callbackURL=%2Freset-password
```

### GET /api/auth/reset-password/:token?callbackURL=%2Freset-password

| Case | Status | `Location` |
| --- | --- | --- |
| Token known, unused, not expired | `302` | `/reset-password?token=<token>` (relative, token URL-encoded) |
| Anything else (see AC-005) | `302` | `/reset-password?error=INVALID_TOKEN` |

No body is relied on, no `Set-Cookie`. The token is not consumed.

### POST /api/auth/reset-password

```json
{ "newPassword": "correct horse battery staple", "token": "Xk3...24chars" }
```

Success: `200`, body `{}`, no session `Set-Cookie`.

Invalid token (`400`):

```json
{ "error": { "code": "invalid_token", "message": "The reset link is invalid or has expired." } }
```

Policy rejection (`400`), `message` of the detail is one of `too_short`, `too_long`, `common`, `breached`:

```json
{
  "error": {
    "code": "password_rejected",
    "message": "Password is not allowed.",
    "details": [{ "path": "newPassword", "message": "common" }]
  }
}
```

Validation failure (`400`): `{ "error": { "code": "validation_failed", "message": "Request is invalid.",
"details": [{ "path": "<field>", "message": "..." }] } }`; unknown keys report `Unrecognized field.` and
never echo the key name.

## Acceptance Criteria

### AC-001: Request answers the same for known and unknown emails

Given an account with a verified email `ada@example.com`, when an anonymous client posts a valid body to
`POST /api/auth/request-password-reset` with that email, then the response is `200 {}` and the outbox holds
exactly one new message to `ada@example.com` with kind `reset-password` and one link of the form
`<PUBLIC_ORIGIN>/api/auth/reset-password/<token>?callbackURL=%2Freset-password`.

- Negative: Given no account for `nobody@example.com`, when the same request is posted for it, then the
  response has the same status, the same body bytes and the same header names (ignoring `Date` and the
  request id) as the known-email response, and the outbox holds no message for that address.
- Edge: Given `" ADA@Example.com "`, when posted, then the message goes to the account `ada@example.com`
  (the shared `emailSchema` trims and lowercases).
- Edge: Given an account whose email is **not** verified, when a reset is requested, then it is answered
  and mailed exactly like a verified one (ASSUMPTION-3).

### AC-002: Request body validation

Given `POST /api/auth/request-password-reset` with an invalid email, a missing email, a missing
`redirectTo`, a `redirectTo` other than `/reset-password` (for example `https://evil.example/x` or `//evil`),
an extra field, a non-JSON body or a `Content-Type` other than `application/json`, when it is posted, then
the response is `400 validation_failed` with `details` naming the field (or path `""` for the whole body),
the library is not called and no message is sent.

- Negative: Given a valid body without an `Origin` header, when posted, then the response is
  `403 origin_rejected` and no message is sent.

### AC-003: Per-email limit on reset requests (deferred from story 12)

Given 3 reset requests for one target email within a rolling hour, when a fourth arrives (from any IP), then
the response is `200 {}`, the library is not called, no message is sent, and one `info` log line
`email_send_limited` with `route: "request-password-reset"` is written without the email address.

- Applies to known and unknown emails alike, so the answer reveals nothing.
- Edge: spellings that normalize to the same address (case, surrounding spaces) share one counter.
- Negative: Given the limit is reached for `ada@example.com`, when a request for `bob@example.com` arrives,
  then Bob's request is handled normally (`200 {}` and a message when Bob has an account).
- Edge: Given the fourth request is refused, when the first request is more than one hour old, then the next
  request is handled normally (fake clock in the unit test of `EmailSendLimiter`; the integration test may
  use a fresh limiter instance instead of waiting).

### AC-004: Per-IP limit on reset requests

Given 3 reset requests from one client IP within 60 s (different emails), when a fourth arrives from that IP,
then the response is `429 rate_limited` with a whole-second `Retry-After` header and no message is sent.

- Negative: Given that state, when a request comes from another IP, then it is answered `200 {}`.
- Edge: Given the per-email limit for `ada@example.com` is reached **and** the per-IP limit for the caller
  is reached, when a request for `ada@example.com` arrives from that IP, then the response is `200 {}` (the
  per-email limit is checked first; see API Contract) and no message is sent.

### AC-005: Following the reset link

Given a reset token that is known, unused and at most 30 minutes old, when an anonymous browser sends
`GET /api/auth/reset-password/<token>?callbackURL=%2Freset-password`, then the response is `302` with
`Location` exactly `/reset-password?token=<token>`, no `Set-Cookie`, and the token can still be used once
with `POST /reset-password`.

- Negative: Given any of the following, when the link is followed, then the response is `302` with
  `Location` exactly `/reset-password?error=INVALID_TOKEN`: an unknown or tampered token; a token older
  than 30 minutes; a token already used; a token longer than 256 characters; `callbackURL` missing,
  repeated, or any value other than `/reset-password` (for example `https://evil.example`).
- Edge: `Location` is never an absolute URL and never any path other than `/reset-password` (the wrapper
  rewrites the library's absolute redirect, like `verify-email` does).

### AC-006: Successful reset

Given a valid token for `ada@example.com` and a `newPassword` the policy accepts, when an anonymous client
posts `POST /api/auth/reset-password` with `{ newPassword, token }`, then the response is `200 {}` without a
session cookie, `POST /sign-in/email` with the new password answers `200`, and with the old password
answers `401 invalid_credentials`.

- Negative: Given the same token, when it is posted a second time (any password), then the response is
  `400 invalid_token` and the password set by the first reset still works.
- Edge: Given two concurrent `POST /reset-password` calls with one token and two different acceptable
  passwords, when both complete, then exactly one answers `200` and the other `400 invalid_token`, and only
  the password of the `200` call signs Ada in. This relies on the library's atomic
  `consumeVerificationValue` (see Facts); synapse adds no guard, and this integration test pins it.
- Edge: a `?token=` in the query string of `POST /reset-password` is ignored; only the body token counts.

### AC-007: Every earlier session is revoked

Given `ada@example.com` holds two sessions created before the reset (two separate sign-ins), when a reset
with a valid token succeeds, then `GET /api/me` with either old session cookie answers `401 unauthenticated`
and no row for Ada remains in `auth_sessions`.

- Negative: Given `bob@example.com` holds a session, when Ada resets her password, then `GET /api/me` with
  Bob's cookie still answers `200` with Bob's user.

### AC-008: Invalid, used or expired token

Given any of the following tokens, when `POST /api/auth/reset-password` is posted with an acceptable
`newPassword`, then the response is exactly `400` with the `invalid_token` body from the API Contract, the
stored password hash is unchanged, and the account's sessions are kept:

- a token already used for a reset;
- a token issued more than 30 minutes ago (`now > issuedAt + 1 800 000 ms`; at exactly 30 minutes it is
  still accepted, as the library compares `expiresAt < now`);
- an unknown or tampered token;
- a token whose account no longer exists (library code `USER_NOT_FOUND` is mapped to `invalid_token`).

- Negative: the response never contains the library message, the token or a user id, and no
  `auth_library_error` line is logged for these cases (they are mapped, not unexpected).

### AC-009: Password policy on reset

Given a valid token, when `newPassword` is on the common list, is breached (HIBP stub hit), has fewer than
15 or more than 128 code points after NFKC, then the response is `400 password_rejected` with
`details` exactly `[{ "path": "newPassword", "message": "<reason>" }]` (`common`, `breached`, `too_short`,
`too_long`), the password hash is unchanged, the sessions are kept, and the token is **not** consumed (a
second attempt with an acceptable password succeeds).

- Negative: Given a body where the length of `newPassword` is not the only problem (for example the token is
  also missing), when posted, then the response is `400 validation_failed`.
- Edge: Given an unknown token and a common `newPassword`, when posted, then the response is
  `400 password_rejected` (the policy runs before the token check; ASSUMPTION-4).
- Edge: Given the per-IP limit of AC-014 for `POST /reset-password` is reached, when posted, then the
  response is `429 rate_limited` and HIBP is not called.

### AC-010: Account words on reset

Given a valid token for the account `ada.lovelace@example.com` with display name `Ada Countess of Lovelace`,
when `newPassword` normalizes to the email, the email's local part or the display name (as defined by the
policy's step 2), then the response is `400 password_rejected` with reason `common`.

- Negative: Given an unknown, used or expired token, when `newPassword` equals a guessed email, then only
  the word `synapse` and the common list apply (no account lookup leaks through a different answer), and the
  response is `400 invalid_token` for an otherwise acceptable password.

### AC-011: Reset body validation

Given `POST /api/auth/reset-password` with `token` missing, empty or longer than 256 characters,
`newPassword` missing or not a string, an extra field, a non-JSON body or a wrong `Content-Type`, when posted,
then the response is `400 validation_failed` with `details` naming the field, and the library is not called.

- Negative: Given a valid body without an `Origin` header, when posted, then the response is
  `403 origin_rejected` and the password is unchanged.

### AC-012: Tokens stored hashed, nothing sensitive logged

Given a reset was requested for a known email, when `auth_verifications` is read, then no row's
`identifier` or `value` contains the raw token, and the row for the reset has `expires_at` 30 minutes after
creation.

- Negative: Given a full flow (request known and unknown, follow link, reset, failed reset), when the log
  lines are scanned, then none contains the email address, the token, the new password or the reset URL
  (the development outbox `mail captured` line is out of this check, as in story 10).

### AC-013: Only the three routes are mounted

Given the allowlist, when the three routes of this story are called with their documented method, then they
reach the library; when `GET /api/auth/reset-password` (no token), `POST /api/auth/reset-password/<token>`,
`GET /api/auth/request-password-reset`, `GET /api/auth/reset-password/a/b` or the library alias
`POST /api/auth/forget-password` is called, then the response is `404 not_found`.

- Negative: `POST /api/auth/change-email` and `POST /api/auth/change-password` still answer `404 not_found`
  (story 14).

### AC-014: Per-IP limit on reset submissions

Given `RATE_LIMIT_CUSTOM_RULES` holds a new entry `'/reset-password': { window: 60, max: 5 }`
(`RESET_PASSWORD_RATE_RULE`, ASSUMPTION-10), and 5 `POST /api/auth/reset-password` calls from one client IP
within 60 s (any tokens, valid or not), when a sixth arrives from that IP, then the response is
`429 rate_limited` with a whole-second `Retry-After` header, the password policy (and so HIBP) is not
called, and no password or session changes.

- Negative: Given that state, when a call with a valid token and an acceptable password comes from another
  IP, then it answers `200 {}`.
- Edge: the `GET /api/auth/reset-password/:token` route keeps the library default (100 per 10 s); it calls
  no external service and changes nothing.

## BDD Acceptance Test Scenarios

```gherkin
Feature: Password reset by email

  Background:
    Given the outbox mail transport and HIBP stubbed
    And a verified account "ada@example.com" with display name "Ada" and password "old-password-long-enough"

  Scenario: A known email receives a reset link
    When a client posts "/api/auth/request-password-reset" with email "ada@example.com" and redirectTo "/reset-password"
    Then the response is 200 with body {}
    And the outbox holds one "reset-password" message to "ada@example.com"
    And its link starts with "<PUBLIC_ORIGIN>/api/auth/reset-password/" and ends with "?callbackURL=%2Freset-password"

  Scenario: An unknown email gets the same answer and no mail
    When a client posts "/api/auth/request-password-reset" with email "nobody@example.com"
    Then the response matches the known-email response in status, body and header names
    And the outbox holds no message for "nobody@example.com"

  Scenario: A foreign redirectTo is rejected
    When a client posts "/api/auth/request-password-reset" with redirectTo "https://evil.example/x"
    Then the response is 400 "validation_failed" with a detail on "redirectTo"
    And no message is sent

  Scenario: A request without Origin is refused
    When a client posts "/api/auth/request-password-reset" without an Origin header
    Then the response is 403 "origin_rejected"

  Scenario: The fourth request for one email in an hour sends nothing
    Given 3 reset requests for "ada@example.com" within the hour
    When a fourth reset request for "ada@example.com" arrives from another IP
    Then the response is 200 with body {}
    And the outbox still holds 3 messages for "ada@example.com"
    And an info log "email_send_limited" with route "request-password-reset" holds no email address

  Scenario: The limit for one email does not affect another
    Given the per-email limit is reached for "ada@example.com"
    When a reset is requested for a known account "bob@example.com"
    Then Bob receives a "reset-password" message

  Scenario: The fourth request from one IP in a minute is limited
    Given 3 reset requests from IP "203.0.113.7" within 60 seconds
    When a fourth request comes from "203.0.113.7"
    Then the response is 429 "rate_limited" with a whole-second Retry-After header

  Scenario: Another IP is not affected by one IP's limit
    Given 3 reset requests from IP "203.0.113.7" within 60 seconds
    When a reset request for "ada@example.com" comes from IP "198.51.100.9"
    Then the response is 200 with body {}
    And Ada receives a "reset-password" message

  Scenario: Breaking both limits answers like the per-email limit
    Given the per-email limit is reached for "ada@example.com"
    And 3 reset requests from IP "203.0.113.7" within 60 seconds
    When a reset request for "ada@example.com" comes from "203.0.113.7"
    Then the response is 200 with body {}
    And no message is sent

  Scenario: A valid link redirects to the reset page
    Given Ada requested a reset and the link token is "T"
    When a browser gets "/api/auth/reset-password/T?callbackURL=%2Freset-password"
    Then the response is 302 with Location "/reset-password?token=T"
    And the token "T" can still reset the password

  Scenario Outline: An invalid link redirects to the error page
    When a browser follows a reset link with <problem>
    Then the response is 302 with Location "/reset-password?error=INVALID_TOKEN"

    Examples:
      | problem                                   |
      | an unknown token                          |
      | a token older than 30 minutes             |
      | a token already used                      |
      | a token of 257 characters                 |
      | callbackURL "https://evil.example"        |
      | no callbackURL                            |
      | two callbackURL values                    |

  Scenario: A valid reset sets the password and revokes every session
    Given Ada is signed in on two devices
    And Ada requested a reset with token "T"
    When a client posts "/api/auth/reset-password" with token "T" and an acceptable newPassword
    Then the response is 200 with body {} and no session cookie
    And "/api/me" with either old session answers 401 "unauthenticated"
    And Ada signs in with the new password
    And signing in with the old password answers 401 "invalid_credentials"

  Scenario: Another account's session survives
    Given Bob is signed in
    When Ada completes a reset
    Then "/api/me" with Bob's session answers 200 with Bob's user

  Scenario: A used token is refused
    Given Ada reset her password with token "T"
    When a client posts "/api/auth/reset-password" with token "T" again
    Then the response is 400 "invalid_token"

  Scenario: Two concurrent resets with one token
    Given Ada requested a reset with token "T"
    When two clients post "/api/auth/reset-password" with token "T" at the same time, with passwords "P1" and "P2"
    Then exactly one response is 200 and the other is 400 "invalid_token"
    And only the password of the 200 call signs Ada in

  Scenario: An expired token is refused
    Given Ada's token "T" was issued 30 minutes and 1 second ago
    When a client posts "/api/auth/reset-password" with token "T" and an acceptable newPassword
    Then the response is 400 "invalid_token"
    And the old password still signs Ada in

  Scenario: An unknown token is refused
    When a client posts "/api/auth/reset-password" with token "not-a-real-token" and an acceptable newPassword
    Then the response is 400 "invalid_token" with message "The reset link is invalid or has expired."

  Scenario Outline: A rejected new password keeps the token usable
    Given Ada requested a reset with token "T"
    When a client posts "/api/auth/reset-password" with token "T" and a <kind> newPassword
    Then the response is 400 "password_rejected" with detail path "newPassword" and message "<reason>"
    And the old password still signs Ada in
    And token "T" with an acceptable password then answers 200

    Examples:
      | kind                    | reason    |
      | common                  | common    |
      | breached                | breached  |
      | 14-code-point           | too_short |
      | 129-code-point          | too_long  |
      | equal to Ada's email    | common    |

  Scenario: A guessed email as password with an invalid token reveals nothing
    Given no valid token "not-a-real-token"
    When a client posts "/api/auth/reset-password" with token "not-a-real-token" and newPassword "ada@example.com" (15 code points, not on the common list)
    Then the response is 400 "invalid_token"
    And the response is the same as for any other acceptable password with that token

  Scenario: The sixth reset submission from one IP in a minute is limited
    Given 5 posts to "/api/auth/reset-password" from IP "203.0.113.7" within 60 seconds
    When a sixth post comes from "203.0.113.7"
    Then the response is 429 "rate_limited" with a whole-second Retry-After header
    And HIBP is not called

  Scenario: A reset submission from another IP is not limited
    Given 5 posts to "/api/auth/reset-password" from IP "203.0.113.7" within 60 seconds
    When a post with Ada's valid token and an acceptable password comes from IP "198.51.100.9"
    Then the response is 200 with body {}

  Scenario: A missing token is a validation failure
    When a client posts "/api/auth/reset-password" with only newPassword
    Then the response is 400 "validation_failed" with a detail on "token"

  Scenario: The token is stored hashed
    When Ada requests a reset
    Then no "auth_verifications" row contains the raw token

  Scenario: Nothing sensitive reaches the log
    Given a full flow: reset requested for "ada@example.com" and "nobody@example.com", link followed, a rejected reset and a successful reset
    When the log lines are scanned, leaving out the development outbox "mail captured" line
    Then no line contains "ada@example.com", "nobody@example.com", the token, either new password or the reset URL

  Scenario: Unlisted reset paths are not mounted
    When a client posts "/api/auth/forget-password"
    Then the response is 404 "not_found"
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | Route matching for `GET /reset-password/:token`; reset query parser; `rewriteLibraryError` for `INVALID_TOKEN` and `USER_NOT_FOUND`; length mapping on `newPassword`; reset link builder; `sendResetPassword` callback; hook context for reset |
| **Unit Tests (Frontend)** | Not Applicable | Backend only; pages are story 16 |
| **API Integration Tests** | Required | AC-001 to AC-014 through the public app (`createAuthHarness`, outbox, HIBP stubbed) |
| **E2E / Playwright Tests** | Not Applicable | Backend only; the forgot-and-reset journey is story 18 |
| **Accessibility (WCAG 2.1 AA)** | Not Applicable | No UI in this story |
| **Translations / i18n** | Not Applicable | The `reset-password` template and its `en` strings already exist; no new user-facing string except the `invalid_token` API message, which follows the existing English-only API messages |
| **Role-Based / Authorization** | Required | Integration: routes work without a session; the token alone authorizes the change, and only for its own account; another account's sessions are untouched (AC-007) |
| **Security (OWASP)** | Required | Integration: enumeration (AC-001), open redirect (AC-002, AC-005), token single-use and expiry (AC-006, AC-008), hashed storage and logs (AC-012), limits (AC-003, AC-004, AC-014), allowlist (AC-013) |

### Unit Tests (Backend)

- **What**: `findAllowedRoute` (or its replacement) matches `GET /api/auth/reset-password/<one segment>` and
  nothing deeper, plus the two `POST` routes exactly; the reset query parser accepts exactly one
  `callbackURL` equal to `/reset-password` and a token of 1 to 256 characters; `rewriteLibraryError(400,
  'INVALID_TOKEN' | 'USER_NOT_FOUND')` gives `invalid_token`; `parseAuthBody` on `/reset-password` turns a
  length-only failure into `password_rejected` with path `newPassword`; the reset link builder encodes the
  token and the fixed `callbackURL`; `sendResetPassword` sends one `reset-password` message without awaiting
  and logs only `kind` and `userId` on failure; the hook loads the account words for a valid token and uses
  `{}` otherwise.
- **Why**: AC-005, AC-008, AC-009, AC-010, AC-013, AC-001.
- **Watch out for**: keep `lengthReasonOf` keyed on `params.reason`, never the message text; the hook's
  token lookup must not throw on an unknown token (it falls back to `{}`); the verification identifier is
  hashed, so look it up through the library's `internalAdapter.findVerificationValue`, never by raw SQL.

### API Integration Tests

- **What**: every AC through `app.request`; expiry by moving `expires_at` of the verification row back (or a
  fake `Date`), not by waiting; the concurrent-use case with `Promise.all`; the known/unknown comparison on
  status, body and header names.
- **Why**: all story AC; `tasks.md` TASK-007 asks for a session from before the reset being rejected.
- **Watch out for**: update the story 12 `it.each` that expects `404` for `request-password-reset`; keep
  each test under the per-IP rules (3 per 60 s on request, 5 per 60 s on reset) or use distinct
  `X-Forwarded-For` values; add a unit assertion that `RATE_LIMIT_CUSTOM_RULES['/reset-password']` equals
  `RESET_PASSWORD_RATE_RULE`; the concurrent-use test must send both calls before awaiting either, and
  assert which password works, not only the status codes; the
  mail is sent without waiting, so wait for the outbox with a polling helper, not a fixed sleep; story 11's
  direct-handler reset tests must keep passing.

### Role-Based / Authorization

- **What**: no cookie needed on any of the three routes; a token for Ada cannot change Bob's password; Bob's
  session survives Ada's reset.
- **Why**: AC-006, AC-007.
- **Watch out for**: a signed-in caller resetting their own password also loses the current session.

### Security (OWASP)

- **What**: A01 (token authorizes one account), A04/A07 (enumeration, limits, single use, 30-minute
  expiry), A09 (no token, email, password or link in logs), open redirect via `redirectTo` and
  `callbackURL`.
- **Why**: AC-001 to AC-006, AC-008, AC-012, AC-014 (the reset route calls HIBP, so without AC-014 an
  anonymous caller could use the server to query HIBP at 100 requests per 10 s with made-up tokens).
- **Watch out for**: the library writes a `warn` for unknown emails; it reaches the app log only as
  `auth_library_log` without text, which is acceptable but means log volume differs between the two cases
  (operators only).

## Assumptions Made

- ASSUMPTION-1 (fills: link format; design gives the route only): synapse builds the email link itself from
  the library's `token`, as `buildVerificationUrl` does: `<PUBLIC_ORIGIN>/api/auth/reset-password/<token>?callbackURL=%2Freset-password`.
- ASSUMPTION-2 (fills: redirect form; the library emits an absolute URL): the wrapper answers with the
  relative `Location` values in AC-005, matching `verify-email`.
- ASSUMPTION-3 (fills: unverified accounts; not specified): an unverified account can request and complete a
  reset; the reset does not mark the email verified, so sign-in afterwards still answers
  `403 email_not_verified` and sends a verification email (library behaviour). See Open Question 2.
- ASSUMPTION-4 (fills: order of checks; not specified): body validation, then limits, then the password
  policy, then the token, which is the library's order. An invalid token with a weak password answers
  `password_rejected`. See Open Question 3.
- ASSUMPTION-5 (fills: design's "the story documents which applies" for reset context): the hook loads the
  user from the token through the library adapter, so account words apply on reset (AC-010). See Open
  Question 1.
- ASSUMPTION-6 (fills: earlier tokens; not specified): requesting a new link or completing a reset does not
  invalidate other unused tokens of the same account; each expires on its own after 30 minutes (library
  behaviour). See Open Question 4.
- ASSUMPTION-7 (fills: sign-in lockout; not specified): a successful reset does not clear a running
  `SignInThrottle` lockout for that email (15 minutes at most).
- ASSUMPTION-8 (fills: `invalid_token` message; design gives the code only): `The reset link is invalid or
  has expired.`
- ASSUMPTION-9 (fills: `USER_NOT_FOUND`): a token whose account was deleted answers `400 invalid_token`, not
  `500`.
- ASSUMPTION-10 (fills: per-IP limit on `POST /reset-password`; design.md leaves it at the library default of
  100 per 10 s): a new custom rule of 5 per 60 s per IP, as `RESET_PASSWORD_RATE_RULE` in `limits.ts`. Safest
  choice: the route runs the password policy, and so HIBP, before the token check (ASSUMPTION-4), so the
  default would let anyone turn the server into an HIBP query relay with made-up tokens. 5 matches sign-in,
  the other credential route, and leaves room for a real user whose first passwords are rejected. Departs
  from design.md's Rate limits table, which should gain the row. See Open Question 5.
- ASSUMPTION-11 (fills: limiter order; reviewer finding): the per-email limit runs before the per-IP limit, as
  in story 12, so a request breaking both answers `200 {}` (API Contract).
- ASSUMPTION-12 (fills: concurrent single use): the library's atomic `consumeVerificationValue` is the only
  guard; it is per process, which holds while synapse runs as one Node process. A move to several processes
  would need a database-level guard (see Discovered Requirements).

## Discovered Requirements

- **Referrer leak of the token on `/reset-password`** (story 16): the page URL carries the token in the query;
  the page should send `Referrer-Policy: no-referrer` (or the app-wide header should) and load no third-party
  resources. Suggested AC: "Given `/reset-password?token=...`, when the page loads, then the response has
  `Referrer-Policy: no-referrer`." Discovered during refinement of story 13.
- **Invalidate other reset tokens after a reset** (if Open Question 4 is answered "invalidate"): would need a
  hook on the verification table or an `onPasswordReset` cleanup, and its own integration test.
- **Design update for the reset submission limit** (this story, `@plan` or the doc owner): add
  `POST /reset-password` 5 per minute per IP to the Rate limits table in
  `features/accounts-and-sign-in/design.md`, so the design and `limits.ts` agree (ASSUMPTION-10).
- **Single use across processes** (only if synapse ever runs more than one server process): the
  library's consume lock is in-process; a multi-process deployment would need the delete to be checked by
  affected rows or a unique marker. Not needed for the current single-process VPS deployment.
- **Notify the account owner after a password change** (PRD does not ask for it): a "your password was
  changed" message after reset and change-password. Candidate for a later story.

## Open Questions

### Blocking

None.

### Non-blocking

1. **Account words on reset** (AC-010): (a) load the user from the token in the hook and apply email, local
   part and display name (assumed, matches design.md); (b) keep story 11's `synapse`-only context and drop
   AC-010.
2. **Unverified account resets** (AC-001, ASSUMPTION-3): (a) allowed, email stays unverified (assumed,
   library behaviour); (b) allowed and the successful reset marks the email verified, since the link proves
   inbox ownership; (c) no mail for unverified accounts.
3. **Check order** (AC-009, ASSUMPTION-4): (a) policy before token, so an invalid token with a weak password
   answers `password_rejected` (assumed, library order); (b) token first, so an invalid token always answers
   `invalid_token`.
4. **Other unused tokens** (ASSUMPTION-6): (a) stay valid until their own 30 minutes pass (assumed, library
   behaviour); (b) are removed when a reset succeeds.
5. **Per-IP limit on `POST /reset-password`** (AC-014, ASSUMPTION-10): (a) new rule, 5 per 60 s (assumed);
   (b) 3 per 60 s, like the mail routes; (c) keep the library default of 100 per 10 s and accept the HIBP
   relay risk (drops AC-014).
