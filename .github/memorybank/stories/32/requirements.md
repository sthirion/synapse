# Requirements: #32 Web presentation editor

**Story**: [#32](https://github.com/sthirion/synapse/issues/32) | **Scope**: `[frontend]` | **Effort**: L
**Mode**: approved acceptance criteria, copied verbatim from `context.md`
**Builds on**: #26 to #31 (all merged) and #23 | **Consumed by**: #33 (E2E and docs), #40 ("Present" in the top bar)

## Summary

The story adds the editor page at `/w/:workspaceId/p/:presentationId`, the web slide editor registry with the
`content` module, the save queue, the conflict dialog, reordering, notes, the image field, the previews, and the
slide and image client functions. It adds no server code.

## Codebase Facts

Checked against the branch after #31 was merged.

- `services/api.ts`: `ApiRequestOptions.ifMatch` and `ApiRequestError.retryAfterSeconds` exist. Every body goes
  through `JSON.stringify`, so `FormData` support is still missing.
- `services/presentations.ts` has `fetchPresentation` and `renamePresentation(workspaceId, presentationId, title,
  version)`. Its path helpers are not exported. There are no slide or image functions.
- `constants/queryKeys.ts` has `presentations(workspaceId)` and `presentation(workspaceId, presentationId)`; they
  have different first elements, so invalidating the first does not touch the second.
- `PresentationBrowser` stores the created presentation under `presentation(...)` and then opens the editor route.
  Library cards and "Open the copy" already link to that route, which now ends in `NotFoundPage`.
- `main.tsx` uses `new QueryClient()` with defaults: three retries, refetch on focus, reconnect and mount.
- `routes.tsx` is a data router, so `useBlocker` works in the app and in `test/renderApp.tsx`.
- `WorkspaceLayout` provides `useWorkspace()` and `useWorkspaceAccess()` (`report`, `epoch`). `report` invalidates
  the workspace; a following `404` replaces the page with `WorkspaceNotFound`. `PresentationBrowser` remounts its
  content on each new `epoch`.
- `endSessionWhenUnauthenticated` clears the session cache; `RequireAuth` then renders `<Navigate>` to sign-in.
- `ConfirmDialog` always has a Cancel button, closes on Escape and has the role `dialog`.
- `versionedWrite` checks the version first and rolls back on any later error, so `409 slide_limit_reached` leaves
  the version unchanged. The conflict `meta` is in `details[0].meta` and matches the shared `versionConflictMeta`.
- An image change on the server resets alt text and "decorative" unless the request carries them.
- The server cleans config text and notes (control characters removed, line breaks normalised). It trims the
  presentation title and alt text and refuses control characters in both with `400 validation_failed`.
- Dates use i18next `datetime` formatting; `date-fns` is not installed.
- `test/fetchMock.ts`: `apiErrorResponse` accepts `meta` and headers; `bodiesSentTo` reads string bodies only.
  `test/setup.ts` has no `matchMedia` stand-in, and jsdom has none.
- `@dnd-kit/*` is not installed. The CSP `img-src 'self' data:` blocks `blob:` URLs.

## Acceptance Criteria

"Host" means a signed-in member whose role has `content.edit` (`useWorkspace().can('content.edit')`).
"Edit mode" means a host on a viewport at least 768 CSS px wide. Lengths are counted in code points
(`[...text].length`), as the server counts them. Limits come from the `@synapse/shared` constants
(`CONTENT_TITLE_MAX_LENGTH` 150, `CONTENT_BODY_MAX_LENGTH` 1,000, `SLIDE_NOTES_MAX_LENGTH` 2,000,
`IMAGE_ALT_MAX_LENGTH` 250, `PRESENTATION_TITLE_MAX_LENGTH` 120, `MAX_SLIDES_PER_PRESENTATION` 100,
`IMAGE_MAX_BYTES` 5,242,880, `ACCEPTED_IMAGE_TYPES`), never literals.

**AC-1: Slide editor registry**

- Given `apps/web/src/slides/`, when a module is defined with `defineSlideEditor({ type, labelKey, icon,
  EditorPanel, Preview })`, then the web registry built from the modules and the shared `slideTypeDefinitions`
  returns the module for each shared type, and lists the types in the shared order (for the add-slide menu).
- Negative: given a shared type with no editor module, two modules with the same `type`, or a module whose
  `type` is not a shared type, when the registry is built (at app start, module load), then it throws an error
  naming the type.
- Given the shipped registry, when it is read, then it holds exactly the `content` module.
- Negative: given a slide whose `type` the web registry does not know (a newer server), when it is selected,
  then the editor shows "This slide type is not supported by this version. Reload the page." instead of a
  panel and a preview, and offers no edit control for that slide's config.

**AC-2: Open the editor**

- Given a presentation of the workspace, when a member opens `/w/:workspaceId/p/:presentationId`, then the page
  shows a top bar (a "Back to library" link to `/w/:workspaceId`, the presentation title, the save status), the
  slide list, the selected slide's editor and its preview; the first slide is selected; the document title is
  "{title} - Synapse".
- Given the page loads, then it reads `GET .../presentations/:presentationId` once (#31's `fetchPresentation`
  under the key `presentation(workspaceId, presentationId)`, no refetch on focus or reconnect, no automatic retry); after the first load, the editor's local state is
  the only source of what is shown, and only Reload (AC-9) or a new visit reads it again.
- Given an archived presentation, when it is opened, then a notice says "This presentation is archived." and
  editing works as usual.
- Given a presentation with no slides, then the list shows "No slides yet." with the add-slide control (edit
  mode) and no editor or preview.
- Negative: while loading, "Loading presentation..." is shown; on a network error or `5xx`, "We could not load
  this presentation." with "Try again"; on `404 presentation_not_found` (unknown, malformed or other-workspace
  id), a "Presentation not found" heading with a link to the library; on `403 forbidden` or
  `404 workspace_not_found`, the error is reported to `useWorkspaceAccess().report`; on `401`, the session ends.
- Given the host leaves the editor, then the queries under #31's `presentations(workspaceId)` prefix are
  invalidated, so the library shows the new slide count and edit time.

**AC-3: Read-only mode**

- Given a viewer (`can('content.edit')` is false) at any width, or a host on a viewport narrower than 768 CSS
  px, when the editor is open, then it shows the title as text, the slide list (select only), the not-ready
  markers, the selected slide's preview with its tabs and its notes as text, and no edit control: no add,
  duplicate, delete, drag handle, Move buttons, text fields, image controls or save status.
- Given read-only mode, then a note explains why: "You can view this presentation." (viewer) or "Editing needs
  a screen at least 768 pixels wide." (narrow host).
- Given a host whose viewport crosses 768 px (resize or rotation, through `matchMedia('(min-width: 768px)')`
  change events), then the mode switches without a reload; switching to read-only sends pending edits at once
  (AC-4) and the queue keeps running until it is empty.
- Negative: given read-only mode, when the page is used, then no request is started from read-only mode (only
  requests already queued in edit mode finish).

**AC-4: Save queue: debounce and merge**

- Given edit mode, when the host types in a text field (slide title, body, notes, alt text, presentation
  title), then the change shows at once (in the field, the list and the preview) and one request is sent 800 ms
  after the last keystroke on that slide (or on the title), not before.
- Given several text edits to the same slide within the debounce, then they are merged into one
  `PATCH .../slides/:slideId` carrying the latest value of each edited field; `config` is always the whole
  current local config (#28 replaces it as a whole).
- Given edits to two different slides, then each slide gets its own merged request, in the order the slides
  were first edited.
- Given an image attach or removal, a "Decorative image" change, or any structural operation (AC-5), then
  pending debounced edits are sent at once, before it.
- Given a request is sent, then the status shows "Saving..."; when the queue is empty again with no failure, it
  shows "Saved". The status is a polite live region (`role="status"`) that exists from the first render, with no
  text until the first save.
- Given the page is hidden (`visibilitychange` to `hidden`), then pending debounced edits are sent at once.
- Negative: given a text field over its limit (or a presentation title empty after trimming), then that field
  shows its error, its value is not sent, the status shows "Some changes can't be saved", and the change counts
  as pending for AC-10. Because `config` is sent whole, a config field over its limit (for example the title)
  also holds back valid edits to the other config fields of that slide (the body) until it is fixed; `notes`
  and alt text are separate fields and are still sent.

**AC-5: Save queue: order and versions**

- Given operations, then they are sent one at a time, first in first out, in the order the host made them;
  the next request starts only after the previous one is answered.
- Given each request, then it carries `If-Match: <version>` with the latest known version: the loaded
  presentation's `version`, then the `version` of each successful response (`slideMutationResponse`,
  `versionResponse`, or the summary of a rename).
- Given add slide, duplicate slide, delete slide and reorder, then each is its own queued operation
  (`POST /slides` with `{ type, position }`, `POST /slides/:slideId/duplicate`, `DELETE /slides/:slideId`,
  `PUT /slide-order`); delete and reorder change the local list at once; add and duplicate show their slide when
  the server answers (they need its id), with the add control and the duplicate button showing "Adding..." meanwhile.
- Given the queue, then it keeps the server's slide order: the loaded order, updated only by acknowledged
  operations (an add or duplicate inserts the returned slide at its returned `position`, a delete removes it, a
  reorder sets the ids it sent).
- Given an add, then it records the anchor (the slide selected when the host chose the type) and its `position`
  is computed when the request is sent: the index right after the anchor in the server's order, or the server's
  slide count when there is no anchor or the anchor is no longer in that order. On `201` the new slide is
  inserted in the local list right after the anchor (at the end when the anchor is gone locally); a duplicate's
  answer is inserted right after its original the same way.
- Given a reorder, then its `slideIds` are built when the request is sent, from the server's slide set: the
  local order of the slides the server has, followed by any slide the server still has but the local list no
  longer shows (its delete is still queued), in the server's order; an add or duplicate not yet answered is in
  neither list, so it is not in `slideIds`. Consecutive queued reorders are merged into one.
- Negative: given a reorder (merged or not) whose `slideIds` at send time equal the server's order, then it is
  dropped and not sent (no version bump), as a drop at the original position sends nothing (AC-13).
- Given a queued edit to a slide that is then deleted, then the edit is still sent before the delete.
- Negative: given a request in flight, when the host makes another change, then no second request starts until
  the first is answered.

**AC-6: Reconciling responses with local edits**

- Given a successful slide response, then the server's `type`, `configVersion`, `ready` and `issues` always
  replace the local ones (they are not edited locally).
- Given any field the host can change locally (each config field, notes, alt text, the image (`imageId`),
  "Decorative image", the presentation title, and the slide order), then the response's value is applied only
  when that field has no local change that this request did not carry and that the server has not yet
  acknowledged (debounced, queued, held, or carried by a later request); otherwise the local value is kept. A text field is also kept while it has focus; when it loses
  focus with no unsent change, it takes the last server value (for example the trimmed alt text or title).
- Given the slide order, then the response's `position` never reorders the local list: the local order changes
  only through the host's own operations, an add or duplicate answer (AC-5) and Reload (AC-9).
- Given the host types "Hello " (with a trailing space) and pauses, when the save answers, then the field still
  shows "Hello " with the caret where it was, and typing "world" gives "Hello world".
- Negative: given a body PATCH in flight, when the host chooses "Remove image" (or ticks "Decorative image", or
  moves the slide) before it answers, then the answer, which still holds the old image (or flag, or position),
  does not bring it back: the thumbnail, alt field and list order stay as the host left them.
- Negative: given a response for a slide deleted locally meanwhile, then it is ignored (except its `version`).

**AC-7: Failures that retry**

- Given a request fails with a network error, a `5xx` or `429`, then the same request is sent again after 1, 2,
  4, 8, 16 and then every 30 seconds, with the same `If-Match`, and the status shows "Can't save, retrying"
  until a request succeeds; the wait resets after a success.
- Given a `429` with `ApiRequestError.retryAfterSeconds` set, then the wait before that retry is the larger of
  the backoff step and `retryAfterSeconds` (for example `Retry-After: 45` on the first failure waits 45 s, then
  the next step continues from 2 s); with `retryAfterSeconds` `null`, the backoff step alone.
- Given the browser fires `online` while a retry waits, then the retry is sent at once.
- Given new edits during the retries, then they are queued behind the failed request and merged as in AC-4.
- Negative: given a `4xx` other than `429`, then it is never retried (AC-8).

**AC-8: Failures that stop the queue**

- Given `409 version_conflict`, then the queue stops (nothing more is sent, the request is not retried) and the
  conflict dialog opens (AC-9).
- Given `409 slide_limit_reached` on add or duplicate, then that operation is dropped (the server changed
  nothing), the message "A presentation can have at most 100 slides." is shown, and the queue continues with the
  same version.
- Given `401`, then the queue stops and the session ends (existing redirect to sign-in).
- Given `403 forbidden` or `404 workspace_not_found`, then the queue stops, the status shows "Not saved", and
  the error is reported to `useWorkspaceAccess().report` (the layout shows its access notice).
- Given `404 presentation_not_found`, then the queue stops and an alert says "This presentation was deleted."
  with a link to the library.
- Given any other `4xx` (`400 validation_failed`, `400 unknown_slide_type`, `404 slide_not_found`,
  `404 image_not_found`, `413`, `428`), then the queue stops, the status shows "Not saved", and an alert says
  "Your changes could not be saved." with "Reload" (AC-9 Reload behaviour) and the unsaved text shown as in
  AC-9.
- Given the messages of AC-7 to AC-9 and AC-16, then they use the editor's own `editor.*` keys in `i18n/en.ts`;
  the editor calls #31's `presentationErrorKey` only for a failed rename (AC-11) and never changes #31's code.
- Negative: given the queue stopped, when the host keeps editing, then the edits stay local, are never sent, and
  count as pending for AC-10.

**AC-9: Conflict dialog**

- Given a `409 version_conflict` with `meta` `{ currentVersion, updatedBy, updatedAt }`, then a modal dialog
  (`role="alertdialog"`) says "{updatedBy} changed this presentation at {time}." (or "Someone else changed this
  presentation at {time}." when `updatedBy` is `null`), with `updatedAt` formatted as a localized date and time.
- Given unsaved changes, then the dialog lists every unsaved text value (presentation title, and per slide its
  title, body, notes and alt text, labelled with the slide number) in read-only text areas the host can select
  and copy, and says that other unsaved changes (added, moved or deleted slides, images) will be lost.
- Given the dialog opens, then focus moves into it; Tab stays inside; Escape does not close it; "Reload" is
  the only action.
- Given "Reload", then the presentation is read again, the queue and local state are replaced by it, the
  dialog closes, the slide selected before stays selected when it still exists (otherwise the first slide),
  and focus moves to that slide's entry in the list (or the add-slide control when there are no slides).
- Negative: given Reload fails, then the dialog stays open with "We could not load this presentation." and
  Reload can be tried again.

**AC-10: Leaving with unsaved changes**

- Given the queue is not empty (pending debounce, queued, in flight, retrying, held over a limit, or stopped
  with unsent changes), when the tab is closed or reloaded, then the browser asks first (`beforeunload`).
- Given in-app navigation (back link, workspace switcher, header links), when the queue is not empty, then
  pending edits are sent at once; if the queue becomes empty within 2 seconds with no failure, navigation
  proceeds without asking; otherwise a dialog asks "Leave without saving?" with "Leave" and "Stay".
- Negative: given the queue is empty, then neither the browser nor the app asks, and no `beforeunload`
  listener is registered.

**AC-11: Presentation title in the editor**

- Given edit mode, then the top bar has a text field labelled "Presentation title" (the page `h1` holds the
  title text, visually hidden in edit mode); typing renames through the queue, debounced as in AC-4, with #31's
  `renamePresentation(workspaceId, presentationId, title, version)`; the returned summary's `version` is the
  next `If-Match` (AC-5) and its `title` is reconciled as in AC-6.
- Given a rename fails with `400 validation_failed` or `428 version_required`, then the queue stops as in AC-8
  and the title field also shows the message of `presentationErrorKey(error, 'rename')` (no `extra`; for
  example "Check the title."). A rename's `409 version_conflict`, `401`, `403 forbidden`,
  `404 workspace_not_found`, `404 presentation_not_found`, network errors, `5xx` and `429` never reach the
  mapper: AC-7 to AC-9 handle them like any other queued request.
- Negative: given a title empty after trimming or over 120 code points, then "Enter a title." or "The title can
  be at most 120 characters." is shown and nothing is sent; when an empty title loses focus, it shows the last
  saved title again.

**AC-12: Slide list**

- Given the list, then it is an ordered list; each entry shows the slide number, a label (the trimmed slide
  title, else the first line of the body, else "Untitled slide") and, when `ready` is false, a "Not ready"
  marker (an icon plus text for assistive technology, not colour alone); the selected entry has
  `aria-current="true"`.
- Given edit mode, when the host chooses "Add slide" and a type (from the registry, AC-1), then the slide is
  added after the selected slide (at the end when none is selected), selected, and focus moves to its entry.
- Given "Duplicate" on a slide, then the copy appears after it, is selected and gets focus.
- Given "Delete" on a slide, then a confirm dialog ("Delete slide {n}?", "Delete", "Cancel") asks; on confirm
  the slide is removed, the next slide (or the previous one when it was last) is selected and its entry gets
  focus; with no slide left, the add-slide control gets focus. Cancel deletes nothing and returns focus.
- Negative: given 100 slides, then "Add slide" and "Duplicate" are disabled with the hint "A presentation can have at most
  100 slides."; deleting one enables them again.

**AC-13: Reordering**

- Given edit mode, then each entry has a drag handle (`@dnd-kit/react` sortable) and "Move up" and "Move down"
  buttons; Move up is disabled on the first slide and Move down on the last.
- Given a drag with a pointer, a keyboard drag (focus the handle, Space or Enter to pick up, arrow keys to move,
  Space or Enter to drop, Escape to cancel), or a Move button, then the new order is shown at once, one reorder
  is queued (AC-5), and the result is announced in a polite live region: "Slide {from} moved to position {to}
  of {count}."
- Given a keyboard drag, then pick-up, each move, drop and cancel are announced with translated texts from
  `i18n/en.ts` (no default English text from the library), and a cancel restores the order without a request.
- Given a Move button press, then focus stays on the moved slide's same button, or on its other Move button when
  the pressed one became disabled.
- Negative: given a drop at the original position, then no request is sent.

**AC-14: Content editor panel and issues**

- Given a `content` slide in edit mode, then its `EditorPanel` shows "Title" (single line) and "Body" (multi
  line, line breaks kept) with counters "{count} / 150" and "{count} / 1,000" linked by `aria-describedby`.
- Given a slide's `issues`, then each issue is shown exactly once, next to exactly one field: a config path
  (such as `title`) on the type panel's field, `notes` on the notes field, `imageId`, `imageAlt` and
  `imageDecorative` on the image field.
- Negative: given an issue whose path or code the module does not know, then it is shown once at
  the top of the slide editor as "This slide is not ready to present."
- Given `title_or_body_required`, then the title field shows "Add a title or body text." and given
  `image_alt_required`, the alt text field shows "Add alt text, or mark the image as decorative."
- Given issues, then they come from the last server response for that slide (AC-6); a not-ready slide always
  saves and is never blocked.

**AC-15: Speaker notes**

- Given edit mode, then each slide has "Speaker notes" (multi line, counter "{count} / 2,000"), saved through
  the queue as `notes`.
- Negative: given 2,001 code points, then "Notes can be at most 2,000 characters." and nothing is sent (AC-4).

**AC-16: Image field**

- Given a slide without an image, then the field offers a file input labelled "Add image" (`accept` from
  `ACCEPTED_IMAGE_TYPES`), and a file dropped on the field is treated the same way.
- Negative: given a file whose `type` is not in `ACCEPTED_IMAGE_TYPES` (including an empty type), or whose size
  is over 5,242,880 bytes, then "Choose a JPEG, PNG or WebP image." or "The image must be 5 MB or smaller." is
  shown and nothing is sent; a file of exactly 5,242,880 bytes is uploaded.
- Given a valid file, then it is sent to `POST .../images` as `multipart/form-data` with one part `file`
  (outside the save queue, no `If-Match`); "Uploading image..." is shown and the upload controls are disabled
  until it ends; one upload runs at a time in the editor.
- Given `201`, then the slide shows the image from the response `url`, and `{ imageId }` is queued at once for
  the slide the upload started on (dropped if that slide was deleted meanwhile, or if the id equals the slide's
  current image); local alt text and "Decorative image" reset to empty and unchecked, as the server does.
- Given an image, then the field shows a thumbnail, "Alt text" (counter "{count} / 250", hint "Describe the image
  for people who cannot see it."), a "Decorative image" checkbox, "Replace image" and "Remove image"; alt text
  is debounced (AC-4), the checkbox and Remove are sent at once; Remove sends `{ imageId: null }` with no
  confirm and moves focus to "Add image".
- Given the image is attached with no alt text and not decorative, then after the save the slide shows the
  `image_alt_required` issue and the not-ready marker (AC-14); the save is not refused.
- Negative: given an upload error, then an alert next to the field explains it and the slide is unchanged:
  `413` "The image must be 5 MB or smaller."; `415` "We could not read this image. Use a JPEG, PNG or WebP
  image."; `409 storage_quota_exceeded` "This workspace has no room for more images."; `429` by
  `retryAfterSeconds`: up to 60 "Too many uploads right now. Try again in a few seconds." (#29's in-flight
  and capacity cases send `Retry-After: 5`; its hourly limit can also send a small value near the end of its
  window), over 60 "You have uploaded many images recently. Try again in
  {minutes} minutes." (`minutes` = `retryAfterSeconds` / 60 rounded up), `null` "Too many uploads right now. Try
  again later."; `400`, network error or `5xx` "The image could not be uploaded. Try
  again."; `403 forbidden` or `404 workspace_not_found` is reported to `useWorkspaceAccess().report`; `401` ends
  the session. Uploads are never retried automatically.

**AC-17: Previews**

- Given the selected slide, then a "Preview" region has two tabs, "Big screen" (selected by default) and
  "Phone" (ARIA tabs: arrow keys move between tabs), and shows the type's `Preview` for that variant: Big screen
  in a 16:9 frame with the image beside the text, Phone in a portrait frame with the image below the text.
- Given the host edits, then the preview follows the local state at once (not the saved state).
- Given slide text, then the preview shows it trimmed, with line breaks kept, rendered as text (React text
  nodes, never `dangerouslySetInnerHTML`); a slide with no text and no image shows "Empty slide".
- Negative: given a body `<img src=x onerror=alert(1)>`, then the preview shows that text literally and creates
  no element from it.
- Given an image, then the preview `<img>` uses the slide's server `url` and `alt` set to the alt text, or `""`
  when the image is decorative or has no alt text yet.
- Given the preview, then it contains no heading elements and no focusable element other than the tabs.

**AC-18: Accessibility and i18n**

- Given every control, then it is reachable and operable by keyboard and has a visible or accessible name that
  names its slide ("Move slide 3 up", "Delete slide 3", "Reorder slide 3") (checked in frontend tests).
- Given dragging, then the Move up and Move down buttons are its single-pointer alternative (WCAG 2.2 2.5.7
  Dragging Movements): every order reachable by dragging is reachable with them (checked in frontend tests).
- Given the rendered editor in a real browser, then the focus indicator is visible, icon-only buttons are at
  least 24 by 24 CSS px (2.5.8), the sticky top bar never hides the focused element (2.4.11), and drag
  animations are off under `prefers-reduced-motion: reduce`. jsdom has no layout, so these are checked by #33's
  E2E, not by this story's tests; #32 provides the CSS.
- Given the save status, the reorder announcements and the move results, then each uses a polite live region
  present from the first render; errors use `role="alert"`.
- Given every string of the editor, dialogs, previews, dnd-kit announcements and error messages, then it comes
  from `i18n/en.ts`; the pseudo-locale test finds no untranslated text, `aria-label` or title on the editor in
  edit mode, read-only mode, the conflict dialog and the image errors (slide text and names are user data).
- Given axe-core in the page tests, then the editor in edit mode, read-only mode, with the conflict dialog and
  with the delete dialog open has no violations.
- Negative: given a hard-coded English string in any of those states, then the pseudo-locale test fails.

**AC-19: Client functions and dependencies**

- Given `apps/web/src/services/`, then #32 adds `addSlide`, `updateSlide`, `deleteSlide`, `duplicateSlide`,
  `reorderSlides` (each taking the version and passing `{ ifMatch: version }` to `apiRequest`) and `uploadImage`
  (multipart, no `ifMatch`); each parses its
  success body with the #26 schema (`slideMutationResponse`, `versionResponse`, `imageUploadResponse`) and builds
  paths with `encodeURIComponent` on every id.
- Negative: given a `2xx` body that fails its schema, then the function throws, and the queue treats it as a
  stop (AC-8, "any other" row) and the image field as an upload error.
- Given `apiRequest`, then #32's only change to `api.ts` is accepting a `FormData` body: it is sent as is,
  without a `Content-Type` header (the browser sets the multipart boundary); JSON bodies, `ifMatch` and
  `retryAfterSeconds` (#31) behave as before, and their existing unit tests still pass.
- Given `apps/web/package.json`, then `@dnd-kit/react` and `@dnd-kit/dom` (and any helper package their current
  API needs) are added at exact versions, and `npm run audit` passes.

## BDD Scenarios

```gherkin
Feature: Slide editor registry (AC-1)

  Scenario: Every shared type has an editor module
    Given the shared types "content"
    When the web registry is built with the content module
    Then it returns the content module for "content"

  Scenario Outline: Invalid module sets are refused
    Given the shared types "content" and "fixture"
    When the web registry is built with <modules>
    Then it throws an error naming "<type>"

    Examples:
      | modules                           | type    |
      | only content                      | fixture |
      | content twice and fixture         | content |
      | content, fixture and one "extra"  | extra   |

  Scenario: Slide of an unknown type
    Given a loaded slide of type "future"
    When the host selects it
    Then "This slide type is not supported by this version. Reload the page." is shown
    And there is no panel and no preview
```

```gherkin
Feature: Editor page (AC-2, AC-3)

  Scenario: Open a presentation
    Given a host and a presentation "Quiz" with three slides
    When they open the editor
    Then they see the slide list, the first slide's editor and its Big screen preview
    And the document title is "Quiz - Synapse"

  Scenario: Open a presentation that was just created
    Given the library stored the created presentation in the query cache
    When the editor opens
    Then the presentation is read from the server once
    And the editor starts from that answer

  Scenario: Presentation without slides
    Given a presentation with no slides
    When a host opens the editor
    Then "No slides yet." and the add-slide control are shown without editor or preview

  Scenario: Archived presentation
    Given an archived presentation
    When a host opens the editor
    Then "This presentation is archived." is shown and the text fields can be edited

  Scenario Outline: Load failures
    Given the presentation request answers <answer>
    When the host opens the editor
    Then <result>

    Examples:
      | answer                     | result                                                          |
      | 500 internal_error         | "We could not load this presentation." is shown with "Try again" |
      | 404 presentation_not_found | "Presentation not found" is shown with a link to the library     |
      | 403 forbidden              | the layout shows its access notice                               |
      | 401 unauthenticated        | the sign-in page opens                                           |

  Scenario Outline: Read-only mode
    Given a <role> on a <width> px wide viewport
    When they open the editor
    Then they see the slide list, the preview and the notes as text
    And "<note>" is shown
    And there is no edit control and no save status

    Examples:
      | role   | width | note                                              |
      | viewer | 1280  | You can view this presentation.                   |
      | editor | 767   | Editing needs a screen at least 768 pixels wide.  |

  Scenario: Editing starts at 768 px
    Given an editor on a 768 px wide viewport
    When they open the editor
    Then the text fields and the slide controls are shown

  Scenario: Narrowing the window sends pending edits
    Given a host typed in the body 200 ms ago
    When the viewport becomes 700 px wide
    Then the editor is read-only
    And the pending body edit is sent at once
```

```gherkin
Feature: Save queue (AC-4 to AC-8)

  Scenario: Debounced save
    Given a presentation at version 41
    When the host types "Welcome" in the title and waits 800 ms
    Then one PATCH is sent with If-Match 41 and the whole config
    And the status shows "Saving..." and then "Saved"

  Scenario: No save before the pause ends
    Given the host typed in the title
    When 799 ms pass
    Then no request has been sent

  Scenario: Merged edits to one slide
    Given the host types in the title and then in the notes of the same slide within 800 ms
    When 800 ms pass after the last keystroke
    Then one PATCH carries the config and the notes

  Scenario: Hidden page sends pending edits
    Given the host typed in the body 100 ms ago
    When the page becomes hidden
    Then the edit is sent at once

  Scenario: Text over the limit is held
    Given the title of a slide has 151 code points
    When the host edits the body and the notes and 800 ms pass
    Then one PATCH carries the notes and no config
    And the status shows "Some changes can't be saved"

  Scenario: Version chaining
    Given a presentation at version 41
    When the host edits slide 1, moves slide 2 up and deletes slide 3
    Then the requests go out one at a time with If-Match 41, 42 and 43, in that order

  Scenario: Add position computed when sent
    Given slides A, B and C, B is selected and a delete of A is queued
    When the host adds a content slide
    Then the add is sent after the delete with position 1

  Scenario: Reorder followed by a delete
    Given slides A, B and C and a slide update in flight
    When the host moves C to the top and then deletes B
    Then the reorder is sent with slideIds C, A, B
    And the delete of B is sent after it

  Scenario: Reorder that changes nothing any more
    Given a slide update is in flight
    When the host moves slide 1 down and then up again
    Then no reorder is sent

  Scenario: Typing is not overwritten by the response
    Given the host typed "Hello " and the save was sent
    When the save answers and the host types "world"
    Then the field shows "Hello world"

  Scenario: Trimmed alt text after focus leaves
    Given the host typed "Team " in the alt text and the save answered "Team"
    When the field loses focus
    Then it shows "Team"

  Scenario: A stale answer does not undo a newer change
    Given a body PATCH for a slide with an image is in flight
    When the host chooses "Remove image" and the PATCH answers with the old image
    Then the slide still shows no image
    And imageId null is sent next

  Scenario: Network failure retries with growing waits
    Given the network is down
    When a save is sent
    Then the status shows "Can't save, retrying"
    And the request is sent again after 1, 2, 4, 8, 16 and 30 seconds and then every 30 seconds

  Scenario: Rate limit waits for Retry-After
    Given a save answers 429 with Retry-After 45
    When 44 seconds pass
    Then no retry has been sent
    And the retry is sent after 45 seconds

  Scenario: Back online
    Given a retry waits for 30 seconds
    When the browser fires "online"
    Then the retry is sent at once

  Scenario: Slide limit drops the add
    Given the server answers 409 slide_limit_reached to an add
    When it arrives
    Then "A presentation can have at most 100 slides." is shown
    And the next queued request is sent with the same version

  Scenario Outline: Failures that stop the queue
    Given two queued changes
    When the first answers <answer>
    Then the second is never sent
    And <result>

    Examples:
      | answer                         | result                                                      |
      | 400 validation_failed          | "Your changes could not be saved." is shown with "Reload"   |
      | 404 slide_not_found            | "Your changes could not be saved." is shown with "Reload"   |
      | 404 presentation_not_found     | "This presentation was deleted." is shown with a library link |
      | 403 forbidden                  | the status shows "Not saved" and the layout shows its notice |
      | 401 unauthenticated            | the sign-in page opens                                      |
      | 200 with a body without version | the status shows "Not saved"                               |
```

```gherkin
Feature: Conflict dialog (AC-9)

  Scenario: Someone else saved
    Given the host has the unsaved body text "Draft"
    When the server answers 409 version_conflict with updatedBy "Ada"
    Then an alertdialog says that Ada changed this presentation, with the localized date and time
    And it shows "Draft" in a read-only text area
    And focus is inside the dialog

  Scenario: Conflict by a deleted user
    Given a 409 version_conflict with updatedBy null
    When it arrives
    Then the dialog says "Someone else changed this presentation at" the time

  Scenario: Escape does not close the dialog
    Given the conflict dialog is open
    When the host presses Escape
    Then the dialog stays open

  Scenario: Reload
    Given the conflict dialog is open and slide 2 was selected
    When the host chooses "Reload"
    Then the presentation is read again and the dialog closes
    And slide 2 is selected and its list entry has focus

  Scenario: Reload fails
    Given the conflict dialog is open and the server answers 500
    When the host chooses "Reload"
    Then the dialog stays open with "We could not load this presentation."
```

```gherkin
Feature: Leaving with unsaved changes (AC-10)

  Scenario: Closing the tab
    Given a save is retrying
    When the tab is closed
    Then the browser asks first

  Scenario: In-app navigation that saves in time
    Given the host typed 100 ms ago
    When they choose "Back to library" and the save answers within 2 seconds
    Then the library opens without a question

  Scenario: In-app navigation while retrying
    Given a save is retrying
    When the host chooses "Back to library"
    Then a dialog asks "Leave without saving?" with "Leave" and "Stay"

  Scenario: Nothing pending
    Given the queue is empty
    When the host navigates away
    Then nobody asks and no beforeunload listener was registered

  Scenario: Session ended with unsaved changes
    Given a queued change and a request that answers 401
    When the answer arrives
    Then the sign-in page opens without "Leave without saving?"
```

```gherkin
Feature: Presentation title (AC-11)

  Scenario: Rename from the editor
    Given a presentation at version 7
    When the host types "Onboarding" in the title and waits 800 ms
    Then the rename is sent with If-Match 7
    And the next request carries the version of its answer

  Scenario: Empty title
    Given the host cleared the title
    When 800 ms pass
    Then "Enter a title." is shown and nothing is sent
    And the last saved title is shown again when the field loses focus

  Scenario: Rename refused by the server
    Given the rename answers 400 validation_failed with the path "title"
    When it arrives
    Then the status shows "Not saved" and the title field shows "Check the title."
```

```gherkin
Feature: Slide list and reordering (AC-12, AC-13)

  Scenario: Add a slide
    Given slide 2 of 3 is selected
    When the host adds a content slide
    Then POST /slides is sent with position 2
    And the new slide appears after slide 2, selected and focused

  Scenario: Delete with confirm
    Given slides A, B and C with B selected
    When the host deletes B and confirms
    Then B is gone, C is selected and its entry has focus

  Scenario: Delete cancelled
    Given the delete dialog for slide 2 is open
    When the host chooses "Cancel"
    Then nothing is sent and focus returns to "Delete slide 2"

  Scenario: Slide limit in the list
    Given a presentation with 100 slides
    When the host opens the editor
    Then "Add slide" and "Duplicate" are disabled with the limit hint

  Scenario: Move with a button
    Given slides A, B and C
    When the host chooses "Move slide 1 down"
    Then the order is B, A, C and one reorder is queued
    And "Slide 1 moved to position 2 of 3." is announced

  Scenario: Keyboard drag
    Given focus is on the drag handle of slide 1 of 3
    When the host presses Space, ArrowDown twice and Space
    Then slide 1 is last and one reorder is queued
    And every step was announced with a translated text

  Scenario: Keyboard drag cancelled
    Given slide 1 is picked up with the keyboard and moved down
    When the host presses Escape
    Then the order is unchanged and no request is sent
```

```gherkin
Feature: Content panel, notes and image (AC-14 to AC-16)

  Scenario: Issue mapped to the title field
    Given a slide with the issue title title_or_body_required
    When the host selects it
    Then the title field shows "Add a title or body text."

  Scenario: Unknown issue path
    Given a slide with an issue on the path "layout"
    When the host selects it
    Then "This slide is not ready to present." is shown once

  Scenario: Notes over the limit
    Given the host types 2,001 code points in the notes
    When 800 ms pass
    Then "Notes can be at most 2,000 characters." is shown and nothing is sent

  Scenario: Upload and attach
    Given a PNG of 5,242,880 bytes
    When the host picks it
    Then it is posted as the multipart part "file"
    And the slide shows the image and imageId is queued at once

  Scenario Outline: Refused before upload
    Given a file of type "<type>" and <size> bytes
    When the host picks it
    Then "<message>" is shown and nothing is sent

    Examples:
      | type       | size    | message                            |
      | image/gif  | 1000    | Choose a JPEG, PNG or WebP image.  |
      |            | 1000    | Choose a JPEG, PNG or WebP image.  |
      | image/jpeg | 5242881 | The image must be 5 MB or smaller. |

  Scenario Outline: Upload errors explained
    Given the upload answers <answer>
    When the host picks a valid file
    Then "<message>" is shown and the slide is unchanged

    Examples:
      | answer                     | message                                                          |
      | 413 payload_too_large      | The image must be 5 MB or smaller.                               |
      | 415 unsupported_image      | We could not read this image. Use a JPEG, PNG or WebP image.     |
      | 409 storage_quota_exceeded | This workspace has no room for more images.                      |
      | 429 with Retry-After 5     | Too many uploads right now. Try again in a few seconds.          |
      | 429 with Retry-After 1800  | You have uploaded many images recently. Try again in 30 minutes. |
      | 429 without Retry-After    | Too many uploads right now. Try again later.                     |
      | 500 internal_error         | The image could not be uploaded. Try again.                      |

  Scenario: Missing alt text makes the slide not ready
    Given an image was attached without alt text
    When the save answers with the issue imageAlt image_alt_required
    Then the alt text field shows "Add alt text, or mark the image as decorative."
    And the slide entry shows "Not ready"

  Scenario: Remove the image
    Given a slide with an image
    When the host chooses "Remove image"
    Then imageId null is queued at once and focus moves to "Add image"
```

```gherkin
Feature: Previews, translations and client functions (AC-17 to AC-19)

  Scenario: Switch the preview with the keyboard
    Given focus is on the "Big screen" tab
    When the host presses ArrowRight
    Then the "Phone" tab is selected and the phone preview is shown

  Scenario: Slide text is never HTML
    Given the body "<img src=x onerror=alert(1)>"
    When the preview is shown
    Then it shows that text literally and creates no element from it

  Scenario: Every editor string is translated
    Given the pseudo locale
    When the editor is shown in edit mode, read-only mode, with the conflict dialog and with an image error
    Then every text, aria-label and the title is wrapped, except user data

  Scenario: Multipart upload request
    Given a FormData body
    When apiRequest sends it
    Then the body is passed unchanged and no Content-Type header is set

  Scenario: Upload answer that fails its schema
    Given the upload answers 201 without an image
    When it arrives
    Then "The image could not be uploaded. Try again." is shown
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | No server code changes |
| **Unit Tests (Frontend)** | Required | Registry, save queue with fake timers, page tests with mocked `fetch`, client functions (AC-1 to AC-19) |
| **API Integration Tests** | Not Applicable | The routes are covered by the server specs of #27 to #29 |
| **E2E / Playwright Tests** | Required | A small set against the real server: keyboard-only journey, 767 and 768 px, conflict, upload (AC-3, AC-5, AC-9, AC-13, AC-16); the layout checks of AC-18 stay with #33 |
| **Accessibility (WCAG 2.2 AA)** | Required | Frontend tests: axe-core in four states, focus moves, live regions, names, Move buttons (AC-9, AC-12, AC-13, AC-18) |
| **Translations / i18n** | Required | Pseudo-locale cases in `i18n/pseudo.test.tsx` (AC-18) |
| **Role-Based / Authorization** | Required | Frontend tests: viewer and narrow host read-only; access changes reported (AC-2, AC-3, AC-8, AC-16) |
| **Security (OWASP)** | Required | Frontend tests: text never rendered as HTML, ids encoded, files checked before upload (AC-16, AC-17, AC-19) |

### Unit Tests (Frontend)

- **What**: registry errors; debounce at 799 and 800 ms; merging; FIFO and version chaining; add position and
  reorder ids at send time; dropped reorders; each reconciliation rule; the retry waits; every stop code; held
  edits; `beforeunload` registered only while pending; the 2-second navigation rule; every upload error.
- **Why**: AC-1 to AC-17 and AC-19.
- **Watch out for**: use fake timers with `userEvent.setup({ advanceTimers })`. Add a `matchMedia` stand-in to
  `test/setup.ts`: the existing `LibraryPage.test.tsx` create test now mounts the editor. Assert `If-Match` from
  `init.headers`. Read `FormData` from `init.body`, because `bodiesSentTo` returns `undefined` for it.

### E2E / Playwright Tests

- **What**: a keyboard-only journey (add, type, drag with the keyboard, Move, delete, reload, all kept);
  read-only at 767 px and editable at 768 px; two browser contexts that conflict, then Reload; an upload with and
  without alt text; a viewer.
- **Why**: AC-3, AC-5, AC-9, AC-12, AC-13, AC-16. jsdom proves neither the real drag sensor nor real uploads.
- **Watch out for**: `e2e/library.spec.ts` already opens the editor route and goes back; it must still pass.
  Wait for "Saved" before a reload, otherwise `beforeunload` asks.

### Accessibility

- **What**: axe-core in edit mode, read-only mode, and with the conflict and delete dialogs open; focus after
  add, duplicate, delete, Move, Remove image and Reload; live regions present before their text changes.
- **Why**: AC-9, AC-12, AC-13, AC-16, AC-18.
- **Watch out for**: dnd-kit may add its own live region and instructions; the preview's tab panel must not be
  focusable (AC-17).

### Translations / i18n

- **What**: the four editor states of AC-18 and the dnd-kit announcements.
- **Why**: AC-18.
- **Watch out for**: slide text, titles, alt text and display names are user data and stay unwrapped.

### Role-Based / Authorization

- **What**: a viewer and a 767 px host see no edit control and send no write; `403 forbidden` and
  `404 workspace_not_found` reach `report`.
- **Why**: AC-2, AC-3, AC-8, AC-16.
- **Watch out for**: use `can('content.edit')`, never role strings. `403 origin_rejected` is not an access change.

### Security (OWASP)

- **What**: markup in every text field is shown literally; ids are encoded in paths; wrong files send nothing.
- **Why**: AC-16, AC-17, AC-19.
- **Watch out for**: no `dangerouslySetInnerHTML` and no `URL.createObjectURL` (the CSP blocks `blob:`).

## UI Decision Matrix

| Data | Empty or null | Shown as |
| --- | --- | --- |
| Slides | none | "No slides yet." |
| Slide title and body | title empty | First line of the body in the list |
| Slide title and body | both empty | "Untitled slide" in the list; "Empty slide" in the preview when there is no image |
| Notes (read-only mode) | empty | No notes text (ASSUMPTION-12) |
| Image | null | "Add image" in edit mode; no image in the preview |
| Alt text | empty | `alt=""` in the preview, plus the not-ready issue unless decorative |
| Conflict `updatedBy` | null | "Someone else changed this presentation at {time}." |
| Save status | nothing saved yet | Empty live region |

## Assumptions

- **ASSUMPTION-1 (cached presentation, AC-2)**: every visit reads from the server, also after "New presentation"
  put the detail in the cache. The editor starts from the answer that arrived after it mounted, never from cached
  data, so a stale `version` cannot cause a false conflict. #31's caching code stays as it is.
- **ASSUMPTION-2 (route)**: the page is the child route `p/:presentationId` of `WorkspaceLayout`, and its state is
  tied to the workspace and presentation ids, so another presentation starts clean.
- **ASSUMPTION-3 (access change, AC-8)**: the editor does not remount on a new `epoch`, unlike the library,
  because that would drop the unsaved text. If the workspace itself is gone, the layout replaces the page.
- **ASSUMPTION-4 (session end, AC-8 and AC-10)**: the redirect after a `401` is not "in-app navigation": it is
  never blocked and asks nothing. A change of only the hash or query (the skip link) is not blocked either.
- **ASSUMPTION-5 (network error, AC-7)**: only a rejected `fetch` counts. A `2xx` with invalid JSON or a body that
  fails its schema stops the queue (AC-19).
- **ASSUMPTION-6 (lost answer)**: a request that was saved but whose answer was lost is retried with the old
  version and gets a conflict that names the host. Reload recovers; there is no special handling.
- **ASSUMPTION-7 (conflict without valid `meta`)**: the server always sends it. If it cannot be parsed, the editor
  shows the "any other `4xx`" alert with "Reload".
- **ASSUMPTION-8 (length of trimmed fields)**: the presentation title and the alt text are measured after
  trimming, as the server does. Slide title, body and notes are measured as typed.
- **ASSUMPTION-9 (dates)**: the conflict time uses i18next `datetime` formatting, as #31 does, although
  `code-typescript.md` names `date-fns`.
- **ASSUMPTION-10 (dialogs)**: "Delete slide" and "Leave without saving?" can use `ConfirmDialog`. The conflict
  dialog needs its own component, because it has one action, ignores Escape and is an `alertdialog`.
- **ASSUMPTION-11 (Leave)**: after "Leave", waiting requests are dropped and no retry continues in the
  background; the library lists are still invalidated.
- **ASSUMPTION-12 (unspecified texts)**: the not-found state has the document title "Presentation not found -
  Synapse". A slide without notes shows no notes text in read-only mode.
- **ASSUMPTION-13 (issues)**: the client does not compute readiness, so the marker follows a typed change only
  after the next save answers.

## Open Questions

- **Q1 (Non-blocking): dnd-kit API.** The packages are not installed and no library documentation was available
  here, so three points are unverified: replacing the built-in announcements with `t()` texts, the keyboard
  sensor in jsdom, and the need for a helper package. Assumed: `@code-frontend` checks the current documentation
  first. If the keyboard drag cannot run in jsdom, the E2E test covers it.
- **Q2 (Non-blocking): E2E in this story.** `plan.md` includes an E2E phase, while #33 owns the editor journeys and
  AC-18 gives #33 the layout checks. Assumed: this story adds the small set in the matrix, as #31 did with
  `e2e/library.spec.ts`. Alternative: leave all editor E2E to #33.
- **Q3 (Non-blocking): control characters.** A tab pasted into the presentation title or alt text is refused by the
  server with `400`, which stops the queue (AC-8). Assumed: follow the approved text and send the value.
  Alternatives: remove such characters while typing, or hold the field with an error.
- **Q4 (Non-blocking): signing out with unsaved changes.** AC-10 names links and the workspace switcher, not "Sign
  out". Assumed: signing out does not ask. Alternative: ask first.

No approved criterion conflicts with the current code, so there is no Blocking question.

## Discovered Requirements

- Handed to #33: visible focus, 24 by 24 px buttons, the sticky top bar and reduced motion in a real browser
  (AC-18).
- Possible follow-ups, out of scope: a "Retry now" action on the retrying status, and per-slide versions to make
  conflicts rarer.
