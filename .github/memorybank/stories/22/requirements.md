# Requirements: 22 — Account deletion with shared workspaces

- **Tracker story**: [#22](https://github.com/sthirion/synapse/issues/22)
- **Mode**: Approved AC (`adlc:refined ac-sha256=32128ddb6aa5c639b5235c12b93946af38f4a8a46ff1043ffbe828cf87fb3606`)
- **Scope**: full-stack (AC-1 to AC-6 server, AC-7 to AC-11 web)
- **Baseline**: `main` at 7dfce63 (includes #19, #20, #21)
- **Predecessors**: #14 (account endpoints), #17 (web account page), #20 (workspace management: delete AC-8, leave AC-9, transfer AC-10)
- **Related**: #19 (contract, tables, ordering AC-11), #23 (builds `/w/{id}/settings`), #25 (E2E journeys, 320 px visual check)
- **Tracker verdict**: Not needed (AC copied verbatim)

## Acceptance Criteria (approved, verbatim)

Definitions used below. A workspace **blocks** deletion for user U when `kind = 'organization'`,
`owner_user_id = U` and it has 2 or more memberships (the owner plus at least one other member; pending
invitations do not count). A workspace is **deleted with the account** when `kind = 'organization'`,
`owner_user_id = U` and U's owner membership is its only membership. U's personal workspace is always deleted
with the account and is not listed.

### Server

**AC-1: Error class**

- Given `apps/server/src/errors.ts`, when the change is done, then it holds `OwnsSharedWorkspacesError`
  (`owns_shared_workspaces`, status `409`, the status #19 AC-4 fixes), using the `409` that #20 adds to
  `ErrorStatus`. Its message names no workspace, user, email or id.
- Given the auth error rewrite (`rewriteLibraryError`), when `POST /api/auth/delete-user` is refused by the
  check, then the response is `409` with `{ error: { code: "owns_shared_workspaces", message } }`, no
  `details`, the body parses with the shared `ApiError` schema, and no `auth_library_error` line is logged
  (the failure is mapped, not unknown).
- Negative: any other unmapped library failure on the route is still `500 internal_error`.

**AC-2: Deletion check (`GET /api/me/deletion-check`)**

- Given signed-in host U who owns their personal workspace, organization workspace "beta" with 3 members,
  organization workspace "Alpha" with 2 members, organization workspace "solo" with only U (and one pending
  invitation), and is an editor in V's workspace "Gamma", when U calls the route, then the response is `200`
  with `Cache-Control: no-store` and a body that parses with `deletionCheckResponse`:
  `blocking: [{ Alpha, memberCount: 2 }, { beta, memberCount: 3 }]` and
  `deletedWithAccount: [{ solo }]`. Each list is ordered by name case-insensitively, ties by `createdAt` then
  `id` (as #19 AC-11). "Gamma" and the personal workspace appear in neither list.
- Given a host who owns only their personal workspace, when they call the route, then the response is
  `200 { blocking: [], deletedWithAccount: [] }`.
- The route has no side effects: the database is byte-for-byte unchanged by any number of calls (in
  particular it does not create a missing personal workspace).
- Negative: no session, or an invalid or expired session, gives `401 unauthenticated`. A workspace where U is
  admin, editor or viewer never appears, even when U was its owner before a transfer (#20 AC-10).

**AC-3: Deletion blocked (`POST /api/auth/delete-user`)**

- Given host U who owns organization workspace W with member M, when U posts `{ "password": <correct> }`
  with the app's `Origin`, then the response is `409 owns_shared_workspaces`, and afterwards: U's user row,
  sessions, credential, personal workspace, W, W's memberships and invitations, and U's memberships elsewhere
  are unchanged; U's session cookie is not cleared and `GET /api/me` with it still answers `200`; no
  `account-deleted` mail is in the outbox.
- Given U owns two blocking workspaces, when U deletes, then the answer is the same single `409` (the list
  comes from `GET /api/me/deletion-check`, not from the error body).
- Negative (order of checks is the library's, confirmed in better-auth 1.7.31): a wrong password
  gives `400 invalid_current_password` (not `409`) and deletes nothing; no session gives
  `401 unauthenticated`; a foreign `Origin` gives `403 origin_rejected`; the sixth request in 60 s from one IP
  gives `429 rate_limited` (accounts limit, unchanged).

**AC-4: Deletion allowed after the block is resolved**

- Given U from AC-3 transfers W to M (#20 AC-10), or M leaves W (#20 AC-9), or U deletes W (#20 AC-8), when U
  posts the correct password, then the response is `200` as in accounts #14 (session cookie cleared,
  `account-deleted` mail sent), and afterwards:
  - U's user row, sessions and personal workspace are gone;
  - every organization workspace where U was the only member is gone, with its memberships and invitations;
  - U's memberships in other workspaces (including W, now owned by M, where U is admin) are gone, and those
    workspaces and their other memberships are unchanged;
  - every invitation U sent in a workspace that still exists remains, with `invited_by_user_id = NULL`
    (which #21's API answers as `invitedBy: null`).
- Given a host who owns only their personal workspace (and no shared workspace), when they delete their
  account, then it succeeds as before this story.
- Negative: given a pending invitation (no membership yet) in an organization workspace U owns alone, when U
  deletes, then the workspace does not block and is deleted with its invitation.

**AC-5: One rule for check and block**

- Given the check and the `beforeDelete` hook, when they decide, then both use the same
  `WorkspaceService.deletionCheck(userId)`: the delete is refused exactly when `blocking` is non-empty. A unit
  test with a stub service covers both outcomes, and the hook writes nothing.

**AC-6: Logging**

- Given a refused deletion, when it is logged, then one `info` line `account_deletion_blocked` holds the request
  id, the user id and `blockingCount`, and no email address or workspace name. The integration suites of this
  story contain no email address or workspace name in any log line.

### Web (`DeleteAccountSection`, account page)

All frontend tests use mocked `fetch` with the shapes above.

**AC-7: The dialog loads the check**

- Given a signed-in host on `/account`, when they open the delete dialog, then it calls
  `GET /api/me/deletion-check` (fresh on every opening, never from cache). While it loads, the dialog shows,
  in this order: the description, the password field (rendered and editable), and a polite status
  `account.delete.checking` ("Checking your workspaces..."); the confirm button is disabled. The workspace
  sections of AC-8 and AC-9 are rendered after the password field, once the check has loaded.
- Given the check fails (network error or `500`), when it settles, then a `FormAlert` shows
  `account.delete.checkFailed` ("We could not check your workspaces."), a button `account.delete.retryCheck`
  ("Try again") repeats the call, and the confirm button stays disabled.
- Given the check answers `401 unauthenticated`, when it settles, then the session ends as for the other
  account calls (`endSessionWhenUnauthenticated`).

**AC-8: Blocking workspaces**

- Given the check returns one or more `blocking` workspaces, when the dialog shows it, then it shows a heading
  `account.delete.blockingHeading` and an explanation `account.delete.blockingExplanation` ("Transfer
  ownership or delete these workspaces first."), then one list item per workspace with its name, its member
  count (`account.delete.memberCount`, pluralized: "2 members") and a link to `/w/{id}/settings` whose
  accessible name includes the workspace name (`account.delete.settingsLink`); the confirm button is disabled
  (native `disabled`), and the password field is still shown.
- Negative: given blocking workspaces are shown (or the check is loading or failed), when the host types a
  password and presses Enter in the password field (implicit submission), then `POST /api/auth/delete-user`
  is not called and nothing else changes; the submit handler checks the same condition as the disabled
  button, so it does not rely on browser behaviour alone.
- Negative: given `blocking` is empty, the blocking section is not rendered and the confirm button is enabled
  once the check has loaded.

**AC-9: Workspaces deleted with the account**

- Given the check returns `deletedWithAccount` items, when the dialog shows it, then a section lists each
  workspace name under the heading `account.delete.deletedHeading`, and a sentence
  states that the personal workspace is deleted too.
- Given `deletedWithAccount` is empty, then that list is not rendered and only the personal-workspace sentence
  is shown.
- Workspace names are rendered as text (never as HTML): a name containing `<b>x</b>` shows those characters
  literally. Each name is in an element with the class `account-delete__workspace-name`, whose CSS rule sets
  `overflow-wrap: anywhere`, so an 80-code-point name without spaces wraps; the unit test asserts the class.
  The visual check at 320 px is part of #25's E2E journey.
- The headings of this AC use `account.delete.deletedHeading` ("These workspaces will be deleted with your
  account") and `account.delete.personalDeleted` ("Your personal workspace is deleted too.").

**AC-10: `409 owns_shared_workspaces` from the delete call**

- Given the dialog showed no blocking workspaces, and a workspace became blocking meanwhile, when the host
  confirms with the correct password and the delete call answers `409 owns_shared_workspaces`, then the dialog
  stays open, calls `GET /api/me/deletion-check` again, shows the new blocking list with the confirm button
  disabled, and shows in the form alert `account.delete.nowBlocked` ("A workspace now blocks the deletion.
  Transfer ownership or delete it first."), not the generic form error that `mapDeleteError` gives an unmapped
  code today. The user is not signed out and stays on `/account`.
- Negative: given the delete answers `400 invalid_current_password`, then the existing behaviour of #17 is
  unchanged (field error, password cleared, no reload of the check).

**AC-11: Accessibility and strings**

- Given the dialog with both lists, when axe-core runs on it in the component test, then it reports no
  violations; lists are real `ul` elements under headings; the loading status uses `role="status"`; the
  failure and the `409` notice use the existing `FormAlert`.
- Focus: when the dialog opens, focus goes to the password field (the first focusable element in the slot
  while the check loads, per AC-7), and it does not move when the check settles, whatever it returns. After a
  `409` (AC-10), the `FormAlert` announces the notice and focus stays where it is, except when the focused
  element is the confirm button that AC-10 disables (confirm by mouse click or by keyboard on the button): then
  focus moves to the password field, so `document.activeElement` stays inside the dialog and the Tab trap keeps
  working. Enter-key submission leaves focus on the password field. Tab stays inside the dialog and reaches the
  blocking links after the password field.
- Every new string is in `apps/web/src/i18n/en.ts` under `account.delete`; there are no hard-coded strings.

Release note: do not deploy #22 to production before #23 (the blocking links point to `/w/{id}/settings`, which #23 builds).

## Codebase Verification (main at 7dfce63)

Each approved criterion was checked against the current code; none is contradicted.

| AC    | Finding |
| ----- | ------- |
| AC-1  | `ErrorStatus` in `apps/server/src/errors.ts` already includes `409`; `owns_shared_workspaces` is already in `ApiErrorCode` (`packages/shared/src/api-error.ts`). `RewrittenError.status` in `apps/server/src/auth/auth-routes.ts` is `400 \| 401 \| 403 \| 429 \| 500` and must be widened to include `409`. |
| AC-2  | `deletionCheckResponse` already exists in `packages/shared/src/workspaces/responses.ts` (`blocking[].memberCount` is `int().min(1)`). `compareWorkspaces` in `workspace-service.ts` implements the #19 AC-11 order (code-unit lowercase, then `createdAt`, then `id`); its personal-first rule is irrelevant here since personal is excluded. `GET /api/me` in `auth-routes.ts` shows the `no-store` + `requireUser(auth)` pattern. |
| AC-3  | better-auth 1.7.31 `deleteUser` (`node_modules/better-auth/dist/api/routes/update-user.mjs`): the session middleware runs first, then the password is verified (`INVALID_PASSWORD`), then `deleteCurrentUser` calls `beforeDelete` before `internalAdapter.deleteUser`, session removal, cookie clearing and `afterDelete`. A throw from `beforeDelete` therefore leaves everything unchanged and sends no mail. `/delete-user` uses `CURRENT_PASSWORD_RATE_RULE` (5 per 60 s); `DELETE_USER_PATH` is in `CURRENT_PASSWORD_PATHS`. |
| AC-4  | Schema (`apps/server/src/db/schema.ts`): `workspaces.owner_user_id`, `memberships.user_id`, `memberships.workspace_id`, `invitations.workspace_id` cascade; `invitations.invited_by_user_id` is `set null`; `foreign_keys = ON` in `db/sqlite.ts`. The cascade already produces the AC-4 end state. |
| AC-6  | `X-Request-Id` is forwarded to the library request in `postRoute` (`auth-routes.ts` line 737), so the hook can read the request id from `request.headers` as `auth.ts` already does (line 186). |
| AC-7–11 | `DeleteAccountSection.tsx` uses `ConfirmDialog` + `useFormSubmit`; `ConfirmDialog` focuses the first focusable element in the slot on open and has its own Tab trap; `SubmitButton` has no `disabled` prop today (uses `aria-disabled` only while pending), so a native-`disabled` confirm needs a new prop on `SubmitButton`/`ConfirmDialog`. No `axe-core` dependency exists in `apps/web` (only `@axe-core/playwright` in `e2e`). |

## BDD Scenarios

```gherkin
Feature: Account deletion with shared workspaces

  Background:
    Given host U is signed in with a verified account and a personal workspace

  # AC-1
  Scenario: Refused deletion is mapped to 409 owns_shared_workspaces
    Given U owns organization workspace "W" with member M
    When U posts {"password": <correct>} to /api/auth/delete-user with the app Origin
    Then the response is 409 with error.code "owns_shared_workspaces" and no details
    And the body parses with the shared ApiError schema
    And the message names no workspace, user, email or id
    And no "auth_library_error" line is logged

  Scenario: Other unmapped library failures stay 500
    Given the library answers delete-user with an unmapped status and code
    When U posts to /api/auth/delete-user
    Then the response is 500 internal_error

  # AC-2
  Scenario: Deletion check lists blocking and deleted workspaces in order
    Given U owns "beta" (3 members), "Alpha" (2 members), "solo" (only U, 1 pending invitation)
    And U is an editor in V's workspace "Gamma"
    When U calls GET /api/me/deletion-check
    Then the response is 200 with Cache-Control "no-store"
    And blocking is [Alpha (2), beta (3)]
    And deletedWithAccount is [solo]
    And neither list contains "Gamma" or the personal workspace

  Scenario: Host with only a personal workspace
    When U calls GET /api/me/deletion-check
    Then the response is 200 {"blocking": [], "deletedWithAccount": []}

  Scenario: Deletion check has no side effects
    Given U has no personal workspace row
    When U calls GET /api/me/deletion-check several times
    Then the database is byte-for-byte unchanged

  Scenario: Former owner after a transfer
    Given U transferred "W" to M and is now admin of "W"
    When U calls GET /api/me/deletion-check
    Then "W" appears in neither list

  Scenario Outline: Deletion check without a valid session
    Given the request has <session>
    When it calls GET /api/me/deletion-check
    Then the response is 401 unauthenticated
    Examples:
      | session            |
      | no session cookie  |
      | an invalid cookie  |
      | an expired session |

  # AC-3
  Scenario: Deletion blocked leaves everything unchanged
    Given U owns "W" with member M
    When U posts the correct password to /api/auth/delete-user
    Then the response is 409 owns_shared_workspaces
    And U's user row, sessions, credential, personal workspace, W, its memberships and invitations are unchanged
    And no Set-Cookie clears the session and GET /api/me with the cookie answers 200
    And no "account-deleted" mail is in the outbox

  Scenario: Two blocking workspaces give one 409
    Given U owns two blocking workspaces
    When U posts the correct password
    Then the response is a single 409 owns_shared_workspaces without a workspace list

  Scenario Outline: Checks that run before the workspace rule
    Given U owns "W" with member M
    When U posts to /api/auth/delete-user with <condition>
    Then the response is <status> and nothing is deleted
    Examples:
      | condition                         | status                       |
      | a wrong password                  | 400 invalid_current_password |
      | no session                        | 401 unauthenticated          |
      | a foreign Origin                  | 403 origin_rejected          |
      | the sixth request in 60 s per IP  | 429 rate_limited             |

  # AC-4
  Scenario Outline: Deletion succeeds once the block is resolved
    Given U owns "W" with member M and "solo" alone
    And <resolution>
    When U posts the correct password
    Then the response is 200, the session cookie is cleared and one "account-deleted" mail is sent
    And U's user row, sessions, personal workspace and "solo" (with memberships and invitations) are gone
    And U's memberships elsewhere are gone while those workspaces and other memberships remain
    And invitations U sent in surviving workspaces remain with invited_by_user_id NULL
    Examples:
      | resolution             |
      | U transferred W to M   |
      | M left W               |
      | U deleted W            |

  Scenario: Pending invitation does not block
    Given U owns "solo" alone with one pending invitation
    When U posts the correct password
    Then the response is 200 and "solo" and its invitation are gone

  # AC-5
  Scenario: Hook and route share one rule
    Given a stub WorkspaceService.deletionCheck
    When it returns a non-empty blocking list
    Then the beforeDelete hook throws the refusal and writes nothing
    When it returns an empty blocking list
    Then the hook resolves and writes nothing

  # AC-6
  Scenario: Refusal is logged without PII
    Given U owns two blocking workspaces
    When the deletion is refused
    Then exactly one info line "account_deletion_blocked" holds requestId, userId and blockingCount 2
    And no log line contains an email address or workspace name

  # AC-7
  Scenario: Dialog loads the check on each opening
    Given the check request is pending
    When the host opens the delete dialog
    Then the description, the editable password field and a role="status" "Checking your workspaces..." appear in that order
    And the confirm button is disabled
    When the host closes and reopens the dialog
    Then GET /api/me/deletion-check is called again

  Scenario: Check fails and is retried
    Given the check answers 500 (or the network fails)
    When it settles
    Then a FormAlert shows "We could not check your workspaces." with a "Try again" button
    And the confirm button stays disabled
    When the host presses "Try again"
    Then the check is called again

  Scenario: Check answers 401
    When the check answers 401 unauthenticated
    Then the session ends as for the other account calls

  # AC-8
  Scenario: Blocking workspaces disable deletion
    Given the check returns blocking [Alpha (2)]
    When it loads
    Then the blocking heading, explanation and a list item "Alpha", "2 members", link to /w/{id}/settings naming "Alpha" appear
    And the confirm button has the native disabled attribute
    And the password field is still shown

  Scenario Outline: Enter in the password field does not submit while blocked
    Given the check is <state>
    When the host types a password and presses Enter
    Then POST /api/auth/delete-user is not called
    Examples:
      | state                       |
      | loading                     |
      | failed                      |
      | returning a blocking list   |

  Scenario: No blocking workspaces
    Given the check returns blocking []
    Then no blocking section is rendered and the confirm button is enabled

  # AC-9
  Scenario: Workspaces deleted with the account
    Given the check returns deletedWithAccount [solo]
    Then the "These workspaces will be deleted with your account" heading lists "solo"
    And "Your personal workspace is deleted too." is shown

  Scenario: Only the personal-workspace sentence
    Given deletedWithAccount is empty
    Then no list is rendered and only the personal-workspace sentence is shown

  Scenario: Names are text and wrap
    Given a workspace name "<b>x</b>"
    Then the literal characters "<b>x</b>" are shown
    And each name element has class "account-delete__workspace-name"

  # AC-10
  Scenario: A workspace became blocking meanwhile
    Given the check showed no blocking workspaces
    And the delete call answers 409 owns_shared_workspaces
    When the host confirms with the correct password
    Then the dialog stays open and the check is called again
    And the new blocking list is shown with the confirm button disabled
    And the FormAlert shows "A workspace now blocks the deletion. Transfer ownership or delete it first."
    And the host is still signed in on /account

  Scenario: Wrong password keeps #17 behaviour
    When the delete call answers 400 invalid_current_password
    Then the field error is shown, the password is cleared and the check is not reloaded

  # AC-11
  Scenario: Accessibility of the dialog
    Given the dialog shows both lists
    Then axe-core reports no violations
    And focus went to the password field on open and did not move when the check settled
    And Tab reaches the blocking links after the password field and stays inside the dialog

  Scenario: Focus after a 409 when the confirm button was focused
    Given the host activated the confirm button by click or keyboard
    When the delete call answers 409 and the button becomes disabled
    Then focus moves to the password field
```

## Test Awareness Matrix

| Category                        | Applicable?    | Notes / What to Test |
| ------------------------------- | -------------- | -------------------- |
| **Unit Tests (Backend)**        | Required       | `deletionCheck` rule (blocking vs deleted vs ignored, pending invitations, ordering); `beforeDelete` hook with stub service (both outcomes, no writes, log line); `rewriteLibraryError` 409 mapping and unchanged 500 fallback; `OwnsSharedWorkspacesError` shape |
| **Unit Tests (Frontend)**       | Required       | `DeleteAccountSection` with mocked `fetch`: loading, failure + retry, 401, blocking, empty, deleted list, text rendering, class, Enter guard, 409 reload, 400 unchanged, focus rules |
| **API Integration Tests**       | Required       | `GET /api/me/deletion-check` (AC-2) and `POST /api/auth/delete-user` (AC-3, AC-4, AC-6) against real SQLite |
| **E2E / Playwright Tests**      | Not Applicable | Journeys and the 320 px visual check are owned by #25 |
| **Accessibility (WCAG 2.1 AA)** | Required       | axe-core in the component test; `ul` under headings; `role="status"`; `FormAlert`; focus and Tab trap (AC-11) |
| **Translations / i18n**         | Required       | All new keys under `account.delete` in `en.ts`; pluralized `memberCount`; no hard-coded strings |
| **Role-Based / Authorization**  | Required       | Only the session owner's data; owner-only rule (admin/editor/viewer never listed, former owner after transfer); 401 paths |
| **Security (OWASP)**            | Required       | No PII in error body or logs; Origin check and rate limit unchanged; names rendered as text (XSS); no side effects on GET |

### Notes per Required category

- **Unit (Backend)**
  - What: the definitions of blocking and deleted-with-account. Count memberships, never invitations. Exclude `kind = 'personal'` and workspaces U does not own. Sort with `compareWorkspaces` order semantics.
  - Why: AC-2, AC-4, AC-5.
  - Watch out for: `RewrittenError.status` needs `409`. The hook must throw something the library turns into a response that `finish()` can map to 409 (for example an `APIError` with status `CONFLICT` and a library code matching `LIBRARY_CODE_PATTERN`). It must not log `auth_library_error`. A hook test needs to assert that no repository write method is called.
- **Unit (Frontend)**
  - What: the AC-7 to AC-11 states.
  - Why: AC-7 to AC-11.
  - Watch out for: `SubmitButton` has no `disabled` prop today and `ConfirmDialog` does not pass one through. The `FOCUSABLE` selector already skips `button:[disabled]`, so the Tab trap works once the button is natively disabled. The check must bypass the TanStack cache (`staleTime: 0` / no reuse, or a plain fetch) because the dialog remounts per opening via `key`. `handleSubmit` must refuse when loading, failed or blocking. `invalid_current_password` handling (password cleared) must not reload the check.
- **API Integration**
  - What: the AC-2 fixture, the no-side-effect byte comparison, 401 variants, AC-3 unchanged state including the outbox and `GET /api/me`, the AC-3 negatives table, the AC-4 three resolutions plus the pending-invitation case, and the AC-6 log scan.
  - Why: AC-2, AC-3, AC-4, AC-6.
  - Watch out for: the existing `apps/server/src/workspaces/workspace-cascade.spec.ts` "deleting the owner ... through POST /api/auth/delete-user" case. In its fixture, A owns `w1` with member B, so after this story it answers `409` and fails (`expect(response.status).toBe(200)`). That case must be adapted, for example by resolving the block first or covering it under AC-3/AC-4. The rate-limit case needs the harness with limits on (`rateLimitEnabled`).
- **Accessibility**
  - What: axe-core run and the focus rules.
  - Why: AC-11.
  - Watch out for: `apps/web` has no axe dependency. Add `axe-core` as a dev dependency of `@synapse/web` (jsdom cannot evaluate colour contrast, so that rule may need to be disabled in the jsdom run).
- **i18n**
  - What: the keys `checking`, `checkFailed`, `retryCheck`, `blockingHeading`, `blockingExplanation`, `memberCount` (`_one`/`_other`), `settingsLink`, `deletedHeading`, `personalDeleted` and `nowBlocked`.
  - Why: AC-7 to AC-11.
- **Authorization**
  - What: role filtering and the session requirement.
  - Why: AC-2 negative, AC-3 negatives.
- **Security**
  - What: the error message has no identifiers; the log has `userId`/`requestId`/`blockingCount` only; names are rendered via React text, never `dangerouslySetInnerHTML`.
  - Why: AC-1, AC-6, AC-9.

## Assumptions

- ASSUMPTION-1: The route lives next to `GET /api/me` (registered in `auth-routes.ts` or a sibling module), behind `requireUser(auth)`, and calls `WorkspaceService.deletionCheck` directly (not `ensurePersonalWorkspace`), so it has no side effects.
- ASSUMPTION-2: `deletionCheck` returns `{ blocking: { id, name, memberCount }[], deletedWithAccount: { id, name }[] }` already sorted, with the same order as `compareWorkspaces` minus the personal-first rule (no personal rows are present).
- ASSUMPTION-3: The `beforeDelete` hook is wired in `createAuthOptions` through a new option in `AuthLimitOptions` (or similar), like `onUserCreated`, so `auth.ts` does not depend on the workspace module. The hook reads the request id from `X-Request-Id` on the library request.
- ASSUMPTION-4: The refusal is carried from the hook to the route as a library error response (status 409 and a dedicated library code). `rewriteLibraryError` maps it to `owns_shared_workspaces` with `mapped: true`, using the message of `OwnsSharedWorkspacesError`.
- ASSUMPTION-5: `ConfirmDialog` gets an optional `confirmDisabled` prop passed to `SubmitButton` as native `disabled`. The existing callers (`DeleteAccountSection` only today) are unaffected when it is absent.
- ASSUMPTION-6: The check is fetched through a new web service function (for example `getDeletionCheck` in `apps/web/src/services/`) that parses with `deletionCheckResponse`. It runs on every dialog mount without cached reuse.
- ASSUMPTION-7: `axe-core` (or `vitest-axe`) is added as a dev dependency of `@synapse/web` for the component test. This is the first axe use outside E2E.
- ASSUMPTION-8: The obsolete owner case in `workspace-cascade.spec.ts` is updated in this story, because its expectation changes by design (AC-3).

## Open Questions

None.

## Discovered Requirements

- None new. The 320 px visual check and the delete journey are already in #25; the settings route the links target is #23 (release note).
