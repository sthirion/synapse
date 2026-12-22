# Requirements: 21 — Invite members by email

- **Tracker story**: [#21](https://github.com/sthirion/synapse/issues/21)
- **Mode**: Approved AC mode (`/story start --auto`). The AC below are copied verbatim from `context.md`
  (refinement marker `ac-sha256=c6a1b147…`, AC-15 reworded and approved on 2026-12-22).
- **Scope**: backend (`apps/server`, `packages/shared`). Full-stack checklist items (UI states, i18n,
  WCAG) belong to #24.
- **Predecessor**: #20 (closed, merged): `requireWorkspace(action)`, the `:workspaceId` sub-router and its
  registration hook. **Related**: #19 (closed, merged: `invitations` table, shared contract, error codes),
  #24 (web pages, consumes the contract and `inviteVerifyCallback`), #22 (account deletion), #25 (E2E).
  Out of scope here: every web page (#24), E2E journeys (#25), the proxy hardening of `X-Forwarded-For`
  (AC-15 last bullet, separate follow-up).

## Acceptance Criteria (approved, verbatim)

Terms: a **pending** invitation is an `invitations` row whose `expires_at` is later than now. An invitation
**expires** when `now >= expires_at`; `expires_at = created or reissued time + 604 800 000 ms` (7 days).
A **valid token** is the base64url token of a pending invitation.

### Errors and tokens

**AC-1: Error classes for the #21 codes**

- Given `apps/server/src/errors.ts`, when the change is done, then there is one `AppError` subclass per code
  with the fixed status of #19 AC-4: `InvitationNotFoundError` (`invitation_not_found`, 404),
  `InvitationEmailMismatchError` (`invitation_email_mismatch`, 403), `AlreadyMemberError` (`already_member`,
  409), `TooManyInvitationsError` (`too_many_invitations`, 409), plus `EmailNotVerifiedError`
  (`email_not_verified`, 403, an existing code that has no class today; message `Email address not
  verified.`, the same as the auth rewrite). `forbidden` and `rate_limited` reuse `ForbiddenError` and
  `RateLimitedError`.
- Given each class is thrown in a handler, when `mapError` maps it, then the response has its status and
  `{ error: { code, message } }` with no `details`, and the body parses with the shared `ApiError` schema.
- Negative: no message names a workspace, user, email, token or id.

**AC-2: Token minting and hashing**

- Given the invitation service mints a token, when it is called, then the token is 32 bytes from
  `crypto.randomBytes` encoded as base64url without padding (43 characters, parses with
  `invitationTokenSchema`), and the stored `token_hash` is the lowercase hex SHA-256 of the token string.
  The token itself is never stored.
- Given two mints, then the tokens differ (unit test over 1 000 mints: no duplicate).
- Given a token, when it is looked up, then only its hash is compared against `token_hash`.
- Negative: after an invite, no column of any `invitations` row equals or contains the token string read from
  the outbox link (checked by selecting every column of every row), and the repository's lookup method takes
  the hash as its argument (it has no token parameter), so the token never reaches a query.

### Workspace routes (on the #20 sub-router, `requireWorkspace('members.manage')`)

The four routes below are registered through #20's registration hook and follow #20 AC-2's order of checks:
origin, `401 unauthenticated`, `404 workspace_not_found`, `403 forbidden`, body `400 validation_failed`, then
the route rules listed in each AC. Any route of this group first deletes the workspace's expired invitations
(pruning); pruning is not observable apart from the rows disappearing.

**AC-3: Role and kind checks on the invitation routes**

- Given an organization workspace with an owner, an admin, an editor and a viewer, when each calls `GET`,
  `POST .../invitations`, `POST .../invitations/:invitationId/resend` and `DELETE .../invitations/:invitationId`
  with a valid body and an existing invitation id, then owner and admin get the success status (`200`, `201`,
  `200`, `204`) and editor and viewer get `403 forbidden` with nothing written and no mail in the outbox.
- The `403` comes before body validation: an editor posting `{ "email": "not-an-email" }` gets `403
  forbidden`, not `400`.
- Given the owner of a personal workspace, when they call any of the four routes, then the response is `403
  forbidden` (`can(owner, 'members.manage', 'personal')` is false) and no mail is sent.
- Given a non-member, an unknown id or a malformed id, then every route gives `404 workspace_not_found` (the
  #20 AC-3 route walk covers these routes automatically; its minimum route count rises from 8 to 12).

**AC-4: Invite (`POST /api/workspaces/:workspaceId/invitations`)**

- Given an owner or admin, when they send `{ "email": "  Ada@Example.com ", "role": "editor" }` for an
  address that is neither a member nor invited, then:
  - the response is `201 { invitation }` (parses with `invitationResponse`) with `email:
    "ada@example.com"`, `role: "editor"`, `invitedBy: { id, displayName }` of the caller, `createdAt` = now,
    `expiresAt` = `createdAt` + 7 days;
  - one `invitations` row exists with that email, role, `invited_by_user_id` = caller and a 64-character hex
    `token_hash`;
  - after the request, the outbox holds one `workspace-invitation` message to `ada@example.com` whose only link
    is `{PUBLIC_ORIGIN}/invite/<token>`, where `<token>` is 43 base64url characters whose SHA-256 equals the
    row's `token_hash` (AC-11).
- Each `assignableRoles` value (`admin`, `editor`, `viewer`) is accepted.
- Boundary: an address of exactly 254 characters (`EMAIL_MAX_LENGTH` of the accounts `emailSchema`) gives `201`.
- Negative (`400 validation_failed` with `details`, nothing written, no mail): invalid email, an address of
  255 characters, `role: "owner"`, an unknown role, a missing field, an unknown key, a body that is not JSON.

**AC-5: Re-invite replaces the pending invitation**

- Given a pending invitation I1 for `ada@example.com` with role `viewer` and token T1, when an owner or admin
  invites `ada@example.com` again with role `admin`, then the response is `201 { invitation }` with a new `id`,
  `role: "admin"`, `invitedBy` = the second caller and new `createdAt` and `expiresAt`; exactly one row exists
  for (workspace, `ada@example.com`); a new mail carries T2.
- Afterwards `GET /api/invitations/T1` gives `404 invitation_not_found` and `GET /api/invitations/T2` gives
  `200` with `role: "admin"`; accept and decline with T1 also give `404 invitation_not_found`.
- The delete of I1 and the insert of I2 run in one synchronous transaction.
- Negative: given the re-invite is refused by `409 already_member` (the address became a member meanwhile) or
  by `429 rate_limited` (the address's 3 slots used), or the insert of I2 fails inside the transaction (test seam: a repository stub that
  throws after the delete, response `500 internal_error`), then I1 is unchanged (same `id`, role, `token_hash`
  and `expiresAt`), T1 still previews with `200`, and no mail is sent.

**AC-6: Already a member**

- Given a user whose email is `bob@example.com` is a member (any role, including the owner and the caller
  themselves), when an owner or admin invites `BOB@example.com`, then the response is `409 already_member`, no
  row is written and no mail is sent. An existing pending invitation for that address, if any, is unchanged.
- Given a user with that email exists but is not a member, when they are invited, then the response is `201`.

**AC-7: At most 100 pending invitations**

- Given a workspace with 100 pending invitations (seeded through the repository), when an owner invites a new
  address, then the response is `409 too_many_invitations`, nothing is written and no mail is sent.
- Given the same 100, when one of the 100 addresses is re-invited, then the response is `201` (the count stays
  100).
- Given 99 pending and 5 expired invitations, when a new address is invited, then the response is `201`: the
  expired rows are pruned first and do not count.

**AC-8: Invitation rate limits**

- Given one workspace, when 20 invites or resends (mixed, different addresses) have succeeded in the last
  hour, then the 21st gives `429 rate_limited` with a `Retry-After` header holding whole seconds (at least 1)
  until the oldest of the 20 leaves the window, nothing is written and no mail is sent. Another workspace is
  not affected.
- Given one (workspace, address), when 3 invites or resends for it have succeeded in the last hour, then the
  4th gives `429 rate_limited` with `Retry-After`; another address in the same workspace still gets `201`, and
  the same address in another workspace still gets `201`.
- Given the fake clock passes the window, when the next invite is sent, then it gives `201`.
- Only successful invites and resends count. A request refused by `400`, `403`, `404`, `409 already_member`,
  `409 too_many_invitations` or `429` uses no slot. Order of route rules for invite: `409 already_member`, then
  `409 too_many_invitations`, then `429 rate_limited`, then the write. For resend: `404 invitation_not_found`,
  then `429 rate_limited`, then the write.
- Given both the per-workspace and the per-address limits are exceeded, when another invite or resend is sent,
  then the response is one `429 rate_limited` whose `Retry-After` is the larger of the two waits (the time until
  both limits have a free slot). Neither limiter records the refused attempt.
- The per-address limiter keys on a keyed hash of the normalized email (as `EmailSendLimiter`), so no limiter
  holds an address. Both limiters are in memory, per process, capped by `makeRoom`.

**AC-9: List (`GET /api/workspaces/:workspaceId/invitations`)**

- Given pending invitations, when an owner or admin lists them, then the response is `200` with
  `Cache-Control: no-store` and `{ invitations }` (parses with `invitationListResponse`), newest `createdAt`
  first, ties by `id`; expired rows are not listed and are deleted from the table; accepted, declined and
  revoked invitations are not listed.
- Given an invitation whose inviter's account was deleted, then it is listed with `invitedBy: null`.
- Invitations of other workspaces never appear. No item holds the token or its hash.
- Given no pending invitation, then the response is `200 { invitations: [] }`.

**AC-10: Resend and revoke**

- Resend (`POST .../invitations/:invitationId/resend`): given a pending invitation I with token T1, when an
  owner or admin resends it, then the response is `200 { invitation }` (parses with `invitationResponse`) with
  the same `id`, `email`, `role` and `createdAt`, `invitedBy` = the caller and `expiresAt` = now + 7 days; the
  row's `token_hash` changes; a new mail carries T2. Afterwards T1 gives `404 invitation_not_found` on preview,
  accept and decline, and T2 works. Resend counts against both limits of AC-8. No body is needed; a body, if
  sent, is ignored.
- Revoke (`DELETE .../invitations/:invitationId`): given a pending invitation with token T, when an owner or
  admin revokes it, then the response is `204` with no body, the row is gone, the list no longer holds it, and
  T gives `404 invitation_not_found` on preview, accept and decline. No mail is sent.
- Negative, for both routes (nothing written, no mail): an unknown UUID, a non-UUID id (`abc`), the id of an
  expired invitation and the id of another workspace's invitation each give `404 invitation_not_found`.

**AC-11: Mail `workspace-invitation`**

- Given `apps/server/src/mail/`, when the change is done, then `MAIL_KINDS` holds `workspace-invitation` and
  `renderMail` renders it from `{ inviterName, workspaceName, role, url, expiresAt }` with subject `You're
  invited to join {workspaceName} on synapse`; the text and the minimal HTML name the inviter, the workspace and
  the role, hold the link `{PUBLIC_ORIGIN}/invite/{token}` as the only link, and state the expiry date (UTC,
  e.g. `29 December 2026`). The greeting does not use a name (the invitee may have no account). No other
  personal data. HTML values are escaped.
- Given an inviter name or workspace name holding `<script>`, then the HTML holds it escaped.
- The mail is sent after the transaction commits and is not awaited: given a transport that rejects or never
  resolves (test seam), when an owner invites, then the response is still `201` and the row is committed;
  a rejected send logs `mail_send_failed` with the kind and an id only. The message's `userId` (log only) is
  the inviter's id.

### Public routes

Order of checks for `GET /api/invitations/:token`, `POST /api/invitations/accept` and
`POST /api/invitations/decline`: origin (POST only), then the per-IP limit (`429`), then `401
unauthenticated` (accept only), then body `400 validation_failed` (POST only), then `404
invitation_not_found`, then the accept rules of AC-13.

**AC-12: Preview (`GET /api/invitations/:token`)**

- Given a valid token, when anyone calls the route, with or without a session, then the response is `200` with
  `Cache-Control: no-store` and `{ workspaceName, inviterName, role, email, expiresAt }` (parses with
  `invitationPreviewResponse`); `inviterName` is the inviter's display name, or `null` when their account was
  deleted. Preview changes nothing.
- Negative: an unknown token, an expired one, one replaced by re-invite or resend, a revoked, accepted or
  declined one, a token of 42 or 44 characters and one with `+`, `/` or `=` each give `404
  invitation_not_found` with an identical body (no `400` for a malformed path token).

**AC-13: Accept (`POST /api/invitations/accept`)**

- Given a signed-in user U whose email is verified and equal to the invited email, and who is not a member,
  when they send `{ "token": T }`, then the response is `200 { workspaceId }` (parses with
  `acceptInvitationResponse`); U has a membership with the invited role; the invitation row is gone; T then
  gives `404 invitation_not_found` on preview, accept and decline; `GET /api/workspaces` for U lists the
  workspace with that role.
- Given U is already a member (any role), when they accept a valid invitation for their email, then the
  response is the same `200 { workspaceId }`, the invitation is deleted and U's existing membership and role
  are unchanged.
- The check, the membership insert and the invitation delete run in one synchronous transaction; given the
  insert fails (test seam), the response is `500 internal_error` and the invitation still exists.
- Rule order after the token lookup: `403 email_not_verified` when U's email is not verified, then `403
  invitation_email_mismatch` when U's email differs from the invited email (compared lowercased).
- Negative (nothing changes, the invitation remains): different email gives `403
  invitation_email_mismatch`; unverified email (set directly in the database) gives `403 email_not_verified`;
  no session gives `401 unauthenticated`; a missing, malformed (42 characters, `+`) token or an unknown key
  gives `400 validation_failed`; an unknown, expired, replaced, revoked or used token gives `404
  invitation_not_found`; a foreign or missing `Origin` gives `403 origin_rejected`.

**AC-14: Decline (`POST /api/invitations/decline`)**

- Given a valid token, when anyone sends `{ "token": T }`, with or without a session and whatever their email,
  then the response is `204` with no body, the invitation row is gone and T gives `404 invitation_not_found`
  everywhere. No membership changes and no mail is sent.
- Negative: an unknown, expired, replaced, revoked or used token gives `404 invitation_not_found`; a malformed
  token, a missing token or an unknown key gives `400 validation_failed`; a foreign or missing `Origin` gives
  `403 origin_rejected`.

**AC-15: Per-IP limit on preview, accept and decline**

- Client IP key, the same rule as the auth limiter (better-auth `getIP` from `@better-auth/core/utils/ip`, with
  the server's `advanced.ipAddress` options, `ipAddressHeaders: ['x-forwarded-for']`): the `X-Forwarded-For`
  value is split on commas, each part trimmed and empty parts dropped. When exactly one part remains and it is a
  valid IPv4 or IPv6 address, the key is that address, normalized as the auth limiter does (IPv4 as is,
  IPv4-mapped IPv6 as its IPv4, other IPv6 by its /64 prefix). In every other case (no header, an empty header,
  two or more values, or a value that is not an IP) the request uses one shared fallback key, the same for all
  such requests.
- Given one client IP key, when 30 requests in total to preview, accept and decline (any mix, any outcome) have
  reached the limiter in the last 60 s, then the 31st gives `429 rate_limited` with `Retry-After` in whole
  seconds (at least 1), and nothing is read or written. Another IP is not affected; after the window passes
  (fake clock), the next request is served.
- Requests without the header share one fallback key: 30 such requests make the 31st without the header give
  `429 rate_limited`.
- Negative (two-value header): given 30 requests with `X-Forwarded-For: <IP_B>, <IP_C>`, when a 31st request is
  sent without the header, then it gives `429 rate_limited` (they all used the fallback key), and a request with
  the single value `<IP_B>` and one with `<IP_C>` are each still served (neither address was counted).
- The limit holds only when the deployment proxy overwrites `X-Forwarded-For`; a client that sets its own value
  can otherwise rotate it (tracked as a separate security follow-up).

**AC-16: One answer for every invalid token or id**

- Given an unknown, expired, replaced (re-invite or resend), revoked, accepted or declined token, when it is
  previewed, accepted (by the matching verified user) or declined, then each response is `404
  invitation_not_found` with the same body and headers apart from `X-Request-Id`.

### Logging

**AC-17: No email or token in logs**

- Given the #21 integration suites run with the outbox in non-development mode, and their fixtures use a
  workspace name, an inviter display name and invited addresses that each hold a random marker per run (for
  example `Team-<random>` and `ada-<random>@example.com`), when their log lines are captured, then no line
  contains an `@` address, any of those markers, any token or token hash read during the run, or the text
  `/invite/` followed by anything other than `:token` (the redacted path below); invitation events carry ids
  only (request id, user id, workspace id, invitation id).
- The capture is shown to work: the same capture sees the suite's own ids (for example the workspace id of an
  `invitation_created` event), so an empty match is real evidence.
- Request paths: the request log (`requestLog` and `loggablePath` in `apps/server/src/middleware.ts`, which
  today redacts only the password-reset link) logs every path that starts with `/invite/` (the web page load,
  any method, any further segments) as `/invite/:token`, and every path that starts with `/api/invitations/`,
  except exactly `/api/invitations/accept` and `/api/invitations/decline`, as `/api/invitations/:token`. The
  reset-link redaction is unchanged; every other path, including `/api/invitations/accept`,
  `/api/invitations/decline` and `/api/workspaces/:workspaceId/invitations/...` (ids only), is logged as today.
- Given a valid token T and an unknown 43-character token U, when `GET /invite/T`, `GET /invite/U`,
  `GET /api/invitations/T` and `GET /api/invitations/U` are requested, then the captured `request` lines hold the
  paths `/invite/:token` and `/api/invitations/:token` (proving the capture saw them), and no line contains T or
  U. The same holds for the sign-up, verification-link and redirect requests of AC-18 to AC-20 (the log holds
  paths without query strings, so the invite callback's token never reaches it).
- Unit: `loggablePath` maps `/invite/<token>`, `/invite/<token>/x`, `/api/invitations/<token>` and
  `/api/invitations/<token>/x` to the redacted forms, and leaves `/invite` (no slash), `/api/invitations/accept`,
  `/api/invitations/decline`, `/api/workspaces/<id>/invitations` and the reset link behaviour as they are.

### Return to the invitation after email verification

Terms: the **invite callback** for token T is the string `/verify-email?next=%2Finvite%2F` followed by T, where
T is 43 base64url characters (the form of `invitationTokenSchema`). It is matched as one exact string with the
pattern `^/verify-email\?next=%2Finvite%2F[A-Za-z0-9_-]{43}$`: never decoded and checked again, never parsed
into parameters. The **plain callback** is `/verify-email`. The token in the callback is not looked up: a
callback holding an unknown token is accepted, and the invitation page answers `404` for it (#24).

**AC-18: The shared verification callback accepts the invite callback**

- Given `packages/shared/src/auth/requests.ts`, when the change is done, then `verifyCallback` (used by
  `signUpRequest` and `resendVerificationRequest`) accepts exactly two forms: the plain callback and an invite
  callback. Shared also exports the pattern and a builder (for example `inviteVerifyCallback(token)`) that #24
  uses to build the value; it returns the invite callback for a token that parses with `invitationTokenSchema`.
  `signInRequest`, `changeEmailRequest` and `requestPasswordResetRequest` are unchanged.
- Given an invitee without an account, when they send `POST /api/auth/sign-up/email` with a valid body and
  `callbackURL` = an invite callback, then the answer is the same as with the plain callback today (account
  created, unverified, one `verify-email` mail); the same holds for `POST /api/auth/send-verification-email`.
- Negative (`400 validation_failed`, no account created, no mail sent), for both routes: a token of 42 or 44
  characters; a token holding `+`, `/`, `=` or `.`; lowercase `%2f`; `next=%2F%2Finvite%2F<token>`; double
  encoding (`%252F`); an unencoded `next=/invite/<token>`; a second `next` parameter; any extra parameter
  (`&x=1`) or trailing text, including `#`; another `next` target (`%2Faccount`, `%2Fw`); another path
  (`/verify-email/?next=...`, `/account?email=changed`); an absolute URL holding either callback.
- Unit tests in `packages/shared` cover every case above against the schema; integration tests cover a
  representative accepted case and at least four refused cases on each route.

**AC-19: The verification mail carries the invite callback**

- Given a sign-up or resend whose `callbackURL` is the invite callback C, when the `verify-email` mail is
  sent, then its only link is `{PUBLIC_ORIGIN}/api/auth/verify-email?token=<token>&callbackURL=<C encoded with
  encodeURIComponent>`, and reading that link with `URLSearchParams` gives exactly one `callbackURL`, equal to
  C. Today `buildVerificationUrl` and `sendVerificationEmail` (`apps/server/src/auth/auth.ts`) always use the
  plain callback and ignore the request's value.
- Given the plain callback, then the link is identical to today's.
- Source of the callback: the library calls `sendVerificationEmail` with `{ user, url, token }`, where `url` is
  its own link holding `callbackURL` (the request's value, or `/` when none). `auth.ts` does not read `url`
  today; after the change it parses `url` and reads its single `callbackURL` parameter (decoded once, as
  `URLSearchParams` does). The server uses that value only when it equals an invite callback exactly; any other
  value (the library default `/`, a missing `url`, a `url` that does not parse, zero or two `callbackURL`
  parameters) gives the plain callback, and the mail is still sent. The change-email mails (`change-email-approve`,
  `change-email-verify`) and the reset mail are unchanged.
- The invitation token now also appears in this mail. It is sent only to the address that signed up or asked
  for the resend, who already holds the token; the mail is not logged (`mail_send_failed` keeps the kind and
  the user id only).
- Known limitation (stated, not fixed): an unverified invitee who signs in triggers the verification mail of
  `sendOnSignIn: true` (`auth.ts`); sign-in takes no `callbackURL` (`signInRequest` is strict), so that mail
  returns to the plain callback, the web sends them to `/w` (#24 AC-13), and they reopen the invitation email.
  An integration test pins it: the mail sent on such a sign-in has `callbackURL` `/verify-email`.

**AC-20: Following the link returns to the invitation**

- Given a mailed link with the invite callback C for token T and a valid sign-up token, when the invitee
  follows it (`GET /api/auth/verify-email?...`), then the answer is `302` with `Location` exactly C (relative,
  same origin), the email is verified, and the response sets the same session cookie the plain callback sets
  today. `GET /api/invitations/T` then still previews the invitation (verification does not touch it).
- Given the library reports a verification error for that link (`TOKEN_EXPIRED`, `INVALID_TOKEN`,
  `USER_NOT_FOUND`), then the answer is `302` to `/verify-email?error=<code>&next=%2Finvite%2F<T>`, with the
  `error` parameter first and the `next` value copied unchanged from C. A library redirect to any other location
  gives `/verify-email?error=INVALID_TOKEN&next=%2Finvite%2F<T>`. A library answer that is not a redirect is
  answered as for the plain callback today.
- Given C and a token whose `requestType` claim is a change-email type, then the answer is `302` to
  `/verify-email?error=INVALID_TOKEN&next=%2Finvite%2F<T>` and the library is not called (as
  `callbackMatchesRequestType` does today for the plain callback: an invite callback takes only sign-up
  tokens, whose claim is absent).
- The invite callback is never handled as a change-email link: no answer for it goes to `/account?...`
  (today's `query.callback !== VERIFY_EMAIL_PATH` branch in `auth-routes.ts` must not take it).
- Given the valid invite callback C but a missing token, two `token` parameters or a token over 2 048
  characters (`MAX_VERIFICATION_TOKEN_LENGTH`), which `parseVerifyQuery` refuses before the library, then the
  answer is `302` to `/verify-email?error=INVALID_TOKEN&next=%2Finvite%2F<T>` (`next` kept, as for library
  errors) and the library is not called. Integration case: C with no `token` parameter.
- Negative: a link whose `callbackURL` fails the exact pattern (44 characters, `%252F`, an extra parameter) or
  that has two `callbackURL` parameters is handled as an unknown callback today: `302` to
  `/verify-email?error=INVALID_TOKEN` without `next`, and the library is not called.
- Every `Location` this route sends is one of the fixed forms above or today's plain and change-email forms:
  never absolute and never built from a library `Location`; the only variable part is the token copied from C.
- The plain and change-email callbacks behave exactly as today: the existing `auth-account-email-links` and
  verification tests pass unchanged.

## Requirements (Level 1)

| ID | The system shall | Actor | Priority | AC |
| --- | --- | --- | --- | --- |
| REQ-INV-001 | expose one `AppError` class per invitation code with a fixed status and generic message | server | Must | AC-1 |
| REQ-INV-002 | mint 32-byte base64url tokens and store only their SHA-256 hex hash | server | Must | AC-2 |
| REQ-INV-003 | restrict the four workspace invitation routes to owner and admin of an organization workspace | owner, admin | Must | AC-3 |
| REQ-INV-004 | create, replace, list, resend and revoke pending invitations, pruning expired ones first | owner, admin | Must | AC-4 to AC-7, AC-9, AC-10 |
| REQ-INV-005 | limit invites and resends per workspace (20/h) and per (workspace, address) (3/h) | server | Must | AC-8 |
| REQ-INV-006 | mail the invitee a `workspace-invitation` message after commit, without awaiting it | server | Must | AC-11 |
| REQ-INV-007 | let anyone preview or decline, and a verified matching user accept, by token | anyone, invitee | Must | AC-12 to AC-14, AC-16 |
| REQ-INV-008 | limit preview, accept and decline to 30 per minute per client IP key | server | Must | AC-15 |
| REQ-INV-009 | never log an email address, a token, a token hash or a token-bearing path | server | Must | AC-17 |
| REQ-INV-010 | carry an invite callback through sign-up, the verification mail and the verification redirect | invitee | Must | AC-18 to AC-20 |

## Codebase Anchors and Constraints

Facts read from `main` (stories 19 and 20 merged) that the implementation must respect.

### Where the routes go

- **Workspace routes** (AC-3 to AC-10): `createApp` (`apps/server/src/app.ts:174-177`) builds the sub-router,
  calls `registerWorkspaceSubRoutes`, then the optional test hook `registerWorkspaceRoutes`, then mounts it with
  `app.route(WORKSPACE_PATH, workspaceRouter)`. Hono copies a sub-router's routes at mount time, so the four
  invitation routes **must be registered on `workspaceRouter` before line 177** (for example a
  `registerInvitationRoutes(workspaceRouter, ...)` call next to `registerWorkspaceSubRoutes`). Each route
  declares `requireWorkspace('members.manage')`. The sub-router already runs `requireUser` and sets
  `workspaceLookup` (`workspace-sub-routes.ts:36-47`).
- **The sub-router must not set its own `onError`** (nor `notFound`): errors must reach the app's
  `respondToError` so `Retry-After`, the JSON body and `unhandled_error` logging stay identical
  (`workspace-sub-routes.ts:32-35` documents this rule).
- **Public routes** (AC-12 to AC-15): registered on the main `app` (not on the sub-router), after the global
  middleware and before `registerRoutes?.(app)` and `app.notFound`. The global `originCheck`
  (`middleware.ts:104`) already runs first for every state-changing `/api/*` request, which gives AC-12's
  "origin (POST only)" step for free. The per-IP limiter must run **before** `requireUser` on accept (AC-15
  before `401`), and before `parseJsonBody` on accept and decline.
- **Body parsing**: reuse `parseJsonBody` (`workspaces/parse-body.ts`), which maps a non-JSON body and any
  Zod failure through `ValidationError(toDetails(...))`. Request schemas already exist in
  `packages/shared/src/workspaces/requests.ts`: `inviteMemberRequest`, `acceptInvitationRequest`,
  `declineInvitationRequest`, `invitationTokenSchema`. Response schemas exist in `responses.ts`:
  `invitationResponse`, `invitationListResponse`, `invitationPreviewResponse`, `acceptInvitationResponse`.
  The error codes are already in `ApiErrorCode` (`packages/shared/src/api-error.ts`).
- **Table**: `invitations` (`apps/server/src/db/schema.ts:130-150`): unique (`workspace_id`, `email`), unique
  `token_hash`, `invited_by_user_id` `ON DELETE SET NULL`, `expires_at` and `created_at` in ms. No
  `updated_at`: AC-10 resend keeps `createdAt` and changes `expires_at`, `token_hash`, `invited_by_user_id`.
- **Transactions**: `WorkspaceRepository.transaction(work)` (`workspace-repository.ts:72-73, 219-221`) runs a
  synchronous better-sqlite3 transaction (no `await` inside). AC-5 (delete I1 + insert I2) and AC-13 (check +
  membership insert + invitation delete) use it. The AC-5 and AC-13 test seams use the existing
  `workspaceRepository` option of `createApp` (a stub that throws after the delete or on the insert).

### Route walk (#20 AC-3)

- `workspace-management.spec.ts:303-311` filters `app.routes` to real handlers (`route.method !== 'ALL'`
  drops the middleware entries that `router.use('*', ...)` registers) and keeps paths starting with the
  workspace prefix. Its `ROUTES` table must gain the four invitation entries (with bodies and success
  statuses), and `expect(discovered.length).toBeGreaterThanOrEqual(9)` (line 345: 8 story routes + the AC-2
  hook route) must rise to **13** (12 story routes + the hook route). AC-3 states "8 to 12", counting the
  story routes only; the two numbers describe the same change.
- `workspace-sub-routes.test.ts:208-215` asserts `handlers.length >= 9` with the same `ALL` filter; raise it
  to 13 as well.
- The walk fills every `:param` after `:workspaceId` with the viewer's user id (`fill`, line 293-294): for
  the invitation routes that gives a well-formed UUID as `:invitationId`, which is fine because the guard
  answers `404 workspace_not_found` before the invitation lookup.

### Limiters (AC-8, AC-15)

- Existing limiters (`CreateWorkspaceLimiter.tryConsume`, `EmailSendLimiter.tryConsume`) **check and record
  in one call**. AC-8 needs two steps: a **check without record** that returns the larger of the two waits,
  then a **record after the transaction commits**, so refused (`400`/`403`/`404`/`409`/`429`) and failed
  (`500`) requests use no slot. Keep check, transaction and record in one synchronous stretch (no `await`
  between them, after `parseJsonBody` has resolved) so two concurrent requests cannot both pass a last slot.
- Retry-After arithmetic follows `CreateWorkspaceLimiter`: `max(1, ceil((oldest + window - now) / 1000))`.
- The per-address key is a keyed hash: `createKeyer` in `auth/limits.ts:43-46` is module-private today; export
  it (or an equivalent) and key on workspace id plus the normalized email (`normalizeEmailKey`), so the map
  holds no address. Both maps are capped with `makeRoom` (`LIMITER_MAX_ENTRIES = 10 000`).
- AC-15 per-IP limiter: 30 per 60 s per key, counting every request that reaches it with any outcome
  (record on the allowed request, before the route work). Window and max as named constants.
- **Client IP key**: `getIP` is exported by the direct dependency `better-auth` from `better-auth/api`
  (re-export of `@better-auth/core/utils/ip`, which `apps/server` does not depend on directly). Call it with
  the same `advanced.ipAddress` value as `auth.ts:342` (share one constant so the two cannot drift).
  `getIP` returns `'127.0.0.1'` when no trustworthy IP is found and `NODE_ENV` is `test` or `development`, and
  `null` otherwise (production): map `null` to one fixed fallback key. Nothing in `apps/server/src` calls
  `getIP` today.
- `createApp` gives each limiter an option defaulting to a new instance with `false` as the off switch
  (pattern of `createWorkspaceLimiter`, `app.ts:68-69, 92`), and each limiter takes `LimiterOptions.now` for
  the fake clock.

### Mail (AC-11)

- `MAIL_KINDS` is in `mail/types.ts`; `renderMail`, `TemplateDataByKind`, `LINK_KEYS` in `mail/templates.ts`.
- `sendWithoutWaiting` (`auth/auth.ts:132-141`) is the fire-and-forget pattern with the `mail_send_failed`
  log (kind and `userId` only); it is module-private, so the invitation service needs an exported copy or a
  shared helper.

### Departures from design.md and templates.ts (explicit)

| Source | Says | The approved AC says | Implication |
| --- | --- | --- | --- |
| `mail/templates.ts:23` (`KindStrings.subject`) | "Fixed per kind: it never holds personal data." | AC-11: subject `You're invited to join {workspaceName} on synapse` | The template model needs a per-kind subject built from data for this kind; the workspace name is not personal data, but the existing comment no longer holds for every kind. |
| `mail/templates.ts:32, 111` (`greeting(displayName)`) | Every mail greets `Hi {displayName},` | AC-11: the greeting does not use a name | `workspace-invitation` has no `displayName`; the renderer needs a nameless greeting (for example `Hi,`) for this kind. |
| `mail/templates.ts:25` (`intro` fixed string) | Intro text is fixed per kind | AC-11: text names inviter, workspace, role and expiry date | The intro for this kind interpolates escaped values. |
| design.md "Server components" | `workspaces/invitation-routes.ts` as its own Hono router | AC-3: the workspace routes register through #20's hook on the sub-router | Only the public `/api/invitations/*` routes may live on a separate registration function; no separate mounted router for the `:workspaceId` routes. |
| design.md API table, resend body | `{}` | AC-10: no body needed; a body, if sent, is ignored | Resend does not call `parseJsonBody`; a non-JSON or non-empty body still gives `200`. |
| design.md API table, decline and accept errors | decline: `404`, `429`; accept: `403`, `404`, `429` | AC-13/AC-14 add `400 validation_failed`, `403 origin_rejected`, `401` (accept) | Additions, not conflicts. |
| design.md "Invariants" | expired rows deleted "when their workspace's invitation list is read or written" | AC-3 preamble: any of the four workspace routes prunes first | Resend and revoke also prune; public routes do not need to prune (expired rows already give `404`). |
| design.md "Accept rules" | email verified and equal | AC-13 fixes the order: `email_not_verified` before `invitation_email_mismatch` | Order is now normative. |
| design.md rate limits | "30 per minute per IP" | AC-15 defines the key rule (`getIP`) and the fallback key | Refinement, not a conflict. |

## API Contract Examples

All error bodies parse with the shared `ApiError`; only `validation_failed` carries `details`. Every
response carries `X-Request-Id`. Timestamps are ISO 8601 UTC.

### POST /api/workspaces/:workspaceId/invitations

```json
{ "email": "  Ada@Example.com ", "role": "editor" }
```

`201 Created`:

```json
{
  "invitation": {
    "id": "0193f3b1-6c2e-7a40-9d1f-2b8e4c5a6d70",
    "email": "ada@example.com",
    "role": "editor",
    "invitedBy": { "id": "0193f0b2-1a2b-7c3d-8e4f-5a6b7c8d9e0f", "displayName": "Grace" },
    "createdAt": "2026-12-22T10:00:00.000Z",
    "expiresAt": "2026-12-29T10:00:00.000Z"
  }
}
```

`400 validation_failed` (for example `role: "owner"`):

```json
{
  "error": {
    "code": "validation_failed",
    "message": "Request is invalid.",
    "details": [{ "path": "role", "message": "Invalid option: expected one of \"admin\"|\"editor\"|\"viewer\"" }]
  }
}
```

An unknown key gives `details: [{ "path": "", "message": "Unrecognized field." }]`; a body that is not JSON
gives `details: [{ "path": "", "message": "Body must be valid JSON." }]` (the exact Zod message of other
cases is not part of the contract; the `path` is).

`409 already_member`:

```json
{ "error": { "code": "already_member", "message": "<generic, names no email or workspace>" } }
```

`409 too_many_invitations`:

```json
{ "error": { "code": "too_many_invitations", "message": "<generic>" } }
```

`429 rate_limited` with header `Retry-After: 3540`:

```json
{ "error": { "code": "rate_limited", "message": "Too many requests." } }
```

`403 forbidden`, `401 unauthenticated`, `404 workspace_not_found`, `403 origin_rejected` use the existing
classes and messages (`Forbidden.`, `Authentication required.`, `Workspace not found.`, `Origin not
allowed.`).

### GET /api/workspaces/:workspaceId/invitations

`200 OK`, `Cache-Control: no-store`:

```json
{
  "invitations": [
    {
      "id": "0193f3b1-6c2e-7a40-9d1f-2b8e4c5a6d70",
      "email": "ada@example.com",
      "role": "editor",
      "invitedBy": null,
      "createdAt": "2026-12-22T10:00:00.000Z",
      "expiresAt": "2026-12-29T10:00:00.000Z"
    }
  ]
}
```

Empty: `{ "invitations": [] }`.

### POST /api/workspaces/:workspaceId/invitations/:invitationId/resend

No body (any body ignored). `200 OK`: same shape as the invite answer, same `id`, `email`, `role`,
`createdAt`; new `expiresAt` and `invitedBy` = caller.

`404 invitation_not_found` (also for `DELETE`):

```json
{ "error": { "code": "invitation_not_found", "message": "<generic>" } }
```

### DELETE /api/workspaces/:workspaceId/invitations/:invitationId

`204 No Content`, empty body.

### GET /api/invitations/:token

`200 OK`, `Cache-Control: no-store`:

```json
{
  "workspaceName": "Training team",
  "inviterName": "Grace",
  "role": "editor",
  "email": "ada@example.com",
  "expiresAt": "2026-12-29T10:00:00.000Z"
}
```

`inviterName` is `null` when the inviter's account was deleted. Every invalid token: the
`invitation_not_found` body above, `404`.

### POST /api/invitations/accept

```json
{ "token": "q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0x1c" }
```

`200 OK`:

```json
{ "workspaceId": "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b" }
```

`403 email_not_verified`:

```json
{ "error": { "code": "email_not_verified", "message": "Email address not verified." } }
```

`403 invitation_email_mismatch`:

```json
{ "error": { "code": "invitation_email_mismatch", "message": "<generic>" } }
```

`400 validation_failed` (token of 42 characters):

```json
{
  "error": {
    "code": "validation_failed",
    "message": "Request is invalid.",
    "details": [{ "path": "token", "message": "<Zod length message>" }]
  }
}
```

### POST /api/invitations/decline

Request as accept. `204 No Content`, empty body. Errors: `400`, `403 origin_rejected`, `404`, `429` as above.

### Verification flow (AC-18 to AC-20)

```json
{
  "email": "ada@example.com",
  "password": "correct-horse-Zk93-staple",
  "name": "Ada",
  "callbackURL": "/verify-email?next=%2Finvite%2Fq1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0x1c"
}
```

Mail link: `{PUBLIC_ORIGIN}/api/auth/verify-email?token=<jwt>&callbackURL=%2Fverify-email%3Fnext%3D%252Finvite%252F<T>`.
Following it: `302`, `Location: /verify-email?next=%2Finvite%2F<T>`; on a library error
`Location: /verify-email?error=TOKEN_EXPIRED&next=%2Finvite%2F<T>`.

## BDD Scenarios

```gherkin
Feature: Invitation error classes (AC-1)

  Scenario: Each new class maps to its fixed status and code without details
    Given an AppError subclass from the table InvitationNotFoundError 404, InvitationEmailMismatchError 403, AlreadyMemberError 409, TooManyInvitationsError 409, EmailNotVerifiedError 403
    When a handler throws it and mapError maps it
    Then the response status is the class's status
    And the body is { error: { code, message } } with the class's code
    And the body has no details
    And the body parses with the shared ApiError schema

  Scenario: EmailNotVerifiedError reuses the auth rewrite message
    When EmailNotVerifiedError is mapped
    Then the code is "email_not_verified" and the message is "Email address not verified."

  Scenario: No message names a workspace, user, email, token or id
    When every new class is instantiated
    Then no message contains "@", a UUID, a token or a workspace or user name
```

```gherkin
Feature: Invitation token minting (AC-2)

  Scenario: A minted token is 43 base64url characters and only its hash is stored
    When the invitation service mints a token
    Then the token is 43 characters, has no "=" padding and parses with invitationTokenSchema
    And the stored token_hash equals the lowercase hex SHA-256 of the token string
    And the token_hash is 64 characters

  Scenario: Tokens do not repeat
    When 1000 tokens are minted
    Then no two tokens are equal

  Scenario: The token never reaches the database
    Given an owner invited "ada@example.com"
    When every column of every invitations row is selected
    Then no value equals or contains the token read from the outbox link
    And the repository lookup method takes the hash as its only key argument
```

```gherkin
Feature: Role and kind checks on the workspace invitation routes (AC-3)

  Scenario Outline: Owner and admin succeed on each route
    Given an organization workspace with an owner, an admin, an editor, a viewer and one pending invitation
    When the <role> calls <route> with a valid body and the existing invitation id
    Then the response status is <status>

    Examples:
      | role  | route                                   | status |
      | owner | GET .../invitations                     | 200    |
      | owner | POST .../invitations                    | 201    |
      | owner | POST .../invitations/:invitationId/resend | 200  |
      | owner | DELETE .../invitations/:invitationId    | 204    |
      | admin | GET .../invitations                     | 200    |
      | admin | POST .../invitations                    | 201    |
      | admin | POST .../invitations/:invitationId/resend | 200  |
      | admin | DELETE .../invitations/:invitationId    | 204    |

  Scenario Outline: Editor and viewer are refused
    Given the same workspace
    When the <role> calls <route> with a valid body and the existing invitation id
    Then the response is 403 with code "forbidden"
    And the invitations table is unchanged
    And the outbox holds no new message

    Examples:
      | role   | route                                     |
      | editor | GET .../invitations                       |
      | editor | POST .../invitations                      |
      | editor | POST .../invitations/:invitationId/resend |
      | editor | DELETE .../invitations/:invitationId      |
      | viewer | GET .../invitations                       |
      | viewer | POST .../invitations                      |
      | viewer | POST .../invitations/:invitationId/resend |
      | viewer | DELETE .../invitations/:invitationId      |

  Scenario: 403 comes before body validation
    When the editor posts { "email": "not-an-email" } to .../invitations
    Then the response is 403 with code "forbidden", not 400

  Scenario: Personal workspace owner is refused on every route
    Given the owner of a personal workspace
    When they call each of the four invitation routes
    Then each response is 403 with code "forbidden"
    And no mail is sent

  Scenario: Non-member, unknown and malformed workspace ids give one 404
    When a non-member calls each route, and a member calls it with an unknown UUID and with "abc"
    Then each response is 404 with code "workspace_not_found"
    And the route walk discovers at least 12 story routes plus the hook route

  Scenario: Unauthenticated request
    When a request without a session calls any of the four routes with a valid Origin
    Then the response is 401 with code "unauthenticated"
```

```gherkin
Feature: Invite a person by email (AC-4)

  Scenario: Owner invites a new address
    Given an organization workspace and an address that is neither a member nor invited
    When the owner posts { "email": "  Ada@Example.com ", "role": "editor" }
    Then the response is 201 and the body parses with invitationResponse
    And email is "ada@example.com", role is "editor" and invitedBy is the owner's id and displayName
    And createdAt is now and expiresAt is createdAt plus 604800000 ms
    And one invitations row exists with that email, role, invited_by_user_id = owner and a 64-character hex token_hash
    And the outbox holds one "workspace-invitation" message to "ada@example.com"
    And its only link is "{PUBLIC_ORIGIN}/invite/<token>" with a 43-character base64url token
    And the SHA-256 of that token equals the row's token_hash

  Scenario Outline: Every assignable role is accepted
    When an admin invites a new address with role "<role>"
    Then the response is 201 with role "<role>"

    Examples:
      | role   |
      | admin  |
      | editor |
      | viewer |

  Scenario: Address of exactly 254 characters
    When the owner invites an address of 254 characters
    Then the response is 201

  Scenario Outline: Invalid bodies are refused with details
    When the owner posts <body>
    Then the response is 400 with code "validation_failed" and a non-empty details array
    And no invitations row is written
    And no mail is sent

    Examples:
      | body                                              |
      | { "email": "not-an-email", "role": "editor" }     |
      | an address of 255 characters with role "editor"   |
      | { "email": "ada@example.com", "role": "owner" }   |
      | { "email": "ada@example.com", "role": "boss" }    |
      | { "role": "editor" }                              |
      | { "email": "ada@example.com" }                    |
      | { "email": "ada@example.com", "role": "editor", "x": 1 } |
      | the text "not json"                               |
```

```gherkin
Feature: Re-invite replaces the pending invitation (AC-5)

  Scenario: Re-invite issues a new invitation and token
    Given a pending invitation I1 for "ada@example.com" with role "viewer" and token T1 sent by the owner
    When the admin invites "ada@example.com" with role "admin"
    Then the response is 201 with a new id, role "admin", invitedBy = the admin, new createdAt and expiresAt
    And exactly one invitations row exists for the workspace and "ada@example.com"
    And a new mail carries T2
    And GET /api/invitations/T1 gives 404 with code "invitation_not_found"
    And GET /api/invitations/T2 gives 200 with role "admin"
    And accept with T1 and decline with T1 each give 404 with code "invitation_not_found"

  Scenario: Re-invite refused because the address became a member
    Given I1 with token T1 and "ada@example.com" became a member meanwhile
    When the owner re-invites "ada@example.com"
    Then the response is 409 with code "already_member"
    And I1 keeps its id, role, token_hash and expiresAt
    And GET /api/invitations/T1 gives 200
    And no mail is sent

  Scenario: Re-invite refused by the per-address limit
    Given I1 with token T1 and the address's 3 slots used in the last hour
    When the owner re-invites "ada@example.com"
    Then the response is 429 with code "rate_limited"
    And I1 is unchanged and T1 still previews with 200
    And no mail is sent

  Scenario: Insert of I2 fails inside the transaction
    Given I1 with token T1 and a repository stub that throws after the delete of I1
    When the owner re-invites "ada@example.com"
    Then the response is 500 with code "internal_error"
    And I1 is unchanged and T1 still previews with 200
    And no mail is sent
```

```gherkin
Feature: Inviting an existing member (AC-6)

  Scenario Outline: A member of any role cannot be invited
    Given "bob@example.com" is the <who> of the workspace
    When the owner invites "BOB@example.com"
    Then the response is 409 with code "already_member"
    And no invitations row is written
    And no mail is sent

    Examples:
      | who                 |
      | owner               |
      | admin (the caller)  |
      | editor              |
      | viewer              |

  Scenario: A pending invitation for a member's address is left unchanged
    Given a pending invitation for "bob@example.com" and Bob then joined through another path
    When the owner invites "bob@example.com"
    Then the response is 409 with code "already_member"
    And the pending invitation keeps its id, role, token_hash and expiresAt

  Scenario: A registered user who is not a member can be invited
    Given a user "carol@example.com" who is not a member
    When the owner invites "carol@example.com"
    Then the response is 201
```

```gherkin
Feature: Pending invitation cap (AC-7)

  Scenario: The 101st pending invitation is refused
    Given 100 pending invitations seeded through the repository
    When the owner invites a new address
    Then the response is 409 with code "too_many_invitations"
    And the invitations count stays 100
    And no mail is sent

  Scenario: Re-inviting one of the 100 is allowed
    Given the same 100 pending invitations
    When the owner re-invites one of the 100 addresses
    Then the response is 201
    And the invitations count stays 100

  Scenario: Expired rows are pruned before counting
    Given 99 pending and 5 expired invitations
    When the owner invites a new address
    Then the response is 201
    And the 5 expired rows are gone and the count is 100
```

```gherkin
Feature: Invitation rate limits (AC-8)

  Scenario: The 21st invite or resend in one workspace is refused
    Given 20 successful invites and resends to different addresses in the last hour, at known fake-clock times
    When the owner invites a further new address
    Then the response is 429 with code "rate_limited"
    And Retry-After holds whole seconds, at least 1, until the oldest of the 20 leaves the window
    And no invitations row is written
    And no mail is sent

  Scenario: Another workspace is not affected
    Given workspace A has used its 20 slots
    When the owner of workspace B invites a new address
    Then the response is 201

  Scenario: The 4th invite or resend for one address is refused
    Given 3 successful invites or resends for "ada@example.com" in workspace A in the last hour
    When the owner invites "ada@example.com" in workspace A
    Then the response is 429 with code "rate_limited" and a Retry-After header
    And an invite of "grace@example.com" in workspace A gives 201
    And an invite of "ada@example.com" in workspace B gives 201

  Scenario: The window passes
    Given workspace A has used its 20 slots
    When the fake clock moves past the window and the owner invites a new address
    Then the response is 201

  Scenario Outline: Refused requests use no slot
    Given workspace A has 19 successful invites in the last hour
    When a request is refused by <refusal>
    And the owner then invites a new address
    Then that invite gives 201

    Examples:
      | refusal                        |
      | 400 validation_failed          |
      | 403 forbidden                  |
      | 404 workspace_not_found        |
      | 404 invitation_not_found       |
      | 409 already_member             |
      | 409 too_many_invitations       |
      | 429 rate_limited (per address) |

  Scenario: Rule order for invite
    Given the address is a member, the workspace holds 100 pending invitations and both limits are used
    When the owner invites that address
    Then the response is 409 with code "already_member"

  Scenario: too_many_invitations comes before the rate limit
    Given 100 pending invitations and the workspace's 20 slots used
    When the owner invites a new address
    Then the response is 409 with code "too_many_invitations"

  Scenario: Rule order for resend
    Given the workspace's 20 slots used
    When the owner resends an unknown invitation id
    Then the response is 404 with code "invitation_not_found"

  Scenario: Both limits exceeded give one 429 with the larger wait
    Given the per-workspace and the per-address limits are both used, with different oldest times
    When the owner invites that address again
    Then the response is one 429 with code "rate_limited"
    And Retry-After equals the larger of the two waits
    And after the shorter wait has passed the same invite is still refused
    And after the larger wait has passed the same invite gives 201

  Scenario: The per-address limiter holds no address
    When the limiter's keys are inspected in a unit test
    Then no key equals or contains the email address
```

```gherkin
Feature: List pending invitations (AC-9)

  Scenario: Owner lists pending invitations newest first
    Given three pending invitations created at different times, two of them at the same time
    And one expired, one accepted, one declined and one revoked invitation
    When the owner calls GET .../invitations
    Then the response is 200 with Cache-Control "no-store"
    And the body parses with invitationListResponse
    And the items are ordered by createdAt descending, ties by id
    And the expired invitation is not listed and its row is deleted
    And accepted, declined and revoked invitations are not listed
    And no item holds the token or the token_hash

  Scenario: Inviter account deleted
    Given an invitation whose inviter's account was deleted
    When the owner lists invitations
    Then that item has invitedBy null

  Scenario: Other workspaces' invitations never appear
    Given a pending invitation in workspace B
    When the owner of workspace A lists invitations
    Then the list does not hold it

  Scenario: No pending invitation
    When the owner lists invitations of a workspace without any
    Then the response is 200 with { "invitations": [] }
```

```gherkin
Feature: Resend and revoke (AC-10)

  Scenario: Admin resends a pending invitation
    Given a pending invitation I created by the owner with token T1
    When the admin resends it at a later fake-clock time with no body
    Then the response is 200 and the body parses with invitationResponse
    And id, email, role and createdAt are unchanged
    And invitedBy is the admin and expiresAt is now plus 7 days
    And the row's token_hash changed
    And a new mail carries T2
    And T1 gives 404 with code "invitation_not_found" on preview, accept and decline
    And T2 previews with 200

  Scenario: A body sent with resend is ignored
    When the owner resends with the body "not json"
    Then the response is 200

  Scenario: Owner revokes a pending invitation
    Given a pending invitation with token T
    When the owner revokes it
    Then the response is 204 with an empty body
    And the row is gone and the list no longer holds it
    And T gives 404 with code "invitation_not_found" on preview, accept and decline
    And no mail is sent

  Scenario Outline: Unknown invitation ids give one 404 on both routes
    When the owner calls <route> with <id>
    Then the response is 404 with code "invitation_not_found"
    And nothing is written and no mail is sent

    Examples:
      | route  | id                                    |
      | resend | an unknown UUID                       |
      | resend | "abc"                                 |
      | resend | the id of an expired invitation       |
      | resend | the id of another workspace's invite  |
      | revoke | an unknown UUID                       |
      | revoke | "abc"                                 |
      | revoke | the id of an expired invitation       |
      | revoke | the id of another workspace's invite  |
```

```gherkin
Feature: The workspace-invitation mail (AC-11)

  Scenario: The mail is rendered from its data
    When renderMail renders "workspace-invitation" with inviterName "Grace", workspaceName "Training team", role "editor", a url and expiresAt 2026-12-29T10:00:00Z
    Then the subject is "You're invited to join Training team on synapse"
    And the text and the HTML name "Grace", "Training team" and "editor"
    And the url is the only link
    And the expiry date is stated as "29 December 2026"
    And the greeting holds no name

  Scenario: HTML values are escaped
    When the inviter name and the workspace name hold "<script>"
    Then the HTML holds "&lt;script&gt;" and no "<script>"

  Scenario: A failing transport does not change the answer
    Given a mail transport that rejects
    When the owner invites a new address
    Then the response is 201 and the row is committed
    And the log holds "mail_send_failed" with the kind and an id only

  Scenario: A transport that never resolves does not delay the answer
    Given a mail transport whose send never resolves
    When the owner invites a new address
    Then the response is 201 and the row is committed

  Scenario: The message userId is the inviter
    When the owner invites a new address
    Then the sent message's userId is the owner's id
```

```gherkin
Feature: Preview an invitation (AC-12)

  Scenario Outline: Anyone previews a valid token
    Given a pending invitation with token T
    When <caller> calls GET /api/invitations/T
    Then the response is 200 with Cache-Control "no-store"
    And the body parses with invitationPreviewResponse with workspaceName, inviterName, role, email and expiresAt
    And the invitations table is unchanged

    Examples:
      | caller                   |
      | a request with no session |
      | a signed-in other user   |

  Scenario: Inviter deleted
    Given the inviter's account was deleted
    When T is previewed
    Then inviterName is null

  Scenario Outline: Invalid tokens give one identical 404
    When <token> is previewed
    Then the response is 404 with code "invitation_not_found"
    And the body is identical to the unknown-token body

    Examples:
      | token                         |
      | an unknown 43-character token |
      | an expired token              |
      | a token replaced by re-invite |
      | a token replaced by resend    |
      | a revoked token               |
      | an accepted token             |
      | a declined token              |
      | a 42-character token          |
      | a 44-character token          |
      | a token holding "+"           |
      | a token holding "/" (encoded) |
      | a token holding "="           |
```

```gherkin
Feature: Accept an invitation (AC-13)

  Scenario: The invited verified user joins
    Given a signed-in user U with a verified email equal to the invited email, not a member
    When U posts { "token": T } to /api/invitations/accept with a valid Origin
    Then the response is 200 and the body parses with acceptInvitationResponse
    And U has a membership with the invited role
    And the invitation row is gone
    And T gives 404 with code "invitation_not_found" on preview, accept and decline
    And GET /api/workspaces for U lists the workspace with that role

  Scenario: Already a member
    Given U is already an editor of the workspace and holds a valid invitation with role "admin"
    When U accepts it
    Then the response is 200 with the same workspaceId
    And the invitation is deleted
    And U's membership and role "editor" are unchanged

  Scenario: The membership insert fails
    Given a repository stub that throws on the membership insert
    When U accepts
    Then the response is 500 with code "internal_error"
    And the invitation still exists

  Scenario: Unverified and mismatching user gets email_not_verified first
    Given U's email is set unverified in the database and differs from the invited email
    When U accepts
    Then the response is 403 with code "email_not_verified"

  Scenario: Different email
    Given a verified user whose email differs from the invited email
    When they accept
    Then the response is 403 with code "invitation_email_mismatch"
    And the invitation remains and no membership is added

  Scenario: Email compared lowercased
    Given the invited email "ada@example.com" and U's verified email set to "Ada@Example.com" directly in the database
    When U accepts
    Then the response is 200 and U has a membership with the invited role

  Scenario: No session
    When a request with no session accepts a valid token
    Then the response is 401 with code "unauthenticated"
    And the invitation remains

  Scenario Outline: Invalid bodies
    When U posts <body>
    Then the response is 400 with code "validation_failed" and details
    And the invitation remains

    Examples:
      | body                                  |
      | {}                                    |
      | { "token": "<42 characters>" }        |
      | { "token": "<43 characters with +>" } |
      | { "token": T, "x": 1 }                |

  Scenario Outline: Unusable tokens
    When U accepts <token>
    Then the response is 404 with code "invitation_not_found"

    Examples:
      | token            |
      | an unknown token |
      | an expired token |
      | a replaced token |
      | a revoked token  |
      | a used token     |

  Scenario Outline: Origin check
    When U accepts a valid token with <origin>
    Then the response is 403 with code "origin_rejected"
    And the invitation remains

    Examples:
      | origin                   |
      | a foreign Origin header  |
      | no Origin header         |
```

```gherkin
Feature: Decline an invitation (AC-14)

  Scenario Outline: Anyone declines a valid token
    Given a pending invitation with token T
    When <caller> posts { "token": T } to /api/invitations/decline
    Then the response is 204 with an empty body
    And the invitation row is gone
    And T gives 404 with code "invitation_not_found" on preview, accept and decline
    And no membership changes and no mail is sent

    Examples:
      | caller                                |
      | a request with no session             |
      | a signed-in user with another email   |

  Scenario Outline: Unusable tokens
    When <token> is declined
    Then the response is 404 with code "invitation_not_found"

    Examples:
      | token            |
      | an unknown token |
      | an expired token |
      | a replaced token |
      | a revoked token  |
      | a used token     |

  Scenario Outline: Invalid bodies and origins
    When a decline is sent with <input>
    Then the response is <status> with code "<code>"

    Examples:
      | input                    | status | code              |
      | a 42-character token     | 400    | validation_failed |
      | no token                 | 400    | validation_failed |
      | an unknown key           | 400    | validation_failed |
      | a foreign Origin         | 403    | origin_rejected   |
      | no Origin                | 403    | origin_rejected   |
```

```gherkin
Feature: Per-IP limit on preview, accept and decline (AC-15)

  Scenario: The 31st request from one IP is refused
    Given 30 requests from X-Forwarded-For "<IP_A>" to preview, accept and decline, mixed, with mixed outcomes, in the last 60 s
    When a 31st preview of a valid token is sent from "<IP_A>"
    Then the response is 429 with code "rate_limited"
    And Retry-After holds whole seconds, at least 1
    And the invitation is unchanged and nothing is read from it

  Scenario: The 31st accept is refused before authentication and validation
    Given 30 requests from "<IP_A>" in the last 60 s
    When a 31st accept without a session and with an invalid body is sent from "<IP_A>"
    Then the response is 429 with code "rate_limited", not 401 or 400

  Scenario: Another IP is not affected
    Given "<IP_A>" has used its 30 requests
    When a preview is sent from "<IP_B>"
    Then the response is 200

  Scenario: The window passes
    Given "<IP_A>" has used its 30 requests
    When the fake clock moves 60 s past the oldest and a preview is sent from "<IP_A>"
    Then the response is 200

  Scenario: Requests without the header share one fallback key
    Given 30 requests without X-Forwarded-For
    When a 31st request without the header is sent
    Then the response is 429 with code "rate_limited"

  Scenario: A two-value header uses the fallback key
    Given 30 requests with X-Forwarded-For "<IP_B>, <IP_C>"
    When a 31st request without the header is sent
    Then the response is 429 with code "rate_limited"
    And a preview with X-Forwarded-For "<IP_B>" gives 200
    And a preview with X-Forwarded-For "<IP_C>" gives 200

  Scenario Outline: Key normalization matches the auth limiter
    When the client IP key is computed for X-Forwarded-For "<header>"
    Then the key is <key>

    Examples:
      | header                  | key                                          |
      | 203.0.113.7             | "203.0.113.7"                                |
      |  203.0.113.7 ,          | "203.0.113.7"                                |
      | ::ffff:203.0.113.7      | "203.0.113.7"                                |
      | 2001:db8:1:2:3:4:5:6    | the /64 prefix, same as for 2001:db8:1:2::9  |
      | not-an-ip               | the fallback key                             |
      | (empty)                 | the fallback key                             |
```

```gherkin
Feature: One answer for every invalid token (AC-16)

  Scenario Outline: Identical 404 across states and routes
    Given a token that is <state>
    When it is previewed, accepted by the matching verified user, and declined
    Then each response is 404 with code "invitation_not_found"
    And the bodies are identical and the headers are identical apart from X-Request-Id

    Examples:
      | state                     |
      | unknown                   |
      | expired                   |
      | replaced by re-invite     |
      | replaced by resend        |
      | revoked                   |
      | accepted                  |
      | declined                  |
```

```gherkin
Feature: No email or token in logs (AC-17)

  Scenario: The invitation suites leak nothing into the logs
    Given fixtures with a workspace name "Team-<random>", an inviter name holding a marker and addresses "ada-<random>@example.com"
    And the outbox runs in non-development mode
    When the #21 integration flows run and their log lines are captured
    Then no line contains an "@" address, any marker, any token or token hash read during the run
    And no line contains "/invite/" followed by anything other than ":token"
    And invitation events carry only request id, user id, workspace id and invitation id
    And the capture holds the suite's own workspace id in an "invitation_created" event

  Scenario: Token paths are redacted in the request log
    Given a valid token T and an unknown 43-character token U
    When GET /invite/T, GET /invite/U, GET /api/invitations/T and GET /api/invitations/U are requested
    Then the captured "request" lines hold the paths "/invite/:token" and "/api/invitations/:token"
    And no line contains T or U

  Scenario: Verification requests do not leak the callback token
    When the sign-up, the verification link and the redirect of AC-18 to AC-20 run with an invite callback for T
    Then no captured line contains T

  Scenario Outline: loggablePath unit cases
    When loggablePath gets "<path>"
    Then it returns "<logged>"

    Examples:
      | path                               | logged                             |
      | /invite/<token>                    | /invite/:token                     |
      | /invite/<token>/x                  | /invite/:token                     |
      | /api/invitations/<token>           | /api/invitations/:token            |
      | /api/invitations/<token>/x         | /api/invitations/:token            |
      | /invite                            | /invite                            |
      | /api/invitations/accept            | /api/invitations/accept            |
      | /api/invitations/decline           | /api/invitations/decline           |
      | /api/workspaces/<id>/invitations   | /api/workspaces/<id>/invitations   |
      | the reset link                     | the reset link route pattern       |
```

```gherkin
Feature: The shared verification callback accepts the invite callback (AC-18)

  Scenario: Sign-up with an invite callback
    Given an invitee without an account
    When they post /api/auth/sign-up/email with a valid body and callbackURL "/verify-email?next=%2Finvite%2F<T>"
    Then the answer equals the answer with the plain callback
    And the account is created unverified
    And one "verify-email" mail is sent

  Scenario: Resend with an invite callback
    When an unverified user posts /api/auth/send-verification-email with callbackURL the invite callback
    Then the answer equals the answer with the plain callback and one "verify-email" mail is sent

  Scenario: The builder returns the invite callback
    When inviteVerifyCallback is called with a token that parses with invitationTokenSchema
    Then it returns "/verify-email?next=%2Finvite%2F" followed by the token
    And the value parses with signUpRequest's callbackURL

  Scenario Outline: Malformed invite callbacks are refused on sign-up and resend
    When sign-up and resend are each sent with callbackURL <value>
    Then each response is 400 with code "validation_failed"
    And no account is created and no mail is sent

    Examples:
      | value                                         |
      | the invite callback with a 42-character token |
      | the invite callback with a 44-character token |
      | a token holding "+", "/", "=" or "."          |
      | "/verify-email?next=%2finvite%2f<T>"          |
      | "/verify-email?next=%2F%2Finvite%2F<T>"       |
      | "/verify-email?next=%252Finvite%252F<T>"      |
      | "/verify-email?next=/invite/<T>"              |
      | the invite callback plus "&next=%2Fw"         |
      | the invite callback plus "&x=1"               |
      | the invite callback plus "#"                  |
      | "/verify-email?next=%2Faccount"               |
      | "/verify-email?next=%2Fw"                     |
      | "/verify-email/?next=%2Finvite%2F<T>"         |
      | "/account?email=changed"                      |
      | "http://localhost:3300/verify-email"          |
      | the absolute URL of the invite callback       |

  Scenario: Other request schemas are unchanged
    Then signInRequest, changeEmailRequest and requestPasswordResetRequest accept and refuse exactly what they do today
```

```gherkin
Feature: The verification mail carries the invite callback (AC-19)

  Scenario: Sign-up with the invite callback C
    When an invitee signs up with callbackURL C
    Then the "verify-email" mail's only link is "{PUBLIC_ORIGIN}/api/auth/verify-email?token=<token>&callbackURL=" followed by encodeURIComponent(C)
    And URLSearchParams on that link gives exactly one callbackURL, equal to C

  Scenario: Plain callback unchanged
    When a user signs up with callbackURL "/verify-email"
    Then the link is identical to today's buildVerificationUrl output

  Scenario Outline: Any other library url gives the plain callback and still sends the mail
    When sendVerificationEmail is called with <url>
    Then the mail's callbackURL is "/verify-email"
    And the mail is sent

    Examples:
      | url                                        |
      | a url with callbackURL "/"                 |
      | no url                                     |
      | a url that does not parse                  |
      | a url without callbackURL                  |
      | a url with two callbackURL parameters      |
      | a url with a callbackURL failing the pattern |

  Scenario: Change-email and reset mails are unchanged
    Then the change-email-approve, change-email-verify and reset-password links are built as today

  Scenario: Sign-in of an unverified invitee returns to the plain callback
    Given an unverified invitee who signed up with C
    When they sign in
    Then the verification mail sent on sign-in has callbackURL "/verify-email"

  Scenario: A failing send logs no link
    Given a transport that rejects
    When an invitee signs up with C
    Then the log holds "mail_send_failed" with the kind and the user id only
```

```gherkin
Feature: Following the verification link returns to the invitation (AC-20)

  Scenario: Valid sign-up token with the invite callback
    Given a mailed link with the invite callback C for token T and a valid sign-up token
    When the invitee follows it
    Then the response is 302 with Location exactly C
    And the email is verified
    And the response sets the same session cookie as the plain callback
    And GET /api/invitations/T still answers 200

  Scenario Outline: Library verification errors keep next
    Given the library reports <code> for that link
    When the invitee follows it
    Then the response is 302 with Location "/verify-email?error=<code>&next=%2Finvite%2F<T>"

    Examples:
      | code           |
      | TOKEN_EXPIRED  |
      | INVALID_TOKEN  |
      | USER_NOT_FOUND |

  Scenario: Library redirect elsewhere
    Given the library redirects to any other location
    Then the response is 302 with Location "/verify-email?error=INVALID_TOKEN&next=%2Finvite%2F<T>"

  Scenario: Change-email token with the invite callback
    Given C and a token whose requestType claim is a change-email type
    When the link is followed
    Then the response is 302 with Location "/verify-email?error=INVALID_TOKEN&next=%2Finvite%2F<T>"
    And the library is not called
    And no response for C has a Location starting with "/account"

  Scenario Outline: Token refused before the library
    Given the valid invite callback C and <token>
    When the link is followed
    Then the response is 302 with Location "/verify-email?error=INVALID_TOKEN&next=%2Finvite%2F<T>"
    And the library is not called

    Examples:
      | token                       |
      | no token parameter          |
      | two token parameters        |
      | a token over 2048 characters |

  Scenario Outline: Callbacks that fail the pattern are unknown callbacks
    Given a link whose callbackURL is <callback>
    When it is followed
    Then the response is 302 with Location "/verify-email?error=INVALID_TOKEN"
    And the library is not called

    Examples:
      | callback                                  |
      | the invite callback with a 44-char token  |
      | the invite callback with "%252F"          |
      | the invite callback plus "&x=1"           |
      | two callbackURL parameters                |

  Scenario: Existing callbacks unchanged
    When the existing auth-account-email-links and verification suites run
    Then they pass unchanged
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | Error classes (AC-1); token mint/hash (AC-2); both AC-8 limiters and the AC-15 limiter with a fake clock (check-without-record, record, max wait, `makeRoom` cap, keyed hash); client IP key function (AC-15 table); `renderMail` for `workspace-invitation` (AC-11); `loggablePath` (AC-17); `buildVerificationUrl` and `sendVerificationEmail` callback selection (AC-19); verify-route helpers for the invite callback (AC-20); service rule order with a stub repository. |
| **Unit Tests (Shared)** | Required | `verifyCallback`, the exported pattern and `inviteVerifyCallback` against every AC-18 case, in `packages/shared/src/auth/requests.test.ts`. |
| **Unit Tests (Frontend)** | Not Applicable | No web code in this story (#24 owns the pages). |
| **API Integration Tests** | Required | Every endpoint through `createAuthHarness`/`createApp` with the real SQLite test database: AC-3 to AC-16 role matrix, happy paths, every negative row, transactions with repository stubs, outbox content, limits with fake clock and `limits: 'on'`; AC-17 log capture; AC-18 to AC-20 sign-up, resend, mail link and redirect. Route walk updated (13 handlers). |
| **E2E / Playwright Tests** | Not Applicable | Backend-only; the invite journey is #25. |
| **Accessibility (WCAG 2.1 AA)** | Not Applicable | No UI. The mail HTML is minimal text and one link, as the other templates. |
| **Translations / i18n** | Not Applicable | Server mail uses the existing `en` locale table; no web strings. |
| **Role-Based / Authorization** | Required | Integration: owner/admin/editor/viewer × four routes; personal workspace owner; non-member/unknown/malformed id; `401`; accept needs session plus verified matching email; preview and decline are public. |
| **Security (OWASP)** | Required | Integration and unit: token never stored or logged (AC-2, AC-17); one `404` body for every invalid token/id (AC-16, AC-10); origin check on POST/DELETE; rate limits (AC-8, AC-15); HTML escaping (AC-11); open-redirect safety of the verify route (AC-20 fixed `Location` forms); no address in limiter maps. |

### Notes per Required category

- **Unit (Backend)**. *What*: listed above. *Why*: AC-1, AC-2, AC-8, AC-11, AC-15, AC-17, AC-19, AC-20.
  *Watch out for*: existing limiters record in `tryConsume`; the new ones need separate check and record
  methods. Retry-After rounding uses `Math.ceil` with a floor of 1 (`workspaces/limits.ts:45-46`). Expiry
  date formatting must be UTC, not the test machine's zone. `getIP` returns `'127.0.0.1'` under
  `NODE_ENV=test` for the fallback, so a unit test of the key function should assert "same key for all
  fallback cases" rather than a literal value, or pin `NODE_ENV`.
- **Unit (Shared)**. *Why*: AC-18 requires every case in the shared tests. *Watch out for*: match the
  whole string with the anchored pattern; do not URL-decode before matching.
- **API Integration**. *Why*: AC-3 to AC-20. *Watch out for*: register the invitation routes before
  `app.route(WORKSPACE_PATH, ...)`; mail sending is fire-and-forget, so wait with `waitForMails`/`flush` from
  `test-support.ts` before asserting the outbox, and use a never-resolving transport for the AC-11 case; the
  harness has limits off by default (use `limits: 'on'` and `now`); use `forwardedFor(ip)` and do not use
  `127.0.0.1` as a single-value header in AC-15 tests (it equals the test-mode fallback key); seed 100
  invitations through the repository, not 100 HTTP calls (which would hit AC-8).
- **Role-Based**. *Why*: AC-3, AC-13. *Watch out for*: assert "nothing written" by row snapshot and "no
  mail" by outbox length, not by status alone.
- **Security**. *Why*: AC-2, AC-10, AC-11, AC-15 to AC-17, AC-20. *Watch out for*: the AC-16 comparison must
  exclude only `X-Request-Id`; any `Retry-After` or `Cache-Control` difference fails it.

## Assumptions

- ASSUMPTION-1 (AC-15, fallback key): the implementation uses `getIP` from `better-auth/api` (a re-export of
  `@better-auth/core/utils/ip`; `apps/server` depends on `better-auth` directly, not on `@better-auth/core`).
  When `getIP` returns `null` (production without a trustworthy header), the request uses one constant
  fallback key; in test and development `getIP` itself returns `'127.0.0.1'`, which then is the fallback key.
- ASSUMPTION-2 (AC-15, refused request): the 31st request refused with `429` is not recorded (as every
  existing limiter), so the wait is measured from the oldest of the 30.
- ASSUMPTION-3 (AC-15, what counts): a request "reaches the limiter" once the origin check has passed; a POST
  refused with `403 origin_rejected` uses no slot (the order of checks puts origin first).
- ASSUMPTION-4 (AC-8, keys): the per-workspace limiter keys on the workspace id; the per-address limiter keys
  on an HMAC of workspace id plus `normalizeEmailKey(email)` with a per-process random secret (as
  `createKeyer`).
- ASSUMPTION-5 (limiter wiring): `createApp` takes options for the invitation limiters and the per-IP limiter
  with the `createWorkspaceLimiter` pattern (default new instance, `false` turns it off), and `server.ts`
  builds them once; the test harness `limits: 'on'` turns them on.
- ASSUMPTION-6 (AC-3 pruning): pruning runs after the guard and body validation, inside the same route work
  (before the rule checks of AC-6 to AC-8); a refused request may still prune, which is not observable as
  required.
- ASSUMPTION-7 (AC-11 date): the expiry is formatted `D Month YYYY` in English and UTC, for example
  `29 December 2026`, with no time of day.
- ASSUMPTION-8 (AC-11 role): the mail names the role by its value (`admin`, `editor`, `viewer`); no
  translated label table is added.
- ASSUMPTION-9 (logging events): invitation events are named `invitation_created`, `invitation_resent`,
  `invitation_revoked`, `invitation_accepted`, `invitation_declined`, each with ids only. Only
  `invitation_created` is named by the AC.
- ASSUMPTION-10 (AC-12 `/`): a token holding `/` reaches `GET /api/invitations/:token` only percent-encoded
  (`%2F`); an unencoded `/` makes a two-segment path, which is not a defined route and falls to the not-found
  handler. The `404 invitation_not_found` case is tested with `%2F`.
- ASSUMPTION-11 (route walk): AC-3's "8 to 12" counts the story routes; the spec's assertion, which also
  counts the AC-2 hook route, moves from 9 to 13 (see Codebase Anchors).
- ASSUMPTION-12 (accept, already a member): the owner never reaches this case (the owner cannot be invited,
  AC-6), but a member invited before joining by another path does, and gets `200` with no role change.

## Open Questions

None. No conflict found between an approved criterion and the current code; the departures from
`design.md` and `templates.ts` are listed above and follow the approved AC.

## Discovered Requirements

- **Proxy must overwrite `X-Forwarded-For`** (AC-15 last bullet): already tracked as a separate security
  follow-up; it also affects the auth limiter. Not in scope.
- **Unverified invitee who signs in loses the invitation callback** (AC-19 known limitation): a later story
  could let sign-in carry a callback. Not in scope.

## Tracker Verdict

**Not needed**: Approved AC mode; the AC are copied verbatim and the tracker already carries the refinement
marker for this text.
