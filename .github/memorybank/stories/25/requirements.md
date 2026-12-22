# Requirements: 25 — End-to-end workspace journeys and docs

- **Story**: [#25](https://github.com/sthirion/synapse/issues/25), Scope `[test]` (E2E journeys, helpers, docs; no application code)
- **Mode**: Approved AC (`/story start --auto`). The AC below are copied verbatim from `context.md`
  (tracker marker `adlc:refined ac-sha256=2bc4632b…3d29`). Tracker verdict: **Not needed**.
- **Predecessors (all merged)**: #19, #20, #21, #22, #23, #24; accounts #18 (helpers and environment).

## Requirements

- **REQ-WS-E2E-001**: The E2E suite shall cover the main workspace journeys against the real server (AC-1 to AC-7, AC-10). Actor: the team / CI. Priority: Must.
- **REQ-WS-E2E-002**: The E2E suite shall check every workspace page state of the matrix S-1 to S-10 for overflow at 320 px and 1280 px and for serious or critical axe violations in light and dark themes (AC-8, AC-9). Priority: Must.
- **REQ-WS-DOC-001**: `decisions.md`, the Authorization Model of `project-config.md` and the feature's `design.md` shall record the workspace decisions and the authorization rule for later features (AC-11, AC-12). Priority: Must.

## Acceptance Criteria (approved, verbatim)

Notation. A **journey** runs against the real server with no mocked route. A **page-state test** mocks
`/api/me` and the workspace and invitation API answers with `page.route`, as `account.spec.ts` does; every
mocked body is built with, and parses with, the shared response schema of #19 AC-4. Every test is tagged
`@TEST` and none `@PROD`. Locators use roles and accessible names, as the existing specs do.

### Environment and helpers

**AC-1: Reused environment and workspace helpers**

- Given the suite, when it runs, then the E2E server has #18 AC-1's environment and every test uses #18
  AC-2's helpers for emails, outbox links, signed-in hosts and client IPs. The outbox helper accepts the
  kind `workspace-invitation` and returns the invitation link.
- Given a journey that needs a fixture it does not test (a host who owns an organization workspace, a member
  with a given role), when it sets it up, then it uses new helpers in `e2e/support/workspaces.ts` that call
  the API through the signed-in context's request (with `Origin` set to `baseURL`): `createWorkspace(name)`
  (`POST /api/workspaces`) and `addMember(owner, role)`. `addMember` creates the new member with #18's host
  helper in a new browser context of its own, with its own random `X-Forwarded-For` (sign-up allows 3 per
  minute per IP), invites that address by API as the owner, reads the `workspace-invitation` link from the
  outbox and accepts it in the member's context (`POST /api/invitations/accept`). It returns the member's
  email, display name and that signed-in context, so a journey (AC-5, AC-6) can drive the member through the
  UI. Cost: 2 mails (verify, invitation). The step under test always goes through the UI.
- Every workspace name holds a random marker per test (for example `Team <random>`), so a test never finds
  another test's workspace by name.
- Negative: a helper that gets an unexpected status fails the test with the route, the status and the error
  `code`, not with a later locator timeout.

### Journeys

**AC-2: Sign-up lands in the personal workspace**

- Given a signed-out visitor, when they sign up at `/signup` with a unique email and open the verification
  link from the outbox in the same browser context, then they land on `/w/<personal id>` through `/w`
  (the URL passes `/w`, or `/verify-email` navigates to `/w`, and ends on the workspace), the `<h1>` is the
  translated "Personal", the role is "Owner", and the switcher lists only "Personal" plus "Create workspace".
- The sub-navigation of the personal workspace has a Home entry and no Members or Settings entry
  (#23 AC-3, #24 AC-1).
- Negative: a signed-out visitor who opens `/w` lands on `/signin?next=%2Fw`.

**AC-3: Invite a new address, sign up from the link, verify, return and join**

- Given an owner who creates an organization workspace on `/workspaces/new` and lands on `/w/<id>`, when they
  open Members and invite a new unique address as Editor, then "Invitation sent to <email>." is announced and
  the pending list shows the address.
- Given the `workspace-invitation` link from the invitee's outbox, when the invitee opens it in a new,
  signed-out browser context, then `/invite/<token>` shows "Join <workspace name>", the owner's name and the
  role Editor; "Create account" opens `/signup?next=%2Finvite%2F<token>` with the email field holding the
  invited address, and the URL holds no email.
- When the invitee signs up and opens the `verify-email` link from the outbox in that same context, then they
  land on `/invite/<token>` signed in (#21 AC-20, #24 AC-14), press "Join workspace", and land on `/w/<id>`
  with the role Editor; the switcher lists the workspace.
- Then the owner's members page, after a reload, lists the invitee as Editor and the pending list no longer
  shows the address.
- Negative: when the invitee opens the same invitation link again after joining, then the invalid-link page
  is shown (the token is single use).

**AC-4: Decline, wrong account and invalid link**

- Given a pending invitation for address A and a signed-in host B (another address), when B opens the link,
  then the page says the invitation was sent to A and B is signed in as B, and offers "Sign out" and no Join;
  after "Sign out" the page stays on `/invite/<token>` and shows "Sign in", "Create account" and "Decline".
- When the visitor then declines and confirms, then "You declined the invitation to <workspace name>." is
  shown; reopening the same link shows "This invitation link is not valid", and the owner's pending list no
  longer shows A after a reload.
- Given `/invite/<43-character random token>` that was never issued, when it opens, then the invalid-link page
  is shown with a link home and no workspace, inviter or email.

**AC-5: Viewer sees no management controls, and a role change applies on the next load**

- Given an organization workspace with an owner, an admin and a viewer (set up through AC-1's helpers), when
  the viewer opens the members page, then it lists the three members with their roles, and has no invite
  form, no pending-invitations section, no role select, no Remove button, and a "Leave workspace" button;
  the settings page shows the name as text with no rename, transfer or delete control.
- When the admin, in their own browser context, changes the viewer's role to Editor on the members page, then
  "<displayName> is now Editor." is announced.
- When the former viewer reloads their page, then the home page and the switcher show the role Editor, and the
  members page still has no management controls (editors cannot manage members, #24 AC-3).
- Negative: the viewer's members page sends no `GET .../invitations` request (checked with
  `page.on('request')`), and the admin's view has no role select or Remove button on the owner's row or on
  the admin's own row.

**AC-6: Account deletion blocked, then allowed after transfer**

- Given an owner O of an organization workspace W with one other member M (an admin), when O opens
  `/account` and the delete dialog, then the dialog lists W under the blocking heading with "2 members" and a
  link to W's settings, and the confirm button is disabled.
- When O follows that link, transfers ownership of W to M on the settings page and confirms, then
  "<M's name> is now the owner." is announced and the settings are read-only.
- When O opens the delete dialog again, then no workspace blocks, the confirm button is enabled, and after O
  confirms with the correct password O is signed out, an `account-deleted` mail reaches O's outbox, and M,
  signed in, still opens W with the role Owner, and the members list no longer shows O.
- Negative: while W blocks, pressing Enter in the password field after typing the correct password does not
  delete the account: O stays signed in on `/account`, and after the later successful deletion O's outbox
  holds exactly one `account-deleted` message.

### Keyboard

**AC-7: Keyboard-only journeys with focus checks**

These run with `page.keyboard` only (no click, no `fill` that moves focus by itself) in desktop Chromium.

- Switcher (#23 AC-7): given a host with "Personal" and one organization workspace, on that workspace's home,
  when focus reaches the switcher button and Enter is pressed, then the panel opens; Tab moves through
  "Personal", the workspace and "Create workspace" in that order, each with a visible focus indicator;
  Escape closes the panel and focus is on the switcher button; reopening and pressing Enter on "Personal"
  opens `/w/<personal id>` with the panel closed.
- Members (#24 AC-19): given an owner on the members page, when they invite an address with the keyboard,
  then the status is announced; when they change a member's role with the role select and "Change role",
  then the new role is shown; when they press "Remove" on a member, then focus is inside the dialog, and
  after Escape focus returns to that "Remove" button; after confirming, the row is gone and focus is on the
  "Members" heading.
- Join (#24 AC-15): given an existing, signed-in host who holds an invitation for their address, when they
  open `/invite/<token>` and reach "Join workspace" with Tab and press Enter, then they land on `/w/<id>`.
- Negative: no Tab stop in these flows lands on a hidden or `inert` element, and focus never falls back to
  `<body>` after a dialog closes.

### Page states, layout and accessibility

The page-state matrix, used by AC-8 and AC-9. Long values: workspace name of 80 code points with no space
(for example `W` x 80), display name of 50 characters with no space, email of 254 characters
(242 letters + `@example.com`).

| ID | Page and state | Long values in it |
| --- | --- | --- |
| S-1 | Header on `/w/<id>`, switcher closed and switcher open (two states) | Workspace name in the button and the panel |
| S-2 | Workspace home `/w/<id>` | Workspace name |
| S-3 | `/workspaces/new`, empty and with a field error shown (two states) | none |
| S-4 | Settings as owner: page (with the rename form, see below), transfer dialog open, delete dialog open (three states) | Workspace name; member names and emails in the transfer select |
| S-5 | Settings read-only (viewer) | Workspace name, owner name |
| S-6 | Workspace not-found page (`404 workspace_not_found`) | none |
| S-7 | Members as owner: page with invite form, pending list and the cannot-leave text; Remove dialog open; Revoke dialog open (three states) | Display names, emails, workspace name |
| S-8 | Members as admin with the Leave dialog open; members as viewer (two states) | Display names, emails |
| S-9 | `/invite/<token>`: signed out, matching email, other email, declined, invalid (five states) | Workspace name, inviter name, emails |
| S-10 | `/account` delete dialog with two blocking and one deleted-with-account workspace (#22 AC-8, AC-9) | Workspace names |

The #23 handoff asks for a "rename dialog open", but #23 AC-9 puts the rename form on the settings page with
no dialog; S-4's "page" state, with the rename form prefilled with the 80-code-point name, covers it.

**AC-8: No horizontal overflow at 320 px**

- Given a 320 x 568 viewport, when each state of S-1 to S-10 is shown with its long values, then
  `hasHorizontalOverflow` is false, every long value is visible in full in the DOM text, and every open
  dialog's box lies inside the viewport.
- Negative: given the same states at 1280 px, then there is no overflow either.

**AC-9: axe-core in light and dark at phone and desktop widths**

- Given each state of S-1 to S-10, when `blockingAxeRules` runs in the explicit Light and explicit Dark theme
  states (`THEME_STATES`), each at 320 x 568 and at 1280 x 800, then it reports no serious or critical
  violation.
- The journeys add no axe run of their own; the matrix covers the pages they pass through.
- Negative: the existing broken fixture of the accessibility spec still reports its violations (the check is
  not silenced).

### Stability

**AC-10: Stable under repetition**

- Given the full suite, when `node .github/scripts/test/test.mjs e2e --scope all --repeat 3` runs with the
  configured workers, then every test passes in all three repeats.
- No spec hard-codes an email address, a client IP or a token that reaches the server; no
  `page.waitForTimeout` or fixed sleep; no test depends on another or on order; every wait is a Playwright
  auto-wait or `expect.poll`.
- Mail budget: #18 AC-2's 30-message budget covers the accounts specs only (its table totals 19 for them);
  the workspace specs have their own budget of at most 25 messages per repeat (ASSUMPTION-10). Every host
  costs 1 mail (#18 AC-2) and `addMember` costs 2. Planned, 24 in total; page-state tests send none:

  | Source | Mails per repeat |
  | --- | --- |
  | AC-2 sign-up (verify) | 1 |
  | AC-3 owner 1, invitation 1, invitee verify 1 | 3 |
  | AC-4 owner 1, invitation 1, host B 1 | 3 |
  | AC-5 owner 1, `addMember` admin 2, `addMember` viewer 2 | 5 |
  | AC-6 owner 1, `addMember` admin 2, `account-deleted` 1 | 4 |
  | AC-7 switcher host 1; members owner 1, keyboard invite 1, `addMember` 2; join owner 1, invitee host 1, invitation 1 | 8 |
  | **Total** | **24** |

- Negative: a change that would push the workspace specs above 25 per repeat uses an existing fixture or a
  mocked answer instead of another sign-up.
- Outbox capacity: #18 plus #25 send about 43 messages per repeat, so `--repeat 3` sends about 129, more than
  `OUTBOX_CAPACITY` (100, oldest dropped first). This is safe only because every mailing action is followed
  at once by the outbox poll for that address and kind, so no message waits long enough to be dropped; no
  test reads a message it did not just cause.

### Docs

**AC-11: `decisions.md` records the workspace decisions**

Given `.github/memorybank/decisions.md`, when a later feature reads it, then it has a dated
"Workspaces and members" entry (newest first) that states:

- **Schema refinements** to the draft schema, which is updated in place: `workspaces` gains `owner_user_id`
  (cascade on user delete) and `updated_at`, with at most one personal workspace per owner;
  `memberships` gains `created_at` (shown as `joinedAt`) and `updated_at`, with primary key
  (`workspace_id`, `user_id`) and one `owner` membership per workspace; `invitations` gains `id`,
  `invited_by_user_id` (set to null when that user is deleted) and `created_at`, with a lowercased `email`,
  unique (`workspace_id`, `email`) and a unique `token_hash`.
- **Single transferable owner**: every workspace has exactly one owner, held by both `owner_user_id` and the
  `owner` membership and changed only in one transaction; transfer makes the previous owner an admin; the
  owner cannot leave; account deletion is refused while the user owns an organization workspace with other
  members (pending invitations do not count), and solo organization workspaces and the personal workspace
  are deleted with the account.
- **Role matrix**: the 9-action by 4-role table of #19 AC-1 for organization workspaces, and the personal
  workspace exceptions (`members.manage`, `workspace.rename`, `workspace.transfer`, `workspace.delete`,
  `workspace.leave` false for every role); admins may change and remove other admins; members are hosts who
  collaborate on content, while the audience joins sessions without an account and is never a member.
- **Workspace in the URL**: `/w/:workspaceId/...` in the web and `/api/workspaces/:workspaceId/...` in the
  API; no active workspace in the session; the last-used workspace is kept per browser in `localStorage`
  under `synapse.lastWorkspaceId` (the key #23 uses, as `synapse.theme`) and ignored when the user is no
  longer a member; `404 workspace_not_found` for non-members, unknown and malformed ids alike.
- **Invitations**: 256-bit tokens stored as SHA-256 hashes, valid 7 days, single use, replaced by a
  re-invite or resend; the token is the credential for preview and decline; the invite verification
  callback returns a new invitee to `/invite/<token>` in the browser that opens the link, and the
  verification mail sent on sign-in does not (known limitation); tokens are redacted from request logs.
- **Why not the auth library's organization plugin** (several owners, active organization in the session, no
  personal workspace), in one or two sentences.
- **Per-IP limits and the proxy**: the auth and invitation limits read the first `X-Forwarded-For` value and
  rely on the deployment proxy overwriting it (#21 Non-blocking question 7, with the answer recorded or
  marked open).

**AC-12: Authorization Model in `project-config.md`, and design follow-ups**

- Given the Authorization Model section of `.github/project-config.md`, when the change is done, then its
  three placeholder `_e.g._` lines are gone, the `requireUser` text #18 adds is kept, and it states:
  1. Every route under `/api/workspaces/:workspaceId` is registered on the workspace sub-router through its
     registration hook and declares exactly one action with `requireWorkspace(action)`; the guard reads the
     membership on every request and nothing about roles is stored in the session.
  2. The order of checks: origin (state-changing methods), `401 unauthenticated`, `404 workspace_not_found`
     (non-member, unknown or malformed id), `403 forbidden` (member whose role lacks the action), body
     `400 validation_failed`, then the route's own rules.
  3. `can(role, action, kind)` from `@synapse/shared` is the only permission source, on the server and in the
     web (`useWorkspace().can()`); code never compares role strings.
  4. Rules `can()` does not express stay in the service: the leave route is guarded by `workspace.view` and
     the service answers `409 owner_cannot_leave` for the owner and `403 forbidden` for a personal workspace;
     the owner's membership cannot be changed (`403 cannot_modify_owner`) and a caller cannot change their
     own (`409 cannot_modify_self`).
  5. The public invitation routes (`/api/invitations/...`) are the only workspace routes outside the guard;
     the token is the credential, and accept also requires the session's verified email to match.
  6. Later features declare `content.edit` or `session.run` (or `workspace.view` for reads) on their
     workspace routes; audience session routes are not workspace routes.
- Given the feature's `design.md`, then the leave row of the API Contracts table names `workspace.view` plus
  the service rules (#20 ASSUMPTION-1), and the "`beforeDelete` order differs" risk is closed with the
  better-auth 1.7.31 finding (#22).
- Negative: given the changed `decisions.md`, `project-config.md` and `design.md`, when they are reviewed,
  then none names a competitor product or holds a secret, real credential or real email address; neither
  `decisions.md` nor `project-config.md` says the leave route uses `workspace.leave`; the `localStorage` key
  in `decisions.md` is `synapse.lastWorkspaceId`, the key #23 uses; and no text contradicts an AC of #19 to
  #24.

## Codebase Check (approved AC against merged code)

Every quoted text, route and contract was checked against `main` (stories 18 to 24 merged). No approved
criterion conflicts with the code.

| AC claim | Where it lives | Result |
| --- | --- | --- |
| Outbox kind `workspace-invitation` | Server `apps/server/src/mail/types.ts`; E2E `e2e/helpers/outbox.ts` `MailKind` lists only the 5 account kinds | Server sends it; the E2E helper must add it to `MailKind` (work of this story, not a conflict). `waitForMailLink` then accepts it (it excludes only `account-deleted`) |
| `OUTBOX_CAPACITY` 100, oldest dropped | `apps/server/src/mail/outbox-transport.ts` | Matches |
| "Invitation sent to <email>.", "<name> is now <role>.", "<name> is now the owner.", "Join <name>", "Join workspace", "Create account", "Sign in", "Decline", "Sign out", "You declined the invitation to <name>.", "This invitation link is not valid", "Leave workspace", "Create workspace", "Personal", "Members", "<n> members" | `apps/web/src/i18n/en.ts` | All match |
| Other-email state: Sign out, no Join, no Decline; after sign-out Sign in, Create account, Decline | `apps/web/src/pages/AcceptInvitationPage.tsx` | Matches; email prefill goes through router state, so the URL holds no email |
| Switcher order Personal, workspaces, Create; Escape returns focus | `WorkspaceSwitcher.tsx`; server `compareWorkspaces` puts personal first | Matches. Item accessible names include the role (for example "Personal Owner") |
| Remove then focus on "Members" heading | `MembersPage.tsx` (`h1` with `tabIndex=-1`) | Matches |
| No role select / Remove on owner's or own row; no pending section without `members.manage` | `MemberList.tsx`, `MembersPage.tsx` | Matches |
| Delete dialog: "2 members", link `/w/<id>/settings`, Enter cannot bypass disabled confirm | `DeleteAccountSection.tsx` | Matches |
| `synapse.lastWorkspaceId` | `apps/web/src/services/lastWorkspace.ts` | Matches |
| `hasHorizontalOverflow`, `PHONE`, `DESKTOP` | `e2e/support/layout.ts` | Exist |
| `blockingAxeRules` | `e2e/support/accessibility.ts` (WCAG 2.2 AA tags, serious and critical) | Exists |
| `THEME_STATES` explicit Light / explicit Dark | `e2e/support/theme.ts` entries 0 and 1 | Exist (as `auth-accessibility.spec.ts` uses `slice(0, 2)`) |
| Broken axe fixture | `e2e/accessibility.spec.ts` "the same checks fail on a broken fixture…" | Exists |
| Helpers: emails, IPs, host, outbox, `newClientContext` | `e2e/helpers/identity.ts`, `host.ts`, `outbox.ts`, `fixtures.ts` | Exist; `e2e/support/workspaces.ts` does not exist yet (to create) |
| Mock bodies parse with shared schemas | `packages/shared/src/workspaces/responses.ts` (`workspaceListResponse`, `memberListResponse`, `invitationListResponse`, `invitationPreviewResponse`, `deletionCheckResponse`, …); `@synapse/e2e` depends on `@synapse/shared` | Available |
| AC-11 schema | `apps/server/src/db/schema.ts` | Matches (cascade, partial unique personal, PK, one-owner partial unique, `set null`, unique `token_hash`, unique (`workspace_id`, `email`)) |
| AC-11 tokens | `invitation-token.ts` (32 random bytes, base64url 43 chars, SHA-256) | Matches |
| AC-12 guard, hook, order | `require-workspace.ts`, `app.ts` (`originCheck` global, `registerWorkspaceRouterRoutes` hook, `requireUser` on the sub-router) | Matches |
| AC-12 leave guarded by `workspace.view`; error codes | `workspace-sub-routes.ts`, `errors.ts` | Matches; `design.md` still says `workspace.leave` (to fix, as AC-12 requires) |
| AC-12 public routes | `registerPublicInvitationRoutes` (`GET /:token`, `POST /accept` with `requireUser`, `POST /decline`) | Matches |
| `project-config.md` Authorization Model `_e.g._` lines | Current section has no `_e.g._` lines (only `requireUser`, 403, 404 text) | Already satisfied; see ASSUMPTION-7 |

## BDD Scenarios

```gherkin
Feature: Workspace journeys end to end

  Scenario: Workspace helpers set up an owner and a member with a role
    Given a signed-in host created with the host helper
    When createWorkspace("Team <random>") and addMember(owner, "viewer") run
    Then the member's context is signed in as a viewer of that workspace
    And the outbox received one verify-email and one workspace-invitation message for the member

  Scenario: A helper fails fast on an unexpected status
    Given addMember is called for a workspace the owner cannot manage
    When the invitation request answers 404
    Then the test fails with the route, the status 404 and the code "workspace_not_found"

  Scenario: Sign-up lands in the personal workspace
    Given a signed-out visitor
    When they sign up at /signup and open the verification link in the same context
    Then the URL ends on /w/<personal id> after passing /w
    And the h1 is "Personal", the role is "Owner"
    And the switcher lists only "Personal" and "Create workspace"
    And the sub-navigation has Home and no Members or Settings

  Scenario: A signed-out visitor opening /w is sent to sign in
    Given a signed-out visitor
    When they open /w
    Then they land on /signin?next=%2Fw

  Scenario: A new address is invited, signs up from the link and joins
    Given an owner who created an organization workspace on /workspaces/new
    When they invite a new address as Editor on the members page
    Then "Invitation sent to <email>." is announced and the pending list shows the address
    When the invitee opens the invitation link in a new signed-out context and chooses "Create account"
    Then the URL is /signup?next=%2Finvite%2F<token>, the email field holds the address and the URL holds no email
    When the invitee signs up, verifies in the same context and presses "Join workspace"
    Then they land on /w/<id> with the role Editor and the switcher lists the workspace
    And after a reload the owner sees the invitee as Editor and no pending invitation for the address

  Scenario: A used invitation link is invalid
    Given an invitee who joined through a link
    When they open the same link again
    Then "This invitation link is not valid" is shown

  Scenario: Another signed-in account signs out and declines
    Given a pending invitation for address A and a signed-in host B
    When B opens the link
    Then the page says it was sent to A, B is signed in as B, and offers "Sign out" and no "Join workspace"
    When B signs out
    Then the page stays on /invite/<token> with "Sign in", "Create account" and "Decline"
    When the visitor declines and confirms
    Then "You declined the invitation to <workspace name>." is shown
    And reopening the link shows "This invitation link is not valid"
    And the owner's pending list no longer shows A after a reload

  Scenario: A never-issued token shows the invalid page
    Given a 43-character random token that was never issued
    When /invite/<token> opens
    Then the invalid-link page shows a link home and no workspace, inviter or email

  Scenario: A viewer sees no management controls and a role change applies on reload
    Given a workspace with an owner, an admin and a viewer
    When the viewer opens the members page
    Then three members are listed with roles, with "Leave workspace" and no invite form, pending section, role select or Remove
    And no GET .../invitations request is sent
    And the settings page shows the name as text with no rename, transfer or delete control
    When the admin changes the viewer's role to Editor
    Then "<displayName> is now Editor." is announced
    And the admin's view has no role select or Remove on the owner's row or the admin's own row
    When the former viewer reloads
    Then home and switcher show Editor and the members page still has no management controls

  Scenario: Account deletion is blocked, then allowed after transfer
    Given an owner O of workspace W with an admin M
    When O opens the delete dialog on /account
    Then W is listed under the blocking heading with "2 members" and a settings link, and confirm is disabled
    When O types the correct password and presses Enter
    Then O stays signed in on /account
    When O transfers ownership of W to M from W's settings
    Then "<M's name> is now the owner." is announced and the settings are read-only
    When O deletes the account with the correct password
    Then O is signed out and O's outbox holds exactly one account-deleted message
    And M opens W with the role Owner and the members list no longer shows O
```

```gherkin
Feature: Workspace keyboard journeys

  Scenario: Switcher with the keyboard only
    Given a host with Personal and one organization workspace on that workspace's home
    When focus reaches the switcher button and Enter is pressed
    Then the panel opens and Tab visits Personal, the workspace and "Create workspace" with visible focus
    When Escape is pressed
    Then the panel closes and focus is on the switcher button
    When the panel is reopened and Enter is pressed on Personal
    Then /w/<personal id> opens with the panel closed

  Scenario: Members management with the keyboard only
    Given an owner on the members page with one member
    When they invite an address, change a role and open "Remove" with the keyboard
    Then the status is announced, the new role is shown and focus is inside the dialog
    When Escape is pressed
    Then focus returns to that "Remove" button
    When they confirm the removal
    Then the row is gone and focus is on the "Members" heading

  Scenario: Join with the keyboard only
    Given a signed-in host invited at their own address
    When they Tab to "Join workspace" and press Enter
    Then they land on /w/<id>

  Scenario: No hidden Tab stop and no focus loss
    Given any of the keyboard flows
    When a dialog closes or Tab moves on
    Then focus is never on a hidden or inert element and never on body
```

```gherkin
Feature: Workspace page-state matrix

  Scenario Outline: No overflow at phone and desktop widths
    Given state <state> with its long values on mocked answers
    When the viewport is <viewport>
    Then hasHorizontalOverflow is false, every long value is in the DOM text and every open dialog lies inside the viewport

    Examples:
      | state     | viewport   |
      | S-1..S-10 | 320 x 568  |
      | S-1..S-10 | 1280 x 800 |

  Scenario Outline: No serious or critical axe violation
    Given state <state> in theme <theme> at <viewport>
    When blockingAxeRules runs
    Then it reports no rule

    Examples:
      | state     | theme          | viewport   |
      | S-1..S-10 | explicit Light | 320 x 568  |
      | S-1..S-10 | explicit Dark  | 320 x 568  |
      | S-1..S-10 | explicit Light | 1280 x 800 |
      | S-1..S-10 | explicit Dark  | 1280 x 800 |

  Scenario: The broken fixture still fails
    Given the existing broken fixture of the accessibility spec
    When the checks run
    Then they still report its violations
```

```gherkin
Feature: Workspace docs

  Scenario: decisions.md has the workspace entry
    Given .github/memorybank/decisions.md
    When a later feature reads it
    Then a dated "Workspaces and members" entry sits above "Accounts and sign-in" with the seven topics of AC-11

  Scenario: The Authorization Model states the rule
    Given the Authorization Model of project-config.md
    Then it keeps the requireUser text and states the six points of AC-12

  Scenario: The docs hold no wrong leave action or real data
    Given the changed decisions.md, project-config.md and design.md
    Then neither decisions.md nor project-config.md says the leave route uses workspace.leave
    And design.md's leave row names workspace.view plus the service rules
    And no file names a competitor, a secret or a real email address
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | No application code changes (`[test]` scope). |
| **Unit Tests (Frontend)** | Not Applicable | No application code changes. |
| **API Integration Tests** | Not Applicable | Routes are covered by #19 to #22's specs; this story drives them through the UI. |
| **E2E / Playwright Tests** | Required | E2E: AC-1 helpers, AC-2 to AC-6 journeys, AC-7 keyboard, AC-10 stability. |
| **Accessibility (WCAG 2.1 AA)** | Required | E2E: AC-8 overflow and AC-9 axe matrix S-1 to S-10, AC-7 focus checks. |
| **Translations / i18n** | Recommended | E2E: assert texts from `en.ts`; no new strings. |
| **Role-Based / Authorization** | Required | E2E: AC-5 viewer, admin and editor controls; AC-4 wrong account; AC-6 owner rule. Docs: AC-12. |
| **Security (OWASP)** | Required | E2E: AC-3 and AC-4 single-use and invalid tokens, URL holds no email; Docs: AC-12 negative (no secrets or real emails). |

### E2E / Playwright (Required)

- **What**: `e2e/support/workspaces.ts` (`createWorkspace`, `addMember`, with route/status/code failure);
  `workspace-invitation` added to `MailKind` in `e2e/helpers/outbox.ts`; journeys AC-2 to AC-6; keyboard
  AC-7; all tagged `@TEST`.
- **Why**: AC-1 to AC-7, AC-10.
- **Watch out for**: an unmocked request in a page-state test reaches the real server, answers 401 and ends
  the session; `signInAsAda` mocks only `/api/me`, `/api/me/deletion-check` and `/api/workspaces`, so
  page-state tests must also mock `GET /api/workspaces/<id>`, `/members`, `/invitations` and
  `/api/invitations/<token>`. Mock ids and tokens must pass the shared schemas (43-char token, id format).
  Each new context needs its own `X-Forwarded-For` (`newClientContext`), and the API calls need
  `Origin: baseURL` for state-changing methods. Workspace-specific specs run only in `desktop-chromium`
  unless added to another project's `testMatch`; set the viewport per test for AC-8/AC-9. Switcher item
  names include the role ("Personal Owner"), so match by text rather than an exact name. Use `expect.poll`
  for the "no `account-deleted` mail" absence check in AC-6. The verification `callbackURL` with `next` is
  `/verify-email?next=%2Finvite%2F<token>`.

### Accessibility (Required)

- **What**: `hasHorizontalOverflow`, long-value visibility and dialog bounds at 320 and 1280 px; `blockingAxeRules`
  in `THEME_STATES[0]` and `[1]` at both widths, for every state of S-1 to S-10 (22 states).
- **Why**: AC-8, AC-9; AC-7 focus.
- **Watch out for**: apply the theme before navigation (`applyThemeState` uses an init script); the matrix
  runs 22 states x 4 axe runs, keep it within the 900 s suite timeout by splitting into parallel tests per
  state; the broken-fixture test in `accessibility.spec.ts` must stay unchanged.

### Role-Based / Authorization (Required)

- **What**: AC-5 controls per role and the absence of `GET .../invitations` for a viewer; AC-4 wrong account
  offers no Join; AC-6 deletion blocked while the owner has a shared workspace.
- **Why**: AC-4, AC-5, AC-6, AC-12.
- **Watch out for**: register `page.on('request')` before navigating to the members page.

### Security (Required)

- **What**: single-use token (AC-3 negative), declined token invalid (AC-4), never-issued token shows no
  data (AC-4), sign-up URL holds no email (AC-3); docs hold no secret, real credential or real email.
- **Why**: AC-3, AC-4, AC-10, AC-12.
- **Watch out for**: never hard-code a token or address that reaches the server (AC-10); generate the
  never-issued token with `randomBytes(32).toString('base64url')`.

### Translations / i18n (Recommended)

- **What**: assertions use the English texts of `apps/web/src/i18n/en.ts`.
- **Why**: AC-2 to AC-7 quote translated texts.
- **Watch out for**: role labels are translated ("Editor", not `editor`).

## Assumptions

- ASSUMPTION-1 (AC-1): Adding `'workspace-invitation'` to `MailKind` in `e2e/helpers/outbox.ts` is in scope
  (E2E helper, not application code); the server already sends that kind.
- ASSUMPTION-2 (AC-1): `addMember` signs up the member in a new context from `newClientContext` and uses
  that context's `request` for the outbox reads and `POST /api/invitations/accept`; the owner's invite call
  goes through the owner context's `request` with `Origin` set to `baseURL`.
- ASSUMPTION-3 (AC-1): the failure message of a helper includes the error `code` from the `ApiError` body
  (`{ error: { code } }`) and never the token or the email.
- ASSUMPTION-4 (AC-7): Tab order in the switcher is checked through the item text ("Personal", the
  workspace name, "Create workspace"); the accessible names also hold the role label.
- ASSUMPTION-5 (AC-8, AC-9): page states S-1 to S-10 use mocked answers built with the shared schemas, as
  `account.spec.ts` does, and send no mail; the 22 states are the sum of the state counts in the table.
- ASSUMPTION-6 (AC-11): the "Workspaces and members" entry is dated 2026-12-22 or the day it is written and
  sits above "2026-12-22: Accounts and sign-in".
- ASSUMPTION-7 (AC-12): the Authorization Model section on `main` already has no `_e.g._` lines (the
  `requireUser`, `403` and `404 workspace_not_found` lines are kept); the `_e.g._` lines under
  "Project-Specific Conventions" are a different section and are not touched.
- ASSUMPTION-8 (AC-12): the better-auth 1.7.31 finding of #22 is that the library verifies the password
  before `beforeDelete` runs (evidence: `apps/server/src/workspaces/account-deletion.spec.ts` "AC-3 answers
  400 invalid_current_password for a wrong password and deletes nothing" on a blocked account), so the
  risk is closed with that statement.
- ASSUMPTION-9 (AC-11): #21's Non-blocking question 7 (proxy overwriting `X-Forwarded-For`) has no recorded
  answer in the repository (story 21's plan was removed after merge); the entry marks it open.
- ASSUMPTION-10 (AC-10): the workspace specs have their own mail budget of at most 25 messages per repeat,
  separate from #18's 30 for the accounts specs (stated in the approved AC).
- ASSUMPTION-11 (AC-12 point 4): when the owner targets their own membership the server answers
  `403 cannot_modify_owner` (owner rule checked first, `workspace-management.spec.ts` AC-12); the doc
  states the two rules without implying another precedence.

## Open Questions

None.

## Discovered Requirements

None.
