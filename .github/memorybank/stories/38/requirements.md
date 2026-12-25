# Requirements: 38 — Session time limits, restart recovery and live images

Mode: Approved AC (tracker marker `adlc:refined`, 2026-12-24). Scope: backend. Tracker update: **Not needed**.
The acceptance criteria below are copied verbatim from `context.md`. Everything after them is derived.

## Requirements

All are **Must**, tracker story 38.

| ID | The system shall | Actor | Precondition | AC |
| --- | --- | --- | --- | --- |
| REQ-LIVE-001 | end an active session that has had no host socket for 30 minutes | Server timer | Session is `lobby` or `live` | AC-1 |
| REQ-LIVE-002 | end an active session 8 hours after `started_at` | Server timer | Session is `lobby` or `live` | AC-2 |
| REQ-LIVE-003 | give automatic endings the same effects as a host ending, and disconnect host sockets that lost their rights | Server timer | A limit passed, or rights were lost | AC-3 |
| REQ-LIVE-004 | restore every active session before the port opens | Server startup | Migrations are done | AC-4 |
| REQ-LIVE-005 | apply the deadlines and the 8-hour limit that passed while it was down | Server startup | Active sessions are stored | AC-5 |
| REQ-LIVE-006 | skip a session it cannot restore and still start | Server startup | A stored session is unusable | AC-6 |
| REQ-LIVE-007 | stop cleanly within 10 seconds without losing accepted answers | Operator, service manager | Server is running | AC-7 |
| REQ-LIVE-008 | serve snapshot images to the host, active participants and the display | Host, participant, display | Session is active | AC-8 |
| REQ-LIVE-009 | refuse every other image request with one identical `404` | Any caller | Any | AC-9 |
| REQ-LIVE-010 | handle deletions after a restore, keep images of ended sessions, and keep private data out of the logs | Server | Any | AC-10 |

## Acceptance Criteria
"Active" means `status` is `lobby` or `live`. A "host socket" is a socket connected with role `host`: presenter view,
remote or the host's big-screen window. A "waiting" answer is accepted but not yet stored (#37). "Ends" means the end path
of #36 AC-13 with another reason: waiting answers are stored and acked, the row gets `ended_at`, `ended_reason` and no
`join_code`, everyone gets `ended` with the reason and is disconnected, timers are cleared, and `SessionManager` no longer
holds the session.

### AC-1: No host for 30 minutes

- Given an active session, in the lobby or live, when it has had no host socket for 30 minutes, then it ends with reason
  `host_absent`: never earlier, and at most 60 seconds later.
- Given a session, when its 30 minutes start, then that is at the latest of: the session's creation, the moment its last
  host socket disconnected, and its restore after a restart (AC-4).
- Given several host sockets, when one disconnects and another stays, then the 30 minutes do not start.
- Given the 30 minutes are running, when a host socket joins its room, then they are cancelled; when it leaves, a full 30
  minutes start again.
- Negative: given a refused host handshake, a connected display or participant, or an HTTP request by the host, when it
  happens, then the 30 minutes keep running.

### AC-2: Eight hours

- Given an active session, when `started_at` is 8 hours ago or more, then it ends with reason `max_duration` within 60
  seconds, also with a host connected. The time in the lobby counts.
- Given a session that is 7 hours, 59 minutes and 59 seconds old, when the check runs, then it stays active.
- Given both limits have passed at one check, when the session ends, then the reason is `max_duration`.
- Given an active session that `SessionManager` does not hold (AC-6), when it is 8 hours old, then its row is ended too.

### AC-3: Around an automatic ending

- Given a session ended by AC-1 or AC-2, when its code is looked up or used to join, then the response is
  `404 session_not_found`; a socket with a valid credential gets `session_ended`; the host reads it as `ended`; and the
  presentation can be started again (`201`).
- Given the host ended the session first, when a limit passes, then nothing changes and no event is sent.
- Given a connected host socket that sends nothing, when the check that runs every 60 seconds finds that #36 AC-6 row 4
  applies, then that socket is disconnected, so the 30 minutes can start. Row 4 means: the user is no longer the
  host, no longer holds `session.run`, or their sign-in session was signed out or has expired.
- Given that check, when it reads the sign-in session, then it is a synchronous read that never extends the sign-in session
  or refreshes its cookie (no `getSession`).
- Negative: given the ending cannot be written, when it is due, then nothing is sent, the session stays active, the error
  is logged, and it is tried again within 60 seconds. If the row no longer exists, #36 AC-15 applies.

### AC-4: Restore at startup

- Given active sessions in the database, when the server starts, then they are restored after the migrations and before the
  port opens, so no client can get `unavailable` for a session that is about to be restored.
- Given a restored session, when clients connect with the cookies they had, then each gets its role's `state` with the same
  `status`, slide, `phase`, `deadline`, `joinLocked`, `bannerVisible`, `blank` and `seq` as last stored; a participant also
  gets the same `me`, with their own answer.
- Given stored answers, when the session is restored, then `counts`, `results` and `feedback` of every slide are what the
  stored answers of active participants give, added in the order `submitted_at`, then `id`. Rows of removed participants
  stay stored and count again after `restoreParticipant`.
- Given slides visited before the restart, when the host returns to one, then its phase and deadline come from
  `slideStates` (#36 AC-8, AC-10).
- Given a restored session, when it is used, then the join code, display link, removed participants and every command work
  as before the restart.
- Given the server was killed without a clean stop, when it starts again, then all of the above holds for everything that
  was stored. Only answers that never got an ack can be missing.
- Negative: given sessions with status `ended`, when the server starts, then they are not restored and do not change.

### AC-5: Time that passed while the server was down

- Given the current slide is `open` and its deadline has passed, when the session is restored, then `phase` is `closed`,
  `deadline` is `null` and `seq` is one higher, stored before the port opens. An answer then gets `answers_closed`.
- Given the deadline has not passed, when the session is restored, then the answers close at that same deadline.
- Given a session that is 8 hours old or more, when the server starts, then it is ended with reason `max_duration` and
  `ended_at` now, and is not restored.
- Negative: given that ending cannot be written, when the server starts, then the error is logged, the session is not held,
  the server still starts, and the check of AC-2 tries again within 60 seconds. Until then its clients get `unavailable`.
- Given the server was down for more than 30 minutes, when a younger session is restored, then it continues, and its host
  has 30 minutes from the restore to return.
- Negative: given the closed phase cannot be written, when the session is restored, then the server still starts and tries
  again every second (#36 AC-10). Until then answers get `answers_closed`.

### AC-6: Sessions that cannot be restored

- Given a snapshot whose slide config has an older version, when the session is restored, then the config is upgraded with
  the slide type's `migrateConfig`, in memory only.
- Negative: given a session whose stored `state` or `content_snapshot` is invalid, or has a slide type or config version the
  server does not know, when the server starts, then the error is logged with the session id, that session is not held, all
  others are restored and the server starts. Clients of that session get `unavailable`; its host can end it over HTTP (#35
  AC-6), and AC-2 ends it otherwise.
- Given an active session that is not held, when one of its images is requested, then the image route answers as in AC-8 and
  AC-9, so `200` for a valid caller: the route reads the database, never `SessionManager`.
- Negative: given an aggregator that throws for a stored answer, when the session is restored, then that answer is left out of
  the results, the error is logged and the session is restored.
- Negative: given the sessions cannot be read from the database at all, when the server starts, then it stops with
  `startup_failed` and exit code 1, and no port opens.

### AC-7: Clean stop

- Given a running server, when the process gets `SIGTERM` (service stop, restart or deploy) or `SIGINT` (Ctrl+C), then in
  this order: no new connection, command or answer is accepted; waiting answers are stored and their acks sent; all sockets
  are disconnected; running HTTP requests finish; timers and the image cleanup stop; the database closes; the process ends
  with exit code 0.
- Given active sessions, when the server stops, then they stay active in the database and nobody gets `ended` or `removed`,
  so clients can reconnect with the credentials they have. After a disconnect by the server, the client must start that
  itself (#39 does).
- Given the stop takes longer than 10 seconds, for example because of a slow request, when the time is up, then the
  remaining connections are cut, the database closes, a warning is logged and the process ends with exit code 0.
- Given a stop is in progress, when another `SIGTERM` or `SIGINT` arrives, then it is ignored.
- Given a server that is closed from code, as tests do, when it closes, then it follows the same order.
- Negative: given an answer that arrives after the stop began, when it is received, then it gets no ack and is not stored. The
  participant's client may send it again after the restart.
- Negative: given waiting answers cannot be written, when the server stops, then they get no ack, the error is logged with
  the number of answers, and the stop continues.

### AC-8: Live image

- Given an active session with an image in its snapshot, when its host, an active participant or its display sends
  `GET /api/live/sessions/:sessionId/images/:imageId`, then the response is `200` with the WebP file and the headers of the
  editor route: `Content-Type: image/webp`, `Content-Length`, `X-Content-Type-Options: nosniff` and
  `Cache-Control: private, max-age=31536000, immutable`.
- Given a request, when it is checked, then session status, credentials and snapshot images (`session_images`) are read from
  the database.
- Given a request, when the caller is identified, then one valid credential is enough, whichever others are sent:

| Caller | Credential |
| --- | --- |
| Host | Signed in, is the user in `host_user_id`, still a member whose role has `session.run` |
| Participant | `synapse_p_<sessionId>` matches an `active` participant of this session |
| Display | `synapse_d_<sessionId>` is the current display link's token |

- Given an image that was removed from the presentation after the start, or whose presentation was deleted, when it is
  requested, then it is still served.
- Given 50 participants behind one IP address, when all request an image at once, then all get `200`. There is no rate limit.

### AC-9: Live image refused

- Given any of these conditions, when an image is requested, then the response is `404 image_not_found` with the same body
  and `Cache-Control: no-store`, so the answer does not reveal which one applied:

| Order | Condition |
| --- | --- |
| 1 | `sessionId` or `imageId` is not a UUID, or the session is unknown |
| 2 | The session has ended |
| 3 | No valid credential of AC-8: none sent, not the host (also the workspace owner), demoted or removed host, removed participant, replaced display link, or a cookie of another session |
| 4 | The image is not in this session's snapshot, also when it is in the same workspace |
| 5 | The image file is missing (also logged as the existing `image_file_missing` warning) |

- Given a caller who is not signed in, when they are refused, then the response is this `404`, never `401` or `403`.
- Given a participant who was removed and then restored, when they request the image, then the response is `200`.

### AC-10: Deletions and logs

- Given a session was restored, when its workspace or its host's account is deleted, then it ends as in #36 AC-15, and no
  write for that session is attempted afterwards by any timer of this story.
- Given a restored session whose `host_user_id` is `null`, when 30 minutes pass, then it ends with reason `host_absent`.
- Given a session ended by AC-1 or AC-2, when the image cleanup runs, then its images are kept and still count towards the
  workspace quota, as for every ended session (#34 AC-12).
- Given an automatic ending, a restore or a stop, when it is logged, then the line holds only event, session id, reason,
  counts, signal name and duration.
- Negative: given any log line of this story, when it is read, then it has no nickname, title, join code, token, answer,
  IP address or slide content, also when a stored session is invalid.

## API contract examples

`GET /api/live/sessions/6f1c2a52-6a53-4a0e-9d0c-0f4d6e1b7a11/images/0b7f5a0e-52c5-4c1b-8a52-3d2f1c9e8b77` has no body and no
query parameters. Both path parameters must be UUIDs; anything else is the same `404`, never `400`.

Success is `200` with the WebP bytes and the four headers of AC-8. Every refusal is `404` with `Cache-Control: no-store`:

```json
{ "error": { "code": "image_not_found", "message": "Image not found." } }
```

The `ended` event (schema `endedEvent`, already in `@synapse/shared`):

```json
{ "reason": "host_absent" }
```

## BDD Scenarios

### AC-1 scenarios

```gherkin
Feature: End a session without a host

  Scenario Outline: A session without a host socket ends after 30 minutes
    Given an active session with status "<status>" whose last host socket disconnected
    When 29 minutes and 59 seconds pass
    Then the session is still active
    When 61 more seconds pass
    Then the session is ended with reason "host_absent"
    And every connected client gets "ended" with reason "host_absent" and is disconnected

    Examples:
      | status |
      | lobby  |
      | live   |

  Scenario: A session whose host never connected ends
    Given a session was created and no host socket ever connected
    When 31 minutes pass
    Then the session is ended with reason "host_absent"

  Scenario: A second host socket keeps the session
    Given two host sockets are connected
    When one disconnects and 31 minutes pass
    Then the session is still active

  Scenario: A returning host gets a full 30 minutes again
    Given the last host socket left 29 minutes ago
    When a host socket joins and leaves again
    And 29 minutes pass
    Then the session is still active

  Scenario Outline: Other activity does not stop the 30 minutes
    Given the last host socket left 29 minutes ago
    When <activity> happens and 2 minutes pass
    Then the session is ended with reason "host_absent"

    Examples:
      | activity                              |
      | a refused host handshake              |
      | a participant connection              |
      | a display connection                  |
      | an HTTP request by the host           |
```

### AC-2 scenarios

```gherkin
Feature: End a session after eight hours

  Scenario: A session with a connected host ends at 8 hours
    Given an active session with a connected host and "started_at" 8 hours ago
    When the 60-second check runs
    Then the session is ended with reason "max_duration"

  Scenario: A session one second younger stays active
    Given an active session that is 7 hours, 59 minutes and 59 seconds old
    When the check runs
    Then the session is still active

  Scenario: The maximum duration wins over host absence
    Given an active session that passed both limits
    When the check runs
    Then the session is ended with reason "max_duration"

  Scenario: A session that is not held is ended in the database
    Given an active session row that SessionManager does not hold and that is 8 hours old
    When the check runs
    Then the row has status "ended", reason "max_duration" and no join code
```

### AC-3 scenarios

```gherkin
Feature: Effects of an automatic ending

  Scenario: An automatically ended session is closed for everyone
    Given a session ended with reason "host_absent"
    When its code is looked up and used to join
    Then both responses are 404 "session_not_found"
    And a socket with a valid credential gets "session_ended"
    And the host reads the session with status "ended"
    And starting the presentation again returns 201

  Scenario: The host ended the session first
    Given the host ended the session
    When both limits pass
    Then the row is unchanged and no event is sent

  Scenario Outline: A silent host socket without rights is disconnected
    Given a connected host socket that sends nothing
    And <loss>
    When the 60-second check runs
    Then the socket is disconnected
    And the 30 minutes without a host start

    Examples:
      | loss                                             |
      | the user is no longer the session's host         |
      | the user's role lost "session.run"               |
      | the user signed out                              |
      | the user's sign-in session expired               |

  Scenario: The check does not extend the sign-in session
    Given a connected host socket with a valid sign-in session
    When the 60-second check runs
    Then the expiry of the sign-in session is unchanged and "getSession" was not called

  Scenario: An ending that cannot be written is tried again
    Given an ending is due and the database refuses the write
    When the check runs
    Then no client gets an event, the session is active and the error is logged
    When the write works again and 60 seconds pass
    Then the session is ended

  Scenario: The session row is gone when an ending is due
    Given a held session whose row no longer exists
    When an ending is due
    Then its clients get "ended" with reason "host" and the session is no longer held
```

### AC-4 scenarios

```gherkin
Feature: Restore sessions at startup

  Scenario: Clients continue after a restart
    Given a live session with a host, a display and a participant who answered the current slide
    When the server is stopped and started on the same database
    And the clients connect with their existing cookies
    Then each role gets "state" with the stored status, slide, phase, deadline, flags and "seq"
    And the participant gets the same "me" with their own answer
    And no client gets "unavailable"

  Scenario: Results are rebuilt from stored answers
    Given stored answers of active and removed participants on two slides
    When the server restarts
    Then "counts", "results" and "feedback" match the answers of the active participants
    And restoring a removed participant adds their answers again

  Scenario: Equal submission times keep a fixed order
    Given two stored answers with the same "submitted_at" on a slide type whose results depend on order
    When the server restarts
    Then the answers are added in the order of their "id"

  Scenario: Returning to a slide visited before the restart
    Given a slide in phase "results" that the host left before the restart
    When the host returns to it after the restart
    Then its phase is "results"

  Scenario: Codes, links and commands still work
    Given a restored session
    When a person joins with the code, the display link is opened and the host sends "next"
    Then the join returns 201, the display exchange returns 200 and the command is acked with ok

  Scenario: The server was killed
    Given a participant whose answer was acked
    When the server process is killed and started again
    Then the answer is in the results

  Scenario: Ended sessions stay as they are
    Given a session with status "ended"
    When the server starts
    Then the session is not held and its row is unchanged
```

### AC-5 scenarios

```gherkin
Feature: Catch up with the time the server was down

  Scenario: The deadline passed while the server was down
    Given a live session with an open slide, "seq" 7 and a deadline that passed during the stop
    When the server starts
    Then the stored state has phase "closed", deadline null and "seq" 8 before the port opens
    And an answer gets "answers_closed"

  Scenario: The deadline is still ahead
    Given an open slide with a deadline 20 seconds after the restore
    When 20 seconds pass
    Then the phase becomes "closed"

  Scenario: The session became too old
    Given an active session that is 8 hours old
    When the server starts
    Then the row is ended with reason "max_duration" and "ended_at" now, and the session is not held

  Scenario: Ending the old session fails at startup
    Given an active session that is 8 hours old and a database that refuses the write
    When the server starts
    Then the error is logged, the port opens and its clients get "unavailable"
    When the write works again and 60 seconds pass
    Then the row is ended with reason "max_duration"

  Scenario: The host gets 30 minutes after a long stop
    Given a session that is 2 hours old and a server that was down for 45 minutes
    When the server starts and 29 minutes pass without a host
    Then the session is still active

  Scenario: Closing the slide fails at startup
    Given an open slide with a passed deadline and a database that refuses the write
    When the server starts
    Then the port opens and an answer gets "answers_closed"
    When the write works again and 1 second passes
    Then the stored phase is "closed"
```

### AC-6 scenarios

```gherkin
Feature: Skip sessions that cannot be restored

  Scenario: An older config version is upgraded in memory
    Given a stored snapshot with config version 1 and a slide type at version 2 with "migrateConfig"
    When the server starts
    Then the host's "state" has the upgraded config
    And the stored snapshot is unchanged

  Scenario Outline: A broken session does not stop the others
    Given two active sessions, one of which has <defect>
    When the server starts
    Then the other session is restored
    And the error is logged with the id of the broken session
    And clients of the broken session get "unavailable"
    And its host can end it over HTTP with 200

    Examples:
      | defect                                   |
      | a state that is not JSON                 |
      | a state that fails its schema            |
      | a content snapshot that is not JSON      |
      | a content snapshot that fails its schema |
      | an unknown slide type                    |
      | a config version newer than the server's |

  Scenario: The image of a session that is not held
    Given an active session that is not held, with an image in its snapshot
    When an active participant requests the image
    Then the response is 200

  Scenario: One stored answer breaks the aggregator
    Given three stored answers, one of which makes the aggregator throw
    When the server starts
    Then the session is restored, the results hold the other two answers and the error is logged

  Scenario: The sessions table cannot be read
    Given a database whose sessions cannot be read
    When the server starts
    Then "startup_failed" is logged, the exit code is 1 and no port is open
```

### AC-7 scenarios

```gherkin
Feature: Stop the server cleanly

  Scenario Outline: A signal stops the server without losing answers
    Given a live session with a waiting answer
    When the process gets "<signal>"
    Then the answer is stored and its sender gets the ack before the disconnect
    And nobody gets "ended" or "removed"
    And the session is still active in the database
    And the process ends with exit code 0

    Examples:
      | signal  |
      | SIGTERM |
      | SIGINT  |

  Scenario: A running request finishes
    Given an HTTP request that is being handled
    When the server stops
    Then the request gets its full response before the database closes

  Scenario: The stop takes too long
    Given an HTTP request that does not finish
    When the server stops and 10 seconds pass
    Then the connection is cut, the database is closed, a warning is logged and the exit code is 0

  Scenario: A second signal is ignored
    Given a stop is in progress
    When another "SIGINT" arrives
    Then the stop continues in the same order and ends with exit code 0

  Scenario: Closing from code follows the same order
    Given a server started in a test with a waiting answer
    When the test closes the server
    Then the answer is stored and acked, the sockets are disconnected and the database is closed

  Scenario: An answer after the stop began
    Given the stop has begun
    When a participant's answer arrives
    Then it gets no ack and is not stored

  Scenario: Waiting answers cannot be written
    Given 3 waiting answers and a database that refuses the write
    When the server stops
    Then no ack is sent, the error is logged with the number 3 and the process ends with exit code 0
```

### AC-8 scenarios

```gherkin
Feature: Serve live images

  Scenario Outline: Each role gets the image
    Given an active session with an image in its snapshot
    When the <caller> requests the image
    Then the response is 200 with the WebP bytes and the headers of the editor route

    Examples:
      | caller             |
      | host               |
      | active participant |
      | display            |

  Scenario: One valid credential is enough
    Given a browser with the cookie of a removed participant and the current display cookie
    When it requests the image
    Then the response is 200

  Scenario Outline: The image outlives its slide
    Given an active session with an image in its snapshot
    When <change> and a participant requests the image
    Then the response is 200

    Examples:
      | change                                       |
      | the image is removed from the presentation   |
      | the presentation is deleted                  |

  Scenario: A whole room requests the image
    Given 50 participants behind one IP address
    When all request the image at once
    Then all 50 responses are 200
```

### AC-9 scenarios

```gherkin
Feature: Refuse live images

  Scenario Outline: Every refusal looks the same
    Given <condition>
    When the image is requested
    Then the response is 404 "image_not_found" with the shared body and "Cache-Control: no-store"

    Examples:
      | condition                                                  |
      | a session id that is not a UUID                            |
      | an image id that is not a UUID                             |
      | an unknown session                                         |
      | an ended session and its host                              |
      | a caller without any cookie                                |
      | a signed-in workspace owner who is not the host            |
      | a host whose role lost "session.run"                       |
      | a host who was removed from the workspace                  |
      | a removed participant                                      |
      | a display cookie of a replaced link                        |
      | a participant cookie of another session                    |
      | an image of the same workspace that is not in the snapshot |
      | an image whose file is missing                             |

  Scenario: A missing file is logged
    Given an image in the snapshot whose file is missing
    When the host requests it
    Then one "image_file_missing" warning is logged

  Scenario: A restored participant gets the image again
    Given a participant who was removed and then restored
    When they request the image
    Then the response is 200
```

### AC-10 scenarios

```gherkin
Feature: Deletions and logs after a restore

  Scenario Outline: A deletion ends a restored session
    Given a restored session with connected clients
    When <deletion>
    Then everyone gets "ended" with reason "host" and is disconnected
    And no timer writes to that session afterwards

    Examples:
      | deletion                       |
      | its workspace is deleted       |
      | its host's account is deleted  |

  Scenario: A restored session without a host account
    Given a restored session whose "host_user_id" is null
    When 31 minutes pass
    Then the session is ended with reason "host_absent"

  Scenario: Images of an automatically ended session are kept
    Given a session with an image that ended with reason "max_duration"
    When the image cleanup runs after the grace period
    Then the image row and file exist and count towards the workspace quota

  Scenario: Logs hold no private data
    Given a session with a marker in its title, nickname, join code, tokens, answer and slide content
    When it is restored, skipped as invalid, ended automatically and the server stops
    Then no log line contains a marker or an IP address
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | Both limits with fake timers and their exact boundaries, the rights check, restore, stop order, image access |
| **Unit Tests (Frontend)** | Not Applicable | No web change; the client side is #39 to #41 |
| **API Integration Tests** | Required | Real restart on the same database file, a killed process, signals, the image route, socket clients on both transports |
| **E2E / Playwright Tests** | Not Applicable | The live journeys, including a restart, are #42 |
| **Accessibility (WCAG 2.2 AA)** | Not Applicable | No user interface |
| **Translations / i18n** | Not Applicable | No user-facing text; clients translate reasons and codes |
| **Role-Based / Authorization** | Required | Integration: every row of the AC-8 and AC-9 tables; unit: each way a host loses rights (AC-3) |
| **Security (OWASP)** | Required | Integration: identical refusals, no `401` or `403`, malformed ids, no private data in logs |

### Unit tests (backend)

- **What**: the 30-minute clock (start, cancel, restart), the 8-hour check, retries after a failed write, restore of valid,
  expired and invalid rows, config upgrade, an aggregator that throws for one answer, the stop sequence and its 10 seconds.
- **Why**: AC-1 to AC-7, AC-10.
- **Watch out for**: use the injected `now` together with fake timers. Test 29:59 and 7:59:59, not only the far side.
  After a session ends or its row is gone, check that no timer writes again.

### API integration tests

- **What**: stop and start on one database file with the same cookies; images per role; 50 parallel image requests; code
  lookup, join and a new start after an automatic ending.
- **Why**: AC-3 to AC-10.
- **Watch out for**:
  - On Windows `process.kill(pid, 'SIGTERM')` ends the process at once and no handler runs. Signal tests with a child
    process can only pass on Linux (CI), so also test the handler in-process.
  - `socket-responses.spec.ts`, "drops waiting answers without an error when the server closes", asserts the #37 behavior
    that AC-7 replaces. Change it to expect stored and acked answers.
  - Wait for events, never for a fixed time.

### Role-based and authorization tests

- **What**: host, demoted host, removed host, workspace owner who is not the host, active, removed and restored participant,
  current and replaced display link, cookies of another session, several cookies at once.
- **Why**: AC-3, AC-8, AC-9.
- **Watch out for**: an invalid credential must not hide a valid one, so the check may not stop at the first cookie found.

### Security tests

- **What**: byte-identical refusal bodies and equal `Cache-Control`; markers searched in all log lines; startup with invalid
  stored data.
- **Why**: AC-9, AC-10.
- **Watch out for**: a `ZodError` message and a JSON parse error quote stored values. Log them through `safeError`. The
  existing `startup_failed` line prints message and stack, so an error about stored session content must not reach it.

## Assumptions Made

- ASSUMPTION-1 (AC-4, "then `id`"): `id` is `responses.id`. `listForSlide` now breaks ties on `participant_id`, so its order
  changes. No criterion of #37 fixes that order.
- ASSUMPTION-2 (AC-6, throwing aggregator): only the failing answer is left out when results are built from stored answers.
  `SlideResults.rebuild` now drops all results after one throw. For failures outside that rebuild, #37 AC-11 stays as it is.
- ASSUMPTION-3 (AC-6, "invalid"): a session is also invalid when its slide index does not fit its snapshot or status, when
  `migrateConfig` is missing or throws, or when the resulting config fails the type's schema for complete slides.
- ASSUMPTION-4 (AC-6, reading): JSON that cannot be parsed counts as an invalid session, not as "cannot be read at all". One
  broken row must therefore not fail the query for all rows.
- ASSUMPTION-5 (AC-7, disconnect): the stop may keep dropping the transport, as now, so current clients reconnect by
  themselves, or disconnect the namespace. Either way the acks must arrive first: `io.engine.close()` discards buffered
  packets, so calling it directly after the flush can lose them.
- ASSUMPTION-6 (AC-7, closed from code): the 10-second limit applies there too, but closing from code does not end the process
  or set an exit code. Signal handling belongs to the process entry (`main.ts`), not to `startServer`.
- ASSUMPTION-7 (AC-7, signal before the port opens): the clean stop covers a running server. A signal during startup keeps
  Node's default behavior.
- ASSUMPTION-8 (AC-8, host credential): the image route reads the sign-in session with `disableRefresh`, as the socket
  handshake does, so loading images never extends a sign-in.
- ASSUMPTION-9 (AC-10, `host_user_id` null): `endWithoutHost` ends every active session without a host when any account is
  deleted. When that hits a restored session, it is also ended in memory with reason `host`, so clients are not left in a
  session whose row has ended. `endSessionsOfDeletedUser` does not do this yet.
- ASSUMPTION-10 (AC-9, existing cache): a browser may show an image it already cached after the session has ended, because
  AC-8 sets a one-year private cache.
- ASSUMPTION-11 (AC-3, lost rights): carried from the story plan. A host who lost their rights can receive events for at most
  60 more seconds, until the check or their next command.

## Codebase check

No approved criterion contradicts the code or is made impossible by it. Places that must change, for the planner:

| Current behavior | Criterion |
| --- | --- |
| `SessionManager.end` and `SessionRuntime` always send reason `host`; `SessionRepository.end` accepts only `host` and does not report whether a row changed | AC-1 to AC-3 |
| `SessionManager` starts empty, and runtimes are built on the first connection | AC-4, AC-5 |
| `ManagedSession.hostUserId` cannot be `null` | AC-10 |
| `findRuntime` does not validate or migrate the stored JSON | AC-6 |
| `serve()` listens in the same call that creates the server | AC-4: restore before it |
| `server.close()` drops waiting answers, and no signal handler exists | AC-7 |
| `ImageService.read` checks the workspace only | AC-8, AC-9: check `session_images` first |

## Open Questions

### Blocking

None.

### Non-blocking

- Q-1 (AC-6): what should a code lookup or join answer for an active session that is not held? No criterion covers it. When
  its `state` is not valid JSON, the code lookup and join now fail with `500 internal_error`; with other defects a person can
  join and then gets `unavailable` on the socket. Options: leave as is, or answer `404 session_not_found`. **Assumed**: leave
  as is, because the case is rare and the host can end the session.

## Discovered Requirements

None.
