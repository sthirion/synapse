# Requirements: 36 — Real-time connection and host controls

Mode: Approved AC (`/story start --auto`). Scope: backend. Tracker verdict: **Not needed**.

The acceptance criteria below are copied verbatim from `context.md`. Everything after them is derived from the criteria
and the current code. Where a derived section and a criterion differ, the criterion wins.

## Requirements

| ID | The system shall | Actor | Priority | AC |
| --- | --- | --- | --- | --- |
| REQ-LIVE-001 | serve HTTP and Socket.IO (`/live`) from one server and port, and stop both cleanly | Operator | Must | AC-1 |
| REQ-LIVE-002 | refuse connections by the origin rules before any namespace check | Any client | Must | AC-2 |
| REQ-LIVE-003 | authenticate each socket for its role, and check again just before it joins its room | Host, participant, display | Must | AC-3, AC-4 |
| REQ-LIVE-004 | send each role only its own strict view | Host, participant, display | Must | AC-5 |
| REQ-LIVE-005 | let only the authorized host control the session, checked on every command | Host | Must | AC-6 |
| REQ-LIVE-006 | apply, number, store and broadcast each change in a fixed order, or not at all | Host, server timer | Must | AC-7 |
| REQ-LIVE-007 | run start, navigation, phases and time limits as one state machine | Host, server timer | Must | AC-8, AC-9, AC-10 |
| REQ-LIVE-008 | let the host lock joining, toggle banner and blank, and remove and restore participants | Host | Must | AC-11 |
| REQ-LIVE-009 | keep hosts and displays up to date with a throttled participant list | Host, display | Must | AC-12 |
| REQ-LIVE-010 | end sessions and disconnect clients on end, link replacement and deletion | Host, workspace owner, account holder | Must | AC-13, AC-14, AC-15 |
| REQ-LIVE-011 | limit messages per socket and message size | Any client | Must | AC-16 |
| REQ-LIVE-012 | contain failures and keep private data out of logs and errors | Operator | Must | AC-17 |

## Acceptance Criteria

"Host" is the user in `host_user_id`. "Everyone" means every connected socket of the session.

### AC-1: One server for HTTP and sockets

- Given the server started with `startServer`, when Socket.IO is attached, then `/api/health`, the workspace routes and the
  web pages answer as before, and `/socket.io/` is handled by Socket.IO on the same port.
- Given the socket server, when it is configured, then it uses namespace `/live`, `maxHttpBufferSize` 16,384,
  `perMessageDeflate: false`, no CORS, no `connectionStateRecovery`, and does not serve the client script.
- Given running slide timers, when the server closes, then they are cleared and nothing uses the closed database.
- Negative: given a client that connects to any namespace other than `/live`, when it connects, then it gets
  `connect_error`.

### AC-2: Origin

- Given a new connection, when it arrives, then the server decides on its headers before any namespace check:

| `Origin` | Transport | Result |
| --- | --- | --- |
| Equals `PUBLIC_ORIGIN` | Any | Continue |
| Any other value, including `null` | Long polling | HTTP `403`, no connection |
| Any other value, including `null` | WebSocket | Upgrade refused (the library answers HTTP `400`), no connection |
| Missing | WebSocket | Upgrade refused (HTTP `400`), no connection |
| Missing | Long polling, `Sec-Fetch-Site` missing or `same-origin` | Continue |
| Missing | Long polling, any other `Sec-Fetch-Site` | HTTP `403`, no connection |

- Note: browsers send no `Origin` on a same-origin `GET`, which is how a long-polling connection starts. Refusing it would
  break the fallback.

### AC-3: Handshake per role

- Given a valid handshake, when a socket connects, then it joins the room of its role (`<sessionId>:hosts`, `:display` or
  `:participants`) and receives one `state` with the current `seq`, which does not change. Hosts and displays also receive
  `participants` at once; this message goes to that socket only and is outside the 250 ms limit of AC-12.
- Given several problems, when a client connects, then the first match answers with `connect_error`, whose `message` is
  exactly the code:

| Order | Condition | Message |
| --- | --- | --- |
| 1 | `auth` fails `liveHandshake`, or the session is unknown | `unauthorized` |
| 2 | Host: not signed in, not the session's host, not a member, or role lacks `session.run` | `unauthorized` |
| 2 | Participant: no `synapse_p_<sessionId>` cookie, or it matches no participant of this session | `unauthorized` |
| 2 | Display: no `synapse_d_<sessionId>` cookie, or it is not the current link's token | `unauthorized` |
| 3 | The session has ended | `session_ended` |
| 4 | Participant: status is `removed` | `participant_removed` |

- Given one person with several tabs or devices, when each connects, then all stay connected and get the same events.
- Given 500 participants behind one IP address, when they connect within a minute, then none is refused for the number of
  connections. This story tests it with 50 connections from one address; #43 verifies 500.
- Negative: given a valid cookie for another role or session, when it is used, then the answer is `unauthorized`.
- Negative: given an unexpected error, or an active session that `SessionManager` does not hold, when a client connects,
  then the message is `unavailable`, which clients treat as a dropped connection.

### AC-4: Changes during the handshake

- Given the checks of AC-3 passed, when the socket is about to join its room, then session status, participant status and
  display token are checked again, with no `await` before joining.
- Negative: given the session ended or the participant was removed in between, when the socket connects, then it gets
  `ended` or `removed`, no `state`, and is disconnected. With a replaced display link it is disconnected.

### AC-5: Role views

- Given any role, when `state` is sent, then it passes that role's strict schema of #34 and is built in `views.ts` only.
- Given the current slide, when the view is built, then `slide.config` is the full config for hosts, the
  `displayConfig(config, phase)` value for displays and the `audienceConfig(config, phase)` value for participants.
  `slide.image.url` comes from `liveImageUrl`.
- Given a host view, when there is a next slide, then `nextSlide.title` is the trimmed `config.title` when that is a
  non-empty string, otherwise `null`. On the last slide `nextSlide` is `null`.
- Given a participant view, when it is built, then `me` has that participant's own id and nickname; `me.response` is `null`
  until #37.
- Negative: given a fixture slide whose config holds a secret that `audienceConfig` and `displayConfig` leave out, when
  participants and displays receive `state` in every phase, then the secret, the notes and the next slide are nowhere in
  the payload, and participants do not get the join code.

### AC-6: Who may control

- Given a `control` message, when it arrives, then the first match in this order answers, and a refused command changes
  nothing:

| Order | Condition | Ack |
| --- | --- | --- |
| 1 | Over the message limit (AC-16) | `rate_limited` |
| 2 | Socket role is not `host` | `forbidden` |
| 3 | Payload fails `controlCommand` | `invalid_command` |
| 4 | The user is no longer the host, no longer holds `session.run`, or the sign-in session no longer exists or has expired | `forbidden`, then this socket is disconnected |
| 5 | The session has ended | `session_ended` |
| 6 | The command is not allowed now (AC-8 to AC-11) | `invalid_command` |
| 7 | None of these | `{ ok: true }` |

- Given the checks and the change, when a command runs, then there is no `await` from check 4 to the stored change.
- Given a refused participant or display socket (row 2), when it gets the ack, then it stays connected.
- Given a command without an ack callback, when it arrives, then it runs the same way and no result is sent.

### AC-7: Order of a change

- Given a command that changes the state, when it runs, then in this order: `seq` goes up by exactly 1, the views for all
  connected sockets are built, the state is written to the database, everyone gets the new `state` for their role, and the sender gets `{ ok: true }`. All views of
  one change have the same `seq` and `serverNow`.
- Given a command that is allowed but changes nothing ("no effect" below), when it runs, then the ack is `{ ok: true }`,
  `seq` stays the same and nothing is written or sent. A second tap or a second host device therefore gives no error.
- Given `removeParticipant`, `restoreParticipant` and `end`, when they run, then `seq` does not change and no `state` is
  sent: they send the events of AC-11 to AC-13, also only after the write.
- Negative: given building a view or the write fails, when any command runs, then memory and database stay as they were,
  nothing is sent, no ack is sent (the client times out), and the error is logged. The host stays on the current slide and
  can use `goTo` to pass a slide whose view cannot be built. In the lobby this is not possible: if slide 0 cannot be built,
  `start` fails every time and the host can only end the session, which is accepted. A write that fails because the
  session row no longer exists follows AC-15 instead.

### AC-8: Start and navigate

- Given a command, when it runs, then:

| Command | Lobby | Live |
| --- | --- | --- |
| `start` | Status `live`, slide 0; session row and state in one transaction | No effect |
| `next` | `invalid_command` | Next slide; no effect on the last slide |
| `prev` | `invalid_command` | Previous slide; no effect on slide 0 |
| `goTo` | `invalid_command` | That slide; no effect for the current one; `invalid_command` when `index` is not below the slide count |

- Given a slide entered for the first time, when it becomes current, then its phase is `open` if its type accepts answers,
  otherwise `idle`.
- Given a slide visited before, when it becomes current, then its last phase and deadline are restored from `slideStates`.
- Given the host leaves a slide, when the state is stored, then `slideStates` holds its phase and deadline, and never an
  entry for the current slide.

### AC-9: Phases

- Given a command, when it runs, then:

| Command | `idle` or lobby | `open` | `closed` | `results` |
| --- | --- | --- | --- | --- |
| `closeAnswers` | `invalid_command` | `closed` | No effect | No effect |
| `revealResults` | `invalid_command` | `results` | `results` | No effect |

- Given a phase other than `open`, when `state` is sent, then `deadline` is `null`.
- Given a slide in `results`, when the host leaves it and returns, then its phase is `results`.

### AC-10: Time limit

- Given a type whose `timeLimitMs` returns a number, when its slide is entered for the first time, then `deadline` is
  `serverNow` plus that number; with `null` there is no deadline.
- Given an open slide, when its deadline passes, then the phase becomes `closed` as one change (AC-7), without a command.
- Given the host leaves an open slide with a deadline, when the time runs on, then the deadline does not move. Returning
  before it gives `open` with the same deadline; returning after it gives `closed`, in one change.
- Negative: given building a view or the write fails when a deadline passes, when the server handles it, then it logs the
  error and tries again every second until it succeeds or the host changes the phase, moves or ends the session. Until
  then `state` still shows `open`, but the slide counts as closed: answers after the deadline are refused (#37).
- Negative: given `closeAnswers`, `revealResults`, a move or the end happened first, when the old deadline passes, then
  nothing changes.

### AC-11: Join lock, banner, blank, remove and restore

- Given the lobby or live, when the host sends `setJoinLocked`, `setBanner` or `setBlank` with a new value, then
  `joinLocked`, `bannerVisible` or `blank` changes in `state` for every role; with the current value it has no effect.
  Moving to another slide does not change these three.
- Given `joinLocked` was set, when a new person looks up the code or joins over HTTP, then they get the locked answers of
  #35; after unlocking they can join.
- Given an active participant, when the host sends `removeParticipant`, then the row gets `status` `removed` and
  `removed_at`, every socket of that participant gets `removed` and is disconnected, and hosts and displays get the new
  list. `seq` does not change.
- Given a removed participant, when the host sends `restoreParticipant`, then the row is `active` with `removed_at` null,
  the list is updated, and their browser can connect again. This works even when the session is full or locked.
- Given a participant already removed or already active, when the same command is sent, then it has no effect.
- Negative: given an id that is unknown or of another session, when either command is sent, then the ack is
  `invalid_command`.

### AC-12: Participant list

- Given a new join over HTTP (`201`), a removal or a restore, when it is stored, then hosts and displays get
  `participants` within 250 ms, at most once per 250 ms per session, and the last one sent has the final list.
- Given the list, when it is sent, then hosts get every participant with `id`, `nickname` and `status`, and displays get
  active nicknames only. Both are ordered by `joined_at`, then `id`. `count` is the number of active participants,
  connected or not. An empty session gives `{ "count": 0, "list": [] }`.
- Negative: given a repeated join (`200`), a refused join, or a phone that drops or reconnects, when it happens, then no
  `participants` is sent to the others. Participant sockets never receive this event.

### AC-13: End

- Given the lobby or live, when the host sends `end`, then the session is stored as ended as in #35 AC-6 (`ended_at`,
  `ended_reason` `host`, no `join_code`), the host gets `{ ok: true }`, everyone gets `ended` `{ "reason": "host" }` and is
  disconnected, timers are cleared and `SessionManager` no longer holds the session. `ended` replaces `state` here.
- Given the host ends the session over HTTP, when the response is `200`, then everyone gets the same `ended` and is
  disconnected.
- Given the ended session, when a client reconnects with its valid credential, then it gets `session_ended`.
- Negative: given a session already ended, when it is ended again over HTTP, then no socket event is sent.

### AC-14: New display link

- Given displays connected with the current link, when the host creates a new link, then those sockets are disconnected at
  once, and their next handshake gets `unauthorized`. Hosts and participants stay connected.
- Negative: given the request for a new link is refused, when it is answered, then the displays stay connected.

### AC-15: Workspace or account deleted during a session

- Given active sessions in a workspace, when the workspace is deleted, then everyone in them gets `ended` with reason `host`
  and is disconnected, and `SessionManager` no longer holds them.
- Given a user who hosts active sessions, when their account is deleted, then all those sessions end the same way. A session
  in a workspace that remains is stored as ended.
- Given a session row that no longer exists, when the server writes its state, then that session ends in memory the same way
  and the server keeps running.
- Negative: given a deletion that is refused, when it is answered, then the sessions keep running.

### AC-16: Message limits

- Given any socket, when it sends more than 20 messages in a rolling second, then each message above the limit is not
  processed and gets the ack `rate_limited`. Refused messages do not count, so it can send again within a second.
- Given one limited socket, when another socket sends, also of the same person, then it is not limited.
- Given an event name that is not known, when it arrives, then it counts towards the limit, is otherwise ignored, and a debug
  line is logged without its name or payload. `respond` is such an event until #37.
- Negative: given a message over 16,384 bytes, when it arrives, then that connection is closed and other clients are not
  affected.

### AC-17: Failures and logs

- Given an unexpected error while handling one message or timer, when it happens, then it is logged, the process keeps
  running, and other sessions work as before.
- Given connections, commands and endings, when they are logged, then lines hold only event, role, command name, session,
  participant and user ids, and the result.
- Negative: given any log line of this story, when it is read, then it has no nickname, title, join code, token, cookie, IP
  address, user agent or slide content. No error sent to a client has internal text.

## Contract Reference

Schemas live in `packages/shared/src/live/` (`socket.ts`, `views.ts`, `events.ts`, `stored.ts`). Two of them do not yet
allow what the criteria require, and this story changes them:

| Schema | Today | Needed | Driver |
| --- | --- | --- | --- |
| `hostStateView.nextSlide.title` | `z.string()` | `z.string().nullable()` | AC-5: `null` when the title is missing or blank |
| `liveConnectErrorCode` | `unauthorized`, `session_ended`, `participant_removed` | also `unavailable` | AC-3 |

Handshake, command and acks:

```json
{ "auth": { "sessionId": "6f1c1c0e-6f0b-4a53-9d3c-0b7f3a1f2a10", "role": "host" } }
```

```json
{ "cmd": "goTo", "index": 2 }
```

```json
{ "ok": false, "error": "invalid_command" }
```

Participant `state` on a live `content` slide:

```json
{
  "seq": 3,
  "serverNow": 1798146000000,
  "status": "live",
  "title": "Team day",
  "slideIndex": 1,
  "slideCount": 4,
  "phase": "idle",
  "deadline": null,
  "joinLocked": false,
  "bannerVisible": true,
  "blank": false,
  "slide": {
    "id": "0d9b6a52-7a0e-4a0b-8a56-1f2f4d1f6c11",
    "type": "content",
    "config": { "title": "Welcome" },
    "image": null
  },
  "me": { "id": "b0a3f6de-52a5-4c0c-8f0b-6a7f0e2f9d21", "nickname": "Ada", "response": null }
}
```

`participants` for hosts, then for displays:

```json
{
  "count": 1,
  "list": [
    { "id": "b0a3f6de-52a5-4c0c-8f0b-6a7f0e2f9d21", "nickname": "Ada", "status": "active" },
    { "id": "c8b1c0a4-2f0e-4d35-9a55-7f1f0c9b3e02", "nickname": "Bob", "status": "removed" }
  ]
}
```

```json
{ "count": 1, "list": [{ "nickname": "Ada" }] }
```

`removed` carries `{}` and `ended` carries `{ "reason": "host" }`.

## BDD Acceptance Test Scenarios

```gherkin
Feature: Real-time connection and host controls

  # AC-1
  Scenario: HTTP and sockets share one port
    Given the server was started with startServer
    When a client requests /api/health and another connects to /live on the same port
    Then the health answer is 200 and the socket connects

  Scenario: Closing the server clears slide timers
    Given a live session on an open slide with a running deadline and a connected socket
    When the server closes and the deadline passes
    Then the close completes
    And no timer runs and no error about a closed database is logged

  Scenario: Another namespace is refused
    Given a client with the correct origin
    When it connects to a namespace other than /live
    Then it gets connect_error

  # AC-2
  Scenario Outline: The origin decides before the namespace
    Given a new <transport> connection with Origin <origin> and Sec-Fetch-Site <site>
    When it arrives
    Then the result is <result>

    Examples:
      | transport | origin        | site        | result       |
      | polling   | PUBLIC_ORIGIN | missing     | continue     |
      | websocket | PUBLIC_ORIGIN | missing     | continue     |
      | polling   | other         | missing     | HTTP 403     |
      | polling   | null          | same-origin | HTTP 403     |
      | websocket | other         | missing     | HTTP 400     |
      | websocket | null          | missing     | HTTP 400     |
      | websocket | missing       | same-origin | HTTP 400     |
      | polling   | missing       | missing     | continue     |
      | polling   | missing       | same-origin | continue     |
      | polling   | missing       | cross-site  | HTTP 403     |
      | polling   | missing       | same-site   | HTTP 403     |
      | polling   | missing       | none        | HTTP 403     |

  # AC-3
  Scenario Outline: A valid client receives its first state
    Given an active session and a client with a valid <role> credential
    When it connects to /live
    Then it receives exactly one state with the current seq
    And it <list> participants at once

    Examples:
      | role        | list             |
      | host        | receives         |
      | display     | receives         |
      | participant | does not receive |

  Scenario Outline: A refused handshake names only the code
    Given a client where <condition>
    When it connects to /live
    Then connect_error has the message <code>

    Examples:
      | condition                                              | code                |
      | auth has an extra field                                | unauthorized        |
      | the session id is unknown                              | unauthorized        |
      | the host is not signed in                              | unauthorized        |
      | a member with session.run is not the host              | unauthorized        |
      | the host's role was changed to viewer                  | unauthorized        |
      | a participant cookie belongs to another session        | unauthorized        |
      | a participant cookie is used with role display         | unauthorized        |
      | the display cookie holds a replaced token              | unauthorized        |
      | the credential is invalid and the session has ended    | unauthorized        |
      | the credential is valid and the session has ended      | session_ended       |
      | a removed participant and the session has ended        | session_ended       |
      | a removed participant and the session is active        | participant_removed |
      | the session is active but SessionManager lacks it      | unavailable         |
      | an unexpected error happens in the check               | unavailable         |

  Scenario: Many connections from one address
    Given 50 participants of one session behind one IP address
    When they connect within a minute
    Then all 50 receive state

  # AC-4
  Scenario: A client unchanged during its handshake joins
    Given a participant who passed the handshake checks
    When the second check finds the same session and participant status
    Then the socket joins its room and receives state

  Scenario Outline: A change between check and join
    Given a <role> who passed the handshake checks
    When <change> before the socket joins its room
    Then the socket gets <event>, gets no state and is disconnected

    Examples:
      | role        | change                       | event    |
      | host        | the session ends             | ended    |
      | participant | the participant is removed   | removed  |
      | display     | the display link is replaced | no event |

  # AC-5
  Scenario: Each role sees its own config
    Given a live content slide with a title, a body, notes and an image
    When state is sent
    Then hosts get the full config and notes, displays get title and body, participants get the title
    And every image url is /api/live/sessions/<sessionId>/images/<imageId>

  Scenario Outline: The host sees the next slide's title
    Given the next slide's config.title is <title>
    When the host view is built
    Then nextSlide.title is <result>

    Examples:
      | title      | result |
      | "  Quiz  " | "Quiz" |
      | "   "      | null   |
      | absent     | null   |
      | 42         | null   |

  Scenario: Secrets never reach phones or displays
    Given a fixture slide whose config holds a secret, with notes and a next slide
    When participants and displays receive state in the phases open, closed and results
    Then no payload holds the secret, the notes or the next slide
    And no participant payload holds the join code

  # AC-6
  Scenario: The host controls the session
    Given a connected host with a valid sign-in session
    When the host sends start with an ack callback
    Then the ack is ok true

  Scenario Outline: A refused command changes nothing
    Given a socket where <condition>
    When it sends <command>
    Then the ack error is <error>
    And the socket is <connection>
    And the state and the database are unchanged

    Examples:
      | condition                                | command         | error           | connection   |
      | the role is participant                  | next            | forbidden       | connected    |
      | the role is display                      | an invalid body | forbidden       | connected    |
      | the role is host                         | an unknown cmd  | invalid_command | connected    |
      | the host lost session.run                | next            | forbidden       | disconnected |
      | the host left the workspace              | next            | forbidden       | disconnected |
      | the host signed out                      | next            | forbidden       | disconnected |
      | the host's sign-in session has expired   | next            | forbidden       | disconnected |

  Scenario: A command without an ack callback
    Given a live session on slide 0 of 3
    When the host sends next without an ack callback
    Then everyone gets state with slide 1

  # AC-7
  Scenario: One change reaches everyone with one seq
    Given a host, a display and two participants connected at seq 4
    When the host sends next
    Then all receive state with seq 5 and the same serverNow
    And the stored state has seq 5

  Scenario: A command without effect sends nothing
    Given a live session on its last slide
    When the host sends next
    Then the ack is ok true
    And seq, the stored state and the clients are unchanged

  Scenario Outline: A failed change leaves no trace
    Given a live session where <failure>
    When the host sends next
    Then memory and database are unchanged, nobody receives an event and no ack is sent
    And the error is logged
    And a goTo to a slide that can be built succeeds once writes work

    Examples:
      | failure                                |
      | the next slide's view cannot be built  |
      | the database write fails               |

  # AC-8
  Scenario: Start and navigate
    Given a session in the lobby with 3 slides
    When the host sends start, next, prev and goTo 2
    Then the current slides are 0, 1, 0 and 2, with seq one higher each time
    And slideStates has entries for slides 0 and 1 only

  Scenario Outline: Navigation that is not allowed
    Given a session of 3 slides that is <status>
    When the host sends <command>
    Then the ack error is invalid_command

    Examples:
      | status | command |
      | lobby  | next    |
      | lobby  | prev    |
      | lobby  | goTo 0  |
      | live   | goTo 3  |

  # AC-9
  Scenario Outline: Phase commands
    Given the current slide is in phase <phase>
    When the host sends <command>
    Then the result is <result>

    Examples:
      | phase   | command       | result            |
      | open    | closeAnswers  | phase closed      |
      | closed  | closeAnswers  | no effect         |
      | results | closeAnswers  | no effect         |
      | idle    | closeAnswers  | invalid_command   |
      | open    | revealResults | phase results     |
      | closed  | revealResults | phase results     |
      | results | revealResults | no effect         |
      | idle    | revealResults | invalid_command   |

  Scenario: Results stay after leaving and returning
    Given a slide in phase results
    When the host moves on and comes back
    Then its phase is results and deadline is null

  # AC-10
  Scenario: The deadline closes the slide
    Given a slide with a limit of 30 seconds that was just entered
    When 30 seconds pass without a command
    Then everyone gets state with phase closed, deadline null and seq one higher

  Scenario Outline: Returning to a timed slide
    Given the host left an open slide with a deadline
    When the host returns <moment> the deadline
    Then the phase is <phase>, reached in one change

    Examples:
      | moment | phase                         |
      | before | open with the same deadline   |
      | after  | closed                        |

  Scenario: A failed deadline write is retried
    Given an open slide whose deadline write fails
    When the deadline passes and the write works again two seconds later
    Then each failure is logged and the slide closes at the next retry

  Scenario: An old deadline changes nothing
    Given an open slide with a deadline
    When the host sends revealResults and the old deadline passes
    Then the phase stays results and no further state is sent

  # AC-11
  Scenario: Locking stops new people only while it is on
    Given a session in the lobby
    When the host locks joining
    Then every role gets state with joinLocked true
    And a new join over HTTP gets 409 joining_locked
    And after unlocking a new join gets 201

  Scenario: Remove and restore a participant
    Given a participant connected with two tabs in a full, locked session
    When the host removes and then restores the participant
    Then both tabs get removed and are disconnected
    And after the restore the same browser connects again
    And seq did not change

  Scenario: Removing a participant of another session
    Given a participant id of another session
    When the host sends removeParticipant with it
    Then the ack error is invalid_command

  # AC-12
  Scenario: Joins in a burst are throttled
    Given a connected host and display
    When 10 people join within 100 ms
    Then participants is sent at most once per 250 ms
    And the last one has all 10, ordered by joined_at and then id

  Scenario: Events that do not change the list
    Given a connected host, display and participant
    When the participant joins again, someone is refused, and the participant's socket reconnects
    Then no participants event is sent to the host or the display
    And the participant never receives participants

  # AC-13
  Scenario Outline: Ending the session
    Given a <status> session with a host, a display and a participant connected
    When the host ends it <way>
    Then everyone gets ended with reason host and is disconnected
    And the row has ended_at, ended_reason host and no join_code
    And a reconnect with a valid credential gets session_ended

    Examples:
      | status | way               |
      | lobby  | with the command  |
      | live   | with the command  |
      | live   | over HTTP         |

  Scenario: Ending twice
    Given a session that has ended
    When it is ended again over HTTP
    Then the answer is 200 and no socket event is sent

  # AC-14
  Scenario: A new display link disconnects the old displays
    Given a display, a host and a participant connected
    When the host creates a new display link
    Then the display is disconnected and its next handshake gets unauthorized
    And the host and the participant stay connected

  Scenario: A refused display link request
    Given a connected display
    When a member who is not the host requests a new link and gets 403
    Then the display stays connected

  # AC-15
  Scenario: The workspace is deleted
    Given two active sessions in a workspace, with clients connected
    When the owner deletes the workspace
    Then all clients get ended with reason host and are disconnected

  Scenario: The host's account is deleted
    Given a user who hosts a session in their own workspace and one in another person's workspace
    When the account is deleted
    Then clients of both sessions get ended with reason host
    And the session in the remaining workspace is stored as ended

  Scenario: The session row is gone
    Given a live session whose row was deleted
    When the host sends next
    Then everyone gets ended with reason host and other sessions keep working

  Scenario: A refused deletion
    Given an active session in a workspace
    When the deletion is refused because the confirmation name is wrong
    Then the session keeps running and no socket event is sent

  # AC-16
  Scenario: The message limit is per socket
    Given a host with two sockets
    When the first sends 21 messages within a second
    Then the first 20 are processed and the 21st gets rate_limited
    And the second socket is not limited
    And the first can send again once the window has passed

  Scenario: Unknown events
    Given a connected participant
    When it sends respond
    Then the message counts towards the limit, nothing else happens
    And a debug line is logged without the event name or payload

  Scenario: An oversized message
    Given two connected participants
    When one sends a message over 16,384 bytes
    Then its connection is closed and the other stays connected

  # AC-17
  Scenario: An error in one session stays there
    Given two live sessions
    When handling a message in the first throws an unexpected error
    Then the error is logged and the second session still changes slides

  Scenario: Logs hold no private data
    Given marker values for nickname, title, join code, tokens, cookies, IP address, user agent and slide text
    When clients connect, are refused, send commands, cause a failed write and end the session
    Then no log line and no client error holds any marker
```

## Test Awareness Matrix

| Category | Applicable? | What to test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | Vitest `*.test.ts`: state machine, views, rate limit, origin rule, throttle, timers |
| **Unit Tests (Frontend)** | Not Applicable | No web change; the web client starts in #39 |
| **API Integration Tests** | Required | Vitest `*.spec.ts`: real socket clients against a listening server |
| **E2E / Playwright Tests** | Not Applicable | No UI uses the socket yet; #42 covers the journeys |
| **Accessibility (WCAG 2.1 AA)** | Not Applicable | No UI |
| **Translations / i18n** | Not Applicable | The server sends codes, never display text |
| **Role-Based / Authorization** | Required | Integration, plus unit tests for check order: every role, credential and loss of rights |
| **Security (OWASP)** | Required | Integration, plus unit tests for views and origin: data exposure, hijacking, limits, logs |
| **Performance / Load** | Recommended | 50 connections from one address here; the 500-client load test is #43 |

### Unit Tests (Backend)

- **What**: every command in every status and phase; `slideStates`; deadlines and the 1-second retry; "no effect";
  rollback after a failed view or write; the three views in every phase; `nextSlide.title`; the 20-per-second window;
  the origin table; the 250 ms throttle; the two changed shared schemas.
- **Why**: AC-2, AC-5, AC-7 to AC-12, AC-16.
- **Watch out for**: use fake timers and an injected clock, never sleeps. The only built-in type is `content`, which takes
  no answers, so `open`, `closed`, `results` and deadlines need a fixture type with `acceptsResponses`, a `response`
  schema, `createAggregator` and `timeLimitMs` (the registry refuses it otherwise).

### API Integration Tests

- **What**: every handshake row, both transports, broadcasts per role, HTTP effects on sockets (join, end, display link,
  workspace and account deletion), server close, and regression of the existing HTTP routes.
- **Why**: AC-1 to AC-4, AC-6, AC-7, AC-11 to AC-17.
- **Watch out for**: the live specs use an in-process app without a port (`live-spec-support.ts`), so these tests need a
  listening server. Wait on events and acks, not on time. To prove that nothing was sent, use a later known event as a
  fence. `lockJoining` and `setParticipantStatus` in `live-spec-support.ts` write rows directly and bypass the runtime.

### Role-Based / Authorization

- **What**: `session.run` for owner, admin and editor hosts; viewer refused; a member who is not the host; rights lost
  after connecting (role change, removal, leaving, sign-out, expiry); crossed cookies between roles and sessions.
- **Why**: AC-3, AC-4, AC-6, AC-14.
- **Watch out for**: use `can(role, 'session.run', kind)`, never role strings. The order of checks is observable: an
  invalid credential on an ended session is `unauthorized`, not `session_ended`.

### Security (OWASP)

- **What**: foreign and `null` origins; secrets, notes and join code absent from payloads; message size and rate;
  malformed payloads (non-objects, extra fields, missing ack); marker values absent from all log lines and client errors.
- **Why**: AC-2, AC-5, AC-16, AC-17.
- **Watch out for**: see the logging notes below. The story also asks for `/security-review` on the socket server.

### Performance / Load

- **What**: 50 participants from one address all connect and receive `state`.
- **Why**: AC-3.
- **Watch out for**: this is a functional check inside the integration suite, not a timing assertion.

## Assumptions

- **ASSUMPTION-1** (AC-5 against the #34 schema): `nextSlide.title` becomes nullable in the shared schema. The criterion
  requires both `null` and a passing schema, and the plan allows `packages/shared` changes. No production code reads the
  field yet.
- **ASSUMPTION-2** (AC-3): `unavailable` is added to `liveConnectErrorCode`, so web stories can type it.
- **ASSUMPTION-3** (AC-5, lobby not described): in the lobby the host's `nextSlide` is slide 0, because the lobby index is
  -1 and the lobby schema already allows it.
- **ASSUMPTION-4** (AC-3, AC-6, not described): a socket handshake or command does not extend the sign-in session, since a
  socket cannot reliably return the refreshed cookie. The design says the same for its periodic check.
- **ASSUMPTION-5** (AC-10, not described): a time limit on a type that takes no answers is ignored; its phase is `idle`,
  so AC-9 makes the deadline `null`.
- **ASSUMPTION-6** (AC-15): when a workspace is deleted, all its active sessions end, whoever hosts them. This includes a
  workspace deleted together with its owner's account.
- **ASSUMPTION-7** (AC-3): after a server restart, active sessions answer `unavailable` until #38 adds the restore.
- **ASSUMPTION-8** (AC-5): `slide.image.url` points to a route that #38 adds; until then the URL answers `404`.
- **ASSUMPTION-9** (AC-16, AC-17): an unknown event gets no ack below the limit ("otherwise ignored") and `rate_limited`
  above it.

## Notes for Implementation

Findings in the current code that affect the criteria. None contradicts one.

- **Dependencies**: `socket.io` (server) and `socket.io-client` (tests) are not installed yet.
- **Server close (AC-1)**: `server.ts` closes the database in the HTTP server's `close` event, and Node emits that only
  when all connections, including WebSockets, are gone. Callers use `server.close()`, so that call must also disconnect
  sockets and clear timers, or it hangs.
- **`ManagedSession` (AC-15)**: it holds only `sessionId` and `workspaceId`. Deleting a user sets `host_user_id` to null,
  so the runtime needs the host id itself to find the sessions afterwards. `beforeDelete` is where a deletion can still
  be refused; end the sessions only once the deletion has happened.
- **HTTP hooks (AC-12 to AC-15)**: `JoinService.join`, `SessionService.end`, `createDisplayLink`, `WorkspaceService.remove`
  and the account deletion need to notify the runtime after their write. A `201` join is the case with a `token`.
- **One source for `joinLocked` (AC-11)**: `JoinService` reads it from the stored `state`, so the write alone is enough.
- **Check 4 without `await` (AC-6)**: `AuthGateway.getSession` is asynchronous. Keep the sign-in session id from the
  handshake and read `auth_sessions` synchronously. For the handshake, better-auth supports `disableRefresh`.
- **Missing row (AC-15)**: an update that matches no row does not throw, so check the number of changed rows.
- **Acks before disconnect (AC-6, AC-11, AC-13)**: the ack, `removed` and `ended` must reach the client before the
  connection closes. Test on both transports.
- **Logging (AC-17)**: `describeUnexpected` logs an error's `message` and `stack`. Database and schema errors can quote
  values, so log a safe subset. Redaction in `logger.ts` works by key and does not cover `title` or `joinCode`.
- **Fixture type**: `PresentationService` accepts a `registry` option, but `createApp` and `startServer` do not pass one.
  Integration tests with a fixture type need that seam.

## Discovered Requirements

None. Restore, host absence, maximum duration, the periodic rights check and live images are in #38; answers are in #37.

## Open Questions

None.
