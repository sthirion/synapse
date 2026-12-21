# Requirements: 14 — Account management endpoints

- **Tracker story**: [#14](https://github.com/sthirion/synapse/issues/14)
- **Scope**: backend (`apps/server`, `packages/shared`)
- **Feature specs**: `.github/memorybank/features/accounts-and-sign-in/` (design.md: API Contracts, Rate limits, Mail; tasks.md: TASK-008)
- **Depends on**: #10 (sign-up, sessions, `requireUser`, `GET /api/me`), #11 (password policy hook), #12 (rate limits), #13 (reset, path redaction, scoped error rewrite)
- **Out of scope**: workspace ownership checks before deletion (`user.deleteUser.beforeDelete`, story #22); the account page UI (frontend story); E2E journeys (story #18); `/set-password`, `/delete-user/callback` and every other library route not listed below

## What exists already (checked in code)

| Item | State | Gap this story closes |
| --- | --- | --- |
| Shared schemas `changePasswordRequest`, `updateDisplayNameRequest`, `changeEmailRequest`, `deleteAccountRequest` (`packages/shared/src/auth/requests.ts`) | Present, strict | Not wired into `BODY_SCHEMAS` in `auth-routes.ts` |
| Mail templates `change-email-approve`, `change-email-verify`, `account-deleted` (`apps/server/src/mail/templates.ts`) | Present | No library callback sends them. The outcome depends on `user.changeEmail.sendChangeEmailConfirmation` (sends `change-email-approve` to the current address), `emailVerification.sendVerificationEmail` (sends `change-email-verify` to the new address) and `user.deleteUser.afterDelete` (sends `account-deleted`). The routes also need the flags `user.changeEmail.enabled: true` and `user.deleteUser.enabled: true`; without the latter `delete-user` answers `404` (`update-user.mjs` L306). If `sendChangeEmailConfirmation` is missing, the library silently switches to a one-step flow that mails a verify link straight to the new address; AC-005 ("no message to the new address") catches this |
| Password hook (`password-hook.ts`) | Covers `/change-password` (`newPassword`, session context words) | None; `LENGTH_MAPPED_FIELDS` in `auth-routes.ts` lacks `/change-password`, so a short `newPassword` answers `validation_failed` instead of `password_rejected` |
| Per-IP rule `'/change-email': 3 per 60 s` (`limits.ts`) | Present | Per-recipient `EmailSendLimiter` not applied (`emailOf` reads `email`, the body has `newEmail`); no rule for `/change-password`, `/delete-user` |
| `rewriteLibraryError` | Maps `INVALID_PASSWORD` to `validation_failed` (sign-up/sign-in path) | Library `INVALID_PASSWORD` on change-password and delete-user must become `invalid_current_password`, scoped by path; library `401 UNAUTHORIZED` currently becomes `500 internal_error` |
| `GET /verify-email` (`parseVerifyQuery`) | Accepts only `callbackURL=/verify-email`; locations limited to `/verify-email[?error=...]` | Change-email links need their own callbacks and redirects |
| Request-log path redaction (`loggablePath`) | Reset link only | No new route carries a token in its path (change-email tokens are in the query, which the request log never writes); nothing to add |
| Specs asserting 404 for these routes | `auth-password-reset.spec.ts` L1060-1061, `auth-security.spec.ts` L42, `auth-routes.test.ts` L82/91/436/649, `auth-password-policy.spec.ts` L761, `auth-rate-limits.spec.ts` L318 | Must be updated to the new behaviour, not deleted |

Library behaviour confirmed in the installed better-auth (`node_modules/better-auth/dist/api/routes/update-user.mjs`, `email-verification.mjs`):

- `delete-user` with a `password` skips the `freshAge` check entirely, so `session.freshAge: 0` should not be needed; the AC still test a session older than one day.
- `delete-user` sends a verification mail instead of deleting when `sendDeleteAccountVerification` is configured: it must stay unset.
- `change-email` for an address that belongs to another account answers `200 { status: true }` and sends no mail.
- `change-email` with the current address answers `400` with no code ("Email is the same"). The library error carries no usable `code`, and errors are never matched by message text (`auth-routes.ts` L147), so the server wrapper compares the normalized `newEmail` with the session email before calling the library (AC-009).
- The library does not bind `callbackURL` to the change-email JWT; it only reads the token's `requestType` claim (`change-email-confirmation` for the approve link, `change-email-verification` for the verify link; sign-up tokens carry no `requestType`). The callback check in AC-008 is therefore made on that claim.
- Change-email tokens are signed JWTs (no `auth_verifications` row), valid for `emailVerification.expiresIn` (24 h). The approve link is replayable until it expires; each replay sends a new verification mail to the new address. The verify link stops working once the email has changed.
- The library sends the second mail (to the new address) through `sendVerificationEmail`, so that callback must tell a change-email send apart from a sign-up verification and send kind `change-email-verify`.
- `change-password` with `revokeOtherSessions: true` deletes **all** the user's sessions and issues a new session cookie for the caller: the caller's previous session token stops working, the new one works.

## API Contract

All routes are under `/api/auth`. POST bodies are JSON, validated by the strict shared schemas before the library sees them. Every POST needs `Origin` equal to the public origin. Success bodies are `{}` (library bodies never reach the client). Errors use the `ApiError` shape.

| Method and path | Body | Success | Errors |
| --- | --- | --- | --- |
| `POST /change-password` | `{ currentPassword, newPassword, revokeOtherSessions: true }` | `200 {}`, new session cookie | `400 invalid_current_password`, `400 password_rejected`, `400 validation_failed`, `401 unauthenticated`, `403 origin_rejected`, `429 rate_limited` |
| `POST /update-user` | `{ name }` | `200 {}` | `400 validation_failed`, `401 unauthenticated`, `403 origin_rejected`, `429 rate_limited` |
| `POST /change-email` | `{ newEmail, callbackURL: "/account?email=changed" }` | `200 {}` | `400 validation_failed`, `401 unauthenticated`, `403 origin_rejected`, `429 rate_limited` |
| `GET /verify-email?token&callbackURL` (change-email tokens) | | `302` (see AC-006, AC-007, AC-008) | Error redirects only, never a JSON error |
| `POST /delete-user` | `{ password }` | `200 {}`, session cookie cleared | `400 invalid_current_password`, `400 validation_failed`, `401 unauthenticated`, `403 origin_rejected`, `429 rate_limited` |

Examples:

```json
POST /api/auth/change-password
{ "currentPassword": "old correct horse battery", "newPassword": "a brand new long passphrase", "revokeOtherSessions": true }

200
{}
```

```json
400
{ "error": { "code": "invalid_current_password", "message": "Current password is incorrect." } }
```

```json
400
{ "error": { "code": "password_rejected", "message": "<PASSWORD_REJECTED_MESSAGE>", "details": [{ "path": "newPassword", "message": "breached" }] } }
```

```json
POST /api/auth/update-user
{ "name": "Ada", "email": "x@example.com" }

400
{ "error": { "code": "validation_failed", "message": "Request is invalid.", "details": [{ "path": "", "message": "Unrecognized field." }] } }
```

```json
POST /api/auth/change-email
{ "newEmail": "ada.new@example.com", "callbackURL": "/account?email=changed" }

200
{}
```

```json
401
{ "error": { "code": "unauthenticated", "message": "<same message as GET /api/me without a session>" } }
```

The exact `invalid_current_password` message text is the implementer's choice; it must not mention the account, the email or the library.

## Requirements

- **REQ-ACCT-001**: The system shall let a signed-in presenter change their password when the current password is correct and the new one passes the password policy, signing out every other session. Actor: signed-in presenter. Priority: Must. Story AC 1, 2.
- **REQ-ACCT-002**: The system shall let a signed-in presenter change their display name, and nothing else, through `update-user`. Priority: Must. Story AC 3.
- **REQ-ACCT-003**: The system shall change a signed-in presenter's email only after approval from the current inbox and verification of the new one, without revealing whether the new address is taken. Priority: Must. Story AC 4.
- **REQ-ACCT-004**: The system shall delete a signed-in presenter's account (user, sessions, identities) when the password is correct, on any valid session, clear the cookie and send `account-deleted`. Priority: Must. Story AC 5, 6.
- **REQ-ACCT-005**: The system shall answer `401 unauthenticated` on the four POST routes without a valid session, refuse them without the right `Origin`, and act only on the caller's own account. Priority: Must. Story AC 7.
- **REQ-ACCT-006**: The system shall rate-limit the new routes and keep passwords, tokens, links and email addresses out of logs and response bodies. Priority: Must. Design (Rate limits, Mail), story 13 patterns.

## Acceptance Criteria

Preconditions used throughout: "Ada" is a verified presenter with a credential identity, signed in; "session A" is the session making the request; "session B" is another session of Ada's (another browser). Every POST below carries the right `Origin` unless the AC says otherwise.

### AC-001: Change password with a wrong current password

- Given session A and a wrong `currentPassword` with a policy-compliant `newPassword`, when Ada posts `/change-password`, then the response is `400 invalid_current_password`, the stored password hash is unchanged, and sessions A and B both still answer `GET /api/me` with `200`.
- Negative (library code not leaked): the body contains neither `INVALID_PASSWORD` nor any library text, and the log has no `auth_library_error` entry for this request.

### AC-002: Change password with the correct current password signs out the other sessions

- Given session A and the correct `currentPassword` with an acceptable `newPassword`, when Ada posts `/change-password`, then the response is `200 {}` with a new session cookie; `GET /api/me` with that cookie answers `200`; `GET /api/me` with session B, and with session A's previous token, answers `401 unauthenticated`; sign-in with the new password succeeds and with the old password answers `401 invalid_credentials`.
- Negative: given `revokeOtherSessions` missing, `false`, or any extra field (`userId`, `email`), when posted, then `400 validation_failed`, nothing changes and the library is not called.

### AC-003: Change password applies the password policy

- Given session A, the correct `currentPassword`, and a `newPassword` that is too short, too long, common (including Ada's email, email local part or display name), or breached, when posted, then the response is `400 password_rejected` with `details[0]` `{ "path": "newPassword", "message": "too_short" | "too_long" | "common" | "breached" }` and the hash is unchanged.
- Edge: a `newPassword` of 14 code points after NFKC gives `too_short` and 129 gives `too_long` (both answered as `password_rejected`, not `validation_failed`); 15 and 128 are accepted.
- Edge: a wrong `currentPassword` together with a rejected `newPassword` answers `password_rejected` (the policy runs before the library checks the current password).

### AC-004: Update display name only

- Given session A and `{ "name": "  Grace  " }`, when Ada posts `/update-user`, then the response is `200 {}` and `GET /api/me` returns `displayName: "Grace"` (trimmed), with `email` and `emailVerified` unchanged.
- Negative: given a body with any field besides `name` (`email`, `image`, `emailVerified`, `id`, `displayName`), or `name` empty after trimming, over 50 code points, containing a control character, or not a string, when posted, then `400 validation_failed`, the unknown key's name is not echoed in `details`, and `GET /api/me` shows the old name.
- Edge: exactly 50 code points is accepted; an empty body `{}` is `400 validation_failed`.

### AC-005: Request an email change

- Given session A and a `newEmail` that belongs to no account, when Ada posts `/change-email` with `callbackURL: "/account?email=changed"`, then the response is `200 {}`, exactly one `change-email-approve` message goes to Ada's **current** address, no message goes to the new address, and `GET /api/me` still shows the old email.
- Negative: given `newEmail` that is not a valid email or over 254 characters, a `callbackURL` other than `/account?email=changed`, or any extra field, when posted, then `400 validation_failed` and no mail is sent.
- Edge: `newEmail` is trimmed and lowercased before use (`" ADA.New@Example.com "` is treated as `ada.new@example.com`).

### AC-006: Approve the change from the current inbox

- Given the approve link from AC-005, when it is followed (with or without a session), then the response is `302` to `/account?email=approved`, exactly one `change-email-verify` message goes to the **new** address, and `GET /api/me` still shows the old email.
- Negative: given the approve link followed while signed in as a **different** user, then the response is `302` to `/account?error=INVALID_USER`, no mail is sent and nothing changes.

### AC-007: Verify the new address completes the change

- Given the verify link from AC-006, when it is followed, then the response is `302` to `/account?email=changed`; `GET /api/me` (session A) shows the new email with `emailVerified: true`; sign-in with the new email and the unchanged password succeeds; sign-in with the old email answers `401 invalid_credentials`. Sessions A and B stay valid.
- Negative: given the same verify link followed a second time after the change, then `302` to `/account?error=INVALID_TOKEN` and the email stays the new one.

### AC-008: Broken or stale change-email links

- Given a change-email link with a tampered token, an expired token (older than 24 h), a missing or repeated `token` or `callbackURL`, or a token over 2048 characters, when it is followed, then the response is `302` to `/account?error=<CODE>` with `CODE` one of `TOKEN_EXPIRED`, `INVALID_TOKEN`, `USER_NOT_FOUND`, `INVALID_USER` (anything else becomes `INVALID_TOKEN`), and the email is unchanged.
- Callback bound to the token type: the approve callback (`/account?email=approved`) is accepted only with a token whose `requestType` claim is `change-email-confirmation`, and the verify callback (`/account?email=changed`) only with `change-email-verification`; the sign-up callback (`/verify-email`) is accepted only with a token that has no `requestType`. Given any other pairing (an approve token with the verify callback, a verify token with the approve callback, a sign-up token with either change-email callback, or a change-email token with the `/verify-email` callback), when the link is followed, then the response is `302` to the error location of the callback named in the link (`/account?error=INVALID_TOKEN` for a change-email callback, `/verify-email?error=INVALID_TOKEN` for the sign-up callback), the library is not called, no mail is sent, and neither the email nor `emailVerified` changes.
- Negative: no `Location` other than `/account?email=approved`, `/account?email=changed`, `/account?error=<CODE>` (change-email links) or the existing `/verify-email[?error=<CODE>]` (sign-up links) ever leaves `GET /verify-email`; sign-up verification links keep working exactly as before.
- Edge: given the new address was taken by another account between approval and verification, when the verify link is followed, then `302` to `/account?error=INVALID_TOKEN`, not a `500`, and neither account changes.

### AC-009: Email change is safe against enumeration

- Given a `newEmail` that already belongs to another account, when Ada posts `/change-email`, then the response is byte-for-byte the same `200 {}` (same status, body and headers apart from date and request id) as for a free address, no mail is sent to either account's address, and neither account changes.
- Given a `newEmail` equal to Ada's current email (in any case), when posted, then `400 validation_failed` with `details[0].path` `newEmail`, not `500`, the library is not called, and no mail is sent.

### AC-010: Delete account with a wrong password

- Given session A and a wrong `password`, when Ada posts `/delete-user`, then the response is `400 invalid_current_password`, the user, sessions and identity rows are intact, no cookie is cleared and no `account-deleted` mail is sent.
- Negative: given an empty `password`, a missing one, a password over 128 code points, or any extra field (`token`, `callbackURL`, `userId`), when posted, then `400 validation_failed` and nothing is deleted.

### AC-011: Delete account with the correct password

- Given session A and the correct `password`, when Ada posts `/delete-user`, then the response is `200 {}` with a `Set-Cookie` that expires the session cookie; Ada's rows in `users`, `auth_sessions` (sessions A and B) and `auth_identities` are gone; `GET /api/me` with session A or B answers `401 unauthenticated`; sign-in with Ada's credentials answers `401 invalid_credentials`; exactly one `account-deleted` message (no link) goes to Ada's address.
- Edge: the same holds when session A was created more than one day earlier (`created_at` moved back in the test).
- Edge: a mail transport failure does not fail the deletion (`200`, rows gone, one `warn` `mail_send_failed` with only `kind` and `userId`).
- Edge: after deletion the same address can sign up again as a new account.

### AC-012: No session

- Given no session cookie, an expired session, or a session that was signed out, when any of `/change-password`, `/update-user`, `/change-email`, `/delete-user` is posted, then the response is `401 unauthenticated` with the same body as `GET /api/me` without a session, whether the body is valid or not; the library makes no change, no mail is sent and no HIBP request is made.

### AC-013: Origin check

- Given a valid session and body, when any of the four POSTs is sent with no `Origin` or a foreign one, then the response is `403 origin_rejected` and nothing changes. `GET /verify-email` is not origin-checked (it is a link target).

### AC-014: Each route acts only on the caller's own account

- Given Ada's session and a body naming another user's id or email in any extra field, when any of the four POSTs is sent, then `400 validation_failed` (strict schemas leave no field that selects an account) and the other account is unchanged.
- Given Ada's session and Bob's correct password, when Ada posts `/delete-user`, then `400 invalid_current_password` and neither account is deleted; the same holds for `currentPassword` on `/change-password`.
- Given Bob's change-email link followed in Ada's session, then `302` to `/account?error=INVALID_USER` and neither account changes (AC-006).

### AC-015: Rate limits

- Given 3 `/change-email` requests from one IP within 60 s, when a fourth arrives, then `429 rate_limited` with `Retry-After` (existing library rule).
- Given 3 change-email mails sent to one recipient within an hour (approve mails counted against the current address, verify mails against the new address), when a fourth would be sent, then the request or link still answers as it would on success (`200 {}` or the success redirect), no mail is sent, and one `info` `email_send_limited` with `route: "change-email"` is logged without the address.
- Given 5 `/change-password` or 5 `/delete-user` requests from one IP within 60 s, when a sixth arrives, then `429 rate_limited` with `Retry-After`.

### AC-016: Nothing sensitive in logs or bodies

- Given a full flow (wrong and correct change-password, update-user, change-email with approve and verify links, a taken address, wrong and correct delete-user), when it has run, then no log line contains any password, the old or new email address, the display name, a change-email token or link, or a session token; and no response body contains a token, a password, a library error code or the other account's data.
- Library failures that the rewrite does not map are logged once as `auth_library_error` with `requestId`, `status` and `libraryCode` only, and answered `500 internal_error`.

### AC-017: Route allowlist

- The allowlist gains exactly `POST /change-password`, `POST /update-user`, `POST /change-email` and `POST /delete-user`; `GET /verify-email` is already listed. `GET /delete-user/callback`, `POST /set-password`, `POST /revoke-sessions`, `GET /list-sessions`, `POST /update-user/` and case variants still answer `404 not_found` without calling the library. The earlier specs that asserted `404` for the four routes are changed to the new behaviour.

## BDD Scenarios

```gherkin
Feature: Change password

  Scenario: Wrong current password is refused
    Given Ada is signed in with session A and also has session B
    When Ada posts /api/auth/change-password with a wrong currentPassword
    Then the response is 400 invalid_current_password
    And sessions A and B both still answer GET /api/me with 200

  Scenario: Correct current password signs out the other sessions
    Given Ada is signed in with session A and also has session B
    When Ada posts /api/auth/change-password with the correct currentPassword and an acceptable newPassword
    Then the response is 200 {} with a new session cookie
    And GET /api/me with the new cookie answers 200
    And GET /api/me with session B answers 401 unauthenticated
    And signing in with the old password answers 401 invalid_credentials

  Scenario: A breached new password is rejected
    Given Ada is signed in
    When Ada posts /api/auth/change-password with the correct currentPassword and a breached newPassword
    Then the response is 400 password_rejected with details path newPassword and message breached

  Scenario: A too short new password is answered as password_rejected
    Given Ada is signed in
    When Ada posts /api/auth/change-password with a newPassword of 14 code points
    Then the response is 400 password_rejected with message too_short

  Scenario: A wrong current password with a rejected new password answers password_rejected
    Given Ada is signed in
    When Ada posts /api/auth/change-password with a wrong currentPassword and a breached newPassword
    Then the response is 400 password_rejected with details path newPassword and message breached
    And the stored password hash is unchanged

  Scenario: revokeOtherSessions false is refused
    Given Ada is signed in
    When Ada posts /api/auth/change-password with revokeOtherSessions false
    Then the response is 400 validation_failed
```

```gherkin
Feature: Update display name

  Scenario: New display name is saved
    Given Ada is signed in
    When Ada posts /api/auth/update-user with name "  Grace  "
    Then the response is 200 {}
    And GET /api/me returns displayName "Grace"

  Scenario: Any other field is refused
    Given Ada is signed in
    When Ada posts /api/auth/update-user with name "Grace" and email "x@example.com"
    Then the response is 400 validation_failed
    And GET /api/me still returns the old display name and email

  Scenario: An empty display name is refused
    Given Ada is signed in
    When Ada posts /api/auth/update-user with name "   "
    Then the response is 400 validation_failed
```

```gherkin
Feature: Change email

  Scenario: Two-step email change
    Given Ada is signed in and ada.new@example.com belongs to no account
    When Ada posts /api/auth/change-email with newEmail ada.new@example.com
    Then the response is 200 {}
    And Ada's current address receives a change-email-approve message
    And GET /api/me still shows the old email
    When the approve link is followed
    Then the response is 302 to /account?email=approved
    And ada.new@example.com receives a change-email-verify message
    And GET /api/me still shows the old email
    When the verify link is followed
    Then the response is 302 to /account?email=changed
    And GET /api/me shows ada.new@example.com with emailVerified true

  Scenario: A taken address gets the same answer and no mail
    Given Ada is signed in and bob@example.com belongs to Bob
    When Ada posts /api/auth/change-email with newEmail bob@example.com
    Then the response is 200 {} exactly as for a free address
    And no mail is sent to Ada or Bob
    And neither account changes

  Scenario: The current address is refused
    Given Ada is signed in
    When Ada posts /api/auth/change-email with her own email in upper case
    Then the response is 400 validation_failed with details path newEmail

  Scenario: Another user's session cannot approve the change
    Given Ada requested an email change and Bob is signed in
    When Bob follows Ada's approve link
    Then the response is 302 to /account?error=INVALID_USER
    And no change-email-verify message is sent

  Scenario: A used verify link fails
    Given Ada completed an email change
    When the same verify link is followed again
    Then the response is 302 to /account?error=INVALID_TOKEN

  Scenario: A tampered token fails
    Given Ada requested an email change
    When the approve link is followed with one character of the token changed
    Then the response is 302 to /account?error=INVALID_TOKEN
    And the email is unchanged

  Scenario Outline: A token is accepted only with its own callback
    Given a <token> token
    When it is followed with callbackURL <callback>
    Then the response is 302 to <location>
    And no mail is sent and the email and emailVerified are unchanged

    Examples:
      | token                      | callback                 | location                          |
      | change-email-confirmation  | /account?email=changed   | /account?error=INVALID_TOKEN      |
      | change-email-verification  | /account?email=approved  | /account?error=INVALID_TOKEN      |
      | sign-up verification       | /account?email=approved  | /account?error=INVALID_TOKEN      |
      | sign-up verification       | /account?email=changed   | /account?error=INVALID_TOKEN      |
      | change-email-confirmation  | /verify-email            | /verify-email?error=INVALID_TOKEN |
      | change-email-verification  | /verify-email            | /verify-email?error=INVALID_TOKEN |
```

```gherkin
Feature: Delete account

  Scenario: Wrong password keeps the account
    Given Ada is signed in
    When Ada posts /api/auth/delete-user with a wrong password
    Then the response is 400 invalid_current_password
    And Ada's user, sessions and identity still exist
    And no account-deleted message is sent

  Scenario: Correct password on an old session deletes everything
    Given Ada is signed in with a session created more than one day ago and has a second session
    When Ada posts /api/auth/delete-user with the correct password
    Then the response is 200 {} and the session cookie is expired
    And Ada's rows in users, auth_sessions and auth_identities are gone
    And GET /api/me with either session answers 401 unauthenticated
    And Ada's address receives one account-deleted message without a link

  Scenario: Another user's password does not delete
    Given Ada is signed in
    When Ada posts /api/auth/delete-user with Bob's password
    Then the response is 400 invalid_current_password
    And both accounts still exist
```

```gherkin
Feature: Protection of the account routes

  Scenario Outline: No session is refused
    Given no session cookie
    When <route> is posted with a valid body
    Then the response is 401 unauthenticated
    And no mail is sent

    Examples:
      | route                       |
      | /api/auth/change-password   |
      | /api/auth/update-user       |
      | /api/auth/change-email      |
      | /api/auth/delete-user       |

  Scenario Outline: A foreign Origin is refused
    Given Ada is signed in
    When <route> is posted with Origin https://evil.example
    Then the response is 403 origin_rejected
    And nothing changes

    Examples:
      | route                       |
      | /api/auth/change-password   |
      | /api/auth/update-user       |
      | /api/auth/change-email      |
      | /api/auth/delete-user       |

  Scenario Outline: An expired or signed-out session is refused
    Given Ada's session is <state>
    When <route> is posted with a valid body
    Then the response is 401 unauthenticated
    And no mail is sent and no HIBP request is made

    Examples:
      | state      | route                       |
      | expired    | /api/auth/change-password   |
      | signed out | /api/auth/change-password   |
      | expired    | /api/auth/update-user       |
      | signed out | /api/auth/update-user       |
      | expired    | /api/auth/change-email      |
      | signed out | /api/auth/change-email      |
      | expired    | /api/auth/delete-user       |
      | signed out | /api/auth/delete-user       |

  Scenario: Brute force of the current password is limited
    Given 5 change-password requests from one IP in the last minute
    When a sixth arrives
    Then the response is 429 rate_limited with Retry-After

  Scenario: Change-email mails are limited per recipient
    Given 3 change-email mails were sent to Ada's current address in the last hour
    When Ada posts /api/auth/change-email again with a free newEmail
    Then the response is 200 {}
    And no mail is sent
    And one info email_send_limited entry with route change-email is logged without the address

  Scenario Outline: Library routes outside the allowlist stay closed
    Given Ada is signed in
    When <request> is sent
    Then the response is 404 not_found
    And the library is not called

    Examples:
      | request                              |
      | GET /api/auth/delete-user/callback   |
      | POST /api/auth/set-password          |
      | POST /api/auth/revoke-sessions       |
      | GET /api/auth/list-sessions          |
      | POST /api/auth/update-user/          |
      | POST /api/auth/Change-Password       |

  Scenario: No secret reaches the logs
    Given the full account flow has run
    Then no log line contains a password, an email address, a display name or a change-email token
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | `parseAuthBody` for the four schemas (strict keys, length mapping on `newPassword`); `rewriteLibraryError` path-scoped `INVALID_PASSWORD` to `invalid_current_password`, `401` to `unauthenticated` (by library `code` only, never message text); the change-email wrapper's same-address check (normalized `newEmail` equal to the session email gives `validation_failed` on `newEmail` without calling the library); change-email query parser, `requestType`-to-callback pairing and redirect allowlist; mail callbacks choosing `change-email-approve`, `change-email-verify`, `account-deleted`; limiter keying |
| **Unit Tests (Frontend)** | Not Applicable | Backend-only story |
| **API Integration Tests** | Required | Every AC-001 to AC-017 through the real handler and migrated SQLite (`*.spec.ts`), using the outbox and log capture |
| **E2E / Playwright Tests** | Not Applicable | No UI; the journeys come in story #18 |
| **Accessibility (WCAG 2.1 AA)** | Not Applicable | No UI; mail templates already exist and are unchanged |
| **Translations / i18n** | Not Applicable | Only `en` templates ship and they already exist; no new user-facing strings beyond the `invalid_current_password` API message |
| **Role-Based / Authorization** | Required | Integration: `401` without, with expired and with signed-out sessions on all four (AC-012); own-account only (AC-014) |
| **Security (OWASP)** | Required | Integration: Origin check (AC-013), enumeration (AC-009), rate limits (AC-015), log and body leak guard (AC-016), allowlist (AC-017), redirect allowlist (AC-008) |

### Unit Tests (Backend)

- **What**: the pure functions in `auth-routes.ts` and `auth.ts` for the new routes; the mail callbacks (kind, recipient, link built from `config.publicOrigin`, fire and forget).
- **Why**: AC-002 to AC-005, AC-008 to AC-010, AC-015.
- **Watch out for**: `INVALID_PASSWORD` must stay `validation_failed` on sign-up and sign-in paths; only `/change-password` and `/delete-user` map it to `invalid_current_password` (same scoping as story 13's `invalid_token`). `sendVerificationEmail` serves both sign-up and change-email: test both branches. Do not echo unknown key names.

### API Integration Tests

- **What**: each AC with its negative cases; mail asserted through the outbox (`kind`, `to`, number of messages); rows asserted in `users`, `auth_sessions`, `auth_identities`.
- **Why**: all AC.
- **Watch out for**: after `change-password` the caller's cookie **changes**; take it from `Set-Cookie`. Age a session by updating `created_at` in the test database, not by waiting. Mail is fire and forget: wait on the outbox, not a fixed sleep. Assert byte-equal answers for taken and free addresses (AC-009). Use the leak-guard pattern from `auth-password-reset.spec.ts` (join `h.lines`, `not.toContain` each secret). Update the earlier specs that expected `404` for these routes.

### Role-Based / Authorization

- **What**: no session, expired session, signed-out session; another user's password, ids or link.
- **Why**: AC-012, AC-014.
- **Watch out for**: the `401` must come before body validation and before the password hook (no HIBP call); there are no roles yet, only "own account".

### Security (OWASP)

- **What**: Origin check, enumeration, per-IP and per-recipient limits, redirect allowlist, logs.
- **Why**: AC-008, AC-009, AC-013, AC-015, AC-016, AC-017.
- **Watch out for**: the approve link is a replayable JWT for 24 h; each replay sends a verify mail, so the per-recipient limiter must apply on that send too. The library logs "Change email attempt for existing email" at `info`; the library logger is at `warn` and drops text, keep it that way.

## Assumptions

- **ASSUMPTION-1** (gap: order of checks on a protected route): the session is checked before body validation, so a request without a session always answers `401 unauthenticated`, even with an invalid body (AC-012).
- **ASSUMPTION-2** (gap: change-email redirects; design gives only `callbackURL: "/account?email=changed"`): the server builds both change-email links itself; the approve link redirects to `/account?email=approved`, the verify link to `/account?email=changed`, and failures to `/account?error=<CODE>` (AC-006 to AC-008).
- **ASSUMPTION-3** (gap: change-email to the current address): answered `400 validation_failed` on `newEmail`; this reveals nothing, since the caller knows their own address (AC-009).
- **ASSUMPTION-4** (gap: a taken new address): the library's behaviour is kept: `200 {}` and no mail to anyone. The missing approve mail in the caller's own inbox is an accepted side channel (Open Question 2).
- **ASSUMPTION-5** (gap: per-email limit on change-email; design says "per target email"): every change-email mail counts against its recipient in the existing `EmailSendLimiter`: approve mails against the current address, verify mails against the new address (AC-015).
- **ASSUMPTION-6** (gap: brute force of the current password with a stolen session): `/change-password` and `/delete-user` get a per-IP rule of 5 per 60 s, like sign-in (AC-015). This adds two rows to the design's rate-limit table.
- **ASSUMPTION-7** (gap: other sessions after an email change): sessions are kept; only a password change revokes them (AC-007).
- **ASSUMPTION-8** (gap: success body shape): all four POSTs answer `{}`, as the existing `postRoute` already does for every library success.
- **ASSUMPTION-9** (gap: library choice on old sessions): `delete-user` with a password skips `freshAge` in the installed version, so no config change is expected; if a test shows otherwise, `session.freshAge: 0` is set and noted in the PR.
- **ASSUMPTION-10** (gap: mail content): the existing templates are used unchanged; the approve mail does not show the new address.
- **ASSUMPTION-11** (gap: how a link's `callbackURL` is tied to its token; the library binds neither): `GET /verify-email` reads the token's `requestType` claim before calling the library and accepts each callback only with its own token type; a mismatch redirects to the error location of the callback named in the link with `INVALID_TOKEN`, without calling the library (AC-008). Reading the claim does not trust it: the library still verifies the signature on every accepted pairing.
- **ASSUMPTION-12** (gap: where the same-address check lives): the server wrapper compares the trimmed, lowercased `newEmail` with the session email before calling the library, since the library's "Email is the same" error has no code (AC-009).

## Comparison with the story's current AC

| Story AC | Refined in | Change |
| --- | --- | --- |
| 1 Wrong current password | AC-001 | Adds hash and sessions unchanged, no library code leaked |
| 2 Other sessions signed out | AC-002, AC-003 | Adds the new cookie, old-password sign-in, `revokeOtherSessions` validation, the policy with `newPassword` length mapping |
| 3 Display name only | AC-004 | Adds name rules (trim, 1 to 50 code points, no control characters) and the fields that are refused |
| 4 Two-step email change | AC-005 to AC-009 | Adds redirects, link failures, enumeration for taken addresses, same-address answer |
| 5 Delete with wrong password | AC-010 | Adds no mail, validation of the body |
| 6 Delete with correct password | AC-011 | Adds both sessions invalid, sign-in refused, mail failure, re-sign-up |
| 7 No session | AC-012 | Adds expired and signed-out sessions, 401 before validation, no HIBP call |
| (none) | AC-013 to AC-017 | Origin check, own-account only, rate limits, logs, allowlist |

## Tracker verdict

**Needed**: the story AC lack enumeration safety, the Origin check, own-account checks, the rate limits, the change-email redirects and log handling; AC-013 to AC-017 are new and AC-005 to AC-009 change the testable outcome of story AC 4.

## Open Questions

### Blocking

None.

### Non-blocking

1. **Change-email redirect targets** (ASSUMPTION-2). Options: (a) `/account?email=approved`, `/account?email=changed`, `/account?error=<CODE>` (assumed); (b) both links redirect to `/account?email=changed` as in design.md; (c) reuse `/verify-email` and its error codes.
2. **Taken new address** (ASSUMPTION-4). Options: (a) keep the library behaviour, no mail at all (assumed); (b) still send the approve mail and fail at verification, which closes the inbox side channel but costs a custom flow.
3. **Same address as current** (ASSUMPTION-3). Options: (a) `400 validation_failed` on `newEmail` (assumed); (b) `200 {}` with no mail.
4. **Per-recipient limit on change-email** (ASSUMPTION-5). Options: (a) each mail against its recipient (assumed); (b) only the request, keyed on `newEmail`; (c) no per-recipient limit.
5. **Per-IP limit on change-password and delete-user** (ASSUMPTION-6). Options: (a) 5 per 60 s, like sign-in (assumed); (b) keep the library default of 100 per 10 s, as in design.md.
6. **Order of the 401** (ASSUMPTION-1). Options: (a) `401` before body validation (assumed); (b) `400 validation_failed` first for a bad body.
7. **Approve mail content** (ASSUMPTION-10). Options: (a) templates unchanged (assumed); (b) show the new address in the approve mail so the owner sees what they approve.
8. **Token and callback mismatch** (ASSUMPTION-11). Options: (a) reject on the `requestType` claim, redirect to the named callback's error location with `INVALID_TOKEN` (assumed); (b) ignore the client `callbackURL` and pick the redirect from the token type alone.

## Discovered Requirements

- **Show the new address in the change-email approve mail** (from Open Question 7): a follow-up that changes the `change-email-approve` template data. Suggested AC: given an approve mail, then its text names the new address; the subject still carries no personal data.
- **Revoke other sessions after an email change** (from ASSUMPTION-7): candidate hardening story if the team wants parity with password change.
- **Clean up orphaned verification rows on account deletion**: reset-token rows of a deleted user stay in `auth_verifications` until they expire (story 13 already answers them `invalid_token`); a cleanup job or `afterDelete` step could remove them.
