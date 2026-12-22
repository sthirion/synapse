# Requirements: 24 — Web members and accept-invitation pages

- **Tracker story**: [#24](<https://github.com/sthirion/synapse/issues/24>)
- **Mode**: Approved AC (copied verbatim from `context.md`; refinement marker `ac-sha256=61ffd4f6…`)
- **Scope**: `[frontend]` (`apps/web`; reads `@synapse/shared`). No server change.
- **Baseline**: `main` at `0a59b70` (#19 to #23 merged)
- **Predecessor**: #23 (closed): `WorkspaceLayout`, `useWorkspace()`, sub-navigation, #23 AC-13 access-change handling
- **Related**: #21 (closed): invitation routes and the invite verification callback
- **Successor**: #25: Playwright journeys, axe-core and 320 px checks for these pages (AC-20)

## Requirements

- **REQ-WS-024-1**: The system shall give owners and admins of an organization workspace a members page to list,
  invite, re-role and remove members and to manage pending invitations; every member sees the list and non-owners
  can leave. Actor: signed-in workspace member. Precondition: organization workspace loaded by `WorkspaceLayout`.
  Priority: Must. Traces AC-1 to AC-10.
- **REQ-WS-024-2**: The system shall let an invited person open `/invite/:token`, see the invitation and join or
  decline it, signed in or not. Actor: invitee (with or without account). Priority: Must. Traces AC-11, AC-12,
  AC-15 to AC-17.
- **REQ-WS-024-3**: The system shall carry a same-origin `next` and the invited email through sign-in, sign-up,
  check-email and email verification, sending the server only the exact invite callback. Priority: Must. Traces
  AC-13, AC-14, AC-18.
- **REQ-WS-024-4**: All new UI shall be translated, accessible (WCAG 2.1 AA) and usable at 320 CSS px. Priority:
  Must. Traces AC-19, AC-20.

## Acceptance Criteria

Copied verbatim from `.github/memorybank/stories/24/context.md` (approved; do not edit here).

Notation: "workspace call" as in #23. Every visible string, accessible name, role label and document title
comes from `apps/web/src/i18n/en.ts`; server `message` texts are never shown. Role labels are the #23 ones
(Owner, Admin, Editor, Viewer). Names and emails are rendered as text (no HTML) with the shared
`overflow-wrap: anywhere` class of #23 AC-6. "Generic message" is the existing `authErrors.generic`-style
"Something went wrong. Try again." key.

### Members page

**AC-1: Route, sub-navigation and personal workspaces**

- Given #23's layout, when this story ships, then `members` is a child route of `/w/:workspaceId` rendering
  `MembersPage`, and the sub-navigation shows the entries Home, Members, Settings in that order; Members is
  present only for `kind: "organization"` (via `useWorkspace().can('members.view')` and the kind), with
  `aria-current="page"` on `/w/:workspaceId/members`.
- The page has an `<h1>` "Members" and a document title holding "Members" and the workspace name.
- Given a personal workspace, when any of its pages renders, then there is no Members entry; opening
  `/w/<personal id>/members` directly navigates with `replace` to `/w/<personal id>` and sends no members or
  invitations request.
- Negative: a signed-out visitor is sent to `/signin?next=%2Fw%2F<id>%2Fmembers`; a workspace answering `404`
  shows #23 AC-4's not-found page.

**AC-2: Member list for every member**

- Given any member (owner, admin, editor, viewer), when the page loads, then `GET
  /api/workspaces/:workspaceId/members` is called (query key `['members', id]`) and a list shows every member
  in the API order (owner first), each with display name, email and translated role; the caller's own row
  carries a translated "(you)" marker.
- While loading a translated loading message is shown; a network or `5xx` failure shows a translated error
  with "Try again", which refetches.
- Unit test: a 50-character display name (`DISPLAY_NAME_MAX_LENGTH`) and a 254-character email are fully in the DOM text with the wrap
  class; a display name holding `<script>` is shown as text.

**AC-3: Controls per role**

What each caller sees is decided by `useWorkspace().can()` (`members.manage`, `workspace.leave`), never by
comparing role strings:

| Control | owner | admin | editor | viewer |
| --- | --- | --- | --- | --- |
| Member list | yes | yes | yes | yes |
| Invite form and pending invitations | yes | yes | no | no |
| Role and Remove controls on other non-owner rows | yes | yes | no | no |
| Role and Remove controls on the owner's row and on the caller's own row | no | no | no | no |
| "Leave workspace" | no (explanation instead) | yes | yes | yes |

- Negative: for an editor or viewer, no `GET .../invitations` request is sent and no invite, role, remove,
  resend or revoke control exists in the DOM.

**AC-4: Invite**

- Given an owner or admin, when the page loads, then an invite form shows a labelled email field, a labelled
  role select with Admin, Editor and Viewer (the `assignableRoles`, default Viewer) and a "Send invitation"
  button.
- Given an invalid email (empty, malformed, more than 254 characters, per `validateEmail`), when submitted,
  then no request is sent, a translated message is shown on the field (announced, `aria-describedby`) and focus
  moves to it.
- Given a valid email, when submitted, then exactly one `POST /api/workspaces/:workspaceId/invitations` with
  `{ "email": <trimmed, lowercased>, "role": <selected> }` is sent (double submit sends one); on `201` the
  `['invitations', id]` query is invalidated, the pending list shows the address, the email field is cleared,
  the role is kept, and a translated "Invitation sent to <email>." status is announced (`role="status"`).
- Negative, each with the typed email kept and no list change:
  - `409 already_member`: "<email> is already a member of this workspace." on the email field.
  - `409 too_many_invitations`: "This workspace has 100 pending invitations. Revoke some before you invite
    more." as a form message.
  - `429 rate_limited`: "You have sent many invitations recently. Try again later." as a form message.
  - `400 validation_failed` with `details` on `email` or `role`: the field message; any other failure except
    those of #23 AC-13: the generic message.

**AC-5: Pending invitations**

- Given an owner or admin, when the page loads, then `GET /api/workspaces/:workspaceId/invitations` is called
  (query key `['invitations', id]`) and a "Pending invitations" section lists each invitation in the API order
  (newest first) with email, translated role, inviter ("Invited by <displayName>", or a translated "Invited
  by a former member" when `invitedBy` is `null`) and expiry date (date only, through the i18next date
  formatter in the active language).
- Given no pending invitation, then a translated "No pending invitations." text is shown.
- Loading and failure states as AC-2; a failure of this list does not hide the member list.

**AC-6: Resend and revoke**

- Resend: given a pending invitation, when the owner or admin presses its "Resend" button (accessible name
  includes the email), then one `POST .../invitations/:invitationId/resend` is sent with no body; on `200` the
  list is invalidated and "Invitation sent again to <email>." is announced.
- Revoke: when they press "Revoke", then a `ConfirmDialog` names the email; Confirm sends one `DELETE
  .../invitations/:invitationId`; Cancel or Escape sends nothing. On `204` the dialog closes, the invitation is
  gone from the list, focus moves to the "Pending invitations" heading, and "Invitation to <email> revoked." is
  announced.
- Negative: `404 invitation_not_found` (expired, accepted, revoked or replaced meanwhile) shows "This
  invitation is no longer pending." and refetches the list; `429 rate_limited` on resend shows the AC-4 rate
  message; other failures except those of #23 AC-13 show the generic message; the dialog stays open on a
  failure inside it.

**AC-7: Change a member's role**

- Given an owner or admin, on each row that has controls (AC-3), when the page loads, then a select labelled
  "Role for <displayName>" shows the member's current role among Admin, Editor and Viewer, with a "Change
  role" button next to it; choosing a value sends nothing by itself.
- Given another value is chosen, when "Change role" is pressed, then one `PATCH .../members/:userId` with
  `{ "role": <value> }` is sent; on `200` the row shows the response's role (`['members', id]` updated or
  invalidated) and "<displayName> is now <role>." is announced. Pressing it with the current role sends
  nothing.
- Negative: `404 member_not_found` shows "This person is no longer a member." and refetches the list;
  `403 cannot_modify_owner` and `409 cannot_modify_self` (stale list) show a translated "This member's role
  cannot be changed." and refetch; other failures except those of #23 AC-13 show the generic message and the
  select returns to the stored role.

**AC-8: Remove a member**

- Given an owner or admin, on each row with controls, when they press "Remove" (accessible name "Remove
  <displayName>"), then a `ConfirmDialog` names the member and says they lose access to the workspace at once;
  Confirm sends one `DELETE .../members/:userId`; Cancel or Escape sends nothing.
- On `204`: the dialog closes, the row is gone, `['members', id]`, `['workspace', id]` and `['workspaces']` are
  invalidated (member count), focus moves to the "Members" heading, and "<displayName> was removed." is
  announced.
- Negative: `404 member_not_found` closes the dialog, shows "This person is no longer a member." and refetches;
  `403 cannot_modify_owner` or `409 cannot_modify_self` show "This member cannot be removed." and refetch;
  other failures except those of #23 AC-13 show the generic message in the dialog.

**AC-9: Leave**

- Given an admin, editor or viewer (`can('workspace.leave')`), when they press "Leave workspace", then a
  `ConfirmDialog` names the workspace and says they lose access until invited again; Confirm sends one `POST
  /api/workspaces/:workspaceId/leave`; Cancel or Escape sends nothing.
- On `204`: `['workspace', id]`, `['members', id]` and `['invitations', id]` are removed from the cache,
  `['workspaces']` is invalidated, `localStorage` `synapse.lastWorkspaceId` is removed if it equals the id, and the
  app navigates with `replace` to `/w`. No #23 AC-13 access notice is shown for this workspace afterwards.
- Given the owner of an organization workspace, when the page loads, then there is no "Leave workspace"
  button; a translated text says "As the owner you cannot leave this workspace. Transfer ownership or delete
  the workspace first." with a link to `/w/:workspaceId/settings`.
- Negative: `409 owner_cannot_leave` (made owner meanwhile) closes the dialog, shows the owner text and
  refetches `['workspace', id]`; other failures except those of #23 AC-13 show the generic message in the
  dialog and nothing navigates.

**AC-10: Access changes on the members page**

- Given the members page, when any of its workspace calls answers `403 forbidden` or `404
  workspace_not_found`, then #23 AC-13 applies unchanged (refetch, dialogs close, notice); after the refetch,
  `['members', id]` is refetched too and a demoted admin sees the editor or viewer view of AC-3 (no invitation
  request is sent).
- Negative: `403 cannot_modify_owner`, `404 member_not_found`, `404 invitation_not_found`, `409` and `429` do
  not trigger the notice.

### Accept-invitation page

**AC-11: `/invite/:token` loads the preview**

- Given the public route `/invite/:token` (inside the app `Layout`, outside `RequireAuth`), when it loads with
  a token that parses with `invitationTokenSchema`, then `GET /api/invitations/:token` is called once (query
  key `['invitation', token]`, no automatic retry on `404`) together with the session (`useCurrentUser`).
- Given `200`, then the page shows an `<h1>` "Join <workspaceName>", "<inviterName> invited you to join as
  <role>." (or "You are invited to join as <role>." when `inviterName` is `null`), the invited email and the
  expiry date (as AC-5). The document title is a fixed translated "Workspace invitation" (never the token).
- While loading a translated loading message is shown; a network or `5xx` failure shows a translated error with
  "Try again"; `429 rate_limited` shows "Too many requests. Wait a minute and try again." with "Try again".
- Negative: a token that fails `invitationTokenSchema` (42 or 44 characters, `+`, `/`, `=`) shows AC-16's
  invalid page and sends no request.

**AC-12: Signed out**

- Given a signed-out visitor and a `200` preview, then the page shows a "Sign in" link to
  `/signin?next=%2Finvite%2F<token>` and a "Create account" link to `/signup?next=%2Finvite%2F<token>`, each
  carrying the invited email to the next page (ASSUMPTION-1: in router navigation state, not in the URL), and
  a "Decline" button (AC-15).
- Given the session is still loading, then no action is shown yet.

**AC-13: Sign-in and sign-up honour `next` and prefill the email**

- Given `/signin` or `/signup` opened from AC-12's link, when the page renders, then the email field holds the
  invited email and stays editable; opened without that state, the field is empty (unchanged).
- Sign-in with a safe `next`: on success the app navigates with `replace` to `safeNextPath(next)`
  (`/invite/<token>`); the "Create account" link on `/signin` keeps the same `next` (and the email state).
- Sign-up with a safe `next` that is an invitation path (`/invite/<token>` whose token parses with
  `invitationTokenSchema`, nothing else in the path, no query or hash): the body's `callbackURL` is exactly
  `/verify-email?next=%2Finvite%2F<token>` (#21 contract), produced by #21's shared builder (for example
  `inviteVerifyCallback(token)`), never assembled by hand in the web; sign-up and every resend use that
  builder. Without `next`, with one that `safeNextPath` rejects,
  or with any other safe path (for example `/account`, which #21 does not accept as a callback), it stays
  `/verify-email`. The check-email page receives the `next` in navigation state, and its "Send another link"
  resend uses the same `callbackURL`; the sign-in page's "Send another link" for `email_not_verified` does the
  same when it has a safe invitation `next`.
- Known limitation (not fixed here): an unverified invitee who signs in gets the verification mail the server
  sends on sign-in (`sendOnSignIn`); the sign-in body takes no `callbackURL`, so that mail returns to plain
  `/verify-email` and then `/w`. The invitee reopens the invitation email. Only the explicit "Send another
  link" keeps the invitation.
- A signed-in visitor who opens `/signin?next=%2Finvite%2F<token>` or `/signup?next=...` is sent to
  `/invite/<token>` (`RedirectIfSignedIn`, unchanged).

**AC-14: Verification returns to the invitation**

- Given a sign-up from AC-12, when the invitee follows the verification link, then the server (#21) redirects
  to `/verify-email?next=%2Finvite%2F<token>` with a new session, and the verify page navigates with `replace`
  to `safeNextPath(next)` (run again on the client), so the invitee lands on `/invite/<token>` signed in and
  sees AC-15's "Join".
- The session comes from `autoSignInAfterVerification` in the browser that opens the link, which may be another
  browser or tab than the one that signed up; the original tab is not signed in by this. Tests start from the
  verify page with a session, not from the sign-up tab.
- The verify page follows any `next` that passes `safeNextPath`, as the accounts pages do today (for example
  `/verify-email?next=%2Faccount` goes to `/account`); only an exact invite path is ever sent to the server as a
  callback (AC-13, AC-18), so a non-invite `next` reaches this page only through a hand-made URL. Without
  `next`, or with an unsafe one, the verify page goes to `/w` (#23 AC-1). When the session check says signed
  out, it goes to `signInPathFor(safe next)` (or `/signin` with no `next`).
- On a verification error, the server keeps `next` for the invite callback
  (`/verify-email?error=<code>&next=%2Finvite%2F<token>`, #21); the page's "Sign in" link then carries the safe
  `next`, and its resend form uses the invite `callbackURL` of AC-13.

**AC-15: Signed in with the invited email: Join and Decline**

- Given a signed-in user whose email equals the preview's `email` (compared lowercased), then the page shows
  "Join workspace" and "Decline".
- Join sends one `POST /api/invitations/accept` with `{ "token": <token> }` (double press sends one); on `200`
  `['workspaces']` is invalidated, the preview query is removed, and the app navigates with `replace` to
  `/w/<workspaceId>`. An existing member gets the same `200` and the same navigation.
- Decline (signed in or out) opens a `ConfirmDialog` naming the workspace; Confirm sends one `POST
  /api/invitations/decline` with `{ "token": <token> }`; on `204` the page replaces the actions with "You
  declined the invitation to <workspaceName>." (`role="status"`) and a link to `/w` when signed in or `/` when
  signed out.
- Negative: `404 invitation_not_found` (revoked, replaced or used meanwhile) shows AC-16's page; `403
  invitation_email_mismatch` refetches the session and shows AC-17; `403 email_not_verified` shows "Verify your
  email address before you join." with a "Send another link" button carrying the `next`; `429 rate_limited`
  shows the AC-11 rate message; `401 unauthenticated` (session expired) refetches the session and shows AC-12's
  signed-out view; any other failure shows the generic message; nothing navigates.

**AC-16: Invalid link**

- Given `GET /api/invitations/:token` answers `404 invitation_not_found` (unknown, expired, replaced, revoked,
  accepted or declined) or the token is malformed (AC-11), then the page shows an `<h1>` "This invitation link
  is not valid", a message "It may have expired, been used, or been replaced by a newer invitation. Ask the
  person who invited you to send a new one." and a link home (`/w` when signed in, `/` when signed out). No
  workspace, inviter or email is shown.

**AC-17: Signed in with another email**

- Given a signed-in user whose email differs from the preview's `email`, then the page shows "This invitation
  was sent to <invited email>. You are signed in as <own email>." and a "Sign out" button; no Join or
  Decline.
- Sign out calls the existing sign-out request, clears the query cache like `UserMenu`, and stays on
  `/invite/<token>`, which then shows AC-12's signed-out view (preview refetched). A failed sign-out shows the
  existing translated sign-out error.

### Cross-cutting

**AC-18: `next` stays same-origin**

- Given `next` set to `https://evil.example/x`, `//evil.example`, `/\evil.example`, `javascript:alert(1)`,
  `/signin` or a value over 2048 characters, when sign-in, sign-up or verification completes, then the app goes
  to `/w`, never to that value; sign-up sends `callbackURL: "/verify-email"` with no `next`; links built on
  `/signin` and the check-email page carry no `next`.
- Given `next` = `/invite/<token>?x=1`, `/invite/<42-character token>` or `/account`, when sign-up is submitted,
  then `callbackURL` is `/verify-email` (only the exact invite form of AC-13 is sent).
- Every navigation and every `callbackURL` built from `next` uses `safeNextPath`'s result, never the raw query
  value. Unit tests cover sign-in, sign-up (request body asserted), check-email resend and the verify page.

**AC-19: Translations and accessibility**

- As #23 AC-14 for every new page, section, dialog and message; the pseudo-locale test renders the members
  page (owner, viewer) and the accept page (each state) with no untranslated text.
- Every role select and email field has a visible label; row buttons have accessible names that name the
  member or email; status messages use `role="status"`, errors are announced; after a dialog closes on success,
  focus moves to the section heading named in the AC, otherwise back to the opener.

**AC-20: Narrow screens**

- Given a 320 CSS px wide viewport, when the members page (owner view with a 50-character display name (`DISPLAY_NAME_MAX_LENGTH`), a
  254-character email and pending invitations; viewer view; each dialog open) and the accept page (each state)
  are shown, then nothing scrolls horizontally and no text is clipped. Verified by #25 (ASSUMPTION-8); member
  rows may stack their controls below the name.

## Codebase Findings

Verified against `main` at `0a59b70`. These shape the implementation; none contradicts an approved criterion.

- **Server callback contract** (`packages/shared/src/auth/requests.ts`): `signUpRequest.callbackURL` and
  `resendVerificationRequest.callbackURL` accept only `'/verify-email'` or a string matching
  `INVITE_VERIFY_CALLBACK_PATTERN` = `^/verify-email\?next=%2Finvite%2F[A-Za-z0-9_-]{43}$` (exact, `%2F`
  upper-case, nothing after the token). Anything else answers `400 validation_failed`. `inviteVerifyCallback(token)`
  and `VERIFY_EMAIL_CALLBACK` are exported from `@synapse/shared`; `inviteVerifyCallback` **throws** on an invalid
  token, so the web must call it only after `invitationTokenSchema.safeParse` succeeds. `encodeURIComponent` of
  `/invite/<base64url token>` yields exactly the accepted form, but AC-13 requires the shared builder, not
  `signInPathFor`-style encoding.
- **Server email links**: the verification mail keeps the invite callback only when the request's `callbackURL`
  is exactly the invite form (`verificationCallbackOf` in `apps/server/src/auth/auth.ts`); the invitation mail
  links to `/invite/<token>`; the server serves the SPA for `/invite/*`.
- **Web `next` helpers** (`apps/web/src/services/navigation.ts`): `safeNextPath` returns the default `/w` for
  absent, over-2048, non-`/`, `//`, backslash, cross-origin and auth-page values, and otherwise the
  re-serialised `pathname + search + hash` (path normalised by `URL`, e.g. `/invite/../invite/<t>` becomes
  `/invite/<t>`). It cannot tell "rejected" from an explicit `/w`; see ASSUMPTION-2.
- **Current gaps the AC close**: `VerifyEmailPage` ignores `next` (always `DEFAULT_DESTINATION`, signed-out to
  plain `/signin`) and its error view links to plain `/signin`; `SignUpPage`, `ResendForm` and
  `ResendLinkButton` hard-code the web-local `VERIFY_CALLBACK` (`apps/web/src/services/auth.ts`); `SignInPage`'s
  "Create an account" link is plain `/signup`; neither form reads an email from navigation state;
  `CheckEmailPage` reads only `state.email`.
- **Workspace plumbing**: `QUERY_KEYS.members` and `useMembersQuery` exist (used by settings); `invitations` and
  `invitation` keys do not. `isAccessChange`, `mapWorkspaceAccessError` and `useWorkspaceAccess().report/epoch`
  implement #23 AC-13; `report()` invalidates `['workspaces']` and `['workspace', id]` only, so AC-10's members
  refetch is the members page's job. `can()` returns `true` for `members.view` in a personal workspace, so AC-1's
  kind check is needed in addition to `can`.
- **Leave/delete precedent**: `WorkspaceDeleteSection` navigates away before removing the workspace's cache
  entries, "or the layout would request it again"; AC-9 must follow the same order to avoid a refetch that
  answers `403/404` and raises the notice.
- **`ConfirmDialog`** captures the opener (or `returnFocusRef`) when it opens and focuses it when `open` turns
  false. For the AC-6/8 success focus (heading), the caller must move focus after the dialog's close effect (a
  parent effect runs after the child's) or the heading must be the `returnFocusRef`; the opener of a revoked or
  removed row no longer exists.
- **`UserMenu` sign-out** calls `queryClient.clear()`, sets `['me']` to `null` and navigates to `/`. AC-17 reuses
  the request and cache handling but stays on the page.
- **Public decline**: `POST /api/invitations/decline` needs no session; `POST /api/invitations/accept` requires one
  (`401` otherwise). The preview `GET` is public and rate-limited per IP (`429`).

## Existing Tests Affected

### Unit tests that break and must be adapted in this story

| File | Line(s) | Why it breaks | Adaptation |
| --- | --- | --- | --- |
| `apps/web/src/components/WorkspaceLayout.test.tsx` | 250 | Expects 2 nav links on `/w/<acme>/unknown`; an organization now has 3 (Home, Members, Settings) | Expect 3 and the order Home, Members, Settings |
| `apps/web/src/i18n/pseudo.test.tsx` | 286-293 | Uses `/w/<acme>/members` as the "page-not-found below a workspace" path; it now renders `MembersPage`, which requests `GET .../invitations` (unmocked: `installFetch` rejects "Unexpected request") | Use another unknown child path (e.g. `/w/<acme>/unknown`) |

### Unit tests that keep passing but should be updated

- `WorkspaceLayout.test.tsx` line 187: the case label "a member page that does not exist yet" is now wrong (the
  page exists; the `404` on the workspace still wins). Rename it; the expectation stays.
- `WorkspaceLayout.test.tsx` lines 53 and 90: extend with the Members link (`href`, order, `aria-current` on
  `/members`) and its absence for a personal workspace (AC-1).
- `apps/web/src/routes.tsx` line 53: drop the "#24 adds `members` here" comment.

### Unit tests verified unaffected (no `next`, no state: behaviour unchanged)

`SignInPage.test.tsx` (link `href="/signup"` at 74, `callbackURL: '/verify-email'` at 353 and 445, `next`
cases at 117, 135, 574-597), `SignUpPage.test.tsx` (`callbackURL: '/verify-email'` at 209),
`CheckEmailPage.test.tsx` (70, 83), `VerifyEmailPage.test.tsx` (signed-in to `/w`, signed-out to `/signin`
pathname, error-view link `/signin` at 52), `WorkspaceSettingsPage.test.tsx`, `WorkspaceSwitcher.test.tsx`,
`AccountPage.test.tsx`, `RequireAuth.test.tsx`. They stay green only if the "no accepted `next`" path keeps
producing exactly today's URLs and bodies (ASSUMPTION-2).

### E2E specs (`e2e/`)

No change is needed, and no existing spec makes a new request:

- No spec visits `/w/*` or `/invite/*`; `account.spec.ts` stays on `/account` with `/api/me`,
  `/api/me/deletion-check` and `/api/workspaces` mocked, and the new code adds no request on that page or in
  the header.
- The signed-out shell pages (`support/pages.ts`: `/signin`, `/signup`, `/signup/check-email`,
  `/verify-email?error=…`) are opened without `next` or navigation state, so their tab stops
  (`SIGN_IN` ends with "Create an account", `VERIFY_*` with "Go to sign in") and requests (`/api/me` only) are
  unchanged. Used by `accessibility.spec.ts`, `layout.spec.ts` and `csp.spec.ts`.
- Risk to watch in `@code-review`: if the implementation makes the header, the sign-in or the verify page fetch
  anything new (for example a preview prefetch), these specs would send it unmocked to the real E2E server; a
  `401` on a workspace call would end the mocked session. Any future spec that signs in and opens
  `/w/<id>/members` must mock `GET .../members` and `GET .../invitations`.

## BDD Scenarios

```gherkin
Feature: Workspace members page

  Background:
    Given a signed-in host
    And the organization workspace "Acme" answers GET /api/workspaces/<acme>

  Scenario: Sub-navigation shows Members for an organization (AC-1)
    When the host opens /w/<acme>/members
    Then the Workspace navigation lists Home, Members, Settings in that order
    And the Members link has aria-current="page"
    And the page has an h1 "Members" and a document title holding "Members" and "Acme"

  Scenario: Personal workspace has no members page (AC-1)
    Given the personal workspace "<personal>"
    When the host opens /w/<personal>/members
    Then the location is replaced with /w/<personal>
    And no members or invitations request was sent
    And the Workspace navigation has no Members link

  Scenario: Signed-out visitor is sent to sign-in (AC-1)
    Given the session answers 401
    When the visitor opens /w/<acme>/members
    Then the location is /signin?next=%2Fw%2F<acme>%2Fmembers

  Scenario: Unknown workspace shows the not-found page (AC-1)
    Given GET /api/workspaces/<other> answers 404 workspace_not_found
    When the host opens /w/<other>/members
    Then the h1 is "Workspace not found"

  Scenario: Every member sees the list in API order (AC-2)
    Given the host is a viewer
    When the members page loads
    Then GET /api/workspaces/<acme>/members was called once
    And the rows show display name, email and translated role, owner first
    And the host's own row carries "(you)"

  Scenario: Long and HTML-looking values render as wrapped text (AC-2)
    Given a member with a 50-character display name and a 254-character email
    And a member named "<script>alert(1)</script>"
    When the members page loads
    Then both long values are fully in the DOM with the wrap class
    And the script name is shown as text and no script element exists

  Scenario: Member list failure offers Try again (AC-2)
    Given GET .../members answers 500 once
    When the members page loads
    Then a translated error with "Try again" is shown
    When the host presses "Try again"
    Then the list is shown

  Scenario Outline: Controls follow can() (AC-3)
    Given the host's role is <role>
    When the members page loads
    Then the invite form is <invite>
    And Role and Remove controls appear on other non-owner rows: <manage>
    And no Role or Remove control appears on the owner's row or the host's own row
    And "Leave workspace" is <leave>
    Examples:
      | role   | invite  | manage | leave                         |
      | owner  | shown   | yes    | absent, owner text with link  |
      | admin  | shown   | yes    | shown                         |
      | editor | absent  | no     | shown                         |
      | viewer | absent  | no     | shown                         |

  Scenario: Editor or viewer sends no invitations request (AC-3)
    Given the host is an editor
    When the members page loads
    Then no GET .../invitations request was sent
    And no invite, role, remove, resend or revoke control exists in the DOM

  Scenario: Invalid email is refused client-side (AC-4)
    Given the host is an admin
    When the host submits the invite form with "not-an-email"
    Then no POST .../invitations is sent
    And the email field shows an announced message linked by aria-describedby
    And focus is on the email field

  Scenario: Valid invitation is sent once (AC-4)
    Given the host is an owner
    When the host types " Bob@Example.COM " selects Editor and double-submits
    Then exactly one POST .../invitations with {"email":"bob@example.com","role":"editor"} is sent
    And on 201 the pending list shows bob@example.com
    And the email field is empty and the role is still Editor
    And the status "Invitation sent to bob@example.com." is announced

  Scenario Outline: Invite failures keep the typed email (AC-4)
    Given POST .../invitations answers <status> <code>
    When the owner submits a valid email
    Then <message> is shown <where>
    And the typed email is kept and the pending list is unchanged
    Examples:
      | status | code                 | message                                       | where              |
      | 409    | already_member       | "<email> is already a member of this workspace." | on the email field |
      | 409    | too_many_invitations | the 100 pending invitations text              | as a form message  |
      | 429    | rate_limited         | the invitation rate text                      | as a form message  |
      | 400    | validation_failed    | the field message for the detail path         | on that field      |
      | 500    | internal_error       | the generic message                           | as a form message  |

  Scenario: Pending invitations list (AC-5)
    Given the owner and two invitations, one with invitedBy null
    When the members page loads
    Then the "Pending invitations" section lists both newest first
    And each shows email, translated role, inviter text and a date-only expiry from the i18next formatter
    And the null inviter shows "Invited by a former member"

  Scenario: No pending invitations (AC-5)
    Given GET .../invitations answers an empty list
    Then "No pending invitations." is shown

  Scenario: Invitation list failure leaves the member list (AC-5)
    Given GET .../invitations answers 500
    Then the invitation section shows an error with "Try again"
    And the member list is still shown

  Scenario: Resend an invitation (AC-6)
    When the owner presses "Resend" for bob@example.com
    Then one POST .../invitations/<id>/resend with no body is sent
    And on 200 "Invitation sent again to bob@example.com." is announced

  Scenario: Revoke an invitation (AC-6)
    When the owner presses "Revoke" for bob@example.com
    Then a dialog names bob@example.com
    When the owner presses Escape
    Then no request is sent and focus is back on "Revoke"
    When the owner presses "Revoke" and confirms
    Then one DELETE .../invitations/<id> is sent
    And on 204 the dialog closes, the invitation is gone, focus is on the "Pending invitations" heading
    And "Invitation to bob@example.com revoked." is announced

  Scenario: Revoke an invitation that is no longer pending (AC-6)
    Given DELETE .../invitations/<id> answers 404 invitation_not_found
    When the owner confirms the revoke
    Then "This invitation is no longer pending." is shown and the list is refetched
    And no access notice is shown

  Scenario: Change a member's role (AC-7)
    Given the admin sees Bob as Viewer
    When the admin picks Editor without pressing "Change role"
    Then no request is sent
    When the admin presses "Change role"
    Then one PATCH .../members/<bob> with {"role":"editor"} is sent
    And on 200 Bob's row shows Editor and "Bob is now Editor." is announced

  Scenario: Change role with the current role sends nothing (AC-7)
    When the admin presses "Change role" for Bob without changing the value
    Then no request is sent

  Scenario Outline: Role change failures (AC-7)
    Given PATCH .../members/<bob> answers <status> <code>
    When the admin changes Bob's role
    Then <outcome>
    Examples:
      | status | code                | outcome                                                           |
      | 404    | member_not_found    | "This person is no longer a member." and the list is refetched    |
      | 403    | cannot_modify_owner | "This member's role cannot be changed." and the list is refetched |
      | 409    | cannot_modify_self  | "This member's role cannot be changed." and the list is refetched |
      | 500    | internal_error      | the generic message and the select shows the stored role          |

  Scenario: Remove a member (AC-8)
    When the owner presses "Remove Bob" and confirms
    Then one DELETE .../members/<bob> is sent
    And on 204 the row is gone, members, workspace and workspaces queries are invalidated
    And focus is on the "Members" heading and "Bob was removed." is announced

  Scenario: Remove failure stays in the dialog (AC-8)
    Given DELETE .../members/<bob> answers 500
    When the owner confirms the removal
    Then the generic message is shown in the open dialog

  Scenario: Leave a workspace (AC-9)
    Given the host is an editor and lastWorkspaceId is <acme>
    When the host presses "Leave workspace" and confirms
    Then one POST .../leave is sent
    And on 204 the location is replaced with /w
    And workspace, members and invitations queries of <acme> are removed and workspaces is invalidated
    And lastWorkspaceId is removed
    And no access notice is shown for <acme>

  Scenario: Owner cannot leave (AC-9)
    Given the host is the owner
    Then there is no "Leave workspace" button
    And the owner text links to /w/<acme>/settings

  Scenario: Made owner meanwhile (AC-9)
    Given POST .../leave answers 409 owner_cannot_leave
    When the admin confirms leaving
    Then the dialog closes, the owner text is shown and ['workspace', <acme>] is refetched

  Scenario: Demoted admin sees the viewer view (AC-10)
    Given the admin's PATCH .../members/<bob> answers 403 forbidden
    And the workspace now answers role viewer
    When the admin changes Bob's role
    Then the access notice is shown and any open dialog closes
    And the members list is refetched
    And no invite form or role control remains and no new invitations request is sent

  Scenario Outline: Ordinary failures do not raise the notice (AC-10)
    Given a members-page call answers <status> <code>
    Then the access notice is not shown
    Examples:
      | status | code                 |
      | 403    | cannot_modify_owner  |
      | 404    | member_not_found     |
      | 404    | invitation_not_found |
      | 409    | already_member       |
      | 429    | rate_limited         |

Feature: Accept-invitation page

  Scenario: Preview loads for a well-formed token (AC-11)
    Given a signed-out visitor and a 43-character token
    When the visitor opens /invite/<token>
    Then GET /api/invitations/<token> is called once
    And the h1 is "Join Acme"
    And "Ada invited you to join as Editor." the invited email and the expiry date are shown
    And the document title is "Workspace invitation" and does not contain the token

  Scenario: Inviter unknown (AC-11)
    Given the preview has inviterName null
    Then "You are invited to join as Editor." is shown

  Scenario Outline: Malformed token sends nothing (AC-11, AC-16)
    When the visitor opens /invite/<token>
    Then the invalid-link page is shown and no invitation request is sent
    Examples:
      | token                       |
      | a 42-character token        |
      | a 44-character token        |
      | a 43-character token with + |
      | a 43-character token with = |

  Scenario Outline: Preview failures (AC-11)
    Given GET /api/invitations/<token> answers <answer>
    Then <outcome> with "Try again"
    Examples:
      | answer          | outcome                                         |
      | network failure | the translated load error                       |
      | 500             | the translated load error                       |
      | 429             | "Too many requests. Wait a minute and try again." |

  Scenario: Signed-out actions (AC-12)
    Given a signed-out visitor and a 200 preview
    Then "Sign in" links to /signin?next=%2Finvite%2F<token>
    And "Create account" links to /signup?next=%2Finvite%2F<token>
    And both carry the invited email in navigation state, not in the URL
    And a "Decline" button is shown

  Scenario: Session still loading shows no action (AC-12)
    Given /api/me has not answered
    Then no Sign in, Create account, Join or Decline control is shown

  Scenario: Sign-in prefilled and returns to the invitation (AC-13)
    Given the visitor followed "Sign in" from the invitation
    Then the email field holds the invited email and is editable
    And "Create an account" links to /signup?next=%2Finvite%2F<token> with the email state
    When the visitor signs in successfully
    Then the location is replaced with /invite/<token>

  Scenario: Sign-up sends the invite callback (AC-13)
    Given /signup?next=%2Finvite%2F<token> with the invited email in state
    When the visitor submits valid details
    Then the sign-up body has callbackURL "/verify-email?next=%2Finvite%2F<token>" from inviteVerifyCallback
    And the check-email page receives the next in navigation state
    When the visitor presses "Send a new link" there
    Then the resend body has the same callbackURL

  Scenario: Sign-in "Send another link" keeps the invitation (AC-13)
    Given /signin?next=%2Finvite%2F<token>
    And sign-in answers 403 email_not_verified
    When the visitor presses "Send another link"
    Then the resend body has callbackURL "/verify-email?next=%2Finvite%2F<token>"

  Scenario: Signed-in visitor skips sign-in (AC-13)
    Given a signed-in visitor
    When they open /signin?next=%2Finvite%2F<token>
    Then the location is replaced with /invite/<token>

  Scenario: Verification returns to the invitation (AC-14)
    Given the session answers signed in
    When the visitor opens /verify-email?next=%2Finvite%2F<token>
    Then the location is replaced with /invite/<token>

  Scenario: Verification follows another safe next (AC-14)
    When a signed-in visitor opens /verify-email?next=%2Faccount
    Then the location is replaced with /account

  Scenario: Verification signed out keeps the next (AC-14)
    Given the session answers 401
    When the visitor opens /verify-email?next=%2Finvite%2F<token>
    Then the location is /signin?next=%2Finvite%2F<token>

  Scenario: Verification error keeps the invite (AC-14)
    When the visitor opens /verify-email?error=TOKEN_EXPIRED&next=%2Finvite%2F<token>
    Then the "Go to sign in" link is /signin?next=%2Finvite%2F<token>
    And the resend form sends callbackURL "/verify-email?next=%2Finvite%2F<token>"

  Scenario: Join (AC-15)
    Given a signed-in user whose email equals the preview email ignoring case
    When the user double-presses "Join workspace"
    Then exactly one POST /api/invitations/accept with {"token":"<token>"} is sent
    And on 200 workspaces is invalidated, the preview query is removed
    And the location is replaced with /w/<workspaceId>

  Scenario: Decline (AC-15)
    Given a signed-out visitor and a 200 preview
    When the visitor presses "Decline" and confirms
    Then one POST /api/invitations/decline with {"token":"<token>"} is sent
    And on 204 "You declined the invitation to Acme." is announced with a link to /

  Scenario Outline: Join failures (AC-15)
    Given POST /api/invitations/accept answers <status> <code>
    When the user presses "Join workspace"
    Then <outcome> and nothing navigates
    Examples:
      | status | code                      | outcome                                                     |
      | 404    | invitation_not_found      | the invalid-link page                                       |
      | 403    | invitation_email_mismatch | the session is refetched and the other-email view is shown  |
      | 403    | email_not_verified        | the verify text with "Send another link" carrying the next  |
      | 429    | rate_limited              | the AC-11 rate message                                      |
      | 401    | unauthenticated           | the session is refetched and the signed-out view is shown   |
      | 500    | internal_error            | the generic message                                         |

  Scenario: Invalid link (AC-16)
    Given GET /api/invitations/<token> answers 404 invitation_not_found
    Then the h1 is "This invitation link is not valid"
    And the explanation is shown with a link to / when signed out or /w when signed in
    And no workspace, inviter or email is shown

  Scenario: Signed in with another email (AC-17)
    Given a signed-in user ada@example.com and a preview for bob@example.com
    Then "This invitation was sent to bob@example.com. You are signed in as ada@example.com." is shown
    And there is no Join or Decline
    When the user presses "Sign out"
    Then the sign-out request is sent, the cache is cleared, the location stays /invite/<token>
    And the signed-out view is shown after the preview is refetched

  Scenario: Sign-out fails (AC-17)
    Given the sign-out request fails
    Then the existing translated sign-out error is shown

Feature: Safe next

  Scenario Outline: Unsafe next falls back (AC-18)
    Given next is <value>
    When sign-in, sign-up verification or the verify page completes
    Then the app goes to /w
    And sign-up sends callbackURL "/verify-email"
    And the "Create an account" link on /signin and the check-email state carry no next
    Examples:
      | value                  |
      | https://evil.example/x |
      | //evil.example         |
      | /\evil.example         |
      | javascript:alert(1)    |
      | /signin                |
      | a 2049-character path  |

  Scenario Outline: Safe but non-invite next sends the plain callback (AC-18)
    Given next is <value>
    When sign-up is submitted
    Then the body has callbackURL "/verify-email"
    Examples:
      | value                         |
      | /invite/<token>?x=1           |
      | /invite/<42-character token>  |
      | /account                      |
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | No server or shared-contract change; `inviteVerifyCallback` and the callback pattern are already covered by `packages/shared/src/auth/requests.test.ts` (#21). |
| **Unit Tests (Frontend)** | Required | Vitest + Testing Library with `installFetch` for every AC-1 to AC-18 scenario above, plus the adaptations in **Existing Tests Affected**. |
| **API Integration Tests** | Not Applicable | Frontend only; the consumed routes are covered by the #19 to #22 server specs. |
| **E2E / Playwright Tests** | Not Applicable | No new spec and no change to existing specs (see **E2E specs**). Journeys, axe-core in the browser and the 320 px check of AC-20 belong to #25 (ASSUMPTION-8). Phase 4 has nothing to adapt unless `@code-review`'s impacted run shows otherwise. |
| **Accessibility (WCAG 2.1 AA)** | Required | jsdom axe runs (pattern of `WorkspaceLayout.test.tsx`) on the members page (owner with dialog open, viewer) and the accept page states; labels, accessible names, `role="status"`, `aria-describedby`, focus after dialogs (AC-19). |
| **Translations / i18n** | Required | Pseudo-locale test (`i18n/pseudo.test.tsx`) for members page (owner, viewer) and every accept-page state; no server `message` shown; dates via the i18next formatter (AC-5, AC-11, AC-19). |
| **Role-Based / Authorization** | Required | AC-3 matrix for all four roles through `can()`; no invitations request for editor/viewer; personal workspace redirect; AC-10 demotion; AC-15/17 email match. UI hiding only, the server enforces. |
| **Security (OWASP)** | Required | Open redirect (AC-18 values on sign-in, sign-up body, check-email resend, verify page); callback built only by `inviteVerifyCallback` after token validation; names/emails rendered as text (AC-2); token never in the document title; invited email never in the URL (ASSUMPTION-1). |

### Details for Required categories

**Unit Tests (Frontend)**

- What: members page (`MembersPage.test.tsx`), accept page (`AcceptInvitationPage.test.tsx`), `next` and prefill
  cases in `SignInPage.test.tsx`, `SignUpPage.test.tsx`, `CheckEmailPage.test.tsx`, `VerifyEmailPage.test.tsx`,
  the `next` helper (`navigation.test.ts`), and the nav changes in `WorkspaceLayout.test.tsx`.
- Why: AC-1 to AC-18 are all client behaviour against mocked `fetch`.
- Watch out for: assert request counts with `requestsTo` (double submit, no invitations request); assert
  sign-up and resend bodies with `bodiesSentTo` (AC-18 demands the body); `installFetch` rejects any unmocked
  request, so owner/admin tests must mock `GET .../invitations`; `historyAction === 'REPLACE'` for every
  `replace` navigation; dates asserted through the same i18next formatter, not a hard-coded string.

**Accessibility**

- What: axe without violations (color-contrast disabled in jsdom, as today); focus to the "Members" or
  "Pending invitations" heading after success, back to the opener on cancel or failure; field errors announced.
- Why: AC-4, AC-6, AC-8, AC-19.
- Watch out for: `ConfirmDialog` focuses its opener when it closes; see **Codebase Findings**.

**Translations / i18n**

- What: every new key in `apps/web/src/i18n/en.ts`, pseudo test covers new pages and states.
- Why: AC-19. Watch out for: interpolated user data (names, emails, workspace name) is the only unwrapped text
  allowed; extend `USER_DATA` in the pseudo test as needed.

**Role-Based / Authorization**

- What: `it.each` over owner, admin, editor, viewer for AC-3; personal workspace for AC-1.
- Why: AC-1, AC-3, AC-9, AC-10. Watch out for: decide controls with `can()` only, never role strings; the
  caller's own row and the owner's row never get controls even for the owner.

**Security (OWASP)**

- What: the AC-18 table on every entry point; `<script>` display name rendered as text.
- Why: AC-2, AC-13, AC-18. Watch out for: never pass the raw `next` query value to `navigate`, `Link` or
  `inviteVerifyCallback`; `inviteVerifyCallback` throws on bad input, so validate first.

## Assumptions

- **ASSUMPTION-1** (named in AC-12): the invited email travels to `/signin` and `/signup` in router navigation
  state (`{ email }`), never in the URL; sign-in's "Create an account" link forwards the same state.
- **ASSUMPTION-2**: a small helper next to `safeNextPath` returns the accepted `next` or `null` (absent or
  rejected), so links and `signInPathFor` carry `next` only when one was accepted. With no accepted `next`, every
  page keeps today's exact URLs and bodies (`/signup`, `/signin`, `callbackURL: '/verify-email'`), which keeps
  the existing unit tests green. `safeNextPath` itself is unchanged.
- **ASSUMPTION-3**: the invite form is detected on `safeNextPath`'s result: path exactly `/invite/<segment>` with
  no search or hash and `invitationTokenSchema.safeParse(segment).success`; only then `inviteVerifyCallback`
  is called. Everything else uses `VERIFY_EMAIL_CALLBACK`. The web-local `VERIFY_CALLBACK` may be replaced by the
  shared constant (same value).
- **ASSUMPTION-4**: the members page title follows the settings page pattern (translated "Members" plus the
  workspace label, then the app suffix).
- **ASSUMPTION-5**: new queries (`['invitations', id]`, `['invitation', token]`) use `retry: false` like the
  existing workspace queries; a `401` on a workspace call ends the session as `useMembersQuery` does, while a
  `401` on the public accept call refetches the session (AC-15).
- **ASSUMPTION-6**: the AC-15 "Send another link" for `403 email_not_verified` resends to the signed-in user's
  email with `inviteVerifyCallback(token)`.
- **ASSUMPTION-7**: after the AC-17 sign-out the page explicitly refetches the preview (and the session reads
  `null`), since `queryClient.clear()` alone does not guarantee a refetch for a mounted observer.
- **ASSUMPTION-8** (named in AC-20): the 320 px, no-clipping and in-browser axe checks are verified by #25's
  Playwright journeys; this story supplies the wrap class and stacking CSS and unit-tests the class.
- **ASSUMPTION-9**: AC-9's leave follows `WorkspaceDeleteSection`: navigate to `/w` with `replace` first, then
  remove the cache entries, so the layout never refetches the left workspace (and no notice appears).
- **ASSUMPTION-10**: the header's signed-out "Sign in" link and any link on `/signup` stay without `next`; the
  AC require `next` only on the invite page links, sign-in's "Create an account", the verify page and the
  check-email resend.

## Open Questions

### Blocking

None. No approved criterion conflicts with the code at `0a59b70`: the shared builder, callback pattern, error
codes, `can()` actions, `assignableRoles` and response shapes the AC name all exist as described.

### Non-blocking

- **NB-1 (AC-14 wording)**: AC-14 says the verify page follows a safe `next` "as the accounts pages do today",
  but `VerifyEmailPage` currently ignores `next` (it always goes to `/w`, signed-out to plain `/signin`). Read as
  a requirement of this story (sign-in already follows `next`), not as existing behaviour. No AC change needed.
- **NB-2 (ASSUMPTION-10)**: should the header "Sign in" link on `/invite/:token` also carry the invitation
  `next`? Assumed no (not in the AC); the page's own "Sign in" link does.

## Discovered Requirements

- **DR-1 (known limitation in AC-13)**: the verification mail sent on sign-in (`sendOnSignIn`) cannot keep the
  invitation because `signInRequest` takes no `callbackURL`. A later story could pass the invite callback on
  sign-in. Out of scope here.
- **DR-2**: #25 must mock or seed `GET .../members` and `GET .../invitations` for any signed-in journey that
  opens the members page, and cover AC-20 at 320 px with axe.
