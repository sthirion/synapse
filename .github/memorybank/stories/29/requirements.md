# Requirements: 29 — Image uploads and cleanup

- **Story**: [#29](https://github.com/sthirion/synapse/issues/29)
- **Scope**: Backend (server, shared constants already in place)
- **Mode**: Approved AC mode. The acceptance criteria below are copied verbatim from the tracker story
  (refinement marker `ac-sha256=35983297…329f`). Scenarios, matrix and assumptions are derived from them
  against the codebase at commit `9c368d5`.
- **Predecessor**: #28 (closed). **Successors that consume this story**: #30 (copy building blocks), #34
  (image reference provider), #32 and #33 (upload route through the UI).
- **Feature specs**: `.github/memorybank/features/presentation-editor-and-library/` (design.md "Server
  components", "Error codes", "API Contracts").

## Acceptance Criteria (verbatim)

Both routes are under `/api/workspaces/:workspaceId`, registered on the workspace sub-router, each with exactly one `requireWorkspace(action)`. "Host" means a signed-in member of the workspace. Sizes are bytes; "5 MB" is `IMAGE_MAX_BYTES` (5,242,880) and "200 MB" is `WORKSPACE_IMAGE_QUOTA_BYTES` (209,715,200).

| Route | Action | Body | Success |
| --- | --- | --- | --- |
| `POST /images` | `content.edit` | `multipart/form-data`, one file part `file` | `201 imageUploadResponse` |
| `GET /images/:imageId` | `workspace.view` | none | `200` WebP bytes |

**AC-1: Authorization**

- Given an owner, admin or editor of an organization workspace, or the owner of a personal workspace, when they upload a valid image, then `201`.
- Given any member, viewer included, when they request an image of the workspace, then `200`.
- Negative: given a viewer, when they upload, then `403 forbidden`, no file or row is written and the upload rate limit is not consumed, even when the body is too large or not multipart.
- Negative: given a non-member or an unknown or malformed workspace id, when they call either route, then `404 workspace_not_found`; without a session, `401 unauthenticated`; an upload from another origin, `403 origin_rejected`.

**AC-2: Order of checks**

- Given several failing checks on `POST /images`, then the first answer is, in order: `403 origin_rejected`, `401 unauthenticated`, `404 workspace_not_found`, `403 forbidden`, `429 rate_limited` (two uploads of this user already in flight, AC-9; not counted), `429 rate_limited` (30 per hour, counted), `413 payload_too_large` (body), `400 validation_failed` (multipart shape), `413 payload_too_large` (file), `429 rate_limited` (processing capacity full, AC-9), `415 unsupported_image`, then `409 storage_quota_exceeded` (a reuse by hash, AC-7, never reaches the quota).
- Given several failing checks on `GET /images/:imageId`, then the order is `401 unauthenticated`, `404 workspace_not_found`, `404 image_not_found`.
- Negative: given any refused upload, when it ends, then no file (temp or final) and no row remain from it.

**AC-3: Body size limits**

- Given the global `limitBody()`, when a request is `POST` to exactly `/api/workspaces/<id>/images`, then the global 102,400-byte limit is skipped for it; every other path and method keeps the 102,400-byte limit (a test posts 102,401 bytes of JSON to another workspace route and gets `413`).
- Given the upload route, when its own body limit runs (after `requireWorkspace` and the rate limit, before the body is parsed), then the limit is `IMAGE_MAX_BYTES` + 65,536 bytes (multipart overhead).
- Negative: given a `Content-Length` over that limit, then `413 payload_too_large` without reading the body; given a streamed body without `Content-Length` that exceeds it, then `413` and the server stops reading at the limit (a test stream counts the bytes pulled and stays below its total size).
- Given a file part of exactly 5,242,880 bytes, then it is accepted for decoding; given 5,242,881 bytes inside a body under the route limit, then `413 payload_too_large`.

**AC-4: Multipart shape**

- Given a `multipart/form-data` body with exactly one part named `file` that is a file, when it is uploaded, then it is processed; the client file name and declared content type are ignored (never used, stored or logged), and the format comes from decoding (AC-5, AC-6).
- Negative: given a body that is not `multipart/form-data` (JSON, empty, malformed multipart), no `file` part, a `file` part that is a text field, two `file` parts, or any other part, then `400 validation_failed` with detail path `file`, without echoing any part name or value.

**AC-5: Image pipeline**

- Given a 4 MB JPEG with EXIF orientation 6 and GPS data, when it is uploaded, then `201` returns `{ image: { id, url: imageUrl(workspaceId, id), width, height } }` matching `imageUploadResponse`; the stored file is WebP, its long side is at most 1,920 px, it is rotated upright (width and height swapped against the raw JPEG), and it holds no EXIF, XMP or GPS data.
- Given a PNG (with transparency) or a single-frame WebP under 1,920 px, then it is stored as WebP at its own size (never enlarged), keeping transparency.
- Given an image larger than 1,920 px on either side, then it is resized to fit inside 1,920 x 1,920 keeping its aspect ratio; `width` and `height` in the response and the row are the stored file's dimensions.
- Given the sharp call, when it is reviewed, then it uses `failOn: 'warning'`, `limitInputPixels: 40_000_000`, `autoOrient: true`, resize `inside` 1,920 x 1,920 `withoutEnlargement`, WebP quality 82 and `timeout({ seconds: 10 })`, with `sharp.concurrency(1)` set once at startup.
- Negative: given an image whose processing exceeds 10 seconds (a test injects a pipeline stub that times out), then `415 unsupported_image`, its processing slot is released and no file or row is written.
- Given a stored image, then the row holds `id` (new UUID), `workspace_id`, `sha256` (hex of the stored WebP bytes), `width`, `height`, `bytes` (stored WebP size), `created_by` (the caller) and `created_at` (now).

**AC-6: Refused images**

- Negative: given a text file renamed `.jpg`, an empty file, a truncated JPEG, an animated (multi-frame) WebP, a GIF, an SVG, a TIFF, an AVIF or HEIF image, or an image over 40,000,000 input pixels (for example 8,000 x 5,001), when it is uploaded, then `415 unsupported_image`, and no file or row is written.
- Given an uploaded file, when its format is checked, then it is checked in two steps before any pixel is decoded, whatever the file name or declared type:
  1. Signature: the first bytes must be a JPEG (`FF D8 FF`), PNG (`89 50 4E 47 0D 0A 1A 0A`) or WebP (`RIFF`, 4 bytes, `WEBP`) signature; any other file (SVG, GIF, TIFF, HEIF, AVIF, text) is refused with `415` without calling sharp, so no other decoder (librsvg, libtiff, libheif, GIF) ever runs.
  2. Header: `sharp(input).metadata()` must report `format` `jpeg`, `png` or `webp` matching the signature, `pages` absent or 1, and `width` x `height` at most 40,000,000; otherwise `415`.
- Given the decoder's `format`, then it maps to `ACCEPTED_IMAGE_TYPES` (#26 AC-14, MIME strings) as `jpeg` to `image/jpeg`, `png` to `image/png`, `webp` to `image/webp`; the check uses that constant, not literals.

**AC-7: Reuse within a workspace**

- Given an image already stored in workspace W, when the same file is uploaded again in W, then `201` returns the same image id, url, width and height; one row and one file exist for it, and its `created_at` is set to now (the cleanup grace of AC-13 restarts). The lookup by (`workspace_id`, `sha256`) and the `created_at` refresh run in one synchronous transaction, so the cleanup (AC-13) either deleted the row before it (the upload then stores a new row and file) or sees the refreshed `created_at` after it.
- Given the same file uploaded in workspace W2, then W2 gets its own row and file with a different id (workspaces never share files).
- Given two concurrent uploads of the same file in W, when both finish, then both return the same id, one row and one file exist, and the losing upload's file is removed (the unique (`workspace_id`, `sha256`) index decides).
- Negative: given W at its quota, when a file already stored in W is uploaded, then `201` with the existing id (reuse adds no bytes).

**AC-8: Storage quota**

- Given W whose `images.bytes` sum plus the new file's `bytes` equals 209,715,200, when it is uploaded, then `201`; given one byte more, then `409 storage_quota_exceeded`, and the written file is removed.
- Given the quota, when it is counted, then it is the sum of `bytes` of every `images` row of W (orphans awaiting cleanup included), checked in the same synchronous transaction as the insert, so two concurrent uploads cannot exceed it together.
- Negative: given W over the quota after a refused upload, then the row count and the folder contents of W are unchanged.

**AC-9: Upload rate limit and processing load**

- Given a user who made 30 upload requests that passed the per-user in-flight check in the last rolling hour (in any workspaces, whatever their later outcome), when they send another, then `429 rate_limited` with a `Retry-After` header in whole seconds, before the body is read; one hour after the oldest counted request, an upload is accepted again.
- Given another user, then their own 30 are unaffected.
- Given three uploads processed at once, when they run, then at most two are in sharp at the same time and the third waits; a test with a controllable pipeline stub observes a peak of 2.
- Given a user with two uploads in flight (from the start of the body read to the end of processing), when they send a third, then `429 rate_limited` with `Retry-After: 5` before the body is read, not counted toward their 30 per hour; so a slow body ties up only its own user's two slots and at most about 10.6 MB per user.
- Given the processing capacity, then a global slot is taken only after the body is fully buffered and its file part checked (AC-3, AC-4): at most 10 uploads hold a global slot (2 processing, up to 8 waiting, about 53 MB of bodies); when all 10 are taken, the upload gets `429 rate_limited` with `Retry-After: 5`, its buffered body is dropped, and it stays counted toward the user's 30 per hour (it passed that step). A slow client therefore never holds a global slot.
- Given any outcome (success, error, timeout, client abort), then the per-user and global slots it holds are released; a test aborts a streamed body midway and sees both counts return to their previous values.
- Given `createApp`, then it takes `imageUploadLimiter` (default a new instance, `false` turns it off for tests) and `server.ts` builds one instance for the process.

**AC-10: Storage location and configuration**

- Given `DATA_DIR`, when the config loads, then: unset outside production it is `apps/server/data`; in production it is required (`ConfigError` naming `DATA_DIR`); a value with leading or trailing whitespace is refused; the value is resolved to an absolute path. `.env.example` lists `# DATA_DIR=` with a comment.
- Given the server starts, when the folder `DATA_DIR/images` is missing, then it is created before the server listens; when it cannot be created or written, then startup fails (`startup_failed`) and no port opens.
- Given an upload to W, then the file is `DATA_DIR/images/<W>/<imageId>.webp`: written to a temp file in the same folder (`<random UUID>.tmp`), then renamed; the row is inserted only after the rename. The folder of W is created on its first upload.
- Given any file path, then it is built only from the guarded workspace id and a server-generated or UUID-validated image id, never from client text.
- Given the tests, when they run, then every integration and store test uses its own `mkdtemp` `DATA_DIR` removed after the test, and `e2e/playwright.config.ts` sets `DATA_DIR` to `E2E_DATA_DIR`; no test writes under `apps/server/data`.

**AC-11: Serving images**

- Given an image of W, when a member requests `GET /images/:imageId`, then `200` with the stored bytes, `Content-Type: image/webp`, `Content-Length`, `Cache-Control: private, max-age=31536000, immutable` and `X-Content-Type-Options: nosniff`.
- Negative: given an image id of another workspace (even one the caller belongs to), an unknown UUID or a malformed id (for example `abc` or `..%2F..`), then `404 image_not_found` (never `400`), and no file outside `DATA_DIR/images/<W>/` is read.
- Negative: given a row whose file is missing, then `404 image_not_found` and one `warn` entry `image_file_missing` with `workspaceId` and `imageId` only.

**AC-12: Image reference providers**

- Given `image-references.ts`, when it is read, then it exports `registerImageReferenceProvider(provider)` on an `ImageReferenceRegistry` created once per app (no module-level state), where a provider is `{ name: string; claimedImageIds(workspaceId: string, imageIds: readonly string[]): ReadonlySet<string> }` (synchronous, called inside the cleanup's transaction); #34 registers the session-snapshot provider.
- Given the wiring, then `server.ts` creates the one `ImageReferenceRegistry` of the process and passes it to `createApp` (option `imageReferences`; default a new empty registry, for tests) and to the cleanup job; #34 registers its provider on that instance in `server.ts` (or through a `createApp` option it adds), never on a second instance. A test registers a provider through the `createApp` option and sees the job honour it.
- Given a provider that claims an image, then the cleanup keeps it, even when no slide uses it.
- Negative: given a provider that throws, when the cleanup runs, then it deletes nothing in that run and logs one `error` entry `image_cleanup_failed` with the provider `name` only.

**AC-13: Cleanup of orphaned images**

- Given an image used by any slide (of an active or archived presentation), an image whose `created_at` is less than 24 hours ago, or an image claimed by a registered provider, when the cleanup runs, then its row and file are kept.
- Given an image used by no slide, claimed by no provider and with `created_at` 24 hours or more ago (for example detached, replaced, or its slide or presentation deleted), when the cleanup runs, then its row is deleted and then its file.
- Given the orphan check, then it and the row delete run in one synchronous transaction, so an image attached by #28 or reused by AC-7 in the meantime is never deleted; files are deleted after the commit.
- Given any cleanup run, then no `presentations` or `slides` row is changed or deleted (presentations never expire); this is asserted by comparing those rows before and after.
- Negative: given a file that cannot be deleted, then the run logs one `warn` entry with the ids, continues with the others, and the next run (AC-14) removes the stray file.

**AC-14: Cleanup of stray files and deleted workspaces**

- Given a file `<uuid>.webp` or `<uuid>.tmp` in `DATA_DIR/images/<W>/` with no matching row of W and a modification time 24 hours or more ago, when the cleanup runs, then it is deleted; a younger one is kept (an upload writes the file before the row, AC-10).
- Given a folder `DATA_DIR/images/<uuid>/` whose workspace no longer exists (deleted workspace or deleted account's personal workspace, rows already cascaded by #26), when the cleanup runs, then the folder and its contents are removed.
- Negative: given a file or folder whose name is not of these forms, when the cleanup runs, then it is left untouched (the job deletes only what the server writes).
- Negative: given a symbolic link (or any entry that `lstat` does not report as a regular file or a directory) in `DATA_DIR/images` or a workspace folder, when the cleanup runs, then it is neither followed nor deleted; folders are removed only after `lstat` shows a real directory, and their entries are checked the same way, so nothing outside `DATA_DIR/images` is ever deleted.

**AC-15: Cleanup job lifecycle**

- Given `server.ts`, when the server is listening, then the cleanup runs one minute after start and then every hour, on unref'd timers; runs never overlap (a run still going when the next is due is skipped).
- Given the server closes, then the order is fixed: (1) the job's `stop()` clears the timers and sets a stop flag, so no new run starts; (2) a running pass checks the flag between steps (between workspaces, and before each file or folder deletion) and returns after its current step, without starting the next; any transaction already started commits first; (3) `stop()` resolves when the pass has returned; (4) only then is the database closed. `server.ts` replaces its `close` handler (`database.close()` today) with `job.stop()` followed by `database.close()`.
- Given a pass held inside a step by a test latch, when the server is closed, then the database is still open until the latch is released, the pass ends without an error log, and the database is closed afterwards.
- Given a run, then it logs one `info` entry `image_cleanup_finished` with counts only (`rowsDeleted`, `filesDeleted`, `foldersDeleted`, `durationMs`).
- Given the job, then it exposes `runOnce()` and takes an injectable clock, so tests run it without timers.

**AC-16: Building blocks for #28 and #30**

- Given `image-repository.ts`, then it holds #28's image lookup by id and workspace (moved, same behaviour and tests) and the quota sum of AC-8.
- Given `ImageService`, then it exports, with unit tests:
  - `prepareCopy(sourceWorkspaceId, imageIds, targetWorkspaceId, userId)` (async, before #30's transaction):
    - In one synchronous transaction it reads the source rows and, for each, looks up a target row with the same `sha256`; a found target row has its `created_at` set to now (as AC-7), so the cleanup cannot delete it for 24 hours. An unknown or foreign source image id throws `ImageNotFoundError`.
    - Before writing the first file, it checks the quota once for all new bytes: when the target's sum plus the `bytes` of every source image without a target row exceeds the quota, it throws `StorageQuotaExceededError` and writes nothing. Otherwise it writes a copy of each such file to the target folder (temp then rename, new id). A source file missing at copy time throws `ImageNotFoundError`.
    - If it throws after writing some files (an I/O error on a later file, a missing source file, or any other error), it first removes every file and temp file it wrote in this call, then rethrows the original error; a removal that fails is logged as one `warn` entry with ids only, and the hourly cleanup (stray files older than 24 hours, AC-14) remains the backstop.
    - It returns a `PreparedCopy` with the planned reuses, the planned new rows, `discard()` (removes every file it wrote; called after a rollback) and `release()` (removes only the written files that were not inserted; called after a commit).
  - `insertPrepared(tx, prepared)` (synchronous, inside #30's transaction), for each source image:
    - A planned reuse: it checks the target row still exists; if it does, it maps to it. If it is gone (only possible when something deleted it between prepare and insert), it throws `PreparedCopyStaleError` (a server class, no API code) and inserts nothing. What the caller does next (roll back, `discard()`, retry) is #30's consumer contract below; #29 tests only that the error is thrown and nothing is inserted.
    - A planned new row: it looks up (`workspace_id`, `sha256`) again in the transaction; when a row is there now (another copy or upload won the race), it maps to that row, refreshes its `created_at` and marks its own file as not inserted; otherwise it inserts the planned row.
    - It rechecks the quota for the rows it actually inserts (throws `StorageQuotaExceededError`) and returns the final source-to-target id map, which #30 must use to write the copied slides' `image_id`.
  - It never violates the unique (`workspace_id`, `sha256`) index or the `slides.image_id` FK.
- Given a duplicate within one workspace, then no image building block is needed: slides share the image id (#28 AC-8).
- Consumer contract for #30 (documented here, its AC and tests belong to #30):
  1. Call `prepareCopy` before the transaction; when it throws, it has already removed its files.
  2. Inside the transaction, call `insertPrepared` and write the copied slides' `image_id` from the id map it returns, never from the planned one.
  3. After commit, call `release()`; after any rollback, call `discard()`.
  4. Retryable errors: `PreparedCopyStaleError` (from `insertPrepared`) and `ImageNotFoundError` (from `prepareCopy`, a source image row or file that vanished after #30 read the source). On either, roll back and `discard()` if a `PreparedCopy` exists, then re-read the source slides (a deleted image row has set their `image_id` to null) and run `prepareCopy` and the transaction once more.
  5. A second retryable error answers `500 internal_error`; `StorageQuotaExceededError` is never retried.

**AC-17: Errors and logging**

- Given each error, then it uses the `ApiError` body with a fixed message: `unsupported_image` 415 (`UnsupportedImageError`), `storage_quota_exceeded` 409 (`StorageQuotaExceededError`), `image_not_found` 404 (#28's `ImageNotFoundError`), `payload_too_large` 413, and `rate_limited` 429 (`RateLimitedError`, with the hourly `Retry-After` or `Retry-After: 5` for the in-flight and capacity refusals); `ErrorStatus` includes `415`.
- Given a decoder error, then it maps to `415 unsupported_image` and its message is neither returned nor logged; a disk error (for example a full disk) is `500 internal_error`, and its temp file is removed.
- Given a successful upload, then one `info` entry `image_uploaded` holds only `requestId`, `userId`, `workspaceId`, `imageId`, `reused` and `bytes`; no file name, client content type or EXIF value is logged by any route or the job.
- Given every success response, when it is parsed with `imageUploadResponse`, then it passes.

## API Contract Examples

Upload (editor of workspace `W`, same origin):

```text
POST /api/workspaces/W/images
Origin: <PUBLIC_ORIGIN>
Content-Type: multipart/form-data; boundary=x

--x
Content-Disposition: form-data; name="file"; filename="ignored.jpg"
Content-Type: application/octet-stream

<JPEG bytes>
--x--
```

```json
{
  "image": {
    "id": "0f8c6a2e-3d4b-4c1a-9e7f-2b5d8a1c4e60",
    "url": "/api/workspaces/W/images/0f8c6a2e-3d4b-4c1a-9e7f-2b5d8a1c4e60",
    "width": 1080,
    "height": 1920
  }
}
```

The `url` is whatever `imageUrl(workspaceId, id)` from `@synapse/shared` returns; the example shows its shape.

Refusals (every body is `ApiError` with a fixed message, never echoing client input):

```json
{ "error": { "code": "unsupported_image", "message": "<fixed message>" } }
```

```json
{
  "error": {
    "code": "validation_failed",
    "message": "<fixed message>",
    "details": [{ "path": "file", "message": "<fixed message>" }]
  }
}
```

```text
HTTP/1.1 429 Too Many Requests
Retry-After: 5
{"error":{"code":"rate_limited","message":"Too many requests."}}
```

Serve:

```text
GET /api/workspaces/W/images/<imageId>
200 OK
Content-Type: image/webp
Content-Length: <bytes>
Cache-Control: private, max-age=31536000, immutable
X-Content-Type-Options: nosniff
```

## BDD Scenarios

```gherkin
Feature: Image upload and serving

  Scenario Outline: Members who can edit content upload an image
    Given a signed-in <role> of <kind> workspace W
    When they POST a valid JPEG as the single file part "file" to /api/workspaces/W/images from PUBLIC_ORIGIN
    Then the response is 201 and parses with imageUploadResponse
    And one images row and one file DATA_DIR/images/W/<id>.webp exist

    Examples:
      | role   | kind         |
      | owner  | organization |
      | admin  | organization |
      | editor | organization |
      | owner  | personal     |

  Scenario: A viewer can read an image
    Given an image stored in workspace W and a signed-in viewer of W
    When the viewer GETs /api/workspaces/W/images/<id>
    Then the response is 200 with Content-Type image/webp and the stored bytes

  Scenario: A viewer cannot upload, and nothing is consumed
    Given a signed-in viewer of W
    When they POST a 6 MB non-multipart body to /api/workspaces/W/images
    Then the response is 403 forbidden
    And no file or row is written
    And the viewer's upload rate limit count is unchanged

  Scenario: Non-members, unknown ids and anonymous callers are refused
    Given a signed-in user who is not a member of W
    When they call either image route of W, or of an unknown or malformed workspace id
    Then the response is 404 workspace_not_found
    And without a session the response is 401 unauthenticated
    And an upload with another Origin is 403 origin_rejected

  Scenario: The first failing upload check wins
    Given a request that fails both the origin check and the session check
    When it is posted to /api/workspaces/W/images
    Then the response is 403 origin_rejected
    And for each adjacent pair of checks in the AC-2 order, a request failing both gets the earlier answer

  Scenario: The first failing serve check wins
    Given a signed-in non-member of W
    When they GET an unknown image id in W
    Then the response is 404 workspace_not_found, not 404 image_not_found

  Scenario: The global body limit is skipped only for the upload route
    Given the global limitBody of 102,400 bytes
    When 102,401 bytes of JSON are posted to another workspace route
    Then the response is 413 payload_too_large
    And a 4 MB multipart upload to /api/workspaces/W/images is not refused by the global limit

  Scenario: Oversized bodies are cut off without reading them
    Given an editor of W
    When they upload with a Content-Length over 5,308,416 bytes
    Then the response is 413 payload_too_large without the body being read
    And a streamed body without Content-Length over the limit gets 413 and the stream reports fewer bytes pulled than its total

  Scenario: File part size boundary
    Given an editor of W
    When the file part is exactly 5,242,880 bytes
    Then it reaches decoding
    And a file part of 5,242,881 bytes inside a body under the route limit is 413 payload_too_large

  Scenario Outline: Malformed multipart shapes are refused
    Given an editor of W
    When they upload <body>
    Then the response is 400 validation_failed with detail path "file"
    And the response does not echo any part name or value

    Examples:
      | body                                  |
      | a JSON body                           |
      | an empty body                         |
      | malformed multipart                   |
      | multipart without a "file" part       |
      | a "file" part that is a text field    |
      | two "file" parts                      |
      | a "file" part plus another part       |

  Scenario: A rotated JPEG with GPS data is normalised
    Given a 4 MB JPEG with EXIF orientation 6 and GPS data
    When an editor uploads it
    Then the response is 201 with width and height swapped against the raw JPEG
    And the stored file is WebP with a long side of at most 1,920 px and no EXIF, XMP or GPS data

  Scenario: Small transparent images keep their size and alpha
    Given a 400 x 300 PNG with transparency
    When an editor uploads it
    Then the stored WebP is 400 x 300 and has an alpha channel

  Scenario: Large images are resized inside 1,920 x 1,920
    Given a 4,000 x 2,000 PNG
    When an editor uploads it
    Then the stored WebP is 1,920 x 960 and the row and response carry 1,920 x 960

  Scenario: Processing that exceeds 10 seconds is refused
    Given a pipeline stub that times out
    When an editor uploads a valid image
    Then the response is 415 unsupported_image
    And the processing slot is released and no file or row is written

  Scenario Outline: Unsupported files are refused before decoding
    Given an editor of W
    When they upload <file>
    Then the response is 415 unsupported_image
    And no file or row is written

    Examples:
      | file                            |
      | a text file named photo.jpg     |
      | an empty file                   |
      | a truncated JPEG                |
      | an animated WebP                |
      | a GIF                           |
      | an SVG                          |
      | a TIFF                          |
      | an AVIF image                   |
      | a HEIF image                    |
      | an 8,000 x 5,001 PNG            |

  Scenario: Files without an accepted signature never reach sharp
    Given a sharp spy
    When an SVG, GIF or TIFF is uploaded
    Then the response is 415 and sharp was never called

  Scenario: The same file uploaded twice in one workspace is reused
    Given an image stored in W 25 hours ago
    When an editor uploads the same file in W
    Then the response is 201 with the same id, url, width and height
    And one row and one file exist and the row's created_at is now

  Scenario: The same file in another workspace gets its own copy
    Given an image stored in W
    When the same file is uploaded in W2
    Then W2 gets a new row and file with a different id

  Scenario: Concurrent uploads of the same file converge
    Given two uploads of the same file to W at the same time
    When both finish
    Then both return the same id, one row and one file exist, and no stray .webp or .tmp file remains

  Scenario: Reuse succeeds at full quota
    Given W at exactly its quota and an image already stored in W
    When the same file is uploaded
    Then the response is 201 with the existing id

  Scenario: Quota boundary
    Given W whose bytes sum plus the new file's bytes equals 209,715,200
    When it is uploaded
    Then the response is 201
    And with one byte more the response is 409 storage_quota_exceeded and the written file is removed
    And the row count and folder contents of W are unchanged

  Scenario: Hourly upload limit
    Given a user who made 30 counted uploads in the last hour across workspaces
    When they send another
    Then the response is 429 rate_limited with a whole-second Retry-After before the body is read
    And another user can still upload
    And one hour after the oldest counted request the user can upload again

  Scenario: Per-user in-flight limit
    Given a user with two uploads in flight
    When they send a third
    Then the response is 429 rate_limited with Retry-After 5, and it is not counted toward their 30 per hour

  Scenario: At most two images in sharp at once
    Given a controllable pipeline stub
    When three uploads from different users are processed together
    Then the observed peak in the pipeline is 2

  Scenario: Global capacity full
    Given 10 uploads holding global slots
    When an eleventh upload has buffered its body and passed the file part check
    Then the response is 429 rate_limited with Retry-After 5 and it stays counted toward the user's 30 per hour

  Scenario: Slots are released on client abort
    Given a streamed upload body
    When the client aborts it midway
    Then the per-user and global slot counts return to their previous values

  Scenario: Serving an image
    Given an image of W
    When a member GETs it
    Then the response is 200 with Content-Type image/webp, Content-Length, Cache-Control "private, max-age=31536000, immutable" and X-Content-Type-Options nosniff

  Scenario Outline: Unknown, foreign or malformed image ids
    Given a member of W
    When they GET /api/workspaces/W/images/<imageId>
    Then the response is 404 image_not_found, never 400

    Examples:
      | imageId                         |
      | an image id of workspace W2     |
      | an unknown UUID                 |
      | abc                             |
      | ..%2F..                         |

  Scenario: A row whose file is missing
    Given an images row of W whose file was removed
    When a member GETs it
    Then the response is 404 image_not_found
    And one warn entry image_file_missing holds workspaceId and imageId only
```

```gherkin
Feature: Image storage configuration

  Scenario: DATA_DIR defaults and validation
    Given NODE_ENV is development and DATA_DIR is unset
    When the config loads
    Then dataDir is the absolute path of apps/server/data
    And in production without DATA_DIR loadConfig throws ConfigError naming DATA_DIR
    And a DATA_DIR with leading or trailing whitespace is refused

  Scenario: The images folder is created before listening
    Given a DATA_DIR without an images folder
    When the server starts
    Then DATA_DIR/images exists before the port opens

  Scenario: An unwritable images folder stops startup
    Given a DATA_DIR where images cannot be created or written
    When main starts the server
    Then it logs startup_failed and no port opens

  Scenario: Temp file then rename then row
    Given an upload to W with a store spy
    When it succeeds
    Then a <uuid>.tmp file was written in DATA_DIR/images/W and renamed to <id>.webp before the row was inserted
```

```gherkin
Feature: Image cleanup job

  Scenario: Kept images
    Given an image used by a slide of an archived presentation, an image created 23 hours ago, and an image claimed by a provider
    When runOnce runs
    Then all three rows and files are kept

  Scenario: Orphaned images are deleted
    Given an image used by no slide, claimed by no provider, created 24 hours ago
    When runOnce runs
    Then its row is deleted and then its file
    And no presentations or slides row differs from before the run

  Scenario: A throwing provider stops the run
    Given a provider named "sessions" that throws
    When runOnce runs
    Then nothing is deleted and one error entry image_cleanup_failed holds name "sessions" only

  Scenario: A provider registered through createApp is honoured
    Given a provider registered through the createApp imageReferences option claiming an orphaned image
    When the job built on the same registry runs
    Then the image is kept

  Scenario: A file that cannot be deleted
    Given an orphaned image whose file deletion fails
    When runOnce runs
    Then one warn entry holds the ids, the other orphans are still processed, and the next run removes the stray file

  Scenario: Stray files
    Given a <uuid>.webp and a <uuid>.tmp without a row in DATA_DIR/images/W, one 25 hours old and one 1 hour old
    When runOnce runs
    Then the old file is deleted and the young one is kept

  Scenario: Folders of deleted workspaces
    Given a folder DATA_DIR/images/<uuid> whose workspace does not exist
    When runOnce runs
    Then the folder and its contents are removed

  Scenario: Foreign names and symbolic links are untouched
    Given a file notes.txt, a folder named backup, and a symbolic link pointing outside DATA_DIR/images
    When runOnce runs
    Then all three remain and the link target is untouched

  Scenario: Schedule and overlap
    Given the server is listening with a fake clock
    When one minute passes and then each hour
    Then a run starts each time, and a run still going when the next is due causes that next run to be skipped

  Scenario: Shutdown waits for the current step
    Given a pass held inside a step by a test latch
    When the server is closed
    Then the database stays open until the latch is released
    And the pass ends without an error log and the database is closed afterwards

  Scenario: Run summary log
    When a run finishes
    Then one info entry image_cleanup_finished holds only rowsDeleted, filesDeleted, foldersDeleted and durationMs
```

```gherkin
Feature: Image copy building blocks

  Scenario: prepareCopy reuses matching target images and copies the rest
    Given source images A and B in W1 and a target row in W2 with A's sha256
    When prepareCopy(W1, [A, B], W2, user) runs
    Then the target row of A has created_at now, B's file is copied to W2 with a new id, and the PreparedCopy lists one reuse and one new row

  Scenario: prepareCopy refuses over quota before writing
    Given W2 whose sum plus the bytes of the images to copy exceeds the quota
    When prepareCopy runs
    Then it throws StorageQuotaExceededError and no file is written in W2

  Scenario: prepareCopy cleans up after a partial failure
    Given the second source file is missing at copy time
    When prepareCopy runs
    Then it throws ImageNotFoundError and the first copied file and any temp file are removed

  Scenario: prepareCopy refuses an unknown or foreign source id
    When prepareCopy is given an image id of another workspace
    Then it throws ImageNotFoundError

  Scenario: insertPrepared maps to a row that won the race
    Given a planned new row whose sha256 was inserted in W2 after prepareCopy
    When insertPrepared runs
    Then it maps to the existing row, refreshes its created_at, and release() removes the unused file

  Scenario: insertPrepared detects a vanished reuse
    Given a planned reuse whose target row was deleted after prepareCopy
    When insertPrepared runs
    Then it throws PreparedCopyStaleError and inserts nothing

  Scenario: insertPrepared rechecks the quota
    Given W2 filled by another upload after prepareCopy
    When insertPrepared runs
    Then it throws StorageQuotaExceededError

  Scenario: discard after rollback
    Given a PreparedCopy that wrote files
    When discard() runs
    Then every file it wrote is removed
```

```gherkin
Feature: Image errors and logs

  Scenario: Decoder errors are not leaked
    Given a decoder that throws with a message
    When an upload is processed
    Then the response is 415 unsupported_image with the fixed message and the decoder message appears in no log

  Scenario: Disk errors are internal errors
    Given a store whose write fails with ENOSPC
    When an upload is processed
    Then the response is 500 internal_error and the temp file is removed

  Scenario: Upload log carries only ids and counts
    When an upload succeeds
    Then one info entry image_uploaded holds only requestId, userId, workspaceId, imageId, reused and bytes
    And no log line contains the client file name, declared content type or any EXIF value
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | Signature check, metadata check, pipeline options, limiter, store, repository, service, registry, cleanup job, config, errors |
| **Unit Tests (Frontend)** | Not Applicable | No web change; the image field belongs to #32 |
| **API Integration Tests** | Required | Both routes through `app.request` with a temp database and temp `DATA_DIR`; order of checks, limits, quota, reuse, startup and shutdown |
| **E2E / Playwright Tests** | Not Applicable | No UI in this story; the journeys belong to #33. Only `e2e/playwright.config.ts` gains `DATA_DIR` (AC-10) |
| **Accessibility (WCAG 2.1 AA)** | Not Applicable | Backend only; alt text is #32 |
| **Translations / i18n** | Not Applicable | No user-facing strings; error messages are fixed English API messages like every other code |
| **Role-Based / Authorization** | Required | Integration: each role and workspace kind on both routes, non-member and malformed id, no session, foreign origin |
| **Security (OWASP)** | Required | Unit and integration: decoder surface, path traversal, symlinks, DoS limits, metadata stripping, no leaks in logs or bodies |

### Unit Tests (Backend)

- **What**: signature sniffing for each accepted and refused format (AC-6 step 1), metadata gate (format match, `pages`, pixel count, `ACCEPTED_IMAGE_TYPES` mapping); pipeline options asserted on a sharp spy (AC-5); real sharp on fixture images for orientation, resize, alpha and metadata stripping; the upload limiter (rolling hour with injected clock, per-user in-flight 2, global 10, processing 2, release on every outcome); `image-repository` lookup (moved from `presentation-repository` with its tests) and quota sum; `ImageService` upload (reuse transaction, quota boundary, race on the unique index) and `prepareCopy` / `insertPrepared` / `release` / `discard`; `ImageReferenceRegistry`; cleanup job `runOnce()` with injected clock (orphans, stray files, deleted-workspace folders, foreign names, symlinks, throwing provider, delete failure, stop flag between steps); `loadConfig` `DATA_DIR` rules; `mapError` for the new errors and `ErrorStatus` 415.
- **Why**: AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-12, AC-13, AC-14, AC-15, AC-16, AC-17.
- **Watch out for**: `findImageSize` is called on the presentation transaction (`tx.findImageSize` in `presentation-service.ts`); the move to `image-repository.ts` must keep it inside that transaction. Symlink tests on Windows need a junction or a skip guard. Fixtures for AVIF, HEIF, TIFF, GIF, SVG and animated WebP should be small committed files or generated bytes; do not rely on sharp being able to encode HEIF. Use fake timers or the injected clock, never real waits.

### API Integration Tests

- **What**: every AC-1 and AC-2 case (pairwise checks in the stated order, including the viewer with an oversized non-multipart body leaving the rate count unchanged); AC-3 global-limit skip only for exact `POST /api/workspaces/<id>/images` (102,401 bytes of JSON to another workspace route still `413`), route limit with and without `Content-Length` (counting stream); AC-4 multipart shapes; AC-5 and AC-6 through the route; AC-7 reuse and the concurrent race; AC-8 boundary; AC-9 through `createApp({ imageUploadLimiter })`; AC-10 startup creating `DATA_DIR/images` and `startup_failed`; AC-11 headers and 404 cases; AC-12 provider through the `createApp` option; AC-15 shutdown with a latch; AC-17 log contents.
- **Why**: AC-1 to AC-15, AC-17.
- **Watch out for**: each spec gets its own `mkdtemp` `DATA_DIR` removed afterwards; no test writes under `apps/server/data`. Reuse the presentation HTTP test support for signed-in members of each role. `X-Content-Type-Options: nosniff` already comes from the global `securityHeaders()`; assert it on the image response anyway.

### Role-Based / Authorization

- **What**: owner/admin/editor of an organization workspace and owner of a personal workspace upload `201`; viewer upload `403 forbidden`; any member including viewer reads `200`; non-member, unknown and malformed workspace id `404 workspace_not_found`; no session `401`; foreign origin `403 origin_rejected`.
- **Why**: AC-1, AC-2.
- **Watch out for**: the routes must declare `requireWorkspace('content.edit')` and `requireWorkspace('workspace.view')` exactly once and never compare role strings; the rate limiter must run after `requireWorkspace` so a viewer consumes nothing.

### Security (OWASP)

- **What**: no non-JPEG/PNG/WebP decoder runs (sharp spy never called for refused signatures); pixel bomb refused by header before decoding; path built only from the guarded workspace id and a UUID-validated image id (`..%2F..` is `404`); cleanup never follows symlinks and deletes only `<uuid>.webp`, `<uuid>.tmp` and `<uuid>` folders; EXIF/GPS stripped; body, in-flight, hourly and global limits; no file name, content type, EXIF or decoder message in any log or body.
- **Why**: AC-3, AC-4, AC-5, AC-6, AC-9, AC-10, AC-11, AC-14, AC-17. The story also asks for `/security-review` at PR time.
- **Watch out for**: the global `limitBody()` currently wraps every route (`app.ts`), so the skip must match the exact method and path, not a prefix; Hono's `bodyLimit` must be the route's own guard placed after `requireWorkspace` and the limiter.

## Assumptions

- ASSUMPTION-1 (gap: where the new modules live): files follow design.md "Server components" under `apps/server/src/images/` (`image-service.ts`, `image-repository.ts`, `image-store.ts`, `image-routes.ts`, `image-cleanup-job.ts`, `image-references.ts`).
- ASSUMPTION-2 (gap: dependency): `sharp` is not yet a dependency of `apps/server/package.json`; this story adds it as a runtime dependency (the CI matrix Node 22 and 24 on `ubuntu-latest` uses its prebuilt binaries).
- ASSUMPTION-3 (gap: AC-16 "moved" lookup): `findImageSize` moves to `image-repository.ts` as a function that takes the database or the transaction handle, and `PresentationTx.findImageSize` delegates to it, so the #28 call inside the versioned transaction keeps the same behaviour and its existing tests still pass.
- ASSUMPTION-4 (gap: config field name): `Config` gains `dataDir: string`; `DB_PATH` keeps its own default and is not derived from `DATA_DIR`.
- ASSUMPTION-5 (gap: shared contract): `ApiErrorCode` already contains `unsupported_image` and `storage_quota_exceeded`, and `IMAGE_MAX_BYTES`, `WORKSPACE_IMAGE_QUOTA_BYTES`, `IMAGE_MAX_DIMENSION`, `ACCEPTED_IMAGE_TYPES`, `imageUrl` and `imageUploadResponse` already exist in `@synapse/shared` (#26); this story adds no shared contract except what the server needs.
- ASSUMPTION-6 (gap: fixed messages): the new error classes follow the existing pattern in `apps/server/src/errors.ts` (fixed English message, `status` and `code` fields); `PreparedCopyStaleError` is a plain server error that maps to `500 internal_error` if it ever escapes.
- ASSUMPTION-7 (gap: `X-Content-Type-Options`): the global `securityHeaders()` already sets `nosniff`; the image route need not set it again but the test asserts it.
- ASSUMPTION-8 (gap: CI env): integration tests pass `DATA_DIR` through the env given to `startServer` / `loadConfig`, never through `process.env` mutation shared between tests.

## Discovered Requirements

- None out of scope. Session-image claims are #34, the copy routes using the building blocks are #30, the editor image field is #32 and the UI journeys are #33.

## Open Questions

None. No approved criterion conflicts with the current codebase: the `images` table already has `sha256`, `bytes`, `created_by`, `created_at` and the unique (`workspace_id`, `sha256`) index; `slides.image_id` is `ON DELETE SET NULL`; the error codes and limits exist in `@synapse/shared`; `server.ts` still closes the database directly in its `close` handler, as AC-15 states.
