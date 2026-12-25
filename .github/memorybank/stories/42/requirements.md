# Requirements: #42 End-to-end live journeys and docs

**Story**: [#42](https://github.com/sthirion/synapse/issues/42) | **Scope**: `[test]` and documentation | **Effort**: L
**Feature**: live-session-engine
**Mode**: approved AC. The criteria below are copied verbatim from `context.md`.
**Tracker verdict**: Not needed

## Summary

Adds Playwright journeys in which several browsers follow one session through the real server, layout and accessibility
checks of the live pages, a restart journey on its own server, and the documentation of the engine. It changes no product
behavior. A defect found here is fixed in the code that owns it.

## Codebase Check

Read against the merged code of #34 to #41. No approved criterion contradicts the code. This was a code reading, apart from the
offline measurement below; the journeys themselves have not been run.

| AC | Finding | Where |
| --- | --- | --- |
| All | Every quoted UI text exists with that exact wording | `apps/web/src/i18n/en.ts` (`join`, `live`, `bigScreen`, `sessions`) |
| AC-1 | The join area shows host and path as plain text (a `<p>`, not a link), without a scheme, as the AC says | `components/bigscreen/JoinArea.tsx` |
| AC-1 | Counts read "Participants: 3" (presenter view) and "3 participants" (big screens) | `PresenterPage.tsx`, `Lobby.tsx` |
| AC-1 | A member with `session.run` who is not the host gets `403`, shown as "You cannot control this session" | `session-service.ts`, `HostSession.tsx` |
| AC-2 | A blank big screen has only a visually hidden heading; the phones' view does not change | `BigScreenSession.tsx` |
| AC-2 | An ended session answers the handshake with `session_ended`, so a reloaded phone shows the ended screen | `live/access.ts` |
| AC-3 | The page reconnects by itself, at most 5 seconds between tries, and at once on the browser's `online` event | `hooks/useLiveSession.ts` |
| AC-3 | The count and list hold active seats, connected or not | `session-runtime.ts` |
| AC-4 | The marker is `synapse.join.<sessionId>` in `localStorage` and stays after a removal; the server refuses with `participant_removed` | `services/joinMarker.ts`, `join-service.ts` |
| AC-5 | A new link disconnects the displays; the old one is then refused and shows the broken-link screen | `session-runtime.ts`, `DisplayPage.tsx` |
| AC-6 | A stop sends no `ended`; active sessions are restored at start; the development `AUTH_SECRET` is fixed, so sign-ins stay valid | `socket-server.ts`, `restore-sessions.ts`, `config.ts` |
| AC-7 | The limits are 24, 120 and 150 characters | `packages/shared/src/limits.ts` |
| AC-8 | Remote buttons have `min-height: max(4rem, 64px)` and stand above the title; a disabled one uses `aria-disabled` | `styles/session.css`, `SlideControls.tsx` |
| AC-9 | Shortcuts do nothing while a `dialog[open]` exists | `hooks/usePresenterShortcuts.ts` |
| AC-10 | A failed start writes one `startup_failed` line with the error and sets exit code 1 | `apps/server/src/main.ts` |
| AC-10 | The CI `e2e` job runs `--scope all` with a 60-minute limit | `.github/workflows/ci.yml` |
| AC-11 | `/socket.io` is proxied; the live view registry throws for a type without views | `vite.config.ts`, `slides/liveRegistry.ts` |
| AC-12 | Cookie names, 30 minutes, 8 hours, 500 participants, 30 failed tries per IP per minute and the 10-second stop match | `live/cookies.ts`, `session-limits.ts`, `limits.ts`, `graceful-stop.ts` |
| AC-12 | The four tables are `sessions`, `participants`, `responses`, `session_images`; `decisions.md` still has "not built yet" and the older columns | `db/schema.ts`, `decisions.md` |

**Offline measurement (AC-3)**: a small Socket.IO page outside the repository, with the installed Playwright browsers.
`context.setOffline(true)` closed an open WebSocket within about 20 ms in Chromium and WebKit, and the server saw the close too.
The earlier draft's warning that the socket may stay alive for a while does not hold here.

## Requirements

All are priority Must, tracker story #42.

| ID | The system shall | Actor | Precondition | AC |
| --- | --- | --- | --- | --- |
| REQ-E2E-001 | prove that every client follows the host through the real server | Host, participants, display | Session started | AC-1, AC-2 |
| REQ-E2E-002 | prove that people return to their seat after a drop or restart | Participant, host, display | Session active | AC-3, AC-6 |
| REQ-E2E-003 | prove that removal and replaced links take effect | Host | Session active | AC-4, AC-5 |
| REQ-E2E-004 | prove that live pages fit small screens and are accessible | Participant, host | Session active | AC-7 to AC-9 |
| REQ-E2E-005 | give the same result on every run | Developer, CI | App built | AC-10 |
| REQ-DOC-001 | explain the engine to the author of the next slide type | Developer | None | AC-11, AC-12 |

## Acceptance Criteria

Each "client" is a browser context of its own, except the host's big-screen window, which shares the host's context.
"Host" is a signed-in host with a ready presentation made for that test. Quoted texts are those of #39 to #41.
Nothing of the server is mocked in these journeys.

### AC-1: Everyone follows the host

- Given a host who chose "Present" on a presentation of 3 `content` slides, when three participants join, then each sees
  "You're in" and their nickname, and the presenter view and big screens show 3 participants. They join by:
  - the code, typed with a space on `/join`;
  - the link `/j/<code>`;
  - the QR link: the link text of the big screen's join area. That text has no scheme, so the test puts the scheme of the
    test server's origin in front of it.
- Given the presenter view, the host's big-screen window, a display link in a context that is not signed in, and the three
  phones, when the host chooses "Start", then "Next" twice, then "Previous", then after each step, and before the next one:

| Client | Shows |
| --- | --- |
| Phones | "Look at the screen" and the slide's title; never its body text |
| Both big screens | The slide's title and body text |
| Presenter view | "Slide {n} of 3" |

- Given a slide with an uploaded image, when it is current, then the image is loaded and drawn (natural width above 0) on both
  kinds of big screen, through the real image route (#38).
- Given the remote, opened by the same host signed in on a second device, when they choose "Next" there, then the presenter
  view, phones and big screens follow too.
- Given a participant in WebKit, when they join by link, the host moves two slides and the participant reloads, then they see
  the current slide after each step.
- Negative: given a member of the workspace who is not the host, when they open the presenter view, then they see "You cannot
  control this session"; a person who is not signed in goes to the sign-in page.
- Negative: given a code that no session uses, when a person opens `/j/<code>`, then they see "No session with this code".

### AC-2: Host controls and end

- Given joined phones and both big screens, when the host uses a control, then:

| Control | Effect |
| --- | --- |
| "Lock joining" | A new person who opens `/j/<code>` sees "The host has locked joining. Ask the host to unlock it, then try again."; after "Unlock joining", "Try again" shows the form |
| "Hide join banner" | Code and link are gone from both big screens; the slide stays |
| "Blank big screen" | Both big screens show no slide; the phones do not change |

- Given the host confirms "End session", then phones, both big screens and the presenter view show "This session has ended".
- Negative: given the ended session, when a person opens `/j/<code>`, then they see "No session with this code"; when a phone
  reloads `/live/:sessionId`, then it shows "This session has ended".

### AC-3: Offline for 60 seconds

- Given a participant on slide 1, when their browser is offline for at least 60 seconds, counted from the moment
  "Reconnecting..." shows, and the host moves to slide 2 meanwhile, then after coming back online, without a reload, the
  phone shows slide 2 and no banner.
- Given they are back, when the host's list is read, then it holds the same nickname once and the same count as before. When
  the host removes that nickname, this phone shows "You were removed from this session", which proves it is the same seat.
- Negative: given the participant is offline, when another person joins with the same nickname, then they see "Someone in this
  session already uses this nickname. Choose another."

### AC-4: Remove and restore

- Given a participant, when the host chooses "Remove", then their phone shows "You were removed from this session", and their
  nickname leaves the lobby of both big screens.
- Negative: given that browser, when the person opens `/j/<code>` again, then they see "You were removed from this session".
  The same follows when the page's own marker (#39 AC-4) is deleted first and they submit a new nickname, which proves that
  the server refuses.
- Negative: given another browser, when a person joins with the removed nickname, then it is refused as taken.
- Given the host chooses "Restore", when the removed person opens the link again, then they are back with their first nickname
  and follow the host.

### AC-5: Display link replaced

- Given an open display link in a context that is not signed in, when the host makes a new link with "Copy display link" and
  "Create and copy", then the old display shows "This display link does not work" and no join code, without a reload.
- Given the new link, copied from the clipboard, when it is opened in another context, then it shows the current slide. Phones
  and the host's big-screen window stay connected.
- Negative: given the old link, when it is opened again, then it shows "This display link does not work".
- Negative: given the host chooses "Cancel" in the dialog, then the open display keeps following.

### AC-6: Server restart

- Given a session on slide 2 with a presenter view, a remote, two participants, the host's big-screen window and a display
  link, when the server process stops, then each client shows "Reconnecting...", keeps its last screen and never shows "This
  session has ended".
- Given the server starts again with the same port, database and data folder, when the clients reconnect, then without a reload
  or a new sign-in each shows slide 2 and no "Reconnecting..." banner. The join area of the host's big screen (join banner
  visible) shows the same join code, and the presenter view lists the same participants.
- Given the restart, when the host chooses "Next", then every client shows slide 3, and a new person can join with the same
  code.
- Negative: given a participant removed before the restart, when they open the link after it, then they see "You were removed
  from this session".
- Given this journey, when it runs, then it uses a server of its own, never the shared one (AC-10).

### AC-7: Phone layout of `/live/:sessionId`

- Given a viewport of 320 by 568 CSS px, a 24-character nickname, a 120-character presentation title and a 150-character slide
  title, all without spaces, when each state below shows, then the page does not scroll horizontally and every button and
  stand-alone link is at least 44 by 44 CSS px: lobby, slide, "Reconnecting...", removed, ended, and "You have not joined this
  session".
- Given the target check, then it covers the app header (home link, theme button, "Sign in") and the main area in every state.
- Negative: given the lobby, slide, "Reconnecting..." and removed states, then the main area has no button or link, and the test
  asserts that. The ended ("Join another session") and not-joined ("Enter a code") states have exactly one link there.

### AC-8: Layout of the presenter view, remote and dialogs

- Given the remote at 320 by 568 CSS px with a 150-character title without spaces, then it does not scroll horizontally, each
  control button is at least 64 px high, and "Next" and "Previous" are inside the viewport without scrolling.
- Given the presenter view with that title, notes, three active participants and a removed one, then it does not scroll
  horizontally at 1024 px, nor at 320 px after "Show presenter view anyway".
- Given 320 px, when the "Create a new display link?" dialog, the same dialog with the link field (clipboard refused) and the
  "End this session?" dialog are open, then nothing scrolls horizontally, and each of their buttons can be scrolled fully into
  the viewport and focused with Tab.
- Negative: given the remote on the first or last slide, then the disabled button keeps its size and place.

### AC-9: Accessibility and keyboard

- Given the light and the dark theme, when axe-core runs with the WCAG 2.2 AA tags including contrast, then it reports no
  serious or critical violation on:

| Page | States |
| --- | --- |
| `/join`, `/j/:code` | Empty form; nickname form of a real session |
| `/live/:sessionId` | The six states of AC-7 |
| Presenter view | Lobby; slide with notes and a removed participant; "Create a new display link?" dialog; the same dialog with the link field; "End this session?" dialog; ended |
| Remote | Lobby, slide |

- Given the keyboard only, when the host runs a session, then Right Arrow starts it, Page Down and Page Up move the phones, B
  blanks the big screen, and "End session" can be opened and confirmed. Focus is visible at each stop.
- Given the keyboard only, when a participant joins from `/join`, then they reach the lobby.
- Negative: given the "End this session?" dialog is open on slide 1, when the host presses Page Down, cancels the dialog and
  chooses "Next" once, then the phones show slide 2 and not slide 3. This proves that the key did nothing, without a fixed wait.
- Note: big-screen contrast and sizes are tested in #41 and not repeated.

### AC-10: Stable and independent tests

- Given the specs of this story, when they run with `--scope created --repeat 3`, then all pass without retries. Before the
  pull request, a human runs the whole suite with `--scope all --repeat 3`.
- Given any wait, then it waits for something visible or a response, never for a fixed time. The only exception is the 60
  seconds of AC-3.
- Given tests that run at the same time, then each uses its own host, presentation, session and nicknames, and each client its
  own client IP, so no test meets the limits of #35 AC-13 or the one-session-per-presentation rule.
- Given the restart journey, when it runs, then its server has its own free port, matching `PUBLIC_ORIGIN`, database, data
  folder and mail outbox. Afterwards, also after a failure, the process is stopped and the folder removed.
- Given CI, when the `e2e` job runs, then it includes these specs and stays within its 60-minute limit.
- Negative: given the restart server does not start or its port was taken meanwhile, then the test fails with a message that
  names the cause, and no process is left behind.

### AC-11: README

- Given a developer who adds live behavior to a slide type, when they read "Adding a slide type", then it explains:
  - the optional `live` member and each of its parts; without it a type takes no answers;
  - what `audienceConfig` and `displayConfig` may contain, and that results reach big screens while answers are still open, so
    neither may reveal a correct answer;
  - that results must not depend on the order of answers;
  - `defineSlideLiveViews` with `BigScreen`, `Audience`, `Presenter` and the optional `title`, the props of each, where to
    register it, and that the app fails at start when a type has none;
  - which tests to add, including E2E of the answer states and countdown.
- Given a developer who runs the app, when they read the README, then the introduction describes live sessions as built, and
  the `npm run dev` section says that `/socket.io` is proxied too.
- Negative: given each name, path and signature in the new text, when it is compared with the merged code, then it matches; code
  wins over design.md.

### AC-12: Decisions and deployment

- Given `decisions.md`, when it is read, then a new entry "Live session engine" explains:
  - **Session model**: a copy of the slides at the start, one active session per presentation, only its host controls it;
  - **Full-state sync**: every client gets the whole view for its role on connect and on each change; `seq`, where only lower
    numbers are ignored; state is stored before it is sent; no replay of missed events;
  - **Cookies per role**: sign-in for the host, `synapse_p_<sessionId>` and `synapse_d_<sessionId>` for participants and
    displays, HttpOnly, stored as hashes;
  - **Removal rule**: what is refused, what stays reserved, how to undo it, and its known limit (another device with another
    nickname, answered by locking);
  - **Limits**: 30 minutes without a host, 8 hours, 500 participants, failed joins per IP, and no limit on connections per IP
    with the reason;
  - **Deployment**: nginx must pass WebSocket upgrades (`Upgrade` and `Connection` headers) for `/socket.io/` and overwrite
    `X-Forwarded-For`; the service must send `SIGTERM` and wait more than 10 seconds.
- Given the same file, then the draft schema lists the four shipped session tables, and "not built yet" is gone.
- Given `project-config.md`, then its backend layout, authorization model and E2E sections name the live parts.
- Negative: given the changed documents, when they are read, then they hold no secret, server address, name of another
  product in this market, or capacity result that was not measured (results come with #43).

## BDD Scenarios

```gherkin
Feature: Live journeys

  Scenario: Three ways to join and one host to follow
    Given a host with a session of 3 content slides in the lobby
    And participants who joined by code, by link and by QR link
    And a big screen in the host's window and one through a display link
    When the host starts and moves to slide 2
    Then every phone shows "Look at the screen" and the title of slide 2, and not its body
    And both big screens show the title and body of slide 2
    And the presenter view shows "Slide 2 of 3"

  Scenario: Image on both big screens
    Given a session whose current slide has an uploaded image
    When both big screens show the slide
    Then the image is drawn on each with a natural width above 0

  Scenario: Remote on a second device
    Given the host is signed in on a phone with the remote open
    When they choose "Next" there
    Then the presenter view, phones and big screens show the next slide

  Scenario: Participant in WebKit
    Given a participant who joined by link in WebKit
    When the host moves two slides and the participant reloads
    Then they see the current slide after each step

  Scenario: Member who is not the host
    Given an editor of the workspace who did not start the session
    When they open its presenter view
    Then they see "You cannot control this session"

  Scenario: Signed-out person opens the presenter view
    Given a person who is not signed in
    When they open the presenter view of a session
    Then they are on the sign-in page

  Scenario: Unknown code
    When a person opens "/j/" with a code that no session uses
    Then they see "No session with this code"

  Scenario: Locked joining
    Given the host locked joining
    When a new person opens the join link
    Then they see "The host has locked joining. Ask the host to unlock it, then try again."
    When the host unlocks joining and the person chooses "Try again"
    Then they see the nickname form

  Scenario: Host hides the join banner
    Given both big screens show a slide and the join code
    When the host chooses "Hide join banner"
    Then both big screens show the slide without the join code and link

  Scenario: Host blanks the big screen
    Given phones and both big screens show slide 1
    When the host chooses "Blank big screen"
    Then both big screens show no slide
    And the phones still show slide 1

  Scenario: Host ends the session
    Given phones, both big screens and the presenter view follow a session
    When the host confirms "End session"
    Then all of them show "This session has ended"
    And opening the join link shows "No session with this code"
    And reloading a phone shows "This session has ended"

  Scenario: Offline for 60 seconds
    Given a participant "Ada" on slide 1
    When her browser is offline for 60 seconds after "Reconnecting..." shows
    And the host moves to slide 2 meanwhile
    And her browser is online again
    Then she sees slide 2 and no banner, without a reload
    And the host's list has "Ada" once and the same count as before
    And removing "Ada" from that list removes this phone

  Scenario: Nickname stays taken while offline
    Given "Ada" is offline
    When another person joins as "Ada"
    Then they see "Someone in this session already uses this nickname. Choose another."

  Scenario: Removed participant refused and restored
    Given a session in the lobby from which the host removed "Ada"
    Then her nickname is gone from both big screens
    When she opens the join link again
    Then she sees "You were removed from this session"
    When the host restores her and she opens the link again
    Then she is back as "Ada" and follows the host

  Scenario: Server refuses a removed browser without its marker
    Given the host removed "Ada" and her page marker is deleted
    When she opens the join link and submits a new nickname
    Then she sees "You were removed from this session"

  Scenario: Removed nickname refused in another browser
    Given the host removed "Ada"
    When a person in another browser joins as "Ada"
    Then they see "Someone in this session already uses this nickname. Choose another."

  Scenario: Display link replaced
    Given an open display link in a signed-out browser
    When the host creates a new link
    Then the old display shows "This display link does not work" and no join code, without a reload
    And the new link shows the current slide in another browser
    And the phones and the host's big screen follow the next slide

  Scenario: Replaced display link opened again
    Given a display link that the host replaced
    When a person opens it
    Then they see "This display link does not work"

  Scenario: New display link canceled
    Given an open display link
    When the host chooses "Copy display link" and "Cancel"
    And the host moves to the next slide
    Then the display shows the next slide

  Scenario: Server restarts
    Given a session on slide 2 with every kind of client connected
    When its server stops
    Then every client shows "Reconnecting..." and slide 2, and none shows "This session has ended"
    When its server starts again
    Then every client shows slide 2 and no banner, without a reload
    And the host's big screen shows the same join code
    And the presenter view lists the same participants
    When the host chooses "Next"
    Then every client shows slide 3
    And a new person can join with the same code

  Scenario: Removal survives a restart
    Given a participant who was removed before the server restarted
    When they open the join link
    Then they see "You were removed from this session"
```

```gherkin
Feature: Layout and accessibility of live pages

  Scenario Outline: Phone at 320 px
    Given a phone 320 px wide and the longest nickname and titles without spaces
    When the page shows <state>
    Then it does not scroll horizontally
    And its buttons and stand-alone links, header included, are at least 44 by 44 px
    And its main area has <count> links and no button

    Examples:
      | state         | count |
      | the lobby     | 0     |
      | a slide       | 0     |
      | reconnecting  | 0     |
      | removed       | 0     |
      | session ended | 1     |
      | not joined    | 1     |

  Scenario: Remote on a small phone
    Given the remote at 320 by 568 px on a slide with a 150-character title
    Then it does not scroll horizontally
    And its control buttons are at least 64 px high
    And "Next" and "Previous" are visible without scrolling

  Scenario Outline: Disabled button on the remote
    Given the remote at 320 by 568 px on the <slide> slide
    Then "<button>" is disabled
    And it has the same size and place as on the middle slide

    Examples:
      | slide | button   |
      | first | Previous |
      | last  | Next     |

  Scenario Outline: Presenter view width
    Given a screen <width> px wide
    When the host opens the presenter view <way>
    Then it does not scroll horizontally

    Examples:
      | width | way                                      |
      | 1024  | directly                                 |
      | 320   | and chooses "Show presenter view anyway" |

  Scenario Outline: Dialogs on a narrow screen
    Given a screen 320 px wide
    When the <dialog> is open
    Then nothing scrolls horizontally
    And each button can be scrolled fully into the viewport and focused with Tab

    Examples:
      | dialog                                                              |
      | "Create a new display link?" dialog                                 |
      | "Create a new display link?" dialog with the link field             |
      | "End this session?" dialog                                          |

  Scenario Outline: No serious or critical violations
    Given the <theme> theme
    When axe-core runs on each page and state of AC-9
    Then there are no serious or critical violations

    Examples:
      | theme |
      | light |
      | dark  |

  Scenario: Host runs a session with the keyboard only
    Given a session in the lobby with a phone and a big screen
    When the host presses Right Arrow and then Page Down
    Then the phone shows slide 2
    When the host presses Page Up and then B
    Then the phone shows slide 1 and the big screen shows no slide
    When the host opens and confirms "End session" using only the keyboard
    Then the phone shows "This session has ended"
    And the focus was visible at each stop

  Scenario: Join with the keyboard only
    When a participant enters the code and a nickname using only the keyboard
    Then they see "You're in"

  Scenario: Keys do nothing behind a dialog
    Given slide 1 is current and the "End this session?" dialog is open
    When the host presses Page Down, cancels the dialog and chooses "Next" once
    Then the phones show slide 2 and not slide 3
```

```gherkin
Feature: Test setup and documentation

  Scenario: Repeated run
    When the specs of this story run three times in a row
    Then all pass without retries

  Scenario: Restart server cannot start
    Given the port of the restart server is taken
    When the restart server is started
    Then it fails with a message that names the cause
    And no server process is left

  Scenario: Author of a slide type
    When a developer follows "Adding a slide type" for a type with answers
    Then the live definition, live views and tests to add are described

  Scenario: Documentation differs from the code
    Given a name, path or signature in the new text that the merged code does not have
    When the documentation is reviewed
    Then the text is corrected to match the code

  Scenario: Engine decisions are recorded
    When a developer reads "decisions.md" and "project-config.md"
    Then the "Live session engine" entry covers the six topics of AC-12
    And the draft schema lists the four session tables and "not built yet" is gone

  Scenario: Documentation is safe to publish
    When the changed documents are read
    Then they hold no secret, server address, name of another product in this market or unmeasured capacity result
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | No product code |
| **Unit Tests (Frontend)** | Not Applicable | No product code |
| **API Integration Tests** | Not Applicable | Routes, socket and restart are tested in #35 to #38 |
| **E2E / Playwright Tests** | Required | E2E: AC-1 to AC-10, several contexts, 320, 1024 and desktop widths, keyboard only |
| **Accessibility (WCAG 2.2 AA)** | Required | E2E: axe-core with contrast in both themes, targets, visible focus (AC-7 to AC-9) |
| **Translations / i18n** | Not Applicable | No new text; the pseudo-language tests are in #39 to #41 |
| **Role-Based / Authorization** | Required | E2E: member who is not the host, signed-out person, removed participant, replaced link |
| **Security (OWASP)** | Required | E2E: refusal by the server without the page's marker; body text absent on phones |
| **Documentation** | Recommended | Review of AC-11 and AC-12 by `@code-review` against the merged code |

### E2E

- **What**: the journeys, layout states and keyboard use above.
- **Why**: AC-1 to AC-10. Specs of #39 to #41 already use the real server for single pages (`e2e/support/live.ts`); only this
  story joins all roles, a real offline period and a real restart.
- **Reuse**: `hostSession`, `joinThroughUi`, `watchCommandAcks` (`support/live.ts`), `expectImageLoaded`
  (`support/presentations.ts`), `expectPhoneReady` and the long names (`support/phone.ts`), `walkTo` and `expectVisibleFocus`
  (`support/keyboard.ts`), `blockingAxeRules` (`support/accessibility.ts`), `reconnectingBanner` (`support/bigscreen.ts`).
- **Watch out for**:
  - `tapLiveSocket` stands between the page and the server. AC-3 and AC-6 need the real connection: use `context.setOffline`
    and a real process stop.
  - The default test limit is 30 seconds. Raise it for AC-3 (60 seconds plus setup) and for the restart journey.
  - `hostSession` opens a host socket of its own. In journeys about the host's controls, act through the pages.
  - A command's `state` arrives before its ack, and the page sends no other move until the ack. Wait for it with
    `watchCommandAcks` between key presses.
  - Keys behind a dialog (AC-9): a leaked `next` still waiting for its ack could block the "Next" click and hide the defect.
    After canceling, choose "Hide join banner", wait for its label to change, check slide 1, then choose "Next".
  - AC-4: once the marker is deleted, opening the link shows the form again, also after "Restore". Use separate participants for
    the marker check and the restore check, or submit a nickname: the server then returns the first one.
  - AC-4 checks the nickname in the lobby of the big screens, so remove before "Start".
  - AC-1 in WebKit: the `desktop-webkit` project runs only the files in its `testMatch`; add the spec there.
  - `newClientContext` copies the test's viewport. Add an optional viewport for mixed sizes.
  - Restart server: start `node dist/index.js` directly, because a stop through `npm` may not reach the server. Set the same
    variables as `webServer.env` in `playwright.config.ts`. Wait until the old process has exited before the second start. On
    Windows a stop is a kill, on Linux `SIGTERM`; #38 covers both.
  - The restart journey needs its own `baseURL` for pages, API calls and the outbox. The outbox is in memory, so read the
    verification mail before the stop.
  - Clipboard: grant `clipboard-read` and `clipboard-write` in Chromium; refuse on purpose as `presenter.spec.ts` does.
  - "End session" names both the page's button and the dialog's; scope the locator to the dialog.

### Accessibility, authorization and security

- **What**: AC-9's pages in both themes; the refusals of AC-1, AC-4 and AC-5.
- **Why**: AC-1, AC-4, AC-5, AC-7 to AC-9.
- **Watch out for**: axe must run on a settled page (`waitForSettledPage`). A display link is a secret: keep it out of test
  names and messages.

### Documentation

- **What**: every name, path and signature in the new text exists in the code.
- **Why**: AC-11, AC-12.
- **Watch out for**:
  - Quiz and poll slides are not built. The README introduction may call live sessions built, not quizzes and polls.
  - "Stored as hashes" holds for participant and display tokens, not for the host's sign-in session.
  - `live` parts: `acceptsResponses`, `allowAnswerChange`, `timeLimitMs`, `audienceConfig`, `displayConfig`, `createAggregator`,
    `shareResultsWithAudience`, `feedback` (`packages/shared/src/slides/live.ts`).
  - The failed-try limit counts unknown codes and display tokens, not refused nicknames.

## Assumptions

- **ASSUMPTION-1** (gap: answers): answer states, results, feedback and the countdown are not tested here, because no shipped
  slide type has them. #37 to #41 test them with fixtures.
- **ASSUMPTION-2** (gap: speed): "follows" means that the step shows within Playwright's normal wait (5 seconds). The 1-second
  target is measured in #43.
- **ASSUMPTION-3** (gap: reconnect time): after coming back online or after the restart, the wait may be longer than 5 seconds,
  because tries are up to 5 seconds apart. It still waits for something visible.
- **ASSUMPTION-4** (gap: file location): specs go in `e2e/live-*.spec.ts`, flat like all others.
- **ASSUMPTION-5** (gap: full session): the limit of 500 is not tested here; #35 tests it with a lower limit.
- **ASSUMPTION-6** (gap: "a human runs the whole suite" in an automated run): agents run `--scope created --repeat 3` and CI
  runs the whole suite once. The human run of `--scope all --repeat 3` is named in the pull request as still to do, and is not
  reported as done.

## Open Questions

**Blocking**: none.

**Non-blocking**:

- **Q1: When does the human run of `--scope all --repeat 3` (AC-10) happen in this automated run?** Assumed A.
  - **Option A (recommended)**: the pull request lists it as an open step; CI's single full run gates the merge.
  - **Option B**: the run stops before the pull request until a human has done it, as AC-10 literally says.

## Discovered Requirements

- **The first slide type with answers needs its own live journeys**: answer, close, reveal, countdown, answer kept after a drop
  and after a restart, and layout and contrast of those states at 320 px. Add this to the quiz or poll story.
