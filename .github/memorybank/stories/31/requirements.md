# Requirements: #31 Web presentation library and archive

**Story**: [#31](https://github.com/sthirion/synapse/issues/31) | **Scope**: `[frontend]` | **Effort**: M
**Mode**: approved AC. The acceptance criteria below are copied verbatim from `context.md`; do not change them.
**Depends on**: #23, #26, #27 and #30, all merged. **Related**: #32 (editor page, built next), #33 (editor
journeys), #40 (adds "Present" later; out of scope).

## Codebase Check

Every approved criterion was compared with the code on this branch. No criterion conflicts with it.

- **Shared contract**: `presentationSummary`, `presentationListResponse`, `presentationDetailResponse`,
  `presentationSummaryResponse`, `copyPresentationResponse`, `presentationTitleSchema`, `presentationSorts` and
  `versionConflictMeta` are exported by `@synapse/shared`. Every AC-14 code is in `ApiErrorCode`, and
  `ApiErrorDetail` has the optional `meta`.
- **Routes** (`apps/server/src/presentations/presentation-routes.ts`): paths, bodies and statuses match the AC.
  `If-Match` accepts a bare number; a bad one is `400` with detail path `If-Match`. Archive and restore are
  idempotent. Copy checks the target (`404 workspace_not_found`, `403 forbidden`) with the same codes as the guard
  of the source workspace.
- **Stale cursor**: only `sort=title` answers `400` when the cursor row was deleted; `updated` and `created`
  cursors hold their own timestamp and keep working. AC-4 gives the deleted row only as an example.
- **Layout**: `WorkspaceLayout` provides `useWorkspace()` and `useWorkspaceAccess()` (`epoch`, `report`), and renders
  the workspace name above the navigation on every page.
- **Reusable pieces**: `ConfirmDialog` (always `danger` today), `SubmitButton` (`variant` primary or danger),
  `WorkspaceSwitcher` (disclosure pattern), `MembersPage` (`h1` focus and `key={access.epoch}`),
  `reportAccessChangeOnce`, `useWorkspaceList({ fresh })`, `useWorkspaceLabel`, `MessageKey` in
  `services/validation.ts`.

## Acceptance Criteria

"Host" is a signed-in member of the workspace in the URL. "Can edit" means `useWorkspace().can('content.edit')`
is true (owner, admin, editor, and the owner of a personal workspace). The server routes, schemas and error codes
are those of #26, #27 and #30 as refined. Every string is in `i18n/en.ts`; every request and response shape is
parsed with its `@synapse/shared` schema.

**AC-1: Routes and navigation**

- Given a host, when they open `/w/:workspaceId`, then `LibraryPage` shows the workspace's active presentations
  (it replaces `WorkspaceHomePage` and its `workspace.home.*` strings); the document title is
  `Library - <workspace label> - Synapse` and the `h1` is "Presentations".
- Given a host, when they open `/w/:workspaceId/archive`, then `ArchivePage` shows the archived presentations;
  the document title is `Archive - <workspace label> - Synapse` and the `h1` is "Archive".
- Given the workspace navigation, when it renders, then the first link reads "Library" (was "Home") and an
  "Archive" link follows it, for every role and both workspace kinds; the current page link has
  `aria-current="page"`.
- Given a card, when its title is activated, then the host goes to `/w/:workspaceId/p/:presentationId` (the
  editor route; the page itself belongs to #32).
- Negative: given a non-member, unknown or malformed workspace id, then the existing `WorkspaceNotFound` view
  shows and no presentation request is sent.

**AC-2: Library list**

- Given a workspace with presentations, when the library loads, then it requests
  `GET /api/workspaces/:workspaceId/presentations?sort=updated` (no `archived`, `q` or `cursor`) and shows one
  card per summary, in the server's order, each with: the title as a link, the slide count ("1 slide",
  "12 slides"), and "Edited <relative time> by <display name>"; when `updatedBy` is `null` the line reads
  "Edited <relative time> by a former member". The relative time is in a `<time>` element whose `dateTime` is
  `updatedAt` and whose accessible text includes the absolute date and time.
- Given the request is in flight, then a status "Loading presentations..." (`role="status"`) shows instead of the
  list.
- Given a title of 120 code points without spaces, or with HTML-like text such as `<b>x</b>`, then it is shown as
  plain text and wraps inside the card.
- Negative: given the list request fails with a network error, `5xx`, an unparseable body or any other status not
  named below (for example a first-page `400 validation_failed`), then "We could not load the presentations."
  shows with a "Try again" button that repeats the request; the toolbar stays usable.
- Negative: given `401`, then the session ends and `RequireAuth` sends the host to sign-in (existing pattern);
  given `403 forbidden` or `404 workspace_not_found`, then it is reported once through `useWorkspaceAccess().report`
  and no error message of the page is added.

**AC-3: Search and sort**

- Given the search box (labelled "Search presentations"), when the host types, then one request is sent 300 ms
  after the last keystroke with `q` set to the trimmed text; the results replace the list. Clearing the box (or
  only spaces) lists all presentations again without `q`.
- Given the sort select (labelled "Sort by") with "Last edited" (default, `updated`), "Created" (`created`) and
  "Title (A to Z)" (`title`), when the host changes it, then the list is requested again from the first page with
  that `sort` and the current `q`.
- Given a search or sort, when it is applied, then `q` and `sort` are kept in the page URL (`?q=&sort=`, replacing
  the current history entry, not pushing one), so a reload, or returning from the editor with Back, shows the same
  list; `sort=updated` and an empty `q` are left out of the URL.
- Given results, when they arrive, then a polite status announces "<n> presentations found" (or "No presentations
  found") for a search; a sort change announces nothing extra.
- Negative: given text over 120 code points, then no request is sent and the box shows "Search up to 120
  characters." (linked with `aria-describedby`); the previous results stay.
- Negative: given an invalid `sort` or `q` in the URL (for example `?sort=size`), then the page uses the default
  sort and drops the invalid value from the URL instead of sending it.

**AC-4: Paging**

- Given a response with a non-null `nextCursor`, then a "Load more" button shows below the cards; activating it
  requests the next page with that `cursor` (and the same `q`, `sort`), appends the 50 or fewer new cards, shows
  "Loading..." on the busy button, and moves focus to the first new card's title link.
- Given `nextCursor: null`, then no "Load more" button shows.
- Negative: given "Load more" answers `400 validation_failed` (for example the cursor row was deleted), then the
  list is requested again from the first page, a polite status says "The list changed, so it was loaded again
  from the start.", and focus moves to the `h1`.
- Negative: given "Load more" fails with a network error or `5xx`, then the loaded cards stay, the message "We
  could not load more presentations." shows next to the button, and the button tries again.

**AC-5: Empty states**

- Given a workspace with no active presentations and no search, when the library loads and the host can edit,
  then it shows "There are no presentations here yet." and a "Create your first presentation" button (same
  action as AC-6); a viewer sees only the sentence.
- Given a search with no result, then it shows "No presentations match "<q>"." and a "Clear search" button that
  empties the box, lists all presentations and moves focus to the search box.
- Given an archive with no archived presentations, then it shows "The archive is empty."
- Negative: given the list request failed, then no empty state shows (AC-2 error state only).

**AC-6: Create**

- Given a host who can edit, when they choose "New presentation", then `POST .../presentations` is sent with `{}`,
  the button shows "Creating..." and cannot be activated again, and on `201` the host lands on
  `/w/:workspaceId/p/<new id>`; the new presentation's detail is put in the query cache under its detail key and
  the library lists are invalidated.
- Negative: given `409 presentation_limit_reached`, then the host stays on the library and an alert shows the
  AC-14 message; given `403 forbidden` or `404 workspace_not_found`, then it is reported (AC-2) and nothing else
  shows; given a network error or `5xx`, then the AC-14 generic message shows and the button works again.

**AC-7: Rename**

- Given a card's "Rename" action, when it is chosen, then a dialog "Rename presentation" opens with a "Title"
  field holding the current title, selected and focused, with the hint "Up to 120 characters".
- Given a valid title, when the host saves, then `PATCH .../presentations/:presentationId` is sent with
  `If-Match: <version of that summary in the current list data>` and `{ title }`; on `200` the dialog closes,
  the card shows the new title, the lists are invalidated, focus returns to the card's actions button and a
  polite status says "Presentation renamed.".
- Negative: given a title that `presentationTitleSchema` refuses, then no request is sent and the field shows
  "Enter a title." (empty or only spaces), "Title must be at most 120 characters." or "Title cannot contain
  control characters."; a server `400 validation_failed` whose detail path is `title` shows "Check the title.";
  a `400` with any other detail path (for example `If-Match`) shows the generic message.
- Negative: given `409 version_conflict`, then the dialog stays open with the typed title and shows "Someone
  changed this presentation meanwhile. Check the title and save again."; the dialog keeps
  `details[0].meta.currentVersion` (`versionConflictMeta`, #27 AC-8) and the next save sends it as `If-Match`,
  whether or not the presentation is still in the refreshed list (for example renamed so it no longer matches
  `q`); the lists are invalidated. When the conflict body has no parseable meta, the next save uses the version
  in the refreshed list data, and if the summary is no longer there, the generic message shows and the save is
  not sent. Given `404 presentation_not_found`, then the dialog closes, the list is refreshed and
  "This presentation no longer exists." is announced.

**AC-8: Duplicate**

- Given a card's "Duplicate" action, when it is chosen, then `POST .../presentations/:presentationId/duplicate`
  is sent with no body; on `201` the lists are invalidated, the new card ("Copy of ...") appears per the current
  sort, and a polite status says ""<new title>" created.". Focus stays on the actions button of the original
  card.
- Given a request in flight, then the action cannot be started again for that card.
- Negative: given `429 rate_limited`, `409 presentation_limit_reached`, `404 presentation_not_found` (list
  refreshed), or a network error or `5xx`, then the matching AC-14 message is announced as an alert and nothing
  else changes.

**AC-9: Copy to another workspace**

- Given a card's "Copy to workspace" action, when it is chosen, then a dialog "Copy to another workspace" opens
  and loads `GET /api/workspaces` (fresh), listing as radio options only the workspaces, other than the current
  one, for which `can(workspace.role, 'content.edit', workspace.kind)` is true, each with its label and role;
  nothing is preselected.
- Given a target is chosen, when the host confirms "Copy", then `POST .../presentations/:presentationId/copy`
  is sent with `{ targetWorkspaceId }`; on `201` the dialog closes, focus returns to the card's actions button,
  the target workspace's library queries are invalidated, and a polite status says "Copied to <workspace>." with
  a link "Open the copy" to `/w/<workspaceId from the response>/p/<new id>`. The current library is unchanged.
- Given no workspace qualifies, then the dialog says "You cannot edit any other workspace. Ask for editor
  access, or create a workspace." and the confirm button is disabled.
- Given the workspace list is loading or fails, then the dialog shows "Loading workspaces..." or "We could not
  load your workspaces." with "Try again"; the confirm button is disabled.
- Negative: given no target chosen, when "Copy" is submitted, then no request is sent and "Choose a workspace."
  shows.
- Negative: given `404 workspace_not_found` or `403 forbidden` from copy, then the dialog stays open with "You
  can no longer copy to this workspace. The list was updated.", the workspace list and the current workspace are
  refetched, and the error is not passed to `report` at first (the code cannot tell source from target). When
  the refetch shows the source was lost (the current workspace refetch fails with `403`/`404`, or its new role
  can no longer `content.edit`), then the page calls `report(error)`: the layout shows "Your access to this
  workspace changed.", the epoch changes, the dialog closes and the viewer controls of AC-13 show.
- Negative: given `409 storage_quota_exceeded`, `409 presentation_limit_reached`, `429 rate_limited`,
  `404 presentation_not_found`, `400 validation_failed`, a network error or `5xx`, then the dialog stays open
  with the matching AC-14 message (the limit and quota messages name the target workspace).

**AC-10: Archive**

- Given a card's "Archive" action, when it is chosen, then `POST .../presentations/:presentationId/archive` is
  sent (no confirmation, no body, no `If-Match`); on `200` the card leaves the library, the lists are
  invalidated, a polite status says ""<title>" moved to the archive." and focus moves to the `h1` (the card is
  gone).
- Given the presentation was already archived by someone else, then the answer is still `200` and the same
  success shows (idempotent).
- Negative: given `404 presentation_not_found`, a network error or `5xx`, then the AC-14 message is announced as
  an alert and the list is refreshed (for `404`) or left as is.

**AC-11: Archive page and restore**

- Given archived presentations, when `ArchivePage` loads, then it requests the list with `archived=true` and shows
  the same cards, search, sort, paging, loading, error and empty behaviour as the library (AC-2 to AC-5), with
  "Archived <relative time>" from `archivedAt` instead of the edited line's time.
- Given a card's "Restore" action, when it is chosen, then `POST .../restore` is sent; on `200` the card leaves the
  archive, the lists are invalidated, a polite status says ""<title>" restored to the library." and focus moves
  to the `h1`. A repeat on an already active presentation is `200` and shows the same.
- Negative: given `404 presentation_not_found`, a network error or `5xx`, then the AC-14 message is announced and
  the list is refreshed (for `404`).

**AC-12: Delete permanently**

- Given an archive card's "Delete permanently" action, when it is chosen, then a `ConfirmDialog` "Delete
  "<title>" permanently?" explains "Its slides and images are removed for everyone in this workspace. This
  cannot be undone." with "Delete permanently" (danger) and "Cancel"; Cancel or Escape closes it with no request
  and focus returns to the actions button.
- Given the host confirms, then `DELETE .../presentations/:presentationId` is sent, the button shows
  "Deleting...", and on `204` the dialog closes, the card leaves the archive, the lists are invalidated, a polite
  status says ""<title>" was deleted." and focus moves to the `h1`.
- Negative: given `409 not_archived` (restored by someone else meanwhile), then the dialog closes, the lists are
  refreshed and "This presentation was restored to the library, so it was not deleted." is announced; given
  `404 presentation_not_found`, then the dialog closes, the list is refreshed and "This presentation no longer
  exists." is announced; given a network error or `5xx`, then the dialog stays open with the generic message.
- The library page never offers a delete action.

**AC-13: Permissions**

- Given a host who can edit, then the library shows "New presentation" and each card an actions menu with Rename,
  Duplicate, Copy to workspace and Archive; each archive card shows Restore and Delete permanently.
- Given a viewer, when they open the library or the archive, then they see the cards (title link, slide count,
  edited line), search, sort and paging, but no "New presentation", no "Create your first presentation" and no
  actions menu; no create, rename, duplicate, copy, archive, restore or delete request can be started from the
  page.
- Given any of these decisions, then the code calls `useWorkspace().can('content.edit')` (and the shared
  `can()` for copy targets); no component compares role strings. A unit test renders each role
  (owner, admin, editor, viewer; personal owner) and checks the controls.
- Given the role changes while the page is open (an action answers `403 forbidden`), then `report` runs, the
  content remounts through `key={access.epoch}`, open dialogs close, and the page shows the controls of the new
  role after the workspace is refetched.

**AC-14: Error messages in plain words**

Given each error from the library and archive actions, when it arrives, then the host sees this message (an
alert in a dialog, otherwise announced through the page's status region with `role="alert"`); no server
`message` text and no error code is ever shown.

| Code (status) | Where | Message |
| --- | --- | --- |
| `presentation_limit_reached` (409) | create, duplicate | This workspace has reached its limit of 1,000 presentations. Delete archived presentations to make room. |
| `presentation_limit_reached` (409) | copy | <workspace> has reached its limit of 1,000 presentations. Delete archived presentations there to make room. |
| `storage_quota_exceeded` (409) | copy | <workspace> does not have enough image storage left for this presentation. Remove images there first. |
| `rate_limited` (429) | duplicate, copy | You have duplicated or copied many presentations in the last hour. Try again later. |
| `presentation_not_found` (404) | rename, duplicate, copy, archive, restore, delete | This presentation no longer exists. |
| `version_conflict` (409) | rename | Someone changed this presentation meanwhile. Check the title and save again. |
| `not_archived` (409) | delete | This presentation was restored to the library, so it was not deleted. |
| `validation_failed` (400), detail path `title` | rename | Check the title. |
| `validation_failed` (400), any other detail path | rename | Something went wrong. Try again. |
| `validation_failed` (400) | copy | Choose a workspace. |
| `validation_failed` (400) | load more | The list changed, so it was loaded again from the start. |
| `workspace_not_found` (404), `forbidden` (403) | copy | You can no longer copy to this workspace. The list was updated. |
| `workspace_not_found` (404), `forbidden` (403) | every other action and list | (no message: `report` shows "Your access to this workspace changed.") |
| `unauthenticated` (401) | all | (no message: the session ends and sign-in shows) |
| `origin_rejected` (403), any other code, `5xx`, network | all | Something went wrong. Try again. |
| `version_required` (428) | rename | Something went wrong. Try again. (never expected: the client always sends `If-Match`) |

**AC-15: Accessibility (WCAG 2.2 AA)**

- Given the library and archive, then the structure is: `h1`, a toolbar (search `input type="search"` with a
  visible label, sort `select` with a visible label, "New presentation"), and the cards as a list (`ul`/`li`),
  each card's title link being its heading (`h2`).
- Given a card's actions, then they are a disclosure button labelled "Actions for <title>" with `aria-expanded`
  and `aria-controls`; the panel holds buttons; Escape closes it and returns focus to the button; Tab moves through
  the panel; a pointer down outside closes it.
- Given any dialog (rename, copy, delete), then it is a native modal `<dialog>` (the existing `ConfirmDialog`,
  with a non-danger variant for rename and copy) with an accessible name, focus on its first field when it opens,
  Tab kept inside, and focus back on the opener when it closes, except where AC-10 to AC-12 move it to the `h1`.
- Given results, success and failure messages, then they use one `role="status"` (polite) region and one
  `role="alert"` region per page that exist before their text changes.
- Given every control, then it is reachable and operable by keyboard alone in a logical order, has a visible
  focus indicator, a target of at least 24 by 24 CSS px (2.5.8) and text contrast of at least 4.5:1 in light and
  dark themes; the busy states keep the accessible name.
- Negative: given an icon-only control, then it has an accessible name; given colour, then it is never the only
  way a state is shown.

**AC-16: Responsive**

- Given a viewport of 320 CSS px (and at 400% zoom of 1280 px), when the library or archive is used, then there is
  no horizontal scrolling: the toolbar wraps, cards are one column, long titles and workspace names wrap, the
  actions panel and dialogs fit the viewport (dialogs scroll inside when taller than the viewport).
- Given a wider viewport, then cards form a grid of as many columns as fit.
- Negative: given a 120-code-point title without spaces at 320 px, then the card does not overflow.

**AC-17: Shared client pieces and strings**

- Given `apps/web/src/services/presentations.ts`, then it exports the presentation-level client functions, each
  parsing its response with the #26 schema and encoding ids with `encodeURIComponent`: `fetchPresentations`
  (list, with `archived`, `q`, `sort`, `cursor`), `createPresentation`, `fetchPresentation` (read with slides),
  `renamePresentation(workspaceId, presentationId, title, version)` (sends `If-Match: <version>` and returns the
  parsed `presentationSummary`), `archivePresentation`, `restorePresentation`, `deletePresentation`,
  `duplicatePresentation` and `copyPresentation`.
- Given `constants/queryKeys.ts`, then it gains `presentations(workspaceId)` (prefix of every list),
  `presentationList(workspaceId, { archived, q, sort })` and `presentation(workspaceId, presentationId)`.
- Given `services/presentationErrors.ts`, then it exports
  `presentationErrorKey(error: unknown, action: PresentationAction, extra?: PresentationErrorMap): MessageKey | null`
  with `PresentationAction = 'list' | 'loadMore' | 'create' | 'rename' | 'duplicate' | 'copy' | 'archive' |
  'restore' | 'delete'` and `PresentationErrorMap = Partial<Record<ApiErrorCode, MessageKey>>`. It returns the
  AC-14 key, `null` where AC-14 says "no message" (`401`, and `403 forbidden`/`404 workspace_not_found` outside
  copy), and the generic key for anything else; an `extra` entry wins over the built-in one (how #32 adds its
  editor codes). Messages that name a workspace take the `{ workspace }` interpolation from the caller.
- Given `api.ts`, then, without changing existing callers:
  - `ApiRequestOptions` gains `readonly ifMatch?: number`; when set, the request sends `If-Match: <n>`.
  - `ApiRequestError` gains `readonly retryAfterSeconds: number | null`: the `Retry-After` header of the error
    response parsed as a non-negative integer number of seconds, or `null` when it is absent or not such an
    integer (an HTTP date counts as unparseable). The constructor takes it as an optional fifth argument
    (default `null`). #31's own `429` messages stay generic ("Try again later."); #32 may use the field.
  - Unit tests cover `If-Match` sent and not sent, and `Retry-After` of `5`, absent, `abc` and an HTTP date.
- Given the pseudo-locale test, then the library, the archive and the three dialogs render only `en.ts` strings
  (user data excepted).
- Negative: given a `200` body that does not parse with its schema, then the client function throws and the
  page treats it as a failed request (AC-2 error state, or the AC-14 generic message for an action).

## UI Decision Matrix

| Data | Value | Shown |
| --- | --- | --- |
| `slideCount` | 0, 1, n | "0 slides", "1 slide", "n slides" |
| `updatedBy` (library) | object / `null` | "by <display name>" / "by a former member" |
| `archivedAt` (archive) | timestamp | "Archived <relative time>" |
| `presentations` | `[]`, no search, library | "There are no presentations here yet." plus the create button when the host can edit |
| `presentations` | `[]`, no search, archive | "The archive is empty." |
| `presentations` | `[]`, search | "No presentations match "<q>"." plus "Clear search" |
| `nextCursor` | `null` / text | no button / "Load more" |

## BDD Scenarios

```gherkin
Feature: Web presentation library and archive

  Background:
    Given a signed-in host who is an editor of workspace "Team"

  # AC-1
  Scenario: Library replaces the workspace home
    When the host opens "/w/<Team id>"
    Then the heading "Presentations" shows
    And the document title is "Library - Team - Synapse"
    And the navigation shows "Library" as the current page, followed by "Archive"

  Scenario: Unknown workspace shows the not-found view without listing
    When the host opens "/w/<unknown id>"
    Then the "Workspace not found" view shows
    And no presentations request is sent

  # AC-2
  Scenario: Cards show title, slide count and last edit
    Given the server lists "Quiz" with 12 slides, edited 5 minutes ago by "Ada"
    When the library loads
    Then the card "Quiz" shows "12 slides" and "Edited 5 minutes ago by Ada"

  Scenario: Last editor left the workspace
    Given the server lists "Quiz" with updatedBy null
    When the library loads
    Then the card "Quiz" says "by a former member"

  Scenario: HTML-like title is plain text
    Given the server lists a presentation titled "<b>x</b>"
    When the library loads
    Then the text "<b>x</b>" shows literally

  Scenario: The list fails and is retried
    Given the first list request answers 500 and the second answers 200
    When the library loads
    Then "We could not load the presentations." and "Try again" show
    When the host chooses "Try again"
    Then the cards show

  # AC-3
  Scenario: Search waits for a pause
    When the host types "cafe" without pausing
    Then exactly one request with q=cafe is sent 300 ms after the last key
    And the page URL holds q=cafe

  Scenario: Search over 120 characters is not sent
    When the host types 121 characters in the search box
    Then no request is sent
    And "Search up to 120 characters." shows and the previous results stay

  Scenario: Invalid sort in the URL is dropped
    When the host opens the library with "?sort=size"
    Then the request carries sort=updated
    And the page URL has no sort

  # AC-4
  Scenario: Load more appends the next page
    Given the first page has 50 summaries and a nextCursor
    When the host chooses "Load more"
    Then the request carries that cursor
    And focus moves to the title link of the first new card

  Scenario: A refused cursor restarts from page one
    Given the next page answers 400 validation_failed
    When the host chooses "Load more"
    Then the first page is requested again without a cursor
    And "The list changed, so it was loaded again from the start." is announced
    And focus is on the heading

  Scenario: Load more fails and keeps the cards
    Given the next page answers 500
    When the host chooses "Load more"
    Then the loaded cards stay
    And "We could not load more presentations." shows next to the button

  # AC-5
  Scenario Outline: Empty library by role
    Given the host is <role> of a workspace without presentations
    When the library loads
    Then "There are no presentations here yet." shows
    And the "Create your first presentation" button is <button>

    Examples:
      | role   | button |
      | editor | shown  |
      | viewer | absent |

  Scenario: Empty search result
    Given a search for "zzz" returns nothing
    When the host chooses "Clear search"
    Then all presentations are listed and focus is in the search box

  Scenario: A failed list shows no empty state
    Given the list request answers 500
    When the library loads
    Then "There are no presentations here yet." does not show

  # AC-6
  Scenario: New presentation opens the editor route
    When the host chooses "New presentation" and the server answers 201
    Then the host is on "/w/<Team id>/p/<new id>"

  Scenario: Presentation limit reached on create
    Given create answers 409 presentation_limit_reached
    When the host chooses "New presentation"
    Then the host stays on the library
    And an alert says "This workspace has reached its limit of 1,000 presentations. Delete archived presentations to make room."

  # AC-7
  Scenario: Rename with the card's version
    Given "Quiz" is listed at version 4
    When the host renames it to "Final quiz" and the server answers 200
    Then the PATCH carried If-Match 4 and the title "Final quiz"
    And the card shows "Final quiz" and focus is on its actions button

  Scenario: Rename conflict keeps the title and uses the current version
    Given the rename answers 409 version_conflict with currentVersion 6
    When the host saves "Final quiz"
    Then the dialog stays open with "Final quiz" and the conflict message
    When the host saves again
    Then the PATCH carries If-Match 6, even if "Quiz" left the refreshed list

  Scenario: Conflict without meta and without the summary
    Given the rename answered 409 version_conflict without a parseable meta
    And the refreshed list no longer contains the presentation
    When the host saves again
    Then no request is sent and "Something went wrong. Try again." shows

  Scenario: Empty title is refused before sending
    When the host saves an empty title
    Then no request is sent and "Enter a title." shows

  # AC-8
  Scenario: Duplicate adds a copy
    When the host duplicates "Quiz" and the server answers 201 with "Copy of Quiz"
    Then the lists are requested again
    And the status says that "Copy of Quiz" was created

  Scenario: Duplicate is rate limited
    Given duplicate answers 429 rate_limited
    When the host duplicates "Quiz"
    Then an alert says "You have duplicated or copied many presentations in the last hour. Try again later."

  # AC-9
  Scenario: Copy dialog lists only other editable workspaces
    Given the host owns "Personal", edits "Team", views "Sales" and administers "Ops"
    When the host opens "Copy to workspace" in "Team"
    Then the options are "Personal" and "Ops" only, with none selected

  Scenario: Copy succeeds
    When the host copies "Quiz" to "Ops" and the server answers 201
    Then the status says "Copied to Ops." with the link "Open the copy"
    And the "Team" library is unchanged

  Scenario: Copy target lost meanwhile
    Given copy answers 403 forbidden and the host is still an editor of "Team"
    When the host confirms the copy
    Then the dialog stays open with "You can no longer copy to this workspace. The list was updated."
    And the access change is not reported

  Scenario: Copy refused because the source role was lowered
    Given copy answers 403 forbidden and the host is now a viewer of "Team"
    When the host confirms the copy
    Then "Your access to this workspace changed." shows
    And the dialog is closed and no actions button is offered

  Scenario: Target storage is full
    Given copy to "Ops" answers 409 storage_quota_exceeded
    When the host confirms the copy
    Then the dialog says "Ops does not have enough image storage left for this presentation. Remove images there first."

  # AC-10
  Scenario: Archive moves a card out of the library
    When the host archives "Quiz" and the server answers 200
    Then the card leaves the library and focus is on the heading

  Scenario: Archive of a deleted presentation
    Given archive answers 404 presentation_not_found
    When the host archives "Quiz"
    Then an alert says "This presentation no longer exists." and the list is requested again

  # AC-11
  Scenario: Restore from the archive
    Given "Quiz" is archived
    When the host restores it on the archive page
    Then the card leaves the archive and "Quiz" is listed in the library

  Scenario: Restore of a deleted presentation
    Given restore answers 404 presentation_not_found
    When the host restores "Quiz"
    Then an alert says "This presentation no longer exists." and the archive is requested again

  # AC-12
  Scenario: Delete permanently after confirmation
    Given "Quiz" is archived
    When the host chooses "Delete permanently", confirms, and the server answers 204
    Then the card is gone and focus is on the heading

  Scenario: Delete refused because it was restored meanwhile
    Given delete answers 409 not_archived
    When the host confirms the deletion of "Quiz"
    Then the dialog closes
    And "This presentation was restored to the library, so it was not deleted." is announced

  # AC-13
  Scenario: Viewer is read-only
    Given the host is a viewer of "Team"
    When they open the library and the archive
    Then there is no "New presentation" button and no actions button

  Scenario: Role lowered while the page is open
    Given duplicate answers 403 forbidden and the host is now a viewer
    When the host duplicates "Quiz"
    Then "Your access to this workspace changed." shows
    And after the workspace refetch no actions are offered

  # AC-14
  Scenario Outline: Plain-language messages
    Given <action> answers <status> <code>
    When the host starts that action
    Then "<message>" shows and no server text shows

    Examples:
      | action    | status | code            | message                                                                              |
      | copy      | 429    | rate_limited    | You have duplicated or copied many presentations in the last hour. Try again later. |
      | rename    | 403    | origin_rejected | Something went wrong. Try again.                                                     |
      | archive   | 500    | internal_error  | Something went wrong. Try again.                                                     |

  # AC-15
  Scenario: Actions by keyboard
    When the host tabs to "Actions for Quiz" and presses Enter
    Then the panel opens and aria-expanded is true
    When the host presses Escape
    Then the panel closes and focus is on "Actions for Quiz"

  Scenario: Cancelled delete returns focus
    When the host cancels the delete dialog with Escape
    Then no request is sent and focus is on the actions button

  # AC-16
  Scenario: Long title at 320 px
    Given a viewport 320 px wide and a 120-character title without spaces
    When the library loads
    Then neither the card nor the page overflows horizontally

  # AC-17
  Scenario Outline: Retry-After on the error
    Given a request answers 429 with Retry-After <header>
    When the client reads the error
    Then retryAfterSeconds is <value>

    Examples:
      | header                        | value |
      | 5                             | 5     |
      | absent                        | null  |
      | abc                           | null  |
      | Wed, 23 Dec 2026 10:00:00 GMT | null  |

  Scenario: Unexpected response shape is a failed request
    Given the list answers 200 with a body that does not match presentationListResponse
    When the library loads
    Then "We could not load the presentations." shows
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | No server code changes. |
| **Unit Tests (Frontend)** | Required | Vitest with mocked `fetch`: both pages, cards, dialogs, client functions, error mapping, `api.ts` additions. |
| **API Integration Tests** | Not Applicable | The routes are covered by the server specs of #27 and #30; request shapes are asserted in frontend unit tests. |
| **E2E / Playwright Tests** | Required | Library and archive journeys against the real server, keyboard-only use, 320 px, and updates to existing specs. |
| **Accessibility (WCAG 2.2 AA)** | Required | Unit: roles, names, focus, live regions. E2E: axe-core in light and dark, target size, focus order. |
| **Translations / i18n** | Required | Unit: `pseudo.test.tsx` for the library, the archive and the three dialogs; plural forms. |
| **Role-Based / Authorization** | Required | Unit: every role and the personal owner, copy targets, access change. E2E: a viewer on both pages. |
| **Security (OWASP)** | Required | Unit: titles as text, encoded ids, parsed responses, no server message shown. |

### Unit Tests (Frontend)

- **What**: loading, list, error and retry; debounce, URL state and invalid URL values; paging, refused cursor and
  failed page; empty states; every action's success and failures; every AC-14 row; client paths, methods, headers and
  schema parsing.
- **Why**: AC-1 to AC-15 and AC-17.
- **Watch out for**:
  - `installFetch` matches the full URL including the query string, so list routes need their exact query.
  - `apiErrorResponse` cannot yet carry a detail `meta` or a `Retry-After` header; extend the helper.
  - Use fake timers only for the debounce.
  - Existing tests assert the replaced home page and must be updated: `WorkspaceLayout.test.tsx` ("Home", the
    `WorkspaceHomePage` block), `MembersPage.test.tsx`, `WorkspaceSettingsPage.test.tsx` and `pseudo.test.tsx`.
    Other tests that land on `/w/:workspaceId` now also trigger a presentations request.

### E2E / Playwright Tests

- **What**: create, rename, duplicate, copy, archive, restore and delete; search with Back; viewer on both pages; a
  keyboard-only journey through the actions panel and a dialog; 320 px without horizontal overflow, including a
  120-character title, the open panel and each dialog.
- **Why**: AC-3, AC-6 to AC-13, AC-15, AC-16.
- **Watch out for**:
  - Existing specs assert the old home and will fail: "Your role: ..." in `workspace-account-deletion`,
    `workspace-invitations`, `workspace-keyboard`, `workspace-roles` and `workspace-signup`; the workspace name as
    `h1` in `workspace-keyboard`, `workspace-signup` and `workspace-states`; the "Home" link in `workspace-signup`.
  - `support/workspace-mocks.ts` (`installWorld`) needs an answer for the presentations list.
  - Duplicate and copy share 30 requests per user per hour: use a new host per test.
  - Until #32 merges, the editor route shows "Page not found": assert the URL, not the page.

### Accessibility

- **What**: focus after each dialog, removed card and "Load more"; Escape in the panel and dialogs; labels; live
  regions present before their text; axe-core in both themes; targets of at least 24 by 24 CSS px.
- **Why**: AC-4, AC-7 to AC-12, AC-15.
- **Watch out for**: `ConfirmDialog` returns focus to the opener on close, so the `h1` focus must run after it, as in
  `MembersPage`. Pass `returnFocusRef` with the actions button: the panel button that opened the dialog is unmounted.

### Translations / i18n

- **What**: all new strings, `slideCount` and result-count plurals, dates in the i18n language.
- **Why**: AC-2, AC-3, AC-17.
- **Watch out for**: remove `workspace.home.*` and rename the `nav.home` label; titles, names and workspace labels are
  user data.

### Role-Based / Authorization

- **What**: controls for owner, admin, editor, viewer and personal owner; copy options by role and kind; remount after
  a `403`; the source-lost and target-lost branches of copy.
- **Why**: AC-9, AC-13.
- **Watch out for**: use `can()`, never a role comparison; report list errors through `reportAccessChangeOnce`, or a
  cached `403` remounts the page forever.

### Security (OWASP)

- **What**: `<b>x</b>` shown literally; ids passed through `encodeURIComponent`; unexpected bodies refused; only mapped
  messages shown.
- **Why**: AC-2, AC-14, AC-17.
- **Watch out for**: i18next runs with `escapeValue: false`, so interpolated titles must only be rendered as React text.

## Assumptions

- ASSUMPTION-1 (AC-1, AC-6): #32 registers `/w/:workspaceId/p/:presentationId`. #31 only navigates to it; until then
  the workspace's "Page not found" view shows there.
- ASSUMPTION-2 (AC-1): the "Your role: ..." line goes away with the `workspace.home.*` strings. The layout still shows
  the workspace name, and the switcher still shows the role.
- ASSUMPTION-3 (AC-2): relative and absolute times use i18next's built-in `Intl` formatters, as the invitation dates
  already do. `date-fns` is not installed and is not added. The relative time is not refreshed on a timer.
- ASSUMPTION-4 (AC-11): the archive line is only "Archived <relative time>", without a name. `updatedBy` is not always
  the person who archived, because an archived presentation can still be edited.
- ASSUMPTION-5 (AC-9): the dialog shows "Loading workspaces..." until the fresh list arrives, not cached options.
- ASSUMPTION-6 (AC-9): when the current workspace refetch answers `404`, the layout itself shows the access notice and
  `WorkspaceNotFound`, which replaces the page. "The viewer controls show" applies to the lowered-role case.
- ASSUMPTION-7 (AC-15): "busy states keep the accessible name" means a busy button is never nameless and never loses
  focus. Its name is the visible busy label ("Creating..."), as in `SubmitButton`.
- ASSUMPTION-8 (AC-15): "one status and one alert region per page" counts the page's own announcement regions. The
  layout's access notice, the loading status and alerts inside dialogs are separate.
- ASSUMPTION-9 (AC-15): `ConfirmDialog` gains an optional `variant` with `danger` as default, so existing callers do
  not change.
- ASSUMPTION-10 (AC-4): a card already loaded is shown once if a later page repeats it, because an edit between two
  page requests can move a presentation.
- ASSUMPTION-11 (test split): E2E tests for the library and archive are written in this story, as `plan.md` says. #33
  keeps the editor journeys.

## Open Questions

- Q1 (Non-blocking): should a permanent delete or the archive line name who archived the presentation? Assumed: no
  (ASSUMPTION-4); the API does not record it separately.

## Discovered Requirements

- Show the exact waiting time in `429` messages, now that `retryAfterSeconds` is available.
- Offer "Undo" in the archive announcement (restore in one step).

## Tracker Verdict

**Not needed**: the acceptance criteria are approved and unchanged.
