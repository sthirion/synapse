# Requirements: 28 — Versioned slide editing and snapshot

- **Tracker story**: [#28](https://github.com/sthirion/synapse/issues/28)
- **Mode**: Approved AC (copied verbatim from `context.md`, refinement marker `ac-sha256=b9909d25…`)
- **Scope**: Backend only (`apps/server`, `packages/shared` contracts already exist)
- **Predecessor**: #27 Presentation library API (merged). **Successors**: #29 (images), #33 (E2E), #35 (live engine uses `snapshot()`)
- **Out of scope**: image upload, serving and cleanup (#29); presentation duplicate and copy (#30); the web editor (#32); a `createSlideRegistry` check for reserved config field names (#26 follow-up); any HTTP route for `snapshot()` (#35)

## Requirements

- **REQ-PRES-201**: The system shall let a host with `content.edit` add, update, delete, duplicate and reorder the slides of a presentation of their workspace, each operation guarded by the presentation `If-Match` version and applied in one synchronous transaction. Actor: host (owner, admin, editor; owner of a personal workspace). Precondition: signed in, member of the workspace, presentation exists in it. Priority: Must. Story: #28.
- **REQ-PRES-202**: The system shall keep slide positions contiguous (0 to n-1) after every slide operation, and roll back every refused operation. Priority: Must.
- **REQ-PRES-203**: The system shall validate slide configs against the slide type's draft schema on save and report readiness (`ready`, `issues`) computed by the one row-to-slide mapper, including the image alt rule. Priority: Must.
- **REQ-PRES-204**: The system shall provide `PresentationService.snapshot(workspaceId, presentationId)` returning plain, workspace-scoped, one-version data for the live engine, not reachable over HTTP. Priority: Must.

## Acceptance Criteria (approved, verbatim)

All routes are under `/api/workspaces/:workspaceId/presentations/:presentationId`, registered on the workspace sub-router, each with exactly one `requireWorkspace('content.edit')`. Every route needs `If-Match: <version>` (rules of #27 `parseIfMatch`), runs in one synchronous transaction through #27's versioned write, and on success increments the presentation `version`, sets its `updatedAt` and `updatedBy` to now and the caller, and answers with the new version in the body and `ETag: "<version>"`. "Host" means a signed-in member of the workspace.

| Route | Body | Success |
| --- | --- | --- |
| `POST /slides` | `addSlideRequest` | `201 slideMutationResponse` |
| `PATCH /slides/:slideId` | `updateSlideRequest` | `200 slideMutationResponse` |
| `DELETE /slides/:slideId` | none (ignored) | `200 versionResponse` |
| `POST /slides/:slideId/duplicate` | none (ignored) | `201 slideMutationResponse` |
| `PUT /slide-order` | `reorderSlidesRequest` | `200 versionResponse` |

**AC-1: Authorization**

- Given an owner, admin or editor of an organization workspace, or the owner of a personal workspace, when they call any slide route with valid input, then it succeeds.
- Negative: given a viewer, when they call any slide route, then the response is `403 forbidden` and nothing changes (no version bump), even when the body is invalid, `If-Match` is missing or the ids are unknown.
- Negative: given a non-member or an unknown or malformed workspace id, then `404 workspace_not_found`; without a session, `401 unauthenticated`; from another origin, `403 origin_rejected`.

**AC-2: Order of checks**

- Given several failing checks, when a slide route is called, then the first answer is, in order: `403 origin_rejected`, `401 unauthenticated`, `404 workspace_not_found`, `403 forbidden`, `400 validation_failed` (body schema; add, update, reorder only), `400 unknown_slide_type` (add only), `428 version_required` or `400 validation_failed` with detail path `If-Match`, `404 presentation_not_found`, `409 version_conflict`, then the route's own rules (`404 slide_not_found`, `404 image_not_found`, `400 validation_failed` for the draft config, add position or slide set, `409 slide_limit_reached`).
- Given a route's own rule fails (after the version check), when the transaction ends, then it is rolled back: the version, `updatedAt`, `updatedBy` and every slide row are unchanged.
- Given `DELETE` or duplicate with a body (valid JSON, invalid JSON, any content type), then the body is ignored.
- Negative: given a body over 102,400 bytes, then `413 payload_too_large` and nothing changes.

**AC-3: Version check and concurrency**

- Given a presentation at version 5, when any slide operation is sent with `If-Match: 5` (or `"5"`), then it succeeds, the body's `version` is 6 and `ETag` is `"6"`.
- Negative: given no `If-Match`, then `428 version_required`; given `If-Match: 4`, then `409 version_conflict` with the #27 AC-8 detail (`currentVersion` 5, `updatedBy`, `updatedAt`); nothing changes in either case.
- Negative: given two slide operations (same or different routes) with the same `If-Match: 5` sent together, then exactly one succeeds and the other gets `409 version_conflict` with `currentVersion` 6.
- Given an archived presentation, when a slide operation is sent with the current version, then it succeeds and the presentation stays archived.

**AC-4: Slide lookup is scoped**

- Negative: given a `slideId` that is unknown, malformed (for example `abc`), or belongs to another presentation (same or other workspace), when update, delete or duplicate is called with the current version, then `404 slide_not_found` and nothing changes (never `400`).
- Negative: given a `presentationId` of another workspace, unknown or malformed, then `404 presentation_not_found`.

**AC-5: Add a slide**

- Given a presentation at version 5 with 3 slides, when `POST /slides` is sent with `If-Match: 5` and `{ "type": "content" }`, then `201` returns the new slide at position 3 with `configVersion` 1, config `{ "title": "", "body": "" }`, `ready: false`, the `title_or_body_required` issue, `notes` `""` and `image` null, and `version` 6.
- Given `{ "type": "content", "position": 1 }`, then the new slide is at position 1, the former slides 1 and 2 move to 2 and 3, and positions are 0 to 3 with no gap or repeat.
- Given `position` equal to the slide count, then the slide is added at the end; given a presentation with no slides and no `position`, then it is added at position 0.
- Given the stored row, when it is read, then `config`, `config_version` and `ready` are the result of `registry.parseDraft(type, configVersion, defaultConfig())`.
- Negative: given `{ "type": "quiz-choice" }` (not registered), then `400 unknown_slide_type`, before `If-Match` is checked, and nothing changes.
- Negative: given `position` greater than the slide count (for example 4 with 3 slides), then `400 validation_failed` with detail path `position`; given `position` 100, `-1`, `1.5` or an unknown key, then `400 validation_failed` (schema).
- Negative: given 99 slides, then the add succeeds; given 100, then `409 slide_limit_reached` and nothing changes. The count runs in the same transaction as the insert.

**AC-6: Update a slide**

- Given a `content` slide, when `PATCH` is sent with `{ "config": { "title": "Hi", "body": "" } }`, then `200` returns the slide with that config, `ready: true` and `issues: []`; the config replaces the stored config as a whole (no merge), and fields not in the body (`notes`, image fields) are unchanged.
- Given a config that passes the draft schema but is incomplete (for example `{ "title": "", "body": "" }`), then it is saved, with `ready: false` and the type's issues.
- Given `notes` of 2,000 code points, then it is saved (cleaned as #26 AC-11); 2,001 gives `400 validation_failed` with detail path `notes` (schema). Given `imageAlt` of 250 code points, it is saved trimmed; 251 gives `400 validation_failed` with detail path `imageAlt`.
- Given any update, when the row is written, then the stored `config`, `config_version` and `ready` are the `parseDraft` result for the slide's type at the type's current `configVersion` (when the body has no `config`, the stored config is re-parsed, so an older stored version is migrated on this save), `slides.updated_at` is now, and the stored `ready` equals the response's `ready`.
- Negative: given a config that fails the draft schema (title of 151 code points, a number for `title`, an unknown key, `null`), then `400 validation_failed` with each detail path prefixed `config.` (for example `config.title`), no config text in the details, and nothing changes (version included).
- Negative: given `{}`, or only unknown keys, then `400 validation_failed` (schema).
- Image reference (the contract #29 builds on): a slide refers to an image only through `slides.image_id` (FK `images.id`, set null), `slides.image_alt` and `slides.image_decorative`, set through the request fields `imageId` (UUID or `null`), `imageAlt` and `imageDecorative`, and returned through #27's mapper as `image: { id, url: imageUrl(workspaceId, imageId), width, height, alt, decorative }` or `null`.
  - Given an `images` row of this workspace, when `{ "imageId": "<id>" }` is sent, then `image` holds it.
  - Given `imageId` changes (to another id or to `null`), when the body does not also set `imageAlt` or `imageDecorative`, then those reset to `""` and `false`; given the same id as stored, nothing resets.
  - Given `{ "imageId": null }`, then `image` is `null` and the `images` row is untouched (#29 cleans up).
  - Given `imageAlt` or `imageDecorative` while the slide has no image, then they are stored and `image` stays `null`.
  - Negative: given an `imageId` that is unknown or belongs to another workspace, then `404 image_not_found` and nothing changes.
- Image alt readiness: given a slide with an image, `decorative` false and an empty `alt`, then `ready` is `false` and `issues` holds `{ "path": "imageAlt", "code": "image_alt_required" }` in addition to the type's issues; with a non-empty `alt` or `decorative` true, this issue is absent.
- Issue paths: a `ConfigIssue` path is a path inside `config` (as #26 defines), except the slide-level paths `notes`, `imageId`, `imageAlt` and `imageDecorative`, which name the `updateSlideRequest` field. These four names are reserved: a slide type's config must not have a top-level field with one of them (a check in `createSlideRegistry` is a #26 follow-up), so #32 can map every issue to one field.

**AC-7: Delete a slide**

- Given slides A, B, C at positions 0, 1, 2, when B is deleted with the current version, then `200` returns `{ version }`, B's row is gone and A and C are at 0 and 1.
- Given a presentation with one slide, when it is deleted, then `200` and the presentation has no slides (`slideCount` 0).
- Given a deleted slide that used an image, then the `images` row is untouched.
- Negative: deleting the same slide again with the new version gives `404 slide_not_found`.

**AC-8: Duplicate a slide**

- Given slides A, B, C, when B is duplicated with the current version, then `201` returns the copy at position 2, C moves to 3, and the copy has a new id, B's `type`, `configVersion`, `config`, `ready`, `issues`, `notes` and the same `image` (same image id, alt and decorative; the image is shared, not copied).
- Given the duplicated row, then `created_at` and `updated_at` are now and the original is unchanged.
- Negative: given 100 slides, then `409 slide_limit_reached` and nothing changes.

**AC-9: Reorder slides**

- Given slides A, B, C, when `PUT /slide-order` is sent with `{ "slideIds": [C, A, B] }` and the current version, then `200` returns `{ version }` and a read lists C, A, B at positions 0, 1, 2.
- Given the current order, when it is sent, then `200` and the version is still incremented.
- Negative: given a list missing B, with an extra id (unknown or of another presentation), or of a different length, then `400 validation_failed` with detail path `slideIds`, no id in the details, and nothing changes.
- Negative: given a repeated id, an empty list or a non-UUID, then `400 validation_failed` (schema).

**AC-10: Contiguous positions**

- Given a presentation after any sequence of add (end and middle), duplicate, delete and reorder, when it is read, then its slides have positions exactly 0 to n-1 with no gap or repeat, in the order the operations imply.
- Negative: given a refused operation in that sequence (for example `409 slide_limit_reached` or a stale `409 version_conflict`), when the presentation is read, then the positions are those before it.

**AC-11: `snapshot()` for the live engine**

- Given a presentation of workspace W, when `PresentationService.snapshot(W, presentationId)` is called, then it returns `{ presentationId, title, version, archivedAt, slides }`, where `slides` is ordered by position and each is `{ id, position, type, configVersion, config, ready, issues, notes, image }` with `image: { id, width, height, alt, decorative }` or `null` (no URL), built by #27's mapper and the same readiness as AC-6 (an older config is returned migrated).
- Given the snapshot, when the presentation is edited afterwards, then the returned object is unchanged (plain data, no shared references); it is read in one transaction, so it reflects one version.
- Given a presentation with no slides, then `slides` is `[]`; given an archived one, it is returned with its `archivedAt` (the caller decides).
- Negative: given a stored slide that `parseDraft` refuses (unknown type, newer `configVersion`, failing draft config; the API cannot write one), when `snapshot()` is called, then it throws that error unchanged and returns no partial snapshot; the caller (#35) maps it (for an HTTP route, to `500 internal_error` logged with ids only, as #27 does for reads).
- Negative: given an unknown id or a presentation of another workspace, then it throws `PresentationNotFoundError`. It checks no permission (the caller, #35, guards with `session.run`) and is not reachable over HTTP: no route answers with it.

**AC-12: Errors and logging**

- Given each new error, then it uses the `ApiError` body with a fixed message: `slide_not_found` 404, `image_not_found` 404, `unknown_slide_type` 400, `slide_limit_reached` 409; draft failures are `ValidationError`. The shared `UnknownSlideTypeError` names the type in its own message (#26), so `mapError` answers it with a fixed message and never passes `err.message` into the response body or the log.
- Given a successful operation, then one `info` log entry (`slide_added`, `slide_updated`, `slide_deleted`, `slide_duplicated`, `slides_reordered`) holds only `requestId`, `userId`, `workspaceId`, `presentationId` and, except for reorder, `slideId`; no config, notes or alt text is logged.
- Given every success response, when it is parsed with its #26 schema, then it passes.
- Negative: given a refused request (draft failure, unknown type, unknown slide or image id), when the error body and the log are read, then neither holds the submitted config, notes, alt text, type name or ids from the body.

## API Contract Examples

Base path `/api/workspaces/{workspaceId}/presentations/{presentationId}`. Every request carries `If-Match: 5` (or `"5"`) and the session cookie; state-changing requests carry the app `Origin`.

```text
POST /slides            If-Match: 5     {"type":"content","position":1}
201  ETag: "6"
```

```json
{
  "slide": {
    "id": "9b2e0c1a-4f5d-4b8e-9a77-3c1d2e5f6a70",
    "position": 1,
    "type": "content",
    "configVersion": 1,
    "config": { "title": "", "body": "" },
    "ready": false,
    "issues": [{ "path": "title", "code": "title_or_body_required" }],
    "notes": "",
    "image": null
  },
  "version": 6
}
```

```text
PATCH /slides/{slideId} If-Match: 6     {"config":{"title":"Hi","body":""},"imageId":"<uuid>"}
200  ETag: "7"   {"slide":{..., "ready":false, "issues":[{"path":"imageAlt","code":"image_alt_required"}],
                  "image":{"id":"<uuid>","url":"/api/workspaces/<ws>/images/<uuid>","width":640,"height":480,
                  "alt":"","decorative":false}}, "version":7}
DELETE /slides/{slideId}           If-Match: 7   200 ETag: "8"  {"version":8}
POST /slides/{slideId}/duplicate   If-Match: 8   201 ETag: "9"  {"slide":{...},"version":9}
PUT /slide-order   If-Match: 9  {"slideIds":["<C>","<A>","<B>"]}   200 ETag: "10" {"version":10}
```

Error bodies (fixed messages, details only where shown):

```json
{ "error": { "code": "slide_not_found", "message": "Slide not found." } }
```

```json
{
  "error": {
    "code": "validation_failed",
    "message": "Request is invalid.",
    "details": [{ "path": "config.title", "message": "Must be at most 150 characters." }]
  }
}
```

```json
{
  "error": {
    "code": "version_conflict",
    "message": "The presentation was changed by someone else.",
    "details": [
      {
        "path": "version",
        "message": "conflict",
        "meta": { "currentVersion": 6, "updatedBy": "Ada", "updatedAt": "2026-12-23T10:00:00.000Z" }
      }
    ]
  }
}
```

Snapshot (service call, no HTTP):

```typescript
snapshot(workspaceId: string, presentationId: string): {
  presentationId: string; title: string; version: number; archivedAt: string | null;
  slides: Array<{ id; position; type; configVersion; config; ready; issues; notes;
    image: { id; width; height; alt; decorative } | null }>;
}
```

## BDD Scenarios

```gherkin
Feature: Versioned slide editing

  Background:
    Given a signed-in editor of organization workspace W
    And a presentation P of W at version 5 with content slides A, B, C at positions 0, 1, 2

  Scenario: Editor adds a slide at the end
    When the editor sends POST /slides with If-Match 5 and {"type":"content"}
    Then the response is 201 with ETag "6"
    And the slide is at position 3 with the default config, ready false and the issue title_or_body_required
    And the body version is 6 and P's updatedBy is the editor

  Scenario: Editor adds a slide in the middle
    When the editor sends POST /slides with If-Match 5 and {"type":"content","position":1}
    Then the new slide is at position 1 and B and C are at 2 and 3

  Scenario: Add to an empty presentation
    Given P has no slides
    When the editor sends POST /slides with the current version and {"type":"content"}
    Then the new slide is at position 0

  Scenario: Add with an unregistered type is refused before the version check
    When the editor sends POST /slides without If-Match and {"type":"quiz-choice"}
    Then the response is 400 unknown_slide_type with a fixed message not naming the type
    And P is still at version 5

  Scenario: Add with a position past the end is refused and rolled back
    When the editor sends POST /slides with If-Match 5 and {"type":"content","position":4}
    Then the response is 400 validation_failed with detail path position
    And P is still at version 5 with 3 slides

  Scenario Outline: Add with an invalid position fails the schema
    When the editor sends POST /slides with If-Match 5 and {"type":"content","position":<position>}
    Then the response is 400 validation_failed
    Examples:
      | position |
      | 100      |
      | -1       |
      | 1.5      |

  Scenario: Add at the slide limit is refused
    Given P has 100 slides
    When the editor sends POST /slides with the current version
    Then the response is 409 slide_limit_reached and nothing changes

  Scenario: Add at 99 slides succeeds
    Given P has 99 slides
    When the editor sends POST /slides with the current version
    Then the response is 201 and P has 100 slides

  Scenario: Editor updates a config to ready
    When the editor sends PATCH /slides/A with If-Match 5 and {"config":{"title":"Hi","body":""}}
    Then the response is 200 with ready true and no issues
    And A's notes and image fields are unchanged and slides.ready is true

  Scenario: Draft failure is refused without echoing input
    When the editor sends PATCH /slides/A with If-Match 5 and a title of 151 code points
    Then the response is 400 validation_failed with detail path config.title
    And the details hold no config text and P is still at version 5

  Scenario: Notes and alt text limits
    When the editor sends PATCH /slides/A with notes of 2,001 code points
    Then the response is 400 validation_failed with detail path notes
    When the editor sends PATCH /slides/A with imageAlt of 251 code points
    Then the response is 400 validation_failed with detail path imageAlt

  Scenario: An empty update body is refused
    When the editor sends PATCH /slides/A with If-Match 5 and {}
    Then the response is 400 validation_failed

  Scenario: Setting an image makes the slide need alt text
    Given an images row I of W
    When the editor sends PATCH /slides/A with {"imageId":"I"}
    Then image holds I with its url, width and height, alt "" and decorative false
    And ready is false with the issue {"path":"imageAlt","code":"image_alt_required"}

  Scenario: Changing the image resets alt and decorative
    Given A has image I with alt "Cat" and decorative true
    When the editor sends PATCH /slides/A with {"imageId":null}
    Then image is null, image_alt is "" and image_decorative is false
    And the images row I still exists

  Scenario: An image of another workspace is refused
    When the editor sends PATCH /slides/A with the imageId of another workspace's image
    Then the response is 404 image_not_found and nothing changes

  Scenario: Editor deletes a slide
    When the editor sends DELETE /slides/B with If-Match 5 and an invalid JSON body
    Then the response is 200 {"version":6}
    And A and C are at positions 0 and 1
    When the editor sends DELETE /slides/B with If-Match 6
    Then the response is 404 slide_not_found and P is still at version 6

  Scenario: Editor duplicates a slide
    Given B has an image I
    When the editor sends POST /slides/B/duplicate with If-Match 5
    Then the response is 201 with a copy at position 2 sharing image I and B's config and notes
    And C is at position 3 and B is unchanged

  Scenario: Duplicate at the slide limit is refused
    Given P has 100 slides
    When the editor duplicates one with the current version
    Then the response is 409 slide_limit_reached and nothing changes

  Scenario: Editor reorders slides
    When the editor sends PUT /slide-order with If-Match 5 and {"slideIds":[C, A, B]}
    Then the response is 200 {"version":6} and a read lists C, A, B at 0, 1, 2

  Scenario Outline: Reorder with a wrong slide set is refused
    When the editor sends PUT /slide-order with If-Match 5 and <list>
    Then the response is 400 validation_failed with detail path slideIds and no id in the details
    And P is still at version 5
    Examples:
      | list                                      |
      | [A, C]                                    |
      | [A, B, C, X] where X is unknown           |
      | [A, B, Y] where Y is a slide of another P |

  Scenario: Reorder with a repeated id fails the schema
    When the editor sends PUT /slide-order with [A, A, B]
    Then the response is 400 validation_failed

  Scenario Outline: Slide id that is not in this presentation
    When the editor calls <route> for slide id <slideId> with If-Match 5
    Then the response is 404 slide_not_found and P is still at version 5
    Examples:
      | route                  | slideId                       |
      | PATCH /slides/:id      | abc                           |
      | DELETE /slides/:id     | an unknown UUID               |
      | POST /slides/:id/dup.. | a slide of another workspace  |

  Scenario: Stale version is refused
    When the editor sends DELETE /slides/B with If-Match 4
    Then the response is 409 version_conflict with currentVersion 5, updatedBy and updatedAt

  Scenario: Missing version is refused
    When the editor sends PUT /slide-order without If-Match
    Then the response is 428 version_required

  Scenario: Two concurrent operations with the same version
    When two slide operations with If-Match 5 are sent together
    Then exactly one succeeds and the other gets 409 version_conflict with currentVersion 6

  Scenario: Archived presentation can be edited
    Given P is archived
    When the editor adds a slide with the current version
    Then the response is 201 and P is still archived

  Scenario: Viewer is refused before any other check
    Given a viewer of W
    When the viewer sends POST /slides without If-Match and an invalid body
    Then the response is 403 forbidden and P is still at version 5

  Scenario: Non-member and unauthenticated callers
    When a non-member calls any slide route
    Then the response is 404 workspace_not_found
    When a caller without a session calls any slide route
    Then the response is 401 unauthenticated

  Scenario: Oversized body
    When the editor sends PATCH /slides/A with a body over 102,400 bytes
    Then the response is 413 payload_too_large and nothing changes

  Scenario: Positions stay contiguous over a sequence
    When the editor adds at the end, adds in the middle, duplicates, deletes and reorders
    And one add is refused with 409 slide_limit_reached or a stale version
    Then a read lists positions exactly 0 to n-1 in the implied order
```

```gherkin
Feature: Presentation snapshot for the live engine

  Scenario: Snapshot returns plain ordered data without URLs
    Given a presentation P of workspace W with slides A and B, B with image I
    When PresentationService.snapshot(W, P) is called
    Then it returns presentationId, title, version, archivedAt and slides A, B in position order
    And B's image is {id, width, height, alt, decorative} without url

  Scenario: Snapshot is detached from later edits
    Given a snapshot of P at version 5
    When a slide of P is updated
    Then the earlier snapshot object is unchanged

  Scenario: Snapshot of an empty presentation
    Given P has no slides
    When snapshot is called
    Then slides is an empty list

  Scenario: Snapshot of another workspace's presentation
    When snapshot(W, an id of another workspace) is called
    Then it throws PresentationNotFoundError

  Scenario: Snapshot with an unreadable stored slide
    Given a stored slide with an unregistered type
    When snapshot is called
    Then it throws the parseDraft error unchanged and returns no partial snapshot

  Scenario: Snapshot has no HTTP route
    When any GET under /api for a snapshot path is called
    Then no route answers with snapshot data
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | Service: position insert/shift, delete compaction, duplicate placement, reorder set check, limit check in the transaction, image reset rules, stored `ready` equals mapped `ready`, rollback on every own-rule failure; `snapshot()` shape, detachment, errors; `mapError` for the new errors and the shared `UnknownSlideTypeError` (fixed message, no log of `err.message`); config detail path prefixing |
| **Unit Tests (Frontend)** | Not Applicable | Backend-only story; the editor is #32 |
| **API Integration Tests** | Required | Every route (`*.spec.ts`): happy path with `ETag` and schema parse (AC-12), order of checks (AC-2), `428`/`409`/conflict meta, concurrent requests, scoped slide/presentation/image lookups, `413`, ignored bodies on delete and duplicate, success and refusal log content, AC-10 sequence |
| **E2E / Playwright Tests** | Not Applicable | No UI in this story; editor journeys are #33 |
| **Accessibility (WCAG 2.1 AA)** | Not Applicable | No UI. The `image_alt_required` readiness rule (AC-6) is covered by the unit and integration rows |
| **Translations / i18n** | Not Applicable | API returns stable codes and fixed English messages; the web translates codes (#32) |
| **Role-Based / Authorization** | Required | Integration: owner, admin, editor, personal owner succeed; viewer `403` with no version bump even with invalid body or missing `If-Match`; non-member, unknown and malformed workspace id `404`; no session `401`; foreign origin `403 origin_rejected` |
| **Security (OWASP)** | Required | Integration: no submitted config, notes, alt, type name or ids in error bodies or logs (AC-12); cross-workspace slide, presentation and image ids answer `404`; body limit `413`; strict schemas refuse unknown keys; `snapshot()` unreachable over HTTP |

### Required rows in detail

- **Unit Tests (Backend)**
  - What: the service operations against a real in-memory repository (the #27 test support), `snapshot()`, `mapError`.
  - Why: AC-5 to AC-11, AC-12 first bullet.
  - Watch out for: the `versionedWrite` callback must stay synchronous (it throws a `TypeError` for a Promise); positions have a non-unique index, so shift with plain updates inside the transaction; compute the stored `ready` through `toSlide` (image alt rule included) after the image join, not from `parseDraft` alone; `parseDraft` throws a `ZodError` for a bad draft, which must become `ValidationError` with `config.` paths through `toDetails` (unknown-key names are not echoed); `snapshot()` must copy data (no row or registry object reuse) and drop `url` from the mapper's image.
- **API Integration Tests**
  - What: HTTP behavior per route through `createApp` and the #27 helpers (`presentation-http-test-support.ts`, `seedImage` in `presentation-library-write.spec.ts`).
  - Why: AC-1 to AC-10, AC-12.
  - Watch out for: body schema parse runs before `parseIfMatch` (same order as the #27 rename route); the add route checks the type with `registry.get` before `If-Match`; `DELETE` and duplicate must not call `parseJsonBody`; images rows must be seeded directly (#29 has no upload yet); concurrency test with `Promise.all` of two requests.
- **Role-Based / Authorization**
  - What: each of the five routes with every role and the guard failures.
  - Why: AC-1, AC-2.
  - Watch out for: exactly one `requireWorkspace('content.edit')` per route; `403` must precede body and `If-Match` checks.
- **Security (OWASP)**
  - What: captured logs and error bodies for refused requests; cross-workspace ids.
  - Why: AC-4, AC-6 image negative, AC-11, AC-12.
  - Watch out for: `describeUnexpected` logs `error.message`, so the shared `UnknownSlideTypeError` must be mapped (not left unexpected) to keep the type name out of the log; `requestLog` logs the URL path, which holds route ids but no body ids.

## Assumptions

- ASSUMPTION-1 (AC-12, AC-11): `mapError` maps the shared `UnknownSlideTypeError` to `400 unknown_slide_type` with a fixed message and without logging. The add route also checks the type with `registry.get` before `If-Match`, so a stored unknown type only reaches it from reads; `snapshot()` still throws the original error and #35 maps it to `500`.
- ASSUMPTION-2 (AC-6 negative, config `null` or an unknown key): when the Zod issue has an empty path inside the config, the detail path is `config` (no trailing dot).
- ASSUMPTION-3 (AC-6 image reset): each of `imageAlt` and `imageDecorative` resets independently when the image id changes and the body does not set that field.
- ASSUMPTION-4 (AC-9): slide ids are compared case-insensitively (lowercased), matching the repeat check in `reorderSlidesRequest`; stored ids are lowercase UUIDs.
- ASSUMPTION-5 (AC-4): a malformed `slideId` is looked up like any other and simply not found; no path-parameter schema runs on it.
- ASSUMPTION-6 (AC-11): the snapshot type is a server type exported from the presentations module (not a `@synapse/shared` schema), since only the server's live engine uses it; `archivedAt` is an ISO string or `null` like the summary.
- ASSUMPTION-7 (AC-12 logs): the success log is written after the transaction commits; a refused request writes no `slide_*` entry.
- ASSUMPTION-8 (AC-5, AC-8): the slide count for the limit check and the position check are read inside the versioned-write callback, so they see the same version as the bump.

## Discovered Requirements

- `createSlideRegistry` should refuse a slide type whose config has a top-level field named `notes`, `imageId`, `imageAlt` or `imageDecorative` (named in AC-6 as a #26 follow-up; not tracked yet).

## Open Questions

None.

## Tracker Verdict

Not needed (approved AC copied verbatim; no conflict with the current codebase).
