# Requirements: 35 — Start sessions and join with a code

- **Story**: [#35](https://github.com/sthirion/synapse/issues/35)
- **Scope**: backend only (`apps/server`; the shared contract of #34 already has every schema and error code)
- **Mode**: approved AC. The criteria below are copied verbatim from `context.md`.
- **Tracker verdict**: Not needed

## Requirements

| ID | The system shall | Actor | Priority | AC |
| --- | --- | --- | --- | --- |
| REQ-LIVE-001 | start one active session per presentation from a snapshot of its ready slides, with a unique 6-digit code | Owner, admin, editor | Must | AC-1, AC-2, AC-3 |
| REQ-LIVE-002 | list the active sessions of a workspace | Any member | Must | AC-4 |
| REQ-LIVE-003 | let only the host read, end and create a display link for a session | Host with `session.run` | Must | AC-5, AC-6, AC-7 |
| REQ-LIVE-004 | tell anyone with a code whether the session can be joined | Public | Must | AC-8 |
| REQ-LIVE-005 | join a person with a code and nickname, and return the same seat to the same browser | Public | Must | AC-9, AC-10 |
| REQ-LIVE-006 | cap active participants per session at a configured maximum | System | Must | AC-11 |
| REQ-LIVE-007 | exchange a display link for a display cookie | Public (link holder) | Must | AC-12 |
| REQ-LIVE-008 | limit failed code and display-token tries per IP | System | Must | AC-13 |
| REQ-LIVE-009 | keep personal data and secrets out of the database, logs and error responses | System | Must | AC-14 |

## Acceptance Criteria

Host routes are under `/api/workspaces/:workspaceId`. "Host" is the user in `host_user_id`. "Active" means `status`
is `lobby` or `live`.

Order of checks for end and display link, when several problems apply: AC-3 rows 1 to 5 (so an invalid body gives
`400 validation_failed` before the session is looked up), then `404 session_not_found`, then `403 forbidden` (not the
host), then `409 session_ended` (display link only).

### AC-1: Start a session

- Given a presentation whose slides are all ready, when an owner, admin or editor sends
  `POST /presentations/:presentationId/sessions` with `{}`, then the response is `201` with `sessionResponse`:
  `status` `lobby`, the presentation's title, `startedAt` now and a `joinCode` of 6 digits.
- Given the start succeeded, when the database is read, then one transaction stored: the session with the caller as
  host and `mode` `live`; the `content_snapshot` (slides in order); one `session_images` row per **distinct** image;
  and `state` `{ seq: 0, slideIndex: -1, phase: 'idle', deadline: null, joinLocked: false, bannerVisible: true,
  blank: false, slideStates: {} }`.
- Given the start succeeded, when `SessionManager` is asked, then it holds that session.
- Given a running session, when its presentation is edited, renamed, archived or deleted, then the stored title and
  snapshot do not change and the session stays active.
- Negative: given a failure while storing, when the start ends, then no session or `session_images` row remains,
  `SessionManager` does not hold it, and the response is `500 internal_error`.

### AC-2: Join code

- Given a start, when the server picks a code, then it uses `crypto.randomInt` over `000000` to `999999`, keeps
  leading zeros, and no other active session has that code.
- Given the picked code belongs to an active session, when the server detects it, then it picks again; a code of an
  ended session may be used again.
- Negative: given 20 picks in a row are taken, when the start gives up, then the response is `500 internal_error` and
  nothing is stored.

### AC-3: Start refused

- Given several problems at once, when a member starts a session, then the first match in this order answers:

| Order | Condition | Response |
| --- | --- | --- |
| 1 | Foreign or missing `Origin` | `403 origin_rejected` |
| 2 | Not signed in | `401 unauthenticated` |
| 3 | Not a member, or unknown workspace | `404 workspace_not_found` |
| 4 | Viewer | `403 forbidden` |
| 5 | Body is not exactly `{}` | `400 validation_failed` |
| 6 | Presentation unknown, malformed id or of another workspace | `404 presentation_not_found` |
| 7 | Presentation has an active session, whoever hosts it | `409 session_already_active`, one detail with `meta` `{ sessionId }` |
| 8 | No slides | `409 presentation_empty` |
| 9 | One or more slides not ready | `409 presentation_not_ready`, one detail per such slide in order, `meta` `{ slideId, position }` (0-based) |

- Given a refused start, when the database is read, then nothing was stored.
- Given two starts of one presentation at the same time, when both finish, then one gets `201` and the other
  `409 session_already_active` with the first one's id.
- Given the earlier session has ended, when the presentation is started again, then the response is `201`.

### AC-4: List active sessions

- Given a member of any role, when they send `GET /sessions?status=active`, then the response is `200` with
  `sessionListResponse`: this workspace's active sessions only, newest `startedAt` first, then by `id`;
  `participantCount` counts participants with status `active`.
- Given no active session, when the list is read, then it is `{ "sessions": [] }`.
- Given the host's account was deleted, when the list is read, then `hostUserId` and `hostName` are `null`.
- Negative: given `status` is missing, has another value, or an extra query key is sent, when the list is read, then
  the response is `400 validation_failed`; a non-member gets `404 workspace_not_found`.

### AC-5: Read one session

- Given the host, when they send `GET /sessions/:sessionId`, then the response is `200` with `sessionResponse`; for an
  ended session `status` is `ended` and `joinCode` is `null`.
- Negative: given the checks of AC-3 rows 2 to 4 pass, when the id is unknown, malformed or of another workspace, then
  the response is `404 session_not_found`; when the caller is not the host, including the workspace owner, then it is
  `403 forbidden`.
- Negative: given a host who is now a viewer, when they call any host route, then the response is `403 forbidden`; a
  host removed from the workspace gets `404 workspace_not_found`.

### AC-6: End a session

- Given an active session, when the host sends `POST /sessions/:sessionId/end` with `{}`, then the response is `200`
  with `status` `ended` and `joinCode` `null`; the row has `ended_at` now, `ended_reason` `host` and no `join_code`;
  `SessionManager` no longer holds it.
- Given the session already ended, when the host ends it again, then the response is `200` and `ended_at` and
  `ended_reason` do not change.
- Given an active session that `SessionManager` does not hold (server restarted), when the host ends it, then it ends
  the same way.
- Negative: given a body other than `{}`, an unknown session, or a caller who is not the host, when end is sent, then
  the response is `400 validation_failed`, `404 session_not_found` or `403 forbidden`, checked in that order, and the
  session does not change.

### AC-7: Create a display link

- Given an active session, when the host sends `POST /sessions/:sessionId/display-link` with `{}`, then the response
  is `200` `{ "url": "/display/<token>" }`, where the token is 32 random bytes in base64url (43 characters). Only its
  SHA-256 hash is stored.
- Given an existing link, when a new one is made, then the old token no longer works (AC-12).
- Negative: given a body other than `{}`, an unknown session, a caller who is not the host, or an ended session, when
  a link is requested, then the response is `400 validation_failed`, `404 session_not_found`, `403 forbidden` or
  `409 session_ended`, checked in that order, and the current link does not change.

### AC-8: Look up a code

- Given an active session's code, with or without spaces, when anyone sends `GET /api/live/codes/:code`, then the
  response is `200` with `codeLookupResponse`: `joinable: true`, or `joinable: false` with `reason` `locked` or
  `full`; when both apply, `reason` is `locked`.
- Given a browser with an active participant's cookie for that session, when it looks up the code, then `joinable` is
  `true` even when the session is locked or full, because it can return to its seat.
- Given a browser with a removed participant's cookie, when it looks up the code, then the cookie is ignored and the
  answer is that for a new person; only the join answers `403 participant_removed` (AC-10).
- Negative: given an unknown code, an ended session's code or text that is not a code, when it is looked up, then all
  three give the same `404 session_not_found` body.

### AC-9: Join

- Given an active session, in the lobby or live, when a person sends `POST /api/live/join` with a valid code and
  nickname, then the response is `201` with `joinSessionResponse` (nickname trimmed, case kept), and an active
  participant is stored.
- Given the join succeeded, when the response is read, then it sets the cookie `synapse_p_<sessionId>`: 32 random bytes
  in base64url, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=32400`, and `Secure` when `NODE_ENV` is `production`.
  Only its SHA-256 hash is stored, and the token is not in the body.
- Given a browser with an active participant's cookie for that session, when it joins again with any valid nickname,
  then the response is `200` with the same participant and its first nickname, no new row and no new cookie, even when
  the session is locked or full.
- Given a cookie of another session, or one that matches no participant of this session, when the browser joins, then
  the cookie is ignored and it joins as a new person.
- Negative: given a body that fails `joinSessionRequest`, when it is sent, then the response is
  `400 validation_failed` and no cookie is set.

### AC-10: Join refused

- Given several problems at once, when a person joins, then the first match in this order answers, and a refused join
  stores nothing and sets no cookie:

| Order | Condition | Response |
| --- | --- | --- |
| 1 | Foreign or missing `Origin` | `403 origin_rejected` |
| 2 | Invalid body | `400 validation_failed` |
| 3 | Too many failed tries from this IP (AC-13) | `429 rate_limited` |
| 4 | Unknown or ended code | `404 session_not_found` |
| 5 | Cookie of a removed participant | `403 participant_removed` |
| 6 | Cookie of an active participant | `200` (AC-9) |
| 7 | `joinLocked` is `true` | `409 joining_locked` |
| 8 | Session is full | `409 session_full` |
| 9 | `nicknameKey` already used, also by a removed participant | `409 nickname_taken` |

- Given two people joining at the same time with nicknames that share a `nicknameKey`, when both finish, then one gets
  `201` and the other `409 nickname_taken`.
- Given a participant is active again (restored), when their browser joins, then the response is `200`.
- Given a limited IP, when an active participant's browser joins again from it, then the response is
  `429 rate_limited`, not `200`. This is intended: the limit runs before any lookup, so it reveals nothing about codes.

### AC-11: Capacity

- Given the config value `maxParticipantsPerSession` (variable `SESSION_MAX_PARTICIPANTS`, default 500), when that
  many participants are active, then the next new person gets `409 session_full`; one below it, they get `201`.
  Removed participants do not count.
- Given two people joining at the same time for the last place, when both finish, then exactly one gets `201`.
- Negative: given the variable is not an integer from 1 to 500, when the server starts, then it stops with a
  `ConfigError` that names the variable.

### AC-12: Exchange a display link

- Given the current token of an active session, when a browser sends `POST /api/live/display` with `{ token }`, then
  the response is `200` `{ sessionId }` and it sets `synapse_d_<sessionId>` with that token and the same attributes as
  in AC-9. The same link works on several PCs.
- Negative: given an unknown or replaced token, or an ended session, when it is exchanged, then all give the same
  `404 session_not_found` and no cookie is set; a token of the wrong shape gives `400 validation_failed`.

### AC-13: Limits on failed tries

- Given 30 failed tries from one IP in any rolling 60 seconds, when that IP sends another lookup or join, even
  with a valid code, then the response is `429 rate_limited` with `Retry-After` in whole seconds (at least 1). A
  refused request is not counted.
- Given lookups and joins, when they are counted, then they share one counter and only `404 session_not_found` counts.
  Successes, `400`, `403` and `409` do not.
- Given display exchanges, when they fail with `404`, then they use a separate counter with the same limit, so mistyped
  codes in the room cannot block the big screen.
- Given many people joining one session from one IP with a valid code, when they join, then no rate limit applies: only
  the capacity of AC-11 does.
- Negative: given one IP is limited, when another IP looks up a code, then it is answered normally; after the 60
  seconds, the first IP is too.

### AC-14: Privacy and logs

- Given a join, when the database is read, then the participant row has only the columns of #34 (no IP address, no
  user agent), and `token_hash` differs from the cookie value.
- Given any route of this story, when the logs are read, then they have only ids, status and timing: no nickname,
  title, join code, token, cookie, IP address or user agent.
- Given the paths `/api/live/codes/<code>`, `/j/<code>` and `/display/<token>`, when the request is logged, then the
  path is `/api/live/codes/:code`, `/j/:code` and `/display/:token`.
- Given a successful response of this story, when it is read, then it has `Cache-Control: no-store`.
- Negative: given an error response, when it is read, then it has no title, nickname, host name or database text.

## API Contract Examples

The schemas are in `packages/shared/src/live/http.ts` and `meta.ts`. `<uuid>` stands for an id.

`POST /api/workspaces/<uuid>/presentations/<uuid>/sessions` with `{}` gives `201`:

```json
{
  "session": {
    "id": "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
    "title": "Team quiz",
    "startedAt": "2026-12-24T17:00:00.000Z",
    "status": "lobby",
    "joinCode": "048291"
  }
}
```

A refused start (`409`; `path` and `message` texts are ASSUMPTION-4):

```json
{
  "error": {
    "code": "presentation_not_ready",
    "message": "The presentation has slides that are not ready.",
    "details": [
      {
        "path": "slides",
        "message": "not_ready",
        "meta": { "slideId": "0b8f6a52-6c1e-4f0a-9d52-1a2b3c4d5e6f", "position": 2 }
      }
    ]
  }
}
```

`GET /api/workspaces/<uuid>/sessions?status=active` gives `200`:

```json
{
  "sessions": [
    {
      "id": "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
      "title": "Team quiz",
      "startedAt": "2026-12-24T17:00:00.000Z",
      "joinCode": "048291",
      "status": "lobby",
      "hostUserId": null,
      "hostName": null,
      "participantCount": 0
    }
  ]
}
```

`GET /api/live/codes/048291` gives `200`:

```json
{
  "sessionId": "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
  "title": "Team quiz",
  "joinable": false,
  "reason": "locked"
}
```

`POST /api/live/join` with `{ "code": "048 291", "nickname": " Ada " }` gives `201`:

```json
{
  "sessionId": "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
  "participant": { "id": "c2d3e4f5-0a1b-4c2d-8e3f-4a5b6c7d8e9f", "nickname": "Ada" }
}
```

`POST /api/live/display` with a 43-character `token` gives `200 { "sessionId": "<uuid>" }`.

## Input Validation

| Input | Rule | Failure |
| --- | --- | --- |
| Start, end and display-link body | `emptyRequest`: exactly `{}`; no body, invalid JSON, `[]`, `null` and extra keys fail | `400 validation_failed` |
| List query | `listSessionsQuery`: `status=active` only, no other key | `400 validation_failed` |
| `code` in the join body | `joinCodeSchema`: 6 ASCII digits after white space is dropped | `400 validation_failed` |
| `code` in the lookup path | same schema | `404 session_not_found`, counted (AC-8, AC-13) |
| `nickname` | `nicknameSchema`: trimmed, 1 to 24 code points, no control characters, one visible character | `400 validation_failed` |
| Display `token` | 43 base64url characters | `400 validation_failed`, not counted |
| `SESSION_MAX_PARTICIPANTS` | integer 1 to 500; unset or empty means 500 | `ConfigError` |

## BDD Scenarios

```gherkin
Feature: Start sessions and join with a code

  # AC-1
  Scenario: An editor starts a session from a ready presentation
    Given a presentation with three ready slides, two of which show the same image
    When an editor starts a session with an empty object body
    Then the response is 201 with status "lobby" and a joinCode of 6 digits
    And one session row, one session_images row and the initial state are stored
    And SessionManager holds the session

  Scenario Outline: A running session is independent of its presentation
    Given an active session
    When its presentation is <change>
    Then the stored title and snapshot are unchanged and the session is active

    Examples:
      | change   |
      | edited   |
      | renamed  |
      | archived |
      | deleted  |

  Scenario: A storage failure leaves nothing behind
    Given storing the session images fails
    When an editor starts a session
    Then the response is 500 internal_error
    And no session or session_images row exists and SessionManager holds nothing

  # AC-2
  Scenario: A taken code is picked again
    Given an active session with code "000042"
    When a start picks "000042" and then "000043"
    Then the new session has code "000043"

  Scenario: The code of an ended session is used again
    Given an ended session that had code "000042"
    When a start picks "000042"
    Then the response is 201 with joinCode "000042"

  Scenario: Twenty taken picks stop the start
    Given every one of 20 picks belongs to an active session
    When an editor starts a session
    Then the response is 500 internal_error and nothing is stored

  # AC-3
  Scenario Outline: A start is refused
    Given <condition>
    When the start is sent
    Then the response is <response> and nothing is stored

    Examples:
      | condition                                     | response                   |
      | a foreign Origin                              | 403 origin_rejected        |
      | a missing Origin                              | 403 origin_rejected        |
      | no sign-in                                    | 401 unauthenticated        |
      | a caller who is not a member                  | 404 workspace_not_found    |
      | a viewer                                      | 403 forbidden              |
      | a body with an extra key                      | 400 validation_failed      |
      | a presentation of another workspace           | 404 presentation_not_found |
      | an active session hosted by a colleague       | 409 session_already_active |
      | a presentation without slides                 | 409 presentation_empty     |
      | a presentation with two slides that are not ready | 409 presentation_not_ready |

  Scenario Outline: The earlier check answers when two problems apply
    Given both <first> and <second> apply
    When the start is sent
    Then the response is that for <first>

    Examples:
      | first                    | second                       |
      | a foreign Origin         | no sign-in                   |
      | a viewer                 | an invalid body              |
      | an invalid body          | an unknown presentation      |
      | an active session        | the slides were deleted since |

  Scenario: Two starts at the same time give one session
    Given a ready presentation
    When two editors start it at the same time
    Then one gets 201
    And the other gets 409 session_already_active with the first session's id

  Scenario: A presentation is started again after its session ended
    Given a presentation whose session has ended
    When an editor starts it
    Then the response is 201

  # AC-4
  Scenario: A viewer lists the active sessions
    Given two active sessions and one ended session here, and one active session in another workspace
    And one of the active sessions has two active participants and one removed participant
    When a viewer lists the sessions with status "active"
    Then the two active sessions of this workspace are returned, newest first
    And that session has participantCount 2

  Scenario: The list is empty
    Given a workspace without an active session
    When a member lists the active sessions
    Then the response is 200 with an empty sessions array

  Scenario: The host's account was deleted
    Given an active session whose host account was deleted
    When a member lists the active sessions
    Then hostUserId and hostName are null

  Scenario Outline: An invalid list query is refused
    When a member lists the sessions with query "<query>"
    Then the response is 400 validation_failed

    Examples:
      | query                |
      |                      |
      | status=ended         |
      | status=active&page=2 |

  Scenario: A non-member cannot list sessions
    When a user who is not a member lists the active sessions
    Then the response is 404 workspace_not_found

  # AC-5
  Scenario: The host reads an ended session
    Given a session that its host has ended
    When the host reads it
    Then the response is 200 with status "ended" and joinCode null

  Scenario Outline: Reading a session is refused
    Given <condition>
    When the session is read
    Then the response is <response>

    Examples:
      | condition                                      | response                |
      | an unknown session id                          | 404 session_not_found   |
      | a malformed session id                         | 404 session_not_found   |
      | a session of another workspace                 | 404 session_not_found   |
      | a workspace owner who is not the host          | 403 forbidden           |
      | a host who is now a viewer                     | 403 forbidden           |
      | a host who was removed from the workspace      | 404 workspace_not_found |

  # AC-6
  Scenario: The host ends a session
    Given an active session
    When the host ends it
    Then the response is 200 with status "ended" and joinCode null
    And the row has ended_at, ended_reason "host" and no join_code
    And SessionManager no longer holds it

  Scenario: Ending twice changes nothing
    Given a session that ended one minute ago
    When the host ends it again
    Then the response is 200 and ended_at and ended_reason are unchanged

  Scenario: A session unknown to SessionManager can be ended
    Given an active session row that SessionManager does not hold
    When the host ends it
    Then the response is 200 with status "ended"

  Scenario Outline: Ending is refused
    Given <condition>
    When end is sent
    Then the response is <response> and the session is unchanged

    Examples:
      | condition                                   | response              |
      | an invalid body and an unknown session      | 400 validation_failed |
      | an unknown session                          | 404 session_not_found |
      | an editor who is not the host               | 403 forbidden         |

  # AC-7
  Scenario: The host creates a display link
    Given an active session
    When the host requests a display link
    Then the response is 200 with a url of "/display/" and 43 base64url characters
    And only the SHA-256 hash of the token is stored

  Scenario Outline: A display link is refused
    Given <condition>
    When a display link is requested
    Then the response is <response> and the current link still has its stored hash

    Examples:
      | condition                                         | response              |
      | an invalid body                                   | 400 validation_failed |
      | an unknown session                                | 404 session_not_found |
      | a caller who is not the host of an ended session  | 403 forbidden         |
      | the host of an ended session                      | 409 session_ended     |

  # AC-8
  Scenario Outline: A code is looked up
    Given a session that is <state>
    When a new person looks up its code
    Then the response is 200 with <answer>

    Examples:
      | state           | answer                                |
      | open            | joinable true                         |
      | locked          | joinable false with reason "locked"   |
      | full            | joinable false with reason "full"     |
      | locked and full | joinable false with reason "locked"   |

  Scenario: A code with spaces is found
    Given an active session with code "048291"
    When "048 291" is looked up
    Then the response is 200 with that session's id

  Scenario: A participant can return to a locked session
    Given a locked session and a browser with an active participant's cookie
    When the browser looks up the code
    Then joinable is true

  Scenario: A removed participant's lookup is that of a new person
    Given a locked session and a browser with a removed participant's cookie
    When the browser looks up the code
    Then the response is 200 with joinable false and reason "locked"

  Scenario: Every unusable code gives the same answer
    When an unknown code, an ended session's code and "abc" are looked up
    Then all three responses are 404 session_not_found with the same body

  # AC-9
  Scenario: A person joins with a code and nickname
    Given an active session
    When a person joins with nickname " Ada "
    Then the response is 201 with nickname "Ada"
    And the cookie "synapse_p_<sessionId>" is HttpOnly, SameSite=Lax, Path=/ and Max-Age=32400
    And only the hash of the token is stored and the token is not in the body

  Scenario: The cookie is Secure in production
    Given NODE_ENV is "production"
    When a person joins
    Then the participant cookie has the Secure attribute

  Scenario: The same browser returns to its seat
    Given a browser that joined as "Ada" and a session that is now locked and full
    When it joins again as "Grace"
    Then the response is 200 with the same participant id and nickname "Ada"
    And there is no new row and no Set-Cookie header

  Scenario: A cookie that does not belong to the session is ignored
    Given a browser whose participant cookie matches no participant of this session
    When it joins
    Then the response is 201 with a new participant

  Scenario: An invalid join body is refused
    When a person joins with a nickname of 25 characters
    Then the response is 400 validation_failed and no cookie is set

  # AC-10
  Scenario Outline: A join is refused
    Given <condition>
    When a person joins
    Then the response is <response>, nothing is stored and no cookie is set

    Examples:
      | condition                                              | response                |
      | a foreign Origin                                       | 403 origin_rejected     |
      | an invalid body from a limited IP                      | 400 validation_failed   |
      | a limited IP and an unknown code                       | 429 rate_limited        |
      | an ended session's code                                | 404 session_not_found   |
      | a removed participant's cookie and a locked session    | 403 participant_removed |
      | a locked and full session                              | 409 joining_locked      |
      | a full session and a taken nickname                    | 409 session_full        |
      | a nickname of a removed participant in another case    | 409 nickname_taken      |

  Scenario: Two people ask for the same nickname at the same time
    When "Ada" and "ADA" join at the same time
    Then one gets 201 and the other 409 nickname_taken

  Scenario: A restored participant returns
    Given a removed participant who is active again
    When their browser joins
    Then the response is 200 with the same participant

  Scenario: A returning participant on a limited IP waits
    Given a limited IP and a browser with an active participant's cookie
    When the browser joins again
    Then the response is 429 rate_limited

  # AC-11
  Scenario: Removed participants free a place
    Given a maximum of 2, one active participant and one removed participant
    When a new person joins
    Then the response is 201
    And the next new person gets 409 session_full

  Scenario: Two people ask for the last place
    Given a maximum of 1 and no participant
    When two people join at the same time
    Then exactly one gets 201 and the other gets 409 session_full

  Scenario Outline: An invalid maximum stops the server
    Given SESSION_MAX_PARTICIPANTS is "<value>"
    When the configuration is loaded
    Then a ConfigError names SESSION_MAX_PARTICIPANTS

    Examples:
      | value |
      | 0     |
      | 501   |
      | 1.5   |
      | many  |

  # AC-12
  Scenario: One display link opens several big screens
    Given the current display link of an active session
    When two browsers exchange its token
    Then both get 200 with the sessionId and the cookie "synapse_d_<sessionId>"

  Scenario Outline: A display token is refused
    Given <token>
    When it is exchanged
    Then the response is <response> and no cookie is set

    Examples:
      | token                            | response              |
      | an unknown token                 | 404 session_not_found |
      | a replaced token                 | 404 session_not_found |
      | the token of an ended session    | 404 session_not_found |
      | a token of 42 characters         | 400 validation_failed |

  # AC-13
  Scenario: Failed lookups and joins share one limit
    Given 15 failed lookups and 15 failed joins from one IP within 60 seconds
    When that IP looks up a valid code
    Then the response is 429 rate_limited with a Retry-After of at least 1

  Scenario: The limit ends after the window
    Given a limited IP that sent more requests while limited
    When 60 seconds have passed since its first failed try
    Then its next lookup is answered normally

  Scenario: Only unknown codes count
    Given 40 joins from one IP that were answered 201, 400, 403 or 409
    When that IP looks up a valid code
    Then the response is 200

  Scenario: Mistyped codes do not block the big screen
    Given an IP that is limited for lookups and joins
    When it exchanges a valid display token
    Then the response is 200

  Scenario: Display exchanges have their own limit
    Given 30 failed display exchanges from one IP within 60 seconds
    When that IP exchanges a valid token
    Then the response is 429 rate_limited
    And a lookup of a valid code from that IP is answered 200

  Scenario: Another IP is not affected
    Given a limited IP
    When another IP looks up a valid code
    Then the response is 200

  # AC-14
  Scenario: Logs hold no personal data or secrets
    Given a start, a lookup, a join, a display link, an exchange and an end, each with one refused variant
    When the log lines are read
    Then they hold no nickname, title, join code, token, cookie, IP address or user agent

  Scenario Outline: A secret path is logged as its pattern
    When "<path>" is requested
    Then the logged path is "<pattern>"

    Examples:
      | path                   | pattern               |
      | /api/live/codes/048291 | /api/live/codes/:code |
      | /j/048291              | /j/:code              |
      | /display/<token>       | /display/:token       |

  Scenario: Successful responses are not cached
    When any route of this story succeeds
    Then the response has Cache-Control "no-store"

  Scenario: Error responses reveal nothing
    Given a session titled "Secret plan" with participant "Ada"
    When each error of this story is triggered
    Then no body holds the title, the nickname, the host name or database text
```

## Test Awareness Matrix

| Category | Applicable? | What to test | Why | Watch out for |
| --- | --- | --- | --- | --- |
| Unit Tests (Backend) | Required | Code picking (retry, 20 picks, leading zeros), failed-try limiter with a fake clock, snapshot mapping, service rules, `SessionManager` add and remove, cookie attributes, `loadConfig`, `loggablePath` | AC-1, 2, 9, 11, 13, 14 | Inject the picker and clock; test the 60 s edge and `Retry-After` of at least 1 |
| Unit Tests (Frontend) | Not Applicable | None | Backend story | |
| API Integration Tests | Required | Every route: success, each refusal, each check order, stored rows, concurrency, deletion of the presentation | AC-1 to AC-13 | Parse bodies with the shared schemas; lower the cap through config; set `joinLocked`, `live` and `removed` in the database, since no route does it before #36 |
| E2E / Playwright Tests | Not Applicable | None here | No UI in this story; journeys are #42 | |
| Accessibility (WCAG 2.2 AA) | Not Applicable | None | No UI in this story | |
| Translations / i18n | Not Applicable | None | Clients translate by error code | |
| Role-Based / Authorization | Required | Integration: owner, admin, editor, viewer, non-member and signed-out on each host route; owner who is not the host; host who became viewer or was removed | AC-3, 4, 5, 6, 7 | Viewers may list (`workspace.view`); the other host routes need `session.run`, then the host check in the service |
| Security (OWASP) | Required | Integration: origin check on the public `POST` routes, hashed tokens, cookie attributes, same `404` body for every unusable code or token, limits per IP, log and error leaks | AC-8, 9, 10, 12, 13, 14 | `findLeaks` in `test-support.ts` checks both lines and bodies; codes, titles and display links are allowed in success bodies, so check those separately |

## Codebase Findings

Checked against the code after #34. No approved criterion conflicts with it.

- **Guards**: `originCheck` covers every state-changing `/api` route and rejects a missing `Origin`. The workspace
  sub-router gives AC-3 rows 2 to 4 in order. `can('session.run')` allows owner, admin and editor.
- **Error details**: `bodyFor` in `errors.ts` copies `details` only for three named error classes. The new
  `session_already_active` and `presentation_not_ready` errors must be added, or their details are lost silently.
- **`snapshot()`**: returns `title` and extra slide fields (`position`, `ready`, `issues`), while
  `sessionContentSnapshot` is strict. It checks neither emptiness nor readiness. Its own transaction nests as a
  savepoint when called inside another one on the same connection.
- **Image rows**: `session_images` has the primary key (`session_id`, `image_id`), so repeated images must be
  de-duplicated. The cleanup provider is already registered in `server.ts`.
- **Unique indexes**: there are two partial ones on `sessions` and two unique ones on `participants`.
  `isUniqueConstraintError` does not say which one failed, so it cannot by itself choose between "pick again" and
  `session_already_active`.
- **Limiter**: `SlidingWindows` in `invitation-limits.ts` has the needed separate check and record, but is not
  exported. `clientIpKey` is. `InvitationIpLimiter` counts every request, so it does not fit AC-13.
- **Check order**: the invitation routes limit before reading the body; the join must do the opposite (AC-10).
- **Path redaction**: `loggablePath` does not know the three new paths. `/j/` and `/display/` are served by the
  static client handler today, so their codes and tokens would be logged now.
- **Log redaction by key**: the logger redacts `nickname` and `token`, but not `title`, `joinCode` or `code`.
- **Headers on errors**: a header set before a throw also lands on the error response; set `no-store` after success.
- **Config**: `Config` has no participant cap; `MAX_PARTICIPANTS_PER_SESSION` (500) exists in the shared package.
- **Tests**: `createAuthHarness` turns limiters off by default and needs the same switch for the new ones.

## Assumptions

- **ASSUMPTION-1** (AC-1, order of memory and database): the session is registered in `SessionManager` right after
  the transaction commits, with no `await` between them.
- **ASSUMPTION-2** (AC-1, what `SessionManager` holds): only what later stories need to find a session. Runtime
  behaviour is #36 and restore at startup is #38, so after a restart it is empty and all routes read the database.
- **ASSUMPTION-3** (AC-1, unreadable stored slide): `snapshot()` throws, giving `500 internal_error` with nothing
  stored.
- **ASSUMPTION-4** (AC-3, detail texts): the criteria fix only `meta`. Details use `path` `session` with message
  `already_active`, and `path` `slides` with message `not_ready`, in the style of `version_conflict`.
- **ASSUMPTION-5** (AC-3, archived presentation): it can be started. No refusal is listed, and AC-1 keeps sessions
  running after archiving.
- **ASSUMPTION-6** (AC-3 row 5, large body): a body over 100 KB keeps the existing `413 payload_too_large`, which
  runs before sign-in on every route.
- **ASSUMPTION-7** (AC-4, tie order): equal `startedAt` values sort by `id` ascending.
- **ASSUMPTION-8** (AC-4, repeated key): `status=active&status=active` is accepted, because the existing query
  parsing reads the first value.
- **ASSUMPTION-9** (AC-8, not a code): this means one path segment. An empty code or one with a raw `/` matches no
  route and gives the general `404 not_found`.
- **ASSUMPTION-10** (AC-8 and AC-12, order): the limit is checked first on a lookup. On a display exchange the body
  is checked first, then the limit, then the token, as for the join.
- **ASSUMPTION-11** (AC-9, returning browser): the cookie is not renewed, so it ends 9 hours after the first join.
  The 8-hour maximum of a session (#38) is shorter.
- **ASSUMPTION-12** (AC-11, variable format): plain digits only, like `PORT`. Empty counts as unset. The variable is
  added to `.env.example` as a commented line.
- **ASSUMPTION-13** (AC-13, client IP): the key is `clientIpKey`, so IPv6 clients are grouped by /64 and requests
  without one valid `X-Forwarded-For` value share a key. Counts are in memory and restart from zero.
- **ASSUMPTION-14** (AC-14, log events): successful writes log an event with ids only, as the other routes do.
  Lookups add no event of their own.

## Discovered Requirements

Out of scope here; for a decision in later stories.

- **Deleted workspace with an active session** (suggested for #36 or #38): deleting a workspace, or an account with
  its personal workspace, removes session rows by cascade, but nothing tells `SessionManager`. Suggested criterion:
  given an active session, when its workspace is deleted, then `SessionManager` drops it and its sockets close.
- **Active session without a host** (#38): when the host's account is deleted, or the host loses `session.run`,
  nobody can end the session, and its presentation cannot be started again until a time limit of #38 ends it.
- **Outdated limit in `tasks.md`**: the #35 section still says 10 failed tries; the issue and `design.md` say 30.
  The issue wins. The text can be corrected in #42.

## Open Questions

None.
