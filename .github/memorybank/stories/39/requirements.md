# Requirements: #39 Web join and audience

**Story**: [#39](https://github.com/sthirion/synapse/issues/39) | **Scope**: `[frontend]` | **Effort**: M
**Mode**: approved AC, copied verbatim from `context.md`. Tracker verdict: **Not needed**.
**Consumed by**: #40 and #41 (hook, registry, countdown), #42 (E2E journeys)

## Requirements

All are priority Must, tracker story #39. The pages are public: no account or role. The participant cookie decides who
may follow a session.

| ID | The system shall | Actor | Precondition | AC |
| --- | --- | --- | --- | --- |
| REQ-JOIN-001 | let a person join with a code or link and a nickname | Participant | Session not ended | AC-1 to AC-3 |
| REQ-JOIN-002 | return a person who already joined to their seat | Participant | Same browser | AC-4 |
| REQ-LIVE-101 | keep one live connection that recovers by itself | Any live page | Session id known | AC-5, AC-6 |
| REQ-LIVE-102 | send answers and commands and report their outcome | Any live page | Connected | AC-7 |
| REQ-LIVE-103 | get every live view of a slide type from one registry | Slide type author | App starts | AC-8 |
| REQ-AUD-001 | show the participant the current state of the session | Participant | Joined | AC-9 to AC-12 |
| REQ-AUD-002 | be usable on a 320 px phone and with a screen reader | Participant | None | AC-13, AC-14 |
| REQ-DEV-001 | proxy the socket in development | Developer | `npm run dev` | AC-15 |

## Contract Check

Checked against `packages/shared/src` and `apps/server/src/live` on 2026-12-25. No approved criterion conflicts with it.

| Contract | In the code |
| --- | --- |
| `GET /api/live/codes/:code` | `200` `codeLookupResponse` (`sessionId`, `title`, `joinable`, `reason` `locked` or `full`); `404 session_not_found`; `429 rate_limited`. An active participant cookie gives `joinable: true` even when locked or full |
| `POST /api/live/join` | Body `joinSessionRequest`; `201` new, `200` existing seat, both `joinSessionResponse`; `400 validation_failed`, `403 participant_removed`, `404 session_not_found`, `409 joining_locked`, `session_full` or `nickname_taken`, `429 rate_limited` |
| Limit | 30 per client IP in 60 s, counting only `404 session_not_found`, shared by lookup and join |
| Cookie | `synapse_p_<sessionId>`, HttpOnly, `Path=/`, 9 hours. Page code cannot read it |
| Handshake | Namespace `/live`, path `/socket.io`, `auth` is strict: exactly `{ sessionId, role }` (`liveHandshake`) |
| `connect_error` | `error.message` is a `liveConnectErrorCode`: `unauthorized`, `session_ended`, `participant_removed`, or `unavailable` (temporary; a drop under AC-6) |
| Client events | `control` with a `controlCommand`; `respond` with `{ slideId, payload }`; the ack is a `liveAck` |
| Ack errors | `LiveErrorCode`: those in AC-7, plus `forbidden`, `invalid_command` and `session_ended` ("any other code") |
| Server events | `state` (`hostStateView`, `displayStateView`, `participantStateView`), `participants` (`hostParticipantsEvent`, `displayParticipantsEvent`), `counts`, `results`, `feedback`, `removed` (`{}`), `ended` (`reason`: `host`, `host_absent`, `max_duration`) |
| Who gets what | Participants: `state`, `feedback`, `removed`, `ended`, and `results` in phase `results` when the type shares them. Hosts: also `participants` and `counts`. Displays: also `participants` |
| On connect | The server sends `state`, then in phase `results` the participant's `feedback` and shared `results`, so a reload or reconnect restores them |
| `content` on a phone | `audienceConfig` sends only `{ title }`, trimmed. `slide.image` is still in the participant view, so the view must leave it out. Hosts get the raw, untrimmed config |

Web code that changes:

- `pages/JoinPage.tsx` serves `/join/:code?`, refuses inner spaces and does nothing after a valid submit.
- `vite.config.ts` proxies `/api` only.
- `socket.io-client` is a dev dependency of `apps/server` only; `apps/web` needs it as a dependency.

## Acceptance Criteria

"Participant" means anyone on these public pages; no account or role is needed. Quoted texts are exact and live in
`i18n/en.ts`. Schema, field and error names are those of #34.

### AC-1: Enter a code (`/join`)

- Given `/join`, when I submit "482 913", " 482913 " or "482913", then I go to `/j/482913` and `/join` sends no request.
- Given `/join/482913` (existing link), when it opens, then the field holds "482913" and nothing is submitted.
- Negative: given 5 or 7 digits, letters, "482-913" or an empty field, when I submit, then I stay on the page, see
  "Enter the 6-digit session code." as an alert, and focus is in the field.

### AC-2: Look up the code (`/j/:code`)

- Given a joinable code, when `/j/482913` loads, then it calls `GET /api/live/codes/482913` once and shows the
  presentation title as the `h1` and the nickname form. The document title is "{title} - Synapse".
- Given the lookup is running, then the page shows "Looking up the session...".
- Negative cases:

| Case | What I see |
| --- | --- |
| `404 session_not_found`, or a malformed code in the URL (no request sent) | Heading "No session with this code" and a link "Enter another code" to `/join` |
| `joinable: false`, `reason: 'locked'` | Title, "The host has locked joining. Ask the host to unlock it, then try again.", "Try again" |
| `joinable: false`, `reason: 'full'` | Title, "This session is full.", "Try again" |
| `429` | "Too many attempts. Wait a minute and try again.", "Try again" |
| Network failure or `5xx` | "We could not look up this session.", "Try again" |

- Given any lookup failure, then the page sends no automatic retry and no refetch on focus, because failed lookups count
  towards the limit per IP address. "Try again" sends exactly one lookup.

### AC-3: Join with a nickname

- Given the form (label "Nickname", hint "Up to 24 characters", button "Join"), when I submit "Ada", then it sends
  `POST /api/live/join` with `{ code: "482913", nickname: "Ada" }`. On `201` or `200`, I go to `/live/:sessionId`, which
  replaces the history entry, so Back does not return to the form.
- Given a request is running, then the button reads "Joining..." and a second submit sends nothing.
- Negative: given a nickname `nicknameSchema` refuses, when I submit, then nothing is sent, focus is in the field, and
  its error is one of:
  - only white space or invisible characters: "Enter a nickname."
  - 25 or more code points: "Nickname must be at most 24 characters."
  - a control character inside: "Nickname cannot contain control characters."
- Negative: given the server refuses, then what I typed stays in the field where the form remains:

| Error | What I see |
| --- | --- |
| `nickname_taken` | Field error "Someone in this session already uses this nickname. Choose another." |
| `joining_locked`, `session_full` | The AC-2 message as a form alert; the form stays |
| `participant_removed` | Heading "You were removed from this session" replaces the form |
| `session_not_found` | The "No session with this code" screen of AC-2 |
| `validation_failed` | Field error "Check your nickname." |
| `rate_limited` | Form alert "Too many attempts. Wait a minute and try again." |
| Network failure or other | Form alert "Something went wrong. Try again." |

### AC-4: Return to a session already joined

- Given a successful join, then the browser stores a marker for that session id with its join code in `localStorage`
  (no nickname and no token).
- Given a marker for the session the lookup returned, when I open `/j/482913`, then I go straight to `/live/:sessionId`
  without the form, even when joining is locked or the session is full.
- Negative: given a marker but no valid cookie, when the handshake answers `unauthorized`, then the marker is deleted and
  I return to `/j/<code>` with the notice "Join again with another nickname. Your earlier one stays reserved." above
  the form. There is no redirect loop. I join as a new participant: my earlier answers stay with the old seat, and the
  old nickname gives the `nickname_taken` error of AC-3.
- Negative: given no marker for the session (first visit to `/live/:sessionId`), when the handshake answers
  `unauthorized`, or the id in the URL is not a UUID, then I see "You have not joined this session" and a link "Enter a
  code" to `/join`.
- Negative: given `localStorage` is unavailable, when I open the link again, then I see the form; joining still works, and
  the server's `200` returns me to my seat.

### AC-5: Live connection (`useLiveSession`)

- Given `useLiveSession(role, sessionId)`, when a page mounts, then it opens one socket to the same origin, namespace
  `/live`, with `auth: { sessionId, role }`; when the page unmounts, the socket is closed and no listener remains.
- Given a `state`, when it arrives, then it is parsed with the role's view schema and exposed to the page.
- Given a `state` whose `seq` is lower than the last one applied, then it is ignored. An equal `seq` is applied, because
  a reconnect without a change sends the same number.
- Given `participants`, `counts`, `results`, `feedback`, `removed` or `ended`, when it arrives for a role that receives
  it, then it is parsed with its schema and exposed. `results` and `feedback` are kept per `slideId`.
- Negative: given a payload that fails its schema, then it is ignored and the last valid state stays. If it was a `state`,
  the page also shows "This page is out of date. Reload it to continue." with a "Reload" button.

### AC-6: Reconnect

- Given a connected page, when the connection drops for any reason other than `removed` or `ended`, including a
  disconnect by the server, then the banner "Reconnecting..." appears, the last screen stays visible, and it keeps trying
  until it succeeds. The wait between attempts grows to at most 5 seconds and is randomized.
- Given the connection returns, when the first `state` arrives, then the banner disappears and I see the current slide,
  phase and my answer (`me.response`) without reloading.
- Given the page becomes visible or the browser comes online while disconnected, then it tries at once.
- Given the page was hidden for 30 seconds or more, when it becomes visible, then it opens a fresh connection even if the
  old one looks alive.
- Given no `state` has arrived yet, then the page shows "Connecting to the session...", plus the banner after a failed
  attempt.
- Negative: given `connect_error` with `unauthorized`, `session_ended` or `participant_removed`, then it stops trying and
  shows the screen of AC-4 or AC-12. Any other connection error counts as a drop.

### AC-7: Answers and commands

- Given an open slide, when a view calls `respond(payload)`, then the hook emits `respond` with the current `slideId` and
  waits up to 5 seconds for the ack. After a timeout it sends the same answer once more.
- Given `{ ok: true }`, then the payload is exposed as my answer until a later `state` replaces it, because the ack
  carries no data.
- Given the second attempt answers `already_answered`, then it counts as accepted: the first attempt was stored.
- Given `emitControl(command)` (used by #40), then it emits once with a 5-second limit and is never repeated
  automatically, because a repeated `next` would skip a slide.
- Negative: given the socket is disconnected, when either is called, then nothing is sent or queued and the result is
  `not_connected`.
- Given an answer alert is shown, then it disappears when I send another answer or the slide changes. It has no dismiss
  button and no timeout, and it stays when only the phase changes.
- Negative: given a refused or lost answer, then my previous answer stays and an alert shows:

| Outcome | Message |
| --- | --- |
| `answers_closed` | "Answers are closed, so this answer was not counted." |
| `not_current_slide` | "The host moved on, so this answer was not counted." |
| `already_answered` (first attempt) | "You already answered this slide." |
| `invalid_response` | "This answer is not valid. Check it and try again." |
| `rate_limited` | "Too many attempts. Wait a moment and try again." |
| Two timeouts, `not_connected` or any other code | "Your answer was not sent. Try again." |

### AC-8: Live view registry and `content` views

- Given `defineSlideLiveViews({ type, BigScreen, Audience, Presenter, title? })`, when the app starts, then the registry
  holds one module per shared slide type. `title(config)` returns a short text for announcements and headings.
- Given a slide, when a page renders its view, then `Presenter` receives `config`, `phase` and `results`, and `BigScreen`
  receives `config`, `image`, `phase` and `results`; `results` is for the current slide, `null` when there are none. The
  props of `Audience` are in AC-10.
- Negative: given a shared type without a module, two modules for one type, or a module for an unknown type, when the
  registry is created, then it throws an error naming the type.
- Given a `content` slide on a phone, then `Audience` shows the card "Look at the screen" and the title as a heading.
  With an empty title, only "Look at the screen" shows. It never shows body text or an image.
- Given a `content` slide, then `BigScreen` shows title, body and image with its `alt` (empty `alt` when decorative).
  Texts are trimmed, line breaks in the body are kept, and an empty or missing part is left out.
- Given a `content` slide, then `Presenter` shows the title and body as text; with neither, it shows "Empty slide".
- Negative: given a slide whose type the app does not know (a newer server), when `state` arrives, then the page shows the
  "This page is out of date" message and "Reload" button of AC-5, and does not crash.

### AC-9: Lobby and slides (`/live/:sessionId`)

- Given `status: 'lobby'`, then I see the presentation title as the `h1`, "You're in", "Your nickname: Ada" and "Waiting
  for the host to start."
- Given the host starts or moves, when `state` arrives, then the slide's `Audience` view replaces the previous screen in
  the same update, without a reload.
- Given `blank` or `bannerVisible` changes, then nothing changes on my phone: they concern the big screen only.
- Given `joinLocked` becomes true while I am in, then nothing changes for me.
- Negative: given a nickname or title containing markup, then it is shown as plain text.

### AC-10: Answer states, results and feedback

Tested with a fixture slide type that accepts answers, since `content` does not.

| `phase` | My answer | What the page adds to the `Audience` view |
| --- | --- | --- |
| `idle` | Any | Nothing |
| `open` | None | Nothing; the view accepts input |
| `open` | Present | "Answer received" |
| `closed` | None | "Answers are closed" |
| `closed` | Present | "Answers are closed" and "Answer received" |
| `results` | Any | "Results are in" |

- Given an `Audience` view, then it receives `config`, `image`, `phase`, my answer, `respond`, whether an answer is being
  sent, and the current slide's `results` and `feedback` (`null` when there are none).
- Given `phase: 'results'`, when `feedback` or `results` for the current slide is known, then the view receives it. In any
  other phase it receives `null`.
- Negative: given `feedback` or `results` for another slide, then it is not shown on the current slide.
- Negative: given `phase` is not `open`, when a view calls `respond`, then nothing is sent and the `answers_closed`
  message shows.

### AC-11: Countdown

- Given `phase: 'open'` and a `deadline`, then the countdown shows "Time left" with the time as `m:ss`, rounded up to
  whole seconds ("1:05", "0:09").
- Given a phone whose clock is wrong, then the time is still right: it is `deadline - serverNow` minus the time elapsed
  since that `state` arrived.
- Given the countdown reaches 10 and 5 seconds, then a screen reader hears "10 seconds left" and "5 seconds left"
  politely, once each. At 0, "Time is up" is shown and announced once.
- Given I arrive with fewer than 10 seconds left, then "{n} seconds left" is announced once on arrival.
- Given 0 is reached before the `closed` state arrives, then the time stays at "0:00" and never goes negative.
- Given a page turns the countdown's announcements off (the big screen of #41), then it shows the same time and "Time is
  up" but announces nothing. They are on by default, as on phones.
- Negative: given `deadline` is `null` or `phase` is not `open`, then no countdown shows.

### AC-12: Removed and ended

- Given a `removed` event or `connect_error` `participant_removed`, then the whole session screen is replaced by the
  heading "You were removed from this session", and the page does not reconnect.
- Given an `ended` event with any reason, or `connect_error` `session_ended`, then it is replaced by the heading "This
  session has ended" and a link "Join another session" to `/join`; the marker is deleted and the page does not reconnect.
- Given the host restores me, when I open the link or reload the page, then I am back in my seat.
- Negative: given the disconnect that follows `removed` or `ended`, then no "Reconnecting..." banner appears.

### AC-13: Announcements

- Given a screen reader, when the slide changes, then one polite live region says "Slide 2 of 8: Welcome", or "Slide 2 of
  8" without a title. Focus does not move.
- Given the phase of the current slide changes, then it says "Answers are open", "Answers are closed" or "Results are in".
  A new slide that opens with answers says both in one message: "Slide 2 of 8: Welcome. Answers are open", or "Slide 2 of
  8. Answers are open" without a title.
- Given the connection drops and returns, then it says "Reconnecting..." and "Connected again".
- Given the session screen is replaced (AC-12), then focus moves to the new heading.
- Negative: given a `state` with the same slide and phase, for example after a reconnect, then the slide and phase are not
  announced again. The ticking countdown is never in the live region.

### AC-14: Small screens, accessibility and texts

- Given a viewport 320 CSS px wide, when I use `/join`, `/j/:code` and every state of `/live/:sessionId`, then there is no
  horizontal scrolling with a 24-character nickname, a 120-character presentation title and a 150-character `content`
  slide title (`CONTENT_TITLE_MAX_LENGTH`), all without spaces.
- Given any button, field or stand-alone link on these pages, then its target is at least 44 by 44 CSS px.
- Given the keyboard only, then every action is reachable, focus is visible, and Enter submits both forms.
- Given each page state, when axe-core runs, then it reports no violations, including color contrast in the light and
  dark themes, and the page has exactly one `h1`.
- Negative: given the pseudo-language test, when it renders these pages, then no untranslated text appears.

### AC-15: Development setup

- Given `npm run dev`, when the web app connects to `/socket.io`, then Vite proxies it to the server port, including the
  WebSocket upgrade. `/api` is proxied as before.
- Negative: given an empty `PORT`, then both use port 3300.

## UI Decision Matrix

| Value | Empty or `null` | Shown as |
| --- | --- | --- |
| `slide` | `null` (lobby) | Lobby screen |
| `slide.config.title` | `''` | Heading left out |
| `slide.image` | `null` | Nothing |
| `me.response` | `null` | Unanswered |
| `deadline` | `null` | No countdown |
| `results`, `feedback` | Not received | `null` passed to the view |

## BDD Scenarios

```gherkin
Feature: Join a session from a phone

  Scenario Outline: Submit a code
    Given I am on "/join"
    When I submit "<input>"
    Then <outcome>

    Examples:
      | input   | outcome                                           |
      | 482 913 | I am on "/j/482913"                               |
      | 48291   | I see the alert "Enter the 6-digit session code." |
      | 482-913 | I see the alert "Enter the 6-digit session code." |

  Scenario: Unknown code
    Given the lookup of "482913" answers 404 session_not_found
    When I open "/j/482913"
    Then I see "No session with this code"
    And only one lookup was sent

  Scenario: Locked session
    Given the lookup answers joinable false with reason "locked"
    When I open "/j/482913"
    Then I see that the host has locked joining
    And there is no nickname form

  Scenario: Join with a nickname
    Given "/j/482913" shows the title "Team kick-off"
    When I submit the nickname "Ada"
    Then the join request has code "482913" and nickname "Ada"
    And I am on "/live/<sessionId>"

  Scenario Outline: Join refused
    Given the join request answers "<code>"
    When I submit the nickname "Ada"
    Then I see "<message>"

    Examples:
      | code                | message                                                                          |
      | nickname_taken      | Someone in this session already uses this nickname. Choose another.              |
      | joining_locked      | The host has locked joining. Ask the host to unlock it, then try again.          |
      | session_full        | This session is full.                                                            |
      | participant_removed | You were removed from this session                                               |

  Scenario: Nickname too long
    When I submit a nickname of 25 code points
    Then I see "Nickname must be at most 24 characters."
    And no join request was sent

  Scenario: Return through the link
    Given I joined this session from this browser
    When I open "/j/482913" again
    Then I am on "/live/<sessionId>" without entering a nickname

  Scenario: Marker without a valid cookie
    Given this browser has a marker for the session
    And the handshake answers "unauthorized"
    When I open "/live/<sessionId>"
    Then I am on "/j/482913" and see "Join again with another nickname. Your earlier one stays reserved."
    And the marker is gone
```

```gherkin
Feature: Follow a session on a phone

  Scenario: Lobby
    When a lobby state arrives for "Ada"
    Then I see "You're in" and "Your nickname: Ada"

  Scenario: Host moves to a slide
    Given I am in the lobby
    When a state arrives with the content slide "Welcome" as slide 1 of 3
    Then I see "Look at the screen" and "Welcome"
    And the live region says "Slide 1 of 3: Welcome"

  Scenario Outline: Order of states
    Given the last applied state has seq 13
    When a state with seq <seq> arrives
    Then it is <outcome>

    Examples:
      | seq | outcome |
      | 12  | ignored |
      | 13  | applied |
      | 14  | applied |

  Scenario: Invalid state
    Given I see slide 1
    When a state arrives that fails its schema
    Then slide 1 stays visible
    And I see "This page is out of date. Reload it to continue."

  Scenario: Connection drops and returns
    Given I answered the current slide
    When the connection drops
    Then I see "Reconnecting..."
    When it returns and a state with my answer arrives
    Then the banner is gone
    And my answer is shown

  Scenario: Lost ack of a stored answer
    Given the first answer attempt times out
    When the second attempt answers "already_answered"
    Then I see "Answer received"

  Scenario: Answer after closing
    When my answer is refused with "answers_closed"
    Then I see "Answers are closed, so this answer was not counted."

  Scenario: Host command is not repeated
    When a "next" command gets no ack for 5 seconds
    Then the command was sent once
    And the result is a timeout

  Scenario: Feedback of another slide
    Given the current slide is in phase "results"
    When feedback for another slide arrives
    Then it is not shown

  Scenario: Countdown on a phone with a wrong clock
    Given the phone's clock is 5 minutes ahead
    When an open state arrives with a deadline 20 seconds after serverNow
    Then the countdown shows "0:20"
    And after 10 seconds the live region says "10 seconds left"

  Scenario: Countdown with announcements off
    Given a countdown with announcements turned off
    When it runs from 11 seconds to 0
    Then it shows "Time is up"
    And nothing is announced

  Scenario: No countdown without a deadline
    When an open state arrives with deadline null
    Then no countdown is shown

  Scenario: Removed by the host
    When the removed event arrives
    Then I see "You were removed from this session"
    And no reconnect is attempted

  Scenario: Session ends while I am offline
    Given the connection dropped
    When the reconnect answers "session_ended"
    Then I see "This session has ended"

  Scenario: Same state after a reconnect
    Given slide 1 was announced
    When the same slide and phase arrive again
    Then slide 1 is not announced again

  Scenario: Slide type without live views
    Given a shared slide type without a live view module
    When the registry is created
    Then it throws an error naming the type

  Scenario: Markup in a nickname
    When a lobby state arrives for the nickname "<b>Ada</b>"
    Then I see the text "<b>Ada</b>" and no bold element

  Scenario: Not joined
    Given this browser has no marker for the session
    And the handshake answers "unauthorized"
    When I open "/live/<sessionId>"
    Then I see "You have not joined this session"
    And the link "Enter a code" goes to "/join"

  Scenario: No untranslated text
    Given the pseudo-language is active
    When each state of "/join", "/j/:code" and "/live/:sessionId" is shown
    Then no untranslated text appears

  Scenario: Narrow phone
    Given a viewport 320 px wide and a 24-character nickname without spaces
    When I am in the lobby
    Then the page does not scroll horizontally

  Scenario: Development proxy
    Given PORT is empty
    When the Vite config is created
    Then "/api" and "/socket.io" go to port 3300
    And "/socket.io" also proxies the WebSocket upgrade

  Scenario: Server temporarily unavailable
    Given I see slide 1
    When the connection drops and the next handshake answers "unavailable"
    Then I see "Reconnecting..." and slide 1
    And the next attempt uses a new connection
    And the marker is kept

  Scenario: Answer while disconnected
    Given the connection dropped
    When a view sends an answer
    Then nothing is sent
    And I see "Your answer was not sent. Try again."

  Scenario: Results after a reload
    Given the current slide is in phase "results"
    When a state, my feedback and the shared results arrive on a new connection
    Then the view receives that feedback and those results

  Scenario: Content slide without a title on a phone
    When a state arrives with a content slide with an empty title and an image
    Then I see only "Look at the screen"
    And the live region says "Slide 1 of 3"

  Scenario: Unknown slide type
    When a state arrives with the slide type "from-the-future"
    Then I see "This page is out of date. Reload it to continue."

  Scenario: Keyboard only
    Given "/j/482913" shows the nickname form
    When I type "Ada" in the field and press Enter
    Then one join request is sent
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | No server or shared code changes |
| **Unit Tests (Frontend)** | Required | All AC, with mocked `fetch` and socket |
| **API Integration Tests** | Not Applicable | No new route; the server side is tested in #34 to #38 |
| **E2E / Playwright Tests** | Required | Updated `/join` journeys; `/j/:code` states with mocked routes; layout, contrast and keyboard, including `/live/:sessionId` |
| **Accessibility (WCAG 2.1 AA)** | Required | Unit: axe-core per state, live region, focus, one `h1`. E2E: contrast, keyboard, target size |
| **Translations / i18n** | Required | Unit: add the new pages and states to `pseudo.test.tsx` |
| **Role-Based / Authorization** | Required | Unit: `unauthorized`, `participant_removed` and `session_ended`. There are no roles to test |
| **Security (OWASP)** | Required | Unit: names shown as text, only session id and code stored, every payload parsed |

### Frontend unit tests

- **What**: the hook (`seq`, drops, visibility, acks, cleanup), registry, countdown, each page state and message, and the
  Vite proxy.
- **Why**: AC-1 to AC-13 and AC-15; #40 and #41 build on the hook, registry and countdown.
- **Watch out for**:
  - The server accepts one `/live` handshake per connection and leaves a refused connection open. A retry on that
    connection answers `unauthorized`, which would delete the marker. Every attempt after a `connect_error` from the
    server needs a new connection, not `socket.connect()` on the same one.
  - `socket.io-client` does not reconnect by itself after a refused handshake or a disconnect by the server.
  - React StrictMode mounts twice: assert that one open socket remains.
  - The app's `QueryClient` has default options: set `retry: false` and turn off the refetches for the lookup.
  - A mocked `fetch` accepts a wrong URL: compare paths and events with the Contract Check.
  - `nicknameSchema` gives English messages, not codes, and can report several at once.
  - `JoinPage.test.tsx` refuses "123 456" and expects no navigation, and `vite.config.test.ts` compares the whole proxy
    object: both change. Use fake timers, never sleeps.

### E2E

- **What**: `/join` to `/j/:code`; the `/j/:code` states (form, unknown code, locked, full, field error, removed) with
  `/api/live/*` mocked by `page.route`; the lobby, slide, removed and ended screens of `/live/:sessionId` on the real
  server. For each: axe-core with contrast in both themes, no horizontal scroll at 320 px, 44 px targets. Both forms by
  keyboard only.
- **Why**: AC-1, AC-2, AC-3, AC-14. jsdom has no layout or contrast.
- **Watch out for**: in `journeys.spec.ts`, "visitor rejects a code with an inner space" and the " 123456 " step contradict
  AC-1 and must change. The lobby and ended screens need only the HTTP routes; a slide and a removal need a host socket
  from the test, so `e2e` would need `socket.io-client`. Journeys with several participants stay in #42.

### Accessibility and i18n

- **What**: announcement texts and counts, focus after removal or end, axe-core and pseudo-language per state.
- **Why**: AC-11, AC-13, AC-14.
- **Watch out for**: the live region must exist before its text changes; the countdown digits stay outside it.

### Authorization and security

- **What**: refused handshakes stop reconnecting; no redirect loop; markup in names; content of the marker.
- **Why**: AC-4, AC-6, AC-9, AC-12.
- **Watch out for**: isolate nicknames with `<bdi>`, since they may hold direction-changing characters.

## Assumptions

- **ASSUMPTION-1** (gap: several nickname errors at once): the order is "Enter a nickname.", then too long, then control
  characters.
- **ASSUMPTION-2** (gap: white space in the `/j/:code` URL): a code is malformed when `joinCodeSchema` refuses it;
  otherwise the lookup uses the cleaned code.
- **ASSUMPTION-3** (gap: lost cookie while the session is locked or full): `/j/<code>` shows the notice of AC-4 above the
  AC-2 message, because there is no form.
- **ASSUMPTION-4** (gap: `h1` outside the lobby): while a slide shows, the presentation title stays the `h1` (it may be
  visually hidden) and the slide title is a lower heading. Loading and error screens also have one `h1`.
- **ASSUMPTION-5** (gap: first `state` after opening the page): a slide already showing is announced like a slide change.
- **ASSUMPTION-6** (gap: overlapping countdown announcements): arriving with exactly 5 seconds left announces it once, and
  "{n} seconds left" is used literally, also for 1.
- **ASSUMPTION-7** (gap: disconnected and phase not `open` at once): `not_connected` wins.
- **ASSUMPTION-8** (gap: end of the "out of date" message): it goes away when a later valid `state` of a known type
  arrives.
- **ASSUMPTION-9** (gap: page frame): the pages keep the app header with the theme button and "Sign in".
- **ASSUMPTION-10** (gap: test level for `/live/:sessionId` layout): checked here on the real server, which now has the live
  routes, because AC-14 covers every state of that page. The plan's test strategy only names the join pages.

## Open Questions

None.

## Discovered Requirements

None.
