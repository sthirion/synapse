# Requirements: Story 33, End-to-end editor journeys and docs

- **Tracker story**: [33](https://github.com/sthirion/synapse/issues/33)
- **Mode**: approved acceptance criteria (copied verbatim from `context.md`)
- **Classification**: test and documentation; no product code change is expected
- **Tracker verdict**: Not needed

## Requirements

| ID | Requirement | Actor | Priority | Acceptance criteria |
| --- | --- | --- | --- | --- |
| REQ-E2E-001 | The suite shall create isolated test data through typed API helpers and committed fixtures, inside the run's temporary data folder. | Test author | Must | AC-1 |
| REQ-E2E-002 | The suite shall cover the editor journeys with pointer, keyboard, narrow screen and two concurrent hosts. | Host, editor | Must | AC-2, AC-3, AC-4, AC-5 |
| REQ-E2E-003 | The suite shall cover the library journeys with pointer and keyboard, and the viewer's read-only access. | Host, viewer | Must | AC-6, AC-7, AC-8 |
| REQ-E2E-004 | The suite shall check reflow, target size, contrast, focus and motion of the library, archive and editor. | Host | Must | AC-9, AC-10, AC-11 |
| REQ-E2E-005 | The new specs shall pass three repeats without a CI change. | Test author, CI | Must | AC-12 |
| REQ-DOC-001 | The docs shall record the editor decisions, the deploy note, the slide-type checklist and the layout. | Developer | Must | AC-13, AC-14, AC-15 |

Precondition for all: stories 26 to 32 are merged (they are closed) and the app is built.

## Acceptance Criteria (approved, verbatim)

Notation. Every test runs against the real built server (no `page.route`), is tagged `@TEST` and never `@PROD`,
and uses the `test` from `e2e/helpers/fixtures.ts` (own client IP per context). Locators use roles and accessible
names; the quoted texts are the `en.ts` strings of #31 and #32. "Desktop" is 1280 x 800, "tablet" 768 x 1024,
"phone" 320 x 568 CSS px. Set-up steps that are not under test (a second workspace, a member, a presentation
with slides and an image) go through the API helpers of AC-1; the step under test always goes through the UI.

**AC-1: Test data, isolation and helpers**

- Given `e2e/playwright.config.ts`, then `webServer.env` sets `DATA_DIR` to `E2E_DATA_DIR` (#29 AC-10); if #29 did
  not add it, this story does. No test writes under `apps/server/data`.
- Given the image fixtures, then two small files are committed under `e2e/fixtures/images/`: a JPEG
  (`landscape.jpg`) and a PNG (`square.png`), each under 50 KB, made for this repo (no third-party content),
  with no EXIF, GPS or other metadata, and with different bytes (so they never reuse one image id).
- Given `e2e/support/presentations.ts`, then it exports API helpers that use the signed-in context's request with
  `Origin` set to `baseURL`, send `If-Match` with the latest version, and parse every answer with its
  `@synapse/shared` schema: `uniquePresentationTitle(prefix?)` (`<prefix> <8 hex>`), `createPresentationByApi`,
  `addSlideByApi`, `updateSlideByApi` (config, notes, `imageId`, `imageAlt`, `imageDecorative`),
  `uploadImageByApi` (multipart, one `file` part, from a fixture path) and `archivePresentationByApi`. They
  extend the `callApi` pattern of `support/workspaces.ts` (methods `PATCH`, `PUT`, `DELETE`, the `If-Match`
  header, a multipart body) rather than adding a second request wrapper.
- Given any test, then it signs up its own host(s) (`createSignedInHost`, `addMember`); every presentation title
  and workspace name holds a random marker (`uniquePresentationTitle`, `uniqueWorkspaceName`); no test reads
  data another test created.
- Negative: given a helper call that gets an unexpected status, then the test fails at once with an
  `ApiCallError` naming the method, the route, the status and the error `code`, not with a later locator
  timeout.

**AC-2: Main editor journey: build, upload, reorder, reload**

- Given a new host at desktop on the empty library of their personal workspace ("There are no presentations here
  yet."), when they choose "New presentation", then they land on `/w/<id>/p/<new id>` with one slide.
- When they set the "Presentation title" field to a unique title, give slide 1 a Title and Body, add three
  `content` slides through "Add slide" (four slides in total) and give each a distinct Title, then the slide list
  shows the four labels in order and the status reaches "Saved".
- When they upload `landscape.jpg` on slide 2 through "Add image" and type its "Alt text", then the thumbnail and
  the preview `<img>` show the image (loaded: `naturalWidth` above 0) with that `alt`, and slide 2 has no "Not
  ready" marker.
- When they upload `square.png` on slide 3 and leave "Alt text" empty and "Decorative image" unchecked, then after
  "Saved" slide 3's entry shows "Not ready" and the alt field shows "Add alt text, or mark the image as
  decorative."
- When they drag slide 4's "Reorder slide 4" handle with the pointer to the top, then the list shows the new order
  at once and the polite region says "Slide 4 moved to position 1 of 4.".
- When the status shows "Saved" and the page is reloaded, then the title, the four slides in the new order, every
  Title and Body, both images, slide 2's alt text and slide 3's "Not ready" marker are as the host left them;
  "Back to library" shows the card with "4 slides".
- Given the uploads, then `E2E_DATA_DIR/images/<workspace id>/` holds exactly two `.webp` files (images are
  stored in the run's folder, AC-1).
- Negative (real browser unload guard, #32 AC-10): given a Title typed less than 800 ms ago, when the page is
  closed with `page.close({ runBeforeUnload: true })`, then a `beforeunload` dialog is raised; when the test
  dismisses it, the page stays open, the status reaches "Saved" and the typed Title is there after a reload.

**AC-3: Keyboard-only edit journey**

Runs in desktop Chromium with `page.keyboard` only after the editor is opened (no click, no `fill`).

- Given a host on the editor of a presentation with one slide, when they Tab to "Add slide" and add two `content`
  slides, then each new slide is selected and its list entry has focus (#32 AC-12).
- When they Tab into the Title and Body fields and type, then the text shows in the list and the preview.
- When they focus "Reorder slide 3", press Space, ArrowUp twice and Space, then the order changes and "Slide 3
  moved to position 1 of 3." is announced; when they press "Move slide 1 down" with Enter, then the slide moves,
  the announcement follows and focus stays on that slide's Move button (or its other Move button when the pressed
  one became disabled).
- When they press "Delete slide 2" with Enter, then focus is inside the "Delete slide 2?" dialog; Enter on
  "Delete" removes it and focus moves to the next slide's entry (#32 AC-12).
- When the status shows "Saved" and the page is reloaded, then the two remaining slides, their text and their order
  are kept.
- Every Tab stop in this journey has a visible focus indicator (`collectTabStops`), and focus never falls back to
  `<body>` after a dialog closes.
- Negative: given a keyboard drag picked up with Space and moved with ArrowDown, when Escape is pressed, then the
  order is restored and no `PUT .../slide-order` request is sent.

**AC-4: Editor breakpoint**

- Given a host on the editor at 768 x 1024, then the edit controls show ("Presentation title" field, "Add slide",
  the Title and Body fields).
- When the viewport is set to 767 x 1024 (no reload), then "Editing needs a screen at least 768 pixels wide." shows
  and there is no "Add slide", no Reorder, Move, Delete or Duplicate button, no text field and no "Add image";
  the slide list and the preview tabs still work. Back at 768 x 1024, the edit controls return.
- Given a Title typed at 768 px, when the viewport is set to 767 px within the 800 ms debounce, then the
  `PATCH .../slides/:slideId` is sent at once (`page.waitForResponse`, no sleep) and the text is there after a
  reload.
- Negative: while at 767 px, no state-changing request (`POST`, `PATCH`, `PUT`, `DELETE`) is started by the page
  apart from the slide `PATCH` flushed in the previous bullet.
- Structure: one test with one host that goes through these states in order (768, 767, 768, then the flush).

**AC-5: Two hosts, conflict dialog**

- Given an owner and an editor of one organization workspace (`addMember(owner, 'editor')`), each in their own
  browser context with the same presentation open, when the editor changes slide 1's Title and sees "Saved", and
  the owner (still on the version loaded before) then types in slide 1's Body, then the owner gets an
  `alertdialog` saying "<editor's display name> changed this presentation at <time>." that lists the owner's
  unsaved Body text in a read-only text area.
- When the owner chooses "Reload", then the dialog closes, slide 1 shows the editor's Title, slide 1 stays selected
  and its list entry has focus.
- Given the open conflict dialog, then `blockingAxeRules` reports nothing with a System theme in light and in dark
  (`emulateMedia`), at desktop and tablet widths (AC-10).
- Negative (server state): after Reload, the owner's Body never reached the server: a further page reload shows
  the editor's Title and the Body as the editor left it, and the editor's own page, reloaded, shows no conflict
  dialog.

**AC-6: Library journey: duplicate, copy, archive, restore, delete**

Set-up: a host, an organization workspace `Team <random>` they own (`createWorkspace`), and in their personal
workspace a presentation with two slides, slide 1 holding `landscape.jpg` with alt text (API helpers).

- Given the personal library, when the host chooses "Actions for <title>" then "Duplicate", then ""Copy of <title>"
  created." is announced, the "Copy of <title>" card shows "2 slides", and in its editor slide 1's image loads.
- When they choose "Copy to workspace" on the original, then the "Copy to another workspace" dialog lists
  `Team <random>` and not the current workspace; after choosing it and "Copy", "Copied to Team <random>." and
  "Open the copy" show and the personal library still has two cards.
- When they follow "Open the copy", then the editor opens at `/w/<team id>/p/<copy id>`, slide 1's image loads
  (`naturalWidth` above 0) from a URL under `/api/workspaces/<team id>/images/`, a `GET` of that URL answers `200`
  with `Content-Type: image/webp`, and `E2E_DATA_DIR/images/<team id>/` holds one `.webp` file.
- When they choose "Archive" on the original, then ""<title>" moved to the archive." is announced and the card
  leaves the library; the Archive page lists it with an "Archived ..." line. "Restore" brings it back to the
  library with ""<title>" restored to the library.".
- When they archive it again and choose "Delete permanently" in the archive and confirm the "Delete "<title>"
  permanently?" dialog, then ""<title>" was deleted." is announced, neither the archive nor the library lists it,
  and its editor URL shows "Presentation not found". The duplicate's image still loads (images shared by the
  duplicate are not removed).
- Negative (workspaces never share files, #29 AC-11, #30 AC-7): a `GET` of the copy's image id under the
  personal workspace (`/api/workspaces/<personal id>/images/<copy image id>`) answers `404 image_not_found`.

**AC-7: Keyboard-only library journey**

Runs in desktop Chromium with `page.keyboard` only (no click, no `fill`).

- Given a host on their library, when they reach "New presentation" with Tab and press Enter, then the editor
  opens; "Back to library" with Enter returns to the library.
- When they open "Actions for <title>" with Enter, choose "Rename", type a new title and press Enter, then the
  "Rename presentation" dialog had focus in its Title field, "Presentation renamed." is announced and focus is
  back on the actions button.
- When they choose "Archive", then focus moves to the `h1`; when they reach the "Archive" navigation link and press
  Enter, then the archive lists the card; "Restore" moves focus to the `h1`.
- When they archive it again and, in the archive, choose "Delete permanently", then focus is inside the dialog;
  Escape closes it with focus on the actions button; reopening and confirming moves focus to the `h1` and the
  archive shows "The archive is empty.".
- Negative: no Tab stop lands on a hidden or `inert` element, every stop has a visible focus indicator, and focus
  never falls back to `<body>` after a dialog closes or a card is removed.

**AC-8: Viewer sees everything read-only**

Set-up: an owner, a viewer (`addMember(owner, 'viewer')`), and in the workspace one active presentation with an
image and alt text and one archived presentation (API helpers).

- Given the viewer on the library and the archive, then they see the cards (title link, slide count, edited or
  archived line), search and sort, and no "New presentation" and no "Actions for ..." button.
- Given the viewer opens the active presentation, then the editor shows "You can view this presentation.", the
  title as text, the slide list (select only), the image preview with its alt text and the preview tabs, and no
  "Presentation title" field, "Add slide", Reorder, Move, Delete or Duplicate button, text field, "Add image" or
  save status.
- Given the viewer opens the editor URL of the archived presentation, then "This presentation is archived." and
  "You can view this presentation." show, with no edit control.
- Negative: while the viewer uses the library, archive and editor (selecting slides, switching to "Phone"), no
  `POST`, `PATCH`, `PUT` or `DELETE` request is sent (checked with `page.on('request')`).

**AC-9: Library and archive layout (reflow and target size)**

Set-up: a workspace named with 80 code points and no space (`createWorkspace`), 51 presentations (so "Load more"
shows), one titled with 120 code points and no space, and one archived presentation with such a title.

- Given phone (320 x 568) and 400% zoom of 1280 x 1024 (320 x 256 CSS px), when each state is shown, then
  `hasHorizontalOverflow` is false and every open dialog and the actions panel lie inside the viewport (a dialog
  taller than the viewport scrolls inside). States: library; actions panel open; "Rename presentation" open;
  "Copy to another workspace" open; archive; "Delete ... permanently?" open.
- Given the same states at phone width, then each of these targets is at least 24 x 24 CSS px (bounding box,
  WCAG 2.5.8): "New presentation", the search box, the sort select, every "Actions for ..." button, every panel
  button, "Load more", the "Library" and "Archive" links, and the dialog buttons.
- Given wider viewports (768 and 1280 px), then there is no horizontal overflow either.
- Negative: given the 120-code-point title, then the card's text is in the DOM in full and the card's box does not
  extend past the viewport.
- Structure: one test with one host; the fixtures are created once by API inside the test, then it loops over
  viewports and states.

**AC-10: axe-core on library, archive and editor**

- Given the library states (library with cards, actions panel open, "Rename presentation" open, "Copy to another
  workspace" open, empty library of the personal workspace) and the archive states (archive with cards, "Delete
  ... permanently?" open), when `blockingAxeRules` runs in the explicit Light and explicit Dark theme states
  (`THEME_STATES`) at phone, tablet and desktop, then it reports no serious or critical violation (this includes
  text contrast, WCAG 1.4.3, and target size, 2.5.8).
- Given the editor in edit mode with a slide holding an image with alt text and a "Not ready" slide showing its
  issue, the add-slide menu open, the "Delete slide n?" dialog open, the "Phone" preview tab selected, and the
  image error alert shown for a text file chosen through "Add image" ("Choose a JPEG, PNG or WebP image."),
  when `blockingAxeRules` runs in Light and Dark at tablet and desktop, then it reports no serious or critical
  violation; the same for the read-only editor at 767 x 1024. The conflict dialog is covered by AC-5.
- Given the library and the editor in Light and in Dark, when focus moves with Tab through the first 15 stops,
  then each focused control's outline is visible and its colour has a contrast of at least 3:1 against the
  background colour behind the control (the nearest ancestor with a non-transparent background) (WCAG 1.4.11).
- Negative (the check is not silenced): given the landing page `/` opened signed out in the explicit Dark theme
  with an element injected by the test (`page.evaluate`) whose text colour is `#333333` on the dark background, when
  `blockingAxeRules` runs, then it reports `color-contrast` naming that element. No new test passes `exclude`
  selectors except for content an open panel deliberately covers, with a comment naming why.
- Structure: four tests. Library (one host, loops over its states, themes and widths, then the library focus
  outline check in both themes); archive (one host, same loop); editor (one host, loops over the edit states and
  the read-only state at 767 x 1024, then the editor focus outline check in both themes); the injected-contrast
  guard (no sign-in, no mail).

**AC-11: Editor in a real browser: focus, sticky bar, targets, motion**

- Given a presentation with 12 slides at 768 x 600, when the host Tabs forward from the top bar through the slide
  list to the last slide's controls and into the editor panel, and then Shift+Tabs back, then every focused element
  is at least partly visible: inside the viewport and not wholly covered by the sticky top bar (WCAG 2.4.11).
- Given the editor at tablet and desktop, then "Reorder slide n", "Move slide n up", "Move slide n down", "Delete
  slide n", the slide duplicate button and "Remove image" are each at least 24 x 24 CSS px (WCAG 2.5.8).
- Given `emulateMedia({ reducedMotion: 'reduce' })`, when a slide is picked up with Space, moved with ArrowDown and
  dropped, then after each key `document.getAnimations()` holds no running animation on the slide list (#32 AC-18
  turns off drag animations only; colour transitions on hover or focus are not checked).
- Negative: given a focused control at any of these stops, then its outline is not `none` (no missing focus
  indicator in the editor).
- Structure: one test with one host (12 slides by API, one with an image) that runs the four checks in order.

**AC-12: Stable under repetition, with no CI change**

- Given the new specs, when `node .github/scripts/test/test.mjs e2e --scope created --repeat 3` runs (and, before
  the pull request, `--scope all --repeat 3`), then every test passes in all three repeats.
- No new spec has `page.waitForTimeout` or a fixed sleep; every wait is a Playwright auto-wait, `expect.poll`,
  `waitForResponse`, or the save status reaching "Saved"; no test depends on another or on order; no spec
  hard-codes an email address, a client IP, a workspace or presentation id, or a title without a random marker.
- Limits stay far below their caps because every test has its own host and workspaces: per test at most 3 image
  uploads (cap 30 per user per hour), 2 duplicates or copies (cap 30 per user per hour), 52 presentations
  (cap 1,000 per workspace) and 12 slides (cap 100).
- Account limits stay per test: sign-up is limited to 3 per minute per client IP and sign-in to 5 per minute per
  client IP (`apps/server/src/auth/limits.ts`). Each test's page and request contexts send their own random
  `X-Forwarded-For` from `e2e/helpers/fixtures.ts`, and `addMember` signs up the member in a new context with its
  own IP, so a test makes at most one sign-up per IP. Verification mail is limited to 3 per hour per address;
  each host's address is new and gets 1.
- Tests and mail (each host costs 1 `verify-email`; `addMember` costs 2: invitation and verification):

  | Spec | Test | AC | Mail |
  | --- | --- | --- | --- |
  | `editor-journeys.spec.ts` | build, upload, reorder, reload (with the unload guard) | AC-2 | 1 |
  | `editor-journeys.spec.ts` | breakpoint 768/767 and flush (one loop) | AC-4 | 1 |
  | `editor-journeys.spec.ts` | conflict between two hosts, axe on the dialog | AC-5 | 3 |
  | `editor-keyboard.spec.ts` | keyboard-only editing | AC-3 | 1 |
  | `library-journeys.spec.ts` | duplicate, copy, archive, restore, delete | AC-6 | 1 |
  | `library-journeys.spec.ts` | viewer read-only | AC-8 | 3 |
  | `library-keyboard.spec.ts` | keyboard-only library | AC-7 | 1 |
  | `presentation-layout.spec.ts` | library and archive reflow and targets (one loop) | AC-9 | 1 |
  | `presentation-layout.spec.ts` | editor focus, 2.4.11, targets, reduced motion (one loop) | AC-11 | 1 |
  | `presentation-accessibility.spec.ts` | library axe and outline (one loop) | AC-10 | 1 |
  | `presentation-accessibility.spec.ts` | archive axe (one loop) | AC-10 | 1 |
  | `presentation-accessibility.spec.ts` | editor axe and outline (one loop) | AC-10 | 1 |
  | `presentation-accessibility.spec.ts` | injected low contrast is reported | AC-10 | 0 |
  | **Total** | 13 tests | | **16** |

- Outbox capacity: the outbox keeps the newest 100 messages across all addresses (`OUTBOX_CAPACITY`) and is never
  drained per test. One repeat of the whole suite sends about 30 (#18) + 25 (#25) + 16 (#33) = 71, a margin of 29
  within one repeat. A `--repeat 3` run sends about 213, more than 100, as it already does today (#25 AC-10). That
  is safe because every test reads each mail with the outbox poll right after the action that sent it, so a
  message is only lost if more than 100 mails are sent in the seconds between a send and its read; with the
  configured workers that cannot happen. No test reads a mail it did not just cause. A future change that would
  push #33 above 20 per repeat reuses a host within its own test instead of signing up another.
- Given CI, then no workflow change is needed: the `e2e` job already runs `e2e/**/*.spec.ts` in the projects of
  `playwright.config.ts` with Chromium installed, and the fixtures are committed files.
- Negative: given a new spec that fails in one of the three repeats, then it is fixed, never retried or given a
  longer timeout to hide it; a failure caused by #26 to #32 code is filed as a bug.

**AC-13: `decisions.md` records the editor decisions**

Given `.github/memorybank/decisions.md`, then it has a new dated entry "Presentation editor and library", newest
first, that states:

- **Draft and ready slides**: each slide type has a lenient `draftConfig` (shapes and maximum lengths, enforced on
  every save) and a complete `config` that marks a slide ready; incomplete slides always save; only starting a
  session needs ready slides. An image needs alt text unless decorative, enforced through readiness
  (`image_alt_required`), never by refusing a save. `content` text is kept as typed (no trim on save).
- **Presentation versioning**: one integer `version` per presentation; every change (rename, slide add, update,
  delete, duplicate, reorder) sends `If-Match: <version>` and increments it; a missing header is
  `428 version_required`, a stale one `409 version_conflict` with who changed it and when; the editor sends one
  operation at a time and shows a conflict dialog with Reload; there is no merge and no co-editing.
- **Image cleanup**: only orphaned image files are removed (no slide uses them and no registered reference
  provider claims them), by the hourly cleanup, 24 hours after upload at the earliest. Presentations and slides
  never expire: they are removed only by a permanent delete from the archive or by deleting the workspace. A
  permanent delete removes the presentation and its slides, not the image files; the images no slide uses any
  more become orphans and the hourly cleanup removes them (a deleted workspace's folder is removed by the cleanup
  too).
  Duplicates share images in a workspace; a copy to another workspace copies the files (workspaces never share
  files).
- **Data folder**: `DATA_DIR` holds the images (`DATA_DIR/images/<workspaceId>/<imageId>.webp`); default
  `apps/server/data` outside production, required in production, where it must point to the persistent volume.
- The draft schema, updated in place: the `presentations` and `slides` lines list the shipped columns of #26
  AC-15, and an `images` line is added.
- Negative: the entry names no competitor product, holds no secret or real address, and does not contradict an AC
  of #26 to #32.

**AC-14: README: deploy note and "Adding a slide type"**

Given `README.md`, then:

- The **Configuration** section says that uploaded images are stored under `DATA_DIR` (default `apps/server/data`
  outside production), that **production requires `DATA_DIR` set to the persistent volume** (the server refuses
  to start without it), and that a backup must include both the SQLite file (`DB_PATH`) and `DATA_DIR/images`.
- The **Checks and CI** section says the end-to-end run keeps its database and images in a temporary folder
  (`E2E_DATA_DIR`) that is removed afterwards.
- A new section **Adding a slide type** is a numbered checklist, each step naming its file:
  1. Define the type in `packages/shared/src/slides/<type>.ts` with `defineSlideType`: `type`, `configVersion` 1,
     `draftConfig` (every field optional, maximum lengths in code points, no control characters), `config`
     (complete), `defaultConfig()` (must pass `draftConfig`), `response` (the audience answer schema, or `null`).
     Issues hold only a `path` and a `code`. Do not use the reserved top-level config names `notes`, `imageId`,
     `imageAlt`, `imageDecorative`. Put limits in named constants.
  2. Add it to `slideTypeDefinitions` in `@synapse/shared` (its order is the add-slide menu order). The server
     registry picks it up; no route, service or table changes.
  3. Add the web module in `apps/web/src/slides/<type>/` with `defineSlideEditor({ type, labelKey, icon,
     EditorPanel, Preview })` and register it; the app fails at start when a shared type has no module.
  4. Add every label and issue message to `apps/web/src/i18n/en.ts`; show each issue next to one field.
  5. Render slide text as text (never as HTML) in both preview variants (Big screen and Phone), with no heading and
     no focusable element.
  6. To change a config later, raise `configVersion` and add `migrateConfig(fromVersion, config)`; no database
     migration.
  7. Tests: shared unit tests (draft and ready boundaries, `defaultConfig`, migration), a server integration test
     adding and updating a slide of the type, web unit tests (panel, preview, pseudo-locale, axe), and an E2E
     journey when the type adds a new interaction.
- The checklist links to the `decisions.md` entry of AC-13 for the contract and versioning rules.
- Negative: the README names no competitor product and no secret; it does not describe behaviour the AC of #26 to
  #32 do not have.

**AC-15: `project-config.md` matches the new layout**

- Given `.github/project-config.md`, then the backend layout lists `apps/server/src/slides/` (server registry) and
  `packages/shared/src/slides/` (slide types and registry), the frontend layout lists `apps/web/src/slides/`
  (slide editor modules), and **Local data** adds: uploaded images under `DATA_DIR/images` (default
  `apps/server/data`, gitignored; required in production).
- Negative: no other section changes, and the Authorization Model text of #25 is kept as it is.

## Codebase Check

Checked by reading the source; no test was run.

| Item the AC rely on | Result |
| --- | --- |
| Quoted UI strings | All present in `apps/web/src/i18n/en.ts` with the quoted wording |
| Routes and error codes | `/w/:id/p/:id`, `.../slides`, `.../slide-order`, `.../images/:id`, `image_not_found`, `version_required`, `version_conflict` exist |
| `DATA_DIR` in `webServer.env` | Already set to `E2E_DATA_DIR` (from story 29); nothing to add. Teardown removes the folder |
| Caps | 30 uploads per hour, 30 copies per hour, 1,000 presentations, 100 slides, outbox 100, sign-up 3 and sign-in 5 per minute: as stated |
| Debounce, breakpoint | `DEBOUNCE_MS` 800, `(min-width: 768px)`: as stated |
| Existing E2E helpers | `createSignedInHost`, `addMember`, `createWorkspace`, `uniqueWorkspaceName`, `ApiCallError`, `blockingAxeRules`, `collectTabStops`, `hasHorizontalOverflow`, `THEME_STATES` exist |
| `callApi` | Has `GET`, `POST`, `PATCH`, `DELETE` and extra headers; **missing** `PUT` and multipart |
| `support/presentations.ts` | Exists since story 31 with `createByApi`, `archiveByApi` and others; the AC-1 names are **missing** (ASSUMPTION-1) |
| `support/editor.ts` | Exists since story 32: `seedPresentation`, `responseTo`, `expectSaved`, `expectSlideOrder`, `control`, `field`; reuse them |
| `e2e/fixtures/images/` | **Missing**; this story creates it |
| Slide-type contract, cleanup, schema | `defineSlideType`, `slideTypeDefinitions`, `defineSlideEditor`, start-up failure without a module, 24 hour grace, hourly run and the three tables match AC-13 and AC-14 |

No approved criterion is contradicted or made impossible by the code.

## BDD Scenarios

```gherkin
Feature: Presentation editor and library end to end

  # AC-1
  Scenario: Helpers prepare isolated data for a test
    Given a newly signed-up host and a presentation title with a random marker
    When the test creates a presentation, adds a slide and uploads a fixture by API
    Then every answer parses with its shared schema
    And the files are written under E2E_DATA_DIR and not under apps/server/data

  Scenario: A helper call with an unexpected status fails at once
    Given an API helper call the server refuses
    When the answer arrives
    Then an ApiCallError names the method, the route, the status and the error code

  # AC-2
  Scenario: A host builds a presentation and finds it unchanged after a reload
    Given a new host on the empty library of the personal workspace at desktop size
    When they create four slides, upload two images, drag slide 4 to the top and see "Saved"
    And they reload the page
    Then the title, order, texts, images, alt text and "Not ready" marker are kept
    And the library card shows "4 slides"
    And the workspace's image folder holds exactly two .webp files

  Scenario: Closing the page with an unsent edit asks first
    Given a slide Title typed less than 800 ms ago
    When the page is closed with the unload guard active and the test dismisses the dialog
    Then the page stays open, the status reaches "Saved" and the Title survives a reload

  # AC-3
  Scenario: A host edits a presentation with the keyboard only
    Given a host on the editor of a presentation with one slide
    When they add, type, reorder, move and delete slides with the keyboard
    Then each change is announced and focus lands on the expected control
    And the two remaining slides are kept after a reload

  Scenario: Escape cancels a keyboard drag
    Given a slide picked up with Space and moved with ArrowDown
    When the host presses Escape
    Then the order is restored and no slide-order request is sent

  # AC-4
  Scenario: Narrowing the screen makes the editor read-only and sends the pending edit
    Given a host who has just typed a Title at 768 x 1024
    When the viewport becomes 767 x 1024 within the debounce
    Then the slide PATCH is sent at once and the text is there after a reload
    And "Editing needs a screen at least 768 pixels wide." shows

  Scenario: The narrow editor starts no change
    Given the editor at 767 x 1024
    When the host selects slides and switches preview tabs
    Then no edit control is shown and no state-changing request is started

  # AC-5
  Scenario: A stale edit opens the conflict dialog and Reload shows the other version
    Given an owner and an editor with the same presentation open
    When the editor saves a new Title and the owner then types in the Body
    Then the owner's alertdialog names the editor and lists the unsaved Body
    And after "Reload" slide 1 shows the editor's Title and its entry has focus

  Scenario: The refused edit never reaches the server
    Given the owner chose "Reload" in the conflict dialog
    When both hosts reload their pages
    Then both see the editor's Title and Body and no conflict dialog

  # AC-6
  Scenario: A host duplicates, copies, archives, restores and deletes a presentation
    Given a presentation with an image in the personal workspace and an owned team workspace
    When the host runs each action from the card
    Then each result is announced and the cards change accordingly
    And the images of the duplicate and of the copy still load after the original is deleted

  Scenario: An image of the copy is not served by the source workspace
    Given the image id of the copy in the team workspace
    When the host requests that id under the personal workspace
    Then the answer is 404 image_not_found

  # AC-7
  Scenario: A host manages the library with the keyboard only
    Given a host on their library
    When they create, rename, archive, restore and permanently delete a presentation by keyboard
    Then focus moves to the actions button or the h1 as specified
    And the archive shows "The archive is empty."

  Scenario: Keyboard focus is never lost in the library
    Given the keyboard-only library journey
    When a dialog closes or a card is removed
    Then focus is not on the body and no Tab stop is hidden or inert

  # AC-8
  Scenario: A viewer reads the library, archive and editor
    Given a viewer, an active presentation with an image and an archived presentation
    When the viewer opens the library, the archive and both presentations
    Then the content shows with "You can view this presentation." in the editor

  Scenario: A viewer has no way to change anything
    Given the viewer uses the library, archive and editor
    When they select slides and switch to the "Phone" preview
    Then no edit control is shown and no state-changing request is sent

  # AC-9
  Scenario: The library and archive reflow at 320 px and 400% zoom
    Given 51 presentations and names without spaces at their maximum length
    When each state is shown at each viewport
    Then there is no horizontal overflow and every listed target is at least 24 x 24 px

  Scenario: A title of 120 code points without a space stays inside its card
    Given a card with that title at phone width
    When the card is measured
    Then the full text is in the DOM and the box does not pass the viewport edge

  # AC-10
  Scenario: Library, archive and editor have no blocking axe violation
    Given each listed state in explicit Light and explicit Dark at the listed widths
    When the axe check runs
    Then no serious or critical violation is reported
    And the first 15 focus outlines have a contrast of at least 3:1

  Scenario: The axe check reports an injected contrast failure
    Given the landing page in explicit Dark with injected text in #333333
    When the axe check runs
    Then it reports color-contrast naming that element

  # AC-11
  Scenario: Focus in a long editor is never hidden by the sticky bar
    Given a presentation with 12 slides at 768 x 600
    When the host tabs forward to the editor panel and back
    Then every focused element is at least partly visible below the sticky bar

  Scenario: No missing focus indicator and no drag animation with reduced motion
    Given a host who prefers reduced motion
    When they tab through the controls and drag a slide with the keyboard
    Then no outline is none and no animation runs on the slide list

  # AC-12
  Scenario: The new specs pass three repeats
    Given the 13 new tests
    When they run with --repeat 3
    Then every test passes in every repeat without a CI workflow change

  Scenario: A flaky test is fixed and not hidden
    Given a new test that fails in one repeat
    When the cause is handled
    Then the test is fixed or a product bug is filed, with no retry and no longer timeout

  # AC-13
  Scenario: The editor decisions are recorded
    Given decisions.md
    When a developer reads the newest entry
    Then it states the draft, versioning, cleanup and data folder rules and the shipped schema

  Scenario: The decisions entry holds no forbidden content
    Given the new decisions entry
    When it is reviewed
    Then it has no competitor name, secret, real address or contradiction with stories 26 to 32

  # AC-14
  Scenario: A developer follows the slide-type checklist
    Given the README
    When a developer opens "Adding a slide type"
    Then seven numbered steps name their files and link to the decisions entry

  Scenario: The README describes only shipped behaviour
    Given the changed README sections
    When they are compared with stories 26 to 32
    Then nothing undocumented there, no secret and no competitor name appears

  # AC-15
  Scenario: The project configuration lists the slide folders and image data
    Given project-config.md
    When an agent reads the layouts and Local data
    Then the three slides folders and DATA_DIR/images are listed

  Scenario: Other project configuration sections stay unchanged
    Given the diff of project-config.md
    When it is reviewed
    Then only the layouts and Local data changed
```

## Test Awareness Matrix

| Category | Applicable? | What to test, why, and what to watch out for |
| --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | No server or shared code changes |
| **Unit Tests (Frontend)** | Not Applicable | No web code changes; stories 31 and 32 hold the unit tests |
| **API Integration Tests** | Not Applicable | No route changes. The existing `image-startup.spec.ts` already checks the E2E `DATA_DIR` line in the Playwright config: keep that line's form |
| **E2E / Playwright Tests** | Required | The 13 tests of the AC-12 table (AC-2 to AC-11), including keyboard-only use and the 768/767 px limit. See the pitfalls below |
| **Accessibility (WCAG 2.2 AA)** | Required | Automated in E2E: axe states, outline contrast, focus not obscured, target size, reflow, reduced motion (AC-3, AC-5, AC-7, AC-9 to AC-11). Watch out: loop over themes needs its own theme switch (see below) |
| **Translations / i18n** | Not Applicable | No new UI string; the specs use the English strings of `en.ts` |
| **Role-Based / Authorization** | Required | E2E: viewer read-only without a state-changing request (AC-8), editor and owner conflict (AC-5) |
| **Security (OWASP)** | Required | E2E: image of one workspace is not served by another, `404 image_not_found` (AC-6). Fixtures carry no metadata (AC-1); docs hold no secret (AC-13, AC-14) |
| **Documentation** | Recommended | Review of AC-13 to AC-15 against the code, plus `npm run lint` for formatting |

Pitfalls for the E2E tests:

- **Theme loops**: `applyThemeState` seeds the saved theme once per tab (a `sessionStorage` guard), so a second call
  on the same page does not change the theme. Within one test, set `synapse.theme` in `localStorage` and reload,
  or use the theme toggle.
- **Viewport**: the `desktop-chromium` project defaults to 1280 x 720; set 1280 x 800 (`DESKTOP`) explicitly.
- **"Saved" can be stale**: it may still show from an earlier save, and it is empty after a reload. Wait for the
  write's response (`responseTo`) before `expectSaved`, and never wait for "Saved" right after a reload.
- **Tab budget**: `tabTo` stops after 30 presses; 12 slides have about 70 stops, so AC-11 needs its own loop.
- **Delete dialogs** open with focus on "Cancel"; the confirm button comes before it in the Tab order.
- **Empty library** shows both "New presentation" and "Create your first presentation"; use exact names.
- **Workspace name of 80 code points**: `uniqueWorkspaceName` contains a space, so build this name separately and
  keep a random marker in it.
- **Injected contrast element**: set its colour through `element.style`, because the Content Security Policy
  refuses inline style attributes and style elements.
- **Actions panel** is in the page flow, so scroll it into view before measuring it at 320 x 256.

## Assumptions

- **ASSUMPTION-1** (gap: AC-1 names helpers that exist under other names): `createByApi` and `archiveByApi` are renamed
  to `createPresentationByApi` and `archivePresentationByApi` and their callers updated, instead of keeping
  duplicates. `seedPresentation` is kept and may use the new slide helpers.
- **ASSUMPTION-2** (gap: AC-2 "the thumbnail and the preview `<img>` ... with that `alt`"): the alt text is checked on the
  preview image. The thumbnail in `ImageField.tsx` has an empty `alt` by design, beside its "Alt text" field, so
  only its loading is checked.
- **ASSUMPTION-3** (gap: stories 31 and 32 already added overlapping specs): `editor.spec.ts`, `library.spec.ts` and the
  two `*-accessibility.spec.ts` files stay, and the 13 new tests are added in the files the AC-12 table names.
- **ASSUMPTION-4** (gap: the AC-12 mail estimate predates those specs): they send about 29 more mails per repeat, so one
  repeat sends about 100 instead of 71, and the stated margin of 29 is gone. The AC's safety argument (each mail
  is read right after it is sent) does not depend on that margin, so nothing changes in the tests.
- **ASSUMPTION-5** (gap: AC-1 negative has no row in the AC-12 table): every new helper goes through `callApi`, whose
  `ApiCallError` is already covered by `workspace-helpers.spec.ts`; no fourteenth test is added.
- **ASSUMPTION-6** (gap: AC-7 creates a presentation through the UI, which gets the default title "Untitled
  presentation"): the rename step gives it the random marker; the default title is unique in the host's own
  workspace.
- **ASSUMPTION-7** (gap: `.claude/rules/test-e2e.md` prefers `data-testid`): the approved AC ask for roles and accessible
  names, as the existing specs do, so those are used.
- **ASSUMPTION-8** (gap: AC-14 step 3 lists five properties of `defineSlideEditor`): the README may also mention the
  optional `fields` and `issueMessages`, which step 4 needs to show an issue next to its field.

## Open Questions

None blocking. The three Non-blocking points are answered by assumptions:

1. **Non-blocking**: rename the existing helpers, or add the AC-1 names next to them? Taken: rename (ASSUMPTION-1).
2. **Non-blocking**: keep the overlapping specs of stories 31 and 32? Taken: keep (ASSUMPTION-3).
3. **Non-blocking**: accept that one full repeat now sends about 100 mails, the outbox capacity? Taken: accept
   (ASSUMPTION-4).

## Discovered Requirements

- **Delete dialog wording** (out of scope): the permanent-delete dialog says "Its slides and images are removed for
  everyone in this workspace", while images shared with a duplicate stay and unused ones are removed by the
  cleanup at least 24 hours after upload. A later story could correct the text.
