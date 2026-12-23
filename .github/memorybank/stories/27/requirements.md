# Requirements: 27 — Presentation library API

- **Tracker story**: [#27](https://github.com/sthirion/synapse/issues/27)
- **Scope**: backend (`apps/server`, contracts from `@synapse/shared`)
- **Mode**: Approved AC (copied verbatim from `context.md`; refinement marker `ac-sha256=19ae40ef…`)
- **Predecessors**: #26 (shared schemas, error codes, tables, slide registry, merged), #20 (workspace guard)
- **Successors**: #28 (slide operations and `snapshot()` reuse the AC-12 building blocks), #31 (web library consumes these routes)
- **Feature specs**: `.github/memorybank/features/presentation-editor-and-library/` (design.md API contract and order of checks)

## Acceptance Criteria (approved, verbatim)

All routes are under `/api/workspaces/:workspaceId`, registered on the workspace sub-router, each with exactly one `requireWorkspace(action)`. "Host" below means a signed-in user who is a member of the workspace.

**AC-1: Authorization on every route**

- Given an owner, admin and editor of an organization workspace and the owner of a personal workspace, when they call each route below, then the request succeeds.
- Given a viewer, when they call `GET /presentations` or `GET /presentations/:presentationId`, then it succeeds; when they call create, rename, archive, restore or delete, then the response is `403 forbidden` and nothing changes, even when the body is invalid or the presentation id is unknown.
- Negative: given a non-member (or an unknown or malformed workspace id), when they call any route, then the response is `404 workspace_not_found`; without a session it is `401 unauthenticated`; a state-changing request from another origin is `403 origin_rejected`.

| Route | Action |
| --- | --- |
| `GET /presentations` | `workspace.view` |
| `POST /presentations` | `content.edit` |
| `GET /presentations/:presentationId` | `workspace.view` |
| `PATCH /presentations/:presentationId` | `content.edit` |
| `POST /presentations/:presentationId/archive` | `content.edit` |
| `POST /presentations/:presentationId/restore` | `content.edit` |
| `DELETE /presentations/:presentationId` | `content.edit` |

**AC-2: Order of checks**

- Given any route, when several checks fail, then the first answer is, in order: `403 origin_rejected`, `401 unauthenticated`, `404 workspace_not_found`, `403 forbidden`, `400 validation_failed` (query or body), `428 version_required` or `400 validation_failed` (`If-Match`, rename only), `404 presentation_not_found`, then the route's own `409` rules.
- Given archive, restore or delete, when the request has a body (valid JSON, invalid JSON or any content type), then the body is ignored and not parsed: these routes have no body step, so the order skips it.

**AC-3: Presentation lookup is scoped to the workspace**

- Given a presentation of workspace B and a host who is a member of A and B, when its id is used under A for read, rename, archive, restore or delete, then the response is `404 presentation_not_found` and the presentation is unchanged.
- Negative: given an unknown UUID or a malformed id (for example `abc`), when it is used, then the response is `404 presentation_not_found` (never `400`).

**AC-4: Library listing, paging and sort**

- Given 60 active presentations, when `GET /presentations` is called, then `200` returns 50 summaries and a non-null `nextCursor`; calling again with that `cursor` returns the remaining 10 with `nextCursor: null`, and no presentation appears twice or is skipped.
- Given exactly 50 active presentations, when the list is called, then it returns 50 with `nextCursor: null`; given none, it returns `{ "presentations": [], "nextCursor": null }`.
- Given `sort` omitted or `updated`, then the order is `updatedAt` newest first; `created`: `createdAt` newest first; `title`: `title_search` A to Z (so "Éclair" sorts with "eclair"); ties are broken by `id`, so paging is stable.
- Given `archived` omitted or `false`, then only active presentations are listed; `archived=true` lists only archived ones, with the same sorts and paging.
- Given a summary, when it is read, then it matches `presentationSummary`: `slideCount` is the number of slides, `updatedBy` is `{ id, displayName }` of the last editor or `null` when that user was deleted.
- Given any `nextCursor`, when it is read, then it is at most 80 characters whatever the titles: it holds the sort, the last row's `id` and, for `updated` and `created`, that row's timestamp in ms; it never holds a title. For `sort=title` the server reads the last row's `title_search` by that id (in this workspace).
- Given 51 active presentations whose titles are each 120 code points (including ligatures such as "ﬁ" that NFKD lengthens) and differ only at the end, when the list is called with `sort=title` and then with the returned cursor, then the first page holds 50 in title order, the cursor is accepted, and the second page holds the last one.
- Given a `sort=title` cursor whose row was permanently deleted or belongs to no presentation of this workspace, when the list is called with it, then the response is `400 validation_failed` with the detail path `cursor` (the client starts again from the first page). A renamed, archived or restored cursor row still pages from its current `title_search`.
- Negative: given an unknown parameter, `sort=size`, `archived=yes`, a `q` over 120 code points, or a cursor that is malformed, over 200 characters or was issued for another `sort`, when the list is called, then the response is `400 validation_failed` with no client input in the details.
- The response has `Cache-Control: no-store`.

**AC-5: Library search**

- Given titles "Café quiz", "100% fun", "1000 fun", "a_b" and "axb", when the list is searched with `q=cafe`, `q=CAFÉ` or `q=afé q`, then only "Café quiz" is returned; `q=100%` returns only "100% fun"; `q=a_b` returns only "a_b".
- Given a `q` that is empty or only spaces, when the list is called, then it is not filtered.
- Given a search, when the results span pages, then the cursor pages within the filtered results.
- Search matches anywhere in the title (contains), on `title_search` (NFKD, combining marks removed, lowercased); the query is normalised the same way and `%`, `_` and `\` are escaped.

**AC-6: Create**

- Given a host with `content.edit`, when `POST /presentations` is sent with `{ "title": "  Quiz  " }`, then the response is `201` with `presentationDetailResponse`: title `Quiz`, `version` 1, `archivedAt` null, `updatedBy` the caller, `slideCount` 1 and one slide at position 0 of type `content` with `configVersion` 1, config `{ "title": "", "body": "" }`, `ready: false`, issues `[{ "path": "title", "code": "title_or_body_required" }]`, `notes` `""` and `image` null; `ETag` is `"1"`.
- Given a create, when the rows are read, then the presentation row has `title_search` per AC-5, `settings` `{}`, `version` 1, `created_by` and `updated_by` the caller, `created_at` equal to `updated_at`, and `archived_at` null; the slide row has `position` 0, `type` `content`, `config` and `config_version` from `registry.parseDraft('content', 1, defaultConfig())`, `ready` false (that call's result), `notes` `''`, `image_id` null, `image_alt` `''` and `image_decorative` false. Both rows are written in one transaction.
- Given `{}`, when it is sent, then the title is `Untitled presentation`.
- Given a workspace with 999 presentations (active and archived), when one is created, then `201`; given 1,000, then `409 presentation_limit_reached` and no row is added. The count and the insert run in one transaction.
- Negative: given `{ "title": "" }`, only spaces, 121 code points, a control character, an unknown key, a missing or non-JSON body, when it is sent, then `400 validation_failed` and nothing is created.

**AC-7: Read with slides**

- Given a presentation with slides, when `GET /presentations/:presentationId` is called, then `200` returns `presentationDetailResponse` with the slides ordered by `position`, `Cache-Control: no-store` and `ETag: "<version>"`.
- Given each slide, when it is returned, then `config` and `configVersion` come from `registry.parseDraft(type, configVersion, config)` (an older config is migrated in the response, not written back), and `ready` and `issues` from that result plus the common image-alt rule of #28 AC-6; `image` is `null` when `image_id` is null, otherwise `{ id, url: imageUrl(workspaceId, imageId), width, height, alt, decorative }` from the `images` row and the slide's `image_alt` and `image_decorative`.
- Which `ready` is authoritative: the `parseDraft` result at read time combined with the common image-alt rule of #28 AC-6, through the one row-to-`slide` mapper of AC-12, for API responses and for #28's `snapshot()`. The stored `slides.ready` column is a copy written with the same `parseDraft` result on every slide write (create here, slide operations in #28), kept for queries only; for a config at the current `configVersion` both agree, and a test asserts this after create.
- Given an archived presentation, when it is read, then `200` with its `archivedAt`.
- Negative: per AC-3.

**AC-8: Rename with the version check**

- Given a presentation at version 4, when `PATCH /presentations/:presentationId` is sent with `If-Match: 4` (or `If-Match: "4"`) and `{ "title": "New" }`, then `200` returns `presentationSummaryResponse` with title `New`, version 5, `updatedBy` the caller, a new `updatedAt`, `ETag: "5"`, and a search for `new` finds it.
- Negative: given no `If-Match`, then `428 version_required` and nothing changes.
- Negative: given `If-Match: 3`, then `409 version_conflict` with exactly one detail `{ "path": "version", "message": "conflict", "meta": { "currentVersion": 4, "updatedBy": "<display name or null>", "updatedAt": "<ISO>" } }` matching `versionConflictMeta`, and nothing changes.
- Negative: given two renames with the same current `If-Match`, when both are sent, then one gets `200` and the other `409 version_conflict`.
- Negative: given `If-Match` that is not one positive integer (`*`, `W/"4"`, `"4", "5"`, `0`, `-1`, `abc`, empty, over 15 digits), then `400 validation_failed` with the detail path `If-Match`.
- Negative: given an invalid title (as in AC-6), then `400 validation_failed`.

**AC-9: Archive and restore**

- Given an active presentation at version 4, when `POST .../archive` is sent (no `If-Match` needed), then `200` returns the summary with `archivedAt` set, version 5, `updatedBy` the caller and a new `updatedAt`; it leaves the default list and appears with `archived=true`.
- Given an archived presentation, when `POST .../restore` is sent, then `200` with `archivedAt: null` and the version up by one.
- Given an already archived presentation, when archive is sent again (or restore on an active one), then `200` returns the current summary unchanged: same version, `archivedAt` and `updatedAt`.
- Given an editor holding version 4 when another host archives, when the editor renames with `If-Match: 4`, then `409 version_conflict`.
- Given an archive or restore request with any body, when it is sent, then the body is ignored (AC-2) and the answer is as above.
- Negative: per AC-3; a viewer gets `403 forbidden` (AC-1).

**AC-10: Permanent delete**

- Given an active presentation, when `DELETE /presentations/:presentationId` is sent, then `409 not_archived` and nothing is deleted.
- Given an archived presentation with slides, when it is deleted, then `204` with an empty body, its row and its slides are gone, a later read gives `404 presentation_not_found`, and other presentations are untouched.
- Given a delete request with a body, when it is sent, then the body is ignored (AC-2).
- Negative: per AC-3; deleting the same id again gives `404 presentation_not_found`.

**AC-11: Error responses and logging**

- Given each new error, when it is returned, then it uses the existing `ApiError` body with a fixed message: `presentation_not_found` 404, `version_required` 428, `version_conflict` 409 (with the AC-8 details), `presentation_limit_reached` 409, `not_archived` 409; `ErrorStatus` includes `428`.
- Given a successful create, rename, archive, restore or delete, when it completes, then one `info` log entry (`presentation_created`, `_renamed`, `_archived`, `_restored`, `_deleted`) holds only `requestId`, `userId`, `workspaceId` and `presentationId`; no title, query or slide text is logged by any route.
- Given every success response, when it is parsed with its #26 response schema, then it passes.

**AC-12: Building blocks for #28 to #30**

- Given the presentations module, when it is read, then it exports, with unit tests: `parseIfMatch(header)` (AC-8 rules), `toTitleSearch(title)` (AC-5 rule), the presentation limit check used by create, the row-to-`slide` mapper of AC-7, and a versioned write:
  - It runs in one synchronous transaction: `UPDATE presentations SET version = version + 1, updated_at = <now>, updated_by = <caller>` (plus the caller's own column changes, such as `title` and `title_search`) `WHERE id = ? AND workspace_id = ? AND version = ?`.
  - Zero rows gives `404 presentation_not_found` when the row is missing in the workspace, otherwise `409 version_conflict` with meta read in the same transaction.
  - It takes a callback that runs inside the same transaction after the version check succeeds, so #28's slide changes and position rewrites commit or roll back with the version bump; an error thrown by the callback leaves the version unchanged (unit-tested).
  - It returns the new version, `updatedAt` and `updatedBy`.
- Archive and restore use the same bump of `version`, `updated_at` and `updated_by`, without the version condition.

## Codebase Check (against approved AC)

No approved criterion conflicts with the current code. What already exists and what the story must add:

| Item | State on `main` | Story work |
| --- | --- | --- |
| Request schemas (`createPresentationRequest`, `renamePresentationRequest`, `listPresentationsQuery`) | `packages/shared/src/presentations/requests.ts`; query is strict, trims `q`, maps empty `q` to undefined, `cursor` max 200 | Use as is at the route boundary |
| Response schemas (`presentationSummary`, `presentationDetailResponse`, `presentationSummaryResponse`, `presentationListResponse`, `versionConflictMeta`, `slide`) | `packages/shared/src/presentations/responses.ts` | Type the handlers' bodies with them (AC-11) |
| Error codes | All five in `ApiErrorCode` (`packages/shared/src/api-error.ts`); `ApiErrorDetail.meta` optional | Add server error classes in `apps/server/src/errors.ts` |
| `ErrorStatus` | `400 \| 401 \| 403 \| 404 \| 409 \| 413 \| 429 \| 500` (no `428`) | Add `428` (AC-11) |
| `bodyFor` in `errors.ts` | Copies `details` only for `ValidationError` and `PasswordRejectedError` | Must also copy them for the `version_conflict` error (AC-8 detail) |
| Tables `presentations`, `slides`, `images` | `apps/server/src/db/schema.ts`; timestamps in ms; `updated_by` and `created_by` set null on user delete; slides cascade | No migration expected |
| Slide registry | `apps/server/src/slides/registry.ts` (`slideRegistry`); `content` type `configVersion` 1, `defaultConfig` `{ title: '', body: '' }`, not ready gives issue `title_or_body_required` at path `title` | Use in create and the mapper |
| Limits | `MAX_PRESENTATIONS_PER_WORKSPACE` 1000, `LIBRARY_PAGE_SIZE` 50, `LIBRARY_CURSOR_MAX_LENGTH` 200, `PRESENTATION_TITLE_MAX_LENGTH` 120 | Use the constants |
| Guard and sub-router | `requireWorkspace(action)`; `can()` gives `content.edit` to owner, admin, editor (also the personal owner); `registerWorkspaceRouterRoutes` hook in `app.ts` | Register presentation routes on the workspace router like `registerInvitationRoutes` |
| Body parsing | `parseJsonBody(c, schema)` in `workspaces/parse-body.ts` (invalid JSON gives `400` with path `''`) | Use for create and rename only |

## API Contract Examples

```http
POST /api/workspaces/{ws}/presentations
Origin: <PUBLIC_ORIGIN>
Content-Type: application/json

{ "title": "  Quiz  " }
```

```json
{
  "presentation": {
    "id": "b2c0a1d4-6f1c-4a7e-8c3d-123456789abc",
    "title": "Quiz",
    "slideCount": 1,
    "version": 1,
    "createdAt": "2026-12-23T10:00:00.000Z",
    "updatedAt": "2026-12-23T10:00:00.000Z",
    "updatedBy": { "id": "0193…", "displayName": "Ada" },
    "archivedAt": null,
    "slides": [
      {
        "id": "5e1a…",
        "position": 0,
        "type": "content",
        "configVersion": 1,
        "config": { "title": "", "body": "" },
        "ready": false,
        "issues": [{ "path": "title", "code": "title_or_body_required" }],
        "notes": "",
        "image": null
      }
    ]
  }
}
```

`GET /presentations?sort=title&q=cafe` returns `200 { "presentations": [Summary], "nextCursor": "<base64url, at most 80 chars>" | null }`.

Stale rename (`PATCH` with `If-Match: 3` while at version 4):

```json
{
  "error": {
    "code": "version_conflict",
    "message": "<fixed message>",
    "details": [
      {
        "path": "version",
        "message": "conflict",
        "meta": { "currentVersion": 4, "updatedBy": "Ada", "updatedAt": "2026-12-23T10:42:00.000Z" }
      }
    ]
  }
}
```

Malformed `If-Match`: `400 { "error": { "code": "validation_failed", "message": "Request is invalid.", "details": [{ "path": "If-Match", "message": "<fixed>" }] } }`.

## BDD Scenarios

```gherkin
Feature: Presentation library API

  Background:
    Given an organization workspace "A" with an owner, an admin, an editor and a viewer
    And a personal workspace owned by its owner

  Scenario Outline: Editing roles may call every route
    Given the caller is the <role> of the workspace
    When they list, create, read, rename, archive, restore and delete a presentation
    Then each request succeeds with its documented status
    Examples:
      | role                    |
      | owner                   |
      | admin                   |
      | editor                  |
      | personal workspace owner |

  Scenario: A viewer may list and read but not change
    Given the caller is a viewer of workspace "A"
    When they list presentations and read one
    Then both answers are 200
    When they create, rename, archive, restore or delete
    Then each answer is 403 forbidden and no row changes

  Scenario: A viewer is refused before body and id validation
    Given the caller is a viewer
    When they rename an unknown presentation id with an invalid body and no If-Match
    Then the answer is 403 forbidden

  Scenario: Non-member, unknown or malformed workspace id
    Given the caller is not a member of the workspace, or the id is unknown or "abc"
    When they call any presentation route
    Then the answer is 404 workspace_not_found

  Scenario: No session and foreign origin
    Given no session cookie
    When any presentation route is called from the public origin
    Then the answer is 401 unauthenticated
    When a state-changing route is called from another origin without a session
    Then the answer is 403 origin_rejected

  Scenario: Body validation comes before the If-Match check on rename
    Given an editor and an unknown presentation id
    When they rename with an invalid title and no If-Match
    Then the answer is 400 validation_failed
    When they rename with a valid title and no If-Match
    Then the answer is 428 version_required
    When they rename with a valid title and If-Match 1
    Then the answer is 404 presentation_not_found

  Scenario Outline: Body ignored on archive, restore and delete
    Given an archived presentation
    When <route> is sent with the body <body>
    Then the answer is the same as without a body
    Examples:
      | route   | body                     |
      | restore | "not json" as text/plain |
      | archive | {"unknown": true}        |
      | delete  | "{" as application/json  |

  Scenario: A presentation of another workspace is not found here
    Given a host who is a member of workspaces "A" and "B" and a presentation in "B"
    When its id is used under "A" for read, rename, archive, restore or delete
    Then each answer is 404 presentation_not_found
    And the presentation in "B" is unchanged

  Scenario: Unknown or malformed presentation id
    When an unknown UUID or "abc" is used as presentation id
    Then the answer is 404 presentation_not_found

  Scenario: Paging through 60 presentations
    Given 60 active presentations
    When the library is listed
    Then 50 summaries and a non-null nextCursor are returned
    When it is listed again with that cursor
    Then the remaining 10 are returned with nextCursor null
    And no presentation appears twice or is missing

  Scenario: Exactly one page and an empty library
    Given exactly 50 active presentations
    When the library is listed
    Then 50 are returned with nextCursor null
    Given a workspace with no presentations
    When the library is listed
    Then the body is {"presentations": [], "nextCursor": null}

  Scenario Outline: Sort orders with stable ties
    Given presentations with equal and distinct <field> values
    When the library is listed with sort=<sort>
    Then they are ordered by <order>, ties by id, across pages
    Examples:
      | sort    | field        | order                         |
      | updated | updatedAt    | newest first                  |
      | created | createdAt    | newest first                  |
      | title   | title_search | A to Z ("Éclair" with "eclair") |

  Scenario: Archived filter
    Given active and archived presentations
    When the library is listed without archived or with archived=false
    Then only active presentations are returned
    When it is listed with archived=true
    Then only archived presentations are returned

  Scenario: Summary fields
    Given a presentation with 3 slides last edited by a user who was then deleted
    When the library is listed
    Then its summary has slideCount 3 and updatedBy null and matches presentationSummary

  Scenario: Long titles page by title with a short cursor
    Given 51 active presentations whose titles are 120 code points with ligatures, differing only at the end
    When the library is listed with sort=title
    Then 50 come back in title order and the nextCursor is at most 80 characters
    When it is listed with that cursor
    Then the last presentation is returned

  Scenario: Title cursor whose row is gone
    Given a sort=title cursor whose last row was then permanently deleted
    When the library is listed with that cursor
    Then the answer is 400 validation_failed with detail path "cursor"

  Scenario: Title cursor whose row was renamed
    Given a sort=title cursor whose last row was then renamed
    When the library is listed with that cursor
    Then paging continues from the row's current title_search

  Scenario Outline: Invalid list query
    When the library is listed with <query>
    Then the answer is 400 validation_failed and no detail contains the input
    Examples:
      | query                               |
      | foo=1                               |
      | sort=size                           |
      | archived=yes                        |
      | q of 121 code points                |
      | cursor=!!!                          |
      | cursor of 201 characters            |
      | an updated cursor with sort=title   |

  Scenario: List is not cached
    When the library is listed
    Then the response has Cache-Control no-store

  Scenario Outline: Accent, case and wildcard-safe search
    Given titles "Café quiz", "100% fun", "1000 fun", "a_b" and "axb"
    When the library is searched with q=<q>
    Then only "<title>" is returned
    Examples:
      | q      | title     |
      | cafe   | Café quiz |
      | CAFÉ   | Café quiz |
      | afé q  | Café quiz |
      | 100%   | 100% fun  |
      | a_b    | a_b       |

  Scenario: Blank search is no filter
    When the library is listed with q empty or only spaces
    Then every active presentation is listed

  Scenario: Search pages within results
    Given 55 presentations whose titles contain "quiz" and 10 that do not
    When the library is searched with q=quiz and then with the returned cursor
    Then the two pages hold exactly the 55 matches

  Scenario: Create with a trimmed title and a default content slide
    Given an editor
    When they create a presentation with title "  Quiz  "
    Then the answer is 201 with title "Quiz", version 1, slideCount 1 and ETag "1"
    And the one slide is a not-ready content slide at position 0 with issue title_or_body_required
    And the stored slide ready column equals the ready in the response

  Scenario: Create without a title
    When a presentation is created with {}
    Then its title is "Untitled presentation"

  Scenario: Presentation limit
    Given a workspace with 999 presentations, some archived
    When one is created
    Then the answer is 201
    When another is created
    Then the answer is 409 presentation_limit_reached and no row is added

  Scenario Outline: Invalid create body
    When a presentation is created with <body>
    Then the answer is 400 validation_failed and nothing is created
    Examples:
      | body                    |
      | {"title": ""}           |
      | {"title": "   "}        |
      | a title of 121 code points |
      | a title with U+0007     |
      | {"title": "x", "a": 1}  |
      | no body                 |
      | "not json"              |

  Scenario: Read with slides
    Given a presentation at version 7 with 3 slides, one with a decorative image
    When it is read
    Then the answer is 200 with slides ordered by position, ETag "7" and Cache-Control no-store
    And the image slide has an image object with imageUrl, width, height, alt and decorative

  Scenario: Image without alt text is not ready
    Given a content slide with a title and an image that is not decorative and has an empty alt
    When the presentation is read
    Then the slide has ready false and the issue imageAlt image_alt_required

  Scenario: Read an archived presentation
    Given an archived presentation
    When it is read
    Then the answer is 200 with its archivedAt

  Scenario: Rename with the current version
    Given a presentation at version 4
    When it is renamed to "New" with If-Match "4"
    Then the answer is 200 with version 5, updatedBy the caller and ETag "5"
    And a search for "new" finds it

  Scenario: Rename without If-Match
    When a presentation is renamed without If-Match
    Then the answer is 428 version_required and nothing changes

  Scenario: Stale rename
    Given a presentation at version 4
    When it is renamed with If-Match 3
    Then the answer is 409 version_conflict with one detail whose meta matches versionConflictMeta
    And nothing changes

  Scenario: Concurrent renames
    Given a presentation at version 4
    When two renames are sent with If-Match 4
    Then one answer is 200 and the other is 409 version_conflict

  Scenario Outline: Malformed If-Match
    When a presentation is renamed with If-Match <value>
    Then the answer is 400 validation_failed with detail path "If-Match"
    Examples:
      | value              |
      | *                  |
      | W/"4"              |
      | "4", "5"           |
      | 0                  |
      | -1                 |
      | abc                |
      | empty              |
      | 1234567890123456   |

  Scenario: Archive then restore
    Given an active presentation at version 4
    When it is archived
    Then the answer is 200 with archivedAt set and version 5
    And it is listed only with archived=true
    When it is restored
    Then the answer is 200 with archivedAt null and version 6

  Scenario: Archive and restore are idempotent
    Given an archived presentation
    When it is archived again
    Then the summary is returned with the same version, archivedAt and updatedAt
    Given an active presentation
    When it is restored
    Then the summary is returned unchanged

  Scenario: Archive invalidates an editor's version
    Given an editor holding version 4 and another host archives the presentation
    When the editor renames with If-Match 4
    Then the answer is 409 version_conflict

  Scenario: Delete an active presentation
    Given an active presentation
    When it is deleted
    Then the answer is 409 not_archived and nothing is deleted

  Scenario: Delete an archived presentation
    Given an archived presentation with slides and another presentation
    When it is deleted
    Then the answer is 204 with an empty body
    And its row and slides are gone and the other presentation is unchanged
    When it is deleted again or read
    Then the answer is 404 presentation_not_found

  Scenario: Success logs hold only ids
    When a presentation is created, renamed, archived, restored and deleted
    Then each writes one info entry with only requestId, userId, workspaceId and presentationId
    And no log entry contains the title or the search query

  Scenario: Versioned write rolls back on callback error
    Given a presentation at version 4
    When the versioned write runs with a callback that throws
    Then the error propagates and the version stays 4
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | `parseIfMatch`, `toTitleSearch`, cursor encode/decode, limit check, row-to-slide mapper, versioned write (Vitest `*.test.ts`) |
| **Unit Tests (Frontend)** | Not Applicable | Backend-only story; web library is #31 |
| **API Integration Tests** | Required | Every route, role, order of checks, paging, search, versions, archive and delete rules (Vitest `*.spec.ts` against the app with SQLite) |
| **E2E / Playwright Tests** | Not Applicable | No UI in this story; journeys are #33 |
| **Accessibility (WCAG 2.1 AA)** | Not Applicable | No UI |
| **Translations / i18n** | Not Applicable | Fixed English API error messages, no UI strings |
| **Role-Based / Authorization** | Required | Integration: owner, admin, editor, viewer, personal owner, non-member, no session, foreign origin on all 7 routes |
| **Security (OWASP)** | Required | Integration plus unit: workspace scoping (IDOR), LIKE escaping, no input echo in errors, no PII in logs, cursor tampering |

### Unit Tests (Backend)

- **What**: `parseIfMatch` accepts `4` and `"4"`, refuses every AC-8 bad form and 16 digits; `toTitleSearch` for "Café", "CAFÉ", "ﬁ", combining marks; cursor round trip per sort, length at most 80 with 120-code-point titles, refuses malformed and wrong-sort cursors; the limit check at 999 and 1,000; the mapper (migrated config, image null and present, image-alt rule, decorative image with empty alt is ready); the versioned write (success return values, missing row gives `404`, stale gives `409` with meta, callback error leaves the version unchanged).
- **Why**: AC-4, AC-5, AC-6, AC-7, AC-8, AC-12.
- **Watch out for**: services take injectable `now` and `newId` (see `WorkspaceService`); use them for deterministic timestamps. Drizzle transactions with better-sqlite3 must stay synchronous (no `await` inside the callback).

### API Integration Tests

- **What**: AC-1 to AC-11 through HTTP: paging of 60, 50 and 0; every sort with equal timestamps; `archived` filter; the 51 long-title case; deleted cursor row; every invalid query; search table of AC-5; create body and rows; limit at 999/1,000; read with seeded image rows; rename, concurrent rename; archive/restore idempotency; delete rules; `Cache-Control`, `ETag`; each success parsed with its #26 schema; log entries captured with a test logger.
- **Why**: every AC is an HTTP contract.
- **Watch out for**: follow the existing `*.spec.ts` helpers in `apps/server/src/test-support.ts`; send `Origin: PUBLIC_ORIGIN` on state-changing requests; seed 1,000 rows directly through the database rather than 1,000 requests; concurrent renames need two in-flight requests (`Promise.all`).

### Role-Based / Authorization

- **What**: the AC-1 matrix per role and route, the viewer refused before body, `If-Match` and id checks, and the AC-2 order.
- **Why**: AC-1, AC-2.
- **Watch out for**: the personal workspace owner must pass `content.edit` (it is not in `PERSONAL_REFUSED`); never compare role strings, only `requireWorkspace(action)`.

### Security (OWASP)

- **What**: workspace-scoped lookups in every query (`workspace_id = ?`), including the title cursor lookup; `%`, `_` and `\` escaped (`LIKE ? ESCAPE '\'`); no title, query or cursor in error details or logs; error messages fixed.
- **Why**: AC-3, AC-4, AC-5, AC-11.
- **Watch out for**: `toDetails` already hides unknown key names; a custom cursor error must use a fixed message.

## Assumptions

- ASSUMPTION-1 (where the code goes): server code lives in a feature folder `apps/server/src/presentations/` (`presentation-repository.ts`, `presentation-service.ts`, `presentation-routes.ts`, plus helper modules) as in design.md and the existing `workspaces/` folder, not in the `routes/`, `services/`, `repositories/` folders listed in project-config. Routes are added on the workspace router in `app.ts` next to `registerInvitationRoutes`.
- ASSUMPTION-2 (image-alt rule, AC-7 refers to #28 AC-6): #27's row-to-slide mapper implements the common rule from design.md now: a slide with an image that is not decorative and whose alt text is empty after trimming gets the issue `{ path: 'imageAlt', code: 'image_alt_required' }` (appended after the type's issues) and `ready: false`. #28 reuses the mapper. In #27 such slides only exist through seeded rows in tests.
- ASSUMPTION-3 (tie-break direction, AC-4): `updated` orders by `(updated_at DESC, id DESC)`, `created` by `(created_at DESC, id DESC)`, `title` by `(title_search ASC, id ASC)`, with keyset comparisons on the same tuple.
- ASSUMPTION-4 (cursor format, AC-4): an opaque base64url string of a compact delimited payload (sort tag, ms timestamp when needed, id); JSON is too long for the 80-character cap. A cursor whose id is not a UUID, whose timestamp is not an integer, or whose sort tag differs from `sort` is `400 validation_failed` with detail path `cursor` and a fixed message.
- ASSUMPTION-5 (`archived` and `q` with a cursor): the cursor does not bind `archived` or `q`; a cursor reused with other filters still pages by its sort keys. The title cursor lookup ignores `archived_at` (AC-4 says an archived cursor row still pages).
- ASSUMPTION-6 (`new updatedAt`, AC-8 and AC-9): the write sets `updated_at` to the service clock's now; tests that assert a newer value use an injected clock that advances. `updatedAt` in responses is ISO 8601 in UTC with ms.
- ASSUMPTION-7 (slide row timestamps, AC-6): the created slide's `created_at` and `updated_at` equal the presentation's `created_at`.
- ASSUMPTION-8 (version conflict meta, AC-8): `updatedBy` in the meta is the current `updated_by` user's display name, or `null` when that user was deleted; `updatedAt` is the row's current `updated_at`.
- ASSUMPTION-9 (`ETag` format): `ETag` is the strong form `"<version>"` on create (`201`), read (`200`) and rename (`200`); archive and restore return no `ETag` (AC-9 does not ask for one).
- ASSUMPTION-10 (bodies over the app body limit): "the body is ignored" (AC-2) applies within the existing app-wide `limitBody()`; a body over that limit keeps answering `413 payload_too_large` as on every route today.
- ASSUMPTION-11 (stored config that cannot be read, AC-7): writes always go through `parseDraft`, so a stored config that `parseDraft` rejects is a server fault and surfaces as `500 internal_error`, logged as unexpected, consistent with design.md's `snapshot()` rule.
- ASSUMPTION-12 (repeated query parameter, AC-4): when a parameter is repeated (`sort=title&sort=created`), the route reads the first value, as Hono's `c.req.query()` does; this is not an error case.
- ASSUMPTION-13 (fixed error messages, AC-11): new messages follow the existing style, for example "Presentation not found.", "If-Match header required.", "The presentation was changed by someone else.", "Presentation limit reached.", "Archive the presentation before deleting it."

## Discovered Requirements

None out of scope. The `415` status that design.md also adds to `ErrorStatus` belongs to #29.

## Open Questions

None.
