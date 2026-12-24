# Requirements: 34 — Live contract and session tables

Mode: Approved AC (the criteria below are copied verbatim from `context.md`). Scope: backend (`packages/shared`,
`apps/server`). Tracker verdict: **Not needed**. Design: `.github/memorybank/features/live-session-engine/design.md`;
where it and the criteria differ, the criteria win.

## Requirements

| ID | The system shall | Actor | Precondition | Priority | AC |
| --- | --- | --- | --- | --- | --- |
| REQ-LIVE-001 | let a slide type declare a live definition, with a safe no-answer default | Developer, engine | Type registered | Must | AC-1 |
| REQ-LIVE-002 | give the `content` type a live definition that never shows the body to phones | Engine | `content` registered | Must | AC-2 |
| REQ-LIVE-003 | validate join codes and nicknames with shared schemas | Server, web | None | Must | AC-3, AC-4 |
| REQ-LIVE-004 | export strict schemas for the live HTTP bodies and image URLs | Server, web | None | Must | AC-5 |
| REQ-LIVE-005 | export strict schemas for the handshake, commands, answers, acks, role views and events | Server, web | None | Must | AC-6, AC-7, AC-8 |
| REQ-LIVE-006 | add the live API error codes, meta schemas and constants | Server, web | None | Must | AC-8 |
| REQ-LIVE-007 | store sessions, participants, responses and session images with database-enforced rules | Server | Migrations have run | Must | AC-9, AC-10, AC-11 |
| REQ-LIVE-008 | keep images used by a session out of the cleanup | Cleanup job | Provider registered | Must | AC-12 |

Tracker story for all: 34.

## Acceptance Criteria

### AC-1: Live part of a slide type

- Given `defineSlideType`, when a developer adds the optional `live` member, then it accepts the
  `SlideLiveDefinition` of design.md: `acceptsResponses`, `allowAnswerChange`, `timeLimitMs?`, `audienceConfig`,
  `createAggregator?`, `shareResultsWithAudience?` and `feedback?`, plus `displayConfig?(config, phase)`.
- Given a registered type without `live`, when the engine calls `registry.live(type)`, then it gets a definition with
  `acceptsResponses: false`, `allowAnswerChange: false`, no time limit, no aggregator, and an `audienceConfig` that
  returns `{}`, so no config can leak.
- Given a type without `displayConfig`, when the engine needs the big-screen config, then
  `registry.live(type).displayConfig` returns the same value as `audienceConfig`.
- Negative: given an unknown type, when the engine calls `registry.live(type)`, then it throws `UnknownSlideTypeError`.
- Negative: given a type with `live.acceptsResponses: true` and `response: null`, or without `createAggregator`, when
  `createSlideRegistry` runs, then it throws an error naming the type.

### AC-2: `content` live definition

- Given the `content` live definition, when the engine reads it, then `acceptsResponses` is `false` and it has no time
  limit, aggregator or feedback.
- Given `{ title: ' Hello ', body: 'Text' }`, when `audienceConfig` runs in any phase, then it returns exactly
  `{ title: 'Hello' }` (trimmed).
- Given the same config, when `displayConfig` runs, then it returns exactly `{ title: 'Hello', body: 'Text' }`.
- Negative: given a slide with a body and an empty title, when `audienceConfig` runs, then it returns `{ title: '' }`
  and never the body.

### AC-3: Join code

- Given `joinCodeSchema`, when the server or web parses `"482 913"`, `" 482913 "` or `"004213"`, then it returns the
  string without white space, leading zeros kept (`"482913"`, `"482913"`, `"004213"`).
- Negative: given 5 or 7 digits, letters, `"482-913"`, non-ASCII digits, an empty string or a number, when it is
  parsed, then parsing fails.

### AC-4: Nickname

- Given `nicknameSchema`, when the server or web parses a nickname, then it is trimmed first, and the
  trimmed value must have 1 to 24 code points (`NICKNAME_MAX_LENGTH`) and no control characters. So `"\tAda\n"`
  passes as `"Ada"` and `"A\tda"` fails; 24 emoji of one code point each pass.
- Given `nicknameKey()`, when it gets `"Ada"`, `" ADA "`, full-width `"Ａｄａ"` or `"Ada"` with a zero-width space, then
  it returns `"ada"`. The steps are NFKC, remove invisible characters, lowercase, trim. Invisible characters are
  `\p{Cf}`, `\p{Default_Ignorable_Code_Point}` (includes the Hangul filler U+3164) and the braille blank U+2800.
- Negative: given 25 code points, only white space, a control character inside the name, or a nickname whose key is
  empty (for example only U+200B, U+3164 or U+2800), when it is parsed, then parsing fails.

### AC-5: HTTP schemas

- Given `@synapse/shared`, when a story needs a live HTTP body, then it exports these strict schemas:

| Schema | Shape |
| --- | --- |
| `emptyRequest` | `{}` (start, end, display link) |
| `listSessionsQuery` | `{ status: 'active' }`, required |
| `joinSessionRequest` | `{ code, nickname }` (AC-3, AC-4) |
| `displaySessionRequest` | `{ token }`, 43 base64url characters |
| `sessionResponse` | `{ session: { id, joinCode, status, title, startedAt } }`; `joinCode` is `null` only when `status` is `ended` |
| `sessionListResponse` | `{ sessions: [{ id, title, joinCode, status, hostUserId, hostName, participantCount, startedAt }] }`; `status` is `lobby` or `live`; `hostUserId` and `hostName` are `null` for a deleted account |
| `displayLinkResponse` | `{ url }`, exactly `/display/<token>` |
| `codeLookupResponse` | `{ sessionId, title, joinable: true }` or `{ sessionId, title, joinable: false, reason }`; `reason` is `locked` or `full` |
| `joinSessionResponse` | `{ sessionId, participant: { id, nickname } }` |
| `displaySessionResponse` | `{ sessionId }` |

- Given a live image, when a view needs its URL, then `liveImageUrl(sessionId, imageId)` returns
  `/api/live/sessions/<sessionId>/images/<imageId>`, and its schema accepts only that path with UUID ids.
- Negative: given an extra key, a missing field, a non-UUID id, `joinable: false` without `reason`, or an absolute
  image URL, when it is parsed, then parsing fails.

### AC-6: Socket commands, answers and acks

- Given `controlCommand`, when the server parses each of the 12 commands of design.md, then it passes: `start`,
  `next`, `prev`, `goTo` (`index`, integer 0 to 99), `closeAnswers`, `revealResults`, `setJoinLocked` (`locked`),
  `setBanner` (`visible`), `setBlank` (`blank`), `removeParticipant` and `restoreParticipant` (`participantId`), `end`.
- Given `respondRequest`, when the server parses `{ slideId, payload }`, then `slideId` is a UUID and `payload` any
  JSON value (checked later against the slide type's `response` schema).
- Given an ack, when a client parses it, then it is `{ ok: true }` or `{ ok: false, error }`, where `error` is a
  `LiveErrorCode`: `forbidden`, `invalid_command`, `session_ended`, `rate_limited`, `not_current_slide`,
  `answers_closed`, `already_answered` or `invalid_response`.
- Given a handshake, when the server parses it, then `liveHandshake` is `{ sessionId, role }` with `role` `host`,
  `participant` or `display`, and `liveConnectErrorCode` is `unauthorized`, `session_ended` or `participant_removed`.
- Negative: given an unknown `cmd`, a missing or extra argument, `index` -1 or 1.5, or an unknown role or error code,
  when it is parsed, then parsing fails.

### AC-7: Role views (`state`)

- Given `hostStateView`, `displayStateView` and `participantStateView`, when a client parses `state`, then all three
  have `seq`, `serverNow`, `status`, `title`, `slideIndex` (-1 in the lobby), `slideCount`, `phase` (`idle`, `open`,
  `closed`, `results`), `deadline` (UTC ms or `null`), `joinLocked`, `bannerVisible`, `blank` and `slide` (`null` in
  the lobby), and only these role-specific fields:

| Field | Host | Display | Participant |
| --- | --- | --- | --- |
| `joinCode` | Yes | Yes | No |
| `slide.id`, `slide.type`, `slide.config` | Full config | `displayConfig` value | `audienceConfig` value |
| `slide.image` (`{ url, width, height, alt, decorative }` or `null`) | Yes | Yes | Yes |
| `slide.notes` | Yes | No | No |
| `nextSlide` (`{ id, type, title }` or `null`) | Yes | No | No |
| `me` (`{ id, nickname, response }`, `response` `null` when unanswered) | No | No | Yes |

- Given a role view, when it is parsed, then `status` is `lobby` or `live` only: the end of a session is the `ended`
  event, never a `state`.
- Given `status: 'lobby'`, when a view is parsed, then `slideIndex` is -1, `phase` is `idle`, and
  `deadline` and `slide` are `null`; the host's `nextSlide` is the first slide.
- Negative: given `status: 'ended'`, or a lobby view with another `phase` or a `deadline`, when it is parsed, then
  parsing fails.
- Negative: given a host view with `me`, when it is parsed, then parsing fails.
- Negative: given a participant view with `joinCode`, `slide.notes` or `nextSlide`, or a display view with
  `slide.notes`, `nextSlide` or `me`, when it is parsed, then parsing fails.
- Note: `slide.config` is an open JSON object, so the schema cannot detect a raw config inside it. #36 must build it
  only from `audienceConfig` or `displayConfig`, and test that.

### AC-8: Other server events, error codes and constants

- Given the remaining events, when a client parses them, then these strict schemas apply:

| Event | Payload |
| --- | --- |
| `participants` (host) | `{ count, list: [{ id, nickname, status }] }`, `status` `active` or `removed`; `count` is active only |
| `participants` (display) | `{ count, list: [{ nickname }] }` |
| `counts` | `{ participants, responses }`, integers of at least 0 |
| `results` | `{ slideId, results }`, any JSON value |
| `feedback` | `{ slideId, feedback }`, any JSON value |
| `removed` | `{}` |
| `ended` | `{ reason }`: `host`, `host_absent` or `max_duration` |

- Given `ApiErrorCode`, when it is read, then it has every existing code plus `session_not_found`, `session_ended`,
  `session_full`, `joining_locked`, `nickname_taken`, `participant_removed`, `presentation_not_ready`,
  `presentation_empty` and `session_already_active`.
- Given an error detail's `meta`, when a client parses it, then `sessionAlreadyActiveMeta` is `{ sessionId }` and
  `presentationNotReadyMeta` is `{ slideId, position }`, one detail per slide that is not ready. `position` is
  0-based, like the stored slide position, so the web shows `position + 1`.
- Given `@synapse/shared`, when it is imported, then it exports `JOIN_CODE_LENGTH` 6, `NICKNAME_MAX_LENGTH` 24 and
  `MAX_PARTICIPANTS_PER_SESSION` 500.
- Negative: given a display `participants` entry with `id` or `status`, a negative count or an unknown `reason`, when
  it is parsed, then parsing fails.

### AC-9: Tables and migration

- Given an empty database, when the server runs the migrations, then `sessions`, `participants`, `responses` and
  `session_images` exist with the columns, keys and indexes of design.md, plus indexes on `session_images.image_id`,
  `sessions.presentation_id` and `sessions.host_user_id`.
- Given a database at `0003_same_arachne` with rows, when the server runs the new migration, then it applies and
  existing rows are unchanged.
- Given `content_snapshot` and `state`, when the server writes or reads them, then the shared schemas
  `sessionContentSnapshot` and `sessionState` describe them. `sessionState` is design.md's `state` plus
  `slideStates`: for each visited slide other than the current one, its id and last `{ phase, deadline }`.
- Negative: given a `sessionState` with an unknown `phase` (top level or in `slideStates`) or a `slideIndex` of -2,
  or a `sessionContentSnapshot` whose slide has no `config` or has an extra key such as `ready`, when it is parsed,
  then parsing fails.
- Negative: given an unknown `status`, `mode`, `ended_reason` or participant `status`, when the server inserts the row,
  then a check constraint refuses it.

### AC-10: Uniqueness

- Given two sessions not ended, when the server gives them the same `join_code` or the same `presentation_id`, then the
  database refuses the second; once the first has `status = 'ended'`, it is allowed.
- Given two sessions not ended whose presentations were deleted (`presentation_id` null), when they are stored, then
  both are allowed.
- Negative: given a participant, active or removed, when the server inserts the same `nickname_key` in that session,
  then the database refuses it; the same key in another session is allowed.
- Negative: given a stored answer, when the server inserts a second row for the same participant and slide, or a
  `token_hash` that already exists, then the database refuses it.

### AC-11: Deletes

- Given a workspace with sessions, participants, responses and session images, when its row is deleted, then all of
  them are gone and another workspace's rows remain.
- Given a session, when its presentation or its host's user row is deleted and its workspace remains, then the session
  remains with `presentation_id` or `host_user_id` null.
- Given a session, when its row is deleted, then its participants, responses and `session_images` rows are gone and the
  `images` rows remain.
- Negative: given a session id that does not exist, when the server inserts a participant, response or session image
  for it, then a foreign-key error refuses it.

### AC-12: Session images are kept

- Given an image older than 24 hours that no slide uses but a session does (lobby, live or ended), when the cleanup job
  runs, then its row and file remain.
- Given the real server start, when `startServer` builds the app, then the provider `sessions` is registered on the
  shared `ImageReferenceRegistry` before the first cleanup run.
- Negative: given an image with no slide and no `session_images` row, when the job runs, then it is deleted; once the
  only session using an image is deleted, the next run deletes that image too.
- Negative: given image ids of another workspace, or an empty list, when the provider is asked, then it claims none.

## Contract Examples

This story adds no route. These are values the schemas accept.

```json
{
  "session": {
    "id": "3f0c7a52-6f0e-4c39-9d5b-2a1f7f0f9b11",
    "joinCode": "482913",
    "status": "lobby",
    "title": "Team day",
    "startedAt": "2026-12-24T10:00:00.000Z"
  }
}
```

A `participantStateView` on a `content` slide:

```json
{
  "seq": 13,
  "serverNow": 1798106400000,
  "status": "live",
  "title": "Team day",
  "slideIndex": 0,
  "slideCount": 2,
  "phase": "idle",
  "deadline": null,
  "joinLocked": false,
  "bannerVisible": true,
  "blank": false,
  "slide": {
    "id": "8d7f3a0e-51c4-4b0b-8f43-6f0f8f1b2c3d",
    "type": "content",
    "config": { "title": "Hello" },
    "image": null
  },
  "me": {
    "id": "b6a3c1de-7a64-4c0a-9a43-0d6c5d3e2f10",
    "nickname": "Ada",
    "response": null
  }
}
```

An error with meta, which the later routes return:

```json
{
  "error": {
    "code": "session_already_active",
    "message": "A session is already active.",
    "details": [
      {
        "path": "presentationId",
        "message": "active",
        "meta": { "sessionId": "3f0c7a52-6f0e-4c39-9d5b-2a1f7f0f9b11" }
      }
    ]
  }
}
```

The `message` and `path` texts are illustrative; #35 sets them.

## BDD Scenarios

```gherkin
Feature: Slide live definitions

  Scenario: AC-1 A type without a live part gets a safe default
    Given a registered slide type without "live"
    When the engine calls registry.live for that type
    Then acceptsResponses and allowAnswerChange are false
    And there is no time limit and no aggregator
    And audienceConfig and displayConfig return {} for any config

  Scenario: AC-1 The big screen falls back to the audience config
    Given a registered type whose live part has no displayConfig
    When the engine calls registry.live(type).displayConfig with a config and phase
    Then it returns the same value as audienceConfig

  Scenario: AC-1 An unknown type is refused
    Given a registry without the type "missing"
    When the engine calls registry.live("missing")
    Then UnknownSlideTypeError is thrown

  Scenario Outline: AC-1 An inconsistent live part stops registry creation
    Given a type "fixture" with acceptsResponses true and <defect>
    When createSlideRegistry runs
    Then it throws an error naming "fixture"

    Examples:
      | defect              |
      | response null       |
      | no createAggregator |

  Scenario Outline: AC-2 Phones get the title and the big screen gets title and body
    Given the content config with title " Hello " and body "Text"
    When audienceConfig and displayConfig run in phase "<phase>"
    Then audienceConfig returns exactly { title: "Hello" }
    And displayConfig returns exactly { title: "Hello", body: "Text" }

    Examples:
      | phase   |
      | idle    |
      | open    |
      | closed  |
      | results |

  Scenario: AC-2 The body never reaches phones
    Given the content config with an empty title and body "Text"
    When audienceConfig runs
    Then it returns exactly { title: "" }
```

```gherkin
Feature: Join code and nickname

  Scenario Outline: AC-3 A valid join code is normalised
    Given the join code input "<input>"
    When it is parsed with joinCodeSchema
    Then the result is "<code>"

    Examples:
      | input    | code   |
      | 482 913  | 482913 |
      |  482913  | 482913 |
      | 004213   | 004213 |

  Scenario Outline: AC-3 An invalid join code is refused
    Given a join code that is <input>
    When it is parsed with joinCodeSchema
    Then parsing fails

    Examples:
      | input            |
      | 5 digits         |
      | 7 digits         |
      | letters          |
      | "482-913"        |
      | non-ASCII digits |
      | an empty string  |
      | a number         |

  Scenario: AC-4 A nickname is trimmed before it is checked
    Given the nickname "Ada" with a leading tab and a trailing line break
    When it is parsed with nicknameSchema
    Then the result is "Ada"

  Scenario Outline: AC-4 Look-alike nicknames share one key
    Given the nickname <nickname>
    When nicknameKey runs
    Then it returns "ada"

    Examples:
      | nickname                      |
      | "Ada"                         |
      | " ADA "                       |
      | full-width "Ada"              |
      | "Ada" with a zero-width space |

  Scenario Outline: AC-4 An invalid nickname is refused
    Given a nickname that is <nickname>
    When it is parsed with nicknameSchema
    Then parsing fails

    Examples:
      | nickname                      |
      | 25 code points long           |
      | only white space              |
      | "A", a tab, then "da"         |
      | only U+200B                   |
      | only U+3164                   |
      | only U+2800                   |
```

```gherkin
Feature: Live HTTP and socket schemas

  Scenario: AC-5 Each HTTP schema accepts its documented shape
    Given a valid value for each live HTTP schema
    When it is parsed with that schema
    Then parsing succeeds

  Scenario Outline: AC-5 A malformed HTTP value is refused
    Given a value with <defect>
    When it is parsed with its schema
    Then parsing fails

    Examples:
      | defect                                 |
      | an extra key                           |
      | a missing field                        |
      | a non-UUID id                          |
      | joinable false and no reason           |
      | an absolute live image URL             |
      | a null joinCode while status is lobby  |

  Scenario: AC-5 A live image URL is built and accepted
    Given a session id and an image id that are UUIDs
    When liveImageUrl runs
    Then it returns "/api/live/sessions/<sessionId>/images/<imageId>"
    And the live image URL schema accepts it

  Scenario: AC-6 Every control command is accepted
    Given each of the 12 commands with its documented arguments
    When it is parsed with controlCommand
    Then parsing succeeds

  Scenario Outline: AC-6 A malformed socket message is refused
    Given a socket message with <defect>
    When it is parsed with its schema
    Then parsing fails

    Examples:
      | defect                |
      | an unknown cmd        |
      | a missing argument    |
      | an extra argument     |
      | goTo with index -1    |
      | goTo with index 1.5   |
      | goTo with index 100   |
      | an unknown role       |
      | an unknown error code |

  Scenario: AC-7 Each role view accepts its own fields
    Given a valid lobby view and a valid live view for each role
    When each is parsed with the view schema of its role
    Then parsing succeeds

  Scenario Outline: AC-7 A role view refuses fields of another role
    Given a valid <role> view with <field> added
    When it is parsed with the <role> view schema
    Then parsing fails

    Examples:
      | role        | field       |
      | host        | me          |
      | participant | joinCode    |
      | participant | slide.notes |
      | participant | nextSlide   |
      | display     | slide.notes |
      | display     | nextSlide   |
      | display     | me          |

  Scenario Outline: AC-7 An impossible state is refused
    Given a view with <defect>
    When it is parsed for any role
    Then parsing fails

    Examples:
      | defect                       |
      | status ended                 |
      | status lobby and phase open  |
      | status lobby and a deadline  |

  Scenario: AC-8 The remaining events, codes and constants are exported
    Given the @synapse/shared package
    When its live exports are read
    Then every event schema accepts its documented payload
    And ApiErrorCode has every earlier code plus the 9 new codes
    And the constants are 6, 24 and 500

  Scenario Outline: AC-8 A malformed event is refused
    Given an event with <defect>
    When it is parsed with its schema
    Then parsing fails

    Examples:
      | defect                              |
      | an id in a display participants row |
      | a status in a display row           |
      | a negative count                    |
      | an unknown ended reason             |
```

```gherkin
Feature: Session tables

  Scenario: AC-9 An empty database gets the four tables
    Given an empty database
    When the migrations run
    Then the four tables exist with the documented columns, keys and indexes

  Scenario: AC-9 An existing database keeps its rows
    Given a database migrated to 0003_same_arachne with rows
    When the new migration runs
    Then the four tables exist
    And the existing rows are unchanged

  Scenario Outline: AC-9 Malformed stored JSON is refused
    Given <value>
    When it is parsed with its shared schema
    Then parsing fails

    Examples:
      | value                                        |
      | a sessionState with an unknown phase         |
      | a slideStates entry with an unknown phase    |
      | a sessionState with slideIndex -2            |
      | a snapshot slide without config              |
      | a snapshot slide with the extra key "ready"  |

  Scenario Outline: AC-9 An unknown enum value is refused by the database
    Given a row with an unknown <column>
    When the server inserts it
    Then a check constraint refuses it

    Examples:
      | column                |
      | sessions.status       |
      | sessions.mode         |
      | sessions.ended_reason |
      | participants.status   |

  Scenario Outline: AC-10 Two sessions not ended cannot share a value
    Given a session in status "<status>" with a <column>
    When the server inserts another session, not ended, with the same <column>
    Then the database refuses it
    And it is allowed once the first session has status "ended"

    Examples:
      | status | column          |
      | lobby  | join_code       |
      | live   | join_code       |
      | lobby  | presentation_id |
      | live   | presentation_id |

  Scenario: AC-10 Sessions of deleted presentations do not collide
    Given two sessions not ended with a null presentation_id
    When they are stored
    Then both are allowed

  Scenario Outline: AC-10 A duplicate participant or answer is refused
    Given a stored <existing>
    When the server inserts <duplicate>
    Then the database refuses it

    Examples:
      | existing            | duplicate                                    |
      | active participant  | the same nickname_key in that session        |
      | removed participant | the same nickname_key in that session        |
      | participant         | a participant with the same token_hash       |
      | response            | a response for the same participant and slide |

  Scenario: AC-10 A nickname is free in another session
    Given a participant with nickname_key "ada" in one session
    When the server inserts "ada" in another session
    Then it is allowed

  Scenario: AC-11 Deleting a workspace removes its session data only
    Given two workspaces with sessions, participants, responses and session images
    When the first workspace row is deleted
    Then its rows in the four tables are gone
    And the second workspace's rows remain

  Scenario Outline: AC-11 A session outlives its presentation and host
    Given a session in a workspace owned by another user
    When its <parent> row is deleted
    Then the session remains with <column> null

    Examples:
      | parent       | column          |
      | presentation | presentation_id |
      | host user    | host_user_id    |

  Scenario: AC-11 Deleting a session keeps the images
    Given a session with participants, responses and session images
    When its row is deleted
    Then its participants, responses and session_images rows are gone
    And the images rows remain

  Scenario Outline: AC-11 A row for an unknown session is refused
    Given no session with the id "ghost"
    When the server inserts a <row> for "ghost"
    Then a foreign-key error refuses it

    Examples:
      | row           |
      | participant   |
      | response      |
      | session image |
```

```gherkin
Feature: Session images and the cleanup job

  Scenario Outline: AC-12 An image used by a session is kept
    Given an image older than 24 hours that no slide uses
    And a session in status "<status>" that uses it
    When the cleanup job runs
    Then the image row and file remain

    Examples:
      | status |
      | lobby  |
      | live   |
      | ended  |

  Scenario: AC-12 The real server registers the provider
    Given a server started with startServer and a stored old image used only by a session
    When the first cleanup run happens
    Then the image row and file remain

  Scenario: AC-12 An unused image is deleted
    Given an image older than 24 hours with no slide and no session_images row
    When the cleanup job runs
    Then the image row and file are deleted

  Scenario: AC-12 An image is deleted after its only session
    Given an old image used only by one session
    And that session's row is deleted
    When the cleanup job runs
    Then the image row and file are deleted

  Scenario Outline: AC-12 The provider claims nothing outside its question
    Given an image of workspace A used by a session of workspace A
    When the provider is asked for <question>
    Then it claims no image

    Examples:
      | question                      |
      | workspace B and that image id |
      | workspace A and an empty list |
```

## Test Awareness Matrix

| Category | Applicable? | What to test | Why | Watch out for |
| --- | --- | --- | --- | --- |
| **Unit Tests (Backend)** | Required | Vitest `*.test.ts`: live definitions and registry checks; every schema (accept and reject); `nicknameKey`; error codes and constants; provider | AC-1 to AC-9 (schemas), AC-12 | `api-error.test.ts` pins the full code list; `migrate.test.ts` pins `SHIPPED_TABLES`; both need the new entries |
| **Unit Tests (Frontend)** | Not Applicable | No web change | Backend scope | The web maps error codes with `Partial<Record<ApiErrorCode, ...>>`, so new codes compile |
| **API Integration Tests** | Required | Vitest `*.spec.ts` on a real SQLite database: migration from empty and from `0003_same_arachne`, checks, uniqueness, cascades, cleanup with rows and files, `startServer` registration | AC-9 to AC-12 | Follow `slides/content-schema.spec.ts`, `images/image-cleanup.spec.ts`, `image-startup.spec.ts`; the `auth-tables.spec.ts` table filter needs the 4 new names; no HTTP route to test |
| **E2E / Playwright Tests** | Not Applicable | No user-visible behaviour | Journeys are #42 | The existing suite must still pass in CI |
| **Accessibility (WCAG 2.2 AA)** | Not Applicable | No UI | Web stories #39 to #41 | None |
| **Translations / i18n** | Not Applicable | No user-facing text | Texts for new codes come with the web stories | None |
| **Role-Based / Authorization** | Required | Unit: role view schemas refuse other roles' fields. Integration: the provider claims only images of the workspace asked for | AC-7, AC-8, AC-12 | No route here, so no 401 or 403 cases; those are #35 and #36 |
| **Security (OWASP)** | Required | Unit: strict schemas refuse extra keys, absolute URLs and invisible nicknames; the default `audienceConfig` returns `{}`; the `content` body never reaches phones | AC-1, AC-2, AC-4 to AC-8 | `slide.config` is open JSON, so a leak there is only testable in #36 |

## Assumptions

- ASSUMPTION-1 (AC-6 to AC-8 leave some names open): the schemas without a name in the criteria get these:
  `liveAck`, `LiveErrorCode`, `liveImageUrlSchema`, `hostParticipantsEvent`, `displayParticipantsEvent`,
  `countsEvent`, `resultsEvent`, `feedbackEvent`, `removedEvent`, `endedEvent`. Named schemas keep the exact names of
  the criteria. All are exported from the package entry.
- ASSUMPTION-2 (AC-5, time formats): `startedAt` is a UTC ISO 8601 string, like `createdAt` in the presentation
  responses. `serverNow` and `deadline` are integer UTC milliseconds. Database times are `timestamp_ms` columns.
- ASSUMPTION-3 (AC-5, `sessionResponse`): a `lobby` or `live` session needs a 6-digit `joinCode`; with `ended`, `null`
  is accepted. `joinCode` in `sessionListResponse` and in the host and display views is never `null`, because those
  hold only `lobby` and `live` sessions.
- ASSUMPTION-4 (AC-7, lobby `nextSlide`): the schema cannot tell which slide is first, so it only checks the
  shape of `nextSlide`. #36 fills it with the first slide.
- ASSUMPTION-5 (AC-7, `live` views): a `live` view has a `slide` and a `slideIndex` of 0 or more, because `start`
  moves to slide 0.
- ASSUMPTION-6 (AC-9, shape of `slideStates`): design.md gives no container. It is a record keyed by slide id with
  values `{ phase, deadline }`, so one slide cannot appear twice.
- ASSUMPTION-7 (AC-9, nullable columns): nullable are `presentation_id`, `host_user_id`, `join_code`,
  `display_token_hash`, `ended_at`, `ended_reason`, `removed_at` and `score`; every other column is `NOT NULL`. The
  `mode` check allows `live` and `self_paced`, as design.md lists both. There is no check that ties `join_code` to
  `status`: the service clears it (#35).
- ASSUMPTION-8 (AC-9, snapshot): `PresentationService.snapshot()` returns `title`, `position`, `ready` and `issues`,
  which `sessionContentSnapshot` does not have. #35 maps one to the other; this story does not change `snapshot()`.
- ASSUMPTION-9 (AC-9, migration): one new drizzle-kit migration after `0003_same_arachne`; earlier files are not edited.
- ASSUMPTION-10 (AC-8, error classes): only the shared codes are added. The server `AppError` classes come with the
  routes that throw them (#35).
- ASSUMPTION-11 (AC-12, provider): it lives in `apps/server/src/live/image-references.ts` and queries synchronously on
  the server's one SQLite connection, because the cleanup calls it inside its transaction.

## Codebase Check

No approved criterion conflicts with the code read for this phase:

- `packages/shared/src/slides/registry.ts` has no `live` member yet; adding an optional one keeps existing types valid.
- `ImageReferenceRegistry` exists, and `startServer` already shares one instance between the app and the cleanup job.
- `0003_same_arachne` is the latest migration, and `openSqlite` turns `foreign_keys` on.
- Stored slide positions are 0-based, as AC-8 says.

## Open Questions

None.

## Discovered Requirements

None.
