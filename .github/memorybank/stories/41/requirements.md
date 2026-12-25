# Requirements: #41 Web big screen and display link

**Story**: [#41](https://github.com/sthirion/synapse/issues/41) | **Scope**: `[frontend]` | **Effort**: M
**Mode**: Approved AC (the criteria below are copied verbatim from `context.md`)
**Builds on**: #34 to #40, all merged. **Consumed by**: #42 (multi-device journeys and docs)

## Summary

Two pages show the same read-only big screen: `/w/:workspaceId/s/:sessionId/screen` for the signed-in host and
`/display/:token` for a PC without an account. The server needs no change. Creating and copying the link, and the button
that opens the window, already exist in the presenter view (#40).

## Requirements

All are priority Must, tracker story #41.

| ID | The system shall | Actor | Precondition | AC |
| --- | --- | --- | --- | --- |
| REQ-BIG-001 | open the big screen for the session's host | Host | Signed in | AC-1 |
| REQ-BIG-002 | open the big screen from a display link without an account | Venue PC | Has the link | AC-2, AC-3 |
| REQ-BIG-003 | show how to join and who has joined | Audience in the room | Session not ended | AC-4, AC-5 |
| REQ-BIG-004 | follow the host's slide, results, countdown, banner and blank | Audience in the room | Connected | AC-6 to AC-9 |
| REQ-BIG-005 | be readable from a distance, fill the display and stay accessible | Audience in the room | None | AC-10 to AC-13 |

## Acceptance Criteria

"Big screen" means both pages; they differ only in AC-1 to AC-3. "Viewer" means whoever looks at or operates the
screen. Quoted texts are exact and live in `i18n/en.ts`. Schema, field and error names are those of #34; connection
behavior is that of #39 AC-5 and AC-6.

### AC-1: Host page (`/w/:workspaceId/s/:sessionId/screen`)

- Given I am signed in as the session's host, when I open the page, then it connects with
  `useLiveSession('host', sessionId)` and shows the big screen without the app header or workspace navigation.
- Given I am signed out, when I open the page, then I go to `/signin?next=` with this path and return here after
  signing in.
- Negative: given the handshake answers `unauthorized` (not the host, or no longer allowed), or the session id is not a
  UUID (no connection is made), then I see the heading "You cannot open this big screen", "Only the host who started
  this session can open it here. On another PC, use a display link." and a link "Go to your workspaces" to `/w`.
- Given a wrong or malformed `:workspaceId` with a valid session id, then it is ignored: the page sends no workspace
  request, and only the handshake decides, by session id.

### AC-2: Display link (`/display/:token`)

- Given a working link on a PC that is not signed in, when it opens, then the page sends
  `POST /api/live/display` with `{ token }`, connects with `useLiveSession('display', sessionId)` using the returned id,
  and shows the big screen. No sign-in is asked.
- Given the exchange is running, then the page shows "Opening the big screen...".
- Given the page is reloaded, then the token is exchanged again and the big screen returns.
- Given the page is open, then the token is not in the document title, the page text, `localStorage` or
  `sessionStorage`.
- Negative cases for the exchange:

| Case | What the viewer sees |
| --- | --- |
| `404 session_not_found`, `400 validation_failed`, or a token that is not 43 base64url characters (no request sent) | Heading "This display link does not work", "The session has ended or the host made a new link. Ask the host for the current link." |
| `429 rate_limited` | "Too many attempts. Wait a minute and try again.", button "Try again" |
| Network failure or any other error | "We could not open the big screen.", button "Try again" |

- Given a failed exchange, then it is not retried automatically or on focus. "Try again" sends exactly one request.

### AC-3: Link replaced or session ended while open

- Given an open display page, when the host makes a new link and the reconnect answers `unauthorized`, then the whole
  screen is replaced by "This display link does not work" (AC-2), and the page stops reconnecting.
- Given either page, when `ended` arrives with any reason, or the handshake answers `session_ended`, then the whole
  screen, also when blanked, is replaced by the heading "This session has ended", and the page stops reconnecting.
- Negative: given one of these final screens, then no slide, nickname, join code or "Reconnecting..." banner remains.

### AC-4: Join area

- Given `bannerVisible` is `true`, when the big screen shows the lobby or a slide, then it shows:
  - the label "Join code" and the code in two groups of three, leading zeros kept ("482 913", "004 213");
  - "Join at" and the link without its scheme, for example "synapse.example.com/j/482913";
  - a QR code of the full link, `<origin>/j/<code>`, where `<origin>` is that of the open page. The code in the link has
    no space.
- Given either theme, then the QR code is an SVG with dark modules on a white background and a quiet zone of 4 modules.
  Its accessible name is "QR code to join this session".
- Given `joinLocked` is `true`, then "Joining is locked" is added to the join area; code, link and QR code stay.
- Negative: given `bannerVisible` is `false`, when `state` arrives, then code, link, QR code and "Joining is locked" are
  removed, in the lobby too. They return when it is `true` again.

### AC-5: Lobby

- Given `status: 'lobby'`, then the big screen shows the presentation title as the `h1`, the join area, the number of
  participants and their nicknames.
- Given `participants` arrives, then the count is its `count`: "1 participant", "12 participants". The nicknames are the
  active ones, newest first, so the host page leaves out entries with status `removed`.
- Given more than 40 active participants, then the 40 newest nicknames show, followed by "and {n} more".
- Given a nickname too long for its column, then it stays on one line and ends in "...".
- Given nobody has joined, then "Waiting for people to join" shows in place of the count and names.
- Negative: given `participants` has not arrived yet, then neither a count nor "Waiting for people to join" shows.
- Negative: given a nickname or title containing markup, then it shows as plain text.

### AC-6: Slides and results

- Given the host starts or moves, when `state` arrives, then the slide type's `BigScreen` view from the registry replaces
  the previous screen in the same update.
- Given a `BigScreen` view, then it receives `config`, `image`, `phase` and `results`. `results` is the latest value for
  the current slide in any phase, or `null` when there is none; the slide type decides when to show it.
- Given a new `results` for the current slide, when it arrives, then the view updates without a new `state`.
- Given the host page, then the view receives `registry.live(type).displayConfig(config, phase)`, not the full config.
  Both pages therefore show the same, and later slide types cannot show a correct answer too early.
- Negative: given `results` for another slide, then they are not shown on the current slide.
- Negative: given the host page, then notes, the next slide's title and answer counts never appear.
- Negative: given a slide type the app does not know, then the page shows "This page is out of date. Reload it to
  continue." and "Reload" (#39 AC-8).

### AC-7: Countdown

- Given `phase: 'open'` and a `deadline`, then the countdown of #39 AC-11 shows on top of or beside the slide view and
  follows its rules, including "0:00" and "Time is up", but without its screen-reader announcements (AC-13).
- Negative: given `deadline` is `null` or `phase` is not `open`, then no countdown shows.

### AC-8: Blank

- Given `blank: true`, when `state` arrives, in the lobby or on a slide, then the whole screen is black in both themes.
  Join area, names, slide, countdown and "Reconnecting..." are not shown and not exposed to a screen reader. The page's
  `h1` is then "The host has blanked the screen", visually hidden.
- Given the screen is blank, then only the "Full screen" / "Exit full screen" button and its refusal alert may still show,
  by the rules of AC-12: in a window always, in full screen only after pointer movement or a key press. While shown, they
  are also exposed to a screen reader. On the black screen their text has a contrast of at least 4.5:1 and keyboard focus
  is visible (at least 3:1), in both themes.
- Given the screen is blank, when a final screen (AC-3) or the "This page is out of date" message applies, then that shows
  instead of the blank screen.
- Given the screen is blank, when the host moves and then sends `blank: false`, then the slide that is current at that
  moment shows.
- Negative: given the screen is blank and the connection drops and returns, then it stays black until a `state` with
  `blank: false` arrives.

### AC-9: Images

- Given a slide with an image, then the big screen loads `slide.image.url` as it is. The host's or display's cookie
  authorizes it; the route comes with #38.
- Given an image, then it is shown whole, in its own proportions, never cropped or stretched.
- Negative: given the image does not load (including every image until #38 is built), then its `alt` text shows in its
  place, or nothing when it is decorative. No broken-image icon shows, and title and body stay visible.
- Given a failed image, when the connection returns or the slide is shown again, then the image is requested again.

### AC-10: Sizes and contrast

- Given a viewport of 1920 by 1080 CSS px, in the lobby and on a slide, then the join code is at least 96 px and all
  other visible text at least 32 px. The QR code is at least 320 px wide in the lobby and 160 px on a slide.
- Given the same viewport, then the 32 px minimum also holds for the final screens and error messages of AC-1 to AC-3,
  "Opening the big screen...", "Connecting to the session..." and "This page is out of date". Only the full-screen button,
  its refusal alert and the "Reconnecting..." banner may be smaller. Their minimum is 16 px at every viewport size; it
  does not scale down.
- Given another viewport size, then the 32 px, 96 px and QR code sizes scale with the smaller of width / 1920 and height / 1080: at 3840 by 2160
  the code is at least 192 px, and at 1280 by 720 at least 64 px.
- Negative: given a portrait or narrow window, for example 1080 by 1920, then the smaller ratio counts (0.5625, so the code
  is at least 54 px), the code stays on one line inside the screen, and the page does not scroll horizontally.
- Given the light or dark theme, then all text has a contrast of at least 4.5:1, also on the blank screen (AC-8). The theme is the one saved in this
  browser, or else the system's.

### AC-11: Everything fits

- Given viewports of 1024 by 768, 1280 by 720, 1920 by 1080 and 3840 by 2160, then neither the lobby (41 participants
  with 24-character nicknames, a 120-character title) nor a slide scrolls in either direction.
- Given a `content` slide that is too long for the screen, then the image shrinks first, until the space reserved for it is
  240 px high at 1920 by 1080 (scaled as in AC-10). It is never dropped. Text that still does not fit is cut off at the
  bottom of the slide area at full size; it never covers the join area or countdown.
- Negative: given a 150-character title or a 1,000-character body without spaces, then it wraps inside the slide area.

### AC-12: Full screen

- Given the button "Full screen", when I choose it with mouse or keyboard, then the big screen fills the display without
  browser bars, and the button reads "Exit full screen".
- Given full screen, when I choose "Exit full screen" or press Escape, then the page returns to the window and the button
  reads "Full screen".
- Given full screen and no pointer movement or key press for 3 seconds, then the button and the mouse pointer are hidden.
  Either action shows them again. Outside full screen the button is always visible, also when blanked.
- Given the slide, phase, blank or connection changes, then full screen is kept.
- Negative: given the browser does not support full screen, then there is no button. Given it refuses the request, then
  "Full screen is not available. Use your browser's own full-screen mode." shows as an alert until the next attempt.

### AC-13: Connection, structure and texts

- Given no `state` yet, or a dropped connection, then the messages of #39 AC-6 show: "Connecting to the session..." and
  "Reconnecting...", except while blank (AC-8). The last screen stays visible, and the current state appears after
  reconnecting without a reload.
- Given a screen reader, then the slide, phase and countdown announcements of #39 AC-11 and AC-13 do **not** apply here: the
  big screen is for looking at, and phones announce them. Only "Reconnecting..." and alerts are announced.
- Given a loaded session, then the document title is "{title} - Big screen - Synapse".
- Given any state of the big screen, when axe-core runs, then it reports no violations and there is exactly one `h1`. On a
  slide, the `h1` is the presentation title, visually hidden. While opening or connecting, and on an error or final screen,
  the `h1` is that screen's heading or, without one, its first message.
- Negative: given the pseudo-language test, when it renders each state, then no untranslated text appears.

## UI Decision Matrix

| Value | Empty, `null` or missing | Shown as |
| --- | --- | --- |
| `slide` | `null` (lobby) | Lobby |
| `participants` | Not received | No count and no names |
| `participants.count` | 0 | "Waiting for people to join" |
| `slide.config.title`, `body` | `''` | Left out |
| `slide.image` | `null` | Left out |
| `slide.image` | Does not load | `alt` text, or nothing when decorative |
| `results` | Not received | `null` passed to the view |
| `deadline` | `null` | No countdown |

When several screens apply, the first of these wins: final screens (AC-1 to AC-3), "out of date", blank, lobby or slide.

## Checked Against the Code

| Claim | Status on this branch |
| --- | --- |
| `POST /api/live/display` with `{ token }` answers `{ sessionId }` and sets the display cookie | Holds. Malformed token `400`, unknown, replaced or ended `404 session_not_found`, `429` after 30 failed tries a minute per IP |
| `useLiveSession('host' or 'display', id)` | Holds. Exposes `state`, `receivedAt`, `reconnecting`, `outOfDate`, `ending`, `participants`, `results` by slide id |
| A new display link disconnects the display; the next handshake answers `unauthorized` | Holds (`disconnectDisplays`, then `ending: 'unauthorized'`) |
| `ended` and `session_ended` | Both give `ending: 'ended'`; the hook stops |
| `participants` | Sent on connect to hosts and displays, oldest first (`joined_at`), so newest first is the list reversed. The host's list includes `removed` |
| `results` | Sent on connect and in every phase to hosts and displays |
| `slide.config` | Full config and `notes` for a host, `displayConfig` for a display |
| Image route `GET /api/live/sessions/:sessionId/images/:imageId` | Built (#38); accepts the host's and the display's cookie |
| `Countdown` | Exists, with `announce={false}` |
| `BigScreen` for `content` | Exists, but has no image fallback and no big-screen sizes. Used nowhere yet |
| Presenter button and display-link dialog | Exist; they open `/w/:workspaceId/s/:sessionId/screen` and copy `<origin>/display/<token>` |
| Token in server logs | Already masked (`loggablePath`) |
| `qrcode` | **Not installed.** npm has `qrcode` 1.5.4 (MIT) and `@types/qrcode` 1.5.6 |

## BDD Scenarios

```gherkin
Feature: Open the big screen

  Scenario: Host opens the big screen
    Given I am signed in as the host of a session in the lobby
    When I open its big-screen page
    Then I see the join code and the presentation title
    And there is no app header and no workspace navigation

  Scenario: Signed-out host
    Given I am signed out
    When I open a big-screen page
    Then I am on the sign-in page with this page as the next step

  Scenario: Member who is not the host
    Given the handshake answers "unauthorized"
    When I open the big-screen page
    Then I see "You cannot open this big screen" and a link "Go to your workspaces"

  Scenario: Malformed session id
    Given I am signed in
    When I open a big-screen page whose session id is not a UUID
    Then I see "You cannot open this big screen"
    And no connection was made

  Scenario: Wrong workspace id
    Given I am signed in as the host of a session
    When I open its big-screen page with "not-a-workspace" as the workspace id
    Then the big screen shows
    And no workspace request was sent

  Scenario: Display link on a venue PC
    Given a PC that is not signed in
    When a working display link is opened
    Then the token is exchanged and the page connects as "display"
    And the big screen shows
    And the token is not in the title, the page text or the browser storage

  Scenario: Display page is reloaded
    Given an open display page
    When it is reloaded
    Then the token is exchanged again and the big screen shows

  Scenario Outline: Display link that cannot be opened
    Given the exchange answers <answer>
    When the display link is opened
    Then the page shows "<message>"
    And one request was sent

    Examples:
      | answer                | message                                         |
      | 404 session_not_found | This display link does not work                 |
      | 400 validation_failed | This display link does not work                 |
      | 429 rate_limited      | Too many attempts. Wait a minute and try again. |
      | 500 internal_error    | We could not open the big screen.               |
      | a network failure     | We could not open the big screen.               |

  Scenario: Try again after a failed exchange
    Given the page shows "We could not open the big screen."
    When the window gets the focus
    Then no request is sent
    When I choose "Try again" and the exchange works
    Then exactly one more request was sent and the big screen shows

  Scenario: Malformed token
    When "/display/abc" is opened
    Then the page shows "This display link does not work"
    And no request was sent

  Scenario: Link replaced while the screen is open
    Given an open display page
    When the connection drops and the reconnect answers "unauthorized"
    Then the page shows "This display link does not work"
    And no join code, nickname or "Reconnecting..." is visible
    And no new connection is tried

  Scenario: Session ends while the screen is blank
    Given a blank big screen
    When the ended event arrives
    Then the page shows "This session has ended"
```

```gherkin
Feature: Follow the session on the big screen

  Scenario: Join area
    Given the app is open at "https://synapse.example.com"
    When a lobby state arrives with join code "004213"
    Then I see "004 213" and "synapse.example.com/j/004213"
    And the QR code holds "https://synapse.example.com/j/004213"

  Scenario: Host hides the banner
    Given the join area is visible on a slide
    When a state arrives with bannerVisible false
    Then the code, link and QR code are gone
    And the slide is still visible

  Scenario: Joining is locked
    When a state arrives with joinLocked true
    Then I see "Joining is locked" and the join code

  Scenario: People join
    Given the lobby shows "1 participant"
    When a participants event arrives with "Ada" and then "Grace"
    Then I see "2 participants"
    And "Grace" is listed before "Ada"

  Scenario: Removed participant on the host page
    When the host's participants event has "Ada" active and "Bob" removed
    Then I see "1 participant" and "Ada"
    And I do not see "Bob"

  Scenario: More names than fit
    When a participants event arrives with 41 active participants
    Then the 40 newest nicknames show
    And I see "and 1 more"

  Scenario: Empty lobby
    Given a lobby without a participants event
    Then I see neither a count nor "Waiting for people to join"
    When a participants event arrives with count 0
    Then I see "Waiting for people to join"

  Scenario: Host moves to a slide
    Given the lobby is visible
    When a state arrives with the content slide "Welcome" and body "Hello"
    Then I see "Welcome" and "Hello"
    And the lobby is gone

  Scenario: Results arrive
    Given a slide of a fixture type that accepts answers, in phase "open"
    When results arrive for that slide
    Then its view receives them
    When results arrive for another slide
    Then the view does not change

  Scenario: Host page hides the full config
    Given a fixture type whose displayConfig leaves out the correct answer
    When the host page receives its full config, notes and next slide
    Then the view does not receive the correct answer
    And neither the notes nor the next slide's title show

  Scenario Outline: Countdown
    When a state arrives with phase "<phase>" and a deadline <deadline>
    Then the countdown is <shown>
    And nothing is announced

    Examples:
      | phase  | deadline            | shown                   |
      | open   | 20 seconds from now | "0:20"                  |
      | open   | that has passed     | "0:00" and "Time is up" |
      | open   | of null             | not shown               |
      | closed | of null             | not shown               |

  Scenario: Blank and back
    Given slide 1 is visible
    When a state arrives with blank true
    Then the screen is black and slide 1 is not exposed to a screen reader
    When the host moves to slide 2 and turns blank off
    Then slide 2 is visible

  Scenario: Blank screen after a reconnect
    Given a blank big screen
    When the connection drops and a state with blank true arrives
    Then the screen stayed black the whole time
    And "Reconnecting..." was neither shown nor announced

  Scenario: Blank screen in a window
    Given the page is not in full screen
    When a state arrives with blank true
    Then the "Full screen" button is the only visible content
    And the h1 is "The host has blanked the screen"

  Scenario: Unknown slide type on a blank screen
    Given a blank big screen
    When a state arrives with a slide type the app does not know
    Then I see "This page is out of date. Reload it to continue." and the button "Reload"

  Scenario: Image does not load
    Given a content slide "Our office" with an image described as "Front door"
    When the image request fails
    Then I see "Our office" and the text "Front door" and no image
    When the connection drops and returns
    Then the image is requested again

  Scenario: Decorative image does not load
    Given a content slide "Our office" with a decorative image
    When the image request fails
    Then only "Our office" shows

  Scenario: Connection drops and returns
    Given slide 1 is visible
    When the connection drops
    Then I see "Reconnecting..." and slide 1
    When a state with slide 2 arrives
    Then I see slide 2 and no "Reconnecting..."

  Scenario: Markup in a nickname
    When "<b>Ada</b>" joins
    Then I see the text "<b>Ada</b>" and no bold element
```

```gherkin
Feature: Big screen in the room

  Scenario Outline: Minimum sizes
    Given a viewport of <viewport>
    When the lobby and a content slide are shown
    Then the join code is at least <code> px and other text at least <text> px
    And the QR code is at least <lobbyQr> px wide in the lobby and <slideQr> px on the slide
    And the page does not scroll

    Examples:
      | viewport  | code | text | lobbyQr | slideQr |
      | 1920x1080 | 96   | 32   | 320     | 160     |
      | 1280x720  | 64   | 21.3 | 213.3   | 106.6   |
      | 3840x2160 | 192  | 64   | 640     | 320     |

  Scenario: Portrait window
    Given a viewport of 1080x1920
    When the lobby is shown
    Then the join code is at least 54 px and on one line
    And the page does not scroll horizontally

  Scenario: Slide with too much text
    Given a content slide with a 1,000-character body without spaces, an image and the join area
    When it is shown at 1920x1080
    Then body text is at least 32 px and does not cover the join area
    And the space for the image is at least 240 px high

  Scenario: Full screen on and off
    When I choose "Full screen" with the keyboard
    Then the big screen fills the display and the button reads "Exit full screen"
    When I leave full screen
    Then the button reads "Full screen"

  Scenario: Controls hide in full screen
    Given full screen is on
    When 3 seconds pass without pointer movement or a key press
    Then the button and the pointer are hidden
    When I press a key
    Then the button is visible

  Scenario: Browser refuses full screen
    Given the browser refuses the request
    When I choose "Full screen"
    Then I see "Full screen is not available. Use your browser's own full-screen mode."

  Scenario: Browser without full-screen support
    Given the browser does not support full screen
    When the big screen is shown
    Then there is no "Full screen" button

  Scenario: Accessible in every state
    When each state of the big screen is shown in each theme
    Then axe-core reports no violations
    And there is exactly one h1

  Scenario: No untranslated text
    Given the pseudo-language is active
    When each state of the big screen is shown
    Then no untranslated text appears
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | No server or shared code changes |
| **Unit Tests (Frontend)** | Required | AC-1 to AC-9, AC-12, AC-13 with mocked `fetch` and socket |
| **API Integration Tests** | Not Applicable | No route changes; exchange, socket and image route have their own specs |
| **E2E / Playwright Tests** | Required | AC-1 to AC-3, AC-9 to AC-13 against the real server: access, sizes, fit, contrast, full screen, keyboard |
| **Accessibility (WCAG 2.2 AA)** | Required | Unit: one `h1`, live regions, blank content removed. E2E: axe per state in both themes, focus on black |
| **Translations / i18n** | Required | Unit: every state in `pseudo.test.tsx`; singular and plural count |
| **Role-Based / Authorization** | Required | Unit: refused handshake per role. E2E: signed-out host, another host, PC without account, replaced link |
| **Security (OWASP)** | Required | Unit: names as text, no full config or notes in the view, token neither stored nor shown |

### Frontend unit tests

- **What**: every state and message; join area; 0, 1, 40 and 41 participants; both roles with the same slide; blank; image
  failure and retry; full-screen label, refusal, missing support and 3-second hiding.
- **Why**: AC-1 to AC-9, AC-12, AC-13.
- **Watch out for**: jsdom has no Fullscreen API and no layout, so stub the first and leave sizes to E2E. Use fake timers
  for the 3 seconds. Reuse `fakeSocket`, `hostFixtures`, `liveFixtures` and `fetchMock`; the fixture views have
  `BigScreen: () => null`, so extend them. Check the QR code by comparing its modules with those `qrcode` makes for the
  expected link.

### Accessibility, i18n, authorization and security

- **What**: blank content out of the accessibility tree; only "Reconnecting..." and alerts in live regions; no reconnect
  after a final screen; markup in names and titles; a fixture type with a secret in its full config.
- **Why**: AC-1 to AC-3, AC-5, AC-6, AC-8, AC-13.
- **Watch out for**: `useSessionAnnouncement` also says slides, phases and "Connected again", so it cannot be used here.

### E2E

- **What**: the page states below; keyboard-only full screen; no scrolling at the four viewports of AC-11, and none
  horizontally at 1080 by 1920; computed font sizes and QR width; the token absent from title, text and storage.
- **Why**: AC-1 to AC-3 and AC-9 to AC-13 need layout, cookies or a real browser.
- **Watch out for**: see the notes after the table. #42 keeps the journeys with several devices.

Every state that AC-8, AC-10, AC-11 and AC-13 name is checked for axe (light and dark), one `h1` and minimum text size:

| # | Page state | Page | How it is produced |
| --- | --- | --- | --- |
| 1 | Opening the big screen | Display | `page.route` on `POST /api/live/display` that holds the answer |
| 2 | Connecting to the session | Both | `page.route` on `/socket.io/` that never answers |
| 3 | Lobby, nobody joined | Both | `hostSession`, no participants |
| 4 | Lobby, 41 participants, 24-character names, 120-character title | Both | 41 `POST /api/live/join`, each from a request context without cookies |
| 5 | Lobby, joining locked | Both | Command `setJoinLocked` |
| 6 | Lobby and slide, banner hidden | Both | Command `setBanner` |
| 7 | Slide with title, body and image | Both | `hostSession` with `image`, command `start` (the image route is real) |
| 8 | Slide with a 150-character title, 1,000-character body without spaces, and image | Both | As 7, with long seeds |
| 9 | Slide whose image fails | Both | As 7, with `page.route` aborting the image request |
| 10 | Slide with countdown, and "Time is up" | Both | `tapLiveSocket().deliver` with `phase: 'open'` and a `deadline`; `content` has no timer |
| 11 | Reconnecting over a slide | Both | `tapLiveSocket().drop()` |
| 12 | Blank, button visible and focused | Both | Command `setBlank`, then Tab |
| 13 | Blank, refusal alert visible | Both | `addInitScript` making `requestFullscreen` reject, command `setBlank`, choose the button |
| 14 | Refusal alert over the lobby | Either | As 13, without `setBlank` |
| 15 | Out of date | Both | `tapLiveSocket().deliver` with an unknown `slide.type` |
| 16 | Session has ended | Both | Command `end` |
| 17 | You cannot open this big screen | Host | A second signed-in host; also a session id that is no UUID |
| 18 | This display link does not work | Display | `/display/abc`; a token never issued; a second `POST .../display-link` while open |
| 19 | Too many attempts | Display | `page.route` answering `429 rate_limited` |
| 20 | We could not open the big screen | Display | `page.route` aborting the exchange |
| 21 | Sign-in check running and failed (ASSUMPTION-3) | Host | `page.route` on `/api/me`, held and answering `500` |

Notes for the E2E tests:

- **An existing test breaks**: `e2e/presenter.spec.ts` ("big screen opens in a second window that is used again") expects
  "Page not found" in that window. Change it to expect the big screen.
- `hostSession` does not return a screen path or make a display link; add both to `e2e/support/live.ts`.
- Open the display page in a context of its own without cookies, or the host's sign-in hides a missing display cookie.
- A join that sends an existing participant cookie returns to the same seat, so 41 joins need 41 clean requests.
- Headless Chromium has no browser bars: assert `document.fullscreenElement` and the label. Escape may not leave full
  screen there; if so, test Escape by calling `document.exitFullscreen()`, which sends the same `fullscreenchange`.
- Test the 3-second hiding with Playwright's clock, not by waiting.
- `expectAccessibleState` in `e2e/support/phone.ts` checks the body background color, which may differ while blank.
- `tapLiveSocket` must be installed before the page opens the session.

Scanning the QR code with a real phone from the back of a room is a manual check (Recommended).

## Assumptions

- **ASSUMPTION-1** (gap: "out of date" and the last screen): the message replaces the whole screen, also when a `state`
  could not be read, because AC-8 puts it before blank and a projector should not show an old slide. The hook still keeps
  its last valid state.
- **ASSUMPTION-2** (gap: where the full-screen button shows): on every state of both pages, including final and error
  screens, so a viewer in full screen can always leave.
- **ASSUMPTION-3** (gap: sign-in check on the host page): "Loading..." and "We could not check your session." follow the
  rules of AC-10 and AC-13 too: 32 px and one `h1`.
- **ASSUMPTION-4** (gap: "until #38 is built" in AC-9): #38 is merged, so images load; the failure rules stay for images
  that fail.
- **ASSUMPTION-5** (gap: browser full screen by F11): a page cannot see it, so the button then still reads "Full screen".
- **ASSUMPTION-6** (gap: link address): the page's own origin is used, because the app only works at `PUBLIC_ORIGIN`.
- **ASSUMPTION-7** (gap: smaller windows): sizes scale with the viewport, so in a browser window on a 1080p display they
  are a little below 32 and 96 px.
- **ASSUMPTION-8** (gap: token in the address bar): the URL stays as it is, so that a reload works.
- **ASSUMPTION-9** (gap: theme on a venue PC): there is no theme button on the big screen.
- **ASSUMPTION-10** (gap: phase texts): the page adds no "Answers are closed" text; the slide type's view gets `phase`.
- **ASSUMPTION-11** (gap: titles before a session loads): opening, connecting, error and final screens use their heading or
  message as title, "{text} - Synapse", as `HeadingScreen` does.

## Implementation Notes

- **Routes**: both pages go outside `Layout` and `WorkspaceLayout`, in a second top-level route with its own
  `errorElement` and `main` landmark. `HostSession` does not fit: it reads the workspace and the session (AC-1).
- **Sign-in check**: `RequireAuth` shows `SessionLoading` and `SessionError`, which have no `h1` (ASSUMPTION-3).
- **Exchange**: add it to `services/live.ts` and check the token with `displaySessionRequest`. Turn off retry and refetch
  on focus and on reconnect. In development, StrictMode mounts twice.
- **Host config**: build a registry with `createSlideRegistry(slideTypeDefinitions)` and make it replaceable in tests.
  `registry.live()` throws for an unknown type, so check the live view first. Do not apply `displayConfig` to a display's
  config, which already has it.
- **QR code**: add `qrcode` to `dependencies` and `@types/qrcode` to `devDependencies` of `apps/web`, with the lockfile;
  then run `npm run audit`, because `qrcode` also brings `yargs` and `pngjs`. Draw the modules as one SVG path in React: no
  `dangerouslySetInnerHTML`, and nothing the content security policy (`default-src 'self'`, `img-src 'self' data:`) blocks.
- **Bundle**: load both pages lazily, so phones do not download `qrcode`. No route is lazy yet; the loading state needs an
  `h1` too.
- **Reuse**: `HeadingScreen` for final screens and `Countdown` with `announce={false}`, both with big-screen sizes.
  `groupCode` is private to `PresenterPage`; share it. `ConnectionBanners` shows "Reconnecting..." but does not announce it.
- **Sizes**: a unit such as `min(100vw / 1920, 100vh / 1080)` gives exactly 64 px at 1280 by 720; choose sizes slightly
  above the minimum so rounding cannot fail the test.
- **Blank**: the light theme's text (`#1a1a1a`) is unreadable on black and its focus color (`#1d4ed8`) has only about
  3.1:1, so use fixed light colors there.
- **Full screen**: request it on an element that stays mounted in every state, for example `document.documentElement`.

## Open Questions

None. No approved criterion conflicts with the code.

## Discovered Requirements

- **The venue PC may go to sleep during a session.** The browser can be asked to keep the screen on. Suggested as a small
  follow-up story.
- **The editor does not warn about text that will not fit on the big screen.** Suggested for the editor's preview.

## Tracker Verdict

**Not needed**: the approved criteria are unchanged.
