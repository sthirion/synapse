# Requirements: #40 Web presenter view and phone remote

**Story**: [#40](https://github.com/sthirion/synapse/issues/40) | **Scope**: `[frontend]` | **Effort**: L
**Mode**: Approved AC. The criteria below are copied verbatim from `context.md` and may not be changed.
**Tracker verdict**: Not needed

## Summary

Adds the "Present" buttons, the "Active sessions" strip, the presenter view (`/w/:workspaceId/s/:sessionId/present`) and
the phone remote (`/w/:workspaceId/s/:sessionId/remote`). No server or shared code changes. The big-screen page is #41;
this story only links to it.

## Requirements

All are priority Must, tracker story #40.

| ID | The system shall | Actor | Precondition | AC |
| --- | --- | --- | --- | --- |
| REQ-HOST-001 | start a session from the library or editor, or explain why it cannot | Member with `session.run` | Presentation exists | AC-1 to AC-4 |
| REQ-HOST-002 | show the active sessions and let the host return to theirs | Member, host | In the library | AC-5 |
| REQ-HOST-003 | show the host the state of the session | Host | Session active | AC-6 to AC-8 |
| REQ-HOST-004 | let the host control the session with buttons and keys | Host | Connected | AC-9 to AC-14 |
| REQ-HOST-005 | let the host control the session from a phone | Host | Signed in on the phone | AC-15, AC-16 |
| REQ-HOST-006 | be usable by keyboard and screen reader, and translatable | Host | None | AC-17 |

## Acceptance Criteria

"Host" is the user in the session's `hostUserId`. Quoted texts are exact and live in `i18n/en.ts`. Schema, event, command
and error names are those of #34. "Ended screen" and "not-host screen" are defined in AC-6.

### AC-1: Start with "Present"

- Given I hold `session.run`, when I view the library or the editor, then each library card has a visible "Present" button
  (accessible name "Present {title}"), and the editor bar has one, at every screen width.
- Given a ready presentation, when I choose "Present", then
  `POST /api/workspaces/:workspaceId/presentations/:presentationId/sessions` is sent once with `{}`, and on `201` I go to
  `/w/:workspaceId/s/:sessionId/present`.
- Given the request runs, then the button reads "Starting..." and a second choice sends nothing.
- Given a library 320 CSS px wide, then the card button causes no horizontal scrolling, also with a 120-character title
  without spaces.
- Negative: given I am a viewer, then there is no "Present" button. Archive cards never have one.
- Negative: given the start fails, then I stay on the page and an alert shows:

| Error | Message |
| --- | --- |
| `presentation_empty` | "This presentation has no slides. Add a slide first." |
| `presentation_not_found` | "This presentation no longer exists."; the library list refreshes |
| `401`, `403 forbidden`, `workspace_not_found` | The existing sign-in redirect or access notice |
| Network failure or other | "Something went wrong. Try again." |

### AC-2: "Present" in the editor with unsaved changes

- Given unsaved changes or a running image upload, when I choose "Present", then the editor saves first and the button reads
  "Saving...". The start request is sent only when nothing is pending.
- Negative: given changes are still unsaved after 5 seconds, or saving has stopped or is refused, then no session starts and
  an alert says "Your latest changes are not saved, so the session was not started."

### AC-3: Slides not ready

- Given `presentation_not_ready`, when I choose "Present", then a dialog "Some slides are not ready" lists one link per
  slide in order, "Slide {position + 1}", with a "Close" button. No session exists.
- Given I choose a link in the library, then I go to `/w/:workspaceId/p/:presentationId?slide=<slideId>` and the editor
  opens with that slide selected.
- Given I choose a link in the editor, then the dialog closes, that slide is selected and its entry in the slide list has
  focus.
- Given a screen narrower than 768 px, where the editor is read-only, then a link still selects its slide, and the existing
  notice "Editing needs a screen at least 768 pixels wide." shows.
- Negative: given `?slide=` names a slide that does not exist, when the editor opens, then the first slide is selected and
  no error shows.

### AC-4: Presentation already running

- Given `session_already_active`, then the page reads `GET /sessions?status=active` and finds `meta.sessionId` in it.
- Given I am its host, then a dialog "This presentation is already running" offers "Return to session" (goes to the
  presenter view) and "Cancel".
- Negative: given I am not its host, then the dialog says "{hostName} is running this presentation. You can start it when
  that session has ended." with only "Close". When `hostName` is `null` it starts with "Someone else".
- Negative: given the session is no longer in the list, then an alert says "The earlier session has just ended. Choose
  Present again." Given the list cannot be read, then AC-1's last two error rows apply.

### AC-5: "Active sessions" strip

- Given one or more active sessions, when any member opens the library, then a section "Active sessions" above the list
  shows, for each in the order received, the title, "Hosted by {hostName}" ("Hosted by a former member" when `null`)
  and "{n} participants" ("1 participant").
- Given I am the host and hold `session.run`, then my session has a link "Return to session" (accessible name "Return to
  session {title}") to the presenter view.
- Given the library stays open, then the strip refreshes when the window gets focus and every 30 seconds while visible.
- Given a library 320 CSS px wide, then the strip causes no horizontal scrolling, also with a 120-character title and a
  50-character host name, both without spaces.
- Negative: given I am not the host, or I am a host who is now a viewer, then the session has no link.
- Negative: given no active session, or the first load is still running, then there is no strip.
- Negative: given the first load fails, then the strip shows "We could not load the active sessions." and "Try again"; the
  presentation list works as before. A failed refresh keeps the last list. `401`, `403 forbidden` and `workspace_not_found`
  give the existing sign-in redirect or access notice instead.

### AC-6: Opening the presenter view or the remote

- Given I am the host, when either page loads, then it reads `GET /sessions/:sessionId`, shows "Connecting to the
  session..." and connects with `useLiveSession('host', sessionId)`. The document title is "Presenter view: {title} -
  Synapse" or "Remote: {title} - Synapse".
- Given a reload or a dropped connection, when the connection returns, then I see the current slide and phase, with the
  "Reconnecting..." banner of #39 in between.
- Given both pages are open on two devices, when one changes the session, then both show the new `state`.
- Negative: each screen below replaces the page and any open dialog, has a link "Back to library", and closes the socket or
  opens none:

| Case | Heading | Text |
| --- | --- | --- |
| `404 session_not_found` | "Session not found" | None |
| `403 forbidden` (not-host screen): not the host, or a host who is now a viewer | "You cannot control this session" | "Only the host who started it can control it, and only while their role in this workspace allows running sessions." The access notice does not show |
| `status: 'ended'`, or `connect_error` `session_ended` (ended screen) | "This session has ended" | None |
| `ended` event | "This session has ended" | `host_absent`: "No host was connected for 30 minutes."; `max_duration`: "Sessions end 8 hours after they start."; `host`: none |

- Given the not-host screen, then the page also reads the workspace again, without the access notice, so a demoted host who
  goes back to the library sees no "Present" button from an old role.
- Negative: given `401`, then the existing sign-in redirect follows.
- Negative: given `404 workspace_not_found` (a host who was removed from the workspace), then the page reports it as an
  access change, like the library does. The workspace is read again, and its "Workspace not found" page replaces this one.
- Negative: given the read fails for another reason, then "We could not load this session." and "Try again" show.
- Negative: given `connect_error` `unauthorized`, then the page reads the session again, and the rules above decide what
  shows. When the read still succeeds and the session is active, it shows "We could not connect to this session." and
  "Try again", and does not loop.
- Given a request of AC-12 or AC-13 fails with `401`, `403 forbidden`, `session_not_found` or `workspace_not_found`, then the
  same rules apply ("access failure").

### AC-7: Presenter view contents

- Given the lobby, then I see the title as `h1`, "Join code" with the grouped code ("482 913"), "Waiting to start", the
  first slide's title under "Next", the participant list and a "Start" button.
- Given a slide, then I see:
  - "Slide 2 of 8", the slide type's `Presenter` view and the slide's image with its `alt`. The view receives `config`,
    `phase` and the current slide's `results` (`null` when there are none);
  - "Next" with the next slide's title;
  - "Notes" with the notes as plain text, line breaks kept;
  - the countdown of #39 when it runs, and the phase: "Answers are open", "Answers are closed", "Results are in" or, for
    `idle`, "This slide takes no answers";
  - "Participants: {participants.count}" and, unless the phase is `idle`, "Answers: {counts.responses}".
- Negative: given results of another slide arrive, then they are not shown.
- Negative: given a nickname, title or note containing markup, then it shows as plain text.

### AC-8: Participant list

- Given `participants` arrives, then active people are listed in the order received with a "Remove" button (accessible name
  "Remove {nickname}"), and removed people under "Removed ({n})" with "Restore" ("Restore {nickname}").
- Given I choose "Remove", then `removeParticipant` is sent without a confirmation, because it can be undone. When the new
  list arrives, the person is under "Removed", a status says "{nickname} was removed.", and focus is on the next person's
  "Remove" button, or on the list heading when there is none.
- Given I choose "Restore", then `restoreParticipant` is sent, the person returns to the active list, and a status says
  "{nickname} was restored."
- Negative: given nobody is active, then "Nobody has joined yet." shows, or "No active participants." when someone was
  removed. "Removed" is left out when empty.
- Negative: given the command is refused, then the list does not change and the AC-14 message shows.

### AC-9: Moving through slides

- Given the lobby, when I choose "Start", then `start` is sent. After that the buttons are "Previous" and "Next".
- Given a slide, when I choose "Next" or "Previous", then `next` or `prev` is sent, and the view changes when the new
  `state` arrives, not before.
- Given a slide (not the lobby), the slide choice "Go to slide" (options 1 to `slideCount`) and its button "Go", when I
  choose 5 and "Go", then `{ cmd: 'goTo', index: 4 }` is sent.
- Given a moving command (`start`, `next`, `prev`, `goTo`) waits for its ack, then another one is not sent, so a double
  press cannot skip a slide.
- Negative: given the first slide, then "Previous" is `aria-disabled` and sends nothing; on the last slide the same holds
  for "Next", and "Next" (AC-7) shows "This is the last slide."

### AC-10: Answers and big-screen controls

- Given `phase: 'open'`, when I choose "Close answers", then `closeAnswers` is sent. Given `open` or `closed`, when I choose
  "Reveal results", then `revealResults` is sent.
- Given these toggles, then the label follows `state`:

| Field | `false` | `true` | Command |
| --- | --- | --- | --- |
| `joinLocked` | "Lock joining" | "Unlock joining", and the text "Joining is locked" | `setJoinLocked` |
| `bannerVisible` | "Show join banner" | "Hide join banner" | `setBanner` |
| `blank` | "Blank big screen" | "Show big screen", and the text "The big screen is blank" | `setBlank` |

- Given "Open big screen (new window)", when I choose it, then `/w/:workspaceId/s/:sessionId/screen` opens in a second
  window; choosing it again reuses that window.
- Negative: given another phase, then "Close answers" and "Reveal results" are `aria-disabled` and send nothing.

### AC-11: Keyboard and clicker

- Given the presenter view has keyboard focus, when I press Right Arrow or Page Down, then it does what "Next" does
  ("Start" in the lobby); Left Arrow or Page Up does what "Previous" does; B, in either case, toggles blank. The page does
  not scroll on these keys.
- Given the page, then a "Keyboard shortcuts" section lists these keys, says "Keys work only while this window is active.
  After using the big screen window, click here again.", and has a checkbox "Use keyboard shortcuts", on by
  default. The choice is remembered in this browser (WCAG 2.1.4 requires a way to turn off a letter key).
- Negative: given the checkbox is off, a dialog is open, focus is in a field or the slide choice, Ctrl, Alt or Meta is held,
  or the key repeats because it is held down, then no command is sent. "Field" means a text field: with focus on a button,
  a link or the "Use keyboard shortcuts" checkbox, the shortcuts work.
- Negative: given the first or last slide, then the key that has no slide to go to sends nothing.

### AC-12: Copy the display link

- Given "Copy display link", when I choose it, then a dialog "Create a new display link?" says "Anyone with the link can see
  the big screen without signing in. An earlier link stops working and its screen disconnects." with "Create and copy" and
  "Cancel".
- Given I confirm, then `POST /sessions/:sessionId/display-link` is sent once with `{}`, the page origin plus the returned
  `url` is copied, the dialog closes and a status says "Display link copied."
- Negative: given the browser refuses the clipboard, then the dialog stays open with the link in a read-only field, the text
  "Copy this link." and the buttons "Copy" and "Close". "Copy" makes no new link.
- Negative: given `409 session_ended`, then the ended screen shows. Given an access failure, then AC-6 applies. Given
  another failure (network, `5xx` or any other code), then the dialog says "The link could not be created. Try again."
- Negative: given I cancel, then no request is sent and the earlier link keeps working.

### AC-13: End the session

- Given "End session", when I choose it, then a dialog "End this session?" says "Everyone is disconnected and the join code
  stops working. This cannot be undone." with "End session" and "Cancel".
- Given I confirm, then `POST /sessions/:sessionId/end` is sent with `{}`, also while the socket is reconnecting. On `200`
  the ended screen shows and the page does not reconnect.
- Negative: given I cancel, then nothing is sent.
- Negative: given an access failure, then AC-6 applies. Given another failure (network, `5xx` or any other code), then the
  dialog stays open with "The session could not be ended. Try again."

### AC-14: Refused or lost commands

- Given a command does not succeed, then the view keeps showing the last `state`, nothing is sent again, and an alert shows
  until the next command:

| Outcome | Message |
| --- | --- |
| `not_connected` | "Not connected, so nothing was sent." |
| Timeout (5 seconds) | "No confirmation received. Check the current slide before you try again." |
| `invalid_command` | "That is not possible now. The session may have changed on another device." |
| `rate_limited` | "Too many commands. Wait a moment and try again." |
| `forbidden` | "You can no longer control this session." #36 then disconnects the socket, the reconnect gets `unauthorized`, and AC-6 decides: not-host screen, "Workspace not found" or sign-in |
| `session_ended` | The ended screen instead of an alert |
| Any other code | "Something went wrong. Try again." |

### AC-15: Phone remote

- Given the remote on a slide, then I see "Slide 2 of 8", the slide's title (from the view module's `title()`),
  "Participants: {n}", "Answers: {n}" as in AC-7, and the buttons "Next", "Previous", "Close answers" and "Reveal results".
  They follow AC-9, AC-10 and AC-14.
- Given the lobby, then I see "Waiting to start", the participant count and "Start" instead of the four buttons.
- Given a screen 320 by 568 CSS px, then nothing scrolls horizontally, each button is at least 64 px high, and "Next" and
  "Previous" are visible without scrolling, also with a 150-character title without spaces.
- Negative: given a slide without a title, then "Untitled slide" shows.
- Negative: the remote has no notes, participant list, display link or "End session".

### AC-16: Presenter view on a narrow screen

- Given any width, when I open the presenter view, then the session read of AC-6 comes first. A member who is not the host,
  or an ended or unknown session, gets the AC-6 screen and never "Open remote".
- Given that read succeeds for an active session on a screen narrower than 1024 px, then I see "The presenter view works best on a screen
  at least 1024 pixels wide.", a link "Open remote" and a button "Show presenter view anyway". No socket opens
  yet.
- Given I choose "Show presenter view anyway", then the full view shows in one column without horizontal scrolling from
  320 px, until I leave the page.
- Given exactly 1024 px or more, then the presenter view shows without this notice.
- Negative: given the presenter view is open, when the window becomes narrower, then the view stays and the connection is
  kept.

### AC-17: Accessibility, frame and texts

- Given a screen reader on either page, when the slide or phase changes, then one polite live region announces it with the
  texts of #39 AC-13. People joining and changing counts are not announced.
- Given the ended or another replacing screen, then focus moves to its heading.
- Given the keyboard only, then every action is reachable, focus is visible, dialogs keep focus inside and return it.
- Given each page state, when axe-core runs, then it reports no violations, also for contrast in both themes, and there
  is exactly one `h1`.
- Given either page, then the app header shows and the workspace name and navigation do not; "Back to library" is on the
  page. Leaving does not end the session.
- Given either page or a dialog of this story on a screen 320 CSS px wide, then nothing scrolls horizontally.
- Negative: given the pseudo-language test, when it renders these pages and dialogs, then no untranslated text appears.

## Check Against the Current Code

Every name in the AC was checked in `packages/shared/src/live`, `apps/server/src/live` and `apps/web/src` on this branch.
No criterion contradicts the code.

| Named in the AC | Current code | Result |
| --- | --- | --- |
| `POST .../presentations/:presentationId/sessions` | `session-routes.ts`; body is the strict `emptyRequest`; `201 { session }` | Matches |
| `GET /sessions?status=active` | Needs `workspace.view`, so viewers get it; newest first; `sessionListResponse` | Matches |
| `GET /sessions/:sessionId`, `POST .../end`, `POST .../display-link` | Need `session.run`; `404 session_not_found`, then `403 forbidden` for a member who is not the host. A demoted host gets `403` from the guard, a removed one `404 workspace_not_found` | Matches |
| End a session that has already ended | `200` with `status: 'ended'`, not an error | Matches AC-13 |
| `presentation_empty`, `presentation_not_ready`, `session_already_active`, `session_ended` | All `409`. Meta schemas: `presentationNotReadyMeta` (one detail per slide), `sessionAlreadyActiveMeta` (first detail) | Matches |
| Order of the start checks | Already active, then empty, then not ready | Matches |
| `start`, `next`, `prev`, `goTo`, `closeAnswers`, `revealResults`, `setJoinLocked`, `setBanner`, `setBlank`, `removeParticipant`, `restoreParticipant` | `controlCommand` in `socket.ts`. Arguments: `index`, `locked`, `visible`, `blank`, `participantId` | Matches |
| `invalid_command`, `rate_limited`, `forbidden`, `session_ended` | `LiveErrorCode`; after `forbidden` the server disconnects the socket | Matches |
| `not_connected`, timeout of 5 seconds | `LiveFailure` of `useLiveSession`: `not_connected`, `timeout` and also `invalid_ack` ("any other code") | Matches |
| `connect_error` `unauthorized`, `session_ended` | `ending` is `'unauthorized'` or `'ended'` | Matches |
| `ended` with a reason | `endedReason`: `host`, `host_absent`, `max_duration`. **The hook drops the reason** | Extend the hook (N-1) |
| `state`, `participants`, `counts`, `results` | `hostStateView`, `hostParticipantsEvent`, `countsEvent`, `resultsEvent`. `counts` is sent on connect and after each slide change, also when the numbers are equal | Matches |
| "Texts of #39 AC-13" | `useSessionAnnouncement`; typed for the participant view only | Widen the type (N-3) |
| Live image for a host | `viewerWorkspace` accepts the host's sign-in | Matches |

## Notes for the Implementer

- **N-1, end reason**: `useLiveSession` calls `finish('ended')` and discards `endedEvent.reason`. Expose the reason (`null` for
  `connect_error` `session_ended`) without changing what `LivePage` sees.
- **N-2, "Try again" after `unauthorized`**: the hook never reconnects once `ending` is set. Mount it again (new `key`).
  Unmount it when the end request answers `200` (AC-13) and when a command answers `session_ended` (AC-14).
- **N-3, announcements**: `useSessionAnnouncement` uses only `status`, `phase`, `slide`, `slideIndex` and `slideCount`, which
  the host view also has.
- **N-4, stale counts**: the hook keeps `counts` across a slide change. The server sends the new `counts` after the new
  `state`, so any `counts` that arrived before the current slide belongs to the earlier one: show "Answers: -" until then.
- **N-5, order of events**: a `state` arrives before the ack of its command. The `participants` list is throttled (250 ms) and
  can arrive before or after the ack. Status text and focus (AC-8) wait for the list, not the ack.
- **N-6, access notice**: `useWorkspaceAccess().report` shows the notice for every `403 forbidden`. AC-6 needs a second way to
  read the workspace again without it. For `workspace_not_found`, use `report`.
- **N-7, page frame**: `WorkspaceLayout` renders the workspace name and navigation above every child route. Both pages need its
  contexts but not those two elements.
- **N-8, session read**: use `retry: false` (the default retries delay each error screen by several seconds), no reuse of
  cached data, and no refetch on focus. Set `retry: false` on the strip too, or its error shows late.
- **N-9, access errors of the strip**: use `reportAccessChangeOnce`, as `usePresentationList` does, or a cached `403` loops.
- **N-10, saving first**: `EditorStore` has `flush()`, `pending`, `stop` and `status`. `pending` is `false` during an upload, so
  wait for `uploading` as well. `status: 'held'` (text over its limit) never saves by itself.
- **N-11, dialogs**: `ConfirmDialog` always has a submit and a cancel button and returns focus to the opener. The "Close"-only
  dialogs need a variant, and the editor link of AC-3 must set its focus after the dialog has returned its own. The list of
  AC-3 can hold 100 links and must scroll inside the dialog.
- **N-12, big-screen window**: reuse needs a window name per session and no `noopener`. Until #41 the page shows "Page not
  found".
- **N-13, clipboard**: `navigator.clipboard` is missing on an insecure origin, and Safari can refuse a copy after a request.
  Both count as "the browser refuses the clipboard".
- **N-14, width**: `.content` is 40 rem wide. The presenter view needs a wider rule, as `editor.css` has.
- **N-15, remote at 320 by 568 px**: a 150-character title takes many lines. Put "Next" and "Previous" above it or limit its
  lines visually.
- **N-16, existing tests that this story affects**: `installWorld` (`e2e/support/workspace-mocks.ts`) answers unknown requests
  with `501` and `workspace-states.spec.ts` expects none, so add the active sessions request there. Unit tests that render the
  library need the same request mocked. `library-accessibility.spec.ts` asserts the Tab order: toolbar, card title, Actions,
  panel buttons.
- **N-17, reuse**: `live.phase.*`, `live.slide`, `live.connecting`, `live.reconnecting`, `live.ended`,
  `presentationErrors.notFound`, `presentationErrors.generic` and `editor.back` already hold the exact texts.
  `HeadingScreen` has no body text yet.

## UI Decision Matrix

| Value | Empty or `null` | Shown as |
| --- | --- | --- |
| `slide` | `null` (lobby) | "Waiting to start" |
| `nextSlide` | `null` | "This is the last slide." |
| `nextSlide.title`, current slide title on the remote | `null` or `''` | "Untitled slide" |
| `slide.notes` | `''` | "No notes for this slide." |
| `slide.image` | `null` | Nothing |
| `slide.image.decorative` | `true` | The image with an empty `alt` |
| `participants` | Not received yet | "Participants: -" |
| `counts` | Not received for this slide yet | "Answers: -" |
| `counts.responses`, `participants.count` | `0` | "Answers: 0", "Participants: 0" |
| Participant list | Nobody active | "Nobody has joined yet." or "No active participants." |
| `hostName` | `null` | "Hosted by a former member" (strip), "Someone else" (dialog) |
| Active sessions | `[]` or first load running | No strip |

## BDD Scenarios

```gherkin
Feature: Start or return to a session

  Scenario: Present a ready presentation
    Given an editor in the library with a ready presentation
    When they choose "Present"
    Then one start request is sent with an empty object
    And they are on the presenter view of the new session

  Scenario: Second choice while starting
    Given the start request is running
    When the host chooses "Starting..."
    Then no second request is sent

  Scenario: Viewer cannot present
    Given a viewer in the library
    Then no card has a "Present" button

  Scenario Outline: Start refused
    Given the start answers <answer>
    When the host chooses "Present"
    Then they stay on the page and see <message>

    Examples:
      | answer                 | message                                               |
      | presentation_empty     | "This presentation has no slides. Add a slide first." |
      | presentation_not_found | "This presentation no longer exists."                 |
      | internal_error         | "Something went wrong. Try again."                    |

  Scenario: Unsaved edit is saved first
    Given an unsaved slide title in the editor
    When the host chooses "Present"
    Then the title is saved before the start request is sent

  Scenario: Running upload is saved first
    Given an image upload is running in the editor
    When the host chooses "Present"
    Then the button reads "Saving..."
    And the start request is sent after the image is saved on the slide

  Scenario: Changes that cannot be saved
    Given an unsaved change and a server that does not answer
    When the host chooses "Present" and 5 seconds pass
    Then no start request is sent
    And they see "Your latest changes are not saved, so the session was not started."

  Scenario: Slides not ready in the library
    Given the start answers "presentation_not_ready" for positions 2 and 4
    When the host chooses "Present" in the library
    Then the dialog lists the links "Slide 3" and "Slide 5"
    When they choose "Slide 3"
    Then the editor opens with slide 3 selected

  Scenario: Slides not ready in the editor
    Given the dialog "Some slides are not ready" in the editor
    When the host chooses "Slide 3"
    Then the dialog closes
    And the entry of slide 3 in the slide list is selected and has focus

  Scenario: Not-ready link on a phone
    Given a screen 767 px wide
    When the editor opens from the link "Slide 3"
    Then slide 3 is selected
    And the host sees "Editing needs a screen at least 768 pixels wide."

  Scenario: Link to a deleted slide
    When the editor opens with an unknown slide in the URL
    Then the first slide is selected
    And no error shows

  Scenario: Host is offered to return
    Given the start answers "session_already_active" for a session I host
    When I choose "Present" and then "Return to session"
    Then I am on the presenter view of that session

  Scenario Outline: Another member hosts the running session
    Given the start answers "session_already_active" for a session with host name <host>
    When I choose "Present"
    Then the dialog starts with <start>
    And there is no "Return to session"

    Examples:
      | host  | start                                          |
      | "Ada" | "Ada is running this presentation."            |
      | null  | "Someone else is running this presentation."   |

  Scenario: Running session ended meanwhile
    Given the start answers "session_already_active" for a session missing from the active list
    When I choose "Present"
    Then I see "The earlier session has just ended. Choose Present again."

  Scenario: Active sessions strip
    Given one active session I host and one hosted by "Ada"
    When I open the library
    Then only my session has "Return to session"
    And the other shows "Hosted by Ada"

  Scenario: Host who is now a viewer
    Given an active session I host and my role is now viewer
    When I open the library
    Then my session is listed without "Return to session"

  Scenario: No active sessions
    Given no active session
    When I open the library
    Then there is no "Active sessions" section

  Scenario: Active sessions cannot be loaded
    Given the active sessions request fails
    When I open the library
    Then I see "We could not load the active sessions." and the presentation list

  Scenario: Failed refresh
    Given the strip shows one session
    When a refresh fails after 30 seconds
    Then the strip still shows that session
```

```gherkin
Feature: Run a session as host

  Scenario: Presenter view of the lobby
    Given a session in the lobby with code "482913"
    When the host opens the presenter view
    Then they see "482 913", "Waiting to start" and "Start"

  Scenario: Presenter view of a slide
    When a host state arrives for slide 2 of 8 with notes and a next slide "Agenda"
    Then the host sees "Slide 2 of 8", the notes and "Agenda" under "Next"

  Scenario: Results of another slide
    Given slide 2 is current
    When results for slide 1 arrive
    Then they are not shown

  Scenario: Markup in a nickname
    Given a participant named "<b>x</b>"
    When the participant list shows
    Then the nickname reads "<b>x</b>" as text

  Scenario: Change on another device
    Given the presenter view and the remote of the same session are open
    When the host chooses "Next" on the remote
    Then both show the next slide

  Scenario: Connection drops and returns
    Given the presenter view on slide 1
    When the connection drops
    Then the host sees "Reconnecting..." and slide 1
    When the session moves to slide 2 and the connection returns
    Then the host sees slide 2 and no banner

  Scenario Outline: Session cannot be opened
    Given the session read answers <answer>
    When I open the presenter view
    Then I see <result>
    And no socket is opened

    Examples:
      | answer                  | result                             |
      | 404 session_not_found   | "Session not found"                |
      | 403 forbidden           | "You cannot control this session"  |
      | 404 workspace_not_found | "Workspace not found"              |
      | 401 unauthenticated     | the sign-in page                   |
      | status ended            | "This session has ended"           |
      | 500 internal_error      | "We could not load this session."  |

  Scenario: Demoted host goes back to the library
    Given I started the session and my role is now viewer
    When I open the presenter view
    Then the notice about changed workspace access is not shown
    When I choose "Back to library"
    Then no card has a "Present" button

  Scenario Outline: Host loses access while presenting
    Given the presenter view is open
    When a command answers "forbidden" and the reconnect answers "unauthorized"
    And the session read answers <answer>
    Then I see <result>

    Examples:
      | answer                  | result                            |
      | 403 forbidden           | "You cannot control this session" |
      | 404 workspace_not_found | "Workspace not found"             |
      | 401 unauthenticated     | the sign-in page                  |

  Scenario Outline: Access failure in a dialog
    Given the <request> request answers <answer>
    When I confirm the dialog
    Then the dialog is gone and I see <result>

    Examples:
      | request      | answer                  | result                            |
      | end          | 403 forbidden           | "You cannot control this session" |
      | end          | 404 session_not_found   | "Session not found"               |
      | end          | 404 workspace_not_found | "Workspace not found"             |
      | display-link | 403 forbidden           | "You cannot control this session" |
      | display-link | 401 unauthenticated     | the sign-in page                  |
      | display-link | 409 session_ended       | "This session has ended"          |

  Scenario Outline: Session ended by itself
    When the ended event arrives with reason "<reason>"
    Then I see "This session has ended" and "<text>"
    And its heading has focus

    Examples:
      | reason       | text                                   |
      | host_absent  | No host was connected for 30 minutes.  |
      | max_duration | Sessions end 8 hours after they start. |

  Scenario: Handshake refused although the session can be read
    Given the handshake answers "unauthorized" and the session read succeeds
    When I open the presenter view
    Then I see "We could not connect to this session."
    And no further attempt is made until I choose "Try again"

  Scenario: Remove and restore a participant
    Given the active participants "Ada" and "Grace"
    When I remove "Ada" and the new list arrives
    Then "Ada" is under "Removed (1)"
    And focus is on "Remove Grace"
    When I restore "Ada" and the new list arrives
    Then "Ada" is in the active list

  Scenario: Removal refused
    Given removeParticipant answers "invalid_command"
    When I remove "Ada"
    Then "Ada" stays in the active list
    And I see "That is not possible now. The session may have changed on another device."

  Scenario: Double press does not skip a slide
    Given "next" is waiting for its ack
    When I press "Next" again
    Then "next" was sent once

  Scenario: Last slide
    Given slide 8 of 8
    When I choose "Next"
    Then no command is sent
    And "Next" shows "This is the last slide."

  Scenario: Go to a slide
    Given slide 2 of 8
    When I choose slide 5 and "Go"
    Then goTo is sent with index 4

  Scenario Outline: Toggles
    Given <field> is false
    When I choose "<label>"
    Then <command> is sent with true

    Examples:
      | field         | label            | command       |
      | joinLocked    | Lock joining     | setJoinLocked |
      | bannerVisible | Show join banner | setBanner     |
      | blank         | Blank big screen | setBlank      |

  Scenario: Answer controls follow the phase
    Given a slide in phase "idle"
    When I choose "Close answers"
    Then no command is sent

  Scenario Outline: Shortcuts
    Given slide 2 of 8 and blank false
    When I press "<key>"
    Then the command is <command>

    Examples:
      | key        | command         |
      | ArrowRight | next            |
      | PageDown   | next            |
      | ArrowLeft  | prev            |
      | PageUp     | prev            |
      | b          | setBlank (true) |
      | B          | setBlank (true) |

  Scenario Outline: Shortcuts that do nothing
    Given <situation>
    When I press "b"
    Then no command is sent

    Examples:
      | situation                              |
      | "Use keyboard shortcuts" is off        |
      | the "End this session?" dialog is open |
      | focus is in "Go to slide"              |
      | Ctrl is held                           |
      | the key repeats because it is held     |

  Scenario: Shortcuts work while their checkbox has focus
    Given slide 2 of 8, and focus on the checked "Use keyboard shortcuts" checkbox
    When I press "PageDown"
    Then "next" is sent

  Scenario: Copy the display link
    When I choose "Copy display link" and "Create and copy"
    Then one link is created
    And the clipboard holds the page origin followed by "/display/<token>"

  Scenario: Clipboard refused
    Given the browser refuses the clipboard
    When I create a display link
    Then the dialog shows the link in a read-only field
    And "Copy" sends no request

  Scenario: Cancel the display link
    When I choose "Copy display link" and "Cancel"
    Then no request is sent

  Scenario: End while reconnecting
    Given the socket is reconnecting
    When I confirm "End session"
    Then the end request is sent
    And I see "This session has ended"

  Scenario: End fails
    Given the end request fails with a network error
    When I confirm "End session"
    Then I see "The session could not be ended. Try again."

  Scenario Outline: Refused or lost command
    When "next" ends with <outcome>
    Then "next" was sent at most once
    And the current slide still shows
    And I see <message>

    Examples:
      | outcome          | message                                                                     |
      | no connection    | "Not connected, so nothing was sent."                                       |
      | no ack in 5 s    | "No confirmation received. Check the current slide before you try again."   |
      | invalid_command  | "That is not possible now. The session may have changed on another device." |
      | rate_limited     | "Too many commands. Wait a moment and try again."                           |
      | an unknown reply | "Something went wrong. Try again."                                          |

  Scenario: Remote controls
    Given the remote on a slide in phase "open"
    When I tap "Close answers"
    Then closeAnswers is sent

  Scenario: Remote with an untitled slide
    When a state arrives for a slide without a title
    Then the remote shows "Untitled slide"

  Scenario: Remote on a small phone
    Given a screen of 320 by 568 px and a slide title of 150 characters without spaces
    When I open the remote
    Then "Next" and "Previous" are visible without scrolling
    And nothing scrolls horizontally

  Scenario Outline: Screen width
    Given a screen <width> px wide
    When I open the presenter view
    Then I see <result>

    Examples:
      | width | result             |
      | 1023  | "Open remote"      |
      | 1024  | the presenter view |

  Scenario: Window becomes narrower
    Given the presenter view on a screen 1280 px wide
    When the window becomes 800 px wide
    Then the presenter view stays and the connection is kept

  Scenario: Ended session on a narrow screen
    Given a screen 390 px wide and a session that has ended
    When I open the presenter view
    Then I see "This session has ended"
    And there is no "Open remote"

  Scenario: Slide change is announced
    Given a screen reader on the presenter view
    When slide 2 of 8 with the title "Agenda" arrives
    Then "Slide 2 of 8: Agenda" is announced once

  Scenario: People joining are not announced
    Given a screen reader on the presenter view
    When a new participant list arrives
    Then nothing is announced

  Scenario: No untranslated text
    Given the pseudo-language is active
    When each state of the presenter view and the remote is shown
    Then no untranslated text appears
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | No server or shared code changes |
| **Unit Tests (Frontend)** | Required | All AC with mocked `fetch`, socket (`test/fakeSocket.ts`) and clipboard |
| **API Integration Tests** | Not Applicable | The routes and the socket are tested in #35 to #38 |
| **E2E / Playwright Tests** | Required | E2E: entry points, both pages with a real session, widths 320, 767, 1023 and 1024 px, keyboard only |
| **Accessibility (WCAG 2.2 AA)** | Required | Unit: live region, focus. E2E: axe-core in both themes for the states below, visible focus |
| **Translations / i18n** | Required | Unit: both pages, dialogs, strip and alerts in `pseudo.test.tsx` |
| **Role-Based / Authorization** | Required | Unit: viewer, non-host member, demoted, removed and signed-out host. E2E: viewer and non-host member |
| **Security (OWASP)** | Required | Unit: nicknames, titles and notes as text; the display token never in storage, logs or the page URL |

### Frontend unit tests

- **What**: every row of the error tables, every command with its payload, every shortcut and exclusion, each page state,
  and the hook's end reason (N-1).
- **Why**: AC-1 to AC-17.
- **Watch out for**: fake timers for the 5 and 30 seconds; a mocked `fetch` accepts a wrong URL, so assert full paths; React
  StrictMode mounts twice, so one socket must remain; test both orders of ack and `participants` (N-5).

### E2E

- **What**: "Present" from a card and from the editor with an unsaved edit; the not-ready link into the editor; return to a
  running session; the strip; the page states below; next and previous from the presenter view and the remote; keyboard-only
  use of the entry points, controls and dialogs.
- **Why**: AC-1 to AC-6, AC-9, AC-12, AC-13, AC-15 to AC-17.
- **Watch out for**: the earlier refinement left the live pages to #42 because no socket helper existed. #39 added
  `hostSession`, `joinThroughUi` and `tapLiveSocket` (`e2e/support/live.ts`), so their layout and contrast can be checked here.
  Journeys with several devices stay in #42.

#### Helpers

- `hostSession({ context: page.context(), ... })` signs the host in for the page under test too. It must also return
  `workspaceId`, and accept notes, an image and a workspace.
- `tapLiveSocket` can repeat the latest `state` with changes. It needs one addition: sending another event, such as `ended`.
- `expectPhoneReady` checks one `h1`, axe-core in both themes, overflow and 44 px targets. The remote needs 64 px buttons.
- Mocks of HTTP answers use `page.route` and the shared schemas.

#### Page states of the library and editor

"320" means: no horizontal scrolling at 320 px. All states get axe-core in both themes.

| State | AC | Widths | How it is produced |
| --- | --- | --- | --- |
| Library with "Present" on the cards | AC-1, AC-17 | 320, desktop | Real presentation with a 120-character title without spaces |
| Card button "Starting..." | AC-1 | Desktop | `page.route` holds the start request |
| Start failed alert | AC-1 | 320 | Real presentation whose only slide was deleted (`presentation_empty`) |
| Editor bar with "Present" | AC-1 | 320, 767, 768 | Real presentation |
| Editor "Saving...", then the unsaved alert | AC-2 | Desktop | `page.route` holds the slide `PATCH` for more than 5 seconds |
| Dialog "Some slides are not ready" | AC-3, AC-17 | 320, desktop | Real presentation with a slide without title and body |
| Editor opened with `?slide=` | AC-3 | 767, 768 | The link in that dialog |
| Dialog "This presentation is already running", own session | AC-4, AC-17 | 320, desktop | Real: the session is started through the API first |
| The same dialog for another host | AC-4, AC-17 | 320 | Start answer and active list mocked, with a 50-character host name without spaces |
| Strip with own and another session | AC-5, AC-17 | 320, desktop | Own: real session. Long names and another host: active list mocked |
| Strip that could not load | AC-5, AC-17 | 320 | Active list mocked with `500` |

#### Page states of the presenter view

Each is checked at 1280 px and, after "Show presenter view anyway", at 320 px, except where noted.

| State | AC | How it is produced |
| --- | --- | --- |
| "Connecting to the session..." | AC-6 | `page.route` leaves `/socket.io/` unanswered; the session read is real |
| Lobby, nobody joined | AC-7, AC-8 | Real session, before `start` |
| Slide in `idle`, with long title, notes and image | AC-7, AC-10 | Real session with a 150-character slide title and an uploaded image |
| Last slide | AC-9 | Real: `goTo` the last slide |
| Phases `open` with countdown, `closed` and `results` | AC-7, AC-10 | `tapLiveSocket.deliver`, because `content` slides take no answers |
| Joining locked, banner hidden, big screen blank | AC-10 | Real: the three toggles |
| Participants, active and removed | AC-8 | Real: `joinThroughUi` in new contexts with a 24-character nickname, then "Remove" |
| "Reconnecting..." with the `not_connected` alert | AC-6, AC-14 | `tapLiveSocket.drop()`, then "Next" |
| Page out of date | AC-17 | `deliver` with an unknown field |
| Dialog "Create a new display link?" | AC-12, AC-17 | Real |
| The same dialog with the link field | AC-12, AC-17 | Real link; an init script makes `clipboard.writeText` reject |
| Dialog "End this session?" | AC-13, AC-17 | Real |
| Ended by the host | AC-6, AC-13 | Real: confirm "End session" |
| Ended with a reason text | AC-6 | The `ended` event with `host_absent`, sent through the tap |
| "Session not found" | AC-6 | Real: a random session id |
| "You cannot control this session" | AC-6 | Real: another editor of the workspace (`addMember`) opens the URL |
| "We could not load this session." | AC-6 | Session read mocked with `500` |
| "We could not connect to this session." | AC-6 | Session read mocked as active for a random id; the real handshake answers `unauthorized` |
| Narrow notice with "Open remote" | AC-16 | Real session at 320 and 1023 px; at 1024 px it is absent |

#### Page states of the remote

Each is checked at 320 by 568 px: no horizontal scrolling and buttons at least 64 px high.

| State | AC | How it is produced |
| --- | --- | --- |
| Lobby with "Start" | AC-15 | Real session, before `start` |
| First slide, "Previous" disabled | AC-15 | Real, with a 150-character title without spaces; "Next" and "Previous" are inside the viewport |
| Slide without a title | AC-15 | Real slide with only a body |
| Phases `open`, `closed` and `results` | AC-15 | `tapLiveSocket.deliver` |
| "Reconnecting..." with the `not_connected` alert | AC-6, AC-14 | `tapLiveSocket.drop()`, then "Next" |
| Ended | AC-6 | Real: `end` from the host's other socket |

The error screens of AC-6 are one shared component; they are checked once, in the presenter view. "Workspace not found" and
the sign-in page are existing pages with their own tests.

### Accessibility, i18n, authorization and security

- **What**: focus after a removal and on replacing screens; live region texts; focus inside dialogs and back to the opener;
  no "Return to session" for a non-host; no access notice on the not-host `403`; markup in nicknames, titles and notes.
- **Why**: AC-4 to AC-8, AC-11 to AC-14, AC-17.
- **Watch out for**: wrap nicknames and titles in `<bdi>`, as #39 does; the participant list can hold 500 people and must be
  scrollable by keyboard; `aria-disabled` buttons keep focus; "Previous" becoming disabled must not move it.

## Assumptions

- **ASSUMPTION-1** (gap: end over HTTP or socket): "End session" uses the HTTP route, never the `end` command.
- **ASSUMPTION-2** (gap: archived presentations): the editor offers "Present" for one too; the server allows starting it.
- **ASSUMPTION-3** (gap: failed upload while saving first): an upload that fails counts as "saving is refused", so no session
  starts. The existing upload error shows as well.
- **ASSUMPTION-4** (gap: text over its limit while saving first): the alert of AC-2 may show at once, without the 5 seconds.
- **ASSUMPTION-5** (gap: `h1` on a slide): the presentation title stays the only `h1` on both pages. On a slide it may be
  visually hidden, as on the audience page.
- **ASSUMPTION-6** (gap: a `state` this version cannot read, or an unknown slide type): both pages show the "This page is out
  of date" banner of #39 with "Reload".
- **ASSUMPTION-7** (gap: "one polite live region"): it holds slide, phase and connection texts. The countdown keeps its own
  region from #39, and statuses such as "Ada was removed." use a separate one.
- **ASSUMPTION-8** (gap: `idle` in announcements): #39 AC-13 has no text for it, so nothing is added for `idle`.
- **ASSUMPTION-9** (gap: "Copy" after the clipboard was refused): when it works, the dialog closes and "Display link copied."
  shows. When it is refused again, the dialog stays and the link is selected for copying by hand.
- **ASSUMPTION-10** (gap: empty notes): "No notes for this slide." shows.
- **ASSUMPTION-11** (gap: 64 px buttons): this covers the remote's control buttons, not the app header or "Back to library".
- **ASSUMPTION-12** (gap: counts before they arrive): "Participants: -" and "Answers: -" show, never a number of another slide.
- **ASSUMPTION-13** (gap: frame of the narrow notice and error screens): they have the same frame as the page: app header, no
  workspace navigation, "Back to library".

## Open Questions

None.

## Cross-Story Notes

- **#41**: "Open big screen" leads to "Page not found", and a copied display link opens nothing, until #41 is merged.
- **#42**: its refinement plans the same layout and contrast checks for these pages. This story now covers the single-page
  states; #42 can keep the journeys with several devices.

## Discovered Requirements

- **Open the remote by QR code**: a QR code in the presenter view would save signing in and searching on the phone. Suggested
  after #41 adds a QR library.
- **Keep the phone awake** while the remote is open (Screen Wake Lock).
