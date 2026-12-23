# Requirements: 30 — Duplicate and copy presentations

- **Tracker story**: [#30](https://github.com/sthirion/synapse/issues/30)
- **Mode**: Approved AC (copied verbatim from `context.md`; refinement marker `ac-sha256=354e53bb…afe1`)
- **Scope**: Backend (`apps/server`; shared schemas already exist in `packages/shared`)
- **Feature**: presentation-editor-and-library (`design.md` route table rows for duplicate and copy, "Copy building blocks")
- **Predecessor**: #29 Image uploads and cleanup (merged): `ImageService.prepareCopy`, `insertPrepared`, `PreparedCopy.release()` / `discard()`
- **Successor**: #33 E2E journeys (UI flows for duplicate and copy are tested there); #31 builds the copy dialog

## Requirement

REQ-PRES-030: The system shall let a host with `content.edit` in a workspace duplicate a presentation inside that workspace (images shared) or copy it to another workspace where the host has `content.edit` (image files copied or reused by `sha256`), subject to the target's presentation limit, image storage quota and a shared per-user rate limit.

- Precondition: the caller is signed in and a member of the source workspace with `content.edit`.
- Actor: host (owner, admin or editor of an organization workspace, or owner of a personal workspace).
- Priority: Must.
- Tracker Story: 30.

## Acceptance Criteria (approved, verbatim)

Both routes are under `/api/workspaces/:workspaceId/presentations/:presentationId`, registered on the workspace sub-router, each with exactly one `requireWorkspace('content.edit')` for the source workspace (the path's `:workspaceId`). Neither route needs or reads `If-Match`. "Host" means a signed-in member of the source workspace.

| Route | Body | Success |
| --- | --- | --- |
| `POST /duplicate` | none (ignored) | `201 presentationSummaryResponse` |
| `POST /copy` | `copyPresentationRequest` | `201 copyPresentationResponse` |

**AC-1: Authorization in the source workspace**

- Given an owner, admin or editor of an organization workspace, or the owner of a personal workspace, when they duplicate a presentation of that workspace, or copy it to a workspace where they have `content.edit`, then `201`.
- Negative: given a viewer of the source workspace, when they call duplicate or copy, then `403 forbidden` and nothing is created, even when the body is invalid, the target is unknown or the presentation id is unknown; the rate limit is not consumed.
- Negative: given a non-member of the source workspace (or an unknown or malformed source workspace id), then `404 workspace_not_found`; without a session, `401 unauthenticated`; from another origin, `403 origin_rejected`.

**AC-2: Authorization in the target workspace (copy only)**

- Given a valid body, when copy runs, then the target is checked with the same membership lookup as `requireWorkspace` (`findMembership(targetWorkspaceId, userId)`, read on this request) and `can(role, 'content.edit', kind)`; no role string is compared.
- Given an owner, admin or editor of an organization target, or the caller's own personal workspace as target, then the copy proceeds.
- Negative: given a target where the caller is a viewer, then `403 forbidden` and nothing is created.
- Negative: given a target the caller is not a member of, an unknown target UUID, or another user's personal workspace, then `404 workspace_not_found` with the same body as an unknown id, so target ids cannot be probed; nothing is created.
- Given the target check passed, when the write transaction runs, then it reads the target membership again and answers `404 workspace_not_found` or `403 forbidden` the same way when it no longer allows the copy (member removed, role lowered or workspace deleted meanwhile); the transaction rolls back and `discard()` runs.

**AC-3: Order of checks**

- Given several failing checks on duplicate, then the first answer is, in order: `403 origin_rejected`, `401 unauthenticated`, `404 workspace_not_found`, `403 forbidden`, `404 presentation_not_found`, `429 rate_limited`, `409 presentation_limit_reached`.
- Given several failing checks on copy, then the first answer is, in order: `403 origin_rejected`, `401 unauthenticated`, `404 workspace_not_found` (source), `403 forbidden` (source), `400 validation_failed` (body), `404 workspace_not_found` (target), `403 forbidden` (target), `404 presentation_not_found`, `429 rate_limited`, `409 presentation_limit_reached` (target), `409 storage_quota_exceeded` (target).
- Given duplicate with a body (valid JSON, invalid JSON, any content type) or either route with an `If-Match` header (any value), then the body of duplicate and the header are ignored.

**AC-4: Source lookup is scoped**

- Negative: given a presentation of workspace B and a host who is a member of A and B, when its id is used under A for duplicate or copy, then `404 presentation_not_found` and nothing is created.
- Negative: given an unknown UUID or a malformed id (for example `abc`), then `404 presentation_not_found` (never `400`).

**AC-5: Duplicate within the workspace**

- Given an active or archived presentation "Quiz" with slides, notes and images, when it is duplicated, then `201` returns `presentationSummaryResponse` with a new id, title `Copy of Quiz`, the source's `slideCount`, `version` 1, `updatedBy` the caller, `createdAt` equal to `updatedAt` (now) and `archivedAt` null.
- Given the new rows, then the presentation row has `workspace_id` the source workspace, `title_search` from `toTitleSearch` of the new title, `settings` equal to the source's, `created_by` and `updated_by` the caller; each slide follows #28 AC-8 (new id, same `position`, `type`, `config_version`, `config`, `ready`, `notes`, `image_id`, `image_alt`, `image_decorative`; `created_at` and `updated_at` now). The image ids are the same (shared); no image row or file is added.
- Given a source with no slides, then the duplicate has `slideCount` 0.
- Given the source, after the duplicate, then its row (version, `updatedAt`, `updatedBy`, `archivedAt`) and its slides are unchanged.
- Given the reads and writes, then the source presentation and slides are read, the limit counted and the new rows inserted in one synchronous transaction, so the duplicate matches the source at one version.
- Negative: given the workspace at 1,000 presentations, when a presentation is duplicated, then `409 presentation_limit_reached` and no presentation or slide row is added (AC-9).

**AC-6: Duplicate title**

- Given a source title `T`, then the new title is `Copy of ` followed by `T`, cut to 120 code points (`PRESENTATION_TITLE_MAX_LENGTH`) and then trimmed at the end, so it always passes `presentationTitleSchema`.
- Given a 112-code-point title, then the new title is 120 code points and ends with the source's last code point; given a 113-code-point title, then the source's last code point is dropped.
- Given a title whose cut ends on a space, then the trailing space is removed.
- Given a title of 120 emoji (each one code point), then the result is 120 code points with no broken surrogate.
- Given `Copy of Quiz`, when it is duplicated again, then the title is `Copy of Copy of Quiz`.
- Negative: given a source title of 120 code points, when it is duplicated, then the answer is `201` (never `400 validation_failed`), and the new title is 120 code points.

**AC-7: Copy to another workspace**

- Given an editor of source W1 and target W2, when `POST /copy` is sent with `{ "targetWorkspaceId": "<W2>" }`, then `201` returns `copyPresentationResponse` with `workspaceId` W2 and a summary with a new id, the source's title unchanged, the source's `slideCount`, `version` 1, `updatedBy` the caller and `archivedAt` null; the presentation is listed in W2's library and not in W1's.
- Given the new rows, then the presentation row has `workspace_id` W2, `title_search` from `toTitleSearch`, the source's `settings`; each slide follows #28 AC-8 except `image_id`, which is the target id from the map that `insertPrepared` returned (never the planned id from `prepareCopy`); a slide without an image keeps `image_id` null.
- Given source images, then each is copied into W2 with a new id and its own file under `DATA_DIR/images/<W2>/`, or, when W2 already has an image with the same `sha256`, the slide uses that W2 image (no new file); a later read of the copy in W2 returns image urls built with W2 (`imageUrl(W2, id)`), and a `GET` of each url as a W2 member returns `200`.
- Given a source with no images, then no file is written and no image row is added.
- Given an archived source, then the copy is active; the source is unchanged (row and slides).
- Given `targetWorkspaceId` equal to the source workspace, then the copy is made in the source workspace with the source's title, and every image maps to the same image id (reuse by `sha256`); no file is added.
- Negative: given a copy to W2 (W2 not the source), when its slides are read, then no `image_id` is an id of a W1 image row, and a `GET /api/workspaces/<W2>/images/<W1 image id>` gives `404 image_not_found`.

**AC-8: Copy follows the #29 consumer contract**

- Given a copy, then it runs in this order: (1) one transaction reads the scoped source presentation and its slides and collects their distinct image ids; (2) the presentation limit of W2 is checked (fast refusal before any file is written); (3) `prepareCopy(W1, imageIds, W2, userId)` runs: per #29 it checks W2's quota for all new bytes before writing the first file, and when it throws (quota, `ImageNotFoundError`, a disk error) it has already removed every file it wrote and returns no `PreparedCopy`, so #30 calls neither `discard()` nor `release()` for that attempt; #29's hourly stray-file cleanup is the backstop for a file it could not remove; (4) one synchronous write transaction rechecks the target (AC-2), counts W2's presentations again, calls `insertPrepared(tx, prepared)` and inserts the presentation and slides from step 1 with the returned id map; (5) after commit, `release()` runs; after any rollback or error in step 4, `discard()` runs.
- Given steps 3 to 5, then they run to the end even when the client disconnects after `prepareCopy` started (the request is not aborted mid-copy), so `release()` or `discard()` always runs for a returned `PreparedCopy`.
- Given `release()` or `discard()` throws (for example an unlink fails), then the answer is unchanged (`201` after a commit, the original error after a rollback), one `warn` entry `presentation_copy_cleanup_failed` holds only `requestId`, `workspaceId` and `targetWorkspaceId`, and the stray file is left to #29's cleanup.
- Given `insertPrepared` throws `PreparedCopyStaleError`, or `prepareCopy` throws `ImageNotFoundError` (a source image removed after step 1; retryable once per #29), then the failed attempt is cleaned up (rollback and `discard()` for a stale prepared copy; nothing to clean for `prepareCopy`), and steps 1 to 5 run once more; when the second attempt fails the same way, then the answer is `500 internal_error`, with no row or file of the copy left. The retry does not consume the rate limiter again (AC-11).
- Given a concurrent upload or copy that stores the same image in W2 between steps 3 and 4, then the copy uses the row `insertPrepared` maps to, and after `release()` W2 has one row and one file for that image.
- Given the source has at most 100 slides, then the copy has the same count and no slide limit check is needed.

**AC-9: Presentation limit and storage quota**

- Given a workspace with 999 presentations (active and archived), when a presentation is duplicated in it or copied to it, then `201`; given 1,000, then `409 presentation_limit_reached` and no row or file is added.
- Given copy to W2 whose image bytes plus the new files' bytes equal `WORKSPACE_IMAGE_QUOTA_BYTES`, then `201`; given one byte more, then `409 storage_quota_exceeded`, from `prepareCopy` (checked for all new bytes before the first file is written) or from `insertPrepared` (rolled back, `discard()` removes every written file).
- Given W2 at 999 presentations, when two copies into W2 run at the same time, then one gets `201` and the other `409 presentation_limit_reached` from the recount in step 4; W2 ends with 1,000 presentations, and the loser's `discard()` removed every file it wrote.
- Given W2 with quota left for the new images of one copy only, when two copies needing those bytes run at the same time, then one gets `201` and the other `409 storage_quota_exceeded` (from `prepareCopy` or from `insertPrepared`'s recheck); W2's image bytes never exceed `WORKSPACE_IMAGE_QUOTA_BYTES`, and no file of the loser remains.
- Given W2 at its quota and a source whose images all already exist in W2 by `sha256`, then the copy succeeds (reuse adds no bytes).
- Given W2 at both limits, then `409 presentation_limit_reached` is answered and no file is written.
- Given any refused copy (`403`, `404`, `409`, `429`, `500`), when it ends, then W2's presentation, slide and image rows and its image folder are as before (no new file, temp file or row), and the `created_at` refresh of reused rows by `prepareCopy` is the only change allowed.
- Duplicate adds no image, so the storage quota never applies to it.

**AC-10: Independence of copies**

- Given a duplicate or a copy, when a slide of the original is updated, deleted, reordered or has its image detached, or the original is renamed, archived or deleted, then the copy's title, version and slides are unchanged; and the other way round.
- Given a duplicate sharing image I with the original, when the original's slide detaches I, then the duplicate's slide still shows I.
- Given a copy in W2, when the source workspace W1 is deleted, then the copy, its slides and its W2 images remain and are served.
- Negative: given the original was deleted permanently, when the copy is read, then `200` (never `404 presentation_not_found`), and the copy's version is still the one it had before.

**AC-11: Rate limit**

- Given one limiter shared by duplicate and copy (`PresentationCopyLimiter`, 30 per user per rolling hour), when a user has 30 counted requests in the last hour (any mix of duplicate and copy, any workspaces), then the next is `429 rate_limited` with `Retry-After` in whole seconds; one hour after the oldest counted request, a request is accepted again.
- Given a request, then it is counted once when it passes every check before `429` in AC-3, whatever its later outcome (`201`, `409`, `500`, or `403`/`404` from the target recheck inside the transaction, AC-2); a request refused before that step, or refused by the limit itself, is not counted.
- Given a copy retried after a stale or missing image (AC-8), then the retry does not consume the limiter again: the request counts as one.
- Given another user, then their own 30 are unaffected.
- Given `createApp`, then it takes `presentationCopyLimiter` (default a new instance, `false` turns it off for tests) with an injectable clock, and `server.ts` builds one instance for the process.

**AC-12: Errors and logging**

- Given each error, then it uses the existing `ApiError` body and classes with a fixed message: `presentation_not_found` 404, `presentation_limit_reached` 409, `storage_quota_exceeded` 409, `workspace_not_found` 404, `forbidden` 403, `rate_limited` 429; no new code or class except the limiter.
- Given a successful duplicate, then one `info` entry `presentation_duplicated` holds only `requestId`, `userId`, `workspaceId`, `sourcePresentationId` and `presentationId`; a successful copy logs one `info` entry `presentation_copied` with those plus `targetWorkspaceId`, `imagesCopied` and `imagesReused` (counts).
- Given a refusal by the limit, then one `info` entry `presentation_copy_limited` holds `requestId` and `userId`.
- Given a `500` after the second stale attempt, or a `release()`/`discard()` failure (`warn` `presentation_copy_cleanup_failed`, AC-8), then the log holds ids only.
- Negative: given any request, then no title, slide text, notes, alt text or file path is logged, and no error body echoes the body or the target id.
- Given every success response, when it is parsed with its #26 schema, then it passes.

## API Contract Examples

Duplicate request (any body is ignored, `If-Match` is ignored):

```text
POST /api/workspaces/2b1e…-w1/presentations/7c4d…-p1/duplicate
Cookie: <session>
Origin: <PUBLIC_ORIGIN>
```

Duplicate `201` (`presentationSummaryResponse`):

```json
{
  "presentation": {
    "id": "0f9a7c2e-1d3b-4a5e-9c8f-6b2d1e0a4c7d",
    "title": "Copy of Quiz",
    "slideCount": 3,
    "version": 1,
    "createdAt": "2026-12-23T10:00:00.000Z",
    "updatedAt": "2026-12-23T10:00:00.000Z",
    "updatedBy": { "id": "u-1", "displayName": "Ada" },
    "archivedAt": null
  }
}
```

Copy request (`copyPresentationRequest`, strict object: an extra field is `400 validation_failed` with message `Unrecognized field.`):

```json
{ "targetWorkspaceId": "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9" }
```

Copy `201` (`copyPresentationResponse`):

```json
{
  "presentation": {
    "id": "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
    "title": "Quiz",
    "slideCount": 3,
    "version": 1,
    "createdAt": "2026-12-23T10:00:00.000Z",
    "updatedAt": "2026-12-23T10:00:00.000Z",
    "updatedBy": { "id": "u-1", "displayName": "Ada" },
    "archivedAt": null
  },
  "workspaceId": "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9"
}
```

Error body (existing `ApiError` shape, fixed messages, never echoing the body or the target id):

```json
{ "error": { "code": "workspace_not_found", "message": "<fixed message of WorkspaceNotFoundError>" } }
```

`429` adds the header `Retry-After: <whole seconds, at least 1>`.

## BDD Scenarios

```gherkin
Feature: Duplicate and copy presentations

  Background:
    Given organization workspaces W1 and W2 and a host signed in with a session

  # AC-1
  Scenario Outline: A source member with content.edit duplicates a presentation
    Given the host is <role> of <kind> workspace W1 holding presentation "Quiz"
    When the host sends POST /duplicate for "Quiz" in W1
    Then the answer is 201 with a presentationSummaryResponse

    Examples:
      | role   | kind         |
      | owner  | organization |
      | admin  | organization |
      | editor | organization |
      | owner  | personal     |

  Scenario Outline: A viewer of the source is refused before anything else
    Given the host is viewer of W1
    When the host sends POST /<route> with <input>
    Then the answer is 403 forbidden
    And no presentation, slide, image row or file is added
    And the host's PresentationCopyLimiter count is unchanged

    Examples:
      | route     | input                              |
      | duplicate | an unknown presentation id         |
      | copy      | an invalid body                    |
      | copy      | an unknown targetWorkspaceId       |
      | copy      | an unknown presentation id         |

  Scenario Outline: Source workspace guard and session checks
    Given <state>
    When the host sends POST /duplicate or POST /copy
    Then the answer is <status> <code>

    Examples:
      | state                                       | status | code                |
      | the host is not a member of W1              | 404    | workspace_not_found |
      | the source workspace id is unknown          | 404    | workspace_not_found |
      | the source workspace id is "abc"            | 404    | workspace_not_found |
      | the request has no session                  | 401    | unauthenticated     |
      | the request Origin is another origin        | 403    | origin_rejected     |

  # AC-2
  Scenario Outline: Target roles that allow a copy
    Given the host is editor of W1 and <target>
    When the host copies "Quiz" to that target
    Then the answer is 201 and the copy is in the target workspace

    Examples:
      | target                                  |
      | owner of organization W2                |
      | admin of organization W2                |
      | editor of organization W2               |
      | the host's own personal workspace       |

  Scenario: Target viewer is refused
    Given the host is editor of W1 and viewer of W2
    When the host copies "Quiz" to W2
    Then the answer is 403 forbidden and nothing is created in W2

  Scenario Outline: Target that cannot be probed
    Given the host is editor of W1
    When the host copies "Quiz" to <target>
    Then the answer is 404 workspace_not_found with the same body as for an unknown id
    And nothing is created

    Examples:
      | target                                |
      | W2 where the host is not a member     |
      | an unknown UUID                       |
      | another user's personal workspace     |

  Scenario Outline: Target membership changes between the check and the write transaction
    Given the host is editor of W1 and editor of W2
    And the target check passed and prepareCopy wrote the image files
    When <change> before the write transaction
    Then the answer is <status> <code>
    And the transaction rolled back and discard() removed every written file
    And the request was counted by the limiter

    Examples:
      | change                                | status | code                |
      | the host is removed from W2           | 404    | workspace_not_found |
      | W2 is deleted                         | 404    | workspace_not_found |
      | the host's W2 role is lowered to viewer | 403  | forbidden           |

  # AC-3
  Scenario Outline: First failing check wins on duplicate
    Given a duplicate request failing <checks>
    Then the answer is <first>

    Examples:
      | checks                                                | first                          |
      | origin, session                                       | 403 origin_rejected            |
      | session, membership                                   | 401 unauthenticated            |
      | membership, presentation id                           | 404 workspace_not_found        |
      | viewer role, presentation id                          | 403 forbidden                  |
      | presentation id, rate limit exhausted                 | 404 presentation_not_found     |
      | rate limit exhausted, workspace at 1,000              | 429 rate_limited               |
      | workspace at 1,000                                    | 409 presentation_limit_reached |

  Scenario Outline: First failing check wins on copy
    Given a copy request failing <checks>
    Then the answer is <first>

    Examples:
      | checks                                                      | first                          |
      | source viewer, invalid body                                 | 403 forbidden                  |
      | invalid body, unknown target                                | 400 validation_failed          |
      | unknown target, unknown presentation                        | 404 workspace_not_found        |
      | target viewer, unknown presentation                         | 403 forbidden                  |
      | unknown presentation, rate limit exhausted                  | 404 presentation_not_found     |
      | rate limit exhausted, target at 1,000                       | 429 rate_limited               |
      | target at 1,000, target quota full                          | 409 presentation_limit_reached |
      | target quota full                                           | 409 storage_quota_exceeded     |

  Scenario Outline: Duplicate body and If-Match are ignored
    Given a duplicate request with <extra>
    Then the answer is 201 with the duplicate

    Examples:
      | extra                                   |
      | a valid JSON body                       |
      | an invalid JSON body                    |
      | a text/plain body                       |
      | If-Match: "abc"                         |
      | If-Match: 999                           |

  Scenario: Copy ignores If-Match
    Given a valid copy request with If-Match: 1 while the source is at version 5
    Then the answer is 201

  # AC-4
  Scenario: Presentation of another workspace is not found
    Given the host is editor of A and B and presentation P belongs to B
    When the host duplicates or copies P under A
    Then the answer is 404 presentation_not_found and nothing is created

  Scenario Outline: Unknown or malformed presentation id
    When the host duplicates or copies presentation id <id> in W1
    Then the answer is 404 presentation_not_found, never 400

    Examples:
      | id                                    |
      | an unknown UUID                       |
      | abc                                   |

  # AC-5
  Scenario Outline: Duplicate an active or archived presentation
    Given <state> presentation "Quiz" with 3 slides, notes, two images and settings
    When the host duplicates it
    Then the answer is 201 with a new id, title "Copy of Quiz", slideCount 3, version 1, updatedBy the host, createdAt equal to updatedAt and archivedAt null
    And the new row has the source workspace, title_search of "Copy of Quiz", the source's settings and created_by and updated_by the host
    And each new slide has a new id and the source slide's position, type, config_version, config, ready, notes, image_id, image_alt and image_decorative
    And no image row or file is added
    And the source row and slides are unchanged

    Examples:
      | state    |
      | an active  |
      | an archived |

  Scenario: Duplicate a presentation with no slides
    Given presentation "Empty" with no slides
    When the host duplicates it
    Then the answer is 201 with slideCount 0

  Scenario: Duplicate at the presentation limit
    Given W1 holds 1,000 presentations
    When the host duplicates one of them
    Then the answer is 409 presentation_limit_reached and no presentation or slide row is added

  # AC-6
  Scenario Outline: Duplicate title is cut and trimmed
    Given the source title is <title>
    When the host duplicates it
    Then the answer is 201 and the new title is <result>

    Examples:
      | title                                         | result                                                       |
      | "Quiz"                                        | "Copy of Quiz"                                               |
      | "Copy of Quiz"                                | "Copy of Copy of Quiz"                                       |
      | 112 code points                               | 120 code points ending with the source's last code point     |
      | 113 code points                               | 120 code points without the source's last code point         |
      | 113+ code points, code point 112 is a space   | 119 code points, no trailing space                           |
      | 120 emoji                                     | 120 code points, no broken surrogate                         |
      | 120 code points                               | 120 code points, never 400 validation_failed                 |

  # AC-7
  Scenario: Copy to another workspace
    Given the host is editor of W1 and W2 and "Quiz" in W1 has two slides with different images and one without
    When the host copies "Quiz" to W2
    Then the answer is 201 with workspaceId W2, a new id, title "Quiz", slideCount 3, version 1, updatedBy the host and archivedAt null
    And "Quiz" copy is listed in W2's library and not in W1's
    And each image is a new W2 row with its own file under DATA_DIR/images/W2/
    And each copied slide's image_id is the id from the insertPrepared map and the slide without an image keeps null
    And reading the copy in W2 gives image urls built with W2, each answering 200 to a W2 member

  Scenario: Copy reuses a W2 image with the same sha256
    Given W2 already holds an image with the same sha256 as a source image
    When the host copies the presentation to W2
    Then the copied slide uses that W2 image id and no new file is written for it

  Scenario: Copy of a source without images
    When the host copies a presentation without images to W2
    Then no file is written and no image row is added

  Scenario: Copy of an archived source is active
    Given "Quiz" in W1 is archived
    When the host copies it to W2
    Then the copy has archivedAt null and the source row and slides are unchanged

  Scenario: Copy into the source workspace
    When the host copies "Quiz" with targetWorkspaceId W1
    Then the answer is 201, the copy is in W1 with the title "Quiz", every slide keeps the same image id and no file is added

  Scenario: Copy never points at a W1 image
    Given a copy of "Quiz" in W2
    When its slides are read
    Then no image_id is the id of a W1 image row
    And GET /api/workspaces/W2/images/<W1 image id> answers 404 image_not_found

  # AC-8
  Scenario: Copy runs the #29 steps in order
    When the host copies "Quiz" with images to W2
    Then the source is read in one transaction, then the W2 limit is checked, then prepareCopy runs, then one write transaction rechecks the target, recounts, calls insertPrepared and inserts the rows
    And release() runs after the commit

  Scenario: prepareCopy fails
    Given prepareCopy throws a disk error
    When the host copies "Quiz" to W2
    Then neither discard() nor release() is called and the answer is 500 internal_error with no row or file of the copy left

  Scenario: Client disconnects during the copy
    Given prepareCopy has started
    When the client closes the connection
    Then the write transaction and release() or discard() still run to the end

  Scenario Outline: Cleanup failure does not change the answer
    Given <cleanup> throws
    When the copy ends with <outcome>
    Then the answer is <answer>
    And one warn entry presentation_copy_cleanup_failed holds only requestId, workspaceId and targetWorkspaceId

    Examples:
      | cleanup   | outcome                         | answer                            |
      | release() | a commit                        | 201                               |
      | discard() | a rollback on the target recount | 409 presentation_limit_reached   |

  Scenario Outline: Stale or missing image is retried once
    Given the first attempt fails with <error>
    When the second attempt <second>
    Then the answer is <answer>
    And the limiter counted the request once

    Examples:
      | error                                | second                    | answer                    |
      | PreparedCopyStaleError from insertPrepared | succeeds            | 201                       |
      | ImageNotFoundError from prepareCopy  | succeeds                  | 201                       |
      | PreparedCopyStaleError from insertPrepared | fails the same way  | 500 internal_error, no row or file left |
      | ImageNotFoundError from prepareCopy  | fails the same way        | 500 internal_error, no row or file left |

  Scenario: Concurrent store of the same image in W2
    Given an upload stores the same image in W2 between prepareCopy and the write transaction
    When the copy commits
    Then the copied slide uses the row insertPrepared mapped to
    And after release() W2 has one row and one file for that image

  # AC-9
  Scenario Outline: Presentation limit boundary
    Given the target holds <count> presentations, active and archived
    When the host duplicates in it or copies to it
    Then the answer is <answer>

    Examples:
      | count | answer                                              |
      | 999   | 201                                                 |
      | 1000  | 409 presentation_limit_reached, no row or file added |

  Scenario Outline: Storage quota boundary
    Given W2's image bytes plus the new files' bytes are <total>
    When the host copies to W2
    Then the answer is <answer>

    Examples:
      | total                                  | answer                     |
      | WORKSPACE_IMAGE_QUOTA_BYTES            | 201                        |
      | WORKSPACE_IMAGE_QUOTA_BYTES plus 1     | 409 storage_quota_exceeded |

  Scenario: Quota refusal from insertPrepared removes the files
    Given W2 gains image bytes between prepareCopy and the write transaction so the quota is exceeded
    When the copy runs insertPrepared
    Then the answer is 409 storage_quota_exceeded, the transaction rolled back and discard() removed every written file

  Scenario: Two concurrent copies into W2 at 999 presentations
    When two copies into W2 run at the same time
    Then one gets 201 and the other 409 presentation_limit_reached
    And W2 holds 1,000 presentations and no file of the loser remains

  Scenario: Two concurrent copies racing for the last quota
    Given W2 has quota left for the new images of one copy only
    When two copies needing those bytes run at the same time
    Then one gets 201 and the other 409 storage_quota_exceeded
    And W2's image bytes never exceed WORKSPACE_IMAGE_QUOTA_BYTES and no file of the loser remains

  Scenario: Reuse at full quota succeeds
    Given W2 is at its quota and every source image exists in W2 by sha256
    When the host copies to W2
    Then the answer is 201

  Scenario: Target at both limits
    Given W2 is at 1,000 presentations and at its quota
    When the host copies to W2
    Then the answer is 409 presentation_limit_reached and no file is written

  Scenario: Refused copy leaves W2 as before
    Given any copy refused with 403, 404, 409, 429 or 500
    Then W2's presentation, slide and image rows and its image folder are as before, apart from the created_at refresh of reused rows

  # AC-10
  Scenario Outline: Changes to the original do not reach the copy
    Given a <kind> of "Quiz"
    When the original <change>
    Then the copy's title, version and slides are unchanged

    Examples:
      | kind      | change                                 |
      | duplicate | has a slide updated                    |
      | duplicate | has a slide deleted                    |
      | duplicate | has its slides reordered               |
      | duplicate | has a slide image detached             |
      | copy      | is renamed                             |
      | copy      | is archived                            |
      | duplicate | is deleted permanently                 |

  Scenario: Changes to the copy do not reach the original
    Given a duplicate of "Quiz"
    When the duplicate is renamed and a slide is deleted
    Then the original's title, version and slides are unchanged

  Scenario: Shared image survives a detach on the original
    Given a duplicate sharing image I with the original
    When the original's slide detaches I
    Then the duplicate's slide still shows I

  Scenario: Copy survives deletion of the source workspace
    Given a copy in W2 of a presentation of W1
    When W1 is deleted
    Then the copy, its slides and its W2 images remain and are served

  Scenario: Copy is readable after the original is deleted
    Given the original was deleted permanently
    When the copy is read
    Then the answer is 200 and the copy's version is unchanged

  # AC-11
  Scenario: Shared limiter refuses the 31st request in an hour
    Given the host has 30 counted duplicate and copy requests in the last hour across workspaces
    When the host sends another duplicate or copy
    Then the answer is 429 rate_limited with Retry-After in whole seconds
    And one info entry presentation_copy_limited holds requestId and userId

  Scenario: The limit frees one hour after the oldest counted request
    Given the host was refused with 429
    When the clock moves to one hour after the oldest counted request
    Then the next request is accepted

  Scenario Outline: What is counted
    Given a request that ends with <outcome>
    Then the limiter count <effect>

    Examples:
      | outcome                                     | effect          |
      | 201                                         | grows by one    |
      | 409 presentation_limit_reached              | grows by one    |
      | 500 internal_error                          | grows by one    |
      | 403 from the target recheck in the transaction | grows by one |
      | 404 presentation_not_found                  | does not change |
      | 403 forbidden from the source guard         | does not change |
      | 400 validation_failed                       | does not change |
      | 429 rate_limited                            | does not change |

  Scenario: Another user is unaffected
    Given user A has used 30 requests
    When user B duplicates a presentation
    Then the answer is 201

  # AC-12
  Scenario: Success log entries hold ids only
    When the host duplicates and then copies "Quiz"
    Then one info presentation_duplicated holds only requestId, userId, workspaceId, sourcePresentationId and presentationId
    And one info presentation_copied holds those plus targetWorkspaceId, imagesCopied and imagesReused
    And no log entry holds a title, slide text, notes, alt text or file path

  Scenario: Error bodies never echo input
    When the host copies with an unknown targetWorkspaceId or an extra body field
    Then the error body contains neither the body nor the target id

  Scenario: Success responses parse with the #26 schemas
    When duplicate and copy succeed
    Then their bodies parse with presentationSummaryResponse and copyPresentationResponse
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | Title cut (AC-6), `PresentationCopyLimiter` (AC-11), service orchestration with fakes (AC-5, AC-8 order, retry, cleanup failures, AC-12 log fields) |
| **Unit Tests (Frontend)** | Not Applicable | Backend story; the copy dialog is #31 |
| **API Integration Tests** | Required | Both routes end to end on a real SQLite file and a `mkdtemp` `DATA_DIR` (AC-1 to AC-12), including concurrency and file-system checks |
| **E2E / Playwright Tests** | Not Applicable | No UI in this story; the duplicate and copy journeys are #33 |
| **Accessibility (WCAG 2.1 AA)** | Not Applicable | No UI |
| **Translations / i18n** | Not Applicable | Server messages are fixed English `ApiError` messages; no UI strings |
| **Role-Based / Authorization** | Required | Integration: source roles and target roles per kind, non-member and probe-resistance, recheck in the transaction (AC-1, AC-2, AC-3) |
| **Security (OWASP)** | Required | Integration and unit: no log or error body leakage, scoped source lookup (IDOR), target cannot be probed, rate limit, no path in logs (AC-2, AC-4, AC-11, AC-12) |

### Unit Tests (Backend)

- **What**: a pure `duplicateTitle(title)` (or similar) for every AC-6 row, counting code points with the same helper as `presentationTitleSchema`; `PresentationCopyLimiter` (30 per user per rolling hour, `Retry-After` = ceil of the wait, at least 1; per-user isolation; injectable clock; map bounded with `makeRoom` like `ImageUploadLimiter`); copy orchestration with a fake `ImageService` / repositories: step order, retry once on `PreparedCopyStaleError` and on `ImageNotFoundError` from `prepareCopy`, second failure maps to `500`, `release()` after commit, `discard()` after rollback, neither when `prepareCopy` throws, a throwing `release()`/`discard()` keeps the answer and logs `presentation_copy_cleanup_failed`.
- **Why**: AC-6, AC-8, AC-11, AC-12.
- **Watch out for**: `"Copy of " + T` sliced by UTF-16 index breaks surrogates; use `Array.from` or the shared code-point helper. Trim only the end (`trimEnd`). The second `ImageNotFoundError` is an `AppError` mapping to `404 image_not_found`; the service must convert the second failure to an unexpected error so it becomes `500 internal_error`, not `404`.

### API Integration Tests

- **What**: every BDD scenario above that touches HTTP, rows or files. Use `createApp` with `presentationCopyLimiter: false` except in the limiter tests (pass an instance with an injected clock). Check rows directly in SQLite and files under `DATA_DIR/images/<workspaceId>/` (no extra file, no temp file after refusals).
- **Why**: AC-1 to AC-5, AC-7, AC-9, AC-10, AC-12 (success bodies parsed with `presentationSummaryResponse` / `copyPresentationResponse`).
- **Watch out for**: concurrency tests (AC-9 two copies, AC-8 concurrent upload, AC-2 recheck) need a deterministic interleaving: inject an `imageStore` whose `copy` waits on a gate, so both requests are past step 2/3 before either reaches step 4 (see `image-copy.spec.ts` and `image-spec-support.ts` from #29). Await a condition, never a fixed sleep (the #29 flaky-test fix). Quota boundary tests should seed image rows with chosen `bytes` rather than upload 200 MB.

### Role-Based / Authorization

- **What**: the source role matrix (owner, admin, editor, viewer; personal owner) on both routes; the target matrix (owner, admin, editor, viewer; own personal; another user's personal; non-member; unknown UUID) with byte-identical `404` bodies; the target recheck in the write transaction (member removed, role lowered, workspace deleted) using the store gate to change membership between steps 3 and 4.
- **Why**: AC-1, AC-2, AC-3.
- **Watch out for**: the target check must use `can(role, 'content.edit', kind)` from `@synapse/shared`, never a role string; a viewer of the source must get `403` before the body is parsed and before the limiter counts.

### Security (OWASP)

- **What**: a presentation id of another workspace under A gives `404` (IDOR); log entries contain only the listed fields (capture the logger in tests); error bodies for unknown target or invalid body contain neither the target id nor body values; `429` with `Retry-After`.
- **Why**: AC-4, AC-11, AC-12.
- **Watch out for**: `toDetails` already replaces `unrecognized_keys` messages with `Unrecognized field.`; keep the zod `uuid` message (no value echoed). `ImageService.removeFiles` logs `image_file_remove_failed` with `workspaceId` and `imageId` (ids only, allowed).

## Implementation Notes from the Codebase

These are gaps in the current code that the implementation must fill; none contradicts an approved criterion.

- `PresentationRepository.insert` hardcodes `settings: {}` and inserts exactly one slide at position 0; `PresentationRow` carries neither `settings` nor `slides.ready` (`SlideDbRow` has no `ready`). Duplicate and copy need a read of the source `settings` and slide `ready` and an insert of a presentation with given settings plus N slides (AC-5, AC-7).
- `insertPrepared(tx, prepared)` takes an `ImageRepository` bound to the transaction, and the AC-2 recheck needs `findMembership` on the same transaction. The three repositories each open their own `db.transaction`; the copy's step 4 needs one synchronous transaction across presentation, image and workspace tables (for example a repository built on the transaction handle for each, or a `transaction` that hands out all three).
- `assertPresentationLimit(count)` in `versioned-write.ts` and `MAX_PRESENTATIONS_PER_WORKSPACE` (1000) already exist; reuse them for steps 2 and 4 and for the duplicate.
- `PresentationCopyLimiter` should follow `ImageUploadLimiter` (`LimiterOptions.now`, `makeRoom`, `RateLimitedError(retryAfterSeconds)`), be wired in `createApp` like `imageUploadLimiter`, and built once in `server.ts`.
- Routes: `router.post(\`${PRESENTATION_PATH}/duplicate\`, requireWorkspace('content.edit'), …)` like archive (which already ignores the body); copy uses `parseJsonBody(c, copyPresentationRequest)` after the guard.

## Assumptions

- ASSUMPTION-1 (AC-3, AC-11 duplicate order): the duplicate checks the presentation exists and then consults the limiter before counting; either a pre-read or a synchronous limiter call inside the duplicate transaction satisfies AC-3 and AC-5. A presentation deleted between a pre-read and the transaction answers `404 presentation_not_found` and stays counted.
- ASSUMPTION-2 (AC-3 copy order, AC-8 step 1): the step 1 source read happens before the limiter, so `404 presentation_not_found` precedes `429`; the limiter is consulted once between step 1 and step 2 of the first attempt only.
- ASSUMPTION-3 (AC-8 retry): when the second attempt fails differently from the first (for example the source presentation is now gone, or W2 reached a limit), that attempt's own answer is returned (`404 presentation_not_found`, `409`, …); only a repeat of the same stale or missing-image failure becomes `500 internal_error`.
- ASSUMPTION-4 (AC-5, AC-7 `ready`): the copied slide takes the stored `slides.ready` of the source (rewritten on every slide write per design.md), not a recomputed value.
- ASSUMPTION-5 (AC-2, AC-7 response): `targetWorkspaceId` is passed to `findMembership` as given, exactly like the path id in `requireWorkspace` (stored ids are lowercase, so an uppercase UUID gives `404 workspace_not_found`); the response `workspaceId` is the membership row's id. See Non-blocking question 2.
- ASSUMPTION-6 (AC-3 duplicate body): a duplicate body over the global `limitBody` size is still refused `413 payload_too_large` by the existing middleware before the route; AC-3's "ignored" covers bodies within that limit.
- ASSUMPTION-7 (AC-8 disconnect): Hono on `@hono/node-server` does not cancel the handler promise on client disconnect; the copy passes no `AbortSignal` to steps 3 to 5, so they finish.
- ASSUMPTION-8 (AC-11): the limiter is checked and counted in one call (`count(userId)` refusing or recording), matching `ImageUploadLimiter`, so a refused request is never counted.

## Discovered Requirements

- None out of scope. The UI for duplicate and copy is already #31 (dialog) and #33 (E2E journeys).

## Open Questions

### Blocking

- None. No approved criterion contradicts the code merged in #29.

### Non-blocking

1. AC-8 / AC-12 cleanup failure: `PreparedCopy.release()` and `discard()` call `ImageService.removeFiles`, which catches each unlink error and logs `warn image_file_remove_failed` (`workspaceId`, `imageId`) instead of throwing. A real unlink failure therefore never makes them throw, so `presentation_copy_cleanup_failed` is reached only defensively. Assumed answer: implement the defensive catch and test it with a `release()`/`discard()` double that throws; a real unlink failure produces only #29's `image_file_remove_failed`. Options: (a) keep as assumed; (b) also accept `image_file_remove_failed` as satisfying AC-8 in integration tests.
2. Uppercase `targetWorkspaceId`: `z.uuid()` accepts uppercase, and `findMembership` uses the id as given. Assumed answer: as given (uppercase gives `404 workspace_not_found`, like the source path). Options: (a) as given; (b) lowercase before the lookup.
