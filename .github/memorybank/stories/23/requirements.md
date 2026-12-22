# Requirements: 23 — Web workspace shell, switcher and settings

- **Story**: [#23](https://github.com/sthirion/synapse/issues/23)
- **Mode**: Approved AC (copied verbatim from `context.md`; refinement marker `ac-sha256=ecd6201091d4893310e94f13cb9e481c9702b6d8ea1cd5a8f63c9d183b4ad53e`)
- **Scope**: `[frontend]` (`apps/web`), plus adapting existing E2E specs in `e2e/`
- **Baseline**: `main` at `0b1b436` (includes #19 to #22)
- **Predecessors**: #19 (workspace contract, routes, `can()`), #15 (auth pages, `RequireAuth`, `safeNextPath`, `UserMenu`)
- **Successors**: #24 (adds `members` child route), #25 (E2E journeys, 320 px checks), #31 (replaces the Home placeholder)
- **Tracker verdict**: Not needed (AC are approved and copied verbatim)

## Requirements

| ID | Requirement | Actor | Priority | AC |
| --- | --- | --- | --- | --- |
| REQ-WS-WEB-001 | The system shall send a host to `/w` after sign-in and verification when no safe `next` exists. | Host | Must | AC-1 |
| REQ-WS-WEB-002 | The system shall resolve `/w` to the last-used workspace, else the personal workspace. | Host | Must | AC-2 |
| REQ-WS-WEB-003 | The system shall render every `/w/:workspaceId` page inside a layout that loads the workspace and exposes `useWorkspace()`. | Member | Must | AC-3, AC-4, AC-5 |
| REQ-WS-WEB-004 | The system shall show a header switcher listing the host's workspaces. | Signed-in host | Must | AC-6, AC-7 |
| REQ-WS-WEB-005 | The system shall let a signed-in host create an organization workspace. | Signed-in host | Must | AC-8 |
| REQ-WS-WEB-006 | The system shall let the owner rename, transfer and delete an organization workspace, and show other roles a read-only view. | Owner, admin, editor, viewer | Must | AC-9 to AC-12 |
| REQ-WS-WEB-007 | The system shall react to a role change or removal reported by a workspace call. | Member | Must | AC-13 |
| REQ-WS-WEB-008 | The system shall translate every string, meet WCAG 2.1 AA and fit a 320 px viewport. | All | Must | AC-14, AC-15 |

## Acceptance Criteria (approved, verbatim)

Notation: "workspace call" means any request to `/api/workspaces/:workspaceId` or a path below it. Every
visible string, including role names, comes from `apps/web/src/i18n/en.ts`. Server error `message` texts are
never displayed.

### Default destination

**AC-1: `/w` is the default destination after sign-in and verification**

- Given a signed-out host on `/signin` with no `next` (or a `next` that `safeNextPath` rejects: another origin,
  `//host`, an auth page), when sign-in succeeds, then the app navigates to `/w` with `replace`.
- Given a signed-in host who opens `/signin` or `/signup` without a usable `next`, when the page loads, then
  `RedirectIfSignedIn` sends them to `/w`.
- Given a verification link that signed the host in, when `/verify-email` confirms the session, then the app
  navigates to `/w`.
- A safe `next` (for example `/account`) still wins over `/w` (unchanged #15 behaviour).
- Unit test: `DEFAULT_DESTINATION` is `/w`; the existing `navigation.test.ts` cases still pass with the new
  value.

**AC-2: `/w` opens the last-used or the personal workspace**

- Given a signed-in host whose `localStorage` key `synapse.lastWorkspaceId` holds the id of a workspace in their
  `GET /api/workspaces` list, when `/w` loads, then the app navigates with `replace` to `/w/<that id>`.
- Given `synapse.lastWorkspaceId` is missing, not in the list (removed meanwhile, deleted, another user's value on a
  shared browser) or not a UUID, when `/w` loads, then the app navigates with `replace` to the personal
  workspace (`kind: "personal"`) of the list.
- While the list loads, a translated loading message is shown; when the request fails (network error or
  `5xx`), a translated error with a "Try again" button that refetches is shown and no navigation happens.
- Negative: a signed-out visitor on `/w` is sent to `/signin?next=%2Fw` (`RequireAuth`).

### Workspace layout

**AC-3: `WorkspaceLayout` and `useWorkspace()`**

- Given a member on `/w/:workspaceId` or `/w/:workspaceId/settings`, when the page loads, then
  `GET /api/workspaces/:workspaceId` is called once (query key `['workspace', id]`), and after `200` the layout
  shows the workspace name as text (the translated "Personal" label for `kind: "personal"`, never the stored
  name) and a sub-navigation, and writes the id to `localStorage` `synapse.lastWorkspaceId`.
- `useWorkspace()` returns `{ workspace, role, can(action) }`, where `can(action)` is the shared
  `can(role, action, workspace.kind)`; it throws when used outside the layout.
- The sub-navigation is a `<nav>` with a translated accessible name and the entries Home (`/w/:workspaceId`)
  and Settings (`/w/:workspaceId/settings`); Settings is present only for `kind: "organization"`. The entry
  of the current page has `aria-current="page"`.
- While loading, a translated loading message is shown; a failure other than `404 workspace_not_found`
  (network error, `5xx`) shows a translated error with "Try again"; `synapse.lastWorkspaceId` is not written in
  either case.
- Negative: a signed-out visitor on any `/w/...` page is sent to `/signin?next=<that path>`.

**AC-4: Not-found for workspaces the host cannot access**

- Given `GET /api/workspaces/:workspaceId` answers `404 workspace_not_found` (non-member, unknown id, malformed
  id such as `/w/abc`), when the layout loads, then it shows a translated not-found heading and message and a
  link to `/w`, renders no sub-navigation or page content, and does not write `synapse.lastWorkspaceId`; if
  `synapse.lastWorkspaceId` equals this id, it is removed.
- The same workspace not-found page is shown for `/w/:workspaceId/settings` when the `GET` answers `404`.
- Given a workspace the host belongs to, when they open an unknown path below it (for example
  `/w/:workspaceId/unknown`), then the layout still calls `GET /api/workspaces/:workspaceId`, shows the
  workspace name and sub-navigation, and renders the app's existing page-not-found content (`notFound` keys,
  not the workspace not-found message) in the content area; no entry of the sub-navigation is current.
  Negative: for a workspace the host does not belong to, the workspace not-found page of the first bullet wins.
- Route registration: the layout's child routes are Home (index), `settings` and a catch-all; #24 adds
  `members` as another child, so `/w/:workspaceId/members` is page-not-found until #24 ships.

**AC-5: Home placeholder**

- Given a member on `/w/:workspaceId`, when the page loads, then it shows the workspace name as the `<h1>`, the
  caller's translated role, and a translated empty-state message (presentations arrive with #31). The document
  title includes the workspace name (or "Personal").
- Negative: the placeholder offers no create or edit action for any role; when the workspace answers `404`,
  AC-4's page is shown instead of the placeholder.

### Header switcher

**AC-6: Switcher content**

- Given a signed-in host, when any page renders, then the header shows the `WorkspaceSwitcher` button before
  the user menu; signed-out visitors and the loading session state show no switcher.
- The button's label is the current workspace's name (or "Personal") on `/w/:workspaceId/...` pages, and a
  translated "Workspaces" elsewhere; it has `aria-expanded` and `aria-controls`.
- Opened, the panel lists every workspace of `GET /api/workspaces` (query key `['workspaces']`) in the API order
  (personal first, then by name) as links to `/w/<id>`, each showing the name (personal labelled "Personal")
  and the translated role (Owner, Admin, Editor, Viewer). The current workspace's link has
  `aria-current="page"`; no other link has it. After the list comes a "Create workspace" link to
  `/workspaces/new`.
- While the list loads the panel shows a translated loading message; on failure a translated error with
  "Try again"; "Create workspace" is present in all three states.
- Workspace names are rendered as text (no HTML) and wrap, never truncate: name elements in the switcher
  button, the panel, the layout heading and the settings page use the shared CSS class that sets
  `overflow-wrap: anywhere` (as #22 does). The unit test asserts the full 80-character name is in the DOM
  text and the element has that class; #25's E2E asserts there is no horizontal overflow.

**AC-7: Switcher keyboard and pointer use**

- Given focus on the switcher button, when the host presses Enter or Space, then the panel opens; Tab then moves
  through each workspace link and "Create workspace" in order; Enter on a link navigates to it and closes the
  panel.
- Escape closes the panel and returns focus to the button; a click outside closes it; choosing a workspace
  goes to its home page `/w/<id>`.
- The switcher follows the disclosure pattern of `UserMenu` (button plus panel of links); it does not use
  `role="menu"`.

### Create

**AC-8: Create page `/workspaces/new`**

- Given a signed-in host, when the page loads, then it shows an `<h1>`, a labelled name field with the hint
  "Up to 80 characters" and a submit button; signed-out visitors are sent to `/signin?next=%2Fworkspaces%2Fnew`.
- Given an invalid name, when submitted, then no request is sent, a translated message is shown next to the
  field (linked with `aria-describedby`, announced) and focus moves to the field. Messages per
  `workspaceNameSchema` rule: empty or whitespace only ("Enter a workspace name."), more than 80 code points
  ("Workspace name must be at most 80 characters."), a control character ("Workspace name cannot contain
  control characters.").
- Boundary: length is counted in code points, not UTF-16 units. A name of exactly 80 code points, including
  one that contains a non-BMP character such as an emoji (counted as 1), is valid and sends the request; 81
  code points is rejected. Leading and trailing spaces do not count (the name is trimmed first).
- Given a valid name, when submitted, then exactly one `POST /api/workspaces` with `{ "name": <trimmed> }` is
  sent (double submit does not send a second request); on `201` the `['workspaces']` query is invalidated and
  the app navigates to `/w/<new id>`.
- Negative: `429 rate_limited` shows a translated "You have created many workspaces recently. Try again later."
  form message; `400 validation_failed` with `details` on `name` shows the field message; any other failure
  shows the translated generic message. The typed name is kept after a failure.

### Settings

**AC-9: Settings for the owner: rename**

- Given the owner of an organization workspace on `/w/:workspaceId/settings` (`can('workspace.rename')`), when
  the page loads, then it shows a rename form with the current name prefilled.
- Client validation is the same as AC-8, including the boundary (80 code points with an emoji is accepted and
  sent, 81 is rejected), and sends no request when it fails.
- Given a valid name, when submitted, then one `PATCH /api/workspaces/:workspaceId` with `{ "name": <trimmed> }`
  is sent; on `200` the `['workspace', id]` data is replaced with the response, `['workspaces']` is invalidated
  (the switcher and heading show the new name), and a translated "Workspace renamed." status is announced
  (`role="status"`).
- Negative: `400 validation_failed` on `name` shows the field message; other failures, except those of AC-13,
  show the generic message.

**AC-10: Settings for the owner: transfer ownership**

- Given the owner of an organization workspace (`can('workspace.transfer')`), when the page loads, then
  `GET /api/workspaces/:workspaceId/members` is called (query key `['members', id]`) and a labelled select
  lists every member except the owner, each as "displayName (email)".
- When the workspace has no other member, the section shows a translated "Add a member before you can
  transfer ownership." text and no select or button; while the list loads or fails, the section shows a
  loading message or an error with "Try again".
- Given a member is chosen, when the host presses "Transfer ownership", then a `ConfirmDialog` names the member
  and says the host becomes an admin; Confirm sends one `POST .../transfer` with `{ "userId": <id> }`; Cancel or
  Escape sends nothing.
- On `200`: the `['workspace', id]` data is replaced with the response (role `admin`), `['workspaces']` and
  `['members', id]` are invalidated, the dialog closes, a translated "<name> is now the owner." status is
  announced, and the page shows the read-only view of AC-12.
- Negative: `404 member_not_found` (the member left meanwhile) shows a translated "This person is no longer a
  member." message in the dialog and refetches the members list; other failures, except those of AC-13, show
  the generic message. No transfer is sent without a chosen member.

**AC-11: Settings for the owner: delete**

- Given the owner of an organization workspace (`can('workspace.delete')`), when they press "Delete workspace",
  then a `ConfirmDialog` explains that the workspace, its memberships and pending invitations are deleted
  for everyone, and asks them to type the workspace name in a labelled field.
- Given a typed value that, trimmed, differs from the name in any character including case, when confirmed,
  then no request is sent and a translated "The name does not match. Type it exactly as shown." message is
  shown on the field.
- Given the exact name, when confirmed, then one `DELETE /api/workspaces/:workspaceId` with
  `{ "confirmName": <trimmed value> }` is sent. On `204`: `['workspace', id]` and `['members', id]` are removed
  from the cache, `['workspaces']` is invalidated, `synapse.lastWorkspaceId` is removed if it equals the id, and the
  app navigates with `replace` to `/w`.
- Negative: `400 confirmation_mismatch` (renamed meanwhile) shows the same "does not match" message in plain
  words; other failures, except those of AC-13, show the generic message; the dialog stays open and nothing
  navigates.

**AC-12: Settings for other roles and for personal workspaces**

- Given an admin, editor or viewer of an organization workspace on `/w/:workspaceId/settings`, when the page
  loads, then the name is shown as text (no input), the owner's display name is shown with a translated
  "Only the owner can change these settings." note, no transfer or delete control exists, and no members
  request is sent.
- Given a personal workspace, when any page of it renders, then the sub-navigation has no Settings entry;
  opening `/w/<personal id>/settings` directly navigates with `replace` to `/w/<personal id>`.
- What each role sees is decided by `useWorkspace().can()` with the actions `workspace.rename`,
  `workspace.transfer` and `workspace.delete`, not by comparing role strings.

### Access changes

**AC-13: Role changed or removed meanwhile**

- Given a loaded workspace page, when any workspace call (query or mutation) answers `403` with code `forbidden`
  or `404` with code `workspace_not_found`, then `['workspaces']` and `['workspace', id]` are refetched, any
  open dialog closes, and a translated notice ("Your access to this workspace changed.") is shown in a
  `role="status"` region of the layout until the host navigates to another workspace.
- After the refetch, a `403` case shows the page for the new role (for example AC-12's read-only settings for
  a demoted owner, after a transfer elsewhere); a `404` case shows the not-found page of AC-4 with the notice.
- Negative: other error codes (`403 cannot_modify_owner`, `403 origin_rejected`, `404 member_not_found`,
  `400`, `5xx`) do not trigger the notice or the refetch; the first load of a workspace the host never had
  access to shows AC-4's page without the notice.

### Cross-cutting

**AC-14: Translations and accessibility**

- Every new visible string, accessible name and document title is a key in `apps/web/src/i18n/en.ts`; the
  existing pseudo-locale test renders the new pages and the switcher with no untranslated text.
- Every new page has one `<h1>` and a document title; form fields have labels; errors are announced and tied to
  their field; dialogs use `ConfirmDialog` (focus trapped, Escape cancels, focus returns to the opener).
- All new controls are reachable and operable with the keyboard with a visible focus indicator, in the light
  and dark themes.

**AC-15: Narrow screens**

- Given a 320 CSS px wide viewport, when the header with the switcher (open and closed), the `/w/:workspaceId`
  page, the create page, the settings page (owner and read-only, with the dialogs open) and the not-found page
  are shown with an 80-character workspace name, then no page scrolls horizontally and no text is clipped
  without a way to read it. Verified by #25's Playwright run at phone width (ASSUMPTION-6; the pages and states
  for #25 are listed under Discovered Requirements).

## Codebase Findings (checked against `0b1b436`)

No approved criterion conflicts with the code. The contract the AC consume matches the server and
`@synapse/shared`:

- `GET /api/workspaces/:workspaceId`, `PATCH` and `POST .../transfer` answer `WorkspaceResponse`
  (`{ workspace: WorkspaceSummary }` with `id`, `name`, `kind`, `role`, `memberCount`, `owner { id, displayName }`,
  `createdAt`); `transfer` returns the caller's view, so `role` is `admin` (AC-10).
- `DELETE /api/workspaces/:workspaceId` takes `{ confirmName }` and compares it exactly (case and spaces count),
  answering `400 confirmation_mismatch` or `204` (AC-11).
- `requireWorkspace` answers `404 workspace_not_found` for a non-member, unknown or malformed id, then
  `403 forbidden` (AC-4, AC-13). `transfer` answers `404 member_not_found` for a non-member target.
- `POST /api/workspaces` raises `429 rate_limited` (`workspace-routes.ts`) (AC-8).
- `GET .../members` answers `{ members: MemberSummary[] }` with `userId`, `displayName`, `email`, `role` (AC-10).
- `can()`, `workspaceNameSchema` (trim, 1 to 80 code points, no `\p{Cc}`) and `WORKSPACE_NAME_MAX_LENGTH` are
  exported from `@synapse/shared`. The schema's own messages differ from AC-8's wording; the client maps each
  rule to its own `en.ts` key (server and schema message texts are never displayed).
- `DEFAULT_DESTINATION` is `'/'` in `apps/web/src/services/navigation.ts` (comment already says story 23 changes
  it); `SignInPage`, `RedirectIfSignedIn` and `VerifyEmailPage` all go through it.
- `useFormSubmit` already maps `429` and `validation_failed` details via `fieldFallbacks`; `ConfirmDialog` takes
  fields as children and is controlled by `open`, so AC-13 can close it by setting `open` to `false`.
- `endSessionWhenUnauthenticated` (`services/session.ts`) is the existing `401` handling.
- There is no shared `overflow-wrap: anywhere` class yet: `body` sets it globally and #22 uses the component
  class `.account-delete__workspace-name` (see ASSUMPTION-9).
- `QUERY_KEYS` (`constants/queryKeys.ts`) holds only `me` and `deletionCheck`; the new keys belong there.
- #22's account page already links blocking workspaces to `/w/<id>/settings`; this story makes those links resolve.

### Existing tests this story must adapt

Unit tests (`apps/web`), every one asserting the old default destination `/`:

| File | Lines (at `0b1b436`) | Change |
| --- | --- | --- |
| `services/navigation.test.ts` | new case | Assert `DEFAULT_DESTINATION` is `/w`; existing cases pass unchanged (they compare to the constant). |
| `pages/SignInPage.test.tsx` | 96, 109, 136, 177, 525, 578 | Expect `/w`. Mock `GET /api/workspaces` (pending, or assert the final `/w/<personal id>`), else `/w` may redirect before `waitFor` sees it. |
| `pages/SignUpPage.test.tsx` | 80 | Expect `/w` (signed-in redirect). |
| `pages/VerifyEmailPage.test.tsx` | 93, 111, 138, 165 | Expect `/w`; line 113 `historyAction` stays `REPLACE`. |

Unchanged on purpose (keep passing): `HeaderAuth.test.tsx` sign-out lands on `/` (lines 184, 235: sign-out is not
a sign-in destination), `Layout.test.tsx` brand link `/`, `NotFoundPage.test.tsx` and `ErrorPage.test.tsx` home
link `/`, `AccountPage.test.tsx` deletion to `/`. `pseudo.test.tsx` "signed-in menu" still expects only
`text: Ada` untranslated: the closed switcher shows the translated "Workspaces".

E2E (`e2e/`): only `account.spec.ts` renders a signed-in header.

| Spec | Impact | Change |
| --- | --- | --- |
| `account.spec.ts` "has a logical Tab order with visible focus" | The switcher button is a new header stop before `Ada`. | Insert `'Workspaces'` between `...COMMON_STOPS` and `'Ada'` in `ACCOUNT_TAB_STOPS`. |
| `account.spec.ts` `signInAsAda` | Mocks only `/api/me` and the deletion check. If the switcher fetched `GET /api/workspaces` on render, the real server would answer `401` and end the session. | With ASSUMPTION-1 (fetch on first open) no change; otherwise add a `**/api/workspaces` mock. |
| `account.spec.ts` layout at 320 px, long display name, tap targets | The header now holds the switcher next to a 50-character user-menu name. | Keep passing: switcher button at least 44 x 44 px; header wraps without horizontal overflow. |
| `account.spec.ts` axe tests | The switcher is now in the scanned header. | Keep passing (no serious or critical violation in all theme states). |

`smoke`, `journeys`, `theme`, `csp`, `layout`, `accessibility` specs are signed-out only and do not change.

## BDD Acceptance Test Scenarios

```gherkin
Feature: Workspace shell, switcher and settings

  Background:
    Given the host "Ada" is signed in
    And GET /api/workspaces answers her personal workspace "P" and the organization workspace "Acme" where she is owner

  # AC-1
  Scenario: Sign-in without next lands on /w
    Given Ada is signed out on "/signin"
    When she signs in successfully
    Then the app replaces the location with "/w"

  Scenario: Sign-in with an unsafe next lands on /w
    Given Ada is signed out on "/signin?next=https%3A%2F%2Fevil.example%2F"
    When she signs in successfully
    Then the app replaces the location with "/w"

  Scenario: A safe next still wins
    Given Ada is signed out on "/signin?next=%2Faccount"
    When she signs in successfully
    Then the app navigates to "/account"

  Scenario: Signed-in host opening sign-up is sent to /w
    When Ada opens "/signup"
    Then RedirectIfSignedIn replaces the location with "/w"

  Scenario: Verification sends the host to /w
    When "/verify-email" confirms Ada's session
    Then the app replaces the location with "/w"

  # AC-2
  Scenario: /w opens the last-used workspace
    Given localStorage "synapse.lastWorkspaceId" holds the id of "Acme"
    When Ada opens "/w"
    Then the app replaces the location with "/w/<Acme id>"

  Scenario Outline: /w falls back to the personal workspace
    Given localStorage "synapse.lastWorkspaceId" is <value>
    When Ada opens "/w"
    Then the app replaces the location with "/w/<P id>"

    Examples:
      | value                                   |
      | missing                                 |
      | a UUID not in her list                  |
      | "not-a-uuid"                            |

  Scenario: /w list fails
    Given GET /api/workspaces answers 500
    When Ada opens "/w"
    Then a translated error with "Try again" is shown
    And the location stays "/w"
    When she presses "Try again" and the list now answers 200
    Then the app navigates to a workspace

  Scenario: Visitor on /w
    Given a signed-out visitor
    When they open "/w"
    Then they are sent to "/signin?next=%2Fw"

  # AC-3
  Scenario: Layout loads the workspace once and remembers it
    When Ada opens "/w/<Acme id>"
    Then GET /api/workspaces/<Acme id> is called once
    And the layout shows "Acme" and a navigation with Home and Settings
    And Home has aria-current "page"
    And localStorage "synapse.lastWorkspaceId" is "<Acme id>"

  Scenario: Personal workspace shows the translated label
    When Ada opens "/w/<P id>"
    Then the layout shows "Personal", never the stored name
    And the navigation has no Settings entry

  Scenario: Layout load fails
    Given GET /api/workspaces/<Acme id> answers 503
    When Ada opens "/w/<Acme id>"
    Then a translated error with "Try again" is shown
    And localStorage "synapse.lastWorkspaceId" is not written

  Scenario: useWorkspace outside the layout
    When a component calls useWorkspace() outside WorkspaceLayout
    Then it throws

  # AC-4
  Scenario Outline: Workspace not found
    Given GET /api/workspaces/<id> answers 404 workspace_not_found
    And localStorage "synapse.lastWorkspaceId" is "<id>"
    When Ada opens "<path>"
    Then the workspace not-found heading, message and a link to "/w" are shown
    And no sub-navigation or page content is rendered
    And localStorage "synapse.lastWorkspaceId" is removed

    Examples:
      | path                   |
      | /w/<id>                |
      | /w/<id>/settings       |
      | /w/abc                 |

  Scenario: Unknown path below a workspace she belongs to
    When Ada opens "/w/<Acme id>/unknown"
    Then the layout shows "Acme" and the sub-navigation with no current entry
    And the content shows the "Page not found" content from the notFound keys

  Scenario: Unknown path below a workspace she does not belong to
    Given GET /api/workspaces/<id> answers 404 workspace_not_found
    When Ada opens "/w/<id>/members"
    Then the workspace not-found page is shown

  # AC-5
  Scenario: Home placeholder
    When Ada opens "/w/<Acme id>"
    Then the h1 is "Acme", her role "Owner" and the empty-state message are shown
    And the document title includes "Acme"
    And no create or edit action is offered

  # AC-6
  Scenario: Switcher button label
    When Ada is on "/account"
    Then the header shows a "Workspaces" button before the user menu
    When Ada is on "/w/<Acme id>/settings"
    Then the switcher button label is "Acme"

  Scenario: Switcher hidden for visitors and while loading the session
    Given the session is loading or the visitor is signed out
    Then the header shows no switcher

  Scenario: Switcher panel lists workspaces
    Given Ada is on "/w/<Acme id>"
    When she opens the switcher
    Then the panel lists "Personal" (Owner) then "Acme" (Owner) as links to "/w/<id>"
    And only the "Acme" link has aria-current "page"
    And a "Create workspace" link to "/workspaces/new" follows the list

  Scenario: Switcher list fails
    Given GET /api/workspaces answers 500
    When Ada opens the switcher
    Then a translated error with "Try again" and the "Create workspace" link are shown

  Scenario: An 80-character name wraps
    Given a workspace named with 80 characters
    When it appears in the switcher button, the panel, the layout heading and the settings page
    Then the full name is in the DOM text and each name element has the shared wrap class

  # AC-7
  Scenario: Keyboard use of the switcher
    Given focus on the switcher button
    When Ada presses Enter
    Then the panel opens
    And Tab moves through each workspace link then "Create workspace"
    When she presses Enter on "Acme"
    Then the app navigates to "/w/<Acme id>" and the panel closes

  Scenario: Escape and click outside close the switcher
    Given the switcher panel is open
    When Ada presses Escape
    Then the panel closes and focus returns to the button
    And the switcher has no element with role "menu"

  # AC-8
  Scenario: Create a workspace
    Given Ada is on "/workspaces/new"
    When she submits "  Acme 2  "
    Then exactly one POST /api/workspaces with {"name":"Acme 2"} is sent
    And on 201 the app navigates to "/w/<new id>"

  Scenario Outline: Create with an invalid name
    When Ada submits <name>
    Then no request is sent
    And "<message>" is shown next to the field and focus is on the field

    Examples:
      | name                       | message                                         |
      | "   "                      | Enter a workspace name.                         |
      | 81 code points             | Workspace name must be at most 80 characters.   |
      | a name with a tab inside   | Workspace name cannot contain control characters. |

  Scenario: 80 code points with an emoji are accepted
    When Ada submits 79 letters followed by one emoji
    Then one POST /api/workspaces is sent

  Scenario: Create is rate limited
    Given POST /api/workspaces answers 429 rate_limited
    When Ada submits "Acme 2"
    Then "You have created many workspaces recently. Try again later." is shown
    And the field still holds "Acme 2"

  Scenario: Visitor on the create page
    Given a signed-out visitor
    When they open "/workspaces/new"
    Then they are sent to "/signin?next=%2Fworkspaces%2Fnew"

  # AC-9
  Scenario: Owner renames the workspace
    Given Ada owns "Acme" and is on its settings page
    When she submits the name "Acme Labs"
    Then one PATCH /api/workspaces/<Acme id> with {"name":"Acme Labs"} is sent
    And on 200 the heading and the switcher show "Acme Labs"
    And the status "Workspace renamed." is announced

  Scenario: Rename fails with 500
    Given PATCH answers 500
    When Ada submits a valid name
    Then the generic message is shown and no status is announced

  # AC-10
  Scenario: Owner transfers ownership
    Given "Acme" has the member "Bob (bob@example.com)"
    When Ada chooses Bob, presses "Transfer ownership" and confirms
    Then one POST /api/workspaces/<Acme id>/transfer with {"userId":"<Bob id>"} is sent
    And on 200 "Bob is now the owner." is announced and the read-only view is shown

  Scenario: No other member
    Given "Acme" has no member besides Ada
    Then the transfer section shows "Add a member before you can transfer ownership." and no select or button

  Scenario: Chosen member left meanwhile
    Given the transfer answers 404 member_not_found
    When Ada confirms the transfer
    Then "This person is no longer a member." is shown in the dialog
    And GET /api/workspaces/<Acme id>/members is called again

  Scenario: Cancel the transfer
    When Ada presses Escape in the transfer dialog
    Then no transfer request is sent

  # AC-11
  Scenario: Owner deletes the workspace
    Given lastWorkspaceId is "<Acme id>"
    When Ada presses "Delete workspace", types "Acme" and confirms
    Then one DELETE /api/workspaces/<Acme id> with {"confirmName":"Acme"} is sent
    And on 204 lastWorkspaceId is removed and the app replaces the location with "/w"

  Scenario: Typed name does not match
    When Ada types "acme" and confirms
    Then no request is sent
    And "The name does not match. Type it exactly as shown." is shown on the field

  Scenario: Renamed meanwhile
    Given DELETE answers 400 confirmation_mismatch
    When Ada confirms with "Acme"
    Then the "does not match" message is shown and the dialog stays open

  # AC-12
  Scenario Outline: Read-only settings for other roles
    Given Ada is <role> of "Acme"
    When she opens "/w/<Acme id>/settings"
    Then the name is shown as text, the owner's display name and "Only the owner can change these settings." are shown
    And no rename, transfer or delete control exists
    And no members request is sent

    Examples:
      | role   |
      | admin  |
      | editor |
      | viewer |

  Scenario: Personal settings redirect
    When Ada opens "/w/<P id>/settings"
    Then the app replaces the location with "/w/<P id>"

  # AC-13
  Scenario: Demoted while on settings
    Given Ada is on the settings of "Acme" as owner
    When PATCH /api/workspaces/<Acme id> answers 403 forbidden
    Then GET /api/workspaces and GET /api/workspaces/<Acme id> are refetched
    And "Your access to this workspace changed." is shown in a status region
    And after the refetch with role admin the read-only settings are shown

  Scenario: Removed while a dialog is open
    Given the delete dialog is open
    When a workspace call answers 404 workspace_not_found
    Then the dialog closes and the not-found page is shown with the notice

  Scenario: Other errors do not trigger the notice
    When a workspace call answers 403 cannot_modify_owner, 404 member_not_found, 400 or 503
    Then no refetch happens and no access notice is shown

  # AC-14
  Scenario: Pseudo-locale coverage
    Given the pseudo locale
    When the new pages and the open switcher render
    Then every text, aria-label and title is wrapped, except workspace and person names
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | Frontend-only story; server routes and `can()` are covered by #19 to #21. |
| **Unit Tests (Frontend)** | Required | Every AC-1 to AC-14 behaviour with Vitest, Testing Library and mocked `fetch` (`installFetch`); see details below. |
| **API Integration Tests** | Not Applicable | No server change; contract shapes come from `@synapse/shared` and are mocked. |
| **E2E / Playwright Tests** | Required (adapt existing only) | Adapt `e2e/account.spec.ts` (Tab stops; mock if the switcher fetches eagerly) and keep the 320 px, tap-target and axe checks green. New journeys and the 320 px checks of AC-15 belong to #25. |
| **Accessibility (WCAG 2.1 AA)** | Required | Unit: labels, `aria-describedby`, `role="status"`, `aria-current`, `aria-expanded`/`aria-controls`, one `<h1>`, dialog focus; E2E: existing account axe checks with the switcher in the header. |
| **Translations / i18n** | Required | Unit: extend `i18n/pseudo.test.tsx` with `/w/:id`, settings (owner and read-only), create, not-found and the open switcher. |
| **Role-Based / Authorization** | Required | Unit: settings per role via `can()` (owner vs admin, editor, viewer; personal); AC-13 `403`/`404` handling; `RequireAuth` redirects. |
| **Security (OWASP)** | Required | Unit: names rendered as text (an HTML-like name shows literally), `lastWorkspaceId` not trusted (non-UUID, not in list), server `message` never shown, no `next` open redirect regressions. |

### Unit Tests (Frontend) — Required

- **What**: `navigation.test.ts` (`DEFAULT_DESTINATION` is `/w`); `/w` redirect (last-used, each fallback, loading,
  error and retry, visitor); `WorkspaceLayout` (one `GET`, name or "Personal", sub-navigation and
  `aria-current`, `localStorage` write only on `200`, loading and error, `404` not-found and key removal,
  unknown child path, `useWorkspace()` throwing outside); Home placeholder (h1, role, empty state, title, no
  actions); `WorkspaceSwitcher` (hidden signed out and while loading, label per route, order, roles,
  `aria-current`, loading and error with Create link, 80-character name with the wrap class, Enter and Space,
  Tab order, Escape focus return, click outside, no `role="menu"`); create page (each rule, 80 and 81 code
  points with an emoji, trimming, double submit, `201` invalidation and navigation, `429`, `400` on `name`,
  generic, value kept); settings rename, transfer (members filtered, no-member text, dialog, `200`,
  `404 member_not_found`, Cancel and Escape), delete (mismatch including case, trimmed `confirmName`, `204`
  cache removal and navigation, `400 confirmation_mismatch`); read-only view per role with no members
  request; personal settings redirect; AC-13 trigger and non-trigger codes.
- **Why**: AC-1 to AC-14 are all client behaviour; unit tests are the only automated level this story adds.
- **Watch out for**: adapt the tests listed under "Existing tests this story must adapt" in the same change.
  After a sign-in a test that waits for `/w` must keep `GET /api/workspaces` pending (or assert the final
  `/w/<id>`), because `/w` replaces itself quickly. `installFetch` rejects unmatched requests, which shows up
  as an error state, not a test failure: assert request counts with `requestsTo`. Clear `localStorage`
  between tests. Use UUIDs in fixtures (the `/w` check rejects non-UUIDs, the responses are strict Zod
  objects). Assert "called once" for AC-3 while the switcher shows the same workspace's name (share
  `['workspace', id]`).

### E2E / Playwright Tests — Required (adapt existing only)

- **What**: in `e2e/account.spec.ts` add `'Workspaces'` before `'Ada'` in `ACCOUNT_TAB_STOPS`; add a
  `**/api/workspaces` route mock in `signInAsAda` if the switcher requests the list before it is opened.
  Run the existing suite (`--scope impacted`/`created` per the runner) and keep the account page's 320 px
  overflow, 44 px tap-target and axe checks passing with the switcher present.
- **Why**: AC-6 adds a control to the signed-in header, which the existing signed-in spec walks and measures.
  AC-15 and the new journeys are verified by #25 (see Discovered Requirements); keyboard use of the new pages
  is covered by unit tests here (AC-7, AC-14) and by #25 end to end.
- **Watch out for**: an unmocked workspace request in E2E reaches the real server without a session, answers
  `401`, and the existing `401` handling ends the mocked session; the 50-character display name plus the
  switcher must wrap in the header at 320 px; WebKit skips links on Tab (the Tab-order test is Chromium only).

### Accessibility — Required

- **What**: unit assertions on roles, names and states listed above; the switcher is a disclosure (button
  plus links, no `role="menu"`); dialogs via `ConfirmDialog`; visible focus in light and dark themes is kept by
  using the existing button, link and field classes, and checked by the existing account E2E axe and focus
  tests for the header.
- **Why**: AC-3, AC-6, AC-7, AC-8, AC-10, AC-11, AC-14.
- **Watch out for**: a `role="status"` region must exist before its text changes to be announced; the settings
  page can hold two status messages (rename and access notice), keep them in separate regions.

### Translations / i18n — Required

- **What**: all strings, role names ("Owner", "Admin", "Editor", "Viewer"), "Personal", accessible names and
  document titles in `en.ts`; the pseudo-locale test renders the new pages and the open switcher.
- **Why**: AC-14 and the notation paragraph.
- **Watch out for**: workspace names, display names and emails are user data and stay unwrapped in the pseudo
  test, like `text: Ada` today; interpolate names with i18next (`{{name}}`), not string concatenation.

### Role-Based / Authorization — Required

- **What**: owner sees rename, transfer and delete; admin, editor and viewer see the read-only view with no
  members request; personal hides Settings and redirects; decisions use `useWorkspace().can()`; AC-13 refetch
  shows the page for the new role.
- **Why**: AC-9 to AC-13. The server enforces the rules (#19 to #21); the client only hides controls.
- **Watch out for**: do not compare role strings; the role comes from `GET /api/workspaces/:id`, not the list.

### Security (OWASP) — Required

- **What**: names rendered through React text nodes (test a name such as `<img src=x onerror=alert(1)>` shows
  literally); `lastWorkspaceId` validated as a UUID present in the list; server `message` never shown;
  `safeNextPath` still rejects unsafe `next` with the new default.
- **Why**: AC-2, AC-6, AC-1, the notation paragraph.
- **Watch out for**: no `dangerouslySetInnerHTML`; build `/w/<id>` links only from ids in API responses.

## UI Decision Matrix

| Data | Present | Empty / missing | Loading | Error |
| --- | --- | --- | --- | --- |
| Workspace list on `/w` | Redirect to last-used or personal | No personal workspace: error state (ASSUMPTION-5) | Loading message | Error with "Try again", no navigation |
| Workspace in layout | Name or "Personal", sub-navigation | n/a | Loading message | `404`: workspace not-found; other: error with "Try again" |
| Switcher label | Workspace name or "Personal" | Not on a workspace page: "Workspaces" | "Workspaces" (ASSUMPTION-2) | "Workspaces" (ASSUMPTION-2) |
| Switcher panel list | Links with role | Not possible (personal always exists) | Loading message + Create | Error with "Try again" + Create |
| Members for transfer | Select of non-owners | "Add a member before you can transfer ownership." | Loading message | Error with "Try again" |
| Owner name on read-only settings | Display name | Empty display name: translated fallback (ASSUMPTION-10) | n/a | n/a |

## Assumptions

- **ASSUMPTION-1** (gap: AC-6 does not say when the list loads): the switcher requests `GET /api/workspaces`
  when its panel first opens, and reuses the `['workspaces']` cache that `/w` fills. This keeps signed-in
  pages without a workspace call and keeps `e2e/account.spec.ts` mocks valid. A closed switcher needs no list
  (the label comes from `['workspace', id]` or is "Workspaces").
- **ASSUMPTION-2** (gap: switcher label on a workspace page while its `GET` loads, fails or answers `404`): the
  label is "Workspaces" until the workspace has loaded; the switcher reads the same `['workspace', id]` query
  as the layout, so AC-3's "called once" holds.
- **ASSUMPTION-3** (gap: `401` on workspace calls is not in the AC): a `401` on any workspace query or mutation
  goes through the existing `endSessionWhenUnauthenticated`, so `RequireAuth` sends the host to sign-in; it
  does not show the AC-13 notice.
- **ASSUMPTION-4** (gap: `localStorage` unavailable or throwing, for example storage disabled): read and write
  failures are ignored and treated as a missing key; `/w` then opens the personal workspace.
- **ASSUMPTION-5** (gap: a list without a personal workspace, which #19's `ensurePersonalWorkspace` prevents):
  `/w` shows the same translated error with "Try again" and does not navigate.
- **ASSUMPTION-6** (from AC-15): the 320 px verification is done by #25's Playwright run; this story keeps the
  layout CSS wrap-safe and keeps the existing account-page 320 px checks green.
- **ASSUMPTION-7** (gap: document titles): titles follow the existing pattern `<page> - Synapse`, for example
  `Acme - Synapse`, `Settings - Acme - Synapse`, `Create workspace - Synapse`; the workspace not-found page has
  its own translated title.
- **ASSUMPTION-8** (gap: field message for a server `400 validation_failed` on `name`, AC-8 and AC-9): a
  translated `fieldFallbacks` message for `name` through the existing `useFormSubmit` (for example "Check the
  workspace name."); the server's detail text is not shown.
- **ASSUMPTION-9** (gap: "the shared CSS class ... as #22 does"): no shared class exists yet; this story adds
  one in `apps/web/src/styles/global.css` (for example `.text-wrap-anywhere` with `overflow-wrap: anywhere`) and
  uses it on every workspace-name element; #22's `.account-delete__workspace-name` may keep its own rule.
- **ASSUMPTION-10** (gap: empty owner display name on the read-only view): show a translated fallback such as
  "the owner", consistent with the user menu's "Account" fallback.
- **ASSUMPTION-11** (gap: transfer without a choice, AC-10): the select starts with a translated placeholder
  option and no member chosen; pressing "Transfer ownership" without a choice shows a translated field message
  ("Choose a member.") tied to the select and opens no dialog.
- **ASSUMPTION-12** (gap: notice lifetime, AC-13): the access notice lives in the layout keyed by
  `workspaceId`; moving between Home and Settings of the same workspace keeps it, opening another workspace
  clears it.
- **ASSUMPTION-13** (gap: personal settings redirect timing, AC-12): the redirect happens after the
  `GET /api/workspaces/:id` answers with `kind: "personal"`; while it loads the layout's loading message shows.
- **ASSUMPTION-14** (gap: `aria-current` while on settings, AC-6): on any `/w/<id>/...` page, including settings
  and an unknown child path, the switcher link of that workspace has `aria-current="page"`, as AC-6 states.
- **ASSUMPTION-15**: the brand link, sign-out (`/`) and account-deletion (`/`) destinations do not change; only
  sign-in, `RedirectIfSignedIn` and verification use `/w`.
- **ASSUMPTION-16**: the new query keys (`['workspaces']`, `['workspace', id]`, `['members', id]`) are added to
  `QUERY_KEYS`; sign-out's existing `queryClient.clear()` drops them.

## Open Questions

None blocking. The Non-blocking gaps are answered by ASSUMPTION-1 to ASSUMPTION-16 above.

## Discovered Requirements

- **For #25 (E2E journeys, from AC-15)**: at 320 x 640 px with an 80-character workspace name, assert no
  horizontal overflow and no clipped text for the header with the switcher closed and open, `/w/:workspaceId`,
  `/workspaces/new` (with a validation error), the owner settings page with the transfer and delete dialogs
  open, the read-only settings page, and the workspace not-found page; plus a keyboard-only journey through the
  switcher, create and settings, and axe checks of those pages in the theme states.
- **For #25**: a journey that signs in for real and lands on `/w/<personal id>`, then on the last-used workspace
  after a second sign-in.
- **Follow-up (optional)**: move #22's `.account-delete__workspace-name` wrap rule onto the shared class from
  ASSUMPTION-9.
